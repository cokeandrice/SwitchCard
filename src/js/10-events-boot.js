// --- Event wiring (buttons, inputs); the boot sequence is in 11-boot.js ---
// The rail and Build's Manage button are the user's own view changes (refused during an export).
$("setup").onclick = () => showView("manage", { user: true });
$("railBuild").onclick = () => showView("build", { user: true });
$("railSwitches").onclick = () => showView("switches", { user: true });
$("railCards").onclick = () => showView("cards", { user: true });
$("railManage").onclick = () => showView("manage", { user: true });
// Hints are bounded to MAX_TEAM_HINTS lines of MAX_TEAM_HINT_CHARS, without control characters.
function boundedHints(text) {
  const all = lines(text).filter((h) => !singleLineBad(h));
  const out = all.slice(0, CONFIG.MAX_TEAM_HINTS).map((h) => h.slice(0, CONFIG.MAX_TEAM_HINT_CHARS));
  return { hints: out, trimmed: out.length !== lines(text).length || all.some((h) => h.length > CONFIG.MAX_TEAM_HINT_CHARS) };
}
$("applyTeamHints").onclick = () => {
  const bh = boundedHints($("teamHintsEditor").value);
  teamHints = bh.hints;
  $("teamHintsEditor").value = teamHints.join("\n");
  touch();
  renderPreview();
  // Hints apply as you type (the input handler below); this button tidies the list in place.
  message(
    (teamHints.length
      ? "Team security hints tidied (" + teamHints.length + ")."
      : "Team security hints cleared.") +
      (bh.trimmed
        ? " Some hints were shortened or dropped (max " + CONFIG.MAX_TEAM_HINTS + " lines, " + CONFIG.MAX_TEAM_HINT_CHARS + " characters each, no control characters)."
        : ""),
  );
};
$("teamHintsEditor").addEventListener("input", () => {
  // Applied immediately so the Build panel matches the editor; advisory only.
  teamHints = boundedHints($("teamHintsEditor").value).hints;
  touch();
  renderPreview();
  scheduleAutosave();
});
// Policy edits are reviewed separately from recipe changes.
$("applyTeamPolicies").onclick = applyPolicy;
$("teamPoliciesEditor").addEventListener("input", stagePolicy);
$("previewPolicies").onclick = previewTeamPolicies;
$("discardPolicies").onclick = () => {
  policyDraft = null;
  loadPolicyEditor();
  touchAndAutosaveNow();
  renderPreview();
  updateRail();
  message("Restored the applied policy.");
};
// Editor text areas grow with their content (the CSS min/max heights bound them; the resize
// handle still works between keystrokes). Hidden areas are left alone and sized when shown.
const GROWING_TEXTAREAS = ["template", "interfaces", "teamHintsEditor", "teamPoliciesEditor", "mgmtSources"];
function growTextarea(ta) {
  if (!ta || !ta.offsetParent) return;
  // The template is measured from zero, so its rows attribute (24) never pads it below a short
  // text: it ends a line or two after its last line (CSS keeps an 8-line floor).
  ta.style.height = ta.id === "template" ? "0px" : "auto";
  ta.style.height = ta.scrollHeight + 2 + "px";
}
function growEditorTextareas() {
  for (const id of GROWING_TEXTAREAS) growTextarea($(id));
}
for (const id of GROWING_TEXTAREAS) {
  const ta = $(id);
  if (ta) ta.addEventListener("input", () => growTextarea(ta));
}
// Template placeholders as chips above the template: a click inserts the placeholder at the
// caret (replacing a selection) and counts as typing, so the editor holds a draft as usual.
const TEMPLATE_CHIPS = ["HOSTNAME", "MGMT_IP", "MGMT_MASK", "MGMT_VLAN", "GATEWAY", "SITE", "VLANS", "PORTS", "MGMT_INTERFACE", "MGMT_SOURCES"];
function insertAtCaret(ta, text) {
  const start = ta.selectionStart == null ? ta.value.length : ta.selectionStart;
  const end = ta.selectionEnd == null ? start : ta.selectionEnd;
  ta.focus({ preventScroll: true });
  ta.setRangeText(text, start, end, "end");
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  workarea.revealEditor(ta, true);
}
(() => {
  const box = $("templateChips");
  if (!box) return;
  for (const k of TEMPLATE_CHIPS)
    box.append(el("button", {
      type: "button", className: "template-chip", title: "Insert {{" + k + "}} at the cursor",
      onclick: () => insertAtCaret($("template"), "{{" + k + "}}"),
    }, "{{" + k + "}}"));
})();
// The Build pane (the sticky preview card): once pinned under the header it may use the whole
// window; at the top of the page it ends above the fold when it can. Below 981 px it is not
// sticky. The preview box takes all the height the rest of the pane leaves, snapped to whole
// lines (n rows of the box's line-height + its border and top band, never half-way through a
// line) and never taller than its text. It keeps at least 12 lines of text while the pane is
// still unpinned (the pane then runs below the fold and the page scrolls to it) and at least 8
// once pinned (the pane then scrolls inside, with its footer kept in view). Lines, not rows: a
// wider font wraps more lines, and the minimum then takes the rows those lines need. The tips
// banner, a notice or a long list of checks never squeeze the box: its height is set here and is
// final. Every length comes from the rendered box (previewMetrics), none from a font's metrics.
const buildPane = document.querySelector("#build .card.pane");
const PREVIEW_MIN_LINES = 12, PREVIEW_MIN_LINES_PINNED = 8;
function sizeBuildPane() {
  if (!buildPane) return;
  const preview = $("preview");
  if ($("build").hidden || window.innerWidth <= 980) {
    buildPane.style.maxHeight = "";
    // The box is CSS-sized here (16 rows at most); it still ends at the end of a whole line.
    if (preview) {
      const m = previewMetrics(preview);
      preview.style.height = !$("build").hidden && textRows(preview, m) > 16 ? wholeLineRows(preview, 16, m) * m.rowH + m.extra + "px" : "";
    }
    updatePreviewCue();
    return;
  }
  const header = document.querySelector("header");
  const pinnedAt = (header ? header.offsetHeight : 0) + 12;
  const top = buildPane.getBoundingClientRect().top;
  const pinned = top <= pinnedAt + 1;
  const limit = Math.max(280, window.innerHeight - Math.max(top, pinnedAt) - 12);
  if (!preview) {
    buildPane.style.maxHeight = limit + "px";
    return;
  }
  // The rest of the pane: every other child with its margins, plus the pane's own padding and
  // border, measured one by one (the box itself may be squeezed or overflowing right now).
  const px = (v) => parseFloat(v) || 0;
  let rest = 0;
  for (const c of buildPane.children) {
    if (c === preview || c.hidden) continue;
    const cs = getComputedStyle(c);
    rest += c.getBoundingClientRect().height + px(cs.marginTop) + px(cs.marginBottom);
  }
  const ps = getComputedStyle(buildPane);
  rest += px(ps.paddingTop) + px(ps.paddingBottom) + px(ps.borderTopWidth) + px(ps.borderBottomWidth);
  // Whole pixels, with 2 px to spare: fractional heights summed could leave the pane a sub-pixel
  // too tall, and the pinned footer would then cover the tails of the "Lines · Bytes" row.
  rest = Math.ceil(rest) + 2;
  const m = previewMetrics(preview);
  // The text's own height in rows (a wrapped line counts as the rows it takes).
  const total = textRows(preview, m);
  const fit = Math.floor((limit - rest - m.extra) / m.rowH);
  const floor = Math.min(total, rowsForLines(preview, pinned ? PREVIEW_MIN_LINES_PINNED : PREVIEW_MIN_LINES, m));
  let lines = Math.min(total, Math.max(fit, floor));
  // One row less when that alone keeps the unpinned pane above the fold, unless a wrapped line
  // in those rows would then leave fewer than 11 whole text lines in view.
  if (!pinned && lines > fit && lines === fit + 1 && lines > 2) {
    const shown = linesInRows(preview, fit, m);
    if (shown >= PREVIEW_MIN_LINES - 1 || shown >= preview.querySelectorAll(".pl").length) lines = fit;
  }
  // Whole lines only (round 12): the box never ends between the rows of a wrapped line, so a
  // line that is shown is shown whole and the cue under the box counts exactly what is seen.
  lines = wholeLineRows(preview, lines, m);
  preview.style.height = lines * m.rowH + m.extra + "px";
  // Unpinned, the pane grows to hold the floor; pinned, it never exceeds the window and ends
  // with its footer (no leftover padding under it when the box took whole lines only).
  const need = rest + lines * m.rowH + m.extra;
  buildPane.style.maxHeight = (pinned ? Math.min(limit, need) : Math.max(limit, need)) + "px";
  updatePreviewCue();
}
// A preview box's line metrics, read from the rendered box: the row height is its computed
// line-height (a fixed length in the stylesheet; for "normal", the shortest line block's
// height), the rows start under the top border and the top band (::before), and the box's
// height is its rows plus `extra` (both borders and the band).
function previewMetrics(pre) {
  const px = (v) => parseFloat(v) || 0;
  const cs = getComputedStyle(pre);
  let rowH = px(cs.lineHeight);
  if (!rowH) {
    const blocks = pre.querySelectorAll(".pl");
    for (let i = 0; i < Math.min(blocks.length, 40); i++) {
      const h = blocks[i].getBoundingClientRect().height;
      if (h > 0 && (!rowH || h < rowH)) rowH = h;
    }
    rowH = rowH || 20;
  }
  const inset = px(cs.borderTopWidth) + px(getComputedStyle(pre, "::before").height);
  return { rowH, inset, extra: inset + px(cs.borderBottomWidth) };
}
// Where row 0 of the text starts with the text at rest (scrolled to the top), in viewport
// pixels: the sizing is the same wherever the box happens to be scrolled.
function rowOrigin(pre, m) {
  return pre.getBoundingClientRect().top + m.inset - pre.scrollTop;
}
// The rows the whole text takes, measured from its last line block.
function textRows(pre, m) {
  const blocks = pre.querySelectorAll(".pl");
  if (!blocks.length) return 1;
  return Math.max(1, Math.round((blocks[blocks.length - 1].getBoundingClientRect().bottom - rowOrigin(pre, m)) / m.rowH));
}
// The rows that hold the first `n` lines whole (a wrapped line counts all its rows).
function rowsForLines(pre, n, m) {
  const blocks = pre.querySelectorAll(".pl");
  if (!blocks.length) return 1;
  const b = blocks[Math.min(n, blocks.length) - 1];
  return Math.max(1, Math.ceil((b.getBoundingClientRect().bottom - rowOrigin(pre, m)) / m.rowH - 0.05));
}
// How many lines are whole within the first `rows` rows.
function linesInRows(pre, rows, m) {
  const edge = rowOrigin(pre, m) + rows * m.rowH + 1;
  let n = 0;
  for (const b of pre.querySelectorAll(".pl")) {
    if (b.getBoundingClientRect().bottom > edge) break;
    n++;
  }
  return n;
}
// The largest row count, at most `rows`, at which the box's bottom edge (with the text at rest)
// falls on a line boundary: a wrapped line is never cut between its rows, so the box shows whole
// lines only and nothing reads as a complete line that is not (round 12).
function wholeLineRows(pre, rows, m) {
  const top0 = rowOrigin(pre, m);
  const edge = top0 + rows * m.rowH;
  for (const b of pre.querySelectorAll(".pl")) {
    const r = b.getBoundingClientRect();
    if (r.top >= edge - 1) break;
    if (r.bottom > edge + 1) return Math.max(2, Math.round((r.top - top0) / m.rowH));
  }
  return rows;
}
// The side panel's box (CSS: a max-height of 20 rows): when the text overflows it, its height is
// set so it ends at the end of a whole line; otherwise it takes its natural height.
function snapSidePreview() {
  const pre = $("swPreview");
  if (!pre || pre.hidden || pre.closest("[hidden]")) return;
  const was = pre.style.height;
  pre.style.height = "";
  let want = "";
  if (pre.scrollHeight > pre.clientHeight + 1) {
    const m = previewMetrics(pre);
    const rows = Math.max(2, Math.floor((pre.getBoundingClientRect().height - m.extra) / m.rowH + 0.01));
    want = wholeLineRows(pre, rows, m) * m.rowH + m.extra + "px";
  }
  if (want !== was || pre.style.height !== want) pre.style.height = want;
}
// "Showing lines 1–20 of 76 · scroll for more" under the box while it scrolls; nothing when it all
// fits. Measured from the line blocks that are inside the box now, so it is never a guess: a
// ResizeObserver on the box runs it again whenever the box changes size for any reason.
function updatePreviewCue(preArg, cueArg) {
  // Called from a scroll or resize event too: an Event argument means the Build preview.
  const pre = preArg instanceof Element ? preArg : $("preview");
  const cue = cueArg instanceof Element ? cueArg : pre === $("preview") ? $("previewCue") : null;
  if (!pre || !cue) return;
  const range = pre.hidden || pre.closest("[hidden]") ? null : visiblePreviewLines(pre);
  if (!range) {
    cue.textContent = "";
    return;
  }
  cue.textContent = "Showing lines " + range.first + "–" + range.last + " of " + range.total +
    (range.last < range.total ? " · scroll for more" : "");
}
// The first and last line blocks that are wholly inside the box (one rule for both ends,
// operator round 6: a line cut by the edge is not shown), or null when the whole text fits. A
// long line wraps, so this is measured, not counted.
function visiblePreviewLines(pre) {
  const blocks = pre.querySelectorAll(".pl");
  const total = blocks.length;
  if (!total || pre.scrollHeight <= pre.clientHeight + 1) return null;
  const box = pre.getBoundingClientRect();
  // The box's inner edges are its borders (the top inset scrolls with the text, so a line shown
  // there counts); a pixel of slack at each edge for fractional layout.
  const top = box.top, bottom = box.top + pre.clientHeight + 2;
  let first = 0, last = 0;
  blocks.forEach((b, i) => {
    const r = b.getBoundingClientRect();
    if (r.top >= top && r.bottom <= bottom) {
      if (!first) first = i + 1;
      last = i + 1;
    }
  });
  if (!first) {
    const lh = parseFloat(getComputedStyle(pre).lineHeight) || 20;
    first = last = Math.min(total, Math.floor(pre.scrollTop / lh) + 1);
  }
  return { first, last, total };
}
if ($("preview")) $("preview").addEventListener("scroll", updatePreviewCue, { passive: true });
if ($("swPreview")) $("swPreview").addEventListener("scroll", () => updatePreviewCue($("swPreview"), $("swPreviewCue")), { passive: true });
window.addEventListener("scroll", sizeBuildPane, { passive: true });
window.addEventListener("resize", sizeBuildPane);
if (buildPane && typeof ResizeObserver === "function") {
  // The pane's top moves when the tips banner or a notice above it changes: size it again.
  const ro = new ResizeObserver(() => requestAnimationFrame(sizeBuildPane));
  ro.observe(buildPane.parentElement);
  const onboard = $("onboarding");
  if (onboard) ro.observe(onboard);
  // The checks above the box and the gate under it change height with the findings.
  for (const id of ["checks", "exportWhy"]) if ($(id)) ro.observe($(id));
  // The cue follows the box itself, whatever changed its size.
  if ($("preview")) new ResizeObserver(() => requestAnimationFrame(updatePreviewCue)).observe($("preview"));
  if ($("swPreview")) new ResizeObserver(() => requestAnimationFrame(() => { snapSidePreview(); updatePreviewCue($("swPreview"), $("swPreviewCue")); })).observe($("swPreview"));
}
// Theme picker (header).
$("themeSelect").onchange = () => {
  const v = $("themeSelect").value;
  try {
    if (v === "auto") localStorage.removeItem(CONFIG.THEME_KEY);
    else localStorage.setItem(CONFIG.THEME_KEY, v);
  } catch (e) {}
  applyTheme(v);
};
// Transliteration helper: values and descriptions now; template / roles / sources as an editor draft.
$("fixAscii").onclick = () => {
  const r = current();
  const changedValues = [];
  for (const k of Object.keys(r.values || {})) {
    const t = transliterateAscii(r.values[k]);
    if (t !== r.values[k]) {
      r.values[k] = t.trim();
      changedValues.push(k);
    }
  }
  let changedPorts = 0;
  for (const p of r.ports || []) {
    const t = transliterateAscii(p.description || "");
    if (t !== (p.description || "")) {
      p.description = t;
      changedPorts++;
    }
  }
  const tpl = transliterateAscii(r.template);
  const roles = {};
  for (const k of ROLE_NAMES) roles[k] = transliterateAscii(r.roles[k]);
  const src = transliterateAscii(mgmtSourcesText(r));
  const editorNeeds = tpl !== r.template || ROLE_NAMES.some((k) => roles[k] !== r.roles[k]) || src !== mgmtSourcesText(r);
  if (changedValues.length || changedPorts) {
    touch();
    renderAll();
  }
  // The panel with this button hides once the values are clean: focus goes to the first field
  // that was fixed (or, when the template was loaded into the editor, to the template there).
  let focusTo = changedValues.length ? $("value_" + changedValues[0]) : null;
  let msg = "Transliterated " + (changedValues.length ? "values " + changedValues.join(", ") : "no values") + (changedPorts ? " and " + changedPorts + " port description(s)" : "") + ".";
  if (editorNeeds) {
    if (editorPending) msg += " The recipe editor holds an unapplied draft; Apply or Discard it, then run this again for the template.";
    else {
      tab(true);
      $("template").value = tpl;
      const ids = { access: "roleAccess", trunk: "roleTrunk", unused: "roleUnused", routed: "roleRouted" };
      for (const k of ROLE_NAMES) $(ids[k]).value = roles[k];
      $("mgmtSources").value = src;
      editorPending = true;
      updateDiscardButton();
      touch();
      renderPreview();
      focusTo = $("template");
      msg += " A transliterated template, role templates and source block are loaded in the recipe editor — review them and click Apply recipe changes.";
    }
  } else if (!changedValues.length && !changedPorts) msg += " No translatable characters found; the reported character must be edited by hand.";
  message(msg);
  if (canFocus(focusTo)) {
    focusTo.focus({ preventScroll: true });
    focusTo.scrollIntoView({ block: "nearest" });
  }
};
// Interface list from pasted show output (recipe editor).
$("useIfaceBrief").onclick = () => {
  const parsed = parseInterfaceBrief($("ifaceBriefPaste").value);
  if (!parsed.names.length) {
    message("No physical Ethernet interface names found in the pasted text.");
    return;
  }
  if (parsed.names.length > MAX_INTERFACES) {
    message("Found " + parsed.names.length + " interfaces; the limit is " + MAX_INTERFACES + ".");
    return;
  }
  $("interfaces").value = parsed.names.join("\n");
  $("interfaces").dataset.portSource = "paste";
  if ($("skuPreset").value) $("interfaces").dataset.portReference = $("skuPreset").value;
  $("skuPreset").value = "";
  updateDeleteSkuPresetButton();
  editorPending = true;
  touch();
  updateDiscardButton();
  renderPreview();
  message(
    "Interface list filled with " + parsed.names.length + " port" + (parsed.names.length === 1 ? "" : "s") + " from the pasted output" +
      (parsed.skipped.length ? "; skipped " + parsed.skipped.length + ": " + parsed.skipped.slice(0, 6).join(", ") + (parsed.skipped.length > 6 ? ", …" : "") : "") +
      ". Click Apply recipe changes to keep it.",
  );
};
// File-name part for a recipe's CSV downloads.
function csvFileStem(r) {
  return String(r.name || "recipe").replace(/[^A-Za-z0-9_-]+/g, "_").slice(0, 60);
}
// A byte-order mark makes Excel read the file as UTF-8; SwitchCard ignores it when loading.
function downloadCsv(text, name) {
  download(new Blob(["\uFEFF" + text.replace(/\n/g, "\r\n")], { type: "text/csv;charset=utf-8" }), name);
}
$("newSwitch").onclick = () => newSwitch();
$("applyBulkVlan").onclick = () => portTools.bulk("vlan");
$("applyBulkRole").onclick = () => portTools.bulk("role");
// Keep the table, strip and master checkbox in sync after a render.
function recheckPorts(names) {
  portTools.select(names);
}
// Port CSV on the page: copy the table out, load a file, apply all rows or none.
$("portCsvFromTable").onclick = async () => {
  const r = current();
  const text = portTableCsv(csvRecipeCopy(r));
  const existing = $("portCsv").value.trim();
  if (
    existing &&
    existing !== text.trim() &&
    !(await confirmDialog("Replace the port CSV text?", "Replace the text in the port CSV box with the current port table?", { ok: "Replace" }))
  ) {
    message("Kept the port CSV text.");
    return;
  }
  csvBuildSource.set(text, "Shared table");
  message("Port table copied into the CSV box. Edit it here or in a spreadsheet, then Apply to ports.");
};
// One revision-checked CSV reader. The port review validates changes across the fleet.
$("applyPortCsv").onclick = () => {
  if (csvBuildReady(current())) return portTools.csv($("portCsv").value);
};

