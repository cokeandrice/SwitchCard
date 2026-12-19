// --- Persistence (project / package / autosave) ---
function project() {
  return projectPayload();
}
// Structural migrations always run. Legacy CLI rewrites only for project schema v1/v2.
// Current-format (v3+) loads are lossless: templates and roles are never rewritten.
function migrateRecipe(r, opts) {
  opts = opts || {};
  const notes = opts.notes || null;
  const allowLegacyCli = !!opts.allowLegacyCli;
  if (r && r.model === "IE3400") {
    r.model = "IE3x00";
    if (notes) notes.push('Model "IE3400" renamed to "IE3x00".');
  }
  // v0.6.0 fields: an unknown value is reset with a note rather than refusing the workspace.
  if (r && r.mgmtInterface !== undefined && !CONFIG.MGMT_INTERFACE_MODES.includes(r.mgmtInterface)) {
    if (notes) notes.push('Unknown management interface type "' + commentSafe(String(r.mgmtInterface), 20) + '" reset to SVI.');
    delete r.mgmtInterface;
  }
  if (r && r.mgmtSources !== undefined && typeof r.mgmtSources !== "string") {
    if (notes) notes.push("Invalid management source commands replaced with the default block.");
    delete r.mgmtSources;
  }
  ensureRoles(r);
  if (allowLegacyCli) {
    const legacyAccess =
      "interface {{INTERFACE}}\n description {{DESCRIPTION}}\n switchport mode access\n switchport access vlan {{VLAN}}\n no shutdown\n!";
    const legacyTrunk =
      "interface {{INTERFACE}}\n description {{DESCRIPTION}}\n switchport mode trunk\n switchport trunk allowed vlan {{VLAN}}\n no shutdown\n!";
    if (r.roles && r.roles.access === legacyAccess) {
      r.roles.access = ROLES.access;
      if (notes)
        notes.push(
          "Legacy Access role template updated (added spanning-tree portfast + bpduguard).",
        );
    }
    if (r.roles && r.roles.trunk === legacyTrunk) {
      r.roles.trunk = ROLES.trunk;
      if (notes)
        notes.push(
          "Legacy Trunk role template updated (removed switchport trunk allowed vlan).",
        );
    }
    if (
      typeof r.template === "string" &&
      !r.template.includes("{{VLANS}}")
    ) {
      // Whole-line "vlan {{MGMT_VLAN}}" only, never a substring (so "no vlan ..." is untouched).
      const vlanLine = /^[ \t]*vlan \{\{MGMT_VLAN\}\}[ \t]*$/m;
      if (vlanLine.test(r.template)) {
        r.template = r.template.replace(vlanLine, "{{VLANS}}");
        if (notes)
          notes.push(
            "Replaced whole-line vlan {{MGMT_VLAN}} with {{VLANS}} (legacy schema).",
          );
      }
    }
  }
  if (Array.isArray(r.ports)) {
    for (const p of r.ports) {
      // Do NOT coerce unknown roles to "unused"; validateProject rejects them instead.
      if (p && typeof p.ip !== "string") p.ip = "";
      if (p && typeof p.mask !== "string") p.mask = "";
    }
  }
  return r;
}
// Shared check for project open, team package, autosave restore and Apply.
// Templates/roles may contain LF, CRLF and tab; single-line fields may not.
function recipeTextIssue(r) {
  // Templates / role templates: hard refusal (multi-line command injection risk).
  let hit = findInvisibleChar(r.template);
  if (hit) return invisibleCharMessage("template", hit);
  for (const k of ROLE_NAMES) {
    hit = findInvisibleChar((r.roles && r.roles[k]) || "");
    if (hit) return invisibleCharMessage(k + " role template", hit);
  }
  hit = findInvisibleChar(typeof r.mgmtSources === "string" ? r.mgmtSources : "");
  if (hit) return invisibleCharMessage("management source commands", hit);
  return "";
}
// Single-line fields are cleaned with a note instead of refusing the
// whole workspace (a pasted zero-width character must never brick autosave / backups).
function sanitizeRecipeFields(r, notes, rname) {
  const fix = (label, v, trim = false) => {
    const c = sanitizeSingleLine(v);
    if (trim) c.text = c.text.trim();
    if (c.text !== v) notes.push(rname + ": removed invisible/control characters or surrounding spaces from " + label + ".");
    return c.text;
  };
  const nm = fix("the recipe name", r.name).trim();
  if (nm.length > CONFIG.MAX_RECIPE_NAME_CHARS) {
    notes.push(rname + ": recipe name shortened to " + CONFIG.MAX_RECIPE_NAME_CHARS + " characters.");
    r.name = nm.slice(0, CONFIG.MAX_RECIPE_NAME_CHARS);
  } else if (!nm) {
    notes.push(rname + ": empty recipe name replaced with \"Recipe\".");
    r.name = "Recipe";
  } else r.name = nm;
  for (const k of Object.keys(r.values)) r.values[k] = fix("value " + k, r.values[k], true); // every value is trimmed
  r.firmware = r.firmware.map((f) => fix("a firmware label", f, true));
  for (const x of r.ports) {
    x.description = fix("port " + x.name + " description", x.description);
    if (typeof x.ip === "string") x.ip = fix("port " + x.name + " IP", x.ip, true);
    if (typeof x.mask === "string") x.mask = fix("port " + x.name + " mask", x.mask, true);
    x.vlan = fix("port " + x.name + " VLAN", x.vlan, true);
    if (x.role === "trunk") x.vlan = normalizeTrunkVlanList(x.vlan);
    if (x.role === "access") x.vlan = normalizeVlanId(x.vlan);
  }
}
function validateProject(p) {
  if (
    !p ||
    p.format !== CONFIG.PROJECT_FORMAT ||
    ![1, 2, 3, 4, 5, 6].includes(p.version) ||
    !Array.isArray(p.recipes) ||
    !p.recipes.length ||
    p.recipes.length > MAX_RECIPES
  )
    throw Error("Not a supported SwitchCard project.");
  const migrationNotes = [];
  const allowLegacyCli = p.version === 1 || p.version === 2;
  for (const r of p.recipes) {
    if (!r || typeof r !== "object")
      throw Error("The project contains an invalid recipe.");
    // Reject malformed commands before ensureRoles can substitute a default.
    if (r.roles !== undefined && (!r.roles || typeof r.roles !== "object" || Array.isArray(r.roles) ||
      ROLE_NAMES.some((k) => Object.hasOwn(r.roles, k) && typeof r.roles[k] !== "string")))
      throw Error("The project contains an invalid port role template.");
    if (p.version >= 3 && ROLE_NAMES.some((k) => typeof r.roles?.[k] !== "string")) {
      if (p.version >= 6) throw Error("The project is missing a port role template.");
      migrationNotes.push("Missing legacy port role templates were filled with defaults. Review every role before export.");
    }
    migrateRecipe(r, { allowLegacyCli, notes: migrationNotes });
  }
  if (p.baseline && p.baseline.model === "IE3400") {
    p.baseline.model = "IE3x00";
    migrationNotes.push('Baseline model "IE3400" renamed to "IE3x00".');
  }
  p._migrationNotes = migrationNotes;
  const ids = new Set();
  for (const r of p.recipes) {
    if (
      !r ||
      typeof r.id !== "string" ||
      ids.has(r.id) ||
      typeof r.name !== "string" ||
      !CONFIG.MODELS.includes(r.model) ||
      typeof r.template !== "string" ||
      typeof r.example !== "boolean" ||
      !Array.isArray(r.firmware) ||
      !r.firmware.every((x) => typeof x === "string") ||
      !Array.isArray(r.interfaces) ||
      !r.interfaces.every(
        (x) => typeof x === "string" && /^[A-Za-z][A-Za-z0-9/.:_-]*$/.test(x),
      ) ||
      new Set(r.interfaces.map((x) => x.toLowerCase())).size !== r.interfaces.length ||
      !r.roles ||
      !ROLE_NAMES.every((k) => typeof r.roles[k] === "string") ||
      !r.values ||
      typeof r.values !== "object" ||
      Array.isArray(r.values) ||
      !Object.values(r.values).every((x) => typeof x === "string") ||
      !Array.isArray(r.ports) ||
      !r.ports.every(
        (x) =>
          x &&
          typeof x.name === "string" &&
          ROLE_NAMES.includes(x.role) &&
          typeof x.vlan === "string" &&
          typeof x.description === "string" &&
          (x.ip === undefined || typeof x.ip === "string") &&
          (x.mask === undefined || typeof x.mask === "string"),
      )
    )
      throw Error("The project contains an invalid recipe.");
    validateFieldSpecs(r);
    portTools.validateRecipe(r);
    // Reject control characters (CR/LF/tab) in saved port VLANs; normalize
    // valid trunk lists to canonical comma-joined form. Applies to project open,
    // team package import and autosave restore (all go through validateProject).
    for (const x of r.ports) {
      if (hasVlanControlChars(x.vlan))
        throw Error(
          "Port " +
            x.name +
            ": saved VLAN contains control characters (line breaks/tabs). Fix the file and reload.",
        );
      if (x.role === "trunk") x.vlan = normalizeTrunkVlanList(x.vlan);
      // canonical access VLAN ("007 " -> "7")
      if (x.role === "access") x.vlan = normalizeVlanId(x.vlan);
    }
    // Invisible characters, reserved value keys, name limits.
    if (
      (r.provenanceComments !== undefined && typeof r.provenanceComments !== "boolean") ||
      (r.defaultInterface !== undefined && typeof r.defaultInterface !== "boolean")
    )
      throw Error("The project contains an invalid recipe option.");
    const rname = 'Recipe "' + commentSafe(r.name, 60) + '"';
    for (const k of [...CONFIG.RESERVED_VALUE_KEYS, ...CONFIG.DERIVED_KEYS]) {
      if (!Object.hasOwn(r.values, k)) continue;
      // Never refuse the workspace for these; drop them (generate ignores them anyway).
      migrationNotes.push(
        rname + ": dropped " + (r.values[k] !== "" ? "non-empty " : "empty ") + "reserved value key {{" + k + "}} (SwitchCard fills this placeholder itself; it cannot be a recipe value).",
      );
      delete r.values[k];
    }
    const textIssue = recipeTextIssue(r);
    if (textIssue) throw Error(rname + ": " + textIssue + " Fix the file and reload.");
    sanitizeRecipeFields(r, migrationNotes, rname);
    validateSwitchRows(r, migrationNotes, rname);
    validateCardJobs(r, migrationNotes);
    validateFieldTests(r, migrationNotes); // switch list (v0.8.0): optional
    // Export history (v0.7.0): optional; every entry must be self-consistent or it is dropped.
    if (r.exports !== undefined) {
      if (!r.exports || typeof r.exports !== "object" || Array.isArray(r.exports)) {
        migrationNotes.push(rname + ": invalid export history dropped.");
        r.exports = {};
      } else {
        const clean = {};
        let dropped = 0;
        for (const [k, e] of Object.entries(r.exports)) {
          if (
            e && typeof e === "object" && typeof e.host === "string" && typeof e.text === "string" && typeof e.at === "string" &&
            /^[0-9a-f]{64}$/.test(String(e.sha256 || "")) && k === e.host.trim().toLowerCase() && sha256Hex(e.text) === e.sha256
          )
            clean[k] = { host: e.host, at: e.at, release: typeof e.release === "string" ? e.release : "?", sha256: e.sha256, text: e.text };
          else dropped++;
        }
        r.exports = clean;
        pruneExportHistory(r);
        if (dropped) migrationNotes.push(rname + ": dropped " + dropped + " invalid export history entr" + (dropped === 1 ? "y" : "ies") + ".");
      }
    }
    // Export states (v0.8.0): optional hash-only record per hostname for the Cards view; bad
    // entries are dropped, at most MAX_FLEET_ROWS (newest) kept. v0.7.x keeps the field unread.
    if (r.exportStates !== undefined) {
      if (!r.exportStates || typeof r.exportStates !== "object" || Array.isArray(r.exportStates)) {
        migrationNotes.push(rname + ": invalid export states dropped.");
        r.exportStates = {};
      } else {
        const clean = {};
        let dropped = 0;
        for (const [k, e] of Object.entries(r.exportStates)) {
          if (
            e && typeof e === "object" && typeof e.host === "string" && typeof e.at === "string" &&
            /^[0-9a-f]{64}$/.test(String(e.sha256 || "")) && k && k === e.host.trim().toLowerCase()
          )
            clean[k] = { host: e.host, at: e.at, release: typeof e.release === "string" ? e.release : "?", sha256: e.sha256 };
          else dropped++;
        }
        r.exportStates = clean;
        const pruned = pruneExportStates(r);
        if (dropped) migrationNotes.push(rname + ": dropped " + dropped + " invalid export state entr" + (dropped === 1 ? "y" : "ies") + ".");
        if (pruned) migrationNotes.push(rname + ": kept the newest " + CONFIG.MAX_FLEET_ROWS + " export states (" + pruned + " older dropped).");
      }
    }
    // Reject duplicate / case-ambiguous saved port names.
    const portNames = r.ports.map((x) => String(x.name || "").toLowerCase());
    if (new Set(portNames).size !== portNames.length)
      throw Error(
        "The project contains duplicate port names in a recipe (case-insensitive).",
      );
    if (r.template.length > MAX_TEMPLATE_CHARS)
      throw Error("A recipe template exceeds the size limit (" + MAX_TEMPLATE_CHARS + " chars).");
    if (r.interfaces.length > MAX_INTERFACES)
      throw Error("A recipe has too many interfaces (max " + MAX_INTERFACES + ").");
    if (r.ports.length > MAX_PORTS)
      throw Error("A recipe has too many ports (max " + MAX_PORTS + ").");
    for (const k of ROLE_NAMES) {
      if ((r.roles[k] || "").length > MAX_ROLE_CHARS)
        throw Error(
          "A role template exceeds the size limit (" + MAX_ROLE_CHARS + " chars).",
        );
    }
    if (r.mgmtSources.length > MAX_ROLE_CHARS)
      throw Error(
        "A management source block exceeds the size limit (" + MAX_ROLE_CHARS + " chars).",
      );
    ids.add(r.id);
  }
  if (
    p.baseline &&
    (!CONFIG.MODELS.includes(p.baseline.model) ||
      typeof p.baseline.version !== "string" ||
      !p.baseline.version.trim())
  )
    throw Error("Invalid baseline metadata.");
  if (p.baseline) {
    const cleaned = sanitizeSingleLine(p.baseline.version).text.trim();
    if (!cleaned) throw Error("Invalid baseline metadata: label is empty after cleanup.");
    if (cleaned !== p.baseline.version) migrationNotes.push("Baseline label cleaned; removed invisible/control characters or surrounding spaces.");
    p.baseline.version = cleaned;
  }
  // teamHints is optional (older files): missing -> []
  if (p.teamHints === undefined || p.teamHints === null) {
    p.teamHints = [];
  } else if (typeof p.teamHints === "string") {
    p.teamHints = p.teamHints
      .split(/\r?\n/)
      .map((x) => x.trim())
      .filter(Boolean);
  } else if (
    !Array.isArray(p.teamHints) ||
    !p.teamHints.every((x) => typeof x === "string")
  ) {
    throw Error("Invalid teamHints in project.");
  } else {
    p.teamHints = p.teamHints.map((x) => x.trim()).filter(Boolean);
  }
  // Team hints are bounded, and cleaned/trimmed with a note rather than refused.
  const cleanHints = p.teamHints
    .map((h) => sanitizeSingleLine(h).text.trim())
    .filter(Boolean)
    .map((h) => h.slice(0, CONFIG.MAX_TEAM_HINT_CHARS));
  if (
    cleanHints.length > CONFIG.MAX_TEAM_HINTS ||
    cleanHints.length !== p.teamHints.length ||
    cleanHints.some((h, i) => h !== p.teamHints[i])
  )
    migrationNotes.push(
      "Team hints cleaned (max " + CONFIG.MAX_TEAM_HINTS + " lines × " + CONFIG.MAX_TEAM_HINT_CHARS + " characters, no control characters)" +
        (cleanHints.length > CONFIG.MAX_TEAM_HINTS ? "; kept the first " + CONFIG.MAX_TEAM_HINTS + " of " + cleanHints.length : "") + ".",
    );
  p.teamHints = cleanHints.slice(0, CONFIG.MAX_TEAM_HINTS);
  // teamPolicies (v0.7.0) is optional: missing -> []. Rules are strings; an invalid pattern is kept
  // and reported as a blocking violation at generate time (fail closed), never silently dropped.
  if (p.teamPolicies === undefined || p.teamPolicies === null) p.teamPolicies = [];
  else if (!Array.isArray(p.teamPolicies) || !p.teamPolicies.every((x) => typeof x === "string"))
    throw Error("Invalid teamPolicies in project.");
  if (p.teamPolicies.length > CONFIG.MAX_TEAM_POLICIES ||
      p.teamPolicies.some((s) => s.trim().length > CONFIG.MAX_TEAM_POLICY_CHARS || singleLineBad(s)))
    throw Error("Team policy limit exceeded or control characters found. Correct the source rules before importing.");
  p.teamPolicies = p.teamPolicies.map((s) => s.trim()).filter(Boolean);
  if (p.policyDraft !== undefined && (typeof p.policyDraft !== "string" || p.policyDraft.length > MAX_TEMPLATE_CHARS))
    throw Error("Invalid team policy draft in project.");
  // baseline.fingerprint (v0.7.0) is optional; an invalid one is dropped with a note.
  if (p.baseline && p.baseline.fingerprint !== undefined) {
    const fp = p.baseline.fingerprint;
    const hex64 = (x) => typeof x === "string" && /^[0-9a-f]{64}$/.test(x);
    const okShape =
      fp && typeof fp === "object" && !Array.isArray(fp) && hex64(fp.digest) &&
      Number.isInteger(fp.fileCount) && fp.fileCount >= 0 && Number.isInteger(fp.totalBytes) && fp.totalBytes >= 0 &&
      (fp.files === undefined ||
        (Array.isArray(fp.files) && fp.files.length <= CONFIG.MAX_FINGERPRINT_FILES &&
          fp.files.every((f) => f && typeof f.path === "string" && !singleLineBad(f.path) && Number.isInteger(f.size) && f.size >= 0 && hex64(f.sha256))));
    if (!okShape || !consistentInventory(fp, p.version, migrationNotes)) {
      migrationNotes.push("The baseline fingerprint in the file was invalid and was dropped.");
      delete p.baseline.fingerprint;
    } else {
      p.baseline.fingerprint = {
        fileCount: fp.fileCount, totalBytes: fp.totalBytes, digest: fp.digest,
        ...(fp.files ? { files: fp.files.map((f) => ({ path: f.path, size: f.size, sha256: f.sha256 })) } : {}),
      };
    }
  }
  // customSkuPresets is optional: missing -> {}
  if (p.customSkuPresets === undefined || p.customSkuPresets === null) {
    p.customSkuPresets = Object.create(null);
  } else {
    p.customSkuPresets = normalizeCustomSkuPresets(p.customSkuPresets);
  }
  return p;
}
// Stage the candidate synchronously, including the actual editor and preview.
// Keep the old objects (and their undo history and firmware blobs) until both
// rendering and any required durable write have succeeded. No timer can run
// during this section, and only explicit preset edits write the browser catalog.
function replaceWorkspace(result, attached, source, commit) {
  const before = {
    recipes, active, baseline, baselineExpected, lastProjectCopy, dirty, protectBrowserWorkspace,
    editorPending, preservedAutosaveRaw, parkedDraft, teamHints, teamPolicies, policyDraft, customSkuPresets,
    view: currentView, draft: collectDraft(), model: $("baseModel").value, label: $("baseVersion").value,
    sku: $("skuPreset").value, portSource: $("interfaces").dataset.portSource,
    portReference: $("interfaces").dataset.portReference, swSelectedId, swGridKey,
  };
  const p = result.p;
  try {
    recipes = p.recipes;
    active = result.draft?.recipeId ?? (recipes.some((r) => r.id === p.active) ? p.active : recipes[0].id);
    baseline = attached;
    baselineExpected = p.baseline ? { ...p.baseline } : null;
    lastProjectCopy = "";
    if (attached && baselineExpected?.fingerprint && attached.fingerprint)
      attached.compare = compareFingerprints(baselineExpected.fingerprint, attached.fingerprint);
    dirty = editorPending = false;
    protectBrowserWorkspace = source !== "file";
    preservedAutosaveRaw = result.preservedAutosaveRaw || null;
    parkedDraft = result.parkedDraft ?? null;
    teamHints = [...p.teamHints];
    teamPolicies = [...p.teamPolicies];
    policyDraft = typeof p.policyDraft === "string" ? p.policyDraft : null;
    customSkuPresets = Object.assign(Object.create(null),
      source === "boot" ? before.customSkuPresets : null, normalizeCustomSkuPresets(p.customSkuPresets));
    prefillBaselineFields();
    renderAll();
    loadEditor();
    if (source === "file") {
      tab(false);
      if (result.draft) restorePendingDraft(result.draft);
    } else if (source === "backup") applyRestoredResult(result, "autosave backup");
    // Boot applies its draft and status after restoreAutosave returns.
    if (commit) commit();
  } catch (error) {
    ({ recipes, active, baseline, baselineExpected, lastProjectCopy, dirty, protectBrowserWorkspace,
      editorPending, preservedAutosaveRaw, parkedDraft, teamHints, teamPolicies, policyDraft, customSkuPresets } = before);
    try {
      renderAll();
      loadEditor();
      if (before.draft) {
        restoreDraftFields(before.draft);
        $("skuPreset").value = before.sku;
        $("interfaces").dataset.portSource = before.portSource || "";
        $("interfaces").dataset.portReference = before.portReference || "";
        renderPreview();
      }
      $("baseModel").value = before.model;
      $("baseVersion").value = before.label;
      swSelectedId = before.swSelectedId;
      swGridKey = before.swGridKey;
      showView(before.view);
    } catch {
      guardBrowserCopy("Could not refresh the previous editor. Autosave is paused. Save a separate copy before reloading.");
    }
    throw error;
  }
}
async function acceptProject(p, b, restoredFile = null) {
  // Caller validates once to retain the original migration notes.
  const notes = Array.isArray(p._migrationNotes) ? p._migrationNotes.slice() : [];
  if (!(await confirmAndDropUnmatchedPorts(p.recipes, "open")))
    throw Error("Open cancelled — unmatched port assignments were not accepted.");
  replaceWorkspace({ ...restoredFile, p }, b, "file");
  scheduleAutosave();
  return notes;
}
async function confirmReplaceUnsavedWork(kind) {
  if (!(dirty || editorPending || policyDraft !== null || protectBrowserWorkspace)) return true;
  return confirmDialog(
    "Replace the current workspace?",
    (dirty || editorPending ? "You have unsaved changes" : "This browser may hold your only copy") +
      (editorPending ? " (including an unapplied recipe draft)" : "") +
      (policyDraft !== null ? " (including a team policy draft)" : "") +
      ". Opening this " + (kind || "file") + " will replace the current workspace. Continue?",
    { ok: "Open and replace" },
  );
}
function assertProjectSaveSize(payload) {
  const json = JSON.stringify(payload);
  const bytes = enc.encode(json).length;
  if (bytes > MAX_PROJECT_BYTES)
    throw Error(
      "Project is too large to save (" +
        bytes +
        " bytes; max " +
        MAX_PROJECT_BYTES +
        "). Reduce recipes/templates before saving.",
    );
  return json;
}
function download(blob, name) {
  const u = URL.createObjectURL(blob),
    a = document.createElement("a");
  a.href = u;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(u), OBJECT_URL_REVOKE_MS);
}
