// --- Offline CSV interchange. Parsing, proposal checks and review never write to a recipe. ---
const CSV_LIMIT = 2 * 1024 * 1024;
const CSV_SCHEDULE_LIMIT = 2 * CONFIG.MAX_PROJECT_BYTES;
const CSV_RECIPE_COLUMN = "[RECIPE_VERSION]";
// Brackets keep spreadsheet metadata distinct from a recipe's own {{ROUTING_DOMAIN}}.
const CSV_DOMAIN_COLUMN = "[ROUTING_DOMAIN]";
const CSV_WIDTH_NOTE = "Keep every column, including trailing separators for blanks.";
const CSV_QUOTE_NOTE = 'Quote a cell that contains a separator, like "Pump, West". Write a literal quote as "" inside it.';

// Count separators only outside quotes in the first nonempty logical record. A decimal comma
// in later data or a quoted header containing punctuation must not select the dialect.
function csvDelimiter(s) {
  const counts = new Map([[",", 0], [";", 0], ["\t", 0]]);
  let quoted = false, content = false;
  for (let i = 0; i < s.length; i++) {
    const c = s[i];
    if (c === '"') {
      content = true;
      if (quoted && s[i + 1] === '"') i++;
      else quoted = !quoted;
    } else if (!quoted && (c === "\n" || c === "\r")) {
      if (content) break;
      for (const d of counts.keys()) counts.set(d, 0);
    } else if (!quoted && counts.has(c)) counts.set(c, counts.get(c) + 1);
    else if (!/\s/.test(c)) content = true;
  }
  return [...counts].sort((a, b) => b[1] - a[1])[0][0];
}

// Keep the original logical cells for exact exports and the single-line forms for the editor.
// Locations are physical source lines (header included) and one-based field numbers. Rectangles
// have no header, preserve blank rows and cells, and always use the clipboard's tab dialect.
function parseCsv(text, { rectangle = false, maxRows = CONFIG.MAX_FLEET_ROWS * MAX_PORTS, maxColumns = 2048 } = {}) {
  const s = String(text || "").replace(/^\uFEFF/, "");
  const delimiter = rectangle ? "\t" : csvDelimiter(s);
  const out = {
    header: [], rawHeader: [], rows: [], rawRows: [], lines: [], delimiter, ignored: 0, multiline: 0, tabbed: 0,
    decodeProblems: 0, decodeWhere: [], errors: [], warnings: [],
  };
  let line = 1, start = 1, quoteLine = 0, width = 0;
  let fields = [], value = "", quoted = false, closed = false, hadQuote = false;
  const fail = (col, why, at = start) => {
    out.errors.push("Row " + at + ", column " + col + " — " + why);
  };
  const finishRecord = () => {
    fields.push(value);
    // Preserve the old separator-only-line rule. An explicitly quoted empty cell can
    // represent a real switch which inherits absolutely everything.
    if (!rectangle && !hadQuote && fields.every((c) => /^[\s,;]*$/.test(c))) {
      out.ignored++;
      return;
    }
    if (width && fields.length !== width) {
      fail(Math.min(width, fields.length) + 1, "expected " + width + " fields, got " + fields.length +
        ". " + (fields.length > width ? CSV_QUOTE_NOTE : CSV_WIDTH_NOTE));
      return;
    }
    width = fields.length;
    const header = !rectangle && !out.header.length;
    if (!header && out.rows.length >= maxRows) {
      fail(1, "at most " + maxRows + " data rows are allowed.");
      return;
    }
    const cells = fields.map((raw, j) => {
      if (raw.includes("\uFFFD")) {
        out.decodeProblems++;
        out.decodeWhere.push(header ? "header column " + (j + 1) :
          "data row " + (out.rows.length + 1) + " " + (out.rawHeader[j] || "column " + (j + 1)));
      }
      if (/[\r\n]/.test(raw)) {
        if (header || rectangle) fail(j + 1, "a " + (header ? "header" : "grid cell") + " must fit on one line.");
        else out.multiline++;
      }
      if (raw.includes("\t")) {
        if (header || rectangle) fail(j + 1, "a header or grid cell cannot contain a tab.");
        else out.tabbed++;
      }
      const clean = sanitizeSingleLine(raw);
      if (clean.text !== raw.replace(/\r\n|[\r\n\t]/g, " "))
        fail(j + 1, "remove invisible or control characters inside this field.");
      return clean.text.trim();
    });
    if (header) {
      out.rawHeader = cells;
      out.header = cells.map((c) => c.toUpperCase().replace(/[\s-]+/g, "_"));
      if (cells.includes("")) fail(cells.indexOf("") + 1, "give every column a name.");
    } else {
      out.lines.push(start);
      out.rawRows.push(fields);
      out.rows.push(cells);
    }
  };
  for (let i = 0; i < s.length && !out.errors.length; i++) {
    const c = s[i];
    const eol = c === "\r" || c === "\n";
    if (quoted) {
      if (c === '"') {
        if (s[i + 1] === '"') {
          value += '"';
          i++;
        } else {
          quoted = false;
          closed = true;
        }
      } else {
        value += c;
        if (eol) line++;
        if (c === "\r" && s[i + 1] === "\n") value += s[++i];
      }
    } else if (c === delimiter) {
      fields.push(value);
      value = "";
      closed = false;
      if (fields.length >= maxColumns) fail(fields.length + 1, width
        ? "expected " + width + " fields, got more than " + maxColumns + ". " + CSV_QUOTE_NOTE
        : "at most " + maxColumns + " columns are allowed.");
    } else if (eol) {
      finishRecord();
      if (c === "\r" && s[i + 1] === "\n") i++;
      start = ++line;
      fields = [];
      value = "";
      closed = hadQuote = false;
    } else if (closed) {
      fail(fields.length + 1, "unexpected text after the closing quote. " + CSV_QUOTE_NOTE, line);
    } else if (c === "\t") {
      fail(fields.length + 1, "unexpected tab. Use one consistent separator and quote tabs inside text.", line);
    } else if (c === '"') {
      if (value) fail(fields.length + 1, "unexpected quote inside an unquoted field. " + CSV_QUOTE_NOTE, line);
      quoted = hadQuote = true;
      quoteLine = line;
    } else value += c;
  }
  if (quoted && !out.errors.length)
    fail(fields.length + 1, "unclosed quote. Close the quoted field before the next row. " +
      (width ? "Expected " + width + " fields. " : "") + CSV_QUOTE_NOTE, quoteLine);
  if (!out.errors.length && (value || fields.length || hadQuote)) finishRecord();
  if (out.decodeProblems)
    out.errors.push(out.decodeProblems + (out.decodeProblems === 1 ? " cell" : " cells") +
      " could not be read as UTF-8 — save the CSV as UTF-8. Where: " + listFew(out.decodeWhere, 5) + ".");
  if (out.multiline)
    out.warnings.push(out.multiline + (out.multiline === 1 ? " quoted cell held" : " quoted cells held") +
      " line breaks. Each break becomes a space in the single-line fields. Review the joined values.");
  if (out.tabbed)
    out.warnings.push("Quoted tabs become spaces in single-line fields. Review the affected cells (" + out.tabbed + ").");
  if (out.errors.length) {
    out.rows = [];
    out.rawRows = [];
    out.lines = [];
  }
  return out;
}