$("dismissOnboarding").onclick = () => {
  $("onboarding").hidden = true;
  // The button just hid itself: focus moves on to step 1 (the recipe picker), never to <body>.
  if (canFocus($("recipe"))) $("recipe").focus({ preventScroll: true });
  // Storage may be blocked (file:// policies, private mode): never throw here.
  try {
    localStorage.setItem(ONBOARD_KEY, "1");
  } catch (e) {
    message("Tip hidden for this session (browser storage is unavailable, so it may show again).");
  }
};
$("skuPreset").onchange = () => {
  const key = $("skuPreset").value;
  updateDeleteSkuPresetButton();
  const names = resolveSkuPreset(key);
  if (!key || !names) return;
  $("interfaces").dataset.portSource = "preset";
  $("interfaces").value = names.join("\n");
  editorPending = true;
  touch();
  updateDiscardButton();
  renderPreview();
  message(
    "Preset filled the interface list. Click Apply recipe changes to keep it. Always confirm with show ip interface brief on the device.",
  );
};
$("saveSkuPreset").onclick = () => {
  const name = sanitizeSingleLine($("customSkuName").value || "").text.trim();
  $("customSkuName").value = name;
  const names = lines($("interfaces").value);
  if (!name) {
    message("Enter a name for the SKU preset.");
    return;
  }
  if (name.length > CONFIG.MAX_PRESET_NAME_CHARS || singleLineBad(name)) {
    message(
      "Preset name must be at most " + CONFIG.MAX_PRESET_NAME_CHARS + " characters with no control characters.",
    );
    return;
  }
  if (!names.length) {
    message("Add at least one interface name before saving a preset.");
    return;
  }
  if (
    new Set(names.map((x) => x.toLowerCase())).size !== names.length ||
    names.some((x) => !/^[A-Za-z][A-Za-z0-9/.:_-]*$/.test(x))
  ) {
    message("Interface names must be unique, start with a letter and contain no spaces or commands.");
    return;
  }
  // Own-property check, so names like "toString" are not mistaken for built-in presets.
  if (Object.hasOwn(SKU_PRESETS, name)) {
    message("That name matches a built-in SKU. Choose a different preset name.");
    return;
  }
  const next = cloneCustomSkuPresets(customSkuPresets);
  next[name] = names;
  setCustomSkuPresets(next);
  $("customSkuName").value = "";
  $("skuPreset").value = "custom:" + name;
  $("interfaces").dataset.portSource = "preset";
  editorPending = true;
  updateDiscardButton();
  renderPreview();
  updateDeleteSkuPresetButton();
  message('Saved custom SKU preset "' + name + '". Click Apply recipe changes to keep the list on this recipe.');
};
$("deleteSkuPreset").onclick = async () => {
  const key = $("skuPreset").value;
  if (!key.startsWith("custom:")) return;
  const name = key.slice(7);
  if (!Object.hasOwn(customSkuPresets, name)) return;
  if (!(await confirmDialog("Delete custom SKU preset?", 'Delete custom SKU preset "' + name + '"?', { ok: "Delete", danger: true }))) return;
  const next = cloneCustomSkuPresets(customSkuPresets);
  delete next[name];
  setCustomSkuPresets(next);
  $("skuPreset").value = "";
  updateDeleteSkuPresetButton();
  message('Deleted custom SKU preset "' + name + '".');
};
for (const id of ["recipe", "editRecipe", "swRecipe", "cdRecipe"])
  $(id).onchange = () => {
    if (editorPending) {
      $(id).value = active;
      message("Apply your recipe changes before switching recipes.");
      return;
    }
    // Picking the recipe that is already active changes nothing, so it does not mark the
    // workspace as unsaved (a false "You have unsaved changes" on the next Open).
    if ($(id).value === active) return;
    active = $(id).value;
    touch();
    renderAll();
    loadEditor();
  };
