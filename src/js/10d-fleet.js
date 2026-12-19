// --- Fleet fields and checks (SC-07, SC-08, SC-10) ---
// Device details always supply the normal columns. A valid switch role can add columns,
// including the implied management field. Only generate() on that switch requires them.
// CSV callers can supply just the port settings, before binding ordinary cells.
function fleetDeviceKeys(r, rows = r.switches || []) {
  const base = { ...r, roles: { ...r.roles }, ports: (r.ports || []).map((p) => ({ ...p })) };
  normalizePorts(base);
  if (keys(r.template || "").includes("PORTS")) {
    const used = new Set(base.ports.map((p) => p.role));
    for (const row of rows || [])
      for (const [name, set] of Object.entries(row?.ports || {})) {
        const role = String(set?.role || "").toLowerCase();
        if (!used.has(role) && ROLE_NAMES.includes(role) && resolvePortName(name, r.interfaces)) {
          used.add(role);
          base.ports.push({ role });
        }
      }
  }
  return deviceKeys(base);
}
function fleetGridColumns(r, rows) {
  const fields = fleetDeviceKeys(r, rows);
  const first = CONFIG.FLEET_COLUMN_ORDER.filter((k) => fields.includes(k));
  return first.concat(fields.filter((k) => !first.includes(k)));
}

// E02: never let alignment silently pick a winner between two spellings of a
// switch port. A single case variant remains valid. Combine compatible fragments
// before the first check so the same settings survive alignment and a later save.
function validateFleetPortAliases(r, row, who, notes) {
  const ports = new Map();
  for (const [name, set] of Object.entries(row.ports)) {
    const canonical = resolvePortName(name, r.interfaces);
    const key = (canonical || name).toLowerCase();
    const prior = ports.get(key);
    if (!prior) {
      ports.set(key, { name, set });
      continue;
    }
    const conflict = Object.keys(set).find((k) => Object.hasOwn(prior.set, k) && prior.set[k] !== set[k]);
    const omitConflict = Object.keys(CSV_OMIT).find((attr) =>
      (set[CSV_OMIT[attr]] && prior.set[attr]) || (prior.set[CSV_OMIT[attr]] && set[attr]));
    const pair = '"' + commentSafe(prior.name, 60) + '" and "' + commentSafe(name, 60) + '"';
    if (conflict || omitConflict)
      throw Error(who + ": conflicting " + (conflict || omitConflict) + " settings for " + pair +
        ". Use one entry for this interface.");
    prior.set = { ...prior.set, ...set };
    prior.name = canonical || prior.name;
    notes.push(who + ": combined compatible port settings for " + pair + ".");
  }
  if (ports.size < Object.keys(row.ports).length)
    row.ports = Object.fromEntries([...ports.values()].map(({ name, set }) => [name, set]));
}

