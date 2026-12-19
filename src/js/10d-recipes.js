// --- Optional recipe workbench and line tracing (SC-04, SC-17, SC-32, SC-33, SC-38) ---
// Trace only a requested preview, never the entire fleet. Each output line carries its
// originating template line(s) and the fields that actually supplied the substitutions.
// Expand blocks by position, so identical commands, inline blocks and repeated tokens work.
function recipeSourceTrace(r, dkeys, row) {
  const cells = switchPortCells(r, row);
  const field = (key) => ({
    kind: "field", key, owner: row && row.values && row.values[key] ? "override" : "shared",
  });
  const port = (name, attr) => ({
    kind: "port", name, attr,
    owner: cells.some((c) => c.name === name && c.attr === attr) ? "override" : "shared",
  });
  const iface = (name) => ({ kind: "interfaces", name, line: r.interfaces.indexOf(name) + 1 });
  const output = [[]], ports = [], sources = [[]];
  let roleLines;
  function collect(target, origin, blocks) {
    return (piece, line, key) => {
      const parts = piece.split("\n");
      const block = blocks && blocks[key];
      for (let i = 0; i < parts.length; i++) {
        if (i) target.push([]);
        const refs = target[target.length - 1];
        refs.push({ ...origin, line: key ? line : line + i });
        if (origin.role) refs.push(port(origin.name, "role"));
        if (block) {
          for (const ref of block[i] || []) refs.push(ref);
        } else if (key === "MGMT_INTERFACE") {
          refs.push(field(mgmtImpliedKey(r)), { kind: "option", id: "mgmtInterface" });
        } else if (origin.role && key === "INTERFACE") refs.push(iface(origin.name));
        else if (origin.role && RECIPE_PORT_ATTR[key]) refs.push(port(origin.name, RECIPE_PORT_ATTR[key]));
        else if (key && dkeys.includes(key)) refs.push(field(key));
      }
    };
  }
  // A vlan command may have several contributors. The "!" separator belongs to
  // the template, not to a particular VLAN field.
  function vlanLines(ids) {
    const byId = new Map(ids.map((id) => [id, []]));
    const management = String(r.values?.MGMT_VLAN || "").trim();
    if (dkeys.includes("MGMT_VLAN") && vlan(management)) byId.get(+management)?.push(field("MGMT_VLAN"));
    for (const p of r.ports || []) {
      if (!switchOverrideIface(p.name, r.interfaces)) continue;
      const list = p.role === "trunk" && !hasVlanControlChars(p.vlan) ? parseVlanList(p.vlan) :
        p.role === "access" && vlan(p.vlan.trim()) ? [+p.vlan] : [];
      for (const id of new Set(list)) byId.get(id)?.push(port(p.name, "vlan"), port(p.name, "role"));
    }
    return ids.flatMap((id) => [byId.get(id), []]);
  }
  return {
    role(p) {
      roleLines = [[]];
      return collect(roleLines, { kind: "role", name: p.name, role: p.role });
    },
    trunk(p, stanza, lines) {
      const i = stanza.split("\n").findIndex((line) => line.trim() === "switchport mode trunk");
      if (i < 0) return;
      const extra = lines.map(() => [port(p.name, "trunkSettings"), port(p.name, "role")]);
      roleLines.splice(i + 1, 0, ...extra);
    },
    omit(i) { roleLines[i] = null; },
    port(p, stanza) {
      const rows = roleLines.filter(Boolean);
      if (r.defaultInterface === true) rows.unshift([{ kind: "option", id: "optDefaultInterface" }, iface(p.name)]);
      for (let i = 0, n = stanza.split("\n").length; i < n; i++) ports.push(rows[i] || []);
    },
    sources: collect(sources, { kind: "sources" }),
    template(ids) {
      return collect(output, { kind: "template" }, { PORTS: ports, MGMT_SOURCES: sources, VLANS: vlanLines(ids) });
    },
    finish(normalized) {
      const count = normalized.split("\n").length - 1;
      const body = output.slice(0, r.provenanceComments === true ? count - 2 : count);
      if (r.provenanceComments === true) {
        const marker = { kind: "option", id: "optProvenance" };
        body.unshift([marker, { kind: "option", id: "recipeName" }, ...(dkeys.includes("HOSTNAME") ? [field("HOSTNAME")] : [])]);
        body.push([marker]);
      }
      return body.map((refs) => [...new Map(refs.map((ref) => [JSON.stringify(ref), ref])).values()]);
    },
  };
}