$("applyRecipe").onclick = async () => {
  try {
    await applyRecipe();
  } catch (e) {
    message(e.message);
  }
};
$("duplicate").onclick = () => duplicateRecipe();
$("deleteRecipe").onclick = async () => {
  if (editorPending) {
    message("Apply or discard your recipe changes before deleting.");
    return;
  }
  if (recipes.length <= 1) {
    message("Cannot delete the last recipe.");
    return;
  }
  const nsw = (current().switches || []).length;
  if (
    !(await confirmDialog(
      "Delete this recipe?",
      'Delete recipe "' +
        current().name +
        '"' +
        (nsw ? " and its " + nsw + " switch" + (nsw === 1 ? "" : "es") : "") +
        "? This cannot be undone in the browser (Save project first if you need a backup).",
      { ok: "Delete recipe", danger: true },
    ))
  ) {
    message("Delete cancelled; the recipe is kept.");
    return;
  }
  const deleted = active;
  recipes = recipes.filter((r) => r.id !== deleted);
  active = recipes[0].id;
  editorPending = false;
  touch();
  renderAll();
  loadEditor();
  updateDiscardButton();
  message("Recipe deleted.");
};
$("discardDraft").onclick = async () => {
  if (!editorPending) {
    message("No unapplied draft to discard.");
    return;
  }
  if (!(await confirmDialog("Discard the draft?", "Discard unapplied draft and reload the applied recipe?", { ok: "Discard", danger: true }))) {
    message("Discard cancelled; the draft is kept.");
    return;
  }
  editorPending = false;
  loadEditor();
  autosave();
  updateDiscardButton();
  renderPreview();
  message("Unapplied draft discarded. Editor reloaded from the applied recipe.");
  // This button hides itself: focus goes to Apply recipe changes beside it (the bar stays in view).
  if (focusLost() || document.activeElement === $("discardDraft")) {
    const b = $("applyRecipe");
    if (canFocus(b)) b.focus({ preventScroll: true });
  }
};
async function copyText(text) {
  if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch (e) {
      /* fall through to textarea */
    }
  }
  const ta = document.createElement("textarea");
  ta.value = text;
  ta.setAttribute("readonly", "");
  ta.style.position = "fixed";
  ta.style.left = "-9999px";
  document.body.appendChild(ta);
  ta.select();
  let ok = false;
  try {
    ok = document.execCommand("copy");
  } catch (e) {
    ok = false;
  }
  document.body.removeChild(ta);
  return ok;
}
$("copyPreview").onclick = () =>
  run(async () => {
    const g = generate(current());
    if (g.errors.length) throw Error("Fix validation errors before copying.");
    const ok = await copyText(g.text);
    if (ok) message("Configuration preview copied to clipboard.");
    else
      message(
        "Could not copy — clipboard may be restricted on this file:// page. Use Save text only instead.",
      );
  });
