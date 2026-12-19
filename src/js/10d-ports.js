// Shared Build ports. Recipe data travels with the project. Selection and the inverse of the
// last reviewed change live only for this editing session, never in browser storage.
const portTools = (() => {
  const undo = new WeakMap();
  const roleLabel = (s) => s[0].toUpperCase() + s.slice(1);
  const roleOptions = () => ROLE_NAMES.map((role) => option(role, roleLabel(role)));
  const standardTrunk = (r) => r.roles.trunk.replace(/\r\n/g, "\n") === ROLES.trunk;
  const hasCommands = (r) => keys(r.template).includes("PORTS");
  const count = (n) => n + (n === 1 ? " port" : " ports");
  const maxProfiles = 64;
  const listLimit = 512;
  const validName = (s) => typeof s === "string" && s && s.length <= CONFIG.MAX_PRESET_NAME_CHARS &&
    s === s.trim() && !sanitizeSingleLine(s).changed;
  const record = (v) => v && typeof v === "object" && !Array.isArray(v);
  const validList = (s) => s.length <= listLimit && !/[^0-9 ,\-]/.test(s) && vlans(s);
  const hasTrunkOptions = (p) => !!(p.nativeVlan || p.allowedVlans);

  // These fields are data only. No command text from them goes into a custom template.
  function trunkError(p) {
    if (p.nativeVlan && (!/^[0-9]+$/.test(p.nativeVlan) || !vlan(p.nativeVlan) || isReservedVlan(p.nativeVlan)))
      return "Native VLAN must be one non-reserved VLAN from 1 to 4094.";
    if (p.allowedVlans && !validList(p.allowedVlans))
      return "Allowed VLANs must be a list such as 10,20-30 (1–4094, up to " + listLimit + " characters).";
    return "";
  }
  function trunkCommands(r, p) {
    const error = !standardTrunk(r) && hasTrunkOptions(p)
      ? "This custom Trunk template controls membership. Clear the separate Trunk settings or restore the standard role."
      : trunkError(p);
    const lines = [];
    if (!error && p.nativeVlan) lines.push(" switchport trunk native vlan " + normalizeVlanId(p.nativeVlan));
    if (!error && p.allowedVlans) lines.push(" switchport trunk allowed vlan " + normalizeTrunkVlanList(p.allowedVlans));
    return { lines, error, field: trunkError({ nativeVlan: p.nativeVlan }) || !p.allowedVlans ? "nativeVlan" : "allowedVlans" };
  }
  function profileError(p) {
    if (!record(p) || !Number.isSafeInteger(p.version) || p.version < 1 ||
        !["vlan", "description", "nativeVlan", "allowedVlans"].every((k) => typeof p[k] === "string") ||
        Object.keys(p).some((k) => !["name", "version", "role", "vlan", "description", "nativeVlan", "allowedVlans"].includes(k)))
      return "Invalid profile fields or revision.";
    if (!validName(p.name)) return "Enter a profile name up to " + CONFIG.MAX_PRESET_NAME_CHARS + " characters.";
    if (!ROLE_NAMES.includes(p.role)) return "Choose the base role.";
    if (p.description.length > CONFIG.MAX_DESCRIPTION_CHARS || /[^\x20-\x7e]|{{|}}/.test(p.description))
      return "Use a plain ASCII description without placeholder braces (up to " + CONFIG.MAX_DESCRIPTION_CHARS + " characters).";
    if (p.role !== "trunk" && hasTrunkOptions(p)) return "Only Trunk profiles can specify a native or allowed VLAN.";
    if (p.role === "access" && p.vlan && (!/^\d+$/.test(p.vlan) || !vlan(p.vlan) || isReservedVlan(p.vlan)))
      return "An Access profile takes one non-reserved VLAN from 1 to 4094.";
    if (p.role === "trunk" && p.vlan && !validList(p.vlan)) return "Use a VLAN list such as 10,20-30 (up to " + listLimit + " characters).";
    if (p.role !== "trunk" && p.role !== "access" && p.vlan) return "Only Access and Trunk profiles take VLANs.";
    return trunkError(p);
  }
  function validateRecipe(r) {
    const profiles = r.portProfiles === undefined ? [] : r.portProfiles;
    if (!Array.isArray(profiles) || profiles.length > maxProfiles) throw Error("Invalid port profile list.");
    const seen = new Set();
    for (const p of profiles) {
      const error = profileError(p);
      if (error) throw Error("Invalid port profile. " + error);
      const key = p.name.toLowerCase();
      if (seen.has(key)) throw Error("Duplicate port profile name.");
      seen.add(key);
    }
    for (const p of r.ports) {
      if ((p.uplink !== undefined && typeof p.uplink !== "boolean") ||
          ["nativeVlan", "allowedVlans"].some((k) => p[k] !== undefined && typeof p[k] !== "string") ||
          (hasTrunkOptions(p) && p.role !== "trunk") || trunkError(p))
        throw Error("Invalid uplink or Trunk settings on " + p.name + ".");
    }
    const hw = r.portHardware;
    if (hw !== undefined && (!record(hw) || !["preset", "paste", "manual"].includes(hw.source) ||
        hw.model !== r.model || typeof hw.sku !== "string" ||
        (hw.source === "preset" && !hw.sku) ||
        (hw.sku && !(hw.sku.startsWith("custom:") ? validName(hw.sku.slice(7)) : Object.hasOwn(SKU_PRESETS, hw.sku))) ||
        (hw.source === "preset" && Object.hasOwn(SKU_PRESETS, hw.sku) && !sameNames(SKU_PRESETS[hw.sku], r.interfaces)) ||
        Object.keys(hw).some((k) => !["model", "sku", "source"].includes(k))))
      throw Error("Invalid port hardware provenance.");
  }

  // A preset is a source for the interface list, never an instruction to configure a link.
  function hardwareLabel(hw) {
    if (!hw) return "Recipe interfaces";
    const key = hw.sku.replace(/^custom:/, "");
    if (hw.source === "preset") return (hw.sku.startsWith("custom:") ? "Custom · " : "") + key;
    return (hw.source === "paste" ? "Pasted output" : "Manual list") + (key ? " · compared with " + key : "");
  }
  const sameNames = (a, b) => a.length === b.length && a.every((n, i) => n === b[i]);
  // Use only positions explicitly identified by the built-in preset notes. Shared Gi names
  // alone cannot distinguish copper, combo and SFP interfaces on a user-provided list.
  function presetGroups(sku) {
    const groups = new Map();
    if (!Object.hasOwn(SKU_PRESETS, sku)) return groups;
    const base = sku.split("+")[0], preset = SKU_PRESETS[base];
    if (base.startsWith("IE-93")) {
      groups.set(base.endsWith("4X") ? "10G uplinks" : "1G uplinks", preset.slice(24));
    } else if (/^IE-3[234]00-/.test(base)) {
      groups.set(base.endsWith("2X") ? "10G uplinks" : "SFP uplinks", preset.slice(0, 2));
      if (base.endsWith("8T2S")) groups.set("Base copper", preset.slice(2));
    }
    return groups;
  }
  function loadHardware(r) {
    const key = r.portHardware?.sku || "";
    const preset = resolveSkuPreset(key);
    $("skuPreset").value = preset && sameNames(preset, r.interfaces) ? key : "";
    $("interfaces").dataset.portSource = "";
    $("interfaces").dataset.portReference = key;
    updateDeleteSkuPresetButton();
  }
  async function reviewRemap(r, probe, report, dropMsg) {
    const source = $("interfaces").dataset.portSource;
    const key = $("skuPreset").value || $("interfaces").dataset.portReference || r.portHardware?.sku || "";
    const model = $("recipeModel").value;
    const preset = resolveSkuPreset(key);
    const same = sameNames(r.interfaces, probe.interfaces);
    const hw = (!source || source === "manual") && same && key === (r.portHardware?.sku || "")
      ? (r.portHardware && { ...r.portHardware, model }) : {
      model, sku: key,
      source: source === "paste" ? "paste" : preset && sameNames(preset, probe.interfaces) ? "preset" : "manual",
    };
    if (!dropMsg && !report.added.length && same && model === r.model &&
        hw?.sku === r.portHardware?.sku && hw?.source === r.portHardware?.source) return hw;
    const added = new Set(report.added);
    const body = el("div", { className: "sc-port-remap" },
      el("strong", {}, r.model + " · " + hardwareLabel(r.portHardware) + " → " + model + " · " + hardwareLabel(hw)),
      el("p", {}, count(r.interfaces.length) + " → " + count(probe.interfaces.length) +
        ". Matching names keep their assignments. New interfaces start Unused."),
      dropMsg ? el("p", { className: "sc-port-alert" }, dropMsg.replace(/^Dropped /, "Would drop ")) : null,
      added.size ? el("p", {}, "New interfaces · " + report.added.join(", ")) : null);
    if (preset) {
      const missing = preset.filter((n) => !findPortByName(probe.ports, n));
      const extra = probe.interfaces.filter((n) => switchOverrideIface(n, preset) === null);
      if (missing.length) body.append(el("p", { className: "sc-port-alert" }, "Missing from proposed list · " + missing.join(", ")));
      if (extra.length) body.append(el("p", { className: "sc-port-alert" }, "Outside preset · " + extra.join(", ")));
      if (Object.hasOwn(SKU_PRESET_LABELS, key)) {
        body.append(el("p", {}, "Preset hint · " + SKU_PRESET_LABELS[key]));
        const expected = key.startsWith("IE-93") ? "IE9300" : key.startsWith("IE-31") ? "IE3100" : "IE3x00";
        if (model !== expected) body.append(el("p", { className: "sc-port-alert" },
          "This preset belongs to " + expected + ". The selected recipe family is " + model + ". Cancel to change it."));
      }
    }
    if (probe.ports.length) {
      const marks = el("div", { className: "sc-port-marks" });
      body.append(el("strong", {}, "Which ports are uplinks?"),
        el("p", {}, "Mark uplinks to protect them from profiles. Choose their actual roles on Build. Trunk and Routed ports are always protected."));
      const suggested = presetGroups(key).values().next().value || [];
      if (suggested.length && suggested.every((name) => probe.interfaces.includes(name))) {
        body.append(el("button", { type: "button", className: "sc-port-suggest",
          onclick: () => {
            for (const box of marks.querySelectorAll("input"))
              if (!box.checked && suggested.includes(box.dataset.port)) box.click();
          },
        }, "Mark preset uplinks · " + suggested.map(shortName).join(", ")));
      }
      body.append(marks);
      for (const p of probe.ports) {
        // normalizePorts supplies an example Trunk on index zero. Never carry that guess into a remap.
        if (added.has(p.name)) Object.assign(p, { role: "unused", description: "" });
        const box = el("input", { type: "checkbox", checked: p.uplink, dataPort: p.name,
          onchange: () => { if (box.checked) p.uplink = true; else delete p.uplink; } });
        marks.append(el("label", { className: "check" }, box, p.name + " · " + roleLabel(p.role)));
      }
    }
    body.append(el("p", {}, "Continue Apply? Verify the list, model family and uplinks before exporting."));
    if (!(await showDialog({
      title: dropMsg ? "Drop unmatched port assignments?" : "Review interface changes",
      body, actions: [{ label: "Cancel", value: false },
        { label: dropMsg ? "Drop and apply" : "Apply interfaces", value: true, primary: true, danger: !!dropMsg }],
      onOpen: (dlg) => {
        dlg.classList.add("dlg-wide");
        dlg.querySelector(".dialog-actions button").focus({ preventScroll: true });
      },
    }))) throw Error("Apply cancelled — interface list not changed.");
    // Two different SKUs can have the same names. Start the reviewed layout with a fresh
    // selection, and never offer to undo a batch from the previous hardware.
    undo.delete(r);
    rendered = null;
    return hw || { model, sku: key, source: "manual" };
  }
  $("interfaces").addEventListener("input", () => { $("interfaces").dataset.portSource = "manual"; });

  // Selection has one source of truth: the accessible table checkboxes.
  const picks = () => [...$("ports").querySelectorAll("input.portPick")];
  const selected = () => picks().filter((c) => c.checked).map((c) => c.dataset.port);
  // A switch with its own role can still inherit a shared description or VLAN.
  function protectedLinks(r) {
    const links = new Map();
    for (const p of r.ports) {
      if (p.role === "trunk" || p.role === "routed") links.set(p.name, roleLabel(p.role));
      else if (p.uplink) links.set(p.name, "marked uplink");
    }
    (r.switches || []).forEach((row, i) => {
      for (const [iface, values] of Object.entries(row.ports || {})) {
        const role = String(values?.role || "").toLowerCase();
        if (role !== "trunk" && role !== "routed") continue;
        const name = resolvePortName(iface, r.interfaces);
        if (name && !links.has(name)) links.set(name, roleLabel(role) + " on switch " + (i + 1));
      }
    });
    return links;
  }
  const family = (name) => /^[A-Za-z-]+(?=\d)/.exec(name)?.[0] || "Other";
  const shortName = (name) => name.replace(/^GigabitEthernet(?=\d)/i, "Gi").replace(/^TenGigabitEthernet(?=\d)/i, "Te")
    .replace(/^FastEthernet(?=\d)/i, "Fa");
  let rendered = null, names = [];
  function beforeRender(r) {
    const keep = rendered === r && sameNames(names, r.interfaces);
    rendered = r;
    names = r.interfaces.slice();
    if (!keep) {
      $("bulkRole").value = $("bulkVlan").value = $("portRange").value = "";
      $("portProfile").replaceChildren();
    }
    return keep ? selected() : [];
  }
  function select(list) {
    const wanted = new Set(list);
    for (const c of picks()) c.checked = wanted.has(c.dataset.port);
    syncSelection();
  }
  function syncSelection() {
    const r = current(), all = picks();
    const n = all.filter((c) => c.checked).length;
    const master = $("selectAllPorts");
    master.checked = !!n && n === all.length;
    master.indeterminate = n > 0 && n < all.length;
    master.disabled = !all.length;
    $("portCount").textContent = n + " of " + all.length + " selected";
    const links = [], strip = $("portStrip").children, protection = protectedLinks(r);
    all.forEach((c, i) => {
      const p = r.ports[i], button = strip[i];
      c.closest("tr").classList.toggle("sc-port-selected", c.checked);
      button.setAttribute("aria-pressed", String(c.checked));
      const reason = protection.get(p.name);
      button.classList.toggle("sc-port-link", !!reason);
      const label = roleLabel(p.role) + (p.uplink ? " · uplink" : "");
      button.lastChild.textContent = label;
      button.title = p.name + " · " + label + (reason ? " · protected (" + reason + ")" : "");
      button.setAttribute("aria-label", button.title);
      if (c.checked && reason) links.push(p.name + " (" + reason + ")");
    });
    $("portProtected").hidden = !links.length;
    $("portProtected").textContent = links.length ? "Protected in selection · " + links.join(", ") : "";
  }
  function uplinkControl(p) {
    const input = el("input", { type: "checkbox", checked: p.uplink, ariaLabel: "Mark " + p.name + " as an uplink",
      onchange: () => {
        if (input.checked) p.uplink = true;
        else delete p.uplink;
        syncSelection();
        touch();
      } });
    return el("label", { className: "check sc-port-uplink", title: "Keep this port out of Access candidates and profiles" }, input, "Mark uplink");
  }
  function render(r, checked) {
    $("portHardware").textContent = r.model + " · " + hardwareLabel(r.portHardware);
    const creates = keys(r.template).includes("VLANS");
    const custom = hasCommands(r) && keys(r.roles.trunk).includes("VLAN");
    $("portVlanHint").textContent = "Set role includes the VLAN above for Access or Trunk when filled. " +
      (!creates ? "This recipe has no {{VLANS}} creation block. " : "") +
      (custom ? "Custom Trunk commands also use the VLAN field. Review their effect before applying." :
        (creates ? "Trunk lists here only create VLANs. " : "") +
        (standardTrunk(r) && hasCommands(r) ? "Use Trunk settings to restrict traffic." : ""));
    $("portByRole").replaceChildren(option("", "By role…"), ...roleOptions());
    const types = new Set(r.ports.map((p) => family(p.name)));
    const groups = presetGroups(r.portHardware?.source === "preset" ? r.portHardware.sku : "");
    $("portByMedia").replaceChildren(option("", "Media / type…"), ...[...types].map((t) => option(t, t)),
      ...[...groups.keys()].map((t) => option(t, "Preset · " + t)));
    $("portByMedia").onchange = () => {
      const type = $("portByMedia").value;
      if (type) select(groups.get(type) || r.ports.filter((p) => family(p.name) === type).map((p) => p.name));
      $("portByMedia").value = "";
    };
    $("portStrip").replaceChildren(...r.ports.map((p, i) => el("button", {
      type: "button", dataPort: p.name, tabIndex: i ? -1 : 0,
      onclick: () => {
        const cb = picks()[i];
        cb.checked = !cb.checked;
        syncSelection();
      },
    }, el("span", {}, shortName(p.name)), el("small"))));
    select(checked);
    renderProfiles(r);
    const last = undo.get(r);
    if (last && !sameNames(last.names, r.interfaces)) undo.delete(r);
    $("undoPortChange").disabled = !undo.has(r);
    $("portCsvUndo").hidden = undo.get(r)?.label !== "Port CSV";
    $("portUndoNote").textContent = undo.has(r) ? last.label + " · " + count(last.changes.length) : "";
  }
  $("portStrip").onfocusin = (ev) => {
    const active = ev.target.closest("button");
    for (const btn of $("portStrip").children) btn.tabIndex = btn === active ? 0 : -1;
  };
  $("portStrip").onkeydown = (ev) => {
    const buttons = [...$("portStrip").children], i = buttons.indexOf(ev.target);
    if (i < 0) return;
    const cols = buttons.findIndex((b) => b.offsetTop !== buttons[0].offsetTop);
    const next = { ArrowLeft: i - 1, ArrowRight: i + 1, Home: 0, End: buttons.length - 1,
      ArrowUp: i - (cols > 0 ? cols : 1), ArrowDown: i + (cols > 0 ? cols : 1) }[ev.key];
    if (next === undefined) return;
    ev.preventDefault();
    if (buttons[next]) buttons[next].focus();
  };
  $("ports").addEventListener("change", (e) => { if (e.target.matches(".portPick")) syncSelection(); });
  $("selectAllPorts").onchange = () => select($("selectAllPorts").checked ? current().ports.map((p) => p.name) : []);
  $("portClear").onclick = () => select([]);
  $("portCandidates").onclick = () => {
    const links = protectedLinks(current());
    select(current().ports.filter((p) => !links.has(p.name)).map((p) => p.name));
  };
  $("portByRole").onchange = () => {
    const role = $("portByRole").value;
    if (role) select(current().ports.filter((p) => p.role === role).map((p) => p.name));
    $("portByRole").value = "";
  };

  // Bare numbers are positions, named ranges are consecutive suffixes within one family/slot.
  // Check every member first. Never turn a missing port into a smaller, silent selection.
  function rangeNames(text, interfaces) {
    const out = new Set();
    for (const part of text.split(",")) {
      const token = part.trim(), exact = resolvePortName(token, interfaces);
      if (exact) { out.add(exact); continue; }
      const pos = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(token);
      const span = /^([A-Za-z][A-Za-z-]*(?:\d+\/)*)(\d+)\s*-\s*([A-Za-z][A-Za-z-]*(?:\d+\/)*)?(\d+)$/.exec(token);
      if (!pos && !span) throw Error("Unknown interface or range “" + token + "”.");
      const start = pos ? +pos[1] : +span[2], end = pos ? +(pos[2] || pos[1]) : +span[4];
      if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end) || end < start || end - start >= interfaces.length ||
          (span && span[3] && span[1].toLowerCase() !== span[3].toLowerCase())) throw Error("Check range “" + token + "”.");
      for (let n = start; n <= end; n++) {
        const name = pos ? interfaces[n - 1] : resolvePortName(span[1] + n, interfaces);
        if (!name) throw Error("Missing or ambiguous port " + (pos ? n : span[1] + n) + ".");
        out.add(name);
      }
    }
    return out;
  }
  $("selectPortRange").onclick = () => {
    try {
      select(rangeNames($("portRange").value, current().interfaces));
      $("portRange").removeAttribute("aria-invalid");
    } catch (e) {
      $("portRange").setAttribute("aria-invalid", "true");
      message(e.message + " Selection unchanged.");
    }
  };
  $("portRange").onkeydown = (e) => { if (e.key === "Enter") $("selectPortRange").click(); };

  // Build candidates off the live recipe: generate() normalizes routed addresses in place.
  const clonePorts = (ports) => ports.map((p) => ({ ...p }));
  const probeRecipe = (r, ports) => ({ ...r, roles: { ...r.roles }, ports: clonePorts(ports) });
  function setRole(p, role, r = current()) {
    p.role = role;
    if (!roleAcceptsPortValue(r, role, "ip")) p.ip = "";
    if (!roleAcceptsPortValue(r, role, "mask")) p.mask = "";
    if (role !== "trunk") {
      delete p.nativeVlan;
      delete p.allowedVlans;
    }
  }
  function bulk(kind) {
    const r = current(), ports = clonePorts(r.ports), picked = new Set(selected());
    const profile = kind === "profile" ? selectedProfile(r) : null;
    if (kind === "profile" && !profile) return message("Choose a profile first.");
    const role = profile ? profile.role : $("bulkRole").value;
    const value = profile ? profile.vlan : $("bulkVlan").value.trim();
    if (!picked.size) return message("Check one or more ports first.");
    if (kind !== "vlan" && !ROLE_NAMES.includes(role)) return message("Choose a role first.");
    if (kind === "vlan" && !value) return message("Enter a VLAN or VLAN list first.");
    if (singleLineBad(value)) return message("VLAN must be on one line (no line breaks or tabs).");
    const skipped = [], protection = protectedLinks(r);
    for (const p of ports) {
      if (!picked.has(p.name)) continue;
      if (profile && protection.has(p.name)) {
        skipped.push(p.name + " (protected · " + protection.get(p.name) + ")");
        continue;
      }
      if (kind !== "vlan") setRole(p, role);
      if (p.role === "access" || p.role === "trunk") {
        if (value) p.vlan = value;
      } else if (kind === "vlan") skipped.push(p.name + " (" + roleLabel(p.role) + ")");
      if (profile) {
        if (!p.description) p.description = profile.description;
        if (profile.nativeVlan) p.nativeVlan = profile.nativeVlan;
        if (profile.allowedVlans) p.allowedVlans = profile.allowedVlans;
      }
    }
    const label = profile ? profileLabel(profile) : kind === "vlan" ? "Bulk VLAN" : "Set role to " + roleLabel(role);
    return review(r, ports, { label, skipped, picked, allowMissingAddress: kind !== "vlan" && role === "routed" });
  }
  function csv(text) {
    const r = current();
    const parsed = parseCsv(text);
    const result = applyPortCsv(probeRecipe(r, r.ports), text);
    const errors = [...new Set([...(parsed.errors || []), ...result.errors])];
    const columns = parsed.header.map((h) => Object.hasOwn(PORT_CSV_COLUMNS, h) ? PORT_CSV_COLUMNS[h] : null);
    const sources = new Map();
    const nameIndex = columns.indexOf("name");
    if (nameIndex >= 0 && parsed.rows.length <= MAX_PORTS) parsed.rows.forEach((cells, i) => {
      const name = resolvePortName(cells[nameIndex], r.interfaces);
      const source = "Row " + (i + 1);
      if (cells.length > columns.length) errors.push(source + " has extra cells. Quote comma-separated VLAN lists.");
      if (!name) return;
      sources.set(name, source);
      if (!result.ports) return;
      const p = findPortByName(result.ports, name);
      if (!p) return;
      const prev = findPortByName(r.ports, name);
      if (prev?.role !== p.role && p.role !== "trunk") {
        delete p.nativeVlan;
        delete p.allowedVlans;
      }
      // Unchanged dormant fields in a Copy table round trip are not new assignments.
      const supplied = (key) => !!cells[columns.indexOf(key)] && (prev?.role !== p.role || prev[key] !== p[key]);
      if (["ip", "mask"].some((attr) => supplied(attr) && !roleAcceptsPortValue(r, p.role, attr)))
        errors.push(source + " · " + name + " needs the Routed role for an IP or mask.");
      if (!roleAcceptsPortValue(r, p.role, "vlan") && supplied("vlan"))
        errors.push(source + " · " + name + " needs the Access or Trunk role for a VLAN.");
    });
    if (errors.length) {
      const located = errors.map((e) => {
        const hit = [...sources].find(([name]) => e.startsWith(name + ":"));
        return hit ? hit[1] + " · " + e : e;
      });
      message("Port CSV not applied, nothing changed. " + located[0]);
      return infoDialog("Port CSV not applied", el("div", { className: "sc-port-review" },
        el("p", {}, "No ports changed. Row numbers count data rows after the header."),
        el("ul", {}, located.map((e) => el("li", {}, e)))));
    }
    return review(r, result.ports, { label: "Port CSV", sources, picked: new Set(sources.keys()), ignored: result.ignored });
  }

  const attrs = PORT_ATTRS;
  function changesFor(before, after) {
    const changes = [];
    before.forEach((p, i) => {
      const next = after[i];
      const fields = attrs.filter((k) => (p[k] || "") !== (next[k] || ""))
        .map((k) => ({ key: k, from: p[k], to: next[k] }));
      if (fields.length) changes.push({ name: p.name, fields });
    });
    return changes;
  }
  // Identify existing issues by target and message. A changed line number in a file-level
  // diagnostic is not a new problem caused by a port being inserted higher in the file.
  function compareFindings(before, after, sources, changes, prefix = "") {
    const key = (text) => text.replace(/^(Generated editcontent\.txt line )\d+/, "$1#");
    const existing = new Set(before.errors.map(key));
    const added = [];
    for (const f of after.findings) {
      if (f.level !== "error") continue;
      // Two different bad IPs can produce the identical message. Never accept a freshly
      // invalid cell just because the one being replaced was already invalid.
      if (existing.has(key(f.text)) && !changes.some((c) => c.name === f.where?.name &&
          c.fields.some((field) => field.key === f.where.attr))) continue;
      const src = sources.get(f.where?.name);
      const rows = src || (sources.size ? [...sources.values()].join(", ") : "");
      added.push({ text: prefix + (rows ? rows + " · " : "") + f.text, where: f.where });
    }
    return added;
  }
  function commandDiff(before, after) {
    if (before === after) return el("p", { className: "muted" }, "No generated lines change for this recipe.");
    const diff = lineDiff(before, after);
    const side = (title, op, text) => {
      const pre = el("pre", { tabIndex: 0, ariaLabel: title + " commands" });
      if (diff) {
        let context = "", shown = -1, last = -1;
        for (const [i, line] of diff.entries()) {
          if (line.t === " " && /^\s*interface /i.test(line.s)) {
            context = line.s;
            last = i;
          }
          if (line.t !== op) continue;
          if (last !== shown) {
            pre.append("  " + context + "\n");
            shown = last;
          }
          pre.append(op + " " + line.s + "\n");
        }
        if (!pre.childNodes.length) pre.textContent = "—";
      } else pre.textContent = text;
      return el("div", {}, el("strong", {}, title), pre);
    };
    return el("div", { className: "sc-port-diff" }, side("Before", "-", before), side("After", "+", after));
  }
  async function review(r, ports, opts) {
    const { label, picked, skipped = [], sources = new Map(), ignored = [] } = opts;
    const changes = changesFor(r.ports, ports);
    if (!changes.length) return message(label + " · no changes." + (skipped.length ? " Skipped " + skipped.join(", ") + "." : "") +
      (ignored.length ? " Ignored columns · " + ignored.join(", ") + "." : ""));
    const old = probeRecipe(r, r.ports), next = probeRecipe(r, ports);
    const before = generate(old), after = generate(next);
    const added = compareFindings(before, after, sources, changes);
    // A shared edit can also invalidate an inherited value, e.g. a list on a switch that
    // overrides Trunk with Access. Compare the resolved rows, never write to switch overrides.
    if (!added.length) (r.switches || []).forEach((row, i) => {
      const oldRow = switchRowRecipe(old, row).rr, newRow = switchRowRecipe(next, row).rr;
      const issues = compareFindings(generate(oldRow), generate(newRow), sources, changesFor(oldRow.ports, newRow.ports), "Switch " + (i + 1) + " · ");
      added.push(...issues);
    });
    const draft = added.length && opts.allowMissingAddress && added.every(({ where }) =>
      where?.kind === "port" && ["ip", "mask"].includes(where.attr) &&
      !findPortByName(ports, where.name)?.[where.attr]);
    const blocked = added.length > 0 && !draft;
    const protection = protectedLinks(r);
    const atRisk = changes.filter((c) => protection.has(c.name));
    const roles = (list) => ROLE_NAMES.map((role) => roleLabel(role) + " " + list.filter((p) => picked.has(p.name) && p.role === role).length).join(" · ");
    const body = el("div", { className: "sc-port-review" },
      el("strong", {}, count(changes.length) + " would change · " + picked.size + (sources.size ? " CSV rows" : " selected")),
      el("p", {}, "Before · " + roles(r.ports)), el("p", {}, "After · " + roles(ports)),
      skipped.length ? el("p", {}, "Skipped · " + skipped.join(", ")) : null,
      ignored.length ? el("p", { className: "sc-port-alert" }, "Ignored columns · " + ignored.join(", ")) : null,
      sources.size ? el("small", {}, "Row numbers count data rows after the header.") : null);
    if (added.length) {
      body.append(el("p", { className: "sc-port-error" }, "New errors · " + added.length + (draft
        ? ". Supply each routed address before export. Keep as draft accepts these incomplete ports."
        : ". Nothing applied. Correct the input and try again.")),
        el("ul", {}, added.map((f) => el("li", {}, f.text))));
    }
    if (before.errors.length) body.append(el("details", {}, el("summary", {}, "Existing errors · " + before.errors.length),
      el("ul", {}, before.errors.map((s) => el("li", {}, s)))));
    const notes = after.warnings.filter((s) => !before.warnings.includes(s));
    if (notes.length) body.append(el("ul", { className: "sc-port-alert" }, notes.map((s) => el("li", {}, s))));
    const ack = el("input", { type: "checkbox" });
    if (atRisk.length) {
      body.append(el("p", { className: "sc-port-alert" }, "Protected links affected · " +
        atRisk.map((p) => p.name + " (" + protection.get(p.name) + ")").join(", ")));
      if (!blocked) body.append(el("label", { className: "check" }, ack, "Include these protected links in this change"));
    }
    body.append(el("details", {}, el("summary", {}, "Changed fields by interface"),
      el("ul", {}, changes.map((c) => el("li", {}, (sources.has(c.name) ? sources.get(c.name) + " · " : "") +
        c.name + " · " + c.fields.map((f) => f.key + " " + (f.from || "—") + " → " + (f.to || "—")).join(", "))))),
      commandDiff(before.text, after.text));
    const title = blocked ? label + " not applied" : "Review · " + label;
    if (blocked) message(title + ". Nothing changed. " + added[0].text);
    const ok = await showDialog({
      title, body,
      actions: blocked ? [{ label: "Close", value: false }] : [{ label: "Cancel", value: false },
        { label: draft ? "Keep as draft" : "Apply changes", value: true, primary: true, disabled: !!atRisk.length }],
      onOpen: (dlg) => {
        dlg.classList.add("dlg-wide");
        ack.onchange = () => { dlg.querySelector(".dialog-actions .primary").disabled = !ack.checked; };
        dlg.querySelector(".dialog-actions button").focus({ preventScroll: true });
      },
    });
    if (blocked) return;
    if (!ok) return message(label + " cancelled. No ports changed.");
    // A later description edit need not block a VLAN undo. A later address edit must
    // prevent a role undo from hiding that address or binding it to a different role.
    for (const change of changes) {
      const p = findPortByName(ports, change.name);
      const watch = new Set(change.fields.map((f) => f.key));
      if (watch.has("role")) for (const k of attrs) if (k !== "description") watch.add(k);
      if ([...watch].some((k) => k !== "description")) watch.add("role");
      change.expected = Object.fromEntries([...watch].map((k) => [k, p[k]]));
    }
    undo.set(r, { label, names: r.interfaces.slice(), changes });
    r.ports = ports;
    touch();
    renderFields();
    renderPreview();
    if (label === "Port CSV") csvPreviewPorts();
    message(label + (draft ? " kept as a draft. " : " applied. ") + count(changes.length) + " changed. Review the preview before export.");
  }
  $("undoPortChange").onclick = () => {
    const r = current(), last = undo.get(r);
    if (!last) return;
    const next = clonePorts(r.ports);
    for (const change of last.changes) {
      const p = findPortByName(next, change.name);
      if (!p || Object.entries(change.expected).some(([key, value]) => p[key] !== value))
        return message("Cannot undo safely. " + change.name + " changed again. No ports changed.");
      for (const { key, from } of change.fields) {
        if (from === undefined) delete p[key];
        else p[key] = from;
      }
    }
    undo.delete(r);
    r.ports = next;
    touch();
    renderFields();
    renderPreview();
    if (last.label === "Port CSV") csvPreviewPorts();
    message("Undid " + last.label + " on " + count(last.changes.length) + ".");
  };

  // Profiles copy defaults into the current port table. Editing a profile is independent of
  // assignments already reviewed, and no address is ever cloned across Routed interfaces.
  const profileLabel = (p) => p.name + " · v" + p.version + " · " + roleLabel(p.role);
  const selectedProfile = (r) => (r.portProfiles || []).find((p) => p.name === $("portProfile").value);
  function renderProfiles(r, wanted = $("portProfile").value) {
    const profiles = r.portProfiles || [];
    $("portProfile").replaceChildren(option("", "Choose a profile…"), ...profiles.map((p) => option(p.name, profileLabel(p))));
    $("portProfile").value = profiles.some((p) => p.name === wanted) ? wanted : "";
    const p = selectedProfile(r);
    $("editPortProfile").disabled = $("applyPortProfile").disabled = !p;
    $("portProfileHint").textContent = (p ? [p.vlan && "VLAN " + p.vlan, p.nativeVlan && "Native " + p.nativeVlan,
      p.allowedVlans && "Allowed " + p.allowedVlans, p.description].filter(Boolean).join(" · ") + " " : "") +
      "Profiles skip Trunk, Routed and marked uplinks, and keep existing descriptions.";
  }
  const field = (title, control) => el("label", {}, el("span", {}, title), control);
  const input = (id, value) => el("input", { id, value: value || "", type: "text", autocomplete: "off" });
  function trunkFields(p) {
    const native = input("portNativeVlan", p?.nativeVlan), allowed = input("portAllowedVlans", p?.allowedVlans);
    return {
      box: el("div", { className: "sc-port-pair" }, field("Native VLAN (optional)", native), field("Allowed VLANs (optional)", allowed)),
      values: () => ({ nativeVlan: native.value.trim(), allowedVlans: allowed.value.trim() }),
    };
  }
  // Keep the dialog open for invalid values. Each update rechecks the complete candidate.
  function editDialog(title, body, label, check, remove = false) {
    const error = el("p", { className: "sc-port-error", role: "status" });
    body.append(error);
    return showDialog({
      title, body,
      actions: [...(remove ? [{ label: "Delete profile", value: "delete", aside: true, danger: true }] : []),
        { label: "Cancel", value: false }, { label, value: true, primary: true }],
      onOpen: (dlg) => {
        const update = () => {
          error.textContent = check();
          dlg.querySelector(".dialog-actions button.primary").disabled = !!error.textContent;
        };
        body.addEventListener("input", update);
        body.addEventListener("change", update);
        update();
        body.querySelector("input").focus();
      },
    });
  }
  async function editProfile(existing) {
    const r = current(), profiles = r.portProfiles || [];
    if (!existing && profiles.length >= maxProfiles) return message("This recipe has the maximum of " + maxProfiles + " port profiles.");
    const name = input("portProfileName", existing?.name);
    const role = el("select", { id: "portProfileRole" }, option("", "Choose a role…"), roleOptions());
    role.value = existing?.role || "";
    const desc = input("portProfileDescription", existing?.description), vlan = input("portProfileVlan", existing?.vlan);
    const vlanBox = field("VLAN", vlan), trunk = trunkFields(existing);
    const body = el("div", { className: "sc-port-form" },
      field("Profile name", name), field("Base role", role), vlanBox, trunk.box, field("Default description", desc),
      el("small", {}, "Blank values keep current settings. Descriptions only fill empty fields. Commands come from this recipe’s roles. Saving a profile leaves existing assignments alone."));
    let profile;
    const result = await editDialog(existing ? "Edit " + profileLabel(existing) : "New port profile", body, "Save profile", () => {
      const isTrunk = role.value === "trunk";
      vlanBox.hidden = !isTrunk && role.value !== "access";
      vlanBox.firstChild.textContent = isTrunk ? "VLANs to create (optional)" : "Access VLAN (optional)";
      trunk.box.hidden = !isTrunk || ((!standardTrunk(r) || !hasCommands(r)) && !hasTrunkOptions(existing || {}));
      profile = {
        name: name.value.trim(), version: (existing?.version || 0) + 1,
        role: role.value, vlan: vlanBox.hidden ? "" : vlan.value.trim(), description: desc.value,
        ...(trunk.box.hidden ? { nativeVlan: "", allowedVlans: "" } : trunk.values()),
      };
      return profileError(profile) || trunkCommands(r, profile).error ||
        (profiles.some((p) => p !== existing && p.name.toLowerCase() === profile.name.toLowerCase()) ? "Choose a unique profile name." : "");
    }, !!existing);
    if (result === "delete") {
      if (!await confirmDialog("Delete port profile?", "Remove " + profileLabel(existing) + " from this recipe? Assigned ports stay as they are.", { ok: "Delete", danger: true })) return;
      r.portProfiles = profiles.filter((p) => p !== existing);
    } else if (result) r.portProfiles = existing ? profiles.map((p) => p === existing ? profile : p) : profiles.concat(profile);
    else return;
    touch();
    renderProfiles(r, result === "delete" ? "" : profile.name);
    message(result === "delete" ? "Profile deleted. Port assignments unchanged." : "Saved " + profileLabel(profile) + " in this recipe.");
  }
  $("portProfile").onchange = () => renderProfiles(current());
  $("newPortProfile").onclick = () => editProfile(null);
  $("editPortProfile").onclick = () => editProfile(selectedProfile(current()));
  $("applyPortProfile").onclick = () => bulk("profile");

  function trunkControl(r, p) {
    const btn = el("button", {
      type: "button", className: "sc-port-trunk", ariaLabel: "Trunk settings for " + p.name,
      onclick: () => editTrunk(r, p),
    }, "Trunk settings");
    portCell(btn, p.name, "trunkSettings");
    const settings = [p.nativeVlan && "Native " + p.nativeVlan, p.allowedVlans && "Allowed " + p.allowedVlans].filter(Boolean);
    return el("div", { className: "sc-port-options" }, btn, settings.length ? el("small", {}, settings.join(" · ")) : null);
  }
  async function editTrunk(r, port) {
    const vlan = input("portCreateVlans", port.vlan);
    const trunk = trunkFields(port), standard = standardTrunk(r), emits = hasCommands(r);
    const creation = el("pre"), membership = el("pre");
    const body = el("div", { className: "sc-port-form" },
      field("VLANs to create", vlan),
      el("small", {}, "Creates Layer-2 VLANs through {{VLANS}}. The standard Trunk role sets no traffic restriction from this field."),
      creation,
      standard && emits ? el("small", {}, "Allowed VLANs limit traffic. Native and allowed settings create no VLANs. Leave either blank to emit no command for it.")
        : el("small", {}, !emits ? "This template emits no port commands." :
          "Custom Trunk commands control membership. Check how they use {{VLAN}}. Clear separate settings before using this template."),
      trunk.box, membership);
    trunk.box.hidden = (!standard || !emits) && !hasTrunkOptions(port);
    const ports = clonePorts(r.ports), p = findPortByName(ports, port.name);
    const ok = await editDialog("Trunk · " + port.name, body, "Review changes", () => {
      p.vlan = vlan.value.trim();
      const settings = trunk.values();
      for (const [k, v] of Object.entries(settings)) {
        if (v) p[k] = v;
        else delete p[k];
      }
      const cmds = trunkCommands(r, p);
      const bad = p.vlan && !validList(p.vlan);
      const ids = bad ? [] : [...new Set(parseVlanList(p.vlan))].filter((id) => !isReservedVlan(id)).sort((a, b) => a - b);
      creation.textContent = !keys(r.template).includes("VLANS") ? "No {{VLANS}} creation block." :
        ids.length ? formatVlansBlock(ids) : "No VLAN lines from this field.";
      membership.textContent = !emits ? "No {{PORTS}} block." : !standard ? r.roles.trunk :
        [" switchport mode trunk", ...cmds.lines].join("\n");
      return bad ? "Enter a creation list such as 10,20-30 (up to " + listLimit + " characters)." :
        !emits && hasTrunkOptions(p) ? "Clear both settings or add {{PORTS}} to the template." : cmds.error;
    });
    if (ok) return review(r, ports, { label: "Trunk settings", picked: new Set([port.name]) });
  }
  return { validateRecipe, loadHardware, reviewRemap, beforeRender, render, select, uplinkControl,
    setRole, standardTrunk, trunkControl, trunkCommands, bulk, csv };
})();
