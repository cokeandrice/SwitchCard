// --- v0.7.0 helpers: transliteration, team policy rules, export history + line diff, baseline
//     fingerprints, fleet export, interface-brief parsing, theme. Pure functions first; the ones
//     that touch the DOM say so. Event wiring stays in 10-events-boot.js. ---

// Common Latin-1 letters and typographic punctuation -> printable ASCII. German umlauts use the
// ue/oe/ae/ss convention; other accented letters lose their marks (NFKD); dashes, quotes and odd
// spaces become their ASCII forms; invisible characters vanish. Anything else is left alone and
// still blocks export, so the helper never hides a character it cannot translate.
const TRANSLIT = Object.freeze({
  "ä": "ae", "ö": "oe", "ü": "ue", "Ä": "Ae", "Ö": "Oe", "Ü": "Ue", "ß": "ss",
  "æ": "ae", "Æ": "AE", "œ": "oe", "Œ": "OE", "ø": "o", "Ø": "O",
  "đ": "d", "Đ": "D", "ł": "l", "Ł": "L", "þ": "th", "Þ": "Th",
  "‐": "-", "‑": "-", "‒": "-", "–": "-", "—": "-", "−": "-", "·": "-", "•": "-",
  "‘": "'", "’": "'", "‚": "'", "‛": "'", "′": "'",
  "“": '"', "”": '"', "„": '"', "‟": '"', "″": '"',
  "…": "...", "×": "x", "«": "<<", "»": ">>", "‹": "<", "›": ">",
  " ": " ", " ": " ", " ": " ", "　": " ",
});
function transliterateAscii(s) {
  let out = "";
  for (const ch of String(s == null ? "" : s)) out += Object.hasOwn(TRANSLIT, ch) ? TRANSLIT[ch] : ch;
  out = out.replace(hiddenCharRe(), "");
  return out.normalize("NFKD").replace(/[̀-ͯ]/g, "");
}

// --- Team policy rules: "require <regex>" / "forbid <regex>" [  # note], one per line ---
// Matched line by line (case-insensitive) against the generated text without "!" comments and
// "no ..." lines. A failing OR invalid rule blocks export (fail closed); hints never block.
function parsePolicyLine(line) {
  const raw = String(line || "").trim();
  if (!raw || raw.startsWith("#")) return null;
  const m = /^(require|forbid|require-each|forbid-each)\s+(.+?)\s*$/i.exec(raw);
  if (!m) return { error: 'Rule must start with "require" or "forbid": ' + raw };
  let pattern = m[2],
    note = "";
  const hash = pattern.indexOf(" #");
  if (hash >= 0) {
    note = pattern.slice(hash + 2).trim();
    pattern = pattern.slice(0, hash).trim();
  }
  if (!pattern) return { error: "Rule has no pattern: " + raw };
  try {
    return { mode: m[1].toLowerCase(), pattern, note, re: new RegExp(pattern, "im") };
  } catch (e) {
    return { error: 'Invalid pattern "' + pattern + '": ' + (e && e.message ? e.message : e) };
  }
}
function policyViolations(text, rules) {
  const out = [];
  if (!(rules || []).length) return out;
  const body = positiveConfigText(text);
  let sections;
  for (const line of rules || []) {
    const p = parsePolicyLine(line);
    if (!p) continue;
    if (p.error) {
      out.push(p.error + " (fix or remove the rule)");
      continue;
    }
    if (p.mode.endsWith("-each")) {
      if (!sections) sections = interfacePolicySections(text);
      out.push(...perInterfaceViolations(p, sections));
      continue;
    }
    const hit = p.re.test(body);
    const why = p.note ? " (" + p.note + ")" : "";
    if (p.mode === "require" && !hit) out.push("required pattern not found: " + p.pattern + why);
    if (p.mode === "forbid" && hit) out.push("forbidden pattern present: " + p.pattern + why);
  }
  return out;
}

// --- Export history per recipe and hostname: the last exported text, for "changes since" ---
function exportHistoryKey(host) {
  const k = String(host || "").trim().toLowerCase();
  return k || null;
}
// Two records per export: r.exports keeps the text (bounded, for diffs; the v0.7.x format) and
// r.exportStates keeps only the hash (v0.8.0, up to MAX_FLEET_ROWS hostnames, for Cards states).
function recordExport(r, host, text) {
  const key = exportHistoryKey(host);
  if (!key) return;
  const at = new Date().toISOString(),
    sha256 = sha256Hex(text),
    name = String(host).trim();
  if (!r.exports || typeof r.exports !== "object") r.exports = {};
  r.exports[key] = { host: name, at, release: RELEASE, sha256, text };
  pruneExportHistory(r);
  if (!r.exportStates || typeof r.exportStates !== "object" || Array.isArray(r.exportStates)) r.exportStates = {};
  r.exportStates[key] = { host: name, at, release: RELEASE, sha256 };
  pruneExportStates(r);
}
// Newest MAX_FLEET_ROWS hash-only states; returns how many were dropped.
function pruneExportStates(r) {
  const entries = Object.entries(r.exportStates || {});
  if (entries.length <= CONFIG.MAX_FLEET_ROWS) return 0;
  entries.sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)));
  r.exportStates = Object.fromEntries(entries.slice(0, CONFIG.MAX_FLEET_ROWS));
  return entries.length - CONFIG.MAX_FLEET_ROWS;
}
// The last export of one hostname: whichever of the text entry (r.exports) and the hash-only state
// (r.exportStates) is newer, so an export made by v0.7.x (text only) still wins when it is newer.
// The result has `text` only when that text is the export it describes.
function lastExport(r, host) {
  const key = exportHistoryKey(host);
  if (!key) return null;
  const own = (o) => (o && typeof o === "object" && Object.hasOwn(o, key) ? o[key] : null);
  const t = own(r.exports),
    s = own(r.exportStates);
  if (!s) return t;
  if (t && String(t.at) >= String(s.at)) return t;
  if (t && t.sha256 === s.sha256) return { ...t, at: s.at, release: s.release };
  return { host: s.host, at: s.at, release: s.release, sha256: s.sha256 };
}
// Newest first; bounded by count and by total text size so autosave never outgrows storage.
function pruneExportHistory(r) {
  const entries = Object.entries(r.exports || {}).sort((a, b) => String(b[1].at).localeCompare(String(a[1].at)));
  const kept = {};
  let chars = 0;
  for (const [k, e] of entries) {
    const n = String(e.text || "").length;
    if (Object.keys(kept).length >= CONFIG.MAX_EXPORT_HISTORY || chars + n > CONFIG.MAX_EXPORT_HISTORY_CHARS) continue;
    kept[k] = e;
    chars += n;
  }
  r.exports = kept;
}