// Clear removes EVERY SwitchCard key (current + legacy autosave, all
// backups, presets, onboarding/pin flags), then marks legacy autosave as handled.
function switchcardStorageKeys() {
  const out = [];
  for (let i = 0; i < localStorage.length; i++) {
    const k = localStorage.key(i);
    if (k && k.startsWith(CONFIG.STORAGE_PREFIX)) out.push(k);
  }
  return out.sort();
}
function switchcardStorageSnapshot() {
  return new Map(switchcardStorageKeys().map((k) => [k, localStorage.getItem(k)]));
}
function clearAllSwitchcardStorage(snapshot) {
  const latest = switchcardStorageSnapshot();
  if (latest.size !== snapshot.size || [...snapshot].some(([k, v]) => latest.get(k) !== v))
    throw Error("Browser data changed while the question was open. Nothing was cleared. Review the new copies first.");
  for (const k of snapshot.keys()) localStorage.removeItem(k);
  localStorage.setItem(CONFIG.LEGACY_AUTOSAVE_READ_KEY, "1");
}
$("clearAutosave").onclick = async () => {
  // Include our pending edit in the count and compare the exact bytes of every
  // key, including settings and legacy storage, after the user answers.
  if (autosaveTimer && !autosavePaused) autosave();
  if (!browserCopyUnchanged()) return message("Browser data could not be verified. Save a separate copy and reload before clearing.");
  let snapshot, nb, unreadable = false;
  try {
    snapshot = switchcardStorageSnapshot();
    const read = (key) => snapshot.get(key) ?? null;
    nb = legacyBackupEntries(read).length;
    // Count exactly the recoverable copies offered by the selector, including
    // any unflushed edit carried in an interrupted restore journal.
    try { nb += loadAutosaveBackups(false, read).length; }
    catch { unreadable = true; }
  } catch {
    return message("Cannot read all SwitchCard storage. Nothing was cleared.");
  }
  if (!await confirmDialog(
    "Clear browser data?",
    "Clear ALL SwitchCard data stored in this browser?\n\n" +
      "Removes " + snapshot.size + " item(s): current and older autosaves, " + nb + " autosave backup(s) including legacy copies, custom SKU presets, theme and tips/pin settings." +
      (unreadable ? " This also deletes an unreadable backup list." : "") +
      (nb ? "\n\nCancel and use Download autosave backup first if you may need a backup." : "") +
      "\n\nIn-memory work stays until you reload.",
    { ok: "Clear", danger: true },
  )) return message("Clear cancelled; nothing was removed.");
  if (!browserCopyUnchanged()) return message("Browser data changed. Nothing was cleared. Review the new browser copy first.");
  try {
    clearAllSwitchcardStorage(snapshot);
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    if (protectBrowserWorkspace) dirty = true;
    browserHead = presetHead = null;
    storageGuard = "";
    autosaveUnavailable = autosavePaused = false;
    showStorageGuard();
    setAutosaveHint("");
    refreshBackupButtons();
    message("Browser storage cleared. Removed " + snapshot.size + " SwitchCard item(s). In-memory work stays until reload. " +
      (sessionOnly ? "Session only remains on." : "The next edit starts a new autosave."));
  } catch (e) {
    browserCopyUnchanged();
    message("Could not clear browser autosave: " + (e && e.message ? e.message : e));
  }
};
$("backupSlot").onchange = () => refreshBackupButtons();
$("restoreBackup").onclick = () => restoreSelectedBackup();
$("downloadBackup").onclick = () => {
  const slot = selectedBackupSlot();
  const b = readAutosaveBackup(slot);
  if (!backupSelectionMatches(slot, b)) return message("The backup list changed. Select the backup again.");
  download(
    new Blob([b.raw], { type: "application/json" }),
    "switchcard-autosave-backup" + (slot ? "-" + (slot + 1) : "") + ".json",
  );
  message("Autosave backup downloaded. It can be opened with Open project (the autosave wrapper is accepted).");
};
// Listen for a competing writer or removal. A synchronous read before each write
// also protects a tab whose storage notification has not yet run.
window.addEventListener("storage", (e) => {
  if (e.key === AUTOSAVE_KEY || e.key === null) browserCopyUnchanged();
  if (e.key === null || backupStorageKeys.includes(e.key)) refreshBackupButtons();
});
$("folderInput").onchange = () =>
  run(async () => {
    const model = $("baseModel").value,
      rawVersion = $("baseVersion").value,
      version = sanitizeSingleLine(rawVersion).text.trim();
    // Taken and cleared first, so picking the same folder again after a refusal fires change again.
    const selected = [...$("folderInput").files];
    $("folderInput").value = "";
    $("baseVersion").value = version;
    if (!version)
      throw Error("Enter a firmware / baseline label first, then select the folder again.");
    if (version.length > 600) throw Error("Use a firmware label of up to 600 characters and choose the folder again.");
    if (!selected.length) return;
    // webkitRelativePath is "FolderName/rel/path"; slice(1) drops the outer folder name
    const files = selected.map((f) => ({
      path: f.webkitRelativePath.split("/").slice(1).join("/"),
      blob: f,
    }));
    checkFiles(files);
    assertBaselineComplete(files, "Baseline folder");
    // Fingerprint every file (hashes only, never bytes) and compare with the project's record.
    const fingerprint = await fingerprintFiles(files, "Fingerprinting baseline");
    const compare = baselineExpected && baselineExpected.fingerprint ? compareFingerprints(baselineExpected.fingerprint, fingerprint) : null;
    baseline = { model, version, files, fingerprint, compare };
    touch();
    renderBaseline();
    // The fingerprint covers the files only; say so when the model or label differs from the record.
    const recordDiffers = baselineExpected && (baselineExpected.model !== model || baselineExpected.version !== version)
      ? " Note: the project recorded " + baselineExpected.model + " / " + baselineExpected.version + "; this baseline is loaded as " + model + " / " + version + "."
      : "";
    const nonAscii = files.filter((f) => /[^\x20-\x7e]/.test(f.path)).length;
    message(
      "Baseline loaded. Verify its file list and model; automatic firmware identification is not included." +
        (compare
          ? compare.same
            ? " Fingerprint matches the project's recorded baseline."
            : " WARNING: fingerprint " + compare.summary + (compare.changed.length ? "; changed: " + compare.changed.slice(0, 5).join(", ") : "") + ". Use the recorded folder or choose Use as reference after comparing the inventory."
          : " Fingerprint recorded (" + fingerprint.digest.slice(0, 12) + "…); Save project keeps it.") +
        recordDiffers +
        (version !== rawVersion ? " Cleaned baseline label; updated value is shown in the editor." : "") +
        (nonAscii
          ? " Note: " + nonAscii + " file name(s) contain non-ASCII characters; the ZIP marks them as UTF-8 but some extractors may still show them incorrectly."
          : ""),
    );
    $("folderInput").value = "";
  });
