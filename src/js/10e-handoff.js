// Offline handoff. The selected files are read through File objects only.
// Keep the config history, card queue and operator's equipment notes separate.
let lastProjectCopy = "";
let cardSearchData = [];
let cardViewRecipe = null;
let verificationContext = "";
function clearReadbackReport() {
  const result = $("verificationResult");
  result.hidden = true;
  result.replaceChildren();
}
function readbackScope(r, rows, target = buildTarget(r)) {
  return JSON.stringify([r.id, r.model, !!r.example, teamPolicies, policyDraft, editorPending, $("verifyTarget").value,
    baseline && [baseline.model, baseline.version, mediaDigest(baseline)],
    target.sha256, rows.map((x) => [x.row.id, x.host, x.ip, x.sha256, cardRowBad(x)])]);
}
let verificationMenuKey = "";
const CARD_JOB_LABELS = { new: "Needs ZIP", changed: "Rebuild", requested: "Requested", detached: "Load baseline" };
function cardJobCell(st) {
  const checked = st.state === "verified";
  const kind = checked ? "ok" : st.state === "changed" || st.state === "requested" ? "warn" : st.state === "new" ? "new" : "muted";
  const label = checked ? "Verified " + st.job.checked :
    st.state === "requested" && st.job.failed ? "Recheck failed" : CARD_JOB_LABELS[st.state];
  return el("td", { className: "cd-files", title: st.reason },
    el("span", { className: "pill pill-" + kind }, label),
    st.state === "changed" ? el("small", {}, st.reason) :
      st.job && st.state !== "detached" ? el("small", {}, formatExportAt(st.job.at)) : null);
}
function applyCardFilter() {
  const q = $("cdSearch").value.toLowerCase().trim(), filter = $("cdFilter").value;
  const trs = $("cdRows").children;
  let visible = 0;
  for (let i = 0; i < cardSearchData.length; i++) {
    const row = cardSearchData[i];
    const keep = (!q || row.terms.includes(q)) && (filter === "all" || (filter === "bad" && row.bad) ||
      (filter === "todo" && row.todo) || row.state === filter);
    if (trs[i]) trs[i].hidden = !keep;
    if (keep) visible++;
  }
  $("cdVisible").textContent = visible + " / " + cardSearchData.length + " shown. Filters only change the view.";
}
function renderCardPlan(r, items, gates, textGates) {
  if (cardViewRecipe !== r) {
    clearReadbackReport();
    cardViewRecipe = r;
    $("cdSearch").value = "";
    $("cdFilter").value = "all";
    verificationMenuKey = "";
    $("verifyTarget").value = "fleet";
  }
  const rows = items.map((i) => i.x);
  const n = items.length;
  const need = cardSubset(items, "changed").length, retry = cardSubset(items, "retry").length;
  const count = (key) => items.filter(({ st }) => st.state === key).length;
  const bad = items.filter(({ x }) => cardRowBad(x));
  const totals = [
    ["total", n, n === 1 ? "switch" : "switches"], ["ok", count("verified"), "verified"],
    ["warn", retry, "requested, unverified"], ["new", need, "need ZIPs"],
    ["muted", count("detached"), "need baseline"], ["bad", bad.length, "with errors"],
  ];
  $("cdSummary").replaceChildren(...totals.filter(([, num]) => num).map(([cls, num, label]) =>
    el("span", { className: "sum-" + cls }, num + " " + label)));
  const batch = cardScope(items, "batch");
  $("cdChanged").textContent = "New or changed ZIPs (" + need + ")";
  $("cdRetry").textContent = "Retry unverified (" + retry + ")";
  $("cdBatch").textContent = "Next batch (" + batch.length + ")";
  $("cdEstimate").textContent = n && baseline ?
    "All " + n + " ZIPs · " + cardEstimate(rows) + " · plus manifest" :
    "Text-only ZIP leaves the card queue unchanged.";
  for (const [id, mode, label] of [
    ["cdAll", "all", "One SD-card ZIP per switch, plus a manifest"],
    ["cdChanged", "changed", "Cards with no matching SD request or read-back"],
    ["cdRetry", "retry", "Request matching but unverified ZIPs again"],
    ["cdBatch", "batch", "Request the next new or changed cards, in switch order"],
    ["cdText", "text", "One ZIP holding every editcontent.txt (no baseline files, so no baseline is needed)"],
  ]) {
    const group = cardScope(items, mode), failed = group.filter(({ x }) => cardRowBad(x));
    const holds = mode === "text" ? textGates : gates;
    const why = !n ? "No switches to export yet." :
      holds.length ? "Export blocked: " + holds.map(gateLabel).join(" · ") :
      failed.length ? "Rows with errors: " + badRowsSummary(failed.map(({ x }) => x)) :
      !group.length ? "No switches match this action." : busy ? "An export is running." : "";
    $(id).title = why || label;
    $(id).disabled = !!why;
  }
  cardSearchData = items.map(({ x, st }) => ({
    bad: cardRowBad(x), todo: needsCard(st), state: st.state,
    terms: [x.host, x.ip, ...(x.recipe.ports || []).map((port) => port.description || "")].join("\n").toLowerCase(),
  }));
  applyCardFilter();
  const signature = JSON.stringify(rows.map((x) => [x.row.id, x.host, x.ip]));
  if (signature !== verificationMenuKey) {
    const menu = $("verifyTarget");
    const previous = verificationMenuKey && !(n && verificationMenuKey === "[]") && menu.value;
    verificationMenuKey = signature;
    menu.replaceChildren(
      ...(n ? [new Option("All listed switches", "fleet")] : []),
      new Option("Build · one switch", "build"),
      ...rows.map((x) => new Option(x.n + " · " + (x.host || x.ip || "Switch " + x.n), cardJobKey(x))),
    );
    if (previous && [...menu.options].some((o) => o.value === previous)) menu.value = previous;
  }
  const target = buildTarget(r);
  const key = readbackScope(r, rows, target);
  if (key !== verificationContext) {
    clearReadbackReport();
    verificationContext = key;
  }
  const buildState = cardJobState(r, target);
  $("buildEvidence").textContent = buildState.job ? "Build · " + (target.host || "one switch") + " · " +
    (buildState.state === "verified" ? "Verified " + buildState.job.checked : CARD_JOB_LABELS[buildState.state]) + " · " + buildState.reason : "";
  renderFieldStatus(r, rows);
  renderReadbackControls(r, rows, gates);
}
function renderReadbackControls(r, rows, gates) {
  const problem = gates.length ? "File checks need a tested recipe and matching baseline. " + gateLabel(gates[0]) :
    !verificationTargets(r, rows).some((x) => !cardRowBad(x)) ? "Resolve errors for this target or select a different switch." : "";
  $("verificationWhy").hidden = !problem;
  $("verificationWhy").textContent = problem;
  for (const id of ["verifyZips", "verifyFolder"]) {
    $(id).disabled = busy || !!problem;
    $(id).setAttribute("aria-describedby", "verificationWhy");
    $(id).closest("label").title = problem;
  }
}
$("cdBatchSize").addEventListener("change", () => renderCards());
$("cdFilter").addEventListener("change", applyCardFilter);
$("cdSearch").addEventListener("input", applyCardFilter);
function verificationTargets(r, rows) {
  const key = $("verifyTarget").value;
  if (key === "build") return [buildTarget(r)];
  return key === "fleet" ? rows : rows.filter((x) => cardJobKey(x) === key);
}
function readbackReport(count, details, failed) {
  const result = $("verificationResult");
  result.replaceChildren(el("strong", {}, count + " matched · " + failed + " unmatched"),
    el("ul", {}, details.slice(0, 30).map((s) => el("li", {}, s))),
    ...(details.length > 30 ? [el("p", {}, "Showing the first 30 results. Review remaining switches in the table.")] : []));
  result.classList.toggle("warning", !!failed);
  result.hidden = false;
  message("Read-back: " + count + " matched · " + failed + " unmatched. " +
    (failed ? "Review the file results in Cards. " : "") + "Only file content was checked.");
}
function verifySelectedFiles(input, folder) {
  const sources = [...input.files];
  input.value = "";
  if (!sources.length || busy) return;
  clearReadbackReport();
  return run(async () => {
    const r = current(), originalMedia = baseline;
    const errors = blockers(r);
    if (errors.length) throw Error(errors.map(gateLabel).join(" · "));
    if (!folder && sources.length > CONFIG.MAX_FLEET_ROWS) throw Error("Select at most " + CONFIG.MAX_FLEET_ROWS + " ZIPs.");
    await ensureCardFingerprint();
    if (current() !== r || baseline !== originalMedia) throw Error("The workspace changed. Select the files again.");
    const rows = checkSwitchRows(r, r.switches || []).rows, scope = readbackScope(r, rows);
    const targets = verificationTargets(r, rows).filter((x) => !cardRowBad(x));
    if (!targets.length) throw Error("Select a target with passing configuration and policy checks.");
    const results = [], matched = new Map(), failures = [];
    const list = folder ? [sources] : sources;
    for (const item of list) {
      const label = folder ? "Selected folder" : item.name;
      try {
        const files = folder ? item.map((f) => ({ path: f.webkitRelativePath.split("/").slice(1).join("/"), blob: f })) :
          await unzip(item);
        const x = await checkReadback(files, targets);
        const k = cardJobKey(x);
        if (matched.has(k)) throw Error("Duplicate copy of the same switch. Only one was counted.");
        matched.set(k, x);
        results.push(label + " → " + (x.host || (x.row ? "Switch " + x.n : "Build")) + " · " + files.length + " files match");
      } catch (e) {
        failures.push(label + " · " + e.message);
      }
    }
    // Apply results as one change after the very last file read. A delayed rail
    // refresh or another workspace load must never attach an obsolete result.
    if (current() !== r || baseline !== originalMedia || blockers(r).length ||
        scope !== readbackScope(r, checkSwitchRows(r, r.switches || []).rows))
      throw Error("Settings changed during the file check. No result was recorded. Select the files again.");
    for (const x of matched.values()) {
      const st = cardJobState(r, x);
      const jobId = st.state === "requested" || st.state === "verified" ? st.job.jobId : crypto.randomUUID();
      rememberCard(r, x, jobId, folder ? "folder" : "ZIP");
    }
    // A failed recheck of an identified target supersedes a previous success.
    // Never guess which of several targets an unmatched file was intended for.
    const failedCount = failures.length;
    const previous = !matched.size && failedCount && targets.length === 1 && cardJobState(r, targets[0]);
    if (previous && previous.state === "verified") {
      previous.job.checked = "";
      previous.job.failed = true;
      previous.job.at = new Date().toISOString();
      failures.push("The previous verification of this target no longer counts. Check the files or retry.");
    }
    if (matched.size || previous?.state === "verified") touchAndAutosaveNow();
    verificationContext = scope;
    readbackReport(matched.size, failures.concat(results), failedCount);
  });
}
$("verifyZips").onchange = (e) => verifySelectedFiles(e.target, false);
$("verifyFolder").onchange = (e) => verifySelectedFiles(e.target, true);