// --- Line diff (Myers, O(ND)). Returns [{ t: " " | "-" | "+", s }] or null when too large. ---
function lineDiff(aText, bText) {
  const split = (t) => String(t || "").replace(/\r\n/g, "\n").replace(/\n$/, "").split("\n");
  const a = split(aText),
    b = split(bText);
  const N = a.length,
    M = b.length,
    MAX = N + M;
  if (MAX > CONFIG.MAX_DIFF_LINES) return null;
  const off = MAX + 1;
  const v = new Int32Array(2 * MAX + 3);
  const trace = [];
  let done = false;
  for (let d = 0; d <= MAX && !done; d++) {
    if (d > CONFIG.MAX_DIFF_EDITS) return null;
    trace.push(v.slice(off - d - 1, off + d + 2)); // k in [-d-1, d+1] stored at k + d + 1
    for (let k = -d; k <= d; k += 2) {
      let x = k === -d || (k !== d && v[off + k - 1] < v[off + k + 1]) ? v[off + k + 1] : v[off + k - 1] + 1;
      let y = x - k;
      while (x < N && y < M && a[x] === b[y]) {
        x++;
        y++;
      }
      v[off + k] = x;
      if (x >= N && y >= M) {
        done = true;
        break;
      }
    }
  }
  const ops = [];
  let x = N,
    y = M;
  for (let d = trace.length - 1; d >= 0; d--) {
    const vv = trace[d],
      base = d + 1,
      k = x - y;
    const prevK = k === -d || (k !== d && vv[base + k - 1] < vv[base + k + 1]) ? k + 1 : k - 1;
    const prevX = vv[base + prevK],
      prevY = prevX - prevK;
    while (x > prevX && y > prevY) {
      ops.push({ t: " ", s: a[x - 1] });
      x--;
      y--;
    }
    if (d > 0) ops.push(x === prevX ? { t: "+", s: b[y - 1] } : { t: "-", s: a[x - 1] });
    x = prevX;
    y = prevY;
  }
  return ops.reverse();
}
// DOM: the "Changes since the last export" panel under the preview (Build).
function renderDiffPanel(r, g) {
  const panel = $("diffPanel");
  if (!panel) return;
  const prev = lastExport(r, r.values && r.values.HOSTNAME);
  if (!prev || g.errors.length) {
    panel.hidden = true;
    return;
  }
  panel.hidden = false;
  fillDiff($("diffSummary"), $("diffOut"), prev, g.text);
}
// Fills a summary line and a <pre> with the diff of one export-history entry against `text`
// (Build's panel and the Switches side panel).
function fillDiff(summary, out, prev, text) {
  out.replaceChildren();
  const when = " (" + formatSavedAt(prev.at) + ", v" + prev.release + ")";
  if (typeof prev.text !== "string") {
    // Hash-only state: the text fell out of the bounded history (MAX_EXPORT_HISTORY per recipe).
    const now = sha256Hex(text);
    if (now === prev.sha256) {
      summary.textContent = "Identical to the last export for " + prev.host + when;
      out.textContent = "No differences.";
      return;
    }
    summary.textContent = "Changed since the last export for " + prev.host + when;
    out.textContent = "No stored text to compare — the card changed since " + formatSavedAt(prev.at) + "; SHA-256 old " +
      prev.sha256.slice(0, 16) + "…, new " + now.slice(0, 16) + "…. Only the last " + CONFIG.MAX_EXPORT_HISTORY +
      " exported texts per recipe are kept for comparison.";
    return;
  }
  if (prev.text === text) {
    summary.textContent = "Identical to the last export for " + prev.host + when;
    out.textContent = "No differences.";
    return;
  }
  const ops = lineDiff(prev.text, text);
  if (!ops) {
    summary.textContent = "Changed since the last export for " + prev.host + when;
    out.textContent = "Too large to diff here; compare the SHA-256 values instead (last export " + prev.sha256.slice(0, 16) + "…).";
    return;
  }
  let added = 0,
    removed = 0;
  const keep = new Set();
  ops.forEach((o, i) => {
    if (o.t === " ") return;
    for (let j = Math.max(0, i - 2); j <= Math.min(ops.length - 1, i + 2); j++) keep.add(j);
  });
  const frag = document.createDocumentFragment();
  let last = -1;
  ops.forEach((o, i) => {
    if (!keep.has(i)) return;
    if (last >= 0 && i !== last + 1) frag.append(document.createTextNode("…\n"));
    const span = document.createElement("span");
    if (o.t === "+") {
      span.className = "add";
      added++;
    } else if (o.t === "-") {
      span.className = "del";
      removed++;
    }
    span.textContent = o.t + " " + o.s + "\n";
    frag.append(span);
    last = i;
  });
  out.append(frag);
  summary.textContent = "Changes since the last export for " + prev.host + when + " · +" + added + " / -" + removed + " lines";
}