// Save text only: the same gates as before (draft, example recipe, input errors, team policy; no
// baseline needed), then the same write dialog as every card export (operator round 5): bound
// values, SHA-256, the baseline fingerprint verdict and the review tick before any download.
$("downloadConfig").onclick = () =>
  run(async () => {
    if (editorPending) {
      message("Apply recipe changes or Discard unapplied draft first.");
      return;
    }
    const r = current();
    if (r.example) {
      message(EXAMPLE_TEXT_BLOCKED);
      return;
    }
    const g = generate(r);
    if (g.errors.length) return;
    if (policyDraft !== null) throw Error(pendingRuleReason());
    const policyHits = policyViolations(g.text, teamPolicies);
    if (policyHits.length) {
      message("Team policy blocks this text: " + policyHits[0]);
      return;
    }
    if (
      !(await writeDialog({
        title: "Save text only?",
        summary: exportConfirmSummary(r, g, { textOnly: true }),
        primary: "Download text",
        warning: baselineDiffersWarning(),
      }))
    ) {
      message("Save text only cancelled.");
      return;
    }
    download(new Blob([g.text], { type: "text/plain;charset=utf-8" }), "editcontent.txt");
    recordExport(r, buildTarget(r, g).host, g.text);
    touchAndAutosaveNow();
    message(
      "Text download requested as editcontent.txt (" +
        previewSizeLabel(g.text) +
        "). A browser may append a number if that filename already exists in Downloads.",
    );
  });