const recipeRoleId = (role) => "role" + role[0].toUpperCase() + role.slice(1);
const recipeTarget = (ref) => ref.kind === "role" ? recipeRoleId(ref.role) :
  ref.kind === "sources" ? "mgmtSources" : ref.kind === "option" ? ref.id : ref.kind;

function selectRecipeLine(ta, line) {
  let start = 0;
  for (let i = 1; i < line; i++) {
    const next = ta.value.indexOf("\n", start);
    if (next < 0) return;
    start = next + 1;
  }
  const end = ta.value.indexOf("\n", start);
  ta.setSelectionRange(start, end < 0 ? ta.value.length : end);
  // A focused textarea may have its own scrollbar even after scrolling the page.
  const h = parseFloat(getComputedStyle(ta).lineHeight);
  ta.scrollTop = Math.max(0, (line - 1) * h - ta.clientHeight / 2);
}
function selectRecipeHeader() {
  const ta = $("template"), lines = ta.value.split("\n");
  const i = lines.findIndex((line) => recipeExampleHeader(line));
  if (i < 0) return;
  ta.focus({ preventScroll: true });
  selectRecipeLine(ta, i + 1);
  ta.scrollIntoView({ block: "center" });
}
function openRecipeSource(ref) {
  if (currentView !== "manage" && !showView("manage")) return;
  const id = recipeTarget(ref);
  if (!$("recipeWorkbench").hidden) {
    if ([...$("rwSection").options].some((o) => o.value === id)) showRecipeSection(id);
    else setRecipeWide(false);
  }
  const target = $(id);
  if (!target) return;
  const details = target.closest("details");
  if (details) details.open = true;
  target.focus({ preventScroll: true });
  if (ref.line && target.tagName === "TEXTAREA") selectRecipeLine(target, ref.line);
  target.scrollIntoView({ block: "center" });
  flashTarget(target);
}
function recipeRoleLink(where) {
  return el("button", { type: "button", className: "rw-link",
    onclick: () => openRecipeSource({ ...where, kind: "role" }) }, "Edit " + where.role + " line " + where.line);
}

function recipeRefLabel(ref) {
  const owner = ref.owner === "override" ? "Switch override" : "Shared";
  switch (ref.kind) {
    case "field": return owner + " · " + ref.key;
    case "port": return owner + " · " + findingShortName({ where: ref });
    case "role": return ref.name + " · " + ref.role + " line " + ref.line;
    case "interfaces": return "Interfaces line " + ref.line + " · " + ref.name;
    case "sources": return "Management sources line " + ref.line;
    case "template": return "Template line " + ref.line;
    case "option": return { optProvenance: "Provenance comments", optDefaultInterface: "Default interface",
      mgmtInterface: "Management mode", recipeName: "Recipe name" }[ref.id];
  }
}
function recipeRefLink(ref, row) {
  const label = recipeRefLabel(ref);
  const value = ref.kind === "field" || ref.kind === "port";
  if (value && editorPending)
    return el("span", { title: "Apply or discard before opening Build or Switches." }, label);
  return el("button", { type: "button", className: "rw-link", onclick: () => {
    if (!value) return openRecipeSource(ref);
    if (row && ref.owner === "override") {
      if (!showView("switches")) return;
      selectSwitch(row.id);
      focusFinding(ref, { view: "switches", rowId: row.id });
    } else focusFinding(ref, { view: "build" });
  } }, label);
}