// Descriptions may intentionally start or end in spaces. Other inputs follow their editors'
// trim-on-commit rule. In particular, never turn a two-line VLAN or address into a new value.
function csvPortValue(parsed, i, j, attr, errors) {
  const raw = parsed.rawRows[i][j];
  if (attr === "description") return raw.replace(/\r\n|[\r\n\t]/g, " ");
  if (/[\r\n\t]/.test(raw))
    errors.push("Row " + parsed.lines[i] + ", column " + (j + 1) + " — " + attr + " must fit on one line.");
  return parsed.rows[i][j];
}

function csvRecipeCopy(r, rows = r.switches || []) {
  const copy = { ...r, roles: { ...r.roles }, ports: (r.ports || []).map((p) => ({ ...p })), switches: rows };
  normalizePorts(copy);
  return copy;
}

const CSV_OMIT = Object.freeze({ description: "omitDescription", vlan: "omitVlan",
  nativeVlan: "omitNativeVlan", allowedVlans: "omitAllowedVlans" });
const CSV_OMIT_ATTRS = Object.freeze(Object.values(CSV_OMIT));

// Resolve columns AFTER constructing prospective port overrides. Role-only values are also
// legitimate when temporarily unused. Do not turn arbitrary stale project keys into CSV fields.
function csvFleetColumns(r, rows = r.switches || [], supplied = []) {
  const copy = csvRecipeCopy(r, rows);
  const active = typeof fleetDeviceKeys === "function" ? fleetDeviceKeys(copy, rows) : deviceKeys(copy);
  const fields = new Set(active);
  const possible = deviceKeys({ ...copy, template: "{{PORTS}}", ports: ROLE_NAMES.map((role) => ({ role })) });
  const keep = new Set(supplied);
  for (const row of rows)
    for (const k of Object.keys(row.values || {})) keep.add(k);
  if (typeof fleetDeviceKeys !== "function" && keys(copy.template || "").includes("PORTS")) {
    const roles = new Set();
    for (const row of rows) for (const set of Object.values(row.ports || {}))
      if (set.role) roles.add(String(set.role).toLowerCase());
    for (const k of deviceKeys({ ...copy, ports: [...roles].map((role) => ({ role })) })) fields.add(k);
  }
  for (const k of possible) if (keep.has(k)) fields.add(k);
  const first = CONFIG.FLEET_COLUMN_ORDER.filter((k) => fields.has(k));
  return first.concat([...fields].filter((k) => !first.includes(k)));
}

// Recipes in project v5 need not have a revision number. Version the output definition,
// excluding editable defaults, switch data and history so changed defaults can be restored.
function csvRecipeVersion(r) {
  const definition = [r.model, r.template, r.interfaces, ROLE_NAMES.map((k) => (r.roles || {})[k] ?? ROLES[k]),
    mgmtInterfaceMode(r), mgmtSourcesText(r), !!r.defaultInterface, !!r.provenanceComments, r.fieldSpecs || {}];
  return "SwitchCard v" + CONFIG.RELEASE + " / " + (r.recipeVersion ?? r.version ?? "recipe") +
    " / " + sha256Hex(JSON.stringify(definition)).slice(0, 16);
}

function switchSnapshotCsv(r, rows = r.switches || []) {
  const columns = csvFleetColumns(r, rows);
  const attrs = keys(r.template || "").some((k) => k === "PORTS" || k === "VLANS") ? PORT_ATTRS : [];
  const labels = (r.interfaces || []).flatMap((name) => attrs.map((a) => name + " " + portCsvKey(a)));
  const domain = rows.some((row) => fleetDomain(r, row)) ? [CSV_DOMAIN_COLUMN] : [];
  const header = [...columns, ...domain, ...labels, CSV_RECIPE_COLUMN];
  const version = csvRecipeVersion(r);
  const cells = rows.map((row) => {
    const { rr } = switchRowRecipe(r, row);
    const record = { [CSV_RECIPE_COLUMN]: version, [CSV_DOMAIN_COLUMN]: fleetDomain(r, row) };
    for (const k of columns) record[k] = rr.values[k] ?? "";
    for (const p of rr.ports) for (const a of attrs) record[p.name + " " + portCsvKey(a)] = p[a] ?? "";
    return record;
  });
  return { columns: header, text: toCsv(header, cells), version };
}

// --- Checks shared by list, schedule and grid proposals ---
// The temporary recipe also carries the proposed list. A role-aware fleet checker may read
// either its rows argument or the recipe itself. An unrelated pre-existing bad row stays put.
function csvCheckRows(r, rows, targets, sourceLines) {
  const checked = checkSwitchRows(csvRecipeCopy(r, rows), rows);
  const errors = [], warnings = [...checked.warnings];
  const notes = new Set();
  for (const x of checked.rows) {
    if (targets && !targets.has(x.row.id)) continue;
    const source = sourceLines?.[x.n - 1];
    const where = (source ? "Row " + source + " → " : "") + "Switch " + x.n + (x.host ? " (" + x.host + ")" : "") + " — ";
    for (const e of x.errors)
      errors.push(where + e.replace(/^(duplicate (?:HOSTNAME|MGMT_IP) \(also )row (\d+\))$/, "$1switch $2"));
    for (const e of x.policy) errors.push(where + "Team policy — " + e);
    for (const w of x.warnings) if (!notes.has(w)) {
      notes.add(w);
      warnings.push(where + w);
    }
    for (const c of x.portSettings) {
      if (c.attr !== "ip" && c.attr !== "mask") continue;
      const port = x.recipe.ports.find((p) => p.name === c.name);
      if (port && !roleAcceptsPortValue(x.recipe, port.role, c.attr)) errors.push(where + c.name + " only accepts an address with the Routed role.");
    }
  }
  return { errors, warnings };
}

