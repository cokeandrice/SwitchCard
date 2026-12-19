// A recipe supplies defaults to all its rows. A one-off has its own recipe and never
// changes the source fleet. The undo entry is in-memory and only reverses our own edits.
const defaultsUndo = new WeakMap();
function keepSharedValue(r, key) {
  return NEW_SWITCH_KEEP_KEYS.includes(key) || r.fieldSpecs?.[key]?.scope === "site";
}
function defaultOverridden(row, key) {
  return String(row.values?.[key] ?? "") !== "";
}
function renderBuildScope() {
  const r = current();
  if (!r) return;
  const rows = r.switches || [];
  $("buildScope").hidden = !rows.length;
  $("scopeSummary").textContent = rows.length
    ? "Live defaults for " + rows.length + (rows.length === 1 ? " switch." : " switches.") +
      " Row overrides stay in place."
    : "";
  $("newSwitch").textContent = rows.length ? "New switch…" : "New switch";
  $("undoDefaults").hidden = !defaultsUndo.has(r);
  for (const key of deviceKeys(r)) {
    const label = document.querySelector('label[for="value_' + key + '"]');
    if (!label) continue;
    label.querySelector(".scope-count")?.remove();
    if (rows.length && r.fieldSpecs?.[key]?.scope === "row") {
      label.append(el("span", { className: "scope-count", title: "Build value applies only to a one-off" }, "Per switch"));
    } else if (rows.length) {
      const n = rows.filter((v) => !defaultOverridden(v, key)).length;
      label.append(el("span", { className: "scope-count", title: "Rows inheriting this default" },
        n ? n + " inherit" : "All overridden"));
    }
  }
}
function rememberValueEdit(r, key, old) {
  if (!r.switches?.length || busy) return;
  const next = r.values[key];
  if (next !== old) defaultsUndo.set(r, { values: [{ key, old, next }], ports: [] });
  else if (defaultsUndo.get(r)?.values.length === 1 && defaultsUndo.get(r).values[0].key === key &&
    !defaultsUndo.get(r).ports.length && defaultsUndo.get(r).values[0].next !== old) defaultsUndo.delete(r);
  $("undoDefaults").hidden = !defaultsUndo.has(r);
}
function updateDefaultDiff(r, next) {
  const values = [];
  for (const key of new Set([...Object.keys(r.values), ...Object.keys(next.values)]))
    if ((r.values[key] || "") !== (next.values[key] || ""))
      values.push({ key, old: r.values[key], next: next.values[key] });
  const ports = [];
  for (const port of r.ports) {
    const after = next.ports.find((p) => p.name === port.name);
    if (!after) continue;
    for (const key of ["ip", "mask"]) if ((port[key] || "") !== (after[key] || ""))
      ports.push({ name: port.name, key, old: port[key], next: after[key] });
  }
  return { values, ports };
}
function setDefaultDiff(r, diff, reverse) {
  const changes = [
    ...diff.values.map((x) => [r.values, x]),
    ...diff.ports.map((x) => [r.ports.find((p) => p.name === x.name), x]),
  ];
  if (changes.some(([obj, x]) => !obj || (obj[x.key] || "") !== ((reverse ? x.next : x.old) || ""))) {
    message("These defaults changed again. Review the current values before editing.");
    return false;
  }
  for (const [obj, x] of changes) {
    const value = reverse ? x.old : x.next;
    if (value === undefined) delete obj[x.key];
    else obj[x.key] = value;
  }
  if (reverse) defaultsUndo.delete(r);
  else if (changes.length) defaultsUndo.set(r, diff);
  renderAll();
  touchAndAutosaveNow();
  updateRail();
  return true;
}
$("undoDefaults").onclick = () => {
  const r = current(), undo = defaultsUndo.get(r);
  if (undo && setDefaultDiff(r, undo, true)) {
    message("Previous defaults restored. Row overrides were kept.");
    $("newSwitch").focus();
  }
};
function copyRecipeSettings(source, withRows, suffix) {
  const r = structuredClone(source);
  r.id = crypto.randomUUID();
  r.exports = {};
  r.exportStates = {};
  delete r.cardJobs;
  delete r.fieldTests;
  r.switches = withRows ? copySwitchRows(r.switches || []) : [];
  if (!withRows) clearDeviceDefaults(r);
  let more = "", i = 1;
  do {
    const ending = suffix + more;
    r.name = source.name.slice(0, CONFIG.MAX_RECIPE_NAME_CHARS - ending.length) + ending;
    more = " " + ++i;
  } while (recipes.some((o) => o.name === r.name));
  recipes.push(r);
  active = r.id;
  renderAll();
  loadEditor();
  touchAndAutosaveNow();
  updateRail();
  return r;
}
async function duplicateRecipe() {
  if (editorPending) return message("Apply your recipe changes before duplicating.");
  if (recipes.length >= MAX_RECIPES) return message("Cannot duplicate — recipe limit is " + MAX_RECIPES + ".");
  const r = current(), n = r.switches?.length || 0;
  const choice = n ? await showDialog({
    title: "Duplicate " + r.name + "?",
    body: el("div", {},
      el("p", {}, "Recipe only keeps templates, port assignments, field rules and site defaults. It clears individual values and routed addresses."),
      el("p", {}, "Including all " + n + " switches also copies hostnames, IPs and overrides. Use only on isolated networks or change the identities before deployment. Both choices start with empty history.")),
    actions: [{ label: "Cancel", value: null }, { label: "Include " + n + " switches", value: "all" },
      { label: "Recipe only", value: "recipe", primary: true }],
  }) : "recipe";
  if (!choice || current() !== r) return;
  const copy = copyRecipeSettings(r, choice === "all", " - copy");
  message("Duplicated " + (choice === "all" ? "with " + n + " switch identities. Review address reuse." :
    "recipe only. Device identities and routed addresses cleared.") +
    (copy.example ? " Still marked Example — card ZIP blocked until reviewed." : ""));
}
async function newSwitch() {
  const r = current();
  if (editorPending || busy) return;
  const n = r.switches?.length || 0;
  if (n) {
    const choice = await showDialog({
      title: "New switch or shared reset?",
      body: el("div", {},
        el("p", {}, "This recipe supplies defaults to " + n + (n === 1 ? " switch." : " switches.")),
        el("p", {}, "A one-off opens a separate recipe with the same templates, site values and port layout. Existing switches keep their settings."),
        recipes.length >= MAX_RECIPES ? el("p", {}, "Recipe limit reached. Remove an unused recipe before starting a one-off.") : null),
      actions: [{ label: "Cancel", value: null }, { label: "Preview reset", value: "reset" },
        { label: "Start one-off", value: "one", primary: true, disabled: recipes.length >= MAX_RECIPES }],
    });
    if (!choice || current() !== r) return;
    if (choice === "one") {
      copyRecipeSettings(r, false, " - one-off");
      showView("build");
      message("One-off ready. Select " + r.name + " to return to the original fleet.");
      ($("value_HOSTNAME") || $("recipe")).focus();
      return;
    }
    return editSharedDefaults(true);
  }
  const next = structuredClone(r);
  const note = clearDeviceDefaults(next);
  if (setDefaultDiff(r, updateDefaultDiff(r, next), false)) message(note);
}
function defaultsReview(r, candidate, original, summary, list) {
  const diff = updateDefaultDiff(r, candidate);
  const rows = r.switches || [];
  const keys = diff.values.map((v) => v.key);
  const protectedCount = rows.filter((row) => keys.some((k) => defaultOverridden(row, k)) ||
    diff.ports.some((p) => row.ports?.[p.name]?.[p.key])).length;
  const revised = checkSwitchRows(candidate, rows).rows;
  const changes = revised.filter((x, i) => x.sha256 !== original[i].sha256 ||
    JSON.stringify([x.errors, x.policy]) !== JSON.stringify([original[i].errors, original[i].policy]));
  const blocked = revised.filter((x) => x.errors.length || x.policy.length);
  summary.textContent = changes.length + " of " + rows.length + " switch outputs or checks change · " +
    protectedCount + " with protected overrides · " + blocked.length + " blocked after apply.";
  list.replaceChildren();
  for (const x of changes) {
    const prev = original[x.n - 1];
    const note = [...x.errors, ...x.policy][0];
    const details = el("details", {}, el("summary", {}, "Row " + x.n + " · " + (x.host || prev.host || "Unnamed") +
      (note ? " · " + note : " · View changes")));
    details.addEventListener("toggle", () => {
      if (!details.open || details.querySelector("pre")) return;
      const ops = lineDiff(prev.text, x.text);
      const view = ops ? ops.filter((o) => o.t !== " ").map((o) => o.t + " " + o.s).join("\n")
        : "Too large for a line comparison. Compare the full configurations separately.";
      details.append(el("pre", { className: "scope-diff" }, view || "Only checks changed."));
    });
    list.append(details);
  }
}
async function editSharedDefaults(reset) {
  const r = current();
  const rows = r.switches || [];
  const original = checkSwitchRows(r, rows).rows;
  const next = structuredClone(r);
  const summary = el("p", { id: "defaultImpact", ariaLive: "polite", className: "ownership" });
  const list = el("div", { className: "scope-changes" });
  const form = el("div", { className: "fields" });
  const body = el("div", {}, el("p", {}, reset ? clearDeviceDefaults(next) :
    "Only rows with blank overrides inherit a changed value. Check the effect below before applying."), summary, form, list);
  let timer, apply;
  const paint = () => {
    clearTimeout(timer);
    const diff = updateDefaultDiff(r, next);
    if (apply) apply.disabled = !(diff.values.length || diff.ports.length);
    defaultsReview(r, next, original, summary, list);
  };
  if (!reset) {
    const allKeys = typeof fleetDeviceKeys === "function" ? fleetDeviceKeys(r, rows) : deviceKeys(r);
    for (const key of allKeys) {
      if (r.fieldSpecs?.[key]?.scope === "row") continue;
      const input = el("input", { id: "default_" + key, value: next.values[key] || "", autocomplete: "off",
        type: r.fieldSpecs?.[key]?.sensitive ? "password" : "text" });
      input.oninput = () => {
        next.values[key] = cleanInput(input, key, false).trim();
        if (rows.length < 30) paint();
        else {
          clearTimeout(timer);
          apply.disabled = true;
          summary.textContent = "Updating the fleet preview…";
          list.replaceChildren();
          timer = setTimeout(paint, 180);
        }
      };
      const n = rows.filter((v) => !defaultOverridden(v, key)).length;
      form.append(el("div", { className: "field" }, el("label", { htmlFor: input.id }, fieldLabel(key) + " · " + n + " inherit"), input));
    }
  }
  const ok = await showDialog({
    title: reset ? "Reset shared device values?" : "Edit shared defaults", body,
    actions: [{ label: "Cancel", value: null }, { label: reset ? "Reset defaults" : "Apply defaults", value: true, primary: true }],
    onOpen(dlg) { apply = dlg.querySelector("button.primary"); paint(); },
  });
  clearTimeout(timer);
  if (!ok || current() !== r) return;
  if (setDefaultDiff(r, updateDefaultDiff(r, next), false)) message("Shared defaults updated. " + summary.textContent);
}
$("editDefaults").onclick = () => editSharedDefaults(false);
