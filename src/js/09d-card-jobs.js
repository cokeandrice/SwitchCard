// Text history is deliberately independent. A browser download can be requested, but
// the page gets no acknowledgement from the file system. Only read-back checks bytes.
const mediaDigests = new WeakMap();
function packagedFiles(files) {
  return files.filter((f) => f.path.toLowerCase() !== "editcontent.txt");
}
function mediaDigest(b) {
  const fp = b && b.fingerprint;
  if (!fp || !Array.isArray(fp.files)) return "";
  if (!mediaDigests.has(fp)) {
    mediaDigests.set(fp, fingerprintDigest(packagedFiles(fp.files)));
  }
  return mediaDigests.get(fp);
}
async function ensureCardFingerprint() {
  if (!baseline) throw Error("Load the expected baseline to check the card files.");
  if (!mediaDigest(baseline)) baseline.fingerprint = await fingerprintFiles(baseline.files);
  return mediaDigest(baseline);
}
function buildTarget(r, g = generate(r)) {
  const bound = deviceKeys(r);
  return { row: null, host: bound.includes("HOSTNAME") ? String(r.values.HOSTNAME || "").trim() : "",
    ip: bound.includes("MGMT_IP") ? String(r.values.MGMT_IP || "").trim() : "",
    sha256: sha256Hex(g.text), text: g.text, errors: g.errors, policy: policyViolations(g.text, teamPolicies), recipe: r };
}
function cardJobKey(x) {
  return x.row ? "row/" + x.row.id : "build";
}
function cardJobState(r, x) {
  const k = cardJobKey(x);
  const job = r.cardJobs && Object.hasOwn(r.cardJobs, k) && r.cardJobs[k];
  if (!job) return { state: "new", reason: "No SD-card request or read-back for this switch." };
  if (!baseline || !mediaDigest(baseline)) return { state: "detached", job, reason: "Attach the baseline to compare files." };
  if (job.model !== r.model || baseline.model !== r.model || job.media !== mediaDigest(baseline))
    return { state: "changed", job, reason: "Baseline or model changed" };
  if (job.host !== x.host || job.ip !== x.ip || job.text !== x.sha256)
    return { state: "changed", job, reason: "Switch identity or text changed" };
  return { state: job.checked ? "verified" : "requested", job,
    reason: job.checked ? "Read back " + job.checked + " files on " + formatExportAt(job.at) :
      job.failed ? "Last file check failed. Check the files or retry." : "Browser request only. Check the files or retry." };
}
function needsCard(st) {
  return st.state === "new" || st.state === "changed";
}
function rememberCard(r, x, jobId, checked = "") {
  const k = cardJobKey(x);
  if (!r.cardJobs) r.cardJobs = {};
  const receipt = {
    jobId, artifact: "sd-zip", model: r.model, host: x.host, ip: x.ip, text: x.sha256,
    media: mediaDigest(baseline), at: new Date().toISOString(), checked, release: RELEASE,
  };
  if (!receipt.media) throw Error("Cannot track SD output without a baseline fingerprint.");
  r.cardJobs[k] = receipt;
  clearReadbackReport();
  if (Object.keys(r.cardJobs).length > CONFIG.MAX_FLEET_ROWS + 1) trimCardJobs(r);
  return receipt;
}
// Omit deleted rows from project, recovery and package data without deleting the
// live undo state. Keys for Build remain independent of an optional switch list.
function copyLiveEvidence(r) {
  if (!r.cardJobs && !r.fieldTests) return r;
  const keys = new Set(["build", ...(r.switches || []).map((row) => "row/" + row.id)]);
  const out = { ...r };
  for (const field of ["cardJobs", "fieldTests"]) if (r[field])
    out[field] = Object.fromEntries(Object.entries(r[field]).filter(([key]) => keys.has(key)));
  return out;
}
function trimCardJobs(r) {
  if (!r.cardJobs) return;
  const keep = new Set(["build", ...(r.switches || []).map((row) => "row/" + row.id)]);
  for (const key of Object.keys(r.cardJobs)) if (!keep.has(key)) delete r.cardJobs[key];
}
// Projects are local records, not signed attestations. Never infer a read-back from a
// legacy text hash, a duplicate row, a model label or a malformed entry.
function validateCardJobs(r, notes) {
  if (r.cardJobs === undefined) return;
  const jobs = r.cardJobs;
  r.cardJobs = {};
  const keys = new Set(["build", ...(r.switches || []).map((row) => "row/" + row.id)]);
  const good = (s) => typeof s === "string" && s.length <= 256 && !singleLineBad(s);
  const hex = (s) => typeof s === "string" && /^[a-f0-9]{64}$/.test(s);
  let skipped = !jobs || typeof jobs !== "object" || Array.isArray(jobs);
  if (!skipped) for (const [key, j] of Object.entries(jobs)) {
    if (!keys.has(key)) continue; // a deleted switch
    if (!j || j.artifact !== "sd-zip" || !CONFIG.MODELS.includes(j.model) || !hex(j.media) || !hex(j.text)
        || !["", "ZIP", "folder"].includes(j.checked) || ![j.host, j.ip, j.at, j.release, j.jobId].every(good)
        || !j.jobId || !Number.isFinite(Date.parse(j.at))) {
      skipped = true;
      continue;
    }
    const { artifact, model, media, text, checked, host, ip, at, release, jobId } = j;
    r.cardJobs[key] = { jobId, artifact, model, host, ip, text, media, at, checked, release };
    if (j.failed === true) Object.assign(r.cardJobs[key], { failed: true, checked: "" });
  }
  if (skipped) notes.push("Unrecognized SD-card records ignored. Verify the affected files again.");
}
function listCardJobs(r, rows) {
  return rows.map((x) => ({ x, st: cardJobState(r, x), history: exportState(r, x.host, x.sha256, x.bound) }));
}
function cardSubset(items, which) {
  return items.filter(({ st }) => which === "retry" ? st.state === "requested" :
    which === "changed" || which === "batch" ? needsCard(st) : true);
}
function cardScope(items, which) {
  const selected = cardSubset(items, which);
  return which === "batch" ? selected.slice(0, Number($("cdBatchSize").value)) : selected;
}
function cardEstimate(rows) {
  if (!baseline || !rows.length) return "";
  const bytes = packagedFiles(baseline.files).reduce((n, f) => n + f.blob.size, 0);
  return size(rows.length * bytes + rows.reduce((n, x) => n + x.bytes, 0)) + " of files before ZIP overhead";
}
function baselineCautions(b = baseline) {
  if (!b) return [];
  const list = packagedFiles(b.files);
  const alerts = [];
  if (list.every((f) => /\.(?:txt|md|csv|rtf|pdf)$/i.test(f.path) || !f.blob.size))
    alerts.push("Only documents or empty files found. Check for a complete sync export before preparing media.");
  const roots = new Set(list.map((f) => f.path.split("/")[0]));
  if (roots.size === 1 && list.every((f) => f.path.includes("/")))
    alerts.push("All baseline files are inside " + [...roots][0] + "/. Check that the selected folder is the card root.");
  return alerts;
}
function reviewWarnings(fleetWarnings = []) {
  return [baselineDiffersWarning(), ...baselineCautions(), ...fleetWarnings].filter(Boolean);
}
function cardSummaryWarning(r) {
  const warnings = r.switches && r.switches.length ? checkSwitchRows(r, r.switches).warnings : [];
  return reviewWarnings(warnings).join("\n");
}
function cardFilesEqual(actual, expected) {
  if (actual.length !== expected.length) return false;
  const records = new Map(expected.map((f) => [f.path, f]));
  return actual.every((f) => {
    const ref = records.get(f.path);
    return ref && f.size === ref.size && f.sha256 === ref.sha256;
  });
}
async function checkReadback(files, targets) {
  checkFiles(files);
  const root = files.find((f) => f.path === "editcontent.txt");
  if (!root) throw Error("Missing editcontent.txt at the root. Extract the contents directly into the selected folder.");
  const fp = await fingerprintFiles(files, "Checking card");
  const config = fp.files.find((f) => f.path === "editcontent.txt");
  if (mediaDigest({ fingerprint: fp }) !== mediaDigest(baseline)
      || !cardFilesEqual(packagedFiles(fp.files), packagedFiles(baseline.fingerprint.files)))
    throw Error("Card files differ from the loaded baseline. Check for missing, extra or changed files.");
  const matches = targets.filter((x) => x.sha256 === config.sha256 && previewByteLength(x.text) === config.size);
  if (matches.length !== 1)
    throw Error(matches.length ? "Identical outputs. Choose one target switch before checking." : "No matching editcontent.txt for the selected switch or fleet.");
  return matches[0];
}