function csvHost(r, row) {
  return String(row.values?.HOSTNAME || r.values?.HOSTNAME || "").trim();
}
function csvHostIndex(r, rows) {
  const index = new Map();
  rows.forEach((row, i) => {
    const key = csvHost(r, row).toLowerCase();
    if (!index.has(key)) index.set(key, []);
    index.get(key).push(i);
  });
  return index;
}

// Match a replacement only by unique hostname, never by position. Reusing a matching ID
// preserves its identity when rows move. Add always uses fresh IDs, including after preview.
function csvFleetPlan(r, parsed, replace) {
  const before = r.switches || [];
  const added = parsed.rows.length;
  if (!replace) {
    if (before.length + added > CONFIG.MAX_FLEET_ROWS)
      return { errors: ["Adding would pass " + CONFIG.MAX_FLEET_ROWS + " switches. The list already has " + before.length + "."] };
    const rows = before.concat(parsed.rows);
    const lines = Array(before.length).concat(parsed.lines);
    return { rows, ...csvCheckRows(r, rows, new Set(parsed.rows.map((row) => row.id)), lines) };
  }
  const oldIndex = csvHostIndex(r, before), newIndex = csvHostIndex(r, parsed.rows);
  const matched = new Set();
  const changes = [];
  let changed = 0;
  const rows = parsed.rows.map((row, i) => {
    const host = csvHost(r, row), key = host.toLowerCase();
    const old = oldIndex.get(key);
    if (!host || old?.length !== 1 || newIndex.get(key).length !== 1) {
      changes.push([host || "Row " + (i + 1), "New", "—", i + 1]);
      return row;
    }
    const previous = before[old[0]];
    matched.add(previous.id);
    // CSV column order is irrelevant to equality.
    const sorted = (obj) => Object.keys(obj || {}).sort().map((k) =>
      [k, typeof obj[k] === "object" && obj[k] ? sorted(obj[k]) : obj[k]]);
    const same = (a, b) => JSON.stringify(sorted(a)) === JSON.stringify(sorted(b));
    if (!same(previous.values, row.values) || !same(previous.ports, row.ports) ||
        (previous.routingDomain || "") !== (row.routingDomain || "")) {
      changed++;
      changes.push([host, "Changed", old[0] + 1, i + 1]);
    } else if (old[0] !== i) changes.push([host, "Moved", old[0] + 1, i + 1]);
    return { ...row, id: previous.id };
  });
  before.forEach((row, i) => {
    if (!matched.has(row.id)) changes.push([csvHost(r, row) || "Row " + (i + 1), "Deleted", i + 1, "—"]);
  });
  const counts = (added - matched.size) + " new · " + changed + " changed · " + (before.length - matched.size) +
    " deleted · " + parsed.ignored + " ignored · " + (matched.size - changed) + " unchanged";
  return { rows, counts, changes, ...csvCheckRows(r, rows, null, parsed.lines) };
}

// --- SC-28. Long schedules use one row per hostname and interface. Empty = no edit,
// [inherit] removes an override, [clear] pins an empty description or VLAN. [set] quotes a
// literal operation word, so even a description equal to "[clear]" makes a lossless trip.
const CSV_SCHEDULE_COLUMNS = ["HOSTNAME", "INTERFACE", ...PORT_ATTRS.map(portScheduleKey)];
const CSV_OPERATION = /^\[(?:set|clear|inherit)\]/i;
function csvScheduleValue(set, a) {
  if (CSV_OMIT[a] && set[CSV_OMIT[a]]) return "[clear]";
  const value = String(set[a] ?? "");
  return !value ? "[inherit]" : (CSV_OPERATION.test(value) ? "[set]" : "") + value;
}
function portScheduleCsv(r, rows = r.switches || []) {
  const errors = [], records = [];
  const index = csvHostIndex(r, rows);
  if (!rows.length || !r.interfaces?.length) errors.push("Add switches and interfaces before exporting a port schedule.");
  if (!csvFleetColumns(r, rows).includes("HOSTNAME")) errors.push("The recipe needs a HOSTNAME field.");
  for (const [host, hits] of index)
    if (!host || hits.length > 1) errors.push("Missing or ambiguous HOSTNAME at switch " + hits.map((i) => i + 1).join(", ") + ".");
  if (errors.length) return { errors, text: "" };
  for (const row of rows) {
    const HOSTNAME = csvHost(r, row);
    const overrides = new Map();
    for (const [key, set] of Object.entries(row.ports || {})) {
      const name = resolvePortName(key, r.interfaces);
      if (!name || overrides.has(name))
        return { errors: [HOSTNAME + " has an unknown or ambiguous port override for " + key + "."], text: "" };
      overrides.set(name, set);
    }
    for (const name of r.interfaces) {
      const set = overrides.get(name) || {};
      const record = { HOSTNAME, INTERFACE: name };
      for (const a of PORT_ATTRS) record[portScheduleKey(a)] = csvScheduleValue(set, a);
      records.push(record);
    }
  }
  return { errors, columns: CSV_SCHEDULE_COLUMNS, text: toCsv(CSV_SCHEDULE_COLUMNS, records) };
}