function assertExportReady() {
  const r = current();
  // Single generate() result used for preview identity and ZIP root editcontent.txt
  const g = generate(r);
  const b = blockers(r, g);
  if (editorPending)
    throw Error("Apply recipe changes or Discard unapplied draft first.");
  if (g.errors.length || b.length)
    throw Error("Complete the checks first.");
  return { r, g };
}
function buildCardFiles(g) {
  // Preview ≡ ZIP: g.text is the same string shown in Configuration preview
  const files = baseline.files.filter((f) => f.path.toLowerCase() !== "editcontent.txt");
  files.push({ path: "editcontent.txt", blob: new Blob([g.text], { type: "text/plain" }) });
  return files;
}

$("downloadCard").onclick = () =>
  run(async () => {
    const { r, g } = assertExportReady();
    await ensureCardFingerprint();
    if (
      !(await writeDialog({
        title: "Export SD-card ZIP?",
        summary: exportConfirmSummary(r, g),
        primary: "Download ZIP",
        warning: reviewWarnings().join("\n"),
      }))
    ) {
      message("SD-card ZIP export cancelled.");
      return;
    }
    const files = buildCardFiles(g);
    const out = await zip(files, new Date());
    download(
      out,
      exportHostnameForFile(r) +
        "-switchcard-" +
        RELEASE +
        "-sdcard.zip",
    );
    // Remember this text per hostname so the next build of the same switch shows a diff.
    recordExport(r, buildTarget(r, g).host, g.text);
    rememberCard(r, buildTarget(r, g), crypto.randomUUID());
    touchAndAutosaveNow();
    message(
      "SD-card ZIP requested. Check the ZIP in Cards (" +
        previewSizeLabel(g.text) +
        ", editcontent.txt SHA-256 " +
        sha256Hex(g.text).slice(0, 16) +
        "…). Extract ZIP contents to the card ROOT (editcontent.txt beside the baseline files — not inside an extra folder).",
    );
  });