// Equipment observations can identify real devices or operators. Hand them off
// only by explicit opt-in on the next package. Project saves are full local copies.
let teamWorkspace = null;
function showTeamObservationOption() {
  const present = recipes.some((r) => r.fieldTests && Object.keys(copyLiveEvidence(r).fieldTests).length);
  if (teamWorkspace !== recipes || !present) $("teamObservations").checked = false;
  teamWorkspace = recipes;
  $("teamObservationsOption").hidden = !present;
}
function teamProjectPayload() {
  const p = project();
  const include = teamWorkspace === recipes && $("teamObservations").checked;
  $("teamObservations").checked = false;
  if (!include) p.recipes = p.recipes.map(({ fieldTests: _local, ...recipe }) => recipe);
  return p;
}
// The loaded inventory, reference and most recently generated project copy are distinct.
function renderBaselineHealth() {
  showTeamObservationOption();
  const fp = baseline && baseline.fingerprint;
  const ref = baselineExpected && baselineExpected.fingerprint;
  const container = $("mediaHealth");
  const alerts = baselineCautions();
  const lines = [];
  if (fp) lines.push("Loaded · " + fp.digest.slice(0, 16) + "… · file checks only. Hardware and boot untested.");
  if (ref) lines.push("Reference · " + ref.digest.slice(0, 16) + "…" + (fp ? fp.digest === ref.digest ? " · files match" : " · files differ" : ""));
  if (lastProjectCopy) lines.push("Last generated project copy · " + lastProjectCopy.slice(0, 16) + "…");
  container.replaceChildren(...lines.map((s) => el("p", { className: "muted" }, s)),
    ...alerts.map((s) => el("p", { className: "notice warning" }, s)));
  $("compareBaseline").disabled = !fp || !ref;
  $("adoptBaseline").disabled = !fp || !!(ref && ref.digest === fp.digest && baseline.model === baselineExpected.model && baseline.version === baselineExpected.version);
}
function inventoryReview() {
  const ref = baselineExpected && baselineExpected.fingerprint, now = baseline.fingerprint;
  const body = el("div", {}, el("p", {}, baseline.model + " / " + baseline.version + " · " + now.fileCount + " files · " + size(now.totalBytes)),
    el("p", {}, "Loaded SHA-256"), el("code", {}, now.digest));
  if (ref) {
    const cmp = compareFingerprints(ref, now);
    body.append(el("p", {}, "Reference SHA-256"), el("code", {}, ref.digest), el("p", {}, cmp.summary));
    if (!cmp.same && (!ref.files || !now.files)) body.append(el("p", {}, "Per-file hashes are unavailable in this reference."));
    for (const [name, list] of [["Changed", cmp.changed], ["Added", cmp.added], ["Missing", cmp.removed]]) {
      if (list.length) body.append(el("strong", {}, name + " (" + list.length + ")"), el("pre", {}, list.join("\n")));
    }
  }
  for (const caution of baselineCautions()) body.append(el("p", { className: "notice warning" }, caution));
  return body;
}
$("compareBaseline").onclick = () => infoDialog("Baseline inventory", inventoryReview());
$("adoptBaseline").onclick = async () => {
  if (!baseline || !baseline.fingerprint) return;
  const body = inventoryReview();
  body.append(el("p", {}, "Use these exact files as the reference for this workspace? Save a project copy to carry it forward. This does not certify a working switch."));
  if (!(await confirmDialog("Use loaded inventory as reference?", body, { ok: "Use as reference", focusOk: false }))) return;
  baselineExpected = baselineRecord(baseline);
  baseline.compare = compareFingerprints(baselineExpected.fingerprint, baseline.fingerprint);
  touchAndAutosaveNow();
  renderBaseline();
  renderPreview();
  updateRail();
  message("Baseline reference updated. Save a project copy to keep the new fingerprint.");
};