function portSchedulePlan(r, text) {
  const p = parseCsv(text, { maxColumns: CSV_SCHEDULE_COLUMNS.length });
  const { errors, warnings } = p;
  const failed = { errors, warnings, rows: [], changes: [] };
  if (errors.length) return failed;
  const hostCol = p.header.indexOf("HOSTNAME"), ifaceCol = p.header.indexOf("INTERFACE");
  if (hostCol < 0 || ifaceCol < 0 || p.header.length < 3)
    errors.push("Include HOSTNAME, INTERFACE and at least one setting.");
  if (new Set(p.header).size !== p.header.length) errors.push("Duplicate column names in the schedule.");
  p.header.forEach((h, j) => {
    if (!CSV_SCHEDULE_COLUMNS.includes(h)) errors.push("Header column " + (j + 1) + " — unknown schedule setting " + h + ".");
  });
  const before = r.switches || [];
  if (!csvFleetColumns(r, before).includes("HOSTNAME")) errors.push("The recipe needs a HOSTNAME field.");
  if (!p.rows.length) errors.push("Enter a row for each port you want to change.");
  if (errors.length) return failed;
  const rows = structuredClone(before);
  const hosts = csvHostIndex(r, before), seen = new Map(), targets = new Map();
  const copy = csvRecipeCopy(r, rows);
  p.rows.forEach((cells, i) => {
    const host = cells[hostCol], token = cells[ifaceCol];
    const matches = hosts.get(host.toLowerCase());
    const name = resolvePortName(token, r.interfaces);
    const error = (j, msg) => errors.push("Row " + p.lines[i] + ", column " + (j + 1) + " — " + msg);
    if (!host || !matches) error(hostCol, 'missing HOSTNAME target "' + host + '".');
    else if (matches.length !== 1) error(hostCol, 'ambiguous HOSTNAME "' + host + '" matches switches ' + matches.map((n) => n + 1).join(", ") + ".");
    if (!name) error(ifaceCol, 'missing or ambiguous INTERFACE "' + token + '".');
    if (!name || !host || matches?.length !== 1) return;
    const index = matches[0], row = rows[index];
    const key = index + "/" + name;
    if (seen.has(key)) return error(ifaceCol, "duplicate target " + host + " / " + name + " (also row " + seen.get(key) + ").");
    seen.set(key, p.lines[i]);
    const own = Object.keys(row.ports || {}).filter((k) => resolvePortName(k, r.interfaces) === name);
    if (own.length > 1) return error(ifaceCol, "ambiguous saved overrides for " + name + ".");
    const portKey = own[0] ?? name;
    const set = own.length ? { ...row.ports[portKey] } : {};
    let touched = false;
    for (const attr of PORT_ATTRS) {
      const j = p.header.indexOf(portScheduleKey(attr));
      if (j < 0) continue;
      const value = csvPortValue(p, i, j, attr, errors);
      if (!value) continue;
      touched = true;
      const flag = CSV_OMIT[attr];
      if (flag) delete set[flag];
      delete set[attr];
      if (/^\[inherit\]$/i.test(value)) continue;
      if (/^\[clear\]$/i.test(value)) {
        if (!flag) error(j, "only DESCRIPTION, VLAN, NATIVE_VLAN and ALLOWED_VLANS can be cleared. Use [inherit] to follow the table.");
        else set[flag] = true;
      } else {
        const literal = value.replace(/^\[set\]/i, "");
        if (!literal || (CSV_OPERATION.test(value) && !/^\[set\]/i.test(value)))
          error(j, "invalid operation. Use [set] before a literal value.");
        else set[attr] = literal;
      }
    }
    if (!touched) return;
    const base = copy.ports.find((port) => port.name === name);
    if (cells[p.header.indexOf("ROLE")]) {
      for (const a of ["ip", "mask", ...TRUNK_ATTRS]) {
        const role = (set.role || base.role).toLowerCase(), trunk = TRUNK_ATTRS.includes(a);
        if (trunk ? role === "trunk" : roleAcceptsPortValue(copy, role, a)) continue;
        const j = p.header.indexOf(portScheduleKey(a));
        if (j >= 0 && cells[j] && set[a]) error(j, trunk ? "only a Trunk port takes trunk settings." : "only a Routed port takes an address.");
        delete set[a];
        if (trunk) delete set[CSV_OMIT[a]];
      }
    }
    if (!row.ports) row.ports = {};
    if (Object.keys(set).length) row.ports[portKey] = set;
    else delete row.ports[portKey];
    if (!targets.has(index)) targets.set(index, []);
    targets.get(index).push({ name, portKey, line: p.lines[i] });
  });
  if (errors.length) return failed;
  const changes = [], ids = new Set();
  const describe = (set, a, port) => {
    const value = csvScheduleValue(set, a);
    return value === "[inherit]" ? "Inherited · " + (port[a] || "empty") : value === "[clear]" ? "Cleared" : "Set · " + set[a];
  };
  for (const [index, ports] of targets) {
    const row = rows[index], prev = before[index];
    const map = (x) => new Map(switchRowRecipe(copy, x).rr.ports.map((p) => [p.name, p]));
    const oldPorts = map(prev), newPorts = map(row);
    for (const { name, portKey } of ports) {
      for (const a of PORT_ATTRS) {
        const from = describe(prev.ports?.[portKey] || {}, a, oldPorts.get(name));
        const to = describe(row.ports[portKey] || {}, a, newPorts.get(name));
        if (from === to) continue;
        changes.push([csvHost(r, row), name, a, from, to]);
        ids.add(row.id);
      }
    }
  }
  const sourceLines = rows.map((_, index) => {
    const lines = targets.get(index);
    return lines && listFew(lines.map((entry) => entry.line), 5);
  });
  const checks = csvCheckRows(copy, rows, ids, sourceLines);
  if (checks.errors.length) return { ...failed, errors: checks.errors };
  return { rows, errors, warnings, notes: checks.warnings, changes, switches: ids.size, count: p.rows.length };
}

// --- SC-31. Rectangles are anchored to a stable row ID and a bound device column. ---
function csvGridProblem(r, columns) {
  const rows = r.switches || [];
  const grid = [...$("swRows").querySelectorAll("tr[data-row]")];
  const visible = (n) => n.getClientRects().length && getComputedStyle(n).visibility === "visible";
  if (grid.length !== rows.length || new Set(rows.map((row) => row.id)).size !== rows.length ||
      grid.some((tr, i) => !visible(tr) || tr.dataset.row !== rows[i].id))
    return "Clear filters and restore the original row order before pasting a range.";
  const header = [...$("swHead").querySelectorAll("[data-key]")];
  if (!columns.length || header.length !== columns.length || new Set(columns).size !== columns.length ||
      header.some((th, j) => th.dataset.key !== columns[j] || !visible(th)))
    return "The visible columns do not match this recipe. Restore all columns before pasting.";
  return "";
}
function csvPastePlan(r, text, rowId, key, keepBlanks = false) {
  const fail = (why) => ({ errors: [why], rows: [], changes: [] });
  const columns = fleetGridColumns(csvRecipeCopy(r));
  const problem = csvGridProblem(r, columns);
  if (problem) return fail(problem);
  const top = r.switches.findIndex((row) => row.id === rowId), left = columns.indexOf(key);
  if (top < 0 || left < 0) return fail("Choose a valid starting row and column.");
  const p = parseCsv(text, { rectangle: true, maxRows: CONFIG.MAX_FLEET_ROWS });
  if (p.errors.length) return fail(p.errors[0]);
  if (!p.rows.length) return fail("Paste a rectangle of tab-separated cells.");
  const height = p.rows.length, width = p.rows[0].length;
  if (top + height > r.switches.length || left + width > columns.length)
    return fail("The range extends beyond the editable switch rows or columns. Add rows or choose a smaller range.");
  const rows = structuredClone(r.switches);
  const grid = $("swRows").querySelectorAll("tr[data-row]");
  const changes = [], ids = new Set();
  let overwritten = 0;
  for (let i = 0; i < height; i++) {
    const row = rows[top + i], inputs = grid[top + i].querySelectorAll("input[data-key]");
    if (!row.values) row.values = {};
    for (let j = 0; j < width; j++) {
      const k = columns[left + j], input = inputs[left + j];
      if (!input || input.dataset.key !== k || input.dataset.row !== row.id || input.disabled || input.readOnly ||
          !input.getClientRects().length || getComputedStyle(input).visibility !== "visible")
        return fail("Row " + (top + i + 1) + " has no editable " + k + " cell. Restore the grid and try again.");
      const old = row.values[k] || "", value = p.rows[i][j];
      const next = keepBlanks && !value ? old : value;
      const label = (v) => v || "Inherited · " + (r.values[k] || "empty");
      if (old !== next) {
        if (old) overwritten++;
        if (next) row.values[k] = next;
        else delete row.values[k];
        ids.add(row.id);
      }
      changes.push([top + i + 1, k, label(old), label(next), old === next ? "Keep" : next ? "Set" : "Inherit"]);
    }
  }
  const checks = csvCheckRows(r, rows, ids);
  const range = "Rows " + (top + 1) + "–" + (top + height) + " · " + key + " to " + columns[left + width - 1] +
    " · " + height + " × " + width + " = " + changes.length + " cells · " + overwritten + " overwritten";
  return { ...checks, rows: checks.errors.length ? [] : rows, changes, range, changed: ids.size };
}