// Trace controls live outside the <pre>. Its text nodes, newlines, selection and
// copy/export bytes are unchanged. A range can be selected by dragging or by number.
const recipeTraces = new WeakMap();
function traceRecipeLines(pre, box, g, row, selection, reveal) {
  const map = g.sourceMap;
  if (!map || !map.length) return;
  const matches = (ref) => ref.kind === selection.kind &&
    (ref.kind === "field" ? ref.key === selection.key : ref.name === selection.name && ref.attr === selection.attr);
  const indices = [];
  if (selection.kind) {
    map.forEach((refs, i) => { if (refs.some(matches)) indices.push(i); });
  } else {
    const from = Math.min(selection.from, map.length - 1), to = Math.min(selection.to, map.length - 1);
    for (let i = from; i <= to; i++) indices.push(i);
  }
  for (const n of pre.querySelectorAll(".rw-highlight")) n.classList.remove("rw-highlight");
  for (const i of indices) pre.children[i]?.classList.add("rw-highlight");
  const first = pre.children[indices[0]];
  if (first && reveal)
    pre.scrollTop += first.getBoundingClientRect().top - pre.getBoundingClientRect().top - pre.clientHeight / 3;
  const range = indices.length ? (indices[0] + 1) + (indices.length > 1 && !selection.kind ? "-" + (indices.at(-1) + 1) : "") : "";
  const input = el("input", { type: "text", ariaLabel: "Line or range", placeholder: "1-4", value: range });
  const jump = () => {
    const m = /^(\d+)(?:\s*[-–]\s*(\d+))?$/.exec(input.value.trim());
    const start = m && +m[1], end = m && +(m[2] || m[1]);
    if (!start || start > end || end > map.length) {
      input.setAttribute("aria-invalid", "true");
      note.textContent = "Enter a line or range from 1 to " + map.length + ".";
      input.focus();
      return;
    }
    traceRecipeLines(pre, box, g, row, { from: start - 1, to: end - 1 }, true);
    box.querySelector("input").focus({ preventScroll: true });
  };
  input.onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); jump(); } };
  const note = el("small", { role: "status" });
  const links = el("div", { className: "rw-path" });
  if (selection.kind) {
    note.textContent = findingShortName({ where: selection }) + (indices.length ?
      " · " + indices.length + " line" + (indices.length === 1 ? "" : "s") + " highlighted" : " · unused in this output");
  } else {
    const refs = new Map();
    for (const i of indices) for (const ref of map[i]) refs.set(JSON.stringify(ref), ref);
    for (const ref of refs.values()) links.append(recipeRefLink(ref, row));
    note.textContent = editorPending ? "Apply or discard to visit values." :
      pre.id === "preview" ? "Select a field to see its lines." : "Select lines to trace them.";
  }
  const bar = el("div", { className: "rw-actions" }, input, el("button", { type: "button", onclick: jump }, "Trace"), note);
  box.replaceChildren(bar, links);
  box.hidden = false;
  recipeTraces.set(pre, { g, row, selection });
  if (pre.id === "preview") {
    $("recipeTraceToggle").setAttribute("aria-expanded", "true");
    sizeBuildPane();
  }
}
function buildRecipeTrace(selection, reveal = false) {
  const pre = $("preview");
  const g = recipeTraces.get(pre)?.g || generate(switchRowRecipe(current(), null).rr, { trace: true });
  if (g.text === pre.textContent) traceRecipeLines(pre, $("recipeTrace"), g, null, selection, reveal);
}
function wireRecipeTrace(pre) {
  pre.title = "Click or select lines to trace their sources";
  pre.addEventListener("click", (e) => {
    const index = (node) => {
      const line = (node?.nodeType === Node.TEXT_NODE ? node.parentElement : node)?.closest(".pl");
      return line?.parentElement === pre ? Array.prototype.indexOf.call(pre.children, line) : -1;
    };
    const sel = window.getSelection();
    let a = index(e.target), b = a;
    if (!sel.isCollapsed && index(sel.anchorNode) >= 0 && index(sel.focusNode) >= 0) {
      a = index(sel.anchorNode);
      b = index(sel.focusNode);
    }
    if (a < 0) return;
    const range = { from: Math.min(a, b), to: Math.max(a, b) };
    if (pre.id === "preview") buildRecipeTrace(range);
    else {
      const state = recipeTraces.get(pre);
      if (state) {
        traceRecipeLines(pre, $("rwTrace"), state.g, state.row, range);
        $("rwTrace").scrollIntoView({ block: "nearest" });
      }
    }
  });
}
wireRecipeTrace($("preview"));
wireRecipeTrace($("rwOutput"));
$("recipeTraceToggle").onclick = () => {
  const box = $("recipeTrace"), pre = $("preview");
  if (box.hidden) buildRecipeTrace({ from: 0, to: 0 }, true);
  else {
    box.hidden = true;
    box.replaceChildren();
    recipeTraces.delete(pre);
    for (const n of pre.querySelectorAll(".rw-highlight")) n.classList.remove("rw-highlight");
    $("recipeTraceToggle").setAttribute("aria-expanded", "false");
    sizeBuildPane();
  }
};
$("build").addEventListener("focusin", (e) => {
  if ($("recipeTrace").hidden) return;
  const target = e.target;
  if (target.matches("#fields input[id^='value_']"))
    buildRecipeTrace({ kind: "field", key: target.id.slice(6) }, true);
  if (target.matches("#ports [data-port][data-attr]"))
    buildRecipeTrace({ kind: "port", name: target.dataset.port, attr: target.dataset.attr }, true);
});
function recipePreviewChanged(g) {
  const pre = $("preview");
  if (g.sourceMap) {
    const selection = recipeTraces.get(pre)?.selection || { from: 0, to: 0 };
    traceRecipeLines(pre, $("recipeTrace"), g, null, selection);
  } else recipeTraces.delete(pre);
  if (!$("maintain").hidden) {
    updateRecipeHeaderHelp();
    if (!$("recipeWorkbench").hidden) scheduleRecipeReview();
  }
}

