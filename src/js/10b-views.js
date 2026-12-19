// --- Views: the left rail (Build a card / Switches / Cards / Manage) and its status chips ---
let currentView = "build";
const VIEW_TITLES = {
  build: "Prepare a switch card",
  switches: "Switches",
  cards: "Cards",
  manage: "Manage recipes & baseline",
};
const VIEW_SECTIONS = { build: "build", switches: "switches", cards: "cards", manage: "maintain" };
const VIEW_RAIL = { build: "railBuild", switches: "railSwitches", cards: "railCards", manage: "railManage" };
let railTimer = null;
// Build's subtitle, restored when leaving a view that shows its own line.
const BUILD_SUBTITLE = [...$("viewSubtitle").childNodes].map((n) => n.cloneNode(true));
const VIEW_SUBTITLES = {
  switches: "Blank cells use Device details on Build except fields required per switch.",
  cards: "Request one ZIP per switch. Check the downloaded files to verify each card.",
  manage: "Firmware baseline, recipes, templates and team rules. Recipe edits take effect after Apply recipe changes.",
};
// Shows one view. Leaving the recipe editor is refused while it holds an unapplied draft.
// opts.user: the change comes from the rail (or Build's Manage button), not from the page's own
// code; only such a change is refused while an export runs (see below).
function showView(name, opts) {
  if (!VIEW_SECTIONS[name]) return false;
  const byUser = !!(opts && opts.user);
  if (typeof cardRun !== "undefined" && cardRun && name !== currentView) {
    message("A card export is running (" + cardRun.step + "). Other views open again when it ends; use Cancel after this card to stop early.");
    // The next progress tick would replace that line within a moment: the reason also stays
    // beside the progress for a few seconds.
    cardRun.noteUntil = Date.now() + 4000;
    const label = $("cdProgressText");
    if (label && !label.textContent.includes(CARD_RUN_NOTE)) label.textContent += CARD_RUN_NOTE;
    return false;
  }
  if (name !== "manage" && editorPending) {
    message("Apply your recipe changes before leaving the recipe editor.");
    return false;
  }
  // run() disables the rail for the duration of an export, and a user's view change is refused
  // meanwhile (the hidden Switches grid is left enabled on that promise). The page's own changes
  // inside run() (opening a project that carries a draft lands in Manage) still go through.
  if (byUser && typeof busy !== "undefined" && busy && name !== currentView) {
    message("An export is running. Other views open again when it ends.");
    return false;
  }
  // A status line from another view is stale once the view changes: it goes (a message sent
  // after the change, such as "Project opened", stays).
  const changing = name !== currentView;
  if (changing) {
    workarea.leaveView(currentView);
    $("status").hidden = true;
  }
  currentView = name;
  $("waJumpRows").hidden = !["switches", "cards"].includes(name) || !current()?.switches?.length;
  for (const v of Object.keys(VIEW_SECTIONS)) {
    $(VIEW_SECTIONS[v]).inert = v !== name;
    $(VIEW_SECTIONS[v]).hidden = v !== name;
    const b = $(VIEW_RAIL[v]);
    if (v === name) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  }
  $("viewTitle").textContent = VIEW_TITLES[name];
  if (VIEW_SUBTITLES[name]) $("viewSubtitle").textContent = VIEW_SUBTITLES[name];
  else $("viewSubtitle").replaceChildren(...BUILD_SUBTITLE.map((n) => n.cloneNode(true)));
  if (name === "manage" && !editorPending && (changing || recipeAssistant.owner !== current())) loadEditor();
  if (name === "manage" && typeof growEditorTextareas === "function") growEditorTextareas();
  if (name === "build") renderBuildScope();
  if (name === "build" && typeof sizeBuildPane === "function") sizeBuildPane();
  if (name === "switches" && typeof renderSwitches === "function") renderSwitches();
  if (name === "cards" && typeof renderCards === "function") renderCards();
  if (changing) workarea.enterView(name);
  scheduleRailUpdate();
  return true;
}
$("waJumpRows").onclick = () => {
  if (busy || !["switches", "cards"].includes(currentView)) return;
  const cards = currentView === "cards";
  const table = $(cards ? "cdTable" : "swTable");
  const rows = table.querySelectorAll("tr[data-row]:not([hidden])");
  const node = cards ? rows[0]?.querySelector(".cd-status") :
    rows[0]?.querySelector("td:not([hidden]) input[data-key]:not(:disabled)") || rows[0]?.querySelector(".sw-ports");
  if (!node) {
    $(cards ? "cdSearch" : "swSearch").focus();
    return;
  }
  if (cards) {
    node.focus({ preventScroll: true });
    node.scrollIntoView({ block: "center", inline: "nearest" });
  } else workarea.focusCell(node);
};
// Chip texts are recomputed 250 ms after the last change, not on every keystroke.
function scheduleRailUpdate() {
  clearTimeout(railTimer);
  railTimer = setTimeout(updateRail, 250);
}
function updateRail() {
  let r;
  try {
    r = current();
  } catch (e) {
    return;
  }
  const rows = r.switches || [];
  const res = rows.length ? checkSwitchRows(r, rows) : { rows: [] };
  // Team-policy hits block export, so they count as errors here too (fail closed).
  const bad = res.rows.filter((x) => x.errors.length || x.policy.length).length;
  $("waJumpRows").hidden = !["switches", "cards"].includes(currentView) || !rows.length;
  // One format on every chip ("12 switches · 4 errors", "6 of 12 up to date"); the error count is
  // its own red span, so the number of switches keeps the chip colour.
  const chip = $("chipSwitches");
  chip.replaceChildren(rows.length ? rows.length + (rows.length === 1 ? " switch" : " switches") : "no switches yet");
  if (bad) chip.append(" · ", el("span", { className: "chip-err" }, bad + (bad === 1 ? " error" : " errors")));
  chip.classList.toggle("chip-bad", bad > 0);
  const up = res.rows.filter((x) => cardJobState(r, x).state === "verified").length;
  $("chipCards").textContent = rows.length ? up + " of " + rows.length + " verified" : "nothing to export yet";
  // An unapplied recipe draft locks the other views: the chip says so before a click finds out.
  $("chipManage").replaceChildren(baseline ? baseline.version : "no baseline");
  if (editorPending) $("chipManage").append(" · ", el("span", { className: "chip-err" }, "draft not applied"));
  // The open Cards view follows the same changes (recipe, switches, template, baseline, policies).
  if (currentView === "cards" && typeof renderCards === "function") renderCards(res);
}