// --- Review and commit. A plan can be used only for the exact input and recipe reviewed. ---
const csvUndo = new WeakMap();
function csvStamp(r) {
  return JSON.stringify([switchRecipeStamp(r), r.switches, teamPolicies]);
}
function csvUpdateUndo(r) {
  const entry = csvUndo.get(r);
  const undo = $("swCsvUndo");
  if (entry && JSON.stringify(r.switches) !== entry.after) csvUndo.delete(r);
  undo.hidden = !csvUndo.has(r);
  undo.title = undo.hidden ? "" : "Restore the switch list before " + entry.label;
}
function csvCommit(r, plan, label, selected = swSelectedId) {
  if (!plan || plan.errors.length || !plan.rows.length || current() !== r || csvStamp(r) !== plan.stamp ||
      plan.text !== plan.box.value || editorPending || busy) {
    message("The input or recipe changed. Review it again before applying. No switches changed.");
    return;
  }
  // Check the actual payload size before creating work that Save project cannot keep.
  const project = projectPayload();
  project.recipes = project.recipes.map((x) => x === r ? { ...x, switches: plan.rows } : x);
  try {
    assertProjectSaveSize(project);
  } catch (e) {
    message(e.message + " No switches changed.");
    return;
  }
  csvUndo.set(r, {
    before: structuredClone(r.switches), after: JSON.stringify(plan.rows), selected: swSelectedId, label,
  });
  r.switches = plan.rows;
  swSelectedId = selected;
  touchAndAutosaveNow();
  renderSwitches();
  message(label + " Undo is available until the list changes.");
}
$("swCsvUndo").onclick = () => {
  const r = current();
  csvUpdateUndo(r);
  const entry = csvUndo.get(r);
  if (!entry) return message("The switch list has changed. Undo is no longer available.");
  if (entry.before === undefined) delete r.switches;
  else r.switches = entry.before;
  csvUndo.delete(r);
  swSelectedId = entry.selected;
  touchAndAutosaveNow();
  renderSwitches();
  $("swImport").focus({ preventScroll: true });
  message("Undid the last CSV or paste edit. Restored the previous switches and their IDs.");
};

// Invalidate a pending read synchronously, including when the operator pastes, restores
// previous text, reloads the same filename or closes the dialog. Never reuse a failed parse.
function csvSource(box, file, back, limit, refresh) {
  let revision = 0, previous = "", source = "";
  const changed = (status = "") => {
    back.hidden = !previous || previous === box.value;
    if (!status && (box.value.length > limit || enc.encode(box.value).length > limit))
      status = "CSV text is too large (max " + limit / 1048576 + " MiB).";
    refresh(status, source);
  };
  const set = (text, label = "") => {
    revision++;
    source = label;
    box.value = text;
    changed();
  };
  box.addEventListener("input", () => {
    revision++;
    source = "";
    changed();
  });
  back.onclick = () => {
    const restore = previous;
    previous = "";
    set(restore, "Previous text");
    box.focus();
  };
  file.addEventListener("change", async () => {
    const f = file.files[0];
    if (!f) return;
    const ticket = ++revision, recipe = current();
    file.value = "";
    if (box.value) previous = box.value;
    box.value = "";
    source = f.name;
    changed("Reading " + f.name + "…");
    if (f.size > limit) return changed("CSV file is too large (max " + limit / 1048576 + " MiB).");
    let text;
    try {
      text = await f.text();
    } catch (e) {
      if (ticket === revision && box.isConnected) changed("Could not read " + f.name + ". Load the file again or paste its text.");
      return;
    }
    if (ticket !== revision || !box.isConnected) return;
    if (current() !== recipe) return changed("The recipe changed while the file was loading. Load the file again.");
    set(text, f.name);
  });
  return { set, close: () => { revision++; } };
}

// Page large reviews instead of adding tens of thousands of nodes on each keystroke.
function csvReviewTable(headings, records) {
  const body = el("tbody");
  const table = el("table", {}, el("thead", {}, el("tr", {}, headings.map((h) => el("th", { scope: "col" }, h)))), body);
  const box = el("div", { className: "sc-csv-scroll", tabIndex: 0 }, table);
  const page = el("span", { ariaLive: "polite" });
  const prev = el("button", { type: "button" }, "Previous"), next = el("button", { type: "button" }, "Next");
  const size = 30;
  const show = (at) => {
    const end = Math.min(at + size, records.length);
    body.replaceChildren(...records.slice(at, end).map((row) => el("tr", {}, row.map((v) => el("td", {}, v)))));
    page.textContent = (at + 1) + "–" + end + " of " + records.length;
    prev.disabled = !at;
    next.disabled = end === records.length;
    prev.onclick = () => show(at - size);
    next.onclick = () => show(end);
    box.scrollTop = 0;
  };
  show(0);
  return el("div", { className: "sc-csv-review" }, box,
    records.length > size ? el("div", { className: "sc-csv-actions" }, prev, page, next) : "");
}
function csvMessages(box, messages, cls = "bad") {
  if (!messages?.length) return;
  for (const msg of messages.slice(0, 4)) box.append(el("p", { className: cls }, msg));
  if (messages.length > 4) box.append(el("details", {}, el("summary", {}, "Show all " + messages.length),
    csvReviewTable(["Details"], messages.map((msg) => [msg]))));
}
function csvReviewNotes(summary, warnings) {
  if (!warnings?.length) return;
  const details = el("details", {}, el("summary", {}, "Review " + warnings.length + (warnings.length === 1 ? " check note" : " check notes")));
  csvMessages(details, warnings, "warn");
  summary.append(details);
}