// The wide layout temporarily houses the actual editor control. No shadow copies of
// commands: typing, draft recovery, Apply and Discard all use the existing inputs.
const recipeBench = { home: null, review: null, timer: null, before: null };
function restoreRecipeSection() {
  if (!recipeBench.home) return;
  const ta = $("rwEditorHost").firstElementChild;
  recipeBench.home.replaceWith(ta);
  ta.removeAttribute("aria-label");
  recipeBench.home = null;
}
function showRecipeSection(id) {
  restoreRecipeSection();
  const ta = $(id);
  recipeBench.home = document.createComment("recipe editor control");
  ta.replaceWith(recipeBench.home);
  $("rwSection").value = id;
  ta.setAttribute("aria-label", $("rwSection").selectedOptions[0].textContent + " draft");
  $("rwEditorHost").append(ta);
  $("rwInsertBar").hidden = id === "interfaces";
  $("rwKey").value = "";
  $("rwEditNote").textContent = id === "interfaces" ? "One interface name per line." :
    "Type a field name or choose one from the list. Insertion replaces the selection.";
  recipeTokenChoices();
}
function recipeEditorLoaded(r) {
  if (!$("recipeWorkbench").hidden) setRecipeWide(false);
  if (recipeAssistant.owner !== r || recipeAssistant.staged) clearRecipeAssistant();
  recipeAssistant.owner = r;
  $("rwSample").replaceChildren();
  $("rwName").textContent = r.name;
  updateRecipeHeaderHelp();
}
function updateRecipeHeaderHelp() {
  $("recipeHeaderHelp").hidden = !recipeExampleHeader($("template").value);
}
$("recipeSelectHeader").onclick = selectRecipeHeader;
function setRecipeWide(open) {
  $("maintain").classList.toggle("rw-wide", open);
  $("recipeCompact").hidden = open;
  $("recipeWorkbench").hidden = !open;
  $("recipeWide").setAttribute("aria-expanded", String(open));
  $("recipeWide").textContent = open ? "Compact editor" : "Wide workbench";
  if (open) {
    showRecipeSection($("rwSection").value);
    reviewRecipe();
  } else {
    clearTimeout(recipeBench.timer);
    restoreRecipeSection();
    recipeBench.before = recipeBench.review = null;
    clearRecipeReview();
    growEditorTextareas();
  }
}
$("recipeWide").onclick = () => {
  setRecipeWide($("recipeWorkbench").hidden);
  $("recipeEditor").scrollIntoView({ block: "start" });
};
$("rwSection").onchange = () => showRecipeSection($("rwSection").value);
$("rwSplit").oninput = () => {
  const fraction = +$("rwSplit").value;
  $("recipeWorkbench").style.setProperty("--rw-columns", "minmax(0," + fraction + "fr) minmax(0," + (100 - fraction) + "fr)");
  $("rwSplit").setAttribute("aria-valuetext", fraction + " percent");
};
const recipeBlocks = ["PORTS", "VLANS", "MGMT_SOURCES"];
function allowedRecipeKey(key, scope) {
  const token = recipeTokens("{{" + key + "}}")[0];
  if (!token || token.key !== key) return false;
  if (CONFIG.RESERVED_VALUE_KEYS.includes(key)) return scope.startsWith("role");
  if (recipeBlocks.includes(key)) return scope === "template";
  if (key === "MGMT_INTERFACE") return scope !== "literal";
  return true;
}
function recipeTokenChoices() {
  const section = $("rwSection").value;
  const fields = ["template", "mgmtSources", ...ROLE_NAMES.map(recipeRoleId)];
  const names = new Set([...TEMPLATE_CHIPS, "MGMT_LOOPBACK", ...CONFIG.RESERVED_VALUE_KEYS, ...fields.flatMap((id) => keys($(id).value))]);
  for (const [id, scope] of [["rwKeys", section], ["rwDeviceKeys", "literal"]]) {
    const options = [...names].filter((k) => allowedRecipeKey(k, scope)).map((k) => option(k, "{{" + k + "}}"));
    $(id).replaceChildren(...options);
  }
}
$("rwInsert").onclick = () => {
  const id = $("rwSection").value, key = $("rwKey").value.trim();
  const note = $("rwEditNote");
  if (id === "interfaces" || !allowedRecipeKey(key, id)) {
    note.textContent = "Use a field name like SITE_CODE. Port fields belong in roles and blocks belong in the main template.";
    return;
  }
  const ta = $(id);
  const text = "{{" + key + "}}";
  if (ta.value.length + text.length - (ta.selectionEnd - ta.selectionStart) > (id === "template" ? MAX_TEMPLATE_CHARS : MAX_ROLE_CHARS)) {
    note.textContent = "This token would exceed the template size limit.";
    return;
  }
  insertAtCaret(ta, text);
  note.textContent = "Inserted " + text + " in the draft.";
};

