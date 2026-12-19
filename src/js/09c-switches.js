// --- Switch list: recipe.switches[] = { id, values, ports, routingDomain? }. A row is a
//     switch: Device details are its defaults, its own non-empty values
//     and port settings override them. This is exactly the fleet-CSV rule, so checkFleet() is the
//     CSV parser below plus checkSwitchRows(). ---
function newSwitchId() {
  return "sw-" + crypto.randomUUID();
}
// A row's port settings as cells for applyPortCells: interfaces in recipe order (unknown names
// after, in their own order), attributes in PORT_ATTRS order. Omission flags are the only
// explicit empty cells. A missing value without a flag keeps following the shared table.
function switchPortCells(r, row) {
  const ports = (row && row.ports) || {};
  const names = Object.keys(ports);
  const lower = (s) => String(s).toLowerCase();
  const ordered = [];
  for (const iface of r.interfaces || []) {
    const hit = names.find((n) => n === iface) || names.find((n) => lower(n) === lower(iface));
    if (hit !== undefined && !ordered.includes(hit)) ordered.push(hit);
  }
  for (const n of names) if (!ordered.includes(n)) ordered.push(n);
  const cells = [];
  for (const n of ordered) {
    const set = ports[n] || {};
    const name = resolvePortName(n, r.interfaces) || n;
    for (const attr of PORT_ATTRS) {
      const v = set[attr];
      if (CSV_OMIT[attr] && set[CSV_OMIT[attr]] === true) cells.push({ name, attr, value: "", [CSV_OMIT[attr]]: true });
      else if (v != null && String(v) !== "") cells.push({ name, attr, value: String(v) });
    }
  }
  return cells;
}
// The recipe one row stands for. Shallow copy: values and ports are copied (generate() trims port
// addresses in place), everything else is shared read-only. Export history stays on the recipe.
function switchRowRecipe(r, row) {
  const own = {};
  for (const [k, v] of Object.entries((row && row.values) || {})) if (v != null && String(v) !== "") own[k] = String(v);
  const rr = {
    ...r,
    values: { ...(r.values || {}), ...own },
    ports: (r.ports || []).map((p) => ({ ...p })),
    roles: { ...(r.roles || {}) }, // generate() fills missing roles in place (ensureRoles)
    exports: {},
    exportStates: undefined,
    switches: undefined,
  };
  // Build supplies an example for one-off generation. A field scoped per switch
  // must never turn that example into a real override via preview or a snapshot.
  for (const [key, spec] of Object.entries(r.fieldSpecs || {}))
    if (spec.scope === "row" && !String(own[key] || "").trim()) rr.values[key] = "";
  normalizePorts(rr);
  const cells = switchPortCells(r, row);
  // One cell at a time in applyPortCells' own order (role first), so each error keeps its location.
  const portErrors = [],
    portFindings = [];
  for (const c of [...cells].sort((a, b) => PORT_ATTRS.indexOf(a.attr) - PORT_ATTRS.indexOf(b.attr)))
    for (const text of applyPortCells(rr.ports, [c], rr)) {
      portErrors.push(text);
      portFindings.push({ level: "error", text, where: { kind: "port", name: c.name, attr: c.attr } });
    }
  return { rr, portErrors, portFindings, portSettings: cells };
}
// Per-row generate() results for the current recipe state; cleared whenever the recipe changes.
// The stamp is the full recipe JSON (not a hash), so a changed recipe can never reuse old text.
let switchRowCache = { stamp: null, map: new Map() };
function switchRecipeStamp(r) {
  const { exports: _history, exportStates: _states, cardJobs: _jobs, fieldTests: _tests, switches: _list, ...rest } = r;
  return JSON.stringify(rest);
}
// Checks every row. CSV headers alone cannot establish address uniqueness. Even when
// the caller supplies the old third argument, check the resolved settings of every switch.
function checkSwitchRows(r, rows = r.switches || []) {
  const stamp = switchRecipeStamp(r);
  if (switchRowCache.stamp !== stamp || switchRowCache.map.size > 4 * CONFIG.MAX_FLEET_ROWS)
    switchRowCache = { stamp, map: new Map() };
  const fields = fleetGridColumns(r, rows);
  // Every row that takes part in a duplicate is an error naming another row of the pair: the
  // earlier row names the next one, every later row names the first. A typo that copies another
  // row's address can then never leave either row exportable.
  const hits = (rows || []).map((row) => {
    const ckey = JSON.stringify(row);
    let hit = switchRowCache.map.get(ckey);
    if (!hit) {
      const sr = switchRowRecipe(r, row);
      hit = { ...sr, g: generate(sr.rr) };
      hit.bound = deviceKeys(sr.rr);
      hit.addresses = fleetAddresses(sr.rr, hit.bound);
      hit.findings = fleetFindings(r, row, hit);
      hit.search = fleetSearchText(hit);
      hit.sha256 = sha256Hex(hit.g.text);
      hit.lines = previewLineCount(hit.g.text);
      hit.bytes = previewByteLength(hit.g.text);
      switchRowCache.map.set(ckey, hit);
    }
    return hit;
  });
  // A stored default is not evidence of a binding in the effective template.
  const hostOf = (hit) => hit.bound.includes("HOSTNAME") ? String(hit.rr.values.HOSTNAME || "").trim() : "",
    ipOf = (hit) => hit.bound.includes("MGMT_IP") ? String(hit.rr.values.MGMT_IP || "").trim() : "";
  const seenHost = new Map(),
    seenIp = new Map(); // key -> row numbers, in order
  const note = (m, k, n) => (m.has(k) ? m.get(k).push(n) : m.set(k, [n]));
  hits.forEach((hit, idx) => {
    if (hit.bound.includes("HOSTNAME") && hostOf(hit)) note(seenHost, hostOf(hit).toLowerCase(), idx + 1);
    if (hit.bound.includes("MGMT_IP") && ipOf(hit)) note(seenIp, fleetIpKey(fleetDomain(r, rows[idx]), ipOf(hit)), idx + 1);
  });
  const otherRow = (list, n) => (list && list.length > 1 ? (list[0] === n ? list[1] : list[0]) : 0);
  const out = [];
  (rows || []).forEach((row, idx) => {
    const n = idx + 1;
    const hit = hits[idx];
    const { rr, g } = hit;
    const domain = fleetDomain(r, row);
    const findings = [...hit.findings];
    const dup = (text, key) => findings.push({ level: "error", text, where: { kind: "row", key },
      recipeId: r.id, rowId: row.id, owner: "switch" });
    const values = {};
    for (const k of fields) values[k] = String(rr.values[k] || "");
    const rv = (row && row.values) || {};
    const own = fields.filter((k) => rv[k] != null && String(rv[k]) !== "");
    const inherited = fields.filter((k) => !own.includes(k) && r.fieldSpecs?.[k]?.scope !== "row"); // taken from Device details
    const host = hostOf(hit),
      ip = ipOf(hit);
    if (hit.bound.includes("HOSTNAME") && host) {
      const other = otherRow(seenHost.get(host.toLowerCase()), n);
      if (other) dup("duplicate HOSTNAME (also row " + other + ")", "HOSTNAME");
    }
    if (hit.bound.includes("MGMT_IP") && ip) {
      const other = otherRow(seenIp.get(fleetIpKey(domain, ip)), n);
      if (other) dup("duplicate MGMT_IP (also row " + other + ")", "MGMT_IP");
    }
    const errors = findings.filter((f) => f.level === "error").map((f) => f.text);
    const policy = errors.length ? [] : policyViolations(g.text, teamPolicies);
    out.push({
      n, row, values, own, inherited, host, ip, errors, findings, policy, warnings: g.warnings, text: g.text,
      sha256: hit.sha256, lines: hit.lines, bytes: hit.bytes, recipe: rr,
      portSettings: hit.portSettings, bound: hit.bound, search: hit.search,
      domain, addresses: hit.addresses, collisions: [],
    });
  });
  const collisions = fleetCollisions(r, out);
  return { rows: out, warnings: collisions.map((c) => c.text), collisions };
}
// A fleet CSV -> rows { id, values (non-empty bound cells), ports { iface: { attr: value } } }.
// decodeProblems counts cells holding U+FFFD
// (text that was not valid in the encoding it was read with); decodeWhere names them
// ("row 7 SITE", "header column 2"), in file order.
function switchRowsFromCsv(r, text) {
  const parsed = parseCsv(text, { maxRows: CONFIG.MAX_FLEET_ROWS });
  const result = {
    errors: parsed.errors, warnings: parsed.warnings, rows: [], header: [], portCols: [],
    decodeProblems: parsed.decodeProblems, decodeWhere: parsed.decodeWhere, ignored: parsed.ignored,
    ignoredColumns: [], lines: parsed.lines, delimiter: parsed.delimiter,
  };
  const reject = (message) => {
    result.errors.push(message);
    return result;
  };
  if (parsed.errors.length) {
    if (parsed.rawHeader.some((h) => h.includes("\uFFFD")))
      reject("Header names must be placeholder names or port columns saved as UTF-8.");
    return result;
  }
  if (!parsed.header.length) return reject("Paste a CSV with a header row first.");
  const portCols = [], plain = [], seen = new Map();
  const versionIndex = parsed.header.indexOf(CSV_RECIPE_COLUMN);
  const domainIndex = parsed.header.indexOf(CSV_DOMAIN_COLUMN);
  parsed.rawHeader.forEach((raw, i) => {
    const key = parsed.header[i];
    const pc = portColumnOf(raw, r.interfaces);
    const name = pc && resolvePortName(pc.iface, r.interfaces);
    const label = pc ? name + " " + portCsvKey(pc.attr) : key;
    const where = "Header column " + (i + 1) + " — ";
    if (pc && !name) return reject(where + "unknown or ambiguous interface in " + raw + ".");
    if (seen.has(label)) return reject(where + "Duplicate column " + raw + " (also column " + seen.get(label) + ").");
    seen.set(label, i + 1);
    if (pc) portCols.push({ name, attr: pc.attr, label, i });
    else if (key === CSV_RECIPE_COLUMN) return;
    else if (key === CSV_DOMAIN_COLUMN) result.header.push(key);
    else if (!/^[A-Z][A-Z0-9_]*$/.test(key))
      reject(where + "Header names must be placeholder names such as HOSTNAME, or port columns such as Gi1/3 description (got " + raw + ").");
    else if ([...CONFIG.RESERVED_VALUE_KEYS, ...CONFIG.DERIVED_KEYS, "PORTS", "VLANS"].includes(key))
      reject(where + key + " is filled by SwitchCard and cannot be set per switch." +
        (key === "INTERFACE" ? " Use Port schedule for a HOSTNAME and INTERFACE file." : ""));
    else plain.push([key, i]);
  });
  if (result.errors.length) return result;
  if (!parsed.rows.length) return reject("The CSV has a header but no switch rows.");
  if (portCols.length && !keys(r.template || "").includes("PORTS"))
    result.warnings.push("The template has no {{PORTS}}. Only VLAN creation can use port settings.");
  result.portCols = portCols.map((c) => c.label);
  if (versionIndex >= 0) {
    const versions = new Set(parsed.rows.map((cells) => cells[versionIndex]));
    if (versions.size !== 1 || versions.has("")) return reject("A snapshot needs one consistent recipe version on every row.");
    result.version = parsed.rows[0][versionIndex];
    if (result.version !== csvRecipeVersion(r))
      result.warnings.push("The snapshot recipe version differs. Review the effective settings against this recipe.");
  }
  // Parse port columns first, independently of the order of device columns in the file.
  const rows = parsed.rows.map((cells, ri) => {
    const row = { id: newSwitchId(), values: {}, ports: {} };
    if (domainIndex >= 0) {
      const domain = cells[domainIndex];
      if (!validFleetDomain(domain) || /[\r\n\t]/.test(parsed.rawRows[ri][domainIndex]))
        reject("Row " + parsed.lines[ri] + " — routing domain must fit on one line of at most 64 characters.");
      else if (domain) row.routingDomain = domain;
    }
    for (const { name, attr, i } of portCols) {
      const value = csvPortValue(parsed, ri, i, attr, result.errors);
      const omit = result.version && CSV_OMIT[attr] && value === "";
      if (!omit && value === "") continue;
      if (!Object.hasOwn(row.ports, name)) row.ports[name] = {};
      const set = row.ports[name];
      if (omit) set[CSV_OMIT[attr]] = true;
      else if (CSV_OMIT_ATTRS.includes(attr)) {
        if (value.toLowerCase() !== "true")
          reject("Row " + parsed.lines[ri] + ", column " + (i + 1) + " — use true or leave " + attr + " blank.");
        else set[attr] = true;
      } else set[attr] = value;
    }
    if (result.version)
      for (const set of Object.values(row.ports))
        if (set.role && set.role.toLowerCase() !== "trunk")
          for (const a of TRUNK_ATTRS) delete set[CSV_OMIT[a]];
    for (const [name, set] of Object.entries(row.ports))
      for (const [attr, flag] of Object.entries(CSV_OMIT))
        if (set[flag] && set[attr]) reject("Row " + parsed.lines[ri] + " — cannot both set and clear " + name + " " + attr + ".");
    return row;
  });
  if (result.errors.length) return result;
  const dkeys = csvFleetColumns(r, rows, plain.map(([k]) => k));
  for (const [k, i] of plain) {
    if (!dkeys.includes(k)) {
      result.ignoredColumns.push(k);
      continue;
    }
    result.header.push(k);
    rows.forEach((row, ri) => {
      const value = parsed.rows[ri][i];
      if (value !== "") row.values[k] = value;
    });
  }
  if (result.ignoredColumns.length)
    result.warnings.push("Columns not used by this recipe are ignored: " + result.ignoredColumns.join(", ") + ".");
  if (!result.header.length && !portCols.length) return reject("No column matches a field of this recipe (" + dkeys.join(", ") + ").");
  result.rows = rows;
  return result;
}
// Rows -> CSV: the recipe's bound columns, then "<iface> <attr>" for every port setting some row
// has, in interface then PORT_ATTRS order. Cells are the row's own values; empty stays empty.
function switchRowsToCsv(r, rows) {
  const list = rows || [];
  const columns = csvFleetColumns(r, list);
  const ifaces = [];
  const lower = (s) => String(s).toLowerCase();
  const all = list.flatMap((row) => Object.keys((row && row.ports) || {}));
  for (const n of r.interfaces || []) if (all.some((x) => lower(x) === lower(n))) ifaces.push(n);
  for (const n of all) if (!ifaces.some((x) => lower(x) === lower(n))) ifaces.push(n);
  const portOf = (row, iface) => {
    const ports = (row && row.ports) || {};
    const k = Object.keys(ports).find((x) => x === iface) || Object.keys(ports).find((x) => lower(x) === lower(iface));
    return k === undefined ? {} : ports[k] || {};
  };
  const portCols = [];
  for (const iface of ifaces)
    for (const attr of [...PORT_ATTRS, ...CSV_OMIT_ATTRS])
      if (list.some((row) => { const v = portOf(row, iface)[attr]; return v != null && String(v) !== ""; }))
        portCols.push([iface, attr]);
  const domain = list.some((row) => row.routingDomain) ? [CSV_DOMAIN_COLUMN] : [];
  const header = columns.concat(domain, portCols.map(([i, a]) => i + " " + portCsvKey(a)));
  const cells = list.map((row) => {
    const o = { [CSV_DOMAIN_COLUMN]: row.routingDomain || "" };
    const v = (row && row.values) || {};
    for (const k of columns) o[k] = v[k] == null ? "" : String(v[k]);
    for (const [i, a] of portCols) {
      const pv = portOf(row, i)[a];
      o[i + " " + portCsvKey(a)] = pv == null ? "" : String(pv);
    }
    return o;
  });
  return { columns: header, text: header.length ? toCsv(header, cells) : "" };
}
// n new rows that count HOSTNAME and MGMT_IP up. An empty list starts with the Build-a-card switch
// itself; otherwise counting continues from the last row's effective values. New rows carry only
// HOSTNAME and MGMT_IP, so everything else keeps following Device details.
function countedUpRows(r, rows, n) {
  const list = rows || [];
  const count = Number(String(n == null ? "" : n).trim());
  if (!Number.isInteger(count) || count < 1 || count > CONFIG.MAX_FLEET_ROWS)
    return { error: "Enter a number of switches from 1 to " + CONFIG.MAX_FLEET_ROWS + "." };
  if (list.length + count > CONFIG.MAX_FLEET_ROWS)
    return {
      error: "At most " + CONFIG.MAX_FLEET_ROWS + " switches per recipe; the list has " + list.length +
        ", so at most " + Math.max(0, CONFIG.MAX_FLEET_ROWS - list.length) + " more fit.",
    };
  const make = (vals) => {
    const values = {};
    for (const k of ["HOSTNAME", "MGMT_IP"]) if (vals[k] != null && vals[k] !== "") values[k] = vals[k];
    return { id: newSwitchId(), values, ports: {} };
  };
  if (!list.length) {
    if (count === 1) {
      const dkeys = deviceKeys(r);
      const v = r.values || {};
      const row = {};
      for (const k of ["HOSTNAME", "MGMT_IP"]) if (dkeys.includes(k)) row[k] = String(v[k] || "").trim();
      return { rows: [make(row)] };
    }
    const res = fleetCopyRows(r, count);
    return res.error ? { error: res.error } : { rows: res.rows.map(make) };
  }
  const last = list[list.length - 1];
  const eff = switchRowRecipe(r, last).rr;
  const res = fleetCopyRows(eff, count + 1);
  if (res.error) {
    let error = res.error.replace(/in Device details/g, "in the last row");
    // fleetCopyRows counts the last row too; say how many NEW rows fit.
    const m = /^Only (\d+) switch(?:es)? fit between (\S+) and/.exec(error);
    if (m) {
      const more = Number(m[1]) - 1;
      error = error.replace(m[0].slice(0, m[0].indexOf(" fit")), "Only " + more + " more switch" + (more === 1 ? "" : "es"));
    }
    return { error };
  }
  return { rows: res.rows.slice(1).map(make) };
}
// Export state of one switch's text against the recipe's last export of that hostname (the newer
// of the text history and the hash-only states, see lastExport). entry.text may be missing.
function exportState(r, host, sha256, bound) {
  const key = exportHistoryKey(host);
  if (!key || !(bound || deviceKeys(r)).includes("HOSTNAME")) return { state: "nohost" };
  const entry = lastExport(r, host);
  if (!entry) return { state: "new" };
  return { state: entry.sha256 === sha256 ? "current" : "changed", at: entry.at, entry };
}
// Project open, team package and autosave restore (called from validateProject). Structural
// problems refuse the file; text is cleaned, reserved keys, unknown port attributes and bad or
// duplicate ids are fixed, each with a migration note. An unknown role stays (a row error later).
function validateSwitchRows(r, notes, rname) {
  if (!validFleetDomain(r.routingDomain)) throw Error(rname + ": invalid routing domain.");
  if (r.switches === undefined) return;
  const bad = () => Error("The project contains an invalid switch list.");
  const isMap = (x) => !!x && typeof x === "object" && !Array.isArray(x);
  const list = r.switches;
  if (!Array.isArray(list) || list.length > CONFIG.MAX_FLEET_ROWS) throw bad();
  for (const row of list) {
    if (!isMap(row) || !validFleetDomain(row.routingDomain)) throw bad();
    if (row.values === undefined) row.values = {};
    if (row.ports === undefined) row.ports = {};
    if (!isMap(row.values) || !Object.values(row.values).every((v) => typeof v === "string")) throw bad();
    if (!isMap(row.ports)) throw bad();
    for (const set of Object.values(row.ports)) {
      if (!isMap(set)) throw bad();
      for (const [k, v] of Object.entries(set))
        if (CSV_OMIT_ATTRS.includes(k) ? typeof v !== "boolean" : typeof v !== "string") throw bad();
      for (const [attr, flag] of Object.entries(CSV_OMIT)) if (set[flag] && set[attr]) throw bad();
    }
  }
  const reserved = [...CONFIG.RESERVED_VALUE_KEYS, ...CONFIG.DERIVED_KEYS, "PORTS", "VLANS"];
  const ids = new Set();
  list.forEach((row, idx) => {
    const who = rname + ": switch " + (idx + 1);
    const fix = (label, v, trim) => {
      let t = sanitizeSingleLine(v).text;
      if (trim) t = t.trim();
      if (t !== v) notes.push(who + ": removed invisible/control characters or surrounding spaces from " + label + ".");
      return t;
    };
    if (typeof row.id !== "string" || !row.id || ids.has(row.id)) {
      row.id = newSwitchId();
      notes.push(who + ": missing or duplicate id replaced with a new id.");
    }
    ids.add(row.id);
    for (const k of Object.keys(row.values)) {
      if (reserved.includes(k)) {
        notes.push(who + ": dropped reserved value key {{" + k + "}} (SwitchCard fills this placeholder itself).");
        delete row.values[k];
      } else row.values[k] = fix("value " + k, row.values[k], true);
    }
    for (const [iface, set] of Object.entries(row.ports)) {
      for (const attr of Object.keys(set)) {
        if (CSV_OMIT_ATTRS.includes(attr)) {
          if (!set[attr]) delete set[attr];
          continue;
        }
        if (!PORT_ATTRS.includes(attr)) {
          notes.push(who + ": dropped unknown port setting \"" + commentSafe(attr, 30) + "\" on " + commentSafe(iface, 40) + ".");
          delete set[attr];
          continue;
        }
        if ((attr === "vlan" || TRUNK_ATTRS.includes(attr)) && hasVlanControlChars(set[attr]))
          throw Error(
            "Port " + commentSafe(iface, 40) + ": saved VLAN contains control characters (line breaks/tabs). Fix the file and reload.",
          );
        set[attr] = fix("port " + commentSafe(iface, 40) + " " + attr, set[attr], attr !== "description");
      }
      if (!Object.keys(set).length) delete row.ports[iface]; // nothing left after cleaning
    }
    validateFleetPortAliases(r, row, who, notes);
  });
}
// The current interface name a port-setting key stands for (case-insensitive), or null.
function switchOverrideIface(name, interfaces) {
  const lower = String(name).toLowerCase();
  const hit = (interfaces || []).find((n) => String(n).toLowerCase() === lower);
  return hit === undefined ? null : hit;
}
// Per-switch port settings whose interface is not in `interfaces`: [{ n, host, name }].
function probeSwitchOverrideDrops(r, interfaces) {
  const out = [];
  (r.switches || []).forEach((row, idx) => {
    const ports = (row && row.ports) || {};
    for (const name of Object.keys(ports))
      if (switchOverrideIface(name, interfaces) === null)
        out.push({ n: idx + 1, host: String((row.values && row.values.HOSTNAME) || (r.values && r.values.HOSTNAME) || "").trim(), name });
  });
  return out;
}
// Re-keys per-switch port settings to the current interface spelling. Settings on unknown
// interfaces are dropped only when opts.allowDrop (after a confirmed load dialog), or, with
// opts.drop ([{ n, name }] from probeSwitchOverrideDrops), only the listed ones (Apply drops the
// settings on the ports it removes); any other unknown setting stays and shows as a row error.
function alignSwitchOverrides(r, opts) {
  const allowDrop = !!(opts && opts.allowDrop);
  const listed = (opts && opts.drop) || [];
  const unknown = probeSwitchOverrideDrops(r, r.interfaces);
  const dropped = allowDrop ? unknown : unknown.filter((d) => listed.some((x) => x.n === d.n && x.name === d.name));
  (r.switches || []).forEach((row, idx) => {
    if (!row || !row.ports) return;
    const next = {};
    for (const [name, set] of Object.entries(row.ports)) {
      const iface = switchOverrideIface(name, r.interfaces);
      if (iface === null) {
        if (!dropped.some((d) => d.n === idx + 1 && d.name === name)) next[name] = set;
        continue;
      }
      // An exact-spelling key wins over a case-only duplicate.
      next[iface] = name === iface || !next[iface] ? { ...(next[iface] || {}), ...set } : { ...set, ...next[iface] };
    }
    row.ports = next;
  });
  return { dropped };
}
// Drop-dialog text for probeSwitchOverrideDrops() results ("" when there are none).
function formatSwitchOverrideDrops(drops) {
  if (!drops.length) return "";
  const switches = new Set(drops.map((d) => d.n)).size;
  const names = [...new Set(drops.map((d) => commentSafe(d.name, 40)))];
  const shown = names.slice(0, 10).join(", ") + (names.length > 10 ? " and " + (names.length - 10) + " more" : "");
  return "Per-switch port settings would be dropped from " + switches + " switch" + (switches === 1 ? "" : "es") +
    " (interfaces not in the list: " + shown + ").";
}
// Copies of a switch list with new ids (Duplicate recipe).
function copySwitchRows(rows) {
  return (rows || []).map((row) => ({ ...structuredClone(row), id: newSwitchId() }));
}