function openImportDialog(schedule = false) {
  const r = current();
  const columns = el("p", { className: "muted fleet-columns" });
  const example = schedule ? { text: "HOSTNAME,INTERFACE,DESCRIPTION\nEXAMPLE-SW-01,Gi1/1,\"Pump, West\"" }
    : fillFleetColumnsLine(columns, csvRecipeCopy(r));
  if (schedule) columns.append("One row per HOSTNAME and INTERFACE. Use a full name or an unambiguous alias such as Gi1/3. ",
    "Use ROLE, VLAN, DESCRIPTION, IP, MASK, NATIVE_VLAN or ALLOWED_VLANS. A blank leaves the setting unchanged. ",
    "Use [inherit] for shared defaults, [clear] to omit a description or VLAN setting, and [set] before a literal like [set][clear]. ",
    "Changing role clears address and trunk settings the new role cannot use.");
  if (!schedule) columns.append(" Optional [ROUTING_DOMAIN] sets the network for address checks. Blank uses the recipe domain.");
  const box = el("textarea", { rows: 6, placeholder: example.text, ariaLabel: schedule ? "Port schedule CSV" : "CSV text" });
  box.spellcheck = false;
  const file = el("input", { type: "file", accept: ".csv,.txt,.tsv,text/csv,text/plain", className: "fileinput" });
  const back = el("button", { type: "button", hidden: true }, "Return to previous text");
  const summary = el("div", { className: "sw-import-summary", ariaLive: "polite" });
  const have = (r.switches || []).length;
  let primary, replace, addPlan, replacePlan;
  const refresh = (status, source) => {
    addPlan = replacePlan = null;
    primary.disabled = true;
    if (replace) replace.disabled = true;
    summary.replaceChildren();
    const line = (text, className = "") => summary.append(el("p", { className }, text));
    if (status) return line(status, status.startsWith("Reading ") ? "muted" : "bad");
    if (source) line("Source · " + source, "muted");
    const text = box.value;
    if (!text.trim()) return line("Paste a CSV or load a file to preview the changes.", "muted");
    const stage = { box, text, stamp: csvStamp(r) };
    if (schedule) {
      const plan = portSchedulePlan(r, text);
      csvMessages(summary, plan.errors);
      csvMessages(summary, plan.warnings, "warn");
      if (plan.errors.length) return;
      line(plan.count + (plan.count === 1 ? " schedule row" : " schedule rows") + " · " +
        plan.switches + (plan.switches === 1 ? " switch changed" : " switches changed") + " · " +
        plan.changes.length + (plan.changes.length === 1 ? " changed setting" : " changed settings"), "sc-csv-counts");
      if (!plan.changes.length) return line("No changes to apply.", "muted");
      summary.append(csvReviewTable(["Switch", "Interface", "Setting", "Before", "After"], plan.changes));
      csvReviewNotes(summary, plan.notes);
      addPlan = { ...stage, ...plan };
      primary.disabled = false;
      return;
    }
    const parsed = switchRowsFromCsv(r, text);
    csvMessages(summary, parsed.errors);
    if (parsed.errors.length) return;
    line(parsed.rows.length + (parsed.rows.length === 1 ? " row found." : " rows found.") +
      " Columns used: " + (parsed.header.join(", ") || "none") + ".");
    if (parsed.version) line("Resolved snapshot · " + parsed.version + ". Empty port descriptions and VLANs stay empty.");
    if (parsed.ignoredColumns.length) line("Ignored columns: " + parsed.ignoredColumns.join(", ") + ".", "warn");
    if (parsed.portCols.length)
      summary.append(el("details", { open: parsed.portCols.length <= 4 },
        el("summary", {}, parsed.portCols.length + " port columns"), el("p", {}, parsed.portCols.join(", "))));
    for (const note of inheritedCellsSummary(parsed, r)) line(note);
    csvMessages(summary, parsed.warnings.filter((s) => !s.startsWith("Columns not used")), "warn");
    const placement = csvFleetPlan(r, parsed, true);
    const addition = have ? csvFleetPlan(r, parsed, false) : placement;
    line("Replace · " + placement.counts, "sc-csv-counts");
    if (have && placement.changes.filter((c) => c[1] === "Deleted").length === have)
      line("Replace drops the " + have + " switch" + (have === 1 ? "" : "es") + " in the list.", "notice warning");
    if (have && placement.changes.length) summary.append(el("details", {},
      el("summary", {}, "Review replacement by hostname"),
      csvReviewTable(["Switch", "Change", "Old row", "New row"], placement.changes)));
    if (placement.errors.length) {
      if (have) line("Replace is blocked", "bad");
      csvMessages(summary, placement.errors);
    } else {
      replacePlan = { ...stage, ...placement };
      replace.disabled = false;
    }
    if (addition.errors.length) {
      if (have) {
        line("Add is blocked", "bad");
        csvMessages(summary, addition.errors);
      }
    } else {
      addPlan = { ...stage, ...addition };
      primary.disabled = false;
    }
    csvReviewNotes(summary, [...new Set([...(placement.warnings || []), ...(addition.warnings || [])])]);
  };
  const input = csvSource(box, file, back, schedule ? CSV_SCHEDULE_LIMIT : CSV_LIMIT, refresh);
  const helper = schedule
    ? el("button", { type: "button", onclick: () => csvExportList("schedule") }, "Export port schedule")
    : el("button", {
      type: "button", title: "Use the columns and sample choice from the CSV template controls",
      onclick: () => input.set(fleetCsvTemplate(r, $("swTemplateMode").value, $("swTemplateData").value).text,
        $("swTemplateData").selectedOptions[0].textContent),
    }, "Start from template");
  const body = el("div", { className: "sc-csv-body" },
    columns, el("p", { className: "muted" }, "UTF-8 · comma, semicolon or tab. ", CSV_WIDTH_NOTE, " ", CSV_QUOTE_NOTE),
    box, el("div", { className: "actions" }, el("label", { className: "filebutton" }, "Load file", file), helper, back), summary);
  return showDialog({
    title: schedule ? "Port schedule" : "Import CSV", body,
    actions: [
      ...(schedule ? [] : [{ label: "Replace the list", value: "replace", disabled: true, aside: true, danger: !!have }]),
      { label: "Cancel", value: null },
      { label: schedule ? "Apply schedule" : "Add to the list", value: "add", primary: true, disabled: true },
    ],
    onOpen: (dlg) => {
      dlg.classList.add("dlg-wide", "sc-csv-dialog");
      primary = dlg.querySelector(".dialog-actions .primary");
      replace = dlg.querySelector(".dialog-actions .aside");
      refresh();
      box.focus();
    },
  }).then(async (choice) => {
    input.close();
    const plan = choice === "replace" ? replacePlan : addPlan;
    const cancelled = () => message("Import cancelled; the switch list is unchanged.");
    if (!choice || !plan) return cancelled();
    if (choice === "replace" && have) {
      const review = el("div", { className: "sc-csv-body" },
        el("p", {}, plan.counts),
        el("p", {}, "Only unique matching hostnames keep their IDs. Settings absent from the file follow Build. You can undo once before editing the list."),
        plan.changes.length ? csvReviewTable(["Switch", "Change", "Old row", "New row"], plan.changes) : "");
      if (!await confirmDialog("Replace the switch list?", review, { ok: "Confirm replacement", danger: true }))
        return cancelled();
    }
    const n = plan.rows.length - (choice === "add" ? have : 0);
    const label = schedule ? "Updated " + plan.changes.length + (plan.changes.length === 1 ? " port setting on " : " port settings on ") +
      plan.switches + (plan.switches === 1 ? " switch." : " switches.") :
      "Imported " + n + " switch" + (n === 1 ? "" : "es") + (choice === "replace" ? ", replacing the list." : ".");
    csvCommit(r, plan, label, schedule ? swSelectedId : null);
  });
}