// Compare all output bytes, including the final newline (lineDiff normally ignores it).
function showRecipeDiff(box, before, after) {
  if (before === after) {
    box.textContent = "No differences.";
    return;
  }
  const ops = lineDiff(before + "\n", after + "\n");
  if (!ops) {
    box.textContent = "Too large for an aligned diff. Review both complete texts below.\n\n− Before\n" +
      before + "\n\n+ After\n" + after;
    return;
  }
  const frag = document.createDocumentFragment();
  let left = 0, right = 0, gap = false;
  ops.forEach((op, i) => {
    if (op.t !== "+") left++;
    if (op.t !== "-") right++;
    if (op.t === " " && !ops.slice(Math.max(0, i - 2), i + 3).some((near) => near.t !== " ")) {
      gap = true;
      return;
    }
    if (gap) frag.append("…\n");
    gap = false;
    const number = op.t === "-" ? left : right;
    const text = op.s === "" ? "⟨empty line⟩" : op.s.replace(/\t/g, "⇥").replace(/ +$/, (s) => "·".repeat(s.length));
    frag.append(el("span", { className: op.t === "+" ? "add" : op.t === "-" ? "del" : "" },
      op.t + " " + number + "  " + text + "\n"));
  });
  box.replaceChildren(frag);
}
function clearRecipeReview() {
  recipeTraces.delete($("rwOutput"));
  for (const id of ["rwOutput", "rwDiff", "rwChecks", "rwMeter", "rwRows", "rwTrace", "rwProblem"]) $(id).replaceChildren();
  $("rwTrace").hidden = $("rwProblem").hidden = true;
}
function scheduleRecipeReview() {
  clearTimeout(recipeBench.timer);
  recipeBench.review = null;
  $("rwCount").textContent = "Comparing switches…";
  $("rwReviewPane").inert = $("rwRows").inert = true;
  $("recipeWorkbench").setAttribute("aria-busy", "true");
  recipeBench.timer = setTimeout(reviewRecipe, 180);
}
function recipeRowLabel(x) {
  return "Switch " + x.n + (x.host ? " · " + x.host : "");
}
function recipeErrors(x) {
  return x.errors.length + x.policy.length;
}
function recipeRowChecks(item) {
  return JSON.stringify([item.errors, item.policy, item.warnings]);
}
function recipeDraftRows(recipe) {
  if (!recipe.switches?.length) return [];
  // checkSwitchRows is synchronous and normally memoizes a single applied recipe.
  // Isolate its scratch results so each keystroke doesn't evict the rail's 500 rows
  // (or hand the draft a cached result containing shared interface references).
  const appliedCache = switchRowCache;
  try {
    switchRowCache = { stamp: null, map: new Map() };
    return checkSwitchRows(recipe, recipe.switches).rows;
  } finally {
    switchRowCache = appliedCache;
  }
}
function reviewRecipe() {
  clearTimeout(recipeBench.timer);
  const selection = recipeTraces.get($("rwOutput"))?.selection;
  const top = $("rwOutput").scrollTop;
  clearRecipeReview();
  $("recipeWorkbench").setAttribute("aria-busy", "false");
  $("rwReviewPane").inert = $("rwRows").inert = false;
  const sample = $("rwSample");
  const selected = sample.value;
  recipeBench.review = null;
  let candidate;
  try {
    candidate = readRecipeDraft();
  } catch (e) {
    $("rwName").textContent = "Unapplied draft";
    $("rwReviewPane").inert = true;
    $("rwProblem").textContent = "Cannot preview this draft. " + e.message;
    $("rwProblem").hidden = false;
    $("rwCount").textContent = "Switch comparison unavailable";
    sample.replaceChildren(option("", "Fix draft settings to preview"));
    return;
  }
  const { recipe, dropMsg } = candidate;
  if (!recipeBench.before) {
    const applied = structuredClone({ ...current(), exports: {}, exportStates: {} });
    recipeBench.before = {
      text: generate(applied).text,
      rows: checkSwitchRows(applied, applied.switches || []).rows.map((x) => ({ text: x.text, checks: recipeRowChecks(x) })),
    };
  }
  const before = recipeBench.before;
  const rows = recipeDraftRows(recipe);
  const build = generate(switchRowRecipe(recipe, null).rr);
  const changes = new Set(rows.filter((x, i) => x.text !== before.rows[i].text));
  const checksChanged = new Set(rows.filter((x, i) => recipeRowChecks(x) !== before.rows[i].checks));
  const withErrors = rows.filter((x) => recipeErrors(x));
  recipeBench.review = { recipe, rows };
  $("rwName").textContent = recipe.name + (recipe.example ? " · Example" : "") + (editorPending ? " · Unapplied" : " · Applied");
  const impact = rows.length ? "Output changes on " + changes.size + " of " + rows.length +
    (rows.length === 1 ? " switch" : " switches") + " · " + withErrors.length + " with errors · Checks change on " +
    checksChanged.size : "No switches in this recipe";
  $("rwCount").textContent = impact + " · Build output " + (build.text === before.text ? "unchanged" : "changed");
  const choices = [option("build", "Build defaults")];
  const list = document.createDocumentFragment();
  for (const x of rows) {
    const status = [changes.has(x) ? "output changed" : "", checksChanged.has(x) ? "checks changed" : "",
      recipeErrors(x) ? recipeErrors(x) + (recipeErrors(x) === 1 ? " error" : " errors") : ""].filter(Boolean).join(" · ");
    const label = recipeRowLabel(x) + (status ? " · " + status : "");
    choices.push(option(String(x.n), label));
    if (status) list.append(el("button", { type: "button", className: "rw-link", onclick: () => {
      sample.value = String(x.n);
      showRecipeSample();
      sample.focus();
    } }, label));
  }
  $("rwRows").append(list.childNodes.length ? list : "No switch output or checks changed.");
  sample.replaceChildren(...choices);
  sample.value = choices.some((o) => o.value === selected) ? selected : rows.length ? "1" : "build";
  if (dropMsg) {
    $("rwProblem").hidden = false;
    $("rwProblem").textContent = dropMsg;
  }
  recipeTokenChoices();
  showRecipeSample(selection);
  $("rwOutput").scrollTop = top;
}