// A row can opt into a named routing domain or follow the recipe. Without a name,
// comparisons are local to this recipe. These names never enter the configuration.
function validFleetDomain(value) {
  return value === undefined || (typeof value === "string" && value.length <= 64 && !sanitizeSingleLine(value).changed);
}
function fleetDomain(r, row) {
  return String(row?.routingDomain || "").trim() || String(r.routingDomain || "").trim();
}
function fleetIpKey(domain, ip) {
  return domain.toLowerCase() + "\n" + ip;
}
// Use the same bindings as generation, never stale IPs on ports that have changed role.
// Mask is evidence for the operator, not part of the address key.
function fleetAddresses(rr, bound) {
  const list = [];
  if (bound.includes("MGMT_IP") && ipv4(String(rr.values.MGMT_IP || "").trim()))
    list.push({ name: "MGMT_IP", kind: "management", ip: rr.values.MGMT_IP.trim(),
      mask: bound.includes("MGMT_MASK") ? String(rr.values.MGMT_MASK || "").trim() : "" });
  if (keys(rr.template || "").includes("PORTS")) {
    const names = new Set(rr.interfaces);
    for (const p of rr.ports)
      if (names.has(p.name) && keys(rr.roles[p.role] || "").includes("PORT_IP") && ipv4(String(p.ip || "").trim()))
        list.push({ name: p.name, kind: "routed", ip: p.ip.trim(), mask: String(p.mask || "").trim() });
  }
  return list;
}
// Only explicitly shared names join two recipes. No recursive validation, generation or
// changes to switchRowCache while looking up addresses in another recipe.
function visitFleetPeers(r, domains, visit) {
  if (!domains.size) return;
  for (const other of recipes) {
    if (other === r || other.id === r.id) continue;
    (other.switches || []).forEach((row, i) => {
      const domain = fleetDomain(other, row);
      if (!domain || !domains.has(domain.toLowerCase())) return;
      const { rr } = switchRowRecipe(other, row);
      const bound = deviceKeys(rr);
      visit(other, row, i + 1, domain, rr, bound, fleetAddresses(rr, bound));
    });
  }
}
function fleetCollisionText(group) {
  const locations = new Map();
  const cross = group.uses.some((a) => a.recipeId !== group.uses[0].recipeId);
  for (const a of group.uses) {
    const key = JSON.stringify([a.recipeId, a.name, a.mask]);
    if (!locations.has(key)) locations.set(key, { a, rows: [] });
    locations.get(key).rows.push(a.n);
  }
  const scope = group.domain ? 'Domain “' + group.domain + '” · ' : "";
  if (locations.size === 1 && group.uses[0].kind === "routed") {
    const { a, rows } = locations.values().next().value;
    return scope + "Routed port addresses · rows " + listFew(rows, 12) + " use the same ones (" +
      [a.name, a.ip, a.mask].filter(Boolean).join(" ") + ").";
  }
  const parts = [...locations.values()].map(({ a, rows }) => {
    const where = (cross ? a.recipeName + " " : "") + (rows.length === 1 ? "row " : "rows ") + listFew(rows, 12);
    const address = a.name + " " + group.ip + (a.mask ? " " + a.mask : "");
    return where + " (" + address + ")";
  });
  return scope + "Repeated IP " + group.ip + " · " + listFew(parts, 8) + ".";
}
function fleetCollisions(r, results) {
  const groups = new Map(), domains = new Set();
  function add(recipe, row, n, domain, addresses) {
    for (const a of addresses) {
      const key = fleetIpKey(domain, a.ip);
      if (!groups.has(key)) {
        if (recipe !== r) continue; // a collision solely between other recipes is theirs to review
        groups.set(key, { domain, ip: a.ip, uses: [] });
      }
      groups.get(key).uses.push({ recipeId: recipe.id, recipeName: recipe.name, rowId: row.id, n, ...a });
    }
  }
  for (const x of results) {
    if (x.domain) domains.add(x.domain.toLowerCase());
    add(r, x.row, x.n, x.domain, x.addresses);
  }
  visitFleetPeers(r, domains, (other, row, n, domain, rr, bound, addresses) => add(other, row, n, domain, addresses));
  const collisions = [];
  for (const group of groups.values()) {
    // generate() already blocks reuse between interfaces of a single switch.
    if (!group.uses.some((a) => a.recipeId !== r.id || a.n !== group.uses[0].n)) continue;
    group.text = fleetCollisionText(group);
    collisions.push(group);
    for (const a of group.uses) {
      if (a.recipeId !== r.id) continue;
      const x = results[a.n - 1];
      const where = a.kind === "management" ? { kind: "row", key: "MGMT_IP" } : { kind: "port", name: a.name, attr: "ip" };
      x.collisions.push({ level: "warning", text: a.name + " · " + a.ip + " is also used by another switch.",
        recipeId: r.id, rowId: x.row.id, owner: "switch", where });
    }
  }
  return collisions;
}
// Same-domain management duplicates already have a blocking, clickable row error.
// Keep their group in the fleet overview and filters, without repeating it in the panel.
function fleetCollisionNotes(x) {
  const notes = x.collisions || [];
  if (!notes.length || !x.findings.some((f) => f.where?.kind === "row" && f.where.key === "MGMT_IP")) return notes;
  return notes.filter((f) => f.where.key !== "MGMT_IP");
}