// --- Baseline fingerprints: per-file SHA-256 plus one digest over the sorted list ---
function hexOf(buf) {
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("");
}
async function fingerprintFiles(files, label) {
  const list = [];
  let total = 0;
  for (let i = 0; i < files.length; i++) {
    const f = files[i];
    const buf = await f.blob.arrayBuffer();
    const sha = crypto.subtle ? hexOf(await crypto.subtle.digest("SHA-256", buf)) : sha256Bytes(new Uint8Array(buf));
    list.push({ path: f.path, size: f.blob.size, sha256: sha });
    total += f.blob.size;
    if (i % 25 === 0 || i === files.length - 1) {
      message((label || "Fingerprinting") + " " + (i + 1) + " / " + files.length + ": " + f.path);
      await new Promise((r) => setTimeout(r, 0));
    }
  }
  return { fileCount: list.length, totalBytes: total, ...orderedInventory(list) };
}
// Use the SD receipt's existing serialization. Preserve case and Unicode spelling.
// Sorting a copy also leaves a legacy record in its original writer's order.
function orderedInventory(list) {
  const files = list.slice().sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const digest = sha256Hex(JSON.stringify(files.map((f) => [f.path, f.size, f.sha256])));
  return { files, digest };
}
function fingerprintDigest(list) {
  return orderedInventory(list).digest;
}
// What Save project / team package record for a loaded baseline: metadata and hashes, never bytes.
function baselineRecord(b) {
  const rec = { model: b.model, version: b.version };
  if (b.fingerprint && typeof b.fingerprint.digest === "string") {
    rec.fingerprint = { fileCount: b.fingerprint.fileCount, totalBytes: b.fingerprint.totalBytes, digest: b.fingerprint.digest };
    if (Array.isArray(b.fingerprint.files) && b.fingerprint.files.length <= CONFIG.MAX_FINGERPRINT_FILES)
      rec.fingerprint.files = b.fingerprint.files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 }));
  }
  return rec;
}
function validInventorySummary(fp) {
  return !!fp && typeof fp.digest === "string" && /^[0-9a-f]{64}$/.test(fp.digest) &&
    Number.isSafeInteger(fp.fileCount) && fp.fileCount > 0 && fp.fileCount <= CONFIG.MAX_BASELINE_FILES &&
    Number.isSafeInteger(fp.totalBytes) && fp.totalBytes >= 0 && fp.totalBytes <= MAX &&
    (fp.files === undefined || (Array.isArray(fp.files) && fp.files.length === fp.fileCount));
}
function consistentInventory(fp, projectVersion, notes) {
  if (!validInventorySummary(fp)) return false;
  if (fp.files === undefined) return true; // large inventories have only a digest to compare
  if (fp.files.some((f) => !f || !Number.isSafeInteger(f.size) || f.size < 0 ||
      typeof f.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(f.sha256)) ||
      fp.files.reduce((n, f) => n + f.size, 0) !== fp.totalBytes) return false;
  try { checkFilePaths(fp.files); } catch { return false; }
  const exact = fingerprintDigest(fp.files);
  if (fp.digest === exact) return true;
  // v5 hashed lower-case paths in the saving browser's locale order. Check the
  // stored sequence, then upgrade only with an explicit schema and the full list.
  // Without a schema retain that old digest for manual review. It cannot match
  // an exact inventory, even if every filename happens to be lower-case.
  if (projectVersion !== undefined && projectVersion !== 5) return false;
  const legacy = sha256Hex(fp.files.map((f) => f.path.toLowerCase() + "\n" + f.size + "\n" + f.sha256).join("\n"));
  if (fp.digest !== legacy) return false;
  if (projectVersion === 5) {
    fp.digest = exact;
    if (notes) notes.push("Updated the v5 baseline fingerprint using the exact filenames in its saved inventory.");
  }
  return true;
}
function compareFingerprints(expected, actual) {
  if (!expected || !actual) return null;
  const res = { same: false, added: [], removed: [], changed: [] };
  if (!validInventorySummary(expected) || !validInventorySummary(actual)) {
    res.summary = "DIFFERS from the project's recorded baseline (incomplete fingerprint, manual review required)";
    return res;
  }
  const sameRecord = expected.digest === actual.digest && expected.fileCount === actual.fileCount &&
    expected.totalBytes === actual.totalBytes;
  if (Array.isArray(expected.files) && Array.isArray(actual.files)) {
    const em = new Map(expected.files.map((f) => [f.path, f]));
    const am = new Map(actual.files.map((f) => [f.path, f]));
    for (const [k, f] of am) {
      if (!em.has(k)) res.added.push(f.path);
      else if (em.get(k).sha256 !== f.sha256 || em.get(k).size !== f.size) res.changed.push(f.path);
    }
    for (const [k, f] of em) if (!am.has(k)) res.removed.push(f.path);
    if (res.changed.length || res.added.length || res.removed.length) {
      res.summary = "DIFFERS from the project's recorded baseline (" + res.changed.length + " changed, " +
        res.added.length + " added, " + res.removed.length + " missing)";
      return res;
    }
    if (!sameRecord || em.size !== expected.fileCount || am.size !== actual.fileCount) {
      res.summary = "DIFFERS from the project's recorded baseline (the stored fingerprint needs manual review before adoption)";
      return res;
    }
  } else if (!sameRecord) {
    res.summary = "DIFFERS from the project's recorded baseline (" + expected.fileCount + " files recorded, " +
      actual.fileCount + " loaded, no full inventory to compare). Review the original folder manually before adoption";
    return res;
  }
  res.same = true;
  res.summary = "matches the project's recorded baseline";
  return res;
}