function openPasteDialog(anchor, text = "") {
  const r = current(), rows = r.switches || [];
  const columns = fleetGridColumns(csvRecipeCopy(r));
  if (!rows.length || !columns.length) return message("Add switches with editable device fields before pasting a range.");
  const row = el("select", { ariaLabel: "Starting switch" },
    rows.map((x, i) => option(x.id, (i + 1) + " · " + (csvHost(r, x) || "No hostname"))));
  const field = el("select", { ariaLabel: "Starting column" }, columns.map((k) => option(k, k)));
  row.value = anchor ? anchor.dataset.row : swSelectedId || rows[0].id;
  field.value = anchor ? anchor.dataset.key : columns[0];
  const blanks = el("select", { ariaLabel: "Blank cells" },
    option("inherit", "Inherit Device details"), option("keep", "Keep existing values"));
  const box = el("textarea", { rows: 4, ariaLabel: "Cells to paste", placeholder: "Paste tab-separated cells without a header" });
  box.spellcheck = false;
  box.value = text;
  const summary = el("div", { className: "sw-import-summary", ariaLive: "polite" });
  const body = el("div", { className: "sc-csv-body" },
    el("p", { className: "muted" }, "Paste spreadsheet cells without a header. Only the visible device fields can be changed. Review the range before applying."),
    el("div", { className: "sc-csv-options" }, el("label", {}, "Start at switch", row),
      el("label", {}, "First column", field), el("label", {}, "Blank cells", blanks)), box, summary);
  let plan, apply;
  const selection = () => JSON.stringify([row.value, field.value, blanks.value]);
  const refresh = () => {
    plan = null;
    apply.disabled = true;
    summary.replaceChildren();
    if (!box.value) return;
    if (box.value.length > CSV_LIMIT || enc.encode(box.value).length > CSV_LIMIT)
      return csvMessages(summary, ["Pasted text exceeds 2 MiB."]);
    const proposal = csvPastePlan(r, box.value, row.value, field.value, blanks.value === "keep");
    if (proposal.range) summary.append(el("p", { className: "sc-csv-counts" }, proposal.range));
    csvMessages(summary, proposal.errors);
    if (proposal.changes.length)
      summary.append(csvReviewTable(["Row", "Field", "Before", "After", "Action"], proposal.changes));
    csvReviewNotes(summary, proposal.warnings);
    if (proposal.errors.length) return;
    if (!proposal.changed) return summary.append(el("p", { className: "muted" }, "No changes to apply."));
    plan = { ...proposal, box, text: box.value, stamp: csvStamp(r), selection: selection() };
    apply.disabled = false;
  };
  for (const select of [row, field, blanks]) select.addEventListener("change", refresh);
  box.addEventListener("input", refresh);
  return showDialog({
    title: "Preview paste range", body,
    actions: [{ label: "Cancel", value: false }, { label: "Apply range", value: true, primary: true, disabled: true }],
    onOpen: (dlg) => {
      dlg.classList.add("dlg-wide", "sc-csv-dialog");
      apply = dlg.querySelector(".dialog-actions .primary");
      refresh();
      box.focus();
    },
  }).then((ok) => {
    if (!ok || !plan) return message("Paste cancelled. The switch list is unchanged.");
    if (selection() !== plan.selection || csvPastePlan(r, box.value, row.value, field.value, blanks.value === "keep").errors.length)
      return message("The grid changed. Preview the range again.");
    // The originating input may have regained focus, and patchSwitchGrid leaves that input alone.
    if (anchor && document.activeElement === anchor) anchor.blur();
    csvCommit(r, plan, "Applied the range of " + plan.changes.length + " cells.", row.value);
    if (anchor && canFocus(anchor)) anchor.focus({ preventScroll: true });
  });
}