function showRecipeMode(id) {
  for (const button of $("rwModes").children) {
    const active = button.dataset.mode === id;
    button.setAttribute("aria-pressed", String(active));
    $(button.dataset.mode).hidden = !active;
  }
  $("rwTrace").hidden = id !== "rwOutput" || !$("rwTrace").childElementCount;
}
for (const button of $("rwModes").children) button.onclick = () => showRecipeMode(button.dataset.mode);
$("rwSample").onchange = () => showRecipeSample();
function showRecipeSample(selection) {
  if (!recipeBench.review) return;
  const { recipe, rows } = recipeBench.review;
  const index = Number($("rwSample").value) - 1, sample = rows[index], row = sample?.row;
  const before = sample ? recipeBench.before.rows[index].text : recipeBench.before.text;
  const g = generate(switchRowRecipe(recipe, row).rr, { trace: true, row });
  const pre = $("rwOutput");
  fillLines(pre, g.text);
  showRecipeDiff($("rwDiff"), before, g.text);
  traceRecipeLines(pre, $("rwTrace"), g, row, selection || { from: 0, to: 0 });
  if (!selection) pre.scrollTop = $("rwDiff").scrollTop = $("rwChecks").scrollTop = 0;
  $("rwTrace").hidden = pre.hidden;
  $("rwMeter").textContent = previewSizeLabel(g.text) + (g.text === before ? " · Same as applied" : " · Changed from applied");
  const checks = $("rwChecks");
  checks.replaceChildren();
  const findings = sample ? sample.findings : g.findings;
  const errors = findings.filter((f) => f.level === "error");
  const notes = findings.filter((f) => f.level === "warning");
  const policy = policyViolations(g.text, teamPolicies);
  const count = errors.length + policy.length;
  const summary = count + (count === 1 ? " error" : " errors") + " · " + notes.length + (notes.length === 1 ? " note" : " notes");
  const tab = $("rwModes").querySelector("[data-mode='rwChecks']");
  tab.textContent = "Checks (" + count + ")";
  tab.classList.toggle("rw-bad", count > 0);
  checks.append(el("strong", {}, summary));
  if (recipe.example) checks.append(el("p", {}, "Practice preview. The Example flag blocks export."));
  const list = el("ul");
  for (const f of [...errors, ...policy.map((text) => ({ level: "error", text: "Team policy: " + text })), ...notes]) {
    const li = el("li", { className: f.level === "error" ? "rw-bad" : "" }, f.text);
    const ref = f.where;
    if (ref?.role && ref.line) li.append(recipeRoleLink(ref));
    else if (ref?.kind === "field" || ref?.kind === "port" || ref?.kind === "file") {
      const i = ref.kind === "file" ? ref.line - 1 : g.sourceMap.findIndex((refs) =>
        refs.some((v) => v.kind === ref.kind && v.key === ref.key && v.name === ref.name && v.attr === ref.attr));
      if (i >= 0) li.append(el("button", { type: "button", className: "rw-link", onclick: () => {
        showRecipeMode("rwOutput");
        traceRecipeLines(pre, $("rwTrace"), g, row, { from: i, to: i }, true);
        pre.focus();
      } }, "Trace line " + (i + 1)));
    } else if (["template", "sources", "interfaces"].includes(ref?.kind)) {
      li.append(el("button", { type: "button", className: "rw-link", onclick: () => {
        openRecipeSource(ref);
        if (/^The template still contains the example header line/.test(f.text)) selectRecipeHeader();
      } }, "Edit " + findingShortName(f)));
    }
    list.append(li);
  }
  checks.append(list);
}