// A role change can require a value that has never been set on this row. The shared
// port editor cannot show a routed IP input for a port that is Unused there.
function fleetPortOwner(r, settings, where) {
  const own = settings.filter((c) => c.name.toLowerCase() === where.name.toLowerCase());
  if (own.some((c) => c.attr === where.attr)) return "switch";
  if (where.attr === "trunkSettings" && own.some((c) => where.trunkAttr ? c.attr === where.trunkAttr : TRUNK_ATTRS.includes(c.attr))) return "switch";
  const role = own.find((c) => c.attr === "role");
  const base = findPortByName(r.ports, where.name);
  if (role && ["ip", "mask", "vlan"].includes(where.attr) &&
      ROLE_NAMES.includes(role.value.toLowerCase()) && role.value.toLowerCase() !== base?.role)
    return "switch";
  return "shared";
}
// Keep the generator's where contract. Source lines refer to the template, role, sources
// or generated file as indicated. Only attach a line when the binding can be located.
function fleetFindingSource(rr, w) {
  if (w.kind === "file") return { kind: "file", line: w.line, col: w.col };
  const port = w.kind === "port" && findPortByName(rr.ports, w.name);
  const key = port ? { ip: "PORT_IP", mask: "PORT_MASK", vlan: "VLAN", description: "DESCRIPTION" }[w.attr] : w.key;
  if (!key) return null;
  const lineOf = (text) => text.split("\n").findIndex((line) =>
    keys(line).some((k) => k === key || (k === "MGMT_INTERFACE" && key === mgmtImpliedKey(rr)))) + 1;
  if (!port) {
    const template = lineOf(rr.template);
    if (template) return { kind: "template", line: template };
    const sources = keys(rr.template).includes("MGMT_SOURCES") && lineOf(mgmtSourcesText(rr));
    if (sources) return { kind: "sources", line: sources };
  }
  if (!keys(rr.template).includes("PORTS")) return null;
  for (const role of port ? [port.role] : new Set(rr.ports.map((p) => p.role))) {
    const line = lineOf(rr.roles[role] || "");
    if (line) return { kind: "role", role, line };
  }
  return null;
}
function fleetFindings(r, row, hit) {
  const out = [], missing = new Map();
  for (const f of [...hit.portFindings, ...hit.g.findings]) {
    const w = f.where || {};
    // An absent custom value can leave {{ZONE}} in the generated file. Suppress
    // the second jump to Manage only if *all* remaining braces are explained by
    // missing fields. Keep the template error for any malformed or unknown token.
    if (w.kind === "template" && f.text === "The template contains unresolved or unsupported placeholders.") {
      const fields = keys(hit.g.text).map((key) => missing.get(fleetIssueKey({ kind: "field", key }))).filter(Boolean);
      const supplied = Object.fromEntries(fields.map((issue) => [issue.where.key, ""]));
      if (fields.length && !/{{|}}/.test(substitute(hit.g.text, supplied))) {
        for (const issue of fields) (issue.related ||= []).push(f.text);
        continue;
      }
    }
    const port = w.kind === "port" && findPortByName(hit.rr.ports, w.name);
    const field = w.kind === "field";
    // Missing IP/mask/VLAN can be reported once by validation, then again for each
    // template line. One repair, one link. Retain every diagnostic for inspection.
    const empty = field ? !String(hit.rr.values[w.key] || "").trim()
      : port && ["vlan", "ip", "mask"].includes(w.attr) && !String(port[w.attr] || "").trim();
    const key = f.level === "error" && empty && fleetIssueKey(w);
    if (key && missing.has(key)) {
      const first = missing.get(key);
      (first.related ||= []).push(f.text);
      continue;
    }
    const issue = { ...f, recipeId: r.id, rowId: row.id, owner: w.kind };
    if (w.kind === "port") issue.owner = fleetPortOwner(r, hit.portSettings, w);
    if (field) issue.owner = row.values?.[w.key] || r.fieldSpecs?.[w.key]?.scope === "row" ? "switch" : "shared";
    if (field && r.fieldSpecs?.[w.key]?.scope === "row" && f.text === w.key + " is required.")
      issue.text = w.key + " requires a value on this switch. A shared default cannot fill it.";
    if (f.level === "error") {
      issue.source = fleetFindingSource(hit.rr, w);
      // A field activated only by this row has no editor on Build. Conversely, an
      // impossible role command has no editable value in the shared port table.
      if (field && issue.source?.kind === "role" && !deviceKeys({ ...r, roles: { ...r.roles } }).includes(w.key))
        issue.owner = "switch";
      if (port && issue.source?.kind === "role" &&
          !roleAcceptsPortValue(hit.rr, port.role, w.attr))
        issue.owner = "role";
      if (port && w.attr === "role" && ROLE_NAMES.includes(port.role) && !hit.rr.roles[port.role].trim() &&
          !hit.portFindings.includes(f)) {
        issue.source = { kind: "role", role: port.role };
        issue.owner = "role";
      }
    }
    if (key) missing.set(key, issue);
    out.push(issue);
  }
  return out;
}