// --- Switches view: one row per switch (Device details are the defaults), CSV in and out,
//     a Ports dialog per switch and a side panel for the selected row. The table body is rebuilt
//     only when the recipe, its columns or the row ids change; edits patch cells in place, so the
//     focused input keeps its caret. ---
let swSelectedId = null;
let swGridKey = null; // recipe id + columns + row ids the table body was built for
function renderSwitches() {
  const r = current();
  const rows = r.switches || [];
  const cols = fleetGridColumns(r, rows);
  const gridKey = JSON.stringify([r.id, cols, r.fieldSpecs, rows.map((x) => x.id)]);
  if (gridKey !== swGridKey) buildSwitchGrid(cols, rows);
  swGridKey = gridKey;
  patchSwitchGrid(r);
  restoreFleetReview(r);
}
// Short column headers for the common fields, so headers stay on one line; the title has the rest.
const SW_SHORT_LABELS = { MGMT_IP: "Mgmt IP", MGMT_MASK: "Mask", MGMT_VLAN: "VLAN", GATEWAY: "Gateway", MGMT_LOOPBACK: "Loopback" };
function buildSwitchGrid(cols, rows) {
  // Every cell carries its column as a class (c-HOSTNAME, c-ports, ...) for the widths. Copy and
  // Remove act on the selected row from the side panel (and from the inline detail row while the
  // panel sits below the grid), not as icons on every row.
  $("swHead").replaceChildren(
    el("tr", {},
      el("th", {}, "#"),
      el("th", {}, "Status"),
      cols.map((k) => el("th", { className: "c-" + k, dataKey: k, title: fieldLabel(k) + " {{" + k + "}}" }, SW_SHORT_LABELS[k] || fieldLabel(k))),
      el("th", { className: "c-ports" }, "Ports"),
      el("th", { className: "c-more" }, el("span", { className: "visually-hidden" }, "Row actions"))),
  );
  const body = [
    el("tr", { className: "defaults" },
      el("td", { colSpan: 2, title: "Device details and the port table on Build a card" }, "Defaults"),
      cols.map((k) => el("td", { className: "c-" + k, dataKey: k })),
      el("td", { className: "c-ports", title: "Every port follows the port table on Build a card" }, "Build a card"),
      el("td", { className: "c-more" })),
  ];
  rows.forEach((row, i) => {
    body.push(
      el("tr", { dataRow: row.id },
        el("td", { className: "num" }, String(i + 1)),
        el("td", { className: "status" }),
        cols.map((k) =>
          // size 12: the cell's CSS width rules, not the input's 20-character default.
          el("td", { className: "c-" + k }, el("input", { dataRow: row.id, dataKey: k, size: 12, autocomplete: "off", ariaLabel: fieldLabel(k) + ", switch " + (i + 1) }))),
        el("td", { className: "c-ports" }, el("button", { type: "button", className: "sw-ports", title: "Port settings of this switch" })),
        // One quiet tab stop at the row end: a menu with this row's Copy below and Remove, so the
        // keyboard reaches a row's actions from the row itself (the side panel's buttons are the
        // same actions, but Tab reaches them only across every later row).
        el("td", { className: "c-more" }, el("button", {
          type: "button", className: "sw-more", ariaLabel: "Row actions, switch " + (i + 1), ariaHaspopup: "menu", ariaExpanded: "false",
          title: "Row actions",
        }, "\u22ef"))),
    );
  });
  $("swRows").replaceChildren(...body);
  workarea.prepareColumns(cols);
}
// Status text for one checked row: "OK", "OK · 2 notes" or "3 errors"; the title lists them all.
// Team-policy hits block export, so they count as errors (fail closed).
function switchStatus(x) {
  const collisions = fleetCollisionNotes(x);
  const notes = x.warnings.length + collisions.length;
  const n = x.errors.length + x.policy.length;
  // The kind of error sits under the count ("1 error · duplicate", "· policy", "· bad IP"): a red
  // cell alone would not say what is wrong. Read off the checks, which keep their own wording.
  const kind = n ? errorKind(x) : "";
  return {
    text: n
      ? n + (n === 1 ? " error" : " errors") + (kind ? " · " + kind : "")
      : "OK" + (notes ? " · " + notes + (notes === 1 ? " note" : " notes") : ""),
    title: [...x.errors, ...x.policy.map((p) => "Team policy: " + p), ...collisions.map((f) => f.text), ...x.warnings].join("\n"),
    bad: n > 0,
  };
}
// A word for the first error of a row: "duplicate", "policy" (a team rule), "bad IP" and the like
// for a field, "Gi1/4 VLAN" for a port cell, "template" for the recipe. Derived from the checks'
// locations; the check texts themselves are unchanged.
const ERROR_KIND_FIELD = { MGMT_IP: "bad IP", GATEWAY: "bad gateway", MGMT_MASK: "bad mask", MGMT_VLAN: "bad VLAN", MGMT_LOOPBACK: "bad loopback", HOSTNAME: "bad hostname" };
function errorKind(x) {
  if (x.errors.some((e) => /^duplicate /.test(e))) return "duplicate";
  const f = (x.findings || []).find((y) => y.level === "error");
  if (!f) return x.policy.length ? "policy: " + policyWord(x.policy[0]) : "";
  const w = f.where || {};
  if (w.kind === "field" || w.kind === "row") return ERROR_KIND_FIELD[w.key] || ("bad " + String(w.key || "value").replaceAll("_", " ").toLowerCase());
  if (w.kind === "port" || w.kind === "ports") return findingShortName(f);
  if (w.kind === "file") return "config text";
  return w.kind ? findingShortName(f) : "";
}
// The rule behind a team-policy hit in a few characters ("forbid ^hostname .*TEST", "require
// …", "invalid rule"): the status cell says "policy: forbid ^hostname…" on at most two short
// lines (so the grid still fits its card at 1440 px); the cell's title and the side panel carry
// the full text.
function policyWord(p) {
  const m = /^(forbidden pattern present|required pattern not found): (.*?)(?: \(.*\))?$/.exec(String(p || ""));
  if (!m) return "invalid rule";
  const t = (m[1].startsWith("forbidden") ? "forbid " : "require ") + m[2];
  return t.length > 40 ? t.slice(0, 39) + "…" : t;
}
// The cell a team-policy hit points at, when the matched text holds one of the switch's values
// (the hostname in "hostname PKG-TEST-11"): that key, else null. The rule is about the card
// text; the value that put it there is the one to change.
function policyCellKey(x) {
  if (!x.policy.length || !x.text) return null;
  const body = positiveConfigText(x.text);
  const vals = x.values || {};
  for (const line of teamPolicies || []) {
    const p = parsePolicyLine(line);
    if (!p || p.error || p.mode !== "forbid") continue;
    const m = p.re.exec(body);
    if (!m) continue;
    const from = body.lastIndexOf("\n", m.index) + 1;
    const to = body.indexOf("\n", m.index + Math.max(1, m[0].length));
    const hit = body.slice(from, to < 0 ? body.length : to);
    for (const k of Object.keys(vals)) {
      const v = String(vals[k] == null ? "" : vals[k]).trim();
      if (v.length >= 2 && hit.includes(v)) return k;
    }
  }
  return null;
}
// Re-checks the list (cached per row) and updates values, placeholders, inherit marks, port
// counts, statuses and the side panel in the existing table.
function patchSwitchGrid(r) {
  const rows = r.switches || [];
  const res = rows.length ? checkSwitchRows(r, rows) : { rows: [], warnings: [] };
  const byId = new Map(res.rows.map((x) => [x.row.id, x]));
  const defs = r.values || {};
  const defaults = $("swRows").querySelector("tr.defaults");
  if (defaults) for (const td of defaults.querySelectorAll("td[data-key]")) {
    const spec = r.fieldSpecs?.[td.dataset.key], value = defs[td.dataset.key];
    td.textContent = spec?.scope === "row" ? "Per switch" : spec?.sensitive && value ? "••••" : String(value || "");
  }
  for (const tr of $("swRows").querySelectorAll("tr[data-row]")) {
    const x = byId.get(tr.dataset.row);
    if (!x) continue;
    const vals = x.row.values || {};
    // The cells a check is about (a field or a duplicate), outlined in red with the check as title.
    const cellErrors = new Map();
    for (const f of x.findings)
      if (f.level === "error" && f.where && (f.where.kind === "field" || f.where.kind === "row") && !cellErrors.has(f.where.key))
        cellErrors.set(f.where.key, f.text);
    // A team-policy hit whose matched line holds one of the row's values outlines that cell too.
    if (x.policy.length && !x.errors.length) {
      const k = policyCellKey(x);
      if (k && !cellErrors.has(k)) cellErrors.set(k, "Team policy: " + x.policy[0]);
    }
    for (const input of tr.querySelectorAll("input[data-key]")) {
      const k = input.dataset.key;
      const own = vals[k] == null ? "" : String(vals[k]);
      if (input !== document.activeElement && input.value !== own) input.value = own;
      const sensitive = r.fieldSpecs?.[k]?.sensitive;
      const inputType = sensitive ? "password" : "text";
      if (input.type !== inputType) input.type = inputType;
      const inherited = r.fieldSpecs?.[k]?.scope === "row" ? "" : sensitive && defs[k] ? "••••" : String(defs[k] || "");
      if (input.placeholder !== inherited) input.placeholder = inherited;
      input.classList.toggle("inherit", own === "");
      const err = cellErrors.get(k);
      input.classList.toggle("cell-bad", !!err);
      // The title holds the check, else the whole value (a long one ends in an ellipsis in the cell).
      const title = err || (sensitive ? "" : own);
      if (err) input.setAttribute("aria-invalid", "true");
      else if (input.hasAttribute("aria-invalid")) input.removeAttribute("aria-invalid");
      if (title) {
        if (input.title !== title) input.title = title;
      } else if (input.hasAttribute("title")) input.removeAttribute("title");
      const unused = !x.bound.includes(k);
      input.classList.toggle("fleet-inactive", unused);
      if (unused) input.setAttribute("aria-description", "Unused by this switch’s current roles. Its value is kept.");
      else if (input.hasAttribute("aria-description")) input.removeAttribute("aria-description");
    }
    const set = Object.values(x.row.ports || {}).filter((p) => p && Object.keys(p).length).length;
    const pb = tr.querySelector("button.sw-ports");
    const portLabel = set ? set + (set === 1 ? " override" : " overrides") : "Port table";
    if (pb.textContent !== portLabel) pb.textContent = portLabel;
    const label = "Ports of switch " + x.n + ", " + (set ? set + (set === 1 ? " setting of its own" : " settings of its own") : "all from the port table");
    if (pb.getAttribute("aria-label") !== label) pb.setAttribute("aria-label", label);
    workarea.nameRow(tr, pb, x);
    pb.classList.toggle("has-set", set > 0);
    const st = switchStatus(x);
    const td = tr.querySelector("td.status");
    // Unchanged rows are left alone, so a keystroke repaints only the rows whose status moved.
    tr.classList.toggle("selected", tr.dataset.row === swSelectedId);
    if (td.textContent === st.text && td.title === st.title && td.classList.contains(st.bad ? "bad" : "ok")) continue;
    // A clean row stays quiet: "OK" in muted text, the note count fainter still (same text). On
    // an error row the kind of error sits under the count ("1 error" / "duplicate"); the cell's
    // text is still "1 error · duplicate" (the separator is there, only not drawn).
    const sepAt = st.text.indexOf(" · ");
    const head = sepAt < 0 ? st.text : st.text.slice(0, sepAt);
    const tail = sepAt < 0 ? "" : st.text.slice(sepAt + 3);
    const pill = el("span", { className: "pill " + (st.bad ? "pill-bad" : "pill-quiet") },
      !tail || st.bad ? head : el("span", {}, head, el("span", { className: "st-notes" }, " · " + tail)));
    td.replaceChildren(pill, tail && st.bad ? el("span", { className: "st-what" }, el("span", { className: "visually-hidden" }, " · "), tail) : "");
    td.title = st.title;
    // A team-policy hit: the status cell names the rule, and the cell whose value matched (when
    // one does) is outlined like any other error cell.
    td.className = "status " + (st.bad ? "bad" : "ok") + (x.policy.length ? " policy" : "");
    tr.classList.toggle("row-bad", st.bad);
  }
  $("swEmpty").hidden = rows.length > 0;
  // An empty list shows the empty state alone (no placeholder side panel).
  const layout = $("swPanel").closest(".sw-layout");
  if (layout) layout.classList.toggle("sw-none", !rows.length);
  // Nothing to export or remove from an empty list: the two buttons stay where they are (the
  // toolbar keeps one shape) but are disabled, and their title says why.
  $("swExport").disabled = !rows.length;
  $("swExport").title = rows.length ? "Export only overrides. Blanks follow Build." : "No switches to export yet";
  $("swSnapshot").disabled = $("swSchedule").disabled = $("swPaste").disabled = !rows.length;
  csvUpdateUndo(r);
  $("swRemoveAll").disabled = !rows.length;
  $("swRemoveAll").title = rows.length ? "Remove every switch from the list" : "The list is already empty";
  if (!byId.has(swSelectedId)) swSelectedId = null;
  refreshFleetView(r, res, byId);
  // The sideways hint above the grid is part of its layout: set now, with the rows, not a frame
  // later from the ResizeObserver, so the rows never move down under a key or a menu just opened.
  const box = $("swTable").closest(".scroll");
  if (box && !$("switches").hidden && typeof updateScrollHint === "function") updateScrollHint(box);
  scheduleRailUpdate();
}
// Side panel: the selected row's checks, its editcontent.txt and changes since its last export.
// Each part is redrawn only when what it shows changed (keys below), so a keystroke that leaves
// the checks alone does not re-insert the detail row and re-lay out the whole table.
let swPanelKeys = { checks: null, text: null, diff: null };
// The side panel sits below the grid from 1200 px down (styles.css); the selected row's checks
// then also show inline under the row. A change re-renders the panel either way.
const PANEL_BELOW = window.matchMedia("(max-width: 1200px)");
PANEL_BELOW.addEventListener("change", () => {
  swPanelKeys.checks = null;
  if (currentView === "switches") renderSwitches();
});
function renderSwitchPanel(r, x) {
  const checks = $("swChecks");
  showFleetSelection(x);
  $("swPanelEmpty").hidden = !!x;
  $("swPreview").hidden = !x;
  // The selected row's Copy below and Remove, in the panel.
  const actions = $("swPanel").querySelector(".sw-panel-actions");
  actions.hidden = !x;
  if (x) {
    $("swCopyRow").onclick = () => copySwitchRow(x.row.id);
    $("swRemoveRow").onclick = () => removeSwitchRow(x.row.id);
    $("swCopyRow").title = "Copy switch " + x.n + " below itself";
    $("swRemoveRow").title = "Remove switch " + x.n + (x.host ? " (" + x.host + ")" : "");
  }
  if (!x) {
    if (swPanelKeys.checks === "none") return;
    swPanelKeys = { checks: "none", text: null, diff: null };
    checks.replaceChildren();
    $("swDiffPanel").hidden = true;
    const old = $("swRows").querySelector("tr.sw-detail");
    if (old) old.remove();
    $("swPanelTitle").textContent = "Selected switch";
    $("swPreview").textContent = "Select a row to see its checks and its editcontent.txt.";
    if ($("swPreviewCue")) $("swPreviewCue").textContent = "";
    return;
  }
  const title = "Switch " + x.n + (x.host ? " · " + x.host : "");
  const items = [
    ...fleetCollisionNotes(x), ...x.findings,
    // Team-policy results are listed even while the row has other errors (the row check stops at
    // the first kind; the panel shows both, as Build does).
    ...(x.policy.length ? x.policy : x.errors.length && x.text ? policyViolations(x.text, teamPolicies) : [])
      .map((p) => ({ level: "error", text: "Team policy: " + p, where: { kind: "policy" } })),
  ].sort((a, b) => (a.level === "error" ? 0 : 1) - (b.level === "error" ? 0 : 1)); // errors first (stable)
  // The inline detail row exists only while the panel sits below the grid (narrow windows); beside
  // the grid it would be a hidden row whose insertion still re-lays out the whole table.
  const tr = PANEL_BELOW.matches ? [...$("swRows").querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === x.row.id) : null;
  const detail = $("swRows").querySelector("tr.sw-detail");
  const detailOk = tr ? detail && detail.dataset.for === x.row.id && tr.nextElementSibling === detail : !detail;
  const checksKey = JSON.stringify([x.row.id, title, items]);
  if (checksKey !== swPanelKeys.checks || !detailOk) {
    swPanelKeys.checks = checksKey;
    $("swPanelTitle").textContent = title;
    checks.replaceChildren();
    if (detail) detail.remove();
    // Each check is a button that jumps to what it is about (this row's cell, its Ports dialog, ...).
    const ctx = { view: "switches", rowId: x.row.id };
    const checkList = (ul) => {
      for (const f of items) {
        const b = el("button", { type: "button", className: "finding-link", title: fleetFindingHint(f),
          onclick: () => focusFinding(f.where, { ...ctx, text: f.text, issue: f }) }, f.text);
        // The whole line is the target (round 12): a press on the line's own edge runs the jump.
        ul.append(el("li", { className: f.level === "error" ? "bad" : "warn", onclick: (e) => { if (e.target.tagName === "LI") b.click(); } }, b));
      }
      if (!items.length) ul.append(el("li", { className: "ok" }, "No problems found."));
      return ul;
    };
    checkList(checks);
    // The same checks inline under the row: shown by CSS only while the panel sits below the grid
    // (narrow windows), so the reason for an error is never out of view.
    if (tr) {
      const cols = tr.children.length;
      // Copy below and Remove here too: the panel (and its buttons) sits below the grid then.
      tr.after(el("tr", { className: "sw-detail", dataFor: x.row.id },
        el("td", { colSpan: cols },
          el("span", { className: "sw-detail-title" }, title),
          checkList(el("ul", { className: "sw-checks" })),
          el("div", { className: "sw-detail-actions" },
            el("button", { type: "button", title: "Copy this switch below itself", onclick: () => copySwitchRow(x.row.id) }, "Copy below"),
            el("button", { type: "button", className: "danger", title: "Remove this switch", onclick: () => removeSwitchRow(x.row.id) }, "Remove")))));
    }
    workarea.nameActions(actions, tr && tr.nextElementSibling, title);
  }
  // The text as it is, one block per line (as Build's preview), so a line wider than the panel
  // wraps with a hanging indent and the box's textContent stays the text itself.
  const pre = $("swPreview");
  const shown = x.text || "No output: fix the errors above.";
  if (swPanelKeys.text !== shown) {
    swPanelKeys.text = shown;
    fillLines(pre, shown);
    // The same "Showing lines a–b of n" cue as Build's preview, under the panel's box: measured
    // on the next frame (it reads layout), and only when the text changed; the box's own scroll
    // listener and ResizeObserver cover every other change (review round 11).
    if (typeof updatePreviewCue === "function") requestAnimationFrame(() => { snapSidePreview(); updatePreviewCue(pre, $("swPreviewCue")); });
  }
  const prev = lastExport(r, x.host);
  const diffKey = prev && !x.errors.length ? JSON.stringify([prev.at, prev.sha256, x.text]) : "";
  if (diffKey !== swPanelKeys.diff) {
    swPanelKeys.diff = diffKey;
    $("swDiffPanel").hidden = !diffKey;
    if (diffKey) fillDiff($("swDiffSummary"), $("swDiff"), prev, x.text);
  }
}
function selectSwitch(id) {
  if (id === swSelectedId && swFleet.shown.has(id)) return;
  swSelectedId = id;
  for (const tr of $("swRows").querySelectorAll("tr[data-row]")) tr.classList.toggle("selected", tr.dataset.row === id);
  if (swFleet.pinned || !swFleet.shown.has(id)) applyFleetFilter(id);
  else renderSwitchPanel(current(), swFleet.byId.get(id) || null);
}
// Sets (or, when empty, deletes) one cell of a row and patches the table.
function setSwitchCell(input, value) {
  const r = current();
  const row = (r.switches || []).find((x) => x.id === input.dataset.row);
  if (!row) return;
  if (!row.values) row.values = {};
  if (value === "") delete row.values[input.dataset.key];
  else row.values[input.dataset.key] = value;
  touch();
  patchSwitchGrid(r);
}
function copySwitchRow(id) {
  const r = current();
  const rows = r.switches || [];
  const i = rows.findIndex((x) => x.id === id);
  if (i < 0) return;
  if (rows.length >= CONFIG.MAX_FLEET_ROWS) {
    message("At most " + CONFIG.MAX_FLEET_ROWS + " switches per recipe.");
    return;
  }
  const host = String((rows[i].values && rows[i].values.HOSTNAME) || (r.values && r.values.HOSTNAME) || "").trim();
  const copy = { ...structuredClone(rows[i]), id: newSwitchId() };
  rows.splice(i + 1, 0, copy);
  swSelectedId = copy.id;
  touch();
  renderSwitches();
  focusSwitchRow(copy.id);
  message("Copied switch " + (i + 1) + (host ? " (" + host + ")" : "") + " as switch " + (i + 2) +
    ". The copy is flagged as a duplicate until you change its hostname and management IP.");
}
// Puts focus on a row's first cell and scrolls it to the middle of the list.
function focusSwitchRow(id) {
  const tr = [...$("swRows").querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === id);
  if (tr && tr.hidden) selectSwitch(id); // e.g. a jump from Cards outside the current filter
  const input = tr && (tr.querySelector("input[data-key]") || tr.querySelector(".sw-ports"));
  if (!input) return false;
  input.focus();
  input.scrollIntoView({ block: "center" });
  return true;
}
async function removeSwitchRow(id) {
  const r = current();
  const rows = r.switches || [];
  const i = rows.findIndex((x) => x.id === id);
  if (i < 0) return;
  const host = String((rows[i].values && rows[i].values.HOSTNAME) || (r.values && r.values.HOSTNAME) || "").trim();
  const what = "switch " + (i + 1) + (host ? " (" + host + ")" : "");
  if (!(await confirmDialog("Remove this switch?", "Remove " + what + " from the list? This cannot be undone.", { ok: "Remove", danger: true }))) {
    message("Remove cancelled; " + what + " is kept.");
    return;
  }
  const j = rows.findIndex((x) => x.id === id);
  if (j >= 0) rows.splice(j, 1);
  touch();
  renderSwitches();
  // Focus the next row (or the previous one, or Add counted up when the list is empty).
  const next = swFleet.matches.find((x) => x.n > j) || swFleet.matches.at(-1);
  if (next) focusSwitchRow(next.row.id);
  else $(rows.length ? "swSearch" : "swAdd").focus();
  message("Removed " + what + ".");
}
// CSV parsing, review, downloads and one-step undo live in 10d-imports.js.
function ignoredCsvColumns(text, parsed) {
  if (parsed.ignoredColumns) return parsed.ignoredColumns;
  const p = parseCsv(text);
  return p.header.filter((h, i) => h !== CSV_RECIPE_COLUMN && !portColumnOf(p.rawHeader[i]) && !parsed.header.includes(h));
}
// "3 rows take SITE from Device details (Packaging hall): rows 3, 4, 5." per used column with an
// empty cell; a column every row fills says nothing. Columns not in the file are inherited by
// every row, which the columns line above already says.
function inheritedCellsSummary(parsed, r) {
  const out = [];
  const defs = (r && r.values) || {};
  for (const k of parsed.header || []) {
    if (k === CSV_DOMAIN_COLUMN || r.fieldSpecs?.[k]?.scope === "row") continue;
    const rows = [];
    parsed.rows.forEach((row, i) => {
      const v = row.values ? row.values[k] : undefined;
      if (v == null || String(v).trim() === "") rows.push(i + 1);
    });
    if (!rows.length) continue;
    const d = r.fieldSpecs?.[k]?.sensitive && defs[k] ? "••••" : String(defs[k] == null ? "" : defs[k]).trim();
    out.push((rows.length === parsed.rows.length ? "Every row takes " : rows.length + (rows.length === 1 ? " row takes " : " rows take ")) +
      k + " from Device details" + (d ? " (" + (d.length > 40 ? d.slice(0, 39) + "…" : d) + ")" : " (empty there)") +
      (rows.length === parsed.rows.length ? "." : ": " + (rows.length === 1 ? "row " : "rows ") + listFew(rows, 8) + "."));
  }
  return out;
}
// "a, b, c and 4 more": the first few items of a list.
function listFew(items, few) {
  return items.slice(0, few).join(", ") + (items.length > few ? " and " + (items.length - few) + " more" : "");
}
// Ports dialog for one row: effective values per port (grey when they come from the port table);
// typing sets this switch's own value, Use table clears that port's settings.
function openPortsDialog(row, focus) {
  const r = current();
  normalizePorts(r);
  if (currentView === "switches" && swSelectedId !== row.id) selectSwitch(row.id);
  const lower = (s) => String(s).toLowerCase();
  const ownKey = (name) => {
    const ks = Object.keys(row.ports || {});
    const k = ks.find((x) => x === name);
    return k !== undefined ? k : ks.find((x) => lower(x) === lower(name));
  };
  const ownSet = (name) => {
    const k = ownKey(name);
    return k === undefined ? {} : row.ports[k] || {};
  };
  // Keep temporarily incompatible overrides in the dialog only. Arrowing through
  // roles must not discard user-entered values when the operator returns to one.
  const parked = new Map();
  const pinned = new Map((r.interfaces || []).map((name) => [name, lower(ownSet(name).role || "")]));
  const setOwn = (name, attr, value, baseRole) => {
    const found = ownKey(name);
    if (found === undefined && value === "") return;
    if (!row.ports) row.ports = {};
    const k = found === undefined ? name : found;
    const set = { ...(row.ports[k] || {}) };
    if (CSV_OMIT[attr]) delete set[CSV_OMIT[attr]];
    for (const [key, omit] of Object.entries(CSV_OMIT)) if (attr === omit) delete set[key];
    if (value === "") delete set[attr];
    else set[attr] = value;
    if (attr === "role") {
      const role = value || baseRole, held = parked.get(name) || {};
      for (const key of ["ip", "mask", ...TRUNK_ATTRS, ...TRUNK_ATTRS.map((a) => CSV_OMIT[a])]) {
        const keep = key === "ip" || key === "mask" ? roleAcceptsPortValue(r, role, key) : role === "trunk";
        if (keep && Object.hasOwn(held, key)) {
          set[key] = held[key];
          delete held[key];
        } else if (!keep && Object.hasOwn(set, key)) {
          held[key] = set[key];
          delete set[key];
        }
      }
      if (Object.keys(held).length) parked.set(name, held);
      else parked.delete(name);
    }
    if (JSON.stringify(set) === JSON.stringify(row.ports[k])) return;
    if (Object.keys(set).length) row.ports[k] = set;
    else delete row.ports[k];
    touch();
  };
  const count = el("strong", { className: "sc-port-own-count", role: "status" });
  const updateCount = () => {
    const n = Object.values(row.ports || {}).filter((s) => s && Object.keys(s).length).length;
    count.textContent = n + (n === 1 ? " port override" : " port overrides") +
      (parked.size ? " · Done drops settings unused by the new role on " + listFew([...parked.keys()], 3) + "." : "");
  };
  const wrap = el("div", {});
  // The page behind a modal is inert. Keep each current error and its
  // accessible description beside the editable control inside this dialog.
  const refreshErrors = () => {
    const errors = new Map();
    const key = (name, attr) => lower(name) + ":" + attr;
    for (const f of swFleet.byId.get(row.id)?.findings || []) {
      const w = f.where;
      if (f.level !== "error" || f.owner !== "switch" || w?.kind !== "port") continue;
      const id = key(w.name, w.trunkAttr || w.attr);
      if (!errors.has(id)) errors.set(id, new Set());
      errors.get(id).add(f.text);
    }
    wrap.querySelectorAll("input[data-port], select[data-port]").forEach((control, i) => {
      const id = "sc-port-error-" + i;
      const messages = errors.get(key(control.dataset.port, control.dataset.attr));
      const old = control.parentNode.querySelector("#" + id);
      if (!old && !messages) return;
      const refs = (control.getAttribute("aria-describedby") || "").split(/\s+/).filter((v) => v && v !== id);
      if (messages) {
        const note = old || el("small", { id, className: "sc-port-error" });
        const message = [...messages].join(" ");
        if (note.textContent !== message) note.textContent = message;
        if (!old) control.after(note);
        control.setAttribute("aria-invalid", "true");
        refs.push(id);
      } else {
        old.remove();
        control.removeAttribute("aria-invalid");
      }
      if (refs.length) control.setAttribute("aria-describedby", refs.join(" "));
      else control.removeAttribute("aria-describedby");
    });
  };
  const changed = () => {
    updateCount();
    if (currentView === "switches") patchSwitchGrid(r);
    refreshErrors();
  };
  wrap.addEventListener("focusin", (event) => {
    const target = event.target;
    requestAnimationFrame(() => {
      if (target === document.activeElement) target.scrollIntoView({ block: "nearest", inline: "nearest" });
    });
  });
  const draw = (want) => {
    updateCount();
    const eff = switchRowRecipe(r, row).rr.ports;
    const tbody = el("tbody");
    const ports = (r.interfaces || []).map((name) => {
      const e = eff.find((p) => lower(p.name) === lower(name)) || { name, role: "unused" };
      const own = ownSet(name);
      return { name, e, own, effRole: (own.role || e.role).toLowerCase() };
    });
    const showAddr = ports.some((p) => ["ip", "mask"].some((a) => roleAcceptsPortValue(r, p.effRole, a) || p.own[a] !== undefined));
    for (const [index, { name, e, own, effRole }] of ports.entries()) {
      const role = el("select", { dataPort: name, dataAttr: "role", ariaLabel: name + " role" },
        ROLE_NAMES.map((v) => option(v, v[0].toUpperCase() + v.slice(1))));
      if (own.role && !ROLE_NAMES.includes(own.role)) role.append(option(own.role, own.role + " (unknown)"));
      role.value = effRole;
      role.classList.toggle("inherit", !own.role);
      const baseRole = (r.ports.find((p) => lower(p.name) === lower(name)) || { role: "unused" }).role;
      role.addEventListener("change", () => {
        // Choosing the table's own role follows the table again instead of pinning a copy.
        setOwn(name, "role", role.value === baseRole && pinned.get(name) !== baseRole ? "" : role.value, baseRole);
        draw({ name, attr: "role" });
        changed();
      });
      const tr = el("tr"), ownership = el("td");
      const updateOwnership = (set) => {
        const isOwn = Object.keys(set).length > 0;
        if (ownership.firstChild && tr.classList.contains("own") === isOwn) return;
        tr.classList.toggle("own", isOwn);
        ownership.replaceChildren(isOwn
          ? el("button", {
            type: "button", className: "use-table", dataPort: name, title: "Drop this switch's settings for " + name + " and follow the port table", ariaLabel: "Use table for " + name,
            onclick: () => {
              const k = ownKey(name);
              parked.delete(name);
              pinned.delete(name);
              if (k !== undefined) delete row.ports[k];
              touch();
              draw({ name, attr: "role" });
              changed();
            },
          }, "Use table")
          : el("span", { className: "muted" }, "follows the table"));
      };
      updateOwnership(own);
      const cell = (attr, label) => {
        const input = el("input", { dataPort: name, dataAttr: attr, ariaLabel: name + " " + (label || attr), autocomplete: "off" });
        input.value = own[attr] == null ? "" : String(own[attr]);
        input.disabled = (attr === "ip" || attr === "mask") && !roleAcceptsPortValue(r, effRole, attr);
        const td = label ? el("div", { className: "sc-trunk-value" }, el("label", {}, label, input)) : el("td", {}, input);
        const omitTrunk = label ? el("button", { type: "button", ariaLabel: "Omit " + label + " from " + name }) : null;
        const source = attr === "description" ? el("small", { id: "sc-port-source-" + index, className: "sc-port-source" }) : null;
        const sync = (effective, set) => {
          const omitted = CSV_OMIT[attr] && set[CSV_OMIT[attr]] === true;
          const inherited = !omitted && !set[attr];
          const resolved = String(effective[attr] || "");
          input.placeholder = omitted ? "Omitted" : resolved;
          input.classList.toggle("inherit", inherited);
          if (omitTrunk) {
            omitTrunk.textContent = omitted ? "Use shared" : "Omit";
            omitTrunk.setAttribute("aria-label", (omitted ? "Use shared " : "Omit ") + label + " for " + name);
          }
          if (source) source.textContent = omitted ? "Omitted on this switch" :
            (inherited ? "Shared" : "This switch") + " · " + (resolved || "empty");
        };
        sync(e, own);
        // Keep the live input (and its caret). Re-resolve after the override has been removed
        // so the placeholder, ownership and preview follow the same inheritance rules.
        const refresh = () => {
          const effective = findPortByName(switchRowRecipe(r, row).rr.ports, name);
          const set = ownSet(name);
          sync(effective, set);
          updateOwnership(set);
          changed();
        };
        if (omitTrunk) {
          omitTrunk.addEventListener("click", () => {
            const flag = CSV_OMIT[attr], omitted = ownSet(name)[flag] === true;
            input.value = "";
            setOwn(name, omitted ? attr : flag, omitted ? "" : true);
            refresh();
            input.focus();
          });
          td.append(omitTrunk);
        }
        if (source) {
          input.setAttribute("aria-describedby", source.id);
          const descriptionAction = (label, omit) => el("button", {
            type: "button", dataPort: name, ariaLabel: label + " for " + name,
            onclick: () => {
              input.value = "";
              setOwn(name, omit ? "omitDescription" : "description", omit ? true : "");
              refresh();
              input.focus({ preventScroll: true });
            },
          }, label);
          td.append(source, el("div", { className: "sc-port-description-actions" },
            descriptionAction("Use shared", false), descriptionAction("Omit description", true)));
        }
        input.addEventListener("input", () => {
          const v = cleanInput(input, name + " " + attr, attr !== "description");
          setOwn(name, attr, v);
          refresh();
        });
        // Addresses and VLANs: the ends are trimmed when the field is committed, never while typing.
        if (attr !== "description")
          input.addEventListener("change", () => {
            const t = trimOnCommit(input);
            if (t === null) return;
            setOwn(name, attr, t);
            refresh();
          });
        // As in the grid: several lines or cells pasted into one field are refused, not joined.
        input.addEventListener("paste", (ev) => {
          if (!ev.clipboardData) return;
          const text = ev.clipboardData.getData("text/plain").trim();
          if (!/[\r\n\t]/.test(text)) return;
          ev.preventDefault();
          message("Not pasted: that text holds several lines or cells, and one field takes one value. Paste a single line.");
        });
        return td;
      };
      const addr = (attr) => (roleAcceptsPortValue(r, effRole, attr) ? cell(attr) : el("td", { className: "muted-cell", title: "This role does not use this address field" }, "—"));
      const vlanCell = cell("vlan");
      if (effRole === "trunk" && (portTools.standardTrunk(r) || TRUNK_ATTRS.some((a) => own[a]))) {
        const special = TRUNK_ATTRS.some((a) => own[a] || own[CSV_OMIT[a]]);
        vlanCell.prepend(el("small", { className: "muted" }, "Create VLANs"));
        vlanCell.append(el("details", { className: "sc-trunk-editor", open: special },
          el("summary", {}, "Trunk settings"),
          cell("nativeVlan", "Native VLAN"), cell("allowedVlans", "Allowed VLANs"),
          el("small", { className: "muted" }, "Omit leaves the command out of the new file.")));
      }
      tr.append(
        el("td", {}, name), el("td", {}, role), vlanCell, cell("description"),
        ...(showAddr ? [addr("ip"), addr("mask")] : []), ownership);
      tbody.append(tr);
    }
    const unknown = Object.keys(row.ports || {}).filter((k) => switchOverrideIface(k, r.interfaces) === null);
    const heads = ["Interface", "Role", "VLAN", "Description", ...(showAddr ? ["IP", "Mask"] : []), "Own settings"];
    wrap.replaceChildren(
      el("p", { className: "muted" },
        "Clear a field to follow the shared port table on Build. Omit description leaves this switch’s description blank. Use table resets every setting on that port."),
      el("p", { className: "sw-ports-legend" },
        count,
        el("span", {}, el("span", { className: "swatch inherit" }), "dashed, italic: from the port table"),
        el("span", {}, el("span", { className: "swatch" }), "solid: set for this switch")),
      (r.interfaces || []).length
        ? el("div", { className: "scroll" },
          el("table", { className: "sw-ports-table" },
            el("thead", {}, el("tr", {}, heads.map((h) => el("th", {}, h)))),
            tbody))
        : el("p", {}, "This recipe has no ports."),
      unknown.length ? el("p", {}, "Settings for interfaces this recipe does not have:") : "",
      unknown.length
        ? el("ul", { className: "sw-unknown" }, unknown.map((k) =>
          el("li", {},
            k + ": " + Object.entries(row.ports[k] || {}).map(([a, v]) => a + " " + v).join(", ") + " ",
            el("button", {
              type: "button", className: "remove-unknown danger", dataPort: k,
              onclick: () => {
                delete row.ports[k];
                touch();
                draw();
                changed();
                const close = wrap.closest("dialog") && wrap.closest("dialog").querySelector(".dialog-actions button");
                if (close) close.focus();
              },
            }, "Remove"))))
        : "",
    );
    watchScrollHints(wrap);
    refreshErrors();
    if (want) {
      const attr = want.attr === "trunkSettings"
        ? TRUNK_ATTRS.find((key) => ownSet(want.name)[key]) || "nativeVlan" : want.attr;
      const targets = [...wrap.querySelectorAll("[data-port]")].filter((n) => lower(n.dataset.port) === lower(want.name));
      const t = targets.find((n) => n.dataset.attr === attr) || targets.find((n) => n.dataset.attr === "role");
      if (t) {
        const details = t.closest("details");
        if (details) details.open = true;
        t.focus();
      }
    }
  };
  draw();
  const n = (r.switches || []).indexOf(row) + 1;
  const host = String((row.values && row.values.HOSTNAME) || (r.values && r.values.HOSTNAME) || "").trim();
  // Edits apply as they are typed (the grid and the preview follow). Done keeps them; Cancel (or
  // Esc) puts this switch's port settings back as they were when the dialog opened.
  const before = JSON.stringify(row.ports || {});
  // Nothing typed here reaches the browser autosave before Done: a pending write of earlier edits
  // goes out now, then autosave pauses (as during the boot dialog) until the dialog closes, so a
  // reload or crash with the dialog open restores the ports as they were (an implicit Cancel).
  if (autosaveTimer && !autosavePaused) autosave();
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  const pausedBefore = autosavePaused;
  autosavePaused = true;
  return showDialog({
    title: "Ports · switch " + n + (host ? " (" + host + ")" : ""),
    body: wrap,
    actions: [{ label: "Cancel", value: false }, { label: "Done", value: true, primary: true }],
    note: "Done keeps these changes. Cancel or Esc restores the previous ports.",
    onOpen: (dlg) => {
      // dlg-ports: beside the side panel (not over it) from 1300 px, so its preview stays in view.
      dlg.classList.add("dlg-wide", "dlg-ports");
      if (focus) draw(focus);
      else {
        // Opened from the row: focus starts on the heading, not on a Role select that a stray
        // arrow key would change before the dialog is read (final critics, round 12).
        const h = dlg.querySelector("h2");
        if (h) {
          h.tabIndex = -1;
          h.focus({ preventScroll: true });
        }
      }
    },
  }).then((v) => {
    autosavePaused = pausedBefore;
    if (v === true) {
      if (dirty) touchAndAutosaveNow(); // Done commits: written now, so an immediate reload keeps it
    } else if (JSON.stringify(row.ports || {}) !== before) {
      row.ports = JSON.parse(before);
      touch();
    } // Cancel or Esc with nothing typed: nothing changed, nothing to mark or write.
    if (currentView !== "switches") return;
    renderSwitches();
    // A fixed check removes the button that opened the dialog: focus goes to this row's Ports button.
    if (focusLost() || !canFocus(document.activeElement)) {
      const tr = [...$("swRows").querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === row.id);
      const pb = tr && tr.querySelector("button.sw-ports");
      if (canFocus(pb)) pb.focus({ preventScroll: true });
    }
  });
}
// --- Clickable checks: a check's location -> the control it is about ---
// where: see generate() plus {kind:"policy"} and {kind:"row",key}. ctx: {view:"build"} or
// {view:"switches", rowId}. Locations are resolved now, so a target that no longer exists
// opens the template instead. Returns the focused element, or null when the view could not change.
function focusFinding(where, ctx) {
  const w = where || {};
  const lower = (s) => String(s).toLowerCase();
  const r = current();
  const row = ctx && ctx.view === "switches" ? (r.switches || []).find((x) => x.id === ctx.rowId) : null;
  const issue = row && (ctx.issue || swFleet.byId.get(row.id)?.findings.find((f) => fleetIssueKey(f.where) === fleetIssueKey(w)));
  if (row) trackFleetIssue(row, w);
  const go = (view) => {
    if (currentView === view) return true;
    if (row && currentView === "switches") saveFleetReview(row);
    return showView(view);
  };
  const swCell = (key) => {
    if (!row || !go("switches")) return null;
    selectSwitch(row.id);
    workarea.revealColumn(key);
    return [...$("swRows").querySelectorAll("input[data-row][data-key]")]
      .find((n) => n.dataset.row === row.id && n.dataset.key === key) || null;
  };
  const buildPort = (name, attr) => {
    const cells = [...$("ports").querySelectorAll("[data-port][data-attr]")].filter((n) => lower(n.dataset.port) === lower(name));
    // An address cell that is not shown (port not Routed) falls back to the port's role.
    return cells.find((n) => n.dataset.attr === attr) || cells.find((n) => n.dataset.attr === "role") || null;
  };
  let target = null,
    pre = null;
  switch (w.kind) {
    case "field":
    case "row":
      if (issue?.owner !== "shared" || !$("value_" + w.key)) target = swCell(w.key);
      if (!target && go("build")) target = $("value_" + w.key);
      break;
    case "port":
      if (issue?.owner === "role" && go("manage")) {
        const { role, line } = issue.source;
        target = $("role" + role[0].toUpperCase() + role.slice(1));
        if (target && line) {
          const lines = target.value.split("\n");
          const start = lines.slice(0, line - 1).reduce((n, s) => n + s.length + 1, 0);
          if (line <= lines.length) target.setSelectionRange(start, start + lines[line - 1].length);
        }
        break;
      }
      if (row && (issue?.owner === "switch" || fleetPortOwner(r, switchPortCells(r, row), w) === "switch")) {
        if (!go("switches")) return null;
        selectSwitch(row.id);
        const attr = w.trunkAttr || w.attr;
      openPortsDialog(row, { name: w.name, attr });
        const controls = [...topDialog().querySelectorAll("[data-port]")].filter((n) => lower(n.dataset.port) === lower(w.name));
        const t = controls.find((n) => n.dataset.attr === attr && !n.disabled) ||
          controls.find((n) => n.dataset.attr === "role" || n.classList.contains("remove-unknown"));
        if (t) {
          t.focus({ preventScroll: true });
          t.scrollIntoView({ block: "center" });
          return flashTarget(t);
        }
        return null; // the dialog is open, but has no such cell (an interface the recipe lacks)
      }
      if (go("build")) target = buildPort(w.name, w.attr);
      break;
    case "ports":
      if (go("build")) target = $("ports").querySelector('select[data-attr="role"]');
      break;
    case "interfaces":
    case "template":
    case "sources":
      if (go("manage")) target = $({ interfaces: "interfaces", template: "template", sources: "mgmtSources" }[w.kind]);
      break;
    case "policy":
      if (go("manage")) {
        $("teamHintsPanel").open = true;
        target = $("teamPoliciesEditor");
      }
      break;
    case "file":
      pre = row ? $("swPreview") : $("preview");
      if (go(row ? "switches" : "build")) target = pre;
      break;
  }
  if (!target || target.closest("[hidden]")) {
    if (!go("manage")) return null;
    target = $("template");
    pre = null;
  }
  // Open the collapsed sections around the target (Management sources, team rules, ...).
  for (let d = target.closest("details"); d; d = d.parentElement && d.parentElement.closest("details")) d.open = true;
  target.focus({ preventScroll: true });
  // A check about one line of the template (the example header) selects that line, so typing
  // replaces it instead of appending at the end.
  if (target === $("template") && ctx && /^The template still contains the example header line/.test(ctx.text || "")) {
    const at = target.value.indexOf(CONFIG.EXAMPLE_HEADER_LINE);
    if (at >= 0) target.setSelectionRange(at, at + CONFIG.EXAMPLE_HEADER_LINE.length);
  }
  target.scrollIntoView({ block: "center" });
  if (pre && w.line) highlightPreviewLine(pre, w.line);
  return flashTarget(target);
}
// Outlines an element for 1.2 s; a repeated click restarts the outline.
const flashTimers = new WeakMap();
function flashTarget(t) {
  clearTimeout(flashTimers.get(t));
  t.classList.remove("flash");
  void t.offsetWidth; // restart the CSS animation
  t.classList.add("flash");
  flashTimers.set(t, setTimeout(() => t.classList.remove("flash"), 1200));
  return t;
}
// Selects line `line` (1-based) of a preview <pre> and scrolls it to the middle of the box.
function highlightPreviewLine(pre, line) {
  const text = pre.textContent;
  let start = 0;
  for (let i = 1; i < line; i++) {
    const nl = text.indexOf("\n", start);
    if (nl < 0) return false;
    start = nl + 1;
  }
  let end = text.indexOf("\n", start);
  if (end < 0) end = text.length;
  if (end > start && text[end - 1] === "\r") end--;
  const range = document.createRange();
  const blocks = pre.querySelectorAll(".pl");
  if (blocks.length) {
    // One block per line (Build's numbered preview): select that block's text node.
    const b = blocks[line - 1], t = b && b.firstChild;
    if (!t || t.nodeType !== Node.TEXT_NODE) return false;
    range.setStart(t, 0);
    range.setEnd(t, t.data.length - (t.data.endsWith("\r") ? 1 : 0));
  } else {
    const node = pre.firstChild;
    if (!node || node.nodeType !== Node.TEXT_NODE) return false;
    range.setStart(node, start);
    range.setEnd(node, end);
  }
  const sel = window.getSelection();
  sel.removeAllRanges();
  sel.addRange(range);
  const box = pre.getBoundingClientRect(),
    at = range.getBoundingClientRect();
  pre.scrollTop += at.top - box.top - (pre.clientHeight - at.height) / 2;
  return true;
}
// --- Switches view wiring ---
$("swRows").addEventListener("input", (e) => {
  const t = e.target;
  if (!t.matches("input[data-key]")) return;
  // Only invisible/control characters are removed while typing; the stored address or number
  // drops its ends, and the cell itself is trimmed on change (below), as on Build a card.
  const k = t.dataset.key;
  setSwitchCell(t, cleanInput(t, fieldLabel(k), /(?:^|_)(?:IP|MASK|VLAN|LOOPBACK)$|^GATEWAY$/.test(k)));
});
// Preserve surrounding tab cells. A single trailing newline is a normal one-cell paste.
$("swRows").addEventListener("paste", (e) => {
  const t = e.target;
  if (!t.matches("input[data-key]") || !e.clipboardData) return;
  const text = e.clipboardData.getData("text/plain");
  if (!/[\r\n\t]/.test(text.replace(/(?:\r\n|\n|\r)$/, ""))) return;
  e.preventDefault();
  message("Review the range before pasting. Use Import CSV for data with a header.");
  openPasteDialog(t, text);
});
// Trim when the cell loses focus, not while typing.
$("swRows").addEventListener("change", (e) => {
  const t = e.target;
  if (!t.matches("input[data-key]")) return;
  const v = t.value.trim();
  if (v !== t.value) {
    t.value = v;
    setSwitchCell(t, v);
  }
});
// Arrow Up/Down and Enter (Shift+Enter up) move to the same column of the next row.
$("swRows").addEventListener("keydown", (e) => {
  const t = e.target;
  if (e.isComposing || !t.matches("input[data-key]")) return;
  const dir = e.key === "ArrowDown" || (e.key === "Enter" && !e.shiftKey) ? 1 : e.key === "ArrowUp" || e.key === "Enter" ? -1 : 0;
  if (!dir) return;
  const step = dir > 0 ? "nextElementSibling" : "previousElementSibling";
  let next = t.closest("tr")[step];
  while (next && (!next.dataset.row || next.hidden)) next = next[step];
  e.preventDefault();
  if (next) workarea.focusCell(next.querySelector('input[data-key="' + CSS.escape(t.dataset.key) + '"]'));
});
$("swRows").addEventListener("focusin", (e) => {
  const tr = e.target.closest("tr[data-row]");
  if (tr) selectSwitch(tr.dataset.row);
});
$("swRows").addEventListener("click", (e) => {
  const tr = e.target.closest("tr[data-row]");
  if (!tr) return;
  const id = tr.dataset.row;
  selectSwitch(id);
  if (e.target.closest("button.sw-ports")) {
    const row = (current().switches || []).find((x) => x.id === id);
    if (row) openPortsDialog(row);
  } else if (e.target.closest("button.sw-more")) openRowMenu(e.target.closest("button.sw-more"), id);
});
// The row's menu: Copy below and Remove for that row (the id is fixed when it opens). Arrow keys
// move, Enter or Space runs the item, Esc (or focus leaving) closes and puts focus back on the
// button, or on the cell the menu was opened from with Shift+F10 (operator round 5). One menu at
// a time; a click elsewhere closes it.
let rowMenu = null;
function closeRowMenu(refocus) {
  if (!rowMenu) return;
  const { menu, button, opener } = rowMenu;
  rowMenu = null;
  // Closed by a scroll, a resize or a press elsewhere (refocus false): the user let the menu go.
  // Focus that was inside it goes back to the row's button without scrolling (so Tab goes on
  // from the row; a press on another control takes focus there anyway), and the safety net is
  // told so: removing the menu is not a loss for it to make good (review round 11).
  const inside = menu.contains(document.activeElement);
  menu.remove();
  button.setAttribute("aria-expanded", "false");
  if (!refocus) {
    if (typeof focusNet !== "undefined") focusNet.release();
    if (inside && canFocus(button)) button.focus({ preventScroll: true });
    return;
  }
  const back = canFocus(opener) ? opener : button;
  if (canFocus(back)) back.focus({ preventScroll: true });
}
// opener: the control that had focus when the menu was asked for from a cell (focus returns there).
function openRowMenu(button, id, opener) {
  if (rowMenu && rowMenu.button === button) return closeRowMenu(true);
  closeRowMenu(false);
  const r = current();
  const i = (r.switches || []).findIndex((x) => x.id === id);
  if (i < 0) return;
  const host = String((r.switches[i].values && r.switches[i].values.HOSTNAME) || (r.values && r.values.HOSTNAME) || "").trim();
  const who = "switch " + (i + 1) + (host ? " (" + host + ")" : "");
  // Focus goes back to the opener first: a confirm dialog opened by the item then returns to it.
  const run = (fn) => () => { closeRowMenu(true); fn(id); };
  const item = (label, cls, title, fn) =>
    el("button", { type: "button", role: "menuitem", className: cls, title, ariaLabel: label + ", " + who, tabIndex: -1, onclick: run(fn) }, label);
  const menu = el("div", { className: "sw-row-menu", role: "menu", ariaLabel: "Actions for " + who },
    el("span", { className: "wa-menu-name", ariaHidden: "true" }, who),
    item("Copy below", "", "Copy " + who + " below itself", copySwitchRow),
    item("Remove", "danger", "Remove " + who, removeSwitchRow),
    item("Duplicate and increment", "", "Preview numbered copies of " + who, openDuplicateSwitch));
  menu.addEventListener("keydown", (e) => {
    const items = [...menu.querySelectorAll("[role=menuitem]")];
    const at = items.indexOf(document.activeElement);
    if (e.key === "ArrowDown" || e.key === "ArrowUp") {
      e.preventDefault();
      items[(at + (e.key === "ArrowDown" ? 1 : items.length - 1)) % items.length].focus();
    } else if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      closeRowMenu(true);
    }
  });
  // Under the button, right-aligned to it (fixed, so the scrolling grid box never clips it; a
  // scroll or resize closes it).
  const at = (opener || button).getBoundingClientRect();
  document.body.append(menu);
  workarea.placeMenu(menu, opener || button);
  rowMenu = { menu, button, at, opener: opener && opener !== button && opener.closest("#swRows tr[data-row]") ? opener : null };
  button.setAttribute("aria-expanded", "true");
  menu.querySelector("[role=menuitem]").focus({ preventScroll: true });
}
document.addEventListener("mousedown", (e) => {
  if (rowMenu && !rowMenu.menu.contains(e.target) && e.target !== rowMenu.button) closeRowMenu(false);
});
document.addEventListener("focusin", (e) => {
  if (rowMenu && !rowMenu.menu.contains(e.target)) closeRowMenu(false);
});
// A scroll that moves the button closes the menu (it is fixed and would float away from its row).
// The scroll event of a scroll that happened before the menu opened (focus moving to the button
// scrolls the grid's box into place; its event arrives a frame later) leaves the button where the
// menu is anchored, and the menu stays.
document.addEventListener("scroll", () => {
  if (!rowMenu) return;
  const now = (rowMenu.opener || rowMenu.button).getBoundingClientRect();
  if (Math.abs(now.bottom - rowMenu.at.bottom) > 1 || Math.abs(now.right - rowMenu.at.right) > 1) closeRowMenu(false);
}, true);
window.addEventListener("resize", () => closeRowMenu(false));
// From any cell of a row, Shift+F10 or the Menu key opens that row's actions.
$("swRows").addEventListener("keydown", (e) => {
  if (!(e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey))) return;
  const tr = e.target.closest("tr[data-row]");
  const b = tr && tr.querySelector("button.sw-more");
  if (!b) return;
  e.preventDefault();
  openRowMenu(b, tr.dataset.row, e.target);
});
$("swAdd").onclick = () => {
  const r = current();
  const res = countedUpRows(r, r.switches || [], $("swCount").value);
  if (res.error) {
    message(res.error);
    return;
  }
  r.switches = (r.switches || []).concat(res.rows);
  touch();
  renderSwitches();
  const n = res.rows.length;
  message("Added " + n + " switch" + (n === 1 ? "" : "es") + ". Check per-switch fields. Other blanks use Device details on Build.");
};
$("swCount").addEventListener("keydown", (e) => {
  if (e.key === "Enter") {
    e.preventDefault();
    $("swAdd").click();
  }
});
$("swImport").onclick = () => openImportDialog();
// The empty state's own buttons run the toolbar's actions.
$("swEmptyAdd").onclick = () => $("swAdd").click();
$("swEmptyImport").onclick = () => openImportDialog();