// --- Fleet: one recipe, many switches. Values per switch come from a CSV; everything else
//     (template, ports, checks, gates) is exactly the single-card path. ---
// --- Fleet CSV helpers (v0.7.1): column order, CSV text, "Duplicate switch" rows ---
// Per-switch values first (HOSTNAME, MGMT_IP), then the usual management fields, then any other
// field the recipe binds, in template order.
function fleetColumns(r) {
  const dkeys = deviceKeys(r);
  const first = CONFIG.FLEET_COLUMN_ORDER.filter((k) => dkeys.includes(k));
  return first.concat(dkeys.filter((k) => !first.includes(k)));
}
// One CSV cell: quoted when it holds a delimiter, a quote, a line break or edge spaces.
function csvCell(v) {
  const s = String(v == null ? "" : v);
  return /[",;\t\r\n]|^\s|\s$/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
function toCsv(columns, rows) {
  const lines = rows.map((row) => {
    const cells = columns.map((c) => csvCell(row[c]));
    // An all-inherited switch is still a row, distinct from an empty spreadsheet line.
    if (cells.length && cells.every((v) => v === "")) cells[0] = '""';
    return cells.join(",");
  });
  return [columns.map(csvCell).join(","), ...lines].join("\n") + "\n";
}
// "SW-01" + 1 -> "SW-02", "SW-09" + 1 -> "SW-10", "SW-99" + 1 -> "SW-100": leading zeros keep their
// width. null when the text does not end in a digit.
function bumpTrailingNumber(s, by) {
  const m = /^(.*?)(\d+)$/.exec(String(s == null ? "" : s));
  if (!m) return null;
  return m[1] + (BigInt(m[2]) + BigInt(by)).toString().padStart(m[2].length, "0");
}
// Rows for "Duplicate switch": row 1 is the switch on the page, every further row counts the
// trailing number of HOSTNAME and MGMT_IP up by one. Only those two columns are written, so every
// other value keeps following Device details. Returns { columns, rows } or { error }.
function fleetCopyRows(r, count) {
  const n = Number(String(count == null ? "" : count).trim());
  if (!Number.isInteger(n) || n < 2 || n > CONFIG.MAX_FLEET_ROWS)
    return { error: "Enter a number of switches from 2 to " + CONFIG.MAX_FLEET_ROWS + " (the switch on this page counts as one)." };
  const dkeys = deviceKeys(r);
  const values = r.values || {};
  const columns = [];
  let host = null,
    ipStart = null;
  if (dkeys.includes("HOSTNAME")) {
    host = String(values.HOSTNAME || "").trim();
    if (!host) return { error: "Fill in Hostname in Device details first; each copy counts its trailing number up." };
    if (bumpTrailingNumber(host, 0) === null)
      return {
        error: 'Hostname "' + host + '" does not end in a number, so there is nothing to count up. Rename it (for example ' + host + "-01) and try again.",
      };
    columns.push("HOSTNAME");
  }
  if (dkeys.includes("MGMT_IP")) {
    const ip = String(values.MGMT_IP || "").trim();
    if (!ipv4(ip)) return { error: "Enter a valid Management IP in Device details first; each copy counts it up by one." };
    ipStart = ipToInt(ip);
    const last = ipStart + n - 1;
    if (last > 0xffffffff) return { error: "Counting " + n + " addresses up from " + ip + " runs past 255.255.255.255." };
    // SVI designs share one management subnet, so every copy must stay a usable host inside it.
    // In Loopback mode each switch owns its /32; there is no shared subnet to stay inside.
    const mask = String(values.MGMT_MASK || "").trim();
    const loopback = usesMgmtInterface(r) && mgmtInterfaceMode(r) === "loopback";
    if (!loopback && dkeys.includes("MGMT_MASK") && contiguousMask(mask)) {
      const prefix = maskPrefix(mask);
      if (prefix >= 1 && prefix <= 30) {
        const sn = subnetOf(ip, prefix);
        const lastUsable = sn.bcast - 1;
        const where = intToIp(sn.net) + "/" + prefix;
        if (ipStart <= sn.net || ipStart > lastUsable)
          return { error: "Management IP " + ip + " is not a usable host address of " + where + "; fix it in Device details first." };
        if (last > lastUsable) {
          const fit = lastUsable - ipStart + 1;
          return {
            error: "Only " + fit + " switch" + (fit === 1 ? "" : "es") + " fit between " + ip + " and " + intToIp(lastUsable) +
              ", the last usable address of " + where + ". Lower the number or start from a lower address.",
          };
        }
      }
    }
    columns.push("MGMT_IP");
  }
  if (!columns.length)
    return { error: "This recipe has no Hostname or Management IP field to count up, so the copies would be identical. Paste your own CSV instead." };
  const rows = [];
  for (let i = 0; i < n; i++) {
    const row = {};
    if (host !== null) row.HOSTNAME = bumpTrailingNumber(host, i);
    if (ipStart !== null) row.MGMT_IP = intToIp(ipStart + i);
    rows.push(row);
  }
  return { columns, rows };
}
// Grey example for the empty Import CSV box: the recipe's own columns, row 1 with the values on the
// page, row 2 counted up with the other cells left empty (empty = same as Device details).
function fleetCsvExample(r) {
  const columns = csvFleetColumns(r);
  if (!columns.length) return { columns, text: "" };
  const values = r.values || {};
  const row1 = {},
    row2 = {};
  for (const k of columns) {
    const v = String(values[k] || "").trim();
    row1[k] = v || CONFIG.FLEET_EXAMPLE_VALUES[k] || k.toLowerCase().replace(/_/g, "-");
  }
  if (columns.includes("HOSTNAME")) row2.HOSTNAME = bumpTrailingNumber(row1.HOSTNAME, 1) || row1.HOSTNAME + "-02";
  if (columns.includes("MGMT_IP"))
    row2.MGMT_IP = ipv4(row1.MGMT_IP) && ipToInt(row1.MGMT_IP) < 0xffffffff ? intToIp(ipToInt(row1.MGMT_IP) + 1) : row1.MGMT_IP;
  return { columns, text: toCsv(columns, Object.keys(row2).length ? [row1, row2] : [row1]) };
}
// Writes the "Columns for this recipe: …" line into `line` (the Import CSV dialog on Switches);
// returns fleetCsvExample(r) for the text box's grey example.
function fillFleetColumnsLine(line, r) {
  const ex = fleetCsvExample(r);
  line.replaceChildren();
  if (!ex.columns.length) {
    line.textContent = "This recipe has no per-switch fields, so every card in a fleet would be the same.";
    return ex;
  }
  line.append("Columns for this recipe: ");
  ex.columns.forEach((c, i) => {
    if (i) line.append(", ");
    const code = document.createElement("code");
    code.textContent = c;
    line.append(code);
  });
  line.append(
    ". The header row names the columns you set per switch; a column you leave out, or an empty cell, takes the value from Device details.",
  );
  const firstPort = (r.interfaces || [])[0];
  if (firstPort && keys(r.template || "").includes("PORTS")) {
    line.append(" Port columns set one switch's ports: the interface plus description, role, vlan, ip or mask, for example ");
    const code = document.createElement("code");
    code.textContent = firstPort + " description";
    line.append(code, ". An empty cell keeps the port table.");
  }
  return ex;
}
// --- Port values from CSV (v0.7.2): shared by the fleet CSV and the port CSV on the page ---
const TRUNK_ATTRS = Object.freeze(["nativeVlan", "allowedVlans"]);
const PORT_ATTRS = Object.freeze(["role", "vlan", "description", "ip", "mask", ...TRUNK_ATTRS]);
const portCsvKey = (attr) => ({ nativeVlan: "native_vlan", allowedVlans: "allowed_vlans" })[attr] || attr;
const portScheduleKey = (attr) => portCsvKey(attr).toUpperCase();
// "Gi1/3", "gi1/3" or "GigabitEthernet1/3" -> the recipe's own interface name; null when unknown
// or ambiguous. A short family name must be the start of exactly one matching interface.
function resolvePortName(token, interfaces) {
  const t = String(token == null ? "" : token).trim();
  if (!t) return null;
  const list = interfaces || [];
  const exact = list.filter((n) => String(n).toLowerCase() === t.toLowerCase());
  if (exact.length) return exact.length === 1 ? exact[0] : null;
  const m = /^([A-Za-z-]+?)(\d+(?:\/\d+)*)$/.exec(t);
  if (!m) return null;
  const fam = m[1].toLowerCase();
  const hits = list.filter((n) => {
    const mm = /^([A-Za-z-]+?)(\d+(?:\/\d+)*)$/.exec(String(n));
    return mm && mm[2] === m[2] && mm[1].toLowerCase().startsWith(fam);
  });
  return hits.length === 1 ? hits[0] : null;
}
// A fleet CSV header such as "Gi1/3 description" -> { iface, attr }; null for ordinary columns.
function portColumnOf(raw, interfaces = []) {
  const m = /^([A-Za-z][A-Za-z0-9/.:_-]*)\s+(role|vlan|description|ip|mask|native_?vlan|allowed_?vlans|omitDescription|omitVlan|omitNativeVlan|omitAllowedVlans)$/i.exec(String(raw || "").trim());
  if (!m || (!/\d/.test(m[1]) && !resolvePortName(m[1], interfaces))) return null;
  const attr = m[2].toLowerCase().replace(/_/g, "");
  return { iface: m[1], attr: [...CSV_OMIT_ATTRS, ...TRUNK_ATTRS].find((k) => k.toLowerCase() === attr) || attr };
}
// Keep Build, per-switch overrides, schedules and the issue navigator in agreement.
// A custom role can consume a field even if its stock template never uses it.
function roleAcceptsPortValue(r, role, attr) {
  if (attr === "vlan" && (role === "access" || role === "trunk")) return true;
  if ((attr === "ip" || attr === "mask") && role === "routed") return true;
  const token = { ip: "PORT_IP", mask: "PORT_MASK", vlan: "VLAN" }[attr];
  return !token || (!!r && keys(r.template || "").includes("PORTS") && keys(r.roles?.[role] || "").includes(token));
}
// Role first, so a role's newly activated address fields can follow.
function applyPortCells(ports, cells, r) {
  const errors = [];
  for (const c of [...cells].sort((a, b) => PORT_ATTRS.indexOf(a.attr) - PORT_ATTRS.indexOf(b.attr))) {
    const p = ports.find((x) => x.name === c.name);
    if (!p) {
      errors.push(c.name + ": not in the port table.");
      continue;
    }
    const v = String(c.value == null ? "" : c.value);
    if (c.attr === "role") {
      const role = v.toLowerCase();
      if (!ROLE_NAMES.includes(role)) {
        errors.push(c.name + ': role "' + v + '" must be one of ' + ROLE_NAMES.join(", ") + ".");
        continue;
      }
      portTools.setRole(p, role, r || current());
    } else if (TRUNK_ATTRS.includes(c.attr) && p.role !== "trunk") {
      if (v) errors.push(c.name + ": " + portCsvKey(c.attr) + " requires the Trunk role.");
    } else p[c.attr] = v;
  }
  return errors;
}
// The port table as CSV (matched ports only), for editing in a spreadsheet and applying back.
function portTableCsv(r) {
  const ifaceSet = new Set((r.interfaces || []).map((n) => String(n).toLowerCase()));
  const ports = (r.ports || []).filter((p) => ifaceSet.has(String(p.name || "").toLowerCase()));
  const cols = ["INTERFACE", "ROLE", "VLAN", "DESCRIPTION"].concat(ports.some((p) => roleAcceptsPortValue(r, p.role, "ip") || roleAcceptsPortValue(r, p.role, "mask")) ? ["IP", "MASK"] : []);
  if (ports.some((p) => p.nativeVlan || p.allowedVlans)) cols.push(...TRUNK_ATTRS.map(portScheduleKey));
  return toCsv(cols, ports.map((p) => ({ INTERFACE: p.name,
    ...Object.fromEntries(PORT_ATTRS.map((a) => [portScheduleKey(a), p[a] || ""])) })));
}
const PORT_CSV_COLUMNS = Object.freeze({
  INTERFACE: "name", PORT: "name", NAME: "name", ROLE: "role", VLAN: "vlan", VLANS: "vlan",
  DESCRIPTION: "description", IP: "ip", PORT_IP: "ip", MASK: "mask", PORT_MASK: "mask",
  NATIVE_VLAN: "nativeVlan", ALLOWED_VLANS: "allowedVlans",
});
// Port CSV on the page: all or nothing. Returns { errors } or { errors: [], ports, changed, ... }
// with a new port list; the caller assigns it.
function applyPortCsv(r, text) {
  const parsed = parseCsv(text, { maxRows: MAX_PORTS });
  if (parsed.errors.length) return { errors: parsed.errors };
  if (parsed.header.includes("HOSTNAME")) return { errors: ["Use Port schedule on Switches for CSVs keyed by HOSTNAME and INTERFACE."] };
  if (!parsed.header.length) return { errors: ["Paste a CSV with a header row first."] };
  const map = parsed.header.map((h) => PORT_CSV_COLUMNS[h] || null);
  const nameIdx = map.indexOf("name");
  if (nameIdx < 0) return { errors: ["The header needs an INTERFACE column."] };
  const used = map.filter(Boolean);
  if (used.length === 1) return { errors: ["Include at least one port setting with INTERFACE."] };
  if (new Set(used).size !== used.length || new Set(parsed.header).size !== parsed.header.length) return { errors: ["Each column may appear only once."] };
  if (!parsed.rows.length) return { errors: ["The CSV has a header but no port rows."] };
  const ignored = parsed.header.filter((h, i) => !map[i]);
  const ports = csvRecipeCopy(r).ports;
  const seen = new Set(),
    cells = [],
    errors = [];
  parsed.rows.forEach((row, idx) => {
    const token = row[nameIdx] === undefined ? "" : row[nameIdx];
    const name = resolvePortName(token, r.interfaces);
    if (!name) {
      errors.push("Row " + parsed.lines[idx] + ", column " + (nameIdx + 1) + ': unknown or ambiguous interface "' + token + '" in this recipe.');
      return;
    }
    if (seen.has(name)) {
      errors.push("Row " + parsed.lines[idx] + ", column " + (nameIdx + 1) + ": " + name + " appears twice.");
      return;
    }
    seen.add(name);
    map.forEach((a, i) => {
      if (!a || a === "name") return;
      const value = csvPortValue(parsed, idx, i, a, errors);
      if (a === "role" && value && !ROLE_NAMES.includes(value.toLowerCase())) {
        errors.push("Row " + parsed.lines[idx] + ", column " + (i + 1) + " — " + name +
          ' role "' + value + '" must be one of ' + ROLE_NAMES.join(", ") + ".");
        return;
      }
      if (value !== "") cells.push({ name, attr: a, value });
    });
  });
  errors.push(...applyPortCells(ports, cells, r));
  if (errors.length) return { errors };
  const changed = Object.fromEntries(PORT_ATTRS.map((k) => [k, 0]));
  let portsChanged = 0;
  ports.forEach((p, i) => {
    const o = (r.ports || [])[i] || {};
    let any = false;
    for (const k of PORT_ATTRS)
      if (String(o[k] || "") !== String(p[k] || "")) {
        changed[k]++;
        any = true;
      }
    if (any) portsChanged++;
  });
  return { errors: [], ports, changed, portsChanged, rows: parsed.rows.length, ignored, warnings: parsed.warnings };
}
// SC-14. Only an explicit seed may include local values. Fictional samples include
// stand-ins for custom fields and port settings as well as the built-in example fields.
function fleetCsvTemplate(r, portMode, content = "headers") {
  const copy = csvRecipeCopy(r);
  const complete = portMode === "complete";
  const columns = csvFleetColumns(copy);
  if (complete && keys(copy.template || "").includes("PORTS")) {
    for (const k of deviceKeys({ ...copy, ports: ROLE_NAMES.map((role) => ({ role })) }))
      if (!columns.includes(k)) columns.push(k);
  }
  const seeded = content === "seeded";
  const samples = seeded ? [{}] : content === "fictional" ? [{}, {}] : [];
  samples.forEach((row, i) => {
    for (const k of columns)
      row[k] = seeded ? String((copy.values || {})[k] ?? "") : CONFIG.FLEET_EXAMPLE_VALUES[k] || "Sample " + (i + 1);
    if (!seeded && i) {
      if (columns.includes("HOSTNAME")) row.HOSTNAME = "EXAMPLE-SW-02";
      if (columns.includes("MGMT_IP")) row.MGMT_IP = "192.0.2.12";
    }
  });
  if (copy.routingDomain || copy.switches.some((row) => row.routingDomain)) {
    columns.push(CSV_DOMAIN_COLUMN);
    // A blank follows the recipe. Never include any real domain in a shareable example.
    for (const sample of samples) sample[CSV_DOMAIN_COLUMN] = "";
  }
  if (portMode !== "none" && keys(copy.template || "").includes("PORTS")) {
    const ports = copy.ports.slice(0, (copy.interfaces || []).length);
    const wantsAddress = (role) => ["ip", "mask"].some((a) => roleAcceptsPortValue(copy, role, a));
    const addressing = ports.some((p) => wantsAddress(p.role)) || copy.switches.some((row) =>
      Object.values(row.ports || {}).some((set) => set.role && wantsAddress(set.role.toLowerCase())));
    const membership = ports.some((p) => p.nativeVlan || p.allowedVlans) || copy.switches.some((row) =>
      Object.values(row.ports || {}).some((set) => TRUNK_ATTRS.some((a) => set[a] || set[CSV_OMIT[a]])));
    const attrs = complete ? PORT_ATTRS : portMode === "all"
      ? ["role", "vlan", "description"].concat(addressing ? ["ip", "mask"] : [], membership ? TRUNK_ATTRS : [])
      : ["description"];
    ports.forEach((p, n) => {
      for (const a of attrs) {
        const h = p.name + " " + portCsvKey(a);
        columns.push(h);
        samples.forEach((row, i) => {
          const example = { role: n ? "access" : "trunk", vlan: n ? "10" : "", description: "Example " + (i + 1) + " port " + (n + 1) };
          row[h] = seeded ? String(p[a] ?? "") : example[a] || "";
        });
      }
    });
  }
  return { columns, text: columns.length ? toCsv(columns, samples) : "" };
}
// Pure apart from reading teamPolicies: the fleet CSV as switch rows (09c-switches.js), checked
// exactly like the switch list. Keeps the v0.7.3 result shape.
function checkFleet(r, csvText) {
  const parsed = switchRowsFromCsv(r, csvText);
  const result = { errors: parsed.errors, warnings: parsed.warnings, rows: [], header: parsed.header };
  if (parsed.errors.length) return result;
  result.portCols = parsed.portCols;
  result.fields = csvFleetColumns(r, parsed.rows);
  const cols = parsed.portCols.map((label) => {
    const at = label.lastIndexOf(" ");
    return { name: label.slice(0, at), attr: label.slice(at + 1) };
  });
  const checked = checkSwitchRows(csvRecipeCopy(r, parsed.rows), parsed.rows);
  result.rows = checked.rows.map((x) => ({
    n: x.n,
    values: Object.fromEntries(result.fields.map((k) => [k, String(x.recipe.values[k] || "")])),
    inherited: result.fields.filter((k) => !x.row.values[k]),
    portCells: cols
      .filter((c) => (x.row.ports[c.name] || {})[c.attr] !== undefined)
      .map((c) => ({ name: c.name, attr: c.attr, value: x.row.ports[c.name][c.attr] })),
    host: x.host, ip: x.ip, errors: x.errors, policy: x.policy, warnings: x.warnings, text: x.text,
    sha256: x.sha256, lines: x.lines, bytes: x.bytes, recipe: x.recipe,
  }));
  result.warnings.push(...checked.warnings);
  return result;
}
// The running bulk card export ({ step: "Card n of N: file" }), or null. While it is set the other
// views stay closed (showView says why), so its progress and Cancel stay in sight and its pacing
// between downloads is never cut short.
let cardRun = null;
// Shown beside the progress for a few seconds after a click on another view during the run.
const CARD_RUN_NOTE = " · other views open again when this run ends (or use Cancel after this card)";
const RAIL_LOCK_TITLE = "A card export is running: other views open again when it ends (or use Cancel after this card).";
function lockRailForCardRun(on) {
  const rail = $("rail");
  rail.classList.toggle("rail-locked", on);
  for (const b of rail.querySelectorAll("button")) {
    const other = b.getAttribute("aria-current") !== "page";
    // run() disabled the rail; enabled here so a click explains the lock instead of doing nothing.
    b.disabled = on ? false : busy;
    // A class, not aria-disabled: the click must still reach showView, which says why it refuses.
    if (on && other) {
      b.classList.add("rail-off");
      b.dataset.lockTitle = b.title || "";
      b.title = RAIL_LOCK_TITLE;
    } else if (b.classList.contains("rail-off")) {
      b.classList.remove("rail-off");
      b.title = b.dataset.lockTitle || "";
      delete b.dataset.lockTitle;
    }
  }
}
// Bulk export of checked switch rows (checkSwitchRows or checkFleet results): asks in the write
// dialog, then one ZIP per switch plus the manifest, or one text-only ZIP; records each row in the
// recipe's export history. Resolves false when cancelled. Runs inside run().
async function exportSwitchCards(r, results, opts) {
  const textOnly = !!(opts && opts.textOnly);
  if (editorPending) throw Error("Apply recipe changes or Discard unapplied draft first.");
  // The text-only ZIP writes no baseline files: the baseline gates do not hold it (operator
  // round 7, as Save text only on Build); the draft, example, error and policy gates all do.
  const gates = blockers(r, null, { textOnly });
  if (gates.length) throw Error(gates[0]);
  if (!results.length) throw Error("No switches to export.");
  const bad = results.filter((x) => x.errors.length || x.policy.length);
  if (bad.length) throw Error("Rows with errors: " + badRowsSummary(bad) + "; nothing was exported.");
  if (!textOnly) await ensureCardFingerprint();
  const jobId = crypto.randomUUID();
  const n = results.length;
  const lines = [
    (textOnly ? "One text-only ZIP for " : "One SD-card ZIP for each of ") + n + " switch" + (n === 1 ? "" : "es"),
    "",
    "Recipe: " + r.name,
    "Baseline: " + (baseline ? baseline.model + " / " + baseline.version : "(none)"),
    baselineFingerprintLine(),
    "",
  ];
  // Padded columns, so rows 1-9 and 10+ line up in the monospace summary.
  const shown = results.slice(0, 20);
  const wN = Math.max(...shown.map((row) => String(row.n).length));
  const wHost = Math.max(...shown.map((row) => (row.host || "(no hostname)").length));
  const wIp = Math.max(...shown.map((row) => String(row.ip || "").length));
  for (const row of shown)
    lines.push(String(row.n).padStart(wN) + ". " + (row.host || "(no hostname)").padEnd(wHost) + "  " + String(row.ip || "").padEnd(wIp) + "  " +
      row.sha256.slice(0, 16) + "…  " + row.lines + " lines");
  if (n > 20) lines.push("… and " + (n - 20) + " more (all listed in the manifest).");
  lines.push("", "Every editcontent.txt is exactly the text checked for that row.");
  if (textOnly) lines.push("No baseline files are written (All card ZIPs writes the whole cards).");
  lines.push("", "Cancel = no download.");
  if (!textOnly) lines.push("Estimated size: " + cardEstimate(results), "Packaged baseline SHA-256: " + mediaDigest(baseline),
    "After requesting downloads, check the ZIPs or folders in Cards. Your browser can block downloads.");
  const ok = await writeDialog({
    title: textOnly ? "Export text-only ZIP?" : "Export SD-card ZIPs?",
    summary: lines.join("\n"),
    // The primary says what it writes: "Download 12 ZIPs + manifest" (final critics, round 12).
    primary: textOnly ? "Download ZIP" : "Download " + n + (n === 1 ? " ZIP" : " ZIPs") + " + manifest",
    warning: textOnly ? [baselineDiffersWarning(), ...checkSwitchRows(r, r.switches || []).warnings].filter(Boolean).join("\n") : cardSummaryWarning(r),
    // The dialog's switch table marks each card's state against its last export.
    rows: results.map((row) => ({ n: row.n, host: row.host, ip: row.ip, sha256: row.sha256, lines: row.lines,
      state: textOnly ? exportState(r, row.host, row.sha256, row.bound).state : cardJobState(r, row).state })),
  });
  if (!ok) {
    message(textOnly ? "Text-only export cancelled." : "Card export cancelled.");
    return false;
  }
  const when = new Date();
  const manifest = ["row\thostname\tmgmt_ip\tfile\teditcontent_sha256\tlines\tbytes\tartifact\tbaseline_sha256\tjob_id\trelease"];
  const manifestRow = (row, name) => [row.n, row.host, row.ip, name, row.sha256, row.lines, row.bytes,
    textOnly ? "text" : "sd-zip", textOnly ? "" : mediaDigest(baseline), jobId, RELEASE].join("\t");
  // Some roles bind HOSTNAME on just part of the list. Use a distinct fallback
  // per row, and resolve collisions with hostnames or normalized path spellings.
  const names = new Map(), used = new Set();
  for (const row of results) {
    const base = row.host ? exportHostnameForFile(row.recipe) : "switch-" + row.n;
    let name = base;
    for (let suffix = 2; used.has(name.toLowerCase()); suffix++) name = base + "-" + suffix;
    used.add(name.toLowerCase());
    names.set(row, name);
  }
  const folderFor = (row) => names.get(row);
  let recorded = 0;
  try {
    if (textOnly) {
      const files = [];
      for (const row of results) {
        const folder = folderFor(row);
        files.push({ path: folder + "/editcontent.txt", blob: new Blob([row.text], { type: "text/plain" }) });
        manifest.push(manifestRow(row, folder + "/editcontent.txt"));
      }
      files.push({ path: "fleet-manifest.txt", blob: new Blob([manifest.join("\r\n") + "\r\n"], { type: "text/plain" }) });
      download(await zip(files, when), "switchcard-fleet-" + RELEASE + "-text.zip");
      for (const row of results) recordExport(r, row.host, row.text);
      recorded = n;
      touchAndAutosaveNow();
    } else {
      // Progress in the Cards view ("Card 8 of 24: file") with a Cancel button that ends the run
      // after the card being written. run() disabled every button, so Cancel is enabled here.
      const box = $("cdProgress"),
        label = $("cdProgressText"),
        stop = $("cdCancel");
      const STOPPING = " · cancelling after this card";
      let stopped = false;
      stop.onclick = () => {
        stopped = true;
        stop.disabled = true;
        label.textContent += STOPPING;
      };
      stop.disabled = false;
      box.hidden = false;
      if (currentView === "cards") stop.focus({ preventScroll: true });
      cardRun = { step: "" };
      lockRailForCardRun(true);
      try {
        for (let i = 0; i < n && !stopped; i++) {
          const row = results[i];
          const name = folderFor(row) + "-switchcard-" + RELEASE + "-sdcard.zip";
          const step = "Card " + (i + 1) + " of " + n + ": " + name;
          cardRun.step = step;
          const noted = cardRun.noteUntil > Date.now();
          label.textContent = step + (noted ? CARD_RUN_NOTE : "") + (stopped ? STOPPING : "");
          download(await zip(buildCardFiles({ text: row.text }), when), name);
          if (!(cardRun.noteUntil > Date.now())) message(step); // after zip(), whose own "Packaging" lines would hide it
          recordExport(r, row.host, row.text); // right away, so a later failure keeps this one
          rememberCard(r, row, jobId);
          recorded++;
          touchAndAutosaveNow(); // and in the browser autosave, so a reload mid-run keeps it too
          if (typeof scheduleRailUpdate === "function") scheduleRailUpdate(); // chips and rows follow the run
          manifest.push(manifestRow(row, name));
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
      } finally {
        cardRun = null;
        lockRailForCardRun(false); // run() then restores the rail as it was before the run
        if (document.activeElement === stop) stop.blur(); // run() puts focus back on the opener
        box.hidden = true;
        stop.onclick = null;
      }
      download(new Blob([manifest.join("\r\n") + "\r\n"], { type: "text/plain" }), "switchcard-fleet-" + RELEASE + (recorded < n ? "-manifest-partial.txt" : "-manifest.txt"));
      if (recorded < n) {
        touch();
        const done = results.slice(0, recorded).map((x) => x.host || "switch " + x.n);
        message(
          "Export cancelled after card " + recorded + " of " + n + ". Requested: " +
            (done.slice(0, 5).join(", ") || "none") + (recorded > 5 ? " and " + (recorded - 5) + " more" : "") +
            ". The partial manifest lists those requests. Check the files, retry unverified downloads or use New or changed ZIPs for the rest.",
        );
        return true;
      }
    }
  } finally {
    if (recorded) touch(); // also after a failure, so the rows already downloaded are saved
  }
  message(
    "Downloads requested for " + n + " switch" + (n === 1 ? "" : "es") +
      (textOnly ? " in one text-only ZIP (HOSTNAME/editcontent.txt + fleet-manifest.txt)." : (n === 1 ? " as one card ZIP" : " as separate card ZIPs") + " plus a manifest with every SHA-256. Verify the files below. If the browser blocked some downloads, allow multiple downloads for this page and retry unverified files.") +
      " Each hostname's text is remembered for the next comparison; Save project to keep that.",
  );
  return true;
}

// --- "show ip interface brief" / "show interfaces status" -> interface names (pure) ---
function parseInterfaceBrief(text) {
  const names = [],
    skipped = [],
    seen = new Set();
  const full = ["FastEthernet", "GigabitEthernet", "TwoGigabitEthernet", "FiveGigabitEthernet", "TenGigabitEthernet", "TwentyFiveGigE", "FortyGigabitEthernet", "HundredGigE", "AppGigabitEthernet"];
  const abbrev = { fa: "FastEthernet", gi: "GigabitEthernet", tw: "TwoGigabitEthernet", fi: "FiveGigabitEthernet", te: "TenGigabitEthernet", twe: "TwentyFiveGigE", fo: "FortyGigabitEthernet", hu: "HundredGigE", ap: "AppGigabitEthernet" };
  for (const raw of String(text || "").split(/\r?\n/)) {
    const tok = raw.trim().split(/\s+/)[0] || "";
    const m = /^([A-Za-z][A-Za-z-]*?)(\d+(?:\/\d+)*)(\.\d+)?$/.exec(tok);
    if (!m) continue; // headers, prompts, blank lines
    if (m[3]) {
      skipped.push(tok + " (subinterface)");
      continue;
    }
    const fam = m[1],
      slots = m[2],
      key = fam.toLowerCase();
    const canon = full.find((f) => f.toLowerCase() === key) || abbrev[key];
    if (!canon) {
      skipped.push(tok + (/^(vlan|vl|loopback|lo|port-channel|po|tunnel|tu|null|nu|bluetooth|bl|mgmt)$/i.test(fam) ? "" : " (unknown type)"));
      continue;
    }
    if (canon === "AppGigabitEthernet") {
      skipped.push(tok + " (app-hosting port)");
      continue;
    }
    if (canon === "GigabitEthernet" && slots === "0/0") {
      skipped.push(tok + " (out-of-band management port)");
      continue;
    }
    const name = canon + slots;
    if (seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    names.push(name);
  }
  return { names, skipped };
}

// --- Theme (DOM). "auto" follows the OS; the choice lives under CONFIG.THEME_KEY. ---
function loadThemePref() {
  try {
    const t = localStorage.getItem(CONFIG.THEME_KEY);
    return t === "light" || t === "dark" ? t : "auto";
  } catch (e) {
    return "auto";
  }
}
function applyTheme(pref) {
  const root = document.documentElement;
  if (pref === "light" || pref === "dark") root.dataset.theme = pref;
  else delete root.dataset.theme;
  const sel = $("themeSelect");
  if (sel) sel.value = pref === "light" || pref === "dark" ? pref : "auto";
}

// --- Literal L3 interfaces in generated text (advisory reachability only) ---
function literalL3Subnets(text, excludeInterface) {
  const out = [];
  let cur = null;
  for (const raw of String(text || "").split(/\r?\n/)) {
    const line = raw.replace(/\s+/g, " ").trimEnd();
    const im = /^interface (\S+)/i.exec(line);
    if (im) {
      cur = im[1];
      continue;
    }
    if (!/^\s/.test(raw) && line && !line.startsWith("!")) cur = null; // left the interface block
    const am = /^ ip address (\d+\.\d+\.\d+\.\d+) (\d+\.\d+\.\d+\.\d+)$/i.exec(line);
    if (!am || !cur) continue;
    if (excludeInterface && cur.toLowerCase() === String(excludeInterface).toLowerCase()) continue;
    if (!ipv4(am[1]) || !contiguousMask(am[2])) continue;
    const prefix = maskPrefix(am[2]);
    if (prefix < 1) continue;
    out.push({ label: cur + " (literal)", ...subnetOf(am[1], prefix) });
  }
  return out;
}