$("saveProject").onclick = async () => {
  try {
    if (editorPending) {
      if (
        !(await confirmDialog(
          "Save without the draft?",
          "The unapplied recipe draft is NOT included in Save project (applied recipes only). Continue download anyway?",
          { ok: "Save without the draft" },
        ))
      ) {
        message("Save project cancelled — Apply or Discard the draft first to include those edits.");
        return;
      }
    }
    // Use the same compact UTF-8 representation checked before accepting an import.
    const json = assertProjectSaveSize(project());
    download(
      new Blob([json], { type: "application/json" }),
      "switchcard-project-" + RELEASE + "-" + formatExportAt(new Date().toISOString()).slice(0, 10) + ".json",
    );
    if (autosave()) dirty = false;
    if (baseline) {
      lastProjectCopy = baseline.fingerprint && baseline.fingerprint.digest || "";
      renderBaselineHealth();
    }
    message(
      "Project JSON download requested. Check Downloads before closing. Reload the firmware folder next session." +
        (baseline && baseline.fingerprint ? " The loaded baseline's fingerprint is recorded, so a different folder is flagged next time." : ""),
    );
  } catch (e) {
    message(e.message || String(e));
  }
};
$("saveProjectDraft").onclick = () => $("saveProject").onclick();
$("projectInput").onchange = () =>
  run(async () => {
    const f = $("projectInput").files[0];
    if (!f) return;
    try {
      if (f.size > MAX_PROJECT_BYTES) throw Error("Project file is too large.");
      if (!(await confirmReplaceUnsavedWork("project"))) {
        message("Open project cancelled — current workspace kept.");
        return;
      }
      let parsed;
      try {
        parsed = JSON.parse(await f.text());
      } catch (e) {
        if (e instanceof SyntaxError) throw Error("Project JSON is invalid.");
        throw e;
      }
      // Accept an autosave / autosave-backup download too (project inside a wrapper)
      const restoredFile = parseWorkspaceFile(parsed);
      const notes = await acceptProject(restoredFile.p, null, restoredFile);
      let msg =
        "Project opened. Reload its baseline folder or open a team package to include firmware.";
      if (restoredFile.draft) {
        msg += " Unapplied recipe draft restored into the editor; Apply or Discard before export.";
        // The view changed to Manage, so the Open project control that had focus is out of sight.
        focusDraftStart();
      }
      if (restoredFile.preservedAutosaveRaw) msg += " Earlier stored autosave bytes remain included as preservedAutosaveRaw in the imported wrapper and this workspace.";
      msg += parkedDraftNote(restoredFile);
      if (notes && notes.length) msg += " Migration notes: " + notes.join(" ");
      message(msg);
    } finally {
      $("projectInput").value = "";
    }
  });
$("savePackage").onclick = () =>
  run(async () => {
    if (editorPending)
      throw Error("Apply recipe changes or Discard unapplied draft first.");
    if (!baseline) throw Error("Load a baseline first.");
    if (policyDraft !== null) throw Error(pendingRuleReason());
    assertBaselineComplete(baseline.files, "Team package baseline");
    const manifestJson = assertProjectSaveSize(teamProjectPayload());
    const files = [
      { path: "_switchcard.json", blob: new Blob([manifestJson]) },
      ...baseline.files.map((f) => ({ path: "baseline/" + f.path, blob: f.blob })),
    ];
    download(await zip(files), "switchcard-team-package.zip");
    if (autosave()) dirty = false;
    message(
      "Team package download requested. Check Downloads before closing. Share it privately. Never publish packages with firmware or secrets.",
    );
  });