// Index only the fields named by the search control. A custom placeholder may be
// sensitive even when its value is hidden in the grid. Cards can use the same predicate.
function fleetSearchText(hit) {
  const terms = ["HOSTNAME", "MGMT_IP", "GATEWAY"].filter((k) => hit.bound.includes(k)).map((k) => hit.rr.values[k]);
  for (const port of hit.rr.ports) {
    terms.push(port.description);
    if (port.ip) terms.push(port.ip);
  }
  return terms.join("\n").toLowerCase();
}
function fleetMatchesSearch(x, query) {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  if (/^#\d+$/.test(q)) return q === "#" + x.n;
  // A complete IP should find .11 without pulling in .110 through .119. A partial
  // address such as "10.20." and descriptions still use ordinary substring search.
  if (ipv4(q)) {
    for (let i = x.search.indexOf(q); i >= 0; i = x.search.indexOf(q, i + 1))
      if (!/[\d.]/.test(x.search.charAt(i - 1)) && !/[\d.]/.test(x.search.charAt(i + q.length))) return true;
    return false;
  }
  return q === String(x.n) || x.search.includes(q) || x.domain.toLowerCase().includes(q);
}

// --- Switches toolbar (SC-29). The full, numbered list is always checked and exported.
// Filtering only changes which existing table rows are hidden, never their ids or order.
const swFleet = {
  recipe: null, byId: new Map(), shown: new Set(), matches: [], pinned: null, cursor: null, review: null, summary: "",
};
function refreshFleetView(r, res, byId) {
  if (swFleet.recipe !== r || !res.rows.length) {
    $("swSearch").value = "";
    $("swFilter").value = "all";
    swFleet.cursor = null;
    swFleet.shown.clear();
  }
  swFleet.recipe = r;
  swFleet.byId = byId;
  $("swFleetTools").hidden = !res.rows.length;
  const notes = $("swNotes");
  const text = res.warnings.join("\n");
  if (swFleet.summary !== text) {
    swFleet.summary = text;
    notes.hidden = !text;
    notes.replaceChildren();
    if (text) {
      const lines = res.warnings.map((s) => el("p", {}, s));
      notes.append(lines[0]);
      if (lines.length > 1) notes.append(el("details", {},
        el("summary", {}, "Review " + (lines.length - 1) + " more"), ...lines.slice(1)));
      notes.append(el("p", { className: "muted" }, "Check the addresses or set separate routing domains for isolated networks."));
    }
  }
  // Editing can fix an error or change a search term. Keep this switch in place
  // until the operator changes selection or filters, including during a Ports edit.
  applyFleetFilter(swFleet.shown.has(swSelectedId) ? swSelectedId : null);
}
function showFleetSelection(x) {
  $("swDuplicate").disabled = !x;
  $("swDuplicate").title = x ? "Duplicate and increment switch " + x.n : "Select a switch first";
  const info = $("swDomainInfo");
  info.hidden = !x?.domain;
  info.textContent = x?.domain ? "Routing domain · " + x.domain + (x.row.routingDomain ? " (this switch)" : " (recipe)") : "";
}
function matchesFleetFilter(r, x, filter) {
  switch (filter) {
    case "errors": return !!(x.errors.length || x.policy.length);
    case "collisions": return !!x.collisions.length;
    case "overrides": return !!x.portSettings.length;
    case "changed": return exportState(r, x.host, x.sha256, x.bound).state === "changed";
    default: return true;
  }
}
function applyFleetFilter(keepId) {
  const { recipe: r, byId } = swFleet;
  const query = $("swSearch").value.trim(), filter = $("swFilter").value;
  const filtered = !!query || filter !== "all";
  const matches = [], shown = new Set();
  let errors = 0, collisions = 0, overrides = 0;
  for (const x of byId.values()) {
    if (!fleetMatchesSearch(x, query) || !matchesFleetFilter(r, x, filter)) continue;
    matches.push(x);
    shown.add(x.row.id);
    if (x.errors.length || x.policy.length) errors++;
    if (x.collisions.length) collisions++;
    if (x.row.routingDomain) overrides++;
  }
  swFleet.pinned = keepId && byId.has(keepId) && !shown.has(keepId) ? keepId : null;
  if (swFleet.pinned) shown.add(keepId);
  for (const tr of $("swRows").querySelectorAll("tr[data-row]")) {
    const hide = !shown.has(tr.dataset.row);
    if (tr.hidden !== hide) tr.hidden = hide;
  }
  swFleet.shown = shown;
  swFleet.matches = matches;
  const msg = [matches.length + " of " + byId.size + (byId.size === 1 ? " switch" : " switches"),
    errors + " with errors"];
  if (collisions) msg.push(collisions + " with repeated IPs");
  if (swFleet.pinned) msg.push("Also showing selected switch " + byId.get(keepId).n);
  if (filtered) msg.push("CSV export and Remove all still use the full list");
  if (r.routingDomain) msg.push("Recipe domain “" + r.routingDomain + "”");
  if (overrides) msg.push(overrides + (overrides === 1 ? " domain override" : " domain overrides"));
  const count = $("swMatchCount");
  if (count.textContent !== msg.join(" · ")) count.textContent = msg.join(" · ");
  $("swClearFilters").disabled = !filtered;
  $("swNextIssue").disabled = !errors && !collisions;
  $("swNextIssue").title = errors ? "Next error in matching switches" :
    collisions ? "Next repeated IP in matching switches" : "No errors or repeated IPs in matching switches";
  renderSwitchPanel(r, shown.has(swSelectedId) ? byId.get(swSelectedId) : null);
}
function changeFleetFilter() {
  swFleet.cursor = null;
  applyFleetFilter(null);
  updateScrollHint($("swTable").closest(".scroll"));
}
$("swSearch").addEventListener("input", changeFleetFilter);
$("swFilter").addEventListener("change", changeFleetFilter);
$("swSearch").addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.isComposing && swFleet.matches.length) {
    e.preventDefault();
    focusSwitchRow(swFleet.matches[0].row.id);
  }
});
$("swClearFilters").onclick = () => {
  $("swSearch").value = "";
  $("swFilter").value = "all";
  changeFleetFilter();
  $("swSearch").focus();
};

