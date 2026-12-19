// --- Render: rebuild the Build panel from state ---
function renderAll() {
  for (const id of ["recipe", "editRecipe", "swRecipe", "cdRecipe"]) {
    $(id).replaceChildren(...recipes.map((r) => option(r.id, r.name)));
    $(id).value = active;
  }
  renderSkuPresetOptions();
  renderFields();
  renderBaseline();
  renderPreview();
}
// Device details label for a placeholder (also the Switches grid's column headings).
function fieldLabel(key, r = current()) {
  return r?.fieldSpecs?.[key]?.title || (
    {
      HOSTNAME: "Hostname",
      MGMT_IP: "Management IP",
      MGMT_MASK: "Subnet mask",
      MGMT_VLAN: "Management VLAN",
      MGMT_LOOPBACK: "Management loopback number",
      GATEWAY: "Default gateway",
      SITE: "Site",
    }[key] || key.replaceAll("_", " ")
  );
}
function renderFields() {
  const r = current();
  ensureRoles(r);
  const portReport = normalizePorts(r); // keeps unmatched ports by default
  let info =
    r.model +
    " · " +
    (r.example ? "Example recipe" : "Custom recipe") +
    " · " +
    (r.firmware.length
      ? "Restricted baseline labels"
      : "Any baseline label in this model family");
  if (portReport.orphans && portReport.orphans.length)
    info +=
      " · Unmatched ports preserved: " +
      portReport.orphans.map((o) => o.name).join(", ");
  const managed = usesMgmtInterface(r);
  if (managed)
    info +=
      " · Management interface: " +
      (mgmtInterfaceMode(r) === "loopback" ? "Loopback (number below)" : "SVI (management VLAN below)");
  $("recipeInfo").textContent = info;
  workarea.describeRecipe(r, managed);
  $("fields").replaceChildren();
  // Same keys as the template, in the grid's identity-first order. Generation keeps template order.
  for (const key of fleetColumns(r)) {
    const wrap = document.createElement("div");
    wrap.className = "field";
    const l = document.createElement("label");
    l.htmlFor = "value_" + key;
    l.textContent = fieldLabel(key);
    const input = document.createElement("input");
    input.id = l.htmlFor;
    input.value = r.values[key] || "";
    input.autocomplete = "off";
    input.addEventListener("focus", () => { input.dataset.beforeEdit = r.values[key] || ""; });
    input.addEventListener("input", () => {
      const before = input.dataset.beforeEdit ?? r.values[key] ?? "";
      r.values[key] = cleanInput(input, key, /(?:^|_)(?:IP|MASK|VLAN|LOOPBACK)$|^GATEWAY$/.test(key));
      rememberValueEdit(r, key, before);
      touch();
      renderPreview();
    });
    // Trim when the field loses focus, not while typing, so a space mid-value still works.
    input.addEventListener("change", () => {
      const t = input.value.trim();
      if (t !== input.value) {
        input.value = t;
        r.values[key] = t;
        rememberValueEdit(r, key, input.dataset.beforeEdit ?? "");
        touch();
        renderPreview();
      }
    });
    wrap.append(l, input);
    applyFieldHint(wrap, input, r, key);
    $("fields").append(wrap);
  }
  renderBuildScope();
  // Show the port table whenever ports feed the output ({{PORTS}} or
  // {{VLANS}}), so port VLAN errors are always fixable in the UI.
  const tkeysR = keys(r.template);
  const hasPorts = tkeysR.includes("PORTS") || tkeysR.includes("VLANS");
  $("ports").closest(".scroll").hidden = !hasPorts;
  $("noPorts").hidden = hasPorts && tkeysR.includes("PORTS");
  $("noPorts").textContent = hasPorts
    ? "This template has {{VLANS}} but no {{PORTS}}: the port roles/VLANs below only feed the vlan list — no interface commands are generated."
    : "This recipe does not use a port section.";
  $("portHelp").hidden = !hasPorts;
  const bulk = $("bulkPorts");
  if (bulk) bulk.hidden = !hasPorts;
  if ($("portCsvPanel")) $("portCsvPanel").hidden = !hasPorts;
  const selectedPorts = portTools.beforeRender(r);
  $("ports").replaceChildren();
  if ($("portsHead")) $("portsHead").replaceChildren();
  if (!hasPorts) return;
  // A customized role can require a cell that the stock version never uses.
  const roleKeys = new Map(ROLE_NAMES.map((role) => [role, keys(r.roles[role])]));
  const needs = (p, key) => tkeysR.includes("PORTS") && roleKeys.get(p.role)?.includes(key);
  const showIp = (p) => p.role === "routed" || needs(p, "PORT_IP");
  const showMask = (p) => p.role === "routed" || needs(p, "PORT_MASK");
  const showRouted = r.ports.some((p) => showIp(p) || showMask(p));
  const head = document.createElement("tr");
  const heads = ["", "Interface", "Role", tkeysR.includes("VLANS") ? "Access / create" : "VLAN input"];
  if (showRouted) heads.push("IP", "Mask");
  heads.push("Description");
  for (const [i, label] of heads.entries()) {
    const th = document.createElement("th");
    th.textContent = label;
    if (i === 0) {
      th.className = "check";
      th.scope = "col";
      th.append(el("span", { className: "visually-hidden" }, "Select port"));
    }
    head.append(th);
  }
  $("portsHead").append(head);
  for (const p of r.ports) {
    const tr = document.createElement("tr");
    const tdCheck = document.createElement("td");
    tdCheck.className = "check";
    const cb = document.createElement("input");
    cb.type = "checkbox";
    cb.className = "portPick";
    cb.setAttribute("aria-label", "Select " + p.name);
    cb.dataset.port = p.name;
    tdCheck.append(cb);
    tr.append(tdCheck);
    const name = document.createElement("td");
    name.append(p.name, portTools.uplinkControl(p));
    tr.append(name);
    const roleTd = document.createElement("td");
    const roleEl = document.createElement("select");
    roleEl.setAttribute("aria-label", p.name + " role");
    portCell(roleEl, p.name, "role");
    roleEl.append(...ROLE_NAMES.map((v) => option(v, v[0].toUpperCase() + v.slice(1))));
    roleEl.value = p.role;
    roleEl.addEventListener("change", () => {
      portTools.setRole(p, roleEl.value);
      touch();
      renderFields();
      renderPreview();
      // renderFields() rebuilt the table: keep focus on this port's new Role select.
      const again = [...$("ports").querySelectorAll("select[data-attr='role']")].find((n) => n.dataset.port === p.name);
      if (again) again.focus({ preventScroll: true });
    });
    roleTd.append(roleEl);
    tr.append(roleTd);
    const vlanTd = document.createElement("td");
    const vlanEl = document.createElement("input");
    vlanEl.setAttribute("aria-label", p.name + " vlan");
    portCell(vlanEl, p.name, "vlan");
    vlanEl.value = p.vlan;
    vlanEl.disabled = (p.role === "unused" || p.role === "routed") && !needs(p, "VLAN");
    if (p.role === "trunk") {
      const custom = tkeysR.includes("PORTS") && keys(r.roles.trunk).includes("VLAN");
      vlanEl.placeholder = custom ? "Role input" : tkeysR.includes("VLANS") ? "Create VLANs" : "No VLAN block";
      vlanEl.setAttribute("aria-label", p.name + (custom ? " custom Trunk VLAN input" : " VLANs to create"));
    } else if (p.role === "access") {
      vlanEl.placeholder = "Access VLAN";
    } else {
      vlanEl.placeholder = "";
    }
    vlanEl.addEventListener("input", () => {
      p.vlan = cleanInput(vlanEl, p.name + " VLAN", true);
      touch();
      renderPreview();
    });
    // The ends are trimmed when the field is committed, never while typing.
    vlanEl.addEventListener("change", () => {
      if (trimOnCommit(vlanEl) !== null) p.vlan = vlanEl.value;
    });
    vlanTd.append(vlanEl);
    if (p.role === "trunk") vlanTd.append(portTools.trunkControl(r, p));
    tr.append(vlanTd);
    if (showRouted) {
      if (showIp(p) || showMask(p)) {
        const ipTd = document.createElement("td");
        ipTd.className = "routed-only";
        const ipEl = document.createElement("input");
        ipEl.placeholder = "IP";
        ipEl.disabled = !showIp(p);
        ipEl.value = p.ip || "";
        ipEl.setAttribute("aria-label", p.name + " IP");
        portCell(ipEl, p.name, "ip");
        ipEl.addEventListener("input", () => {
          p.ip = cleanInput(ipEl, p.name + " IP", true);
          touch();
          renderPreview();
        });
        // The ends are trimmed when the field is committed, never while typing.
        ipEl.addEventListener("change", () => {
          if (trimOnCommit(ipEl) !== null) p.ip = ipEl.value;
        });
        ipTd.append(ipEl);
        tr.append(ipTd);
        const maskTd = document.createElement("td");
        maskTd.className = "routed-only";
        const maskEl = document.createElement("input");
        maskEl.placeholder = "Mask";
        maskEl.disabled = !showMask(p);
        maskEl.value = p.mask || "";
        maskEl.setAttribute("aria-label", p.name + " mask");
        portCell(maskEl, p.name, "mask");
        maskEl.addEventListener("input", () => {
          p.mask = cleanInput(maskEl, p.name + " mask", true);
          touch();
          renderPreview();
        });
        // The ends are trimmed when the field is committed, never while typing.
        maskEl.addEventListener("change", () => {
          if (trimOnCommit(maskEl) !== null) p.mask = maskEl.value;
        });
        maskTd.append(maskEl);
        tr.append(maskTd);
      } else {
        const a = document.createElement("td");
        a.className = "muted-cell";
        a.textContent = "—";
        const b = document.createElement("td");
        b.className = "muted-cell";
        b.textContent = "—";
        tr.append(a, b);
      }
    }
    const descTd = document.createElement("td");
    const descEl = document.createElement("input");
    descEl.setAttribute("aria-label", p.name + " description");
    portCell(descEl, p.name, "description");
    descEl.value = p.description || "";
    descEl.addEventListener("input", () => {
      p.description = cleanInput(descEl, p.name + " description");
      touch();
      renderPreview();
    });
    descTd.append(descEl);
    tr.append(descTd);
    $("ports").append(tr);
  }
  portTools.render(r, selectedPorts);
}
// Marks a port table control with its port and attribute (the targets of clickable checks).
function portCell(input, name, attr) {
  input.dataset.port = name;
  input.dataset.attr = attr;
}
function renderBaseline() {
  let description = baseline
    ? baseline.model +
      " · " +
      baseline.version +
      " · " +
      baseline.files.length +
      " files · " +
      size(baseline.files.reduce((n, f) => n + f.blob.size, 0)) +
      (baseline.fingerprint
        ? " · fingerprint " + baseline.fingerprint.digest.slice(0, 12) + "… " +
          (baseline.compare ? baseline.compare.summary : "(recorded by Save project / team package)")
        : "")
    : baselineExpected
      ? "No baseline loaded. The project expects " + baselineExpected.model + " / " + baselineExpected.version +
        (baselineExpected.fingerprint ? " (" + baselineExpected.fingerprint.fileCount + " files, fingerprint recorded)" : "") +
        " — load that sync-export folder in Manage recipes & baseline (Model family and label are filled in from the record); it is compared with the record."
      : "No baseline loaded. Explore the examples, then import a complete sync export in Manage recipes & baseline.";
  $("baselineInfo").textContent = description;
  $("baseDetails").textContent = description;
  renderBaselineHealth();
  $("fileList").textContent = baseline
    ? baseline.files.map((f) => f.path + "  (" + size(f.blob.size) + ")").join("\n")
    : "No files loaded.";
}
// After Open, a team package or an autosave restore with no baseline loaded: the loader's Model
// family and label are set from the project's record, so one folder pick re-attaches it.
function prefillBaselineFields() {
  if (baseline || !baselineExpected) return;
  const m = $("baseModel");
  if ([...m.options].some((o) => o.value === baselineExpected.model)) m.value = baselineExpected.model;
  if (typeof baselineExpected.version === "string" && baselineExpected.version) $("baseVersion").value = baselineExpected.version;
}
function size(n) {
  return n >= 1048576 ? (n / 1048576).toFixed(1) + " MiB" : (n / 1024).toFixed(1) + " KiB";
}