// --- SC-14. Check the exact output before requesting a download. CSV quoting alone does
// not prevent spreadsheet formulas. A prefixed copy is deliberately distinct from raw CSV.
const CSV_FORMULA = /^\s*[=+\-@]/;
function csvDownloadReview(csv, filename, title, note, preview = false) {
  if (csv.errors?.length) return message(listFew(csv.errors, 3));
  if (!csv.text) return message("This recipe has no per-switch fields or ports to put in a CSV.");
  const parsed = parseCsv(csv.text);
  if (parsed.errors.length) return message("CSV could not be prepared. " + parsed.errors[0]);
  const { rawHeader, rawRows } = parsed;
  const risky = [];
  rawRows.forEach((cells, i) => cells.forEach((value, j) => {
    if (CSV_FORMULA.test(value)) risky.push("row " + (i + 1) + " " + rawHeader[j]);
  }));
  const warning = risky.length ? risky.length + (risky.length === 1 ? " cell starts" : " cells start") +
    " with =, +, - or @ (" + listFew(risky, 3) + "). A spreadsheet may run a formula. Open exact raw CSV as text." : "";
  const downloadFile = (guard) => {
    let text = csv.text;
    if (guard) {
      const safe = rawRows.map((row) => Object.fromEntries(rawHeader.map((h, i) =>
        [h, (CSV_FORMULA.test(row[i]) ? "'" : "") + row[i]])));
      text = toCsv(rawHeader, safe);
    }
    downloadCsv(text.replace(/\r\n?/g, "\n"), guard ? filename.replace(/\.csv$/, "-spreadsheet.csv") : filename);
    message(title + " download requested. " + (guard ? "Formula-like cells have an apostrophe prefix." : warning || note));
  };
  if (!preview && !warning) return downloadFile(false);
  const sample = rawRows.slice(0, 2);
  const sensitive = rawHeader.filter((h) =>
    /password|secret|token|credential|key|community|user|host|site|address|description|(?:^|[_ ])ip\b/i.test(h) ||
    (!CONFIG.FLEET_COLUMN_ORDER.includes(h) && !portColumnOf(h) && h !== CSV_RECIPE_COLUMN));
  const body = el("div", { className: "sc-csv-body" },
    el("p", {}, note),
    el("p", { className: "sc-csv-counts" }, rawHeader.length + " columns · " + rawRows.length + " data rows · UTF-8 with BOM"),
    sensitive.length ? el("p", { className: "muted" }, "Review potentially sensitive fields before sharing, including " + listFew(sensitive, 5) + ".") : "",
    warning ? el("p", { className: "notice warning" }, warning + " The spreadsheet copy prefixes those cells with an apostrophe and changes their values.") : "",
    csvReviewTable(["Column", ...sample.map((_, i) => "Row " + (i + 1))],
      rawHeader.map((h, i) => [h, ...sample.map((row) => row[i])])));
  return showDialog({
    title, body,
    actions: [
      { label: "Cancel", value: null },
      { label: warning ? "Download exact raw CSV" : "Download CSV", value: "raw", danger: !!warning, primary: !warning },
      ...(warning ? [{ label: "Download spreadsheet copy", value: "guard", primary: true }] : []),
    ],
    onOpen: (dlg) => {
      dlg.classList.add("dlg-wide", "sc-csv-dialog");
      dlg.querySelector(".dialog-actions button").focus();
    },
  }).then((choice) => {
    if (choice) downloadFile(choice === "guard");
  });
}

function csvDownloadTemplate(preview) {
  const r = current(), mode = $("swTemplateMode").value, data = $("swTemplateData").value;
  const csv = fleetCsvTemplate(r, mode, data);
  const suffix = { description: "port-descriptions", all: "all-port-settings", none: "fields-only" }[mode];
  // Shareable files must not carry a recipe name in the filename either.
  const name = "switchcard-fleet-template-" + data + "-" + suffix + ".csv";
  const note = {
    headers: "Headers only. No switch values or descriptions are included.",
    fictional: "Two fictional examples. Replace the sample values before importing.",
    seeded: "Seed with current values includes local Device details and the selected Build port settings. Review them before sharing.",
  }[data];
  return csvDownloadReview(csv, name, "CSV template", note, preview || data === "seeded");
}

function csvExportList(mode) {
  const r = current(), rows = r.switches || [];
  if (!rows.length) return message("No switches to export yet.");
  const stem = csvFileStem(r) + ".csv";
  if (mode === "schedule")
    return csvDownloadReview(portScheduleCsv(r, rows), "switchcard-port-schedule-" + stem, "Port schedule",
      "One row per switch and interface. [inherit] follows Build and [clear] pins a blank.");
  if (mode === "snapshot")
    return csvDownloadReview(switchSnapshotCsv(r, rows), "switchcard-resolved-" + stem, "Resolved snapshot",
      "Effective switch and port values are pinned on import, including empty descriptions and VLAN settings. Reopen with Import CSV using the same recipe. " +
      csvRecipeVersion(r), true);
  return csvDownloadReview(switchRowsToCsv(r, rows), "switchcard-switches-" + stem, "CSV for editing",
    "Only overrides are saved. Fill required per-switch fields. Other blanks follow Build.");
}

// Build owns the shared port table and its semantic checks. The CSV controls share the
// reader and show the proposed edits without normalizing the live table on a failed read.
let csvPortReview = null;
function csvPreviewPorts(status, source) {
  const r = current(), text = $("portCsv").value;
  const box = $("portCsvSummary");
  csvPortReview = null;
  $("applyPortCsv").disabled = !!status;
  box.replaceChildren();
  if (status) return csvMessages(box, [status], status.startsWith("Reading ") ? "muted" : "bad");
  if (!text.trim()) return;
  if (source) box.append(el("p", { className: "muted" }, "Source · " + source));
  const proposal = applyPortCsv(r, text);
  if (proposal.errors.length) {
    csvMessages(box, proposal.errors);
    $("applyPortCsv").disabled = true;
    return;
  }
  csvPortReview = { r, text, stamp: switchRecipeStamp(r) };
  const changes = [];
  proposal.ports.forEach((port, i) => {
    for (const attr of PORT_ATTRS) {
      const old = r.ports[i]?.[attr] || "", next = port[attr] || "";
      if (old !== next) changes.push([port.name, attr, old || "Empty", next || "Empty"]);
    }
  });
  box.append(el("p", { className: "sc-csv-counts" }, proposal.rows + " rows · " + proposal.portsChanged + " ports changed · " + changes.length + " settings"));
  csvMessages(box, proposal.warnings, "warn");
  if (proposal.ignored.length) box.append(el("p", { className: "warn" }, "Ignored columns: " + proposal.ignored.join(", ") + "."));
  if (changes.length) box.append(csvReviewTable(["Interface", "Setting", "Before", "After"], changes));
}
function csvBuildReady(r) {
  const text = $("portCsv").value;
  if ($("applyPortCsv").disabled || enc.encode(text).length > 1048576) return false;
  if (csvPortReview && (csvPortReview.r !== r || csvPortReview.stamp !== switchRecipeStamp(r) || csvPortReview.text !== text)) {
    csvPreviewPorts();
    message("The recipe or port CSV changed. Review the updated settings and apply again.");
    return false;
  }
  return true;
}
const csvBuildSource = csvSource($("portCsv"), $("portCsvInput"), $("portCsvBack"), 1048576, csvPreviewPorts);
$("portCsvUndo").onclick = () => {
  $("undoPortChange").click();
  $("portCsv").focus();
};