// The routing domain is project metadata, separate from the recipe's placeholders.
async function editFleetDomains() {
  const r = current();
  const x = swFleet.shown.has(swSelectedId) && swFleet.byId.get(swSelectedId);
  const recipe = el("input", { id: "swRecipeDomain", value: r.routingDomain || "", maxLength: 64, placeholder: "This recipe only" });
  const own = el("input", { id: "swRowDomain", value: x?.row?.routingDomain || "", maxLength: 64, placeholder: "Use recipe default" });
  const body = el("div", { className: "fleet-dialog" },
    el("p", {}, "Switches in the same domain are checked for repeated management and routed IPs. This check cannot establish reachability."),
    el("div", { className: "field" }, el("label", { htmlFor: recipe.id }, "Recipe default · " + r.name), recipe),
    el("p", { className: "muted" }, "Leave blank to compare within this recipe. Matching names across recipes enable a shared check. Names ignore case."),
    x ? el("div", { className: "field" }, el("label", { htmlFor: own.id },
      "Switch " + x.n + (x.host ? " · " + x.host : "") + " only"), own) :
      el("p", { className: "muted" }, "Select a switch first to give it a separate domain."),
    el("p", {}, "Use distinct names only for isolated networks where IP reuse is intentional. Save the project to keep these settings."));
  const ok = await showDialog({ title: "Routing domains", body,
    actions: [{ label: "Cancel", value: false }, { label: "Apply domains", value: true, primary: true }] });
  if (!ok || r !== current()) return;
  if (![recipe.value, own.value].every(validFleetDomain)) {
    message("Routing domains were unchanged. Use a single line of visible characters for each name.");
    return;
  }
  const set = (target, value) => {
    if (value.trim()) target.routingDomain = value.trim();
    else delete target.routingDomain;
  };
  set(r, recipe.value);
  if (x) set(x.row, own.value);
  touch();
  renderSwitches();
}
$("swDomains").onclick = editFleetDomains;