// --- Tables that scroll sideways: .more-left / .more-right fade the side that has more ---
function updateScrollHint(box) {
  const max = box.scrollWidth - box.clientWidth;
  box.classList.toggle("more-left", max > 1 && box.scrollLeft > 1);
  box.classList.toggle("more-right", max > 1 && box.scrollLeft < max - 1);
  // The hint sits above the box (in view at the top of a long list) or, elsewhere, under it;
  // other siblings may stand between them (the grid's skip link does), never another box. It
  // keeps its line while the box overflows at all and only goes blank at the right end, so
  // scrolling sideways never moves the grid up or down under the pointer (or closes a row menu
  // through the scroll that shift would cause).
  const hint = scrollHintOf(box);
  if (hint) {
    hint.hidden = !(max > 1);
    hint.classList.toggle("at-end", !(box.scrollLeft < max - 1));
  }
}
function scrollHintOf(box) {
  for (const step of ["previousElementSibling", "nextElementSibling"])
    for (let n = box[step]; n && !n.classList.contains("scroll"); n = n[step])
      if (n.classList.contains("scroll-hint")) return n;
  return null;
}
function watchScrollHints(root) {
  for (const box of (root || document).querySelectorAll(".scroll")) {
    if (box.__hint) continue;
    box.__hint = true;
    box.addEventListener("scroll", () => updateScrollHint(box), { passive: true });
    if (typeof ResizeObserver === "function") {
      const ro = new ResizeObserver(() => updateScrollHint(box));
      ro.observe(box);
      if (box.firstElementChild) ro.observe(box.firstElementChild);
    }
    updateScrollHint(box);
  }
}
watchScrollHints();
$("swExport").onclick = () => csvExportList("editing");
$("swSnapshot").onclick = () => csvExportList("snapshot");
$("swSchedule").onclick = () => openImportDialog(true);
$("swPaste").onclick = () => openPasteDialog();
$("swTemplate").onclick = () => csvDownloadTemplate(false);
$("swTemplatePreview").onclick = () => csvDownloadTemplate(true);
$("swRemoveAll").onclick = async () => {
  const r = current();
  const n = (r.switches || []).length;
  if (!n) {
    message("The switch list is already empty.");
    return;
  }
  if (!(await confirmDialog("Remove all switches?",
    "Remove all " + n + " switch" + (n === 1 ? "" : "es") + ' of recipe "' + r.name + '"? Device details on Build a card stay as they are.' +
      "\nThis cannot be undone. Save project first to keep a copy.",
    { ok: "Remove all", danger: true }))) {
    message("Remove all cancelled; the " + n + " switch" + (n === 1 ? " is" : "es are") + " kept.");
    return;
  }
  r.switches = [];
  swSelectedId = null;
  touch();
  renderSwitches();
  // Remove all is hidden with the list: focus goes to the empty state's Add switches.
  if ((focusLost() || !canFocus(document.activeElement)) && canFocus($("swEmptyAdd"))) $("swEmptyAdd").focus({ preventScroll: true });
  message("Removed all " + n + " switch" + (n === 1 ? "" : "es") + ".");
};
// The shared recipe picker re-renders the list (its onchange, set earlier, switches the recipe).
$("swRecipe").addEventListener("change", () => {
  if (currentView === "switches") renderSwitches();
});