// Private operator records refer to exact inputs. They never become configuration lines.
function fieldRecordMatches(entry, x) {
  return !!(entry && baseline && entry.model === x.recipe.model && entry.model === baseline.model && entry.label === baseline.version &&
    entry.media === mediaDigest(baseline) && entry.text === x.sha256 && entry.host === x.host && entry.ip === x.ip);
}
function renderFieldStatus(r, rows) {
  const targets = verificationTargets(r, rows);
  const x = targets.length === 1 && targets[0];
  const entry = x && r.fieldTests && Object.hasOwn(r.fieldTests, cardJobKey(x)) ? r.fieldTests[cardJobKey(x)] : null;
  const currentRecord = x && fieldRecordMatches(entry, x);
  $("fieldStatus").textContent = !x ? "Select one switch or Build above to record a test." :
    currentRecord ? "Operator report · " + entry.outcome + " · " + formatExportAt(entry.at) + " · " + entry.device +
      (entry.note ? " · " + entry.note : "") :
    entry ? "Untested for these inputs. The previous record refers to a different configuration, baseline or label." :
    "Untested. No device result has been recorded for this target.";
  $("recordField").disabled = busy || !x || !mediaDigest(baseline) || r.example || !!blockers(r).length || cardRowBad(x);
  $("fieldSheet").disabled = busy || !targets.length;
}
function validateFieldTests(r, notes) {
  const entries = r.fieldTests;
  if (entries === undefined) return;
  r.fieldTests = {};
  const keys = new Set(["build", ...(r.switches || []).map((row) => "row/" + row.id)]);
  let bad = !entries || typeof entries !== "object" || Array.isArray(entries);
  if (!bad) for (const [id, t] of Object.entries(entries)) {
    if (!keys.has(id)) continue;
    if (!t || ![t.at, t.model, t.label, t.device, t.note, t.host, t.ip, t.media, t.text].every((v) =>
        typeof v === "string" && v.length <= 600 && !singleLineBad(v)) || !t.device.trim() || !Number.isFinite(Date.parse(t.at)) ||
        ![t.media, t.text].every((v) => /^[a-f0-9]{64}$/.test(v)) || !["Passed", "Failed", "Inconclusive"].includes(t.outcome)) {
      bad = true;
      continue;
    }
    const { at, model, label, device, note, host, ip, media, text, outcome } = t;
    r.fieldTests[id] = { at, model, label, device, note, host, ip, media, text, outcome };
  }
  if (bad) notes.push("An incomplete field observation was dropped. Review your equipment records.");
}
$("verifyTarget").onchange = () => {
  clearReadbackReport();
  const r = current(), rows = checkSwitchRows(r, r.switches || []).rows;
  renderFieldStatus(r, rows);
  renderReadbackControls(r, rows, blockers(r));
};
$("recordField").onclick = async () => {
  const r = current(), targets = verificationTargets(r, checkSwitchRows(r, r.switches || []).rows);
  if (targets.length !== 1 || blockers(r).length || cardRowBad(targets[0]) || !mediaDigest(baseline)) return;
  const x = targets[0], outcome = el("select", { id: "testOutcome" });
  for (const label of ["Inconclusive", "Failed", "Passed"]) outcome.add(new Option(label, label));
  const device = el("input", { id: "testDevice", maxLength: 140, placeholder: "Tested hardware and software version" });
  const note = el("input", { id: "testNote", maxLength: 500, placeholder: "Optional, no credentials" });
  const body = el("div", { className: "field-record-form" },
    el("p", {}, "Report an external device test for " + (x.host || "this switch") + " · " + baseline.model + " / " + baseline.version +
      ". This replaces any previous observation for this target. File verification is independent."),
    el("label", { htmlFor: device.id }, "Tested model and software"), device,
    el("label", { htmlFor: outcome.id }, "Observed outcome"), outcome,
    el("label", { htmlFor: note.id }, "Notes"), note);
  const ok = await showDialog({ title: "Record external test", body,
    actions: [{ label: "Cancel", value: false }, { label: "Record observation", value: true, primary: true, disabled: true }],
    onOpen: (dlg) => {
      const valid = () => { dlg.querySelector(".primary").disabled = !device.value.trim() || singleLineBad(device.value) || singleLineBad(note.value); };
      [device, note].forEach((input) => input.addEventListener("input", valid));
      device.focus();
    } });
  if (!ok) return;
  if (!r.fieldTests) r.fieldTests = {};
  r.fieldTests[cardJobKey(x)] = { at: new Date().toISOString(), model: r.model, label: baseline.version,
    host: x.host, ip: x.ip, media: mediaDigest(baseline), text: x.sha256, outcome: outcome.value, device: device.value.trim(), note: note.value.trim() };
  touchAndAutosaveNow();
  renderCards();
};
$("fieldSheet").onclick = () => {
  const r = current(), list = verificationTargets(r, checkSwitchRows(r, r.switches || []).rows);
  if (!list.length) return;
  const lines = ["SwitchCard " + RELEASE + " / local handoff checklist", "Private - keep with the work order, outside the card root.",
    "Model family: " + r.model, "Packaged baseline SHA-256: " + (mediaDigest(baseline) || "unavailable"),
    "Checks are reminders. A browser cannot verify boot or network reachability.", ""];
  for (const x of list) {
    const st = cardJobState(r, x);
    const rec = (r.fieldTests || {})[cardJobKey(x)];
    lines.push((x.n ? x.n + ". " : "Build / ") + (x.host || "(unnamed)") + "   " + (x.ip || ""),
      "editcontent.txt SHA-256: " + x.sha256, "File status: " + (cardRowBad(x) || blockers(r).length ? "Blocked for export" :
        st.state === "verified" ? "Verified " + st.job.checked :
          st.state === "requested" && st.job.failed ? "Recheck failed" : CARD_JOB_LABELS[st.state]),
      "Device test (operator report): " + (fieldRecordMatches(rec, x) ? rec.outcome + " / " + rec.at : "Untested"),
      "[ ] Confirm the target is factory-new or has been reset to defaults",
      "[ ] Confirm target, approved baseline, model, software and rollback plan",
      "[ ] Check extracted card root, editcontent.txt and baseline bytes in Cards",
      "[ ] Follow the approved spare-switch procedure and record boot and EEM results",
      "[ ] Confirm intended management, routing and port behavior before deployment", "");
  }
  download(new Blob([lines.join("\r\n")], { type: "text/plain;charset=utf-8" }), "switchcard-handoff-checklist.txt");
};