// Known-good text is scratch space, isolated even from the recoverable editor draft.
// Replacements refer to immutable ranges of the original, never a global search/replace.
const recipeAssistant = { owner: null, edits: [], candidate: "", staged: false };
function reviewPendingProposal() {
  if (recipeAssistant.owner !== current() || recipeAssistant.staged || !recipeAssistant.candidate) return false;
  if ($("recipeWorkbench").hidden) setRecipeWide(true);
  $("recipeAssistant").open = true;
  const target = $("rwUse").disabled ? $("rwReviewed") : $("rwUse");
  target.focus({ preventScroll: true });
  target.scrollIntoView({ block: "center" });
  message("Your proposal is still in scratch. Review it and choose Replace draft template before Apply, or choose Clear scratch.");
  return true;
}
function clearRecipeAssistant() {
  $("recipeAssistant").open = false;
  for (const id of ["rwOriginal", "rwOther", "rwLiteralKey"]) $(id).value = "";
  $("rwNormalize").value = "lines";
  $("rwSuggestions").replaceChildren();
  resetRecipeEdits();
}
function resetRecipeEdits() {
  recipeAssistant.edits = [];
  recipeAssistant.staged = false;
  recipeAssistant.candidate = "";
  $("rwRoundTrip").hidden = true;
  $("rwReviewed").checked = false;
  $("rwUse").disabled = $("rwUndo").disabled = true;
  for (const id of ["rwCandidate", "rwRendered", "rwRoundDiff", "rwVerdict", "rwAssistantNote"]) $(id).replaceChildren();
}
$("rwOpenAssistant").onclick = () => {
  $("recipeAssistant").open = true;
  $("rwOriginal").focus({ preventScroll: true });
  $("recipeAssistant").scrollIntoView({ block: "start" });
};
$("rwClear").onclick = () => {
  clearRecipeAssistant();
  $("rwOpenAssistant").focus();
};
$("rwOriginal").oninput = () => {
  const changed = recipeAssistant.edits.length;
  resetRecipeEdits();
  if (changed) $("rwAssistantNote").textContent = "Original changed. Select replacements again.";
  suggestRecipeLiterals();
};
$("rwOther").oninput = suggestRecipeLiterals;
function suggestRecipeLiterals() {
  const box = $("rwSuggestions"), original = $("rwOriginal"), other = $("rwOther").value;
  box.replaceChildren();
  if (!other || !original.value) return;
  if (Math.max(original.value.length, other.length) > MAX_TEMPLATE_CHARS) {
    box.textContent = "Comparison exceeds the template size limit.";
    return;
  }
  const a = original.value.split("\n"), b = other.split("\n");
  if (a.length !== b.length) {
    box.textContent = "Line counts differ. Select a literal manually to avoid matching unrelated lines.";
    return;
  }
  // Only suggest one differing word after an identical prefix, with an identical
  // suffix, on the same line. Clicking a suggestion only selects the source range.
  let offset = 0;
  a.forEach((line, i) => {
    const base = offset;
    offset += line.length + 1;
    if (line === b[i]) return;
    const left = [...line.matchAll(/\S+/g)], right = [...b[i].matchAll(/\S+/g)];
    if (left.length !== right.length) return;
    const at = left.findIndex((w, j) => w[0] !== right[j][0]);
    if (at < 1) return;
    const start = left[at].index, end = start + left[at][0].length;
    if (line.slice(0, start) !== b[i].slice(0, right[at].index) ||
      line.slice(end) !== b[i].slice(right[at].index + right[at][0].length)) return;
    box.append(el("button", { type: "button", className: "rw-link", onclick: () => {
      original.focus();
      selectRecipeLine(original, i + 1);
      original.setSelectionRange(base + start, base + end);
    } }, "Select line " + (i + 1) + " · " + left[at][0] + " → " + right[at][0]));
  });
  if (!box.childElementCount) box.textContent = "No single differing literals on matching lines.";
}
$("rwReplace").onclick = () => {
  const original = $("rwOriginal"), start = original.selectionStart, end = original.selectionEnd;
  const value = original.value.slice(start, end), key = $("rwLiteralKey").value.trim();
  const edits = recipeAssistant.edits;
  const warn = (message) => { $("rwAssistantNote").textContent = message; };
  if (original.value.length > MAX_TEMPLATE_CHARS) return warn("Original exceeds the template size limit.");
  if (!value.trim() || singleLineBad(value) || /[{}]/.test(value))
    return warn("Select one literal on one line, without braces or control characters.");
  if (!allowedRecipeKey(key, "literal"))
    return warn("Enter a device field like HOSTNAME or SITE_CODE. Use uppercase letters, digits and underscores, starting with a letter. Block, derived and port names are reserved.");
  if (recipeTokens(original.value).some((t) => t.key === key || (start < t.end && end > t.start)))
    return warn("That name or selection conflicts with a placeholder in the original.");
  if (edits.some((x) => start < x.end && end > x.start)) return warn("This selection overlaps an earlier replacement.");
  if (edits.some((x) => x.key === key && x.value !== value))
    return warn("This name already represents a different literal. Choose a different field.");
  const size = edits.length ? recipeAssistant.candidate.length : original.value.length;
  if (size + key.length + 4 - value.length > MAX_TEMPLATE_CHARS) return warn("Replacement exceeds the template size limit.");
  edits.push({ start, end, value, key, line: original.value.slice(0, start).split("\n").length });
  inspectRecipeRoundTrip();
};
$("rwUndo").onclick = () => {
  recipeAssistant.edits.pop();
  inspectRecipeRoundTrip();
};
$("rwNormalize").onchange = inspectRecipeRoundTrip;
$("rwReviewed").onchange = () => { $("rwUse").disabled = !$("rwReviewed").checked; };
function inspectRecipeRoundTrip() {
  const original = $("rwOriginal").value, edits = recipeAssistant.edits;
  if (!edits.length) return resetRecipeEdits();
  const values = {};
  let candidate = "", pos = 0;
  for (const edit of [...edits].sort((a, b) => a.start - b.start)) {
    candidate += original.slice(pos, edit.start) + "{{" + edit.key + "}}";
    pos = edit.end;
    values[edit.key] = edit.value;
  }
  candidate += original.slice(pos);
  if (recipeAssistant.candidate !== candidate) recipeAssistant.staged = false;
  recipeAssistant.candidate = candidate;
  // Use the actual generator, including its normalizations, options and diagnostics.
  // Sample literals never become Build defaults or per-switch values.
  const scratch = structuredClone(current());
  Object.assign(scratch, { template: candidate, values, provenanceComments: $("optProvenance").checked });
  const g = generate(scratch);
  let expected = original.replace(/\n/g, "\r\n");
  if ($("rwNormalize").value === "output") expected = expected.replace(/\t/g, " ").trimEnd() + "\r\n";
  const different = expected !== g.text;
  $("rwRoundTrip").hidden = $("rwUndo").disabled = false;
  $("rwAssistantNote").textContent = edits.map((x) => "Line " + x.line + " → {{" + x.key + "}}").join(" · ");
  $("rwCandidate").textContent = candidate;
  $("rwRendered").textContent = g.text;
  $("rwVerdict").textContent = (different ? "Differences found. Review the changes below." :
    "All lines match with the selected formatting.") + (g.errors.length ? " Sample errors: " + g.errors.join(" ") : "");
  showRecipeDiff($("rwRoundDiff"), expected, g.text);
  $("rwReviewLabel").hidden = !different;
  $("rwReviewed").checked = false;
  $("rwUse").disabled = different;
}
$("rwUse").onclick = () => {
  if (!recipeAssistant.candidate || (!$("rwReviewLabel").hidden && !$("rwReviewed").checked)) return;
  showRecipeSection("template");
  const ta = $("template");
  ta.value = recipeAssistant.candidate;
  recipeAssistant.staged = true;
  ta.dispatchEvent(new Event("input", { bubbles: true }));
  $("recipeAssistant").open = false;
  $("rwEditNote").textContent = "Template staged. Review the actual switch values and changes before Apply.";
  ta.focus();
  ta.scrollIntoView({ block: "center" });
};
