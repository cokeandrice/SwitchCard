// Optional local rules for custom placeholders. Scope controls reset and per-row
// inheritance. Use in the active template or a selected role makes a value required.
const FIELD_TYPES = { text: "Text", ip: "IPv4 address", integer: "Integer", vlan: "VLAN ID", choice: "Allowed list" };
const FIELD_SCOPES = {
  device: "Device · clear on New switch",
  site: "Site · keep on New switch",
  row: "Per switch · require a row value",
};
function customFieldKey(key) {
  return /^[A-Z][A-Z0-9_]*$/.test(key) && ![
    "HOSTNAME", "MGMT_IP", ...NEW_SWITCH_KEEP_KEYS, "PORTS", "VLANS", ...CONFIG.DERIVED_KEYS, ...CONFIG.RESERVED_VALUE_KEYS,
  ].includes(key);
}
function checkFieldSpec(s) {
  const simple = (v, max) => typeof v === "string" && v.length <= max && !singleLineBad(v);
  if (!s || typeof s !== "object" || Array.isArray(s) ||
    !Object.hasOwn(FIELD_TYPES, s.type) || typeof s.type !== "string" ||
    !Object.hasOwn(FIELD_SCOPES, s.scope) || typeof s.scope !== "string" ||
    !simple(s.title, 80) || !simple(s.example, 160) || typeof s.sensitive !== "boolean" ||
    !Array.isArray(s.options) || Object.keys(s).some((k) => !["title", "type", "scope", "example", "options", "sensitive"].includes(k)))
    return "Check the field type, label and example. Use a single line for each.";
  if (s.type === "choice") {
    if (!s.options.length || s.options.length > 100 ||
      s.options.some((x) => !simple(x, 160) || !x || x !== x.trim() || /[^\x20-\x7e]|{{|}}/.test(x)))
      return "Use 1–100 printable ASCII choices, one per line, up to 160 characters each. Leave out placeholder braces.";
    if (new Set(s.options).size !== s.options.length) return "Remove duplicate choices.";
  } else if (s.options.length) return "Only an allowed list can contain choices.";
  return "";
}
function validateFieldSpecs(r) {
  const specs = r.fieldSpecs;
  if (specs === undefined) return;
  if (!specs || typeof specs !== "object" || Array.isArray(specs)) throw Error("Invalid custom field settings.");
  for (const [k, spec] of Object.entries(specs)) {
    if (!customFieldKey(k)) throw Error("Only custom placeholders may have field settings.");
    const issue = checkFieldSpec(spec);
    if (issue) throw Error("Invalid custom field " + k + ". " + issue);
  }
}
function customValueError(key, value, s) {
  if (!s || !value) return "";
  switch (s.type) {
    case "ip": return ipv4(value) ? "" : key + " must be a valid IPv4 address.";
    case "integer": return /^-?[0-9]+$/.test(value) && Number.isSafeInteger(Number(value)) ? "" : key + " must be a whole number within the safe integer range.";
    case "vlan": return vlan(value) && !isReservedVlan(value) ? "" : key + " must be a VLAN from 1 to 4094 excluding 1002–1005.";
    case "choice": return s.options.includes(value) ? "" : key + " must match an allowed choice in Custom fields.";
    default: return "";
  }
}
function applyFieldHint(wrap, input, r, key) {
  const s = r.fieldSpecs?.[key];
  if (!s) return;
  if (s.sensitive) {
    input.type = "password";
    input.autocomplete = "new-password";
  } else {
    input.placeholder = s.example || "";
    if (s.type === "choice") {
      const list = el("datalist", { id: "options_" + key }, s.options.map((v) => option(v, v)));
      input.setAttribute("list", list.id);
      wrap.append(list);
    }
  }
  const hint = el("small", { id: "hint_" + key, className: "field-hint" },
    [s.title ? key : "", FIELD_TYPES[s.type], s.scope === "site" ? "Site default" : s.scope === "row" ? "Required on each switch" : "",
      s.sensitive ? "Masked here only" : ""].filter(Boolean).join(" · "));
  input.setAttribute("aria-describedby", hint.id);
  wrap.append(hint);
}
async function editFieldSettings() {
  if (editorPending) return message("Apply your recipe changes before editing field settings.");
  const r = current();
  const custom = [...new Set([r.template, ...Object.values(r.roles || {})].flatMap(keys).filter(customFieldKey))];
  const saved = Object.keys(r.fieldSpecs || {});
  const available = [...new Set([...custom, ...saved])];
  if (!available.length) {
    return showDialog({ title: "Create a custom field",
      body: el("div", {}, el("p", {}, "Add a placeholder such as {{ZONE}} or {{NTP_SERVER}} in the main template or a port role. Apply the recipe, then open Custom fields to set its label, type and scope."),
        el("p", {}, "Built-in fields such as HOSTNAME and MGMT_IP already have validation.")),
      actions: [{ label: "Close", value: null, primary: true }] });
  }
  const pick = (id, choices) => el("select", { id }, Object.entries(choices).map(([k, v]) => option(k, v)));
  const key = el("select", { id: "fieldKey" }, available.map((k) => option(k, k + (custom.includes(k) ? "" : " (unused)"))));
  const title = el("input", { id: "fieldTitle", maxLength: 80, placeholder: "Assembly cell" });
  const example = el("input", { id: "fieldExample", maxLength: 160, placeholder: "A short example, without secrets" });
  const type = pick("fieldType", FIELD_TYPES), scope = pick("fieldScope", FIELD_SCOPES);
  const opts = el("textarea", { id: "fieldOptions", rows: 4 });
  const sensitive = el("input", { id: "fieldSensitive", type: "checkbox" });
  const label = (s, ctl) => el("div", { className: "field" }, el("label", { htmlFor: ctl.id }, s), ctl);
  const condition = el("p", { className: "small", id: "fieldCondition" });
  const choices = label("Choices · one per line, case sensitive", opts);
  const warn = el("p", { ariaLive: "polite", className: "notice warning" });
  const body = el("div", {}, el("div", { className: "fields" }, label("Placeholder", key), label("Display label", title),
    label("Value type", type), label("Scope", scope)), condition, choices, label("Example hint", example),
    el("label", { className: "field-check" }, sensitive, " Mask this field in input boxes"),
    el("p", {}, el("small", {}, "Masking is visual only. Values still appear in previews, downloads, projects and browser storage. Never enter a live secret in an example or shared file.")), warn);
  let save, clear, before, originalKey;
  const read = () => ({ title: title.value.trim(), type: type.value, example: example.value.trim(),
    scope: scope.value, sensitive: sensitive.checked,
    options: type.value === "choice" ? opts.value.split(/\r?\n/).map((x) => x.trim()).filter(Boolean) : [] });
  const refresh = () => {
    choices.hidden = type.value !== "choice";
    const error = checkFieldSpec(read());
    warn.textContent = error;
    warn.hidden = !error;
    save.disabled = !!error;
    clear.disabled = !r.fieldSpecs?.[key.value];
  };
  const load = () => {
    originalKey = key.value;
    const s = r.fieldSpecs?.[originalKey];
    title.value = s?.title || "";
    example.value = s?.example || "";
    type.value = s?.type || "text";
    opts.value = s?.options.join("\n") || "";
    sensitive.checked = s?.sensitive || false;
    scope.value = s?.scope || "device";
    const roles = Object.entries(r.roles).filter(([, v]) => keys(v).includes(originalKey)).map(([k]) => k);
    condition.textContent = keys(r.template).includes(originalKey) ? "Required by the main template on every switch." :
      roles.length ? "Required only when used by a port role in the output · " + roles.join(", ") : "Currently unused. Removing these settings leaves stored values alone.";
    before = JSON.stringify(read());
    refresh();
  };
  body.addEventListener("input", (e) => { if (e.target !== key) refresh(); });
  key.onchange = async () => {
    const want = key.value;
    if (JSON.stringify(read()) !== before) {
      key.value = originalKey;
      if (!(await confirmDialog("Discard this field edit?", "Switching fields will discard unsaved changes to " + originalKey + "."))) return;
      key.value = want;
    }
    load();
  };
  const action = await showDialog({
    title: "Custom fields · " + r.name, body,
    actions: [{ label: "Remove settings", aside: true, value: "remove" }, { label: "Cancel", value: null },
      { label: "Save field", primary: true, value: "save" }],
    onOpen(dlg) { save = dlg.querySelector(".dialog-actions .primary"); clear = dlg.querySelector(".dialog-actions .aside"); load(); },
  });
  if (!action || current() !== r) return;
  if (action === "remove") delete r.fieldSpecs[originalKey];
  else {
    const spec = read();
    if (checkFieldSpec(spec)) return message(checkFieldSpec(spec));
    (r.fieldSpecs ||= {})[originalKey] = spec;
  }
  renderAll();
  touchAndAutosaveNow();
  updateRail();
  message("Settings " + (action === "remove" ? "removed" : "saved") + " for " + originalKey + ". Existing values kept and checked.");
}
$("fieldSettings").onclick = editFieldSettings;