$("packageInput").onchange = () =>
  run(async () => {
    const f = $("packageInput").files[0];
    if (!f) return;
    try {
      if (!(await confirmReplaceUnsavedWork("team package"))) {
        message("Open team package cancelled — current workspace kept.");
        return;
      }
      const files = await unzip(f),
        manifest = files.find((f) => f.path === "_switchcard.json");
      if (!manifest || manifest.blob.size > MAX_PROJECT_BYTES)
        throw Error("Package manifest is missing or too large.");
      let parsed;
      try {
        parsed = JSON.parse(await manifest.blob.text());
      } catch (e) {
        if (e instanceof SyntaxError) throw Error("Project JSON is invalid.");
        throw e;
      }
      const supplied = parsed?.baseline?.fingerprint !== undefined;
      const p = validateProject(parsed);
      if (!p.baseline) throw Error("Package baseline metadata is missing.");
      if (!p.baseline.fingerprint && (supplied || p.version >= 5))
        throw Error("Package fingerprint is missing, malformed or inconsistent with its inventory. Recreate the package from the original files.");
      if (!p.baseline.fingerprint && !(await confirmDialog("Open an unverified legacy package?",
        "This older package has no fingerprint to compare with its files. Open only if you can check the baseline independently.",
        { ok: "Open unverified" }))) return message("Package import cancelled. Workspace kept.");
      if (files.some((f) => f.path !== "_switchcard.json" && !f.path.startsWith("baseline/")))
        throw Error("Unexpected package contents.");
      const baseFiles = files
        .filter((f) => f.path.startsWith("baseline/"))
        .map((f) => ({ path: f.path.slice(9), blob: f.blob }));
      checkFiles(baseFiles);
      assertBaselineComplete(baseFiles, "Team package baseline");
      const fingerprint = await fingerprintFiles(baseFiles, "Checking package files");
      if (p.baseline.fingerprint && !compareFingerprints(p.baseline.fingerprint, fingerprint).same)
        throw Error(
          "The package's baseline files do not match the fingerprint in its manifest (" + p.baseline.fingerprint.fileCount + " files recorded, " + fingerprint.fileCount + " found). It was altered after Save team package; rebuild it from the original workspace.",
        );
      const notes = await acceptProject(p, { ...p.baseline, files: baseFiles, fingerprint });
      let msg = "Team package opened. " + (p.baseline.fingerprint ? "Baseline file hashes match the package manifest." : "No prior fingerprint was available for comparison.") + " Check media compatibility before deployment.";
      if (notes && notes.length) msg += " Migration notes: " + notes.join(" ");
      message(msg);
    } finally {
      $("packageInput").value = "";
    }
  });
for (const id of [
  "recipeName",
  "recipeModel",
  "firmwareRule",
  "template",
  "interfaces",
  "roleAccess",
  "roleTrunk",
  "roleUnused",
  "roleRouted",
  "mgmtInterface",
  "mgmtSources",
  "exampleFlag",
  "optProvenance",
  "optDefaultInterface",
  // "skuPreset" is not in this list: its onchange handles real presets, and "Custom (keep current)"
  // is a no-op and must not create a pending draft.
])
  $(id).addEventListener("input", () => {
    editorPending = true;
    touch();
    updateDiscardButton();
    renderPreview(); // refresh export reasons and button states
  });
window.addEventListener("beforeunload", (e) => {
  if (!reloadingCopy && (dirty || editorPending)) {
    e.preventDefault();
    e.returnValue = "";
  }
});
// An edit made within the autosave debounce of a reload or close is written on the way out
// (synchronously, to localStorage); nothing is written while autosave is paused (boot dialog,
// an open Ports dialog), which keeps those cases as they are.
window.addEventListener("pagehide", () => {
  if (restorePendingEdit && !storageGuard && !sessionOnly) {
    // A backup question has not committed anything yet. Keep the pre-dialog edit.
    autosavePaused = false;
    try { autosave(); } finally { autosavePaused = true; }
  } else if (autosaveTimer && !autosavePaused) autosave();
});
function restorePendingDraft(draft) {
  active = draft.recipeId;
  renderAll();
  loadEditor();
  editorPending = true;
  restoreDraftFields(draft);
  $("editRecipe").value = active;
  tab(true);
  renderPreview();
}
// A restored draft lands in Manage and the status line says "click Apply recipe changes": focus
// starts on that button, in the bar pinned at the window's bottom, so it is visible at any scroll
// position (operator round 5: the focus fell to the page after Open project, and a reload with a
// draft focused the heading off screen). Nothing is applied until Enter is pressed.
function focusDraftStart() {
  const b = $("applyRecipe");
  if (!b || b.closest("[hidden]")) return false;
  // Inside run() (Open project) the controls are disabled until the run ends: focus then.
  if (busy) {
    focusAfterRun(b);
    return true;
  }
  if (!canFocus(b)) return false;
  b.focus({ preventScroll: true });
  if (b.scrollIntoView) b.scrollIntoView({ block: "nearest" });
  return true;
}
function applyRestoredResult(restored, source) {
  const meta = restored.meta || {};
  const from =
    " (" + source + " saved by v" + (meta.release || "?") + ", " + formatSavedAt(meta.savedAt) +
    (restored.key && restored.key !== AUTOSAVE_KEY ? "; one-time import from " + restored.key : "") +
    ")";
  if (restored.draft) {
    restorePendingDraft(restored.draft);
    setAutosaveHint("draft");
    updateDiscardButton();
    let msg =
      "Unapplied recipe draft restored" + from + " — click Apply recipe changes to keep it, or Discard unapplied draft.";
    if (restored.migrationNotes && restored.migrationNotes.length)
      msg += " Migration notes: " + restored.migrationNotes.join(" ");
    message(msg);
  } else {
    setAutosaveHint("workspace");
    let msg =
      "Restored your last saved workspace from this browser" + from + ". Baseline files were not stored — reload the sync folder if needed.";
    msg += parkedDraftNote(restored);
    if (restored.migrationNotes && restored.migrationNotes.length)
      msg += " Migration notes: " + restored.migrationNotes.join(" ");
    message(msg);
  }
}