// --- Follow a check back to its owner (SC-10). Record the location, not the wording:
// a missing value may become a malformed value while the user is working on it.
function fleetFindingHint(f) {
  const src = f.source;
  const lines = src?.line ? [(src.role ? src.role + " role" : src.kind) + " · line " + src.line] : [];
  return lines.concat(f.related || []).join("\n");
}
function fleetIssueKey(where) {
  const w = where || {};
  // Two command locations can describe the same editable port cell.
  return JSON.stringify([w.kind, w.name, w.trunkAttr || w.attr, w.key, w.kind === 'port' ? null : w.line]);
}
function fleetRowIssues(x) {
  // One stop per destination, even when there are several distinct checks on it.
  // Otherwise two messages for the same value could make Next cycle on that cell.
  const errors = new Map();
  for (const f of x.findings) {
    if (f.level !== "error") continue;
    const key = fleetIssueKey(f.where);
    if (!errors.has(key)) errors.set(key, f);
  }
  if (errors.size) return [...errors.values()];
  if (x.policy.length) {
    const key = policyCellKey(x);
    return [{ text: x.policy[0], where: key ? { kind: "row", key } : { kind: "policy" } }];
  }
  return x.collisions;
}
function trackFleetIssue(row, where) {
  const x = swFleet.byId.get(row.id);
  if (!x) return;
  const key = fleetIssueKey(where);
  const index = fleetRowIssues(x).findIndex((f) => fleetIssueKey(f.where) === key);
  swFleet.cursor = index < 0 ? null : { id: row.id, key, index };
}
function nextFleetIssue() {
  const { matches, cursor } = swFleet;
  const errors = matches.filter((x) => x.errors.length || x.policy.length);
  const rows = errors.length ? errors : matches.filter((x) => x.collisions.length);
  if (!rows.length) return;
  const selected = swFleet.byId.get(swSelectedId);
  let at = rows.findIndex((x) => x.n >= (selected?.n || 1));
  if (at < 0) at = 0;
  let i = 0;
  if (cursor && cursor.id === swSelectedId && rows[at] === selected) {
    const issues = fleetRowIssues(selected);
    const same = issues.findIndex((f) => fleetIssueKey(f.where) === cursor.key);
    // If the previous error was fixed, its successor slid into the same slot.
    i = same < 0 ? cursor.index : same + 1;
    if (i >= issues.length) {
      i = 0;
      at = (at + 1) % rows.length;
    }
  }
  const x = rows[at], issue = fleetRowIssues(x)[i];
  selectSwitch(x.row.id);
  const tr = [...$("swRows").querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === x.row.id);
  if (tr) tr.scrollIntoView({ block: "center", inline: "nearest" });
  if (issue.where?.kind === "port" && issue.owner === "switch")
    tr?.querySelector("button.sw-ports")?.focus({ preventScroll: true });
  focusFinding(issue.where, { view: "switches", rowId: x.row.id, text: issue.text, issue });
}
$("swNextIssue").onclick = nextFleetIssue;

// A trip to a shared field can clamp the document scroll to the much shorter Build
// view. Restore the same review when Switches reopens, only for this recipe and row.
function saveFleetReview(row) {
  swFleet.review = { recipe: current(), row, y: window.scrollY, left: $("swTable").closest(".scroll").scrollLeft,
    opener: document.activeElement };
}
function restoreFleetReview(r) {
  if (!swFleet.review || currentView !== "switches") return;
  const { recipe, row, y, left, opener } = swFleet.review;
  swFleet.review = null;
  if (r !== recipe || row.id !== swSelectedId || !swFleet.shown.has(row.id)) return;
  $("swTable").closest(".scroll").scrollLeft = left;
  window.scrollTo(window.scrollX, y);
  const tr = [...$("swRows").querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === row.id);
  const back = canFocus(opener) && opener.closest(".sw-checks") ? opener : tr?.querySelector("button.sw-ports");
  if (canFocus(back)) back.focus({ preventScroll: true });
}

// --- Duplicate and increment (SC-30). Take the source and occupied identities from the
// full checked fleet. The preview allocates no ids and never mutates a switch.
function fleetCopyContext(r, id) {
  const rows = checkSwitchRows(r).rows;
  const source = rows.find((x) => x.row.id === id);
  if (!source) return null;
  const names = new Set(), taken = new Map();
  const domain = source.domain.toLowerCase();
  const occupy = (rr, bound, addresses, scope) => {
    if (bound.includes("HOSTNAME")) names.add(String(rr.values.HOSTNAME || "").trim().toLowerCase());
    if (scope.toLowerCase() !== domain) return;
    if (bound.includes("GATEWAY")) taken.set(String(rr.values.GATEWAY || "").trim(), "gateway");
    for (const a of addresses) taken.set(a.ip, a.kind === "routed" ? a.name : "management");
  };
  for (const x of rows) occupy(x.recipe, x.bound, x.addresses, x.domain);
  if (domain) visitFleetPeers(r, new Set([domain]), (other, row, n, scope, rr, bound, addresses) =>
    occupy(rr, bound, addresses, scope));
  return { source, names, taken, room: CONFIG.MAX_FLEET_ROWS - rows.length };
}
function planFleetCopies(context, count, allocated = "") {
  const { source: x, names, taken, room } = context;
  const n = Number(count);
  if (!room) return { error: "The list already has " + CONFIG.MAX_FLEET_ROWS + " switches." };
  if (!Number.isInteger(n) || n < 1 || n > room) return { error: "Enter a count from 1 to " + room + "." };
  const hasHost = x.bound.includes("HOSTNAME"), hasIp = x.bound.includes("MGMT_IP");
  if (!hasHost && !hasIp) return { error: "This switch has no Hostname or Management IP field to increment." };
  if (hasHost && !/^[A-Za-z][A-Za-z0-9-]{0,62}$/.test(x.host))
    return { error: "Enter a valid hostname on the selected switch first." };
  if (hasHost && bumpTrailingNumber(x.host, 0) === null)
    return { error: "The hostname does not end in a number. Use a name such as SW-01 to count up." };
  const reserved = new Set(allocated.split(/[\s,;]+/).filter(Boolean));
  for (const ip of reserved) if (!ipv4(ip)) return { error: "Invalid allocated IPv4 address “" + ip + "”." };
  let nextIp, last, scope;
  const avoid = [];
  if (hasIp) {
    if (!ipv4(x.ip) || hostAddressProblem(x.ip)) return { error: "Fix the selected switch’s management IP first." };
    const mask = String(x.values.MGMT_MASK || "").trim();
    const masked = x.bound.includes("MGMT_MASK");
    if (masked && !contiguousMask(mask)) return { error: "Fix the selected switch’s subnet mask first." };
    const loopback = usesMgmtInterface(x.recipe) && mgmtInterfaceMode(x.recipe) === "loopback";
    nextIp = ipToInt(x.ip) + 1;
    last = 0xffffffff;
    if (loopback) {
      scope = "Loopback · successive host addresses";
      // A new management /32 must also stay clear of this switch's retained uplinks.
      for (const a of x.addresses)
        if (a.kind === "routed" && contiguousMask(a.mask)) avoid.push(subnetOf(a.ip, maskPrefix(a.mask)));
    } else if (masked) {
      const prefix = maskPrefix(mask), sn = subnetOf(x.ip, prefix);
      if (subnetEdgeProblem(x.ip, prefix)) return { error: "The selected switch needs a usable management host address." };
      last = sn.bcast - (prefix <= 30 ? 1 : 0);
      scope = "Management subnet " + intToIp(sn.net) + "/" + prefix + " · last host " + intToIp(last);
    } else scope = "No management mask is bound. Check the proposed subnet before adding.";
  }
  const rows = [], skipped = [];
  let step = 0;
  for (let i = 0; i < n; i++) {
    const values = {};
    if (hasHost) {
      let host = bumpTrailingNumber(x.host, ++step);
      while (names.has(host.toLowerCase())) {
        skipped.push(host + " (in use)");
        host = bumpTrailingNumber(x.host, ++step);
      }
      if (host.length > 63) return { error: "Counting up would exceed the 63-character hostname limit." };
      values.HOSTNAME = host;
    }
    if (hasIp) {
      while (nextIp <= last) {
        const ip = intToIp(nextIp);
        if (hostAddressProblem(ip)) break; // do not count through a reserved address block
        const subnet = avoid.find((sn) => sn.net <= nextIp && nextIp <= sn.bcast);
        if (subnet) {
          skipped.push(intToIp(subnet.net) + "/" + subnet.prefix + " (routed)");
          nextIp = subnet.bcast + 1;
          continue;
        }
        nextIp++;
        const why = taken.get(ip) || (reserved.has(ip) ? "site allocation" : "");
        if (!why) {
          values.MGMT_IP = ip;
          break;
        }
        skipped.push(ip + " (" + why + ")");
      }
      if (!values.MGMT_IP)
        return { error: "Address range exhausted after " + rows.length + " available " + (rows.length === 1 ? "IP." : "IPs."), scope, skipped };
    }
    rows.push(values);
  }
  return { rows, scope, skipped };
}
async function openDuplicateSwitch(id) {
  const r = current(), context = fleetCopyContext(r, id);
  if (!context) return;
  const { source: x, room } = context;
  const count = el("input", { type: "number", id: "swCopyCount", min: 1, max: room, step: 1, value: "1" });
  const allocated = el("input", { id: "swAllocated", autocomplete: "off", placeholder: "Separate IPv4 addresses with spaces or commas" });
  const preview = el("div", { id: "swCopyPreview", ariaLive: "polite" });
  const ports = new Map();
  for (const c of x.portSettings) {
    if (!ports.has(c.name)) ports.set(c.name, []);
    ports.get(c.name).push(c[CSV_OMIT[c.attr]] ? "omit " + (c.attr === "vlan" ? "VLAN" : portCsvKey(c.attr)) :
      portCsvKey(c.attr) + " " + c.value);
  }
  const routed = x.addresses.filter((a) => a.kind === "routed");
  const host = x.bound.includes("HOSTNAME") ? x.host : "";
  const ip = x.bound.includes("MGMT_IP") ? x.ip : "";
  const digits = host.match(/(?:^|\D)(0\d+)$/)?.[1].length;
  const body = el("div", { className: "fleet-dialog" },
    el("p", {}, "From switch " + x.n + (host ? " · " + host : "") + (ip ? " · " + ip : "") +
      (x.domain ? " · domain “" + x.domain + "”" : "")),
    el("div", { className: "fleet-copy-fields" },
      el("div", {}, el("label", { htmlFor: count.id }, "Copies"), count),
      x.bound.includes("MGMT_IP") ? el("div", {}, el("label", { htmlFor: allocated.id }, "Other allocated IPs to skip (optional)"), allocated) : ""),
    el("p", { className: "muted" }, "Copies keep other fields. Empty cells still follow Device details." +
      (digits ? " Hostname numbers keep at least " + digits + " digits." : "")),
    ports.size ? el("details", { className: "fleet-retained" },
      el("summary", {}, "Keep overrides on " + ports.size + (ports.size === 1 ? " port" : " ports")),
      el("ul", {}, [...ports].map(([name, attrs]) => el("li", {}, name + " · " + attrs.join(", "))))) : "",
    routed.length ? el("p", { className: "fleet-caution" }, "Review repeated routed IPs. Each copy keeps " +
      listFew(routed.map((a) => a.name + " " + a.ip), 5) + ".") : "",
    (x.errors.length || x.policy.length) ? el("p", { className: "fleet-caution" }, "This switch has errors. Check the new switches after adding them.") : "",
    preview);
  let plan, add;
  const refresh = () => {
    plan = planFleetCopies(context, count.value, allocated.value);
    add.disabled = !!plan.error;
    preview.replaceChildren();
    if (plan.scope) preview.append(el("p", { className: "muted" }, plan.scope));
    if (plan.skipped?.length) {
      const skipped = plan.skipped;
      preview.append(skipped.length <= 4
        ? el("p", { className: "fleet-caution" }, "Skipped " + skipped.join(", "))
        : el("details", { className: "fleet-caution" },
          el("summary", {}, "Review " + skipped.length + " skipped names and addresses"),
          el("ul", {}, skipped.slice(0, CONFIG.MAX_FLEET_ROWS).map((s) => el("li", {}, s)),
            skipped.length > CONFIG.MAX_FLEET_ROWS ? el("li", {}, "And " + (skipped.length - CONFIG.MAX_FLEET_ROWS) + " more") : "")));
    }
    if (plan.error) {
      preview.append(el("p", { className: "fleet-error" }, plan.error));
      return;
    }
    const rows = plan.rows, first = rows[0], last = rows.at(-1);
    const ranges = Object.keys(first).map((key) => first[key] + (rows.length > 1 ? " – " + last[key] : ""));
    preview.append(el("strong", {}, "Append " + rows.length + (rows.length === 1 ? " switch" : " switches")),
      el("p", { className: "fleet-range" }, ranges.join(" · ")));
    if (rows.length > 1) preview.append(el("details", {}, el("summary", {}, "Review each copy"),
      el("ol", { start: r.switches.length + 1 }, rows.map((v) => el("li", {}, Object.values(v).join(" · "))))));
  };
  count.addEventListener("input", refresh);
  allocated.addEventListener("input", refresh);
  const ok = await showDialog({ title: "Duplicate and increment", body,
    actions: [{ label: "Cancel", value: false }, { label: "Add copies", value: true, primary: true, disabled: true }],
    onOpen: (dlg) => {
      add = dlg.querySelector(".dialog-actions .primary");
      refresh();
      count.focus();
      count.select();
    },
  });
  if (!ok || plan.error || current() !== r || !r.switches.includes(x.row)) return;
  const copies = plan.rows.map((values) => {
    const copy = structuredClone(x.row);
    copy.id = newSwitchId();
    copy.values = { ...copy.values, ...values };
    return copy;
  });
  r.switches.push(...copies);
  swSelectedId = copies[0].id;
  touch();
  renderSwitches();
  focusSwitchRow(swSelectedId);
  message("Added " + copies.length + (copies.length === 1 ? " copy" : " copies") + " of switch " + x.n +
    " at the end of the list." + (routed.length ? " Review the retained routed addresses." : ""));
}
$("swDuplicate").onclick = () => openDuplicateSwitch(swSelectedId);
