// --- Utilities ---
// The status toast: its textContent is the message alone (the close control has no text; its
// glyph is CSS), so readers of #status see exactly what was said.
// opts.untilEdit: the message describes the state at load (the autosave was not restored, the
// examples are shown) and goes away at the first edit, so it never outlives what it describes.
function message(t, opts) {
  const s = $("status");
  s.dataset.untilEdit = opts && opts.untilEdit ? "1" : "";
  s.replaceChildren(
    document.createTextNode(t),
    el("button", {
      type: "button", id: "statusClose", ariaLabel: "Dismiss this message", title: "Dismiss",
      onclick: () => {
        s.hidden = true;
        // Back to the control that raised the message (the one focused before this close
        // control) when it can still take focus; else the view heading, brought into view.
        const back = typeof focusNet !== "undefined" ? focusNet.previous() : null;
        if (back && canFocus(back) && back.id !== "statusClose") {
          back.focus({ preventScroll: true });
          if (back.scrollIntoView) back.scrollIntoView({ block: "nearest" });
          return;
        }
        const h = $("viewTitle");
        if (h) {
          h.focus({ preventScroll: true });
          if (h.scrollIntoView) h.scrollIntoView({ block: "nearest" });
        }
      },
    }),
  );
  s.hidden = false;
}
function touch() {
  dirty = true;
  const st = $("status");
  if (st && st.dataset.untilEdit === "1" && !st.hidden) {
    st.dataset.untilEdit = "";
    st.hidden = true;
  }
  scheduleAutosave();
}
// A change that must survive a reload at once (a card just handed to the download): written now,
// not after the debounce, unless autosave is paused.
function touchAndAutosaveNow() {
  dirty = true;
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (!autosavePaused) autosave();
}
function scheduleAutosave() {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (autosavePaused || storageGuard || sessionOnly) return;
  setAutosaveHint("pending");
  autosaveTimer = setTimeout(autosave, AUTOSAVE_DEBOUNCE_MS);
}
// Custom SKU presets use null-prototype maps, so user names such as "__proto__" or
// "toString" are ordinary keys and can never reach Object.prototype.
function cloneCustomSkuPresets(src) {
  const out = Object.create(null);
  if (!src || typeof src !== "object" || Array.isArray(src)) return out;
  for (const [k, v] of Object.entries(src)) {
    if (typeof k !== "string" || !k.trim()) continue;
    if (!Array.isArray(v)) continue;
    out[k.trim()] = v.filter((x) => typeof x === "string").map((x) => x.trim()).filter(Boolean);
  }
  return out;
}
function normalizeCustomSkuPresets(raw) {
  if (raw === undefined || raw === null) return Object.create(null);
  if (typeof raw !== "object" || Array.isArray(raw))
    throw Error("Invalid customSkuPresets in project.");
  const out = Object.create(null);
  for (const [k, v] of Object.entries(raw)) {
    if (
      typeof k !== "string" ||
      !k.trim() ||
      k.trim().length > CONFIG.MAX_PRESET_NAME_CHARS ||
      singleLineBad(k)
    )
      throw Error("Invalid customSkuPresets name.");
    if (!Array.isArray(v) || !v.every((x) => typeof x === "string"))
      throw Error("Invalid customSkuPresets interfaces.");
    const names = v.map((x) => x.trim()).filter(Boolean);
    if (
      names.some((x) => !/^[A-Za-z][A-Za-z0-9/.:_-]*$/.test(x)) ||
      new Set(names.map((x) => x.toLowerCase())).size !== names.length
    )
      throw Error("Invalid customSkuPresets interface names.");
    out[k.trim()] = names;
  }
  return out;
}
// The browser's preset catalog is independent of the project. Import and restore
// must not replace this setting or publish presets from a private session.
let presetHead;
function loadCustomSkuPresetsFromLocal() {
  try {
    const raw = localStorage.getItem(CUSTOM_SKU_PRESETS_KEY);
    const presets = raw === null ? Object.create(null) : normalizeCustomSkuPresets(JSON.parse(raw));
    presetHead = raw;
    return presets;
  } catch {
    presetHead = undefined;
    return Object.create(null);
  }
}
function persistCustomSkuPresetsLocal(previous) {
  if (sessionOnly || storageGuard || autosavePaused || !browserCopyUnchanged()) return;
  try {
    const raw = localStorage.getItem(CUSTOM_SKU_PRESETS_KEY);
    if (presetHead === undefined || raw !== presetHead)
      return guardBrowserCopy("Browser presets changed or could not be read. Save a separate copy before reloading.");
    const catalog = raw === null ? Object.create(null) : normalizeCustomSkuPresets(JSON.parse(raw));
    for (const key of new Set([...Object.keys(previous), ...Object.keys(customSkuPresets)])) {
      const before = JSON.stringify(previous[key]);
      if (before === JSON.stringify(customSkuPresets[key])) continue;
      if (Object.hasOwn(catalog, key) && JSON.stringify(catalog[key]) !== before)
        return guardBrowserCopy("This preset differs from the browser’s saved version. Save a separate copy before reloading.");
      if (Object.hasOwn(customSkuPresets, key)) catalog[key] = customSkuPresets[key];
      else delete catalog[key];
    }
    const next = JSON.stringify(catalog);
    localStorage.setItem(CUSTOM_SKU_PRESETS_KEY, next);
    presetHead = next;
  } catch {
    // The project and autosave still contain the edited preset.
    presetHead = undefined;
  }
}
function setCustomSkuPresets(next, { touchWorkspace = true } = {}) {
  const previous = customSkuPresets;
  customSkuPresets = cloneCustomSkuPresets(next);
  persistCustomSkuPresetsLocal(previous);
  renderSkuPresetOptions();
  updateDeleteSkuPresetButton();
  if (touchWorkspace) touch();
}
function renderSkuPresetOptions() {
  const sel = $("skuPreset");
  if (!sel) return;
  const prev = sel.value;
  const nodes = [];
  const keep = document.createElement("option");
  keep.value = "";
  keep.textContent = "Custom (keep current)";
  nodes.push(keep);
  for (const group of SKU_PRESET_GROUPS) {
    const og = document.createElement("optgroup");
    og.label = group.label;
    for (const key of group.keys) {
      const o = document.createElement("option");
      o.value = key;
      o.textContent = SKU_PRESET_LABELS[key] || key;
      og.append(o);
    }
    nodes.push(og);
  }
  const customNames = Object.keys(customSkuPresets).sort((a, b) =>
    a.localeCompare(b, undefined, { sensitivity: "base" }),
  );
  if (customNames.length) {
    const og = document.createElement("optgroup");
    og.label = "My presets";
    for (const name of customNames) {
      const o = document.createElement("option");
      o.value = "custom:" + name;
      o.textContent = name + " (" + customSkuPresets[name].length + ")";
      og.append(o);
    }
    nodes.push(og);
  }
  sel.replaceChildren(...nodes);
  if ([...sel.options].some((o) => o.value === prev)) sel.value = prev;
  else sel.value = "";
  updateDeleteSkuPresetButton();
}
function updateDeleteSkuPresetButton() {
  const btn = $("deleteSkuPreset");
  if (!btn) return;
  const key = $("skuPreset") ? $("skuPreset").value : "";
  btn.hidden = !(key && key.startsWith("custom:"));
}
function resolveSkuPreset(key) {
  if (!key) return null;
  if (key.startsWith("custom:")) {
    const name = key.slice(7);
    return Object.hasOwn(customSkuPresets, name) ? customSkuPresets[name] : null;
  }
  return Object.hasOwn(SKU_PRESETS, key) ? SKU_PRESETS[key] : null;
}
function projectPayload() {
  return {
    format: CONFIG.PROJECT_FORMAT,
    version: PROJECT_VERSION,
    active,
    recipes: recipes.map(copyLiveEvidence),
    // The loaded baseline's record (with fingerprint), or the record the project was opened with
    // when no folder has been loaded yet, so the expectation survives Save project.
    baseline: baseline ? baselineRecord(baseline) : baselineExpected ? { ...baselineExpected } : null,
    teamHints: Array.isArray(teamHints) ? [...teamHints] : [],
    teamPolicies: Array.isArray(teamPolicies) ? [...teamPolicies] : [],
    ...(policyDraft !== null ? { policyDraft } : {}),
    customSkuPresets: cloneCustomSkuPresets(customSkuPresets),
  };
}
function collectDraft() {
  if (!editorPending) return null;
  return {
    recipeId: active,
    recipeName: $("recipeName").value,
    recipeModel: $("recipeModel").value,
    firmwareRule: $("firmwareRule").value,
    template: $("template").value,
    interfaces: $("interfaces").value,
    roleAccess: $("roleAccess").value,
    roleTrunk: $("roleTrunk").value,
    roleUnused: $("roleUnused").value,
    roleRouted: $("roleRouted").value,
    mgmtInterface: $("mgmtInterface").value,
    mgmtSources: $("mgmtSources").value,
    exampleFlag: !!$("exampleFlag").checked,
    provenanceComments: !!($("optProvenance") && $("optProvenance").checked),
    defaultInterface: !!($("optDefaultInterface") && $("optDefaultInterface").checked),
    teamHintsDraft: $("teamHintsEditor") ? $("teamHintsEditor").value : "",
    teamPoliciesDraft: $("teamPoliciesEditor") ? $("teamPoliciesEditor").value : "",
  };
}
function setAutosaveHint(kind) {
  const el = $("autosaveHint");
  if (storageGuard || sessionOnly) {
    el.textContent = storageGuard ? "Browser autosave paused" : "Session only";
    el.hidden = false;
  } else if (kind === "pending") {
    el.textContent = "Browser autosave pending";
    el.hidden = false;
  } else if (kind === "draft") {
    el.textContent = "Draft autosaved in browser";
    el.hidden = false;
  } else if (kind === "workspace") {
    el.textContent = "Browser autosaved";
    el.hidden = false;
  } else if (kind === "fail") {
    el.textContent = "Browser autosave unavailable";
    el.hidden = false;
  } else if (kind === "paused") {
    el.textContent = "Autosave paused (previous autosave kept)";
    el.hidden = false;
  } else {
    el.hidden = true;
  }
}
function autosavePayload() {
  const data = projectPayload();
  // An unadopted folder is evidence for the current session only. Retain the
  // reference across reloads until the operator explicitly adopts a replacement.
  if (baselineExpected?.fingerprint) data.baseline = { ...baselineExpected };
  return {
    format: CONFIG.AUTOSAVE_FORMAT,
    release: RELEASE,
    savedAt: new Date().toISOString(),
    project: data,
    draft: collectDraft(),
    ...(preservedAutosaveRaw ? { preservedAutosaveRaw } : {}),
    ...(parkedDraft != null ? { parkedDraft } : {}),
  };
}
// Autosave is paused whenever writing would overwrite stored data that has not been backed up
// (e.g. a declined restore whose backup copy could not be written). Nothing is lost silently.
let autosavePaused = false;
// When a restore replaces an autosave that differs from the live workspace, the exact stored
// bytes are carried along here (one level deep) so they are still in the next download.
let preservedAutosaveRaw = null;
// An unapplied draft that could not be put back in the editor (e.g. its recipe no longer
// exists). Kept verbatim in autosave and downloads so it is never thrown away.
let parkedDraft = null;
function parkedDraftNote(result) {
  if (!result || result.parkedDraft == null) return "";
  return " An unapplied recipe draft" + (result.parkedReason ? " was not loaded because " + result.parkedReason : " from an earlier session is still parked") +
    "; it is kept unchanged as parkedDraft in browser autosave and autosave downloads (re-type it by hand if you need it).";
}
// Only a completed browser write makes a reload safe. A download request
// carries no acknowledgement, so keep the replacement guard independently.
let protectBrowserWorkspace = false;
function autosave() {
  // A synchronous flush (Save project, Ports, pagehide) owns the debounce too.
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (autosavePaused || storageGuard || sessionOnly) {
    setAutosaveHint("paused");
    return false;
  }
  try {
    // Finish an interrupted restore before overwriting the current key.
    const pending = localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY);
    if (pending && pending.includes('"restoreTransaction"')) loadAutosaveBackups(true);
    const payload = autosavePayload();
    const next = JSON.stringify(payload);
    if (!browserCopyUnchanged()) return false;
    localStorage.setItem(AUTOSAVE_KEY, next);
    browserHead = next;
    if (dirty || payload.draft || policyDraft !== null) protectBrowserWorkspace = true;
    autosaveUnavailable = false;
    showStorageGuard();
    setAutosaveHint(payload.draft || policyDraft !== null ? "draft" : "workspace");
    return true;
  } catch {
    autosaveUnavailable = true;
    showStorageGuard();
    setAutosaveHint("fail");
    return false;
  }
}
function restoreDraftFields(draft) {
  if (!draft || typeof draft !== "object") return false;
  const str = (v) => (typeof v === "string" ? v : "");
  $("recipeName").value = str(draft.recipeName);
  // An unknown model name in a stored draft falls back to the recipe's own model.
  const cur = recipes.find((r) => r.id === active);
  $("recipeModel").value = CONFIG.MODELS.includes(draft.recipeModel)
    ? draft.recipeModel
    : (cur && cur.model) || "IE3100";
  $("firmwareRule").value = str(draft.firmwareRule);
  $("template").value = str(draft.template);
  $("interfaces").value = str(draft.interfaces);
  $("roleAccess").value = str(draft.roleAccess);
  $("roleTrunk").value = str(draft.roleTrunk);
  $("roleUnused").value = str(draft.roleUnused);
  $("roleRouted").value = str(draft.roleRouted);
  // Drafts saved before v0.6.0 have no management fields: keep the recipe's own settings.
  $("mgmtInterface").value = CONFIG.MGMT_INTERFACE_MODES.includes(draft.mgmtInterface)
    ? draft.mgmtInterface
    : mgmtInterfaceMode(cur || {});
  $("mgmtSources").value =
    typeof draft.mgmtSources === "string" ? draft.mgmtSources : mgmtSourcesText(cur || {});
  $("exampleFlag").checked = !!draft.exampleFlag;
  if ($("optProvenance")) $("optProvenance").checked = draft.provenanceComments === true;
  if ($("optDefaultInterface")) $("optDefaultInterface").checked = draft.defaultInterface === true;
  $("skuPreset").value = "";
  if ($("teamHintsEditor") && typeof draft.teamHintsDraft === "string")
    $("teamHintsEditor").value = draft.teamHintsDraft;
  if (policyDraft === null && typeof draft.teamPoliciesDraft === "string" &&
      draft.teamPoliciesDraft !== teamPolicies.join("\n")) policyDraft = draft.teamPoliciesDraft;
  loadPolicyEditor();
  return true;
}
// Cleans a single-line input as you type: only pasted zero-width / control characters are
// removed from the field (and the user is told). Spaces are never rewritten while typing, so a
// space typed inside an address stays visible and is reported by the checks instead of being
// silently joined ("10.20.30.2 1" must not become "10.20.30.21"). With trim, the returned value
// (the one stored) drops only the ends; the field itself is trimmed on change (blur).
function cleanInput(el, label, trim = false) {
  const c = sanitizeSingleLine(el.value);
  if (c.text !== el.value) {
    const at = el.selectionStart, cut = el.value.length - c.text.length;
    el.value = c.text;
    if (typeof at === "number" && el === document.activeElement) {
      const pos = Math.max(0, at - cut);
      try { el.setSelectionRange(pos, pos); } catch (e) {}
    }
    message("Removed invisible/control characters pasted into " + label + "; cleaned spacing is shown in the field.");
  }
  return trim ? c.text.trim() : c.text;
}
// Trims a field's ends when it is committed (change fires on blur or Enter), never while typing.
// Returns the trimmed text, or null when nothing changed.
function trimOnCommit(el) {
  const t = el.value.trim();
  if (t === el.value) return null;
  el.value = t;
  return t;
}
// One date format everywhere on the page: "YYYY-MM-DD HH:MM" in local time (formatExportAt).
function formatSavedAt(iso) {
  return formatExportAt(iso);
}
// --- Autosave backups ---
// Up to MAX_AUTOSAVE_BACKUPS entries in ONE localStorage key (newest first), so every change
// is a single atomic setItem. Each entry keeps the exact raw autosave string it replaced.
function backupEntry(raw, from, reason) {
  return { format: "switchcard-autosave-backup", from, reason,
    backedUpAt: new Date().toISOString(), backedUpBy: RELEASE, raw };
}
function quickHash(str) {
  // FNV-1a 32-bit hash + length. Only used to recognise unchanged bytes; not a security hash.
  if (typeof str !== "string") return "none";
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h.toString(16) + ":" + str.length;
}
function writeAutosaveBackups(entries, recovery = false) {
  if (!Array.isArray(entries) || entries.length > CONFIG.MAX_AUTOSAVE_BACKUPS + (recovery ? 1 : 0))
    throw Error("Invalid autosave backup list.");
  const raw = JSON.stringify(entries);
  localStorage.setItem(CONFIG.AUTOSAVE_BACKUP_KEY, raw);
  return raw;
}
function loadAutosaveBackups(writable = false, read = (key) => localStorage.getItem(key)) {
  const raw = read(CONFIG.AUTOSAVE_BACKUP_KEY);
  let entries;
  if (raw !== null) {
    entries = JSON.parse(raw);
    if (!Array.isArray(entries) || entries.length > CONFIG.MAX_AUTOSAVE_BACKUPS + 1 ||
        entries.some((b) => !b || typeof b.raw !== "string"))
      throw Error("Invalid autosave backup list; stored bytes were kept.");
    // Restore journal: a restore writes the backup list (with restoreTransaction on entry 0),
    // then the current autosave, then the final list. If the page dies in between, the next
    // load finds the journal here and completes or rolls back the restore.
    const txn = entries[0] && entries[0].restoreTransaction;
    if (txn) {
      if (!Array.isArray(txn.previous) || txn.previous.length > CONFIG.MAX_AUTOSAVE_BACKUPS + 1 ||
          txn.previous.some((b) => !b || typeof b.raw !== "string") || typeof txn.nextRaw !== "string")
        throw Error("Invalid restore journal; stored bytes were kept.");
      const cur = read(AUTOSAVE_KEY);
      const committed = cur === txn.nextRaw;
      const head = entries.slice(0, 1).map(({ restoreTransaction, ...b }) => b)[0];
      let resolved = committed
        ? entries.slice(txn.omitHead ? 1 : 0).map(({ restoreTransaction, ...b }) => b)
        : txn.previous;
      // The journal can contain an edit that never made it through the debounce.
      // Keep it on rollback even if the current key still matches the prior key.
      if (!committed && head.raw !== cur && !txn.previous.some((b) => b.raw === head.raw))
        resolved = [head, ...txn.previous];
      // Reading a selector (including a storage event in a second tab) must
      // never finalize another tab's in-flight transaction.
      if (writable) {
        if (localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY) !== raw || localStorage.getItem(AUTOSAVE_KEY) !== cur)
          throw Error("The recovery copies changed. Try again after checking the browser copy.");
        try { writeAutosaveBackups(resolved, true); }
        catch {
          autosavePaused = true;
          throw Error("An interrupted restore could not be finalized. All recovery copies are kept.");
        }
      }
      return resolved;
    }
    return entries;
  }
  return [];
}
const backupStorageKeys = [CONFIG.AUTOSAVE_BACKUP_KEY, CONFIG.LEGACY_AUTOSAVE_BACKUP_KEY, ...CONFIG.AUTOSAVE_BACKUP_KEYS];
// Previous versions may still be active. Leave their storage intact, including
// interrupted journals. Offer the distinct sides of a legacy transaction as copies.
function legacyBackupEntries(read = (key) => localStorage.getItem(key)) {
  const copies = [];
  for (const key of backupStorageKeys.slice(1)) {
    const raw = read(key);
    if (raw == null) continue;
    try {
      const value = JSON.parse(raw);
      const list = key === CONFIG.LEGACY_AUTOSAVE_BACKUP_KEY ? value : [value];
      if (!Array.isArray(list) || list.some((b) => typeof b?.raw !== "string")) throw Error();
      const txn = list[0]?.restoreTransaction;
      if (txn) {
        const add = (b) => {
          if (typeof b?.raw === "string" && !list.some((item) => item.raw === b.raw)) list.push(b);
        };
        if (Array.isArray(txn.previous)) txn.previous.forEach(add);
        add({ raw: txn.nextRaw, from: key, reason: "interrupted legacy restore" });
      }
      for (const b of list) copies.push(b);
    } catch {
      copies.push(backupEntry(raw, key, "unrecognized older backup, original bytes kept"));
    }
  }
  return copies;
}
function backupAutosave(raw, fromKey, reason) {
  try {
    const entries = loadAutosaveBackups(true);
    if (entries.some((b) => b.raw === raw)) return true;
    writeAutosaveBackups([backupEntry(raw, fromKey, reason), ...entries].slice(0, CONFIG.MAX_AUTOSAVE_BACKUPS));
    return true;
  } catch (e) {
    return false;
  }
}
function readAutosaveBackup(slot) {
  return listAutosaveBackups()[slot || 0]?.b || null;
}
function listAutosaveBackups() {
  const list = [];
  try {
    for (const b of loadAutosaveBackups()) list.push({ slot: list.length, b, legacy: false });
  } catch { /* Still offer readable backups from earlier releases. */ }
  try {
    for (const b of legacyBackupEntries()) list.push({ slot: list.length, b, legacy: true });
  } catch { /* A failed legacy read must not hide the current backups. */ }
  return list;
}
function selectedBackupSlot() {
  const el = $("backupSlot");
  const n = el ? parseInt(el.value, 10) : 0;
  return Number.isInteger(n) && n >= 0 ? n : 0;
}
// A different tab may insert an entry before its storage event reaches us.
// Track the displayed bytes so a shifted slot cannot stand in for a chosen copy.
let displayedBackupRaws = [];
function backupSelectionMatches(slot, b) {
  if (b && displayedBackupRaws[slot] === b.raw) return true;
  refreshBackupButtons();
  return false;
}
function refreshBackupButtons() {
  const list = listAutosaveBackups();
  const any = list.length > 0;
  for (const id of ["restoreBackup", "downloadBackup", "backupSlot"]) if ($(id)) $(id).hidden = !any;
  const sel = $("backupSlot");
  if (sel) {
    const slot = selectedBackupSlot();
    const previous = displayedBackupRaws[slot];
    displayedBackupRaws = list.map(({ b }) => b.raw);
    sel.replaceChildren(
      ...list.map(({ slot, b, legacy }) =>
        option(String(slot), (legacy ? "Legacy" : slot === 0 ? "Newest" : "Older " + slot) + " — " + formatSavedAt(b.backedUpAt)),
      ),
    );
    const moved = displayedBackupRaws[slot] === previous ? slot : displayedBackupRaws.indexOf(previous);
    if (moved >= 0) sel.selectedIndex = moved;
  }
  if ($("backupInfo")) {
    $("backupInfo").hidden = !any;
    const selected = list[selectedBackupSlot()] || list[0];
    $("backupInfo").textContent = selected
      ? list.length + " backup(s) available. Up to " + CONFIG.MAX_AUTOSAVE_BACKUPS +
        " current backups plus legacy copies. " +
        (selected.legacy ? "Restore copies this legacy backup and keeps the original." : "Restore exchanges the selected entry.") +
        " Selected (" + formatSavedAt(selected.b.backedUpAt) + "): " + String(selected.b.reason || "")
      : "";
  }
}
// Returns null (nothing stored) or { status: "restored"|"declined"|"failed", ... }
async function restoreAutosave() {
  let raw = null,
    key = AUTOSAVE_KEY;
  try {
    raw = localStorage.getItem(AUTOSAVE_KEY);
    browserHead = raw;
    if (raw === null && localStorage.getItem(CONFIG.LEGACY_AUTOSAVE_READ_KEY) !== "1") {
      for (const k of CONFIG.LEGACY_AUTOSAVE_KEYS) {
        if (k === "switchcard-autosave-v20" && localStorage.getItem("switchcard-autosave-v20-read") === "1") continue;
        const v = localStorage.getItem(k);
        if (v !== null) {
          raw = v;
          key = k;
          break;
        }
      }
      // Only mark legacy data as read after the new copy or recovery backup succeeds.
    }
  } catch (e) {
    guardBrowserCopy("Browser storage could not be read. Workspace autosave is paused to protect earlier work.");
    return { status: "failed", reason: "browser storage is not readable", backedUp: false, fromBackup: false };
  }
  try {
    const pending = localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY);
    if (pending && pending.includes('"restoreTransaction"')) loadAutosaveBackups(true);
  } catch {
    guardBrowserCopy("The recovery journal could not be finalized. Save a separate copy before reloading.");
  }
  if (raw === null) return null;
  const result = await restoreAutosaveRaw(raw, key, { fromBackup: false });
  if (key !== AUTOSAVE_KEY && result.backedUp) markLegacyImported();
  return result;
}
async function restoreAutosaveRaw(raw, key, opts) {
  const fromBackup = !!(opts && opts.fromBackup);
  // An old slot can be replaced or cleared while the v22 slot stays empty.
  // Check it on both paths, including before a declined import creates a backup.
  const sourceUnchanged = () => {
    if (fromBackup) return true;
    try {
      if (localStorage.getItem(AUTOSAVE_KEY) === browserHead &&
          (key === AUTOSAVE_KEY || (localStorage.getItem(key) === raw &&
            localStorage.getItem(CONFIG.LEGACY_AUTOSAVE_READ_KEY) !== "1"))) return true;
    } catch { /* Protect unreadable storage too. */ }
    guardBrowserCopy("Browser data changed or could not be read during restore. Reload before saving here.");
    return false;
  };
  const fail = (status, reason) => {
    const backedUp = fromBackup || (sourceUnchanged() && !storageGuard && backupAutosave(raw, key, reason));
    if (!backedUp) autosavePaused = true;
    return { status, reason, key, backedUp, fromBackup };
  };
  let data;
  try {
    data = JSON.parse(raw);
  } catch (e) {
    return fail("failed", "it is not valid JSON (corrupt or truncated)");
  }
  let parsed;
  let askedReplace = false; // the release dialog below already asked to replace the workspace (backup restore)
  try {
    parsed = parseWorkspaceFile(data);
  } catch (e) {
    return fail("failed", "it did not pass validation: " + String((e && e.message) || e));
  }
  const meta = {
    release: data && typeof data.release === "string" ? data.release : "unknown (before 0.5.4)",
    savedAt: data && typeof data.savedAt === "string" ? data.savedAt : "",
    key,
  };
  if (meta.release !== RELEASE) {
    const found = "Found a browser autosave from SwitchCard v" + meta.release +
      (meta.savedAt ? ", saved " + formatSavedAt(meta.savedAt) : "") +
      (key !== AUTOSAVE_KEY ? " (older storage key " + key + ")" : "") + ". This page is v" + RELEASE + ".";
    // Restoring a backup: this one dialog also says what happens to the work on screen, so no
    // second "Replace the current workspace?" follows (operator round 8).
    let body = fromBackup
      ? found + " Restoring replaces the current workspace. Your current work and any unapplied draft will be backed up. You will be asked before an older backup is removed."
      : found;
    if (!fromBackup) {
      // What the autosave holds, and what each choice does with it. Declining keeps a backup copy:
      // fail() above calls backupAutosave before the examples are shown, and deletes nothing.
      const p = parsed.p;
      const nSwitches = p.recipes.reduce((n, x) => n + ((x.switches && x.switches.length) || 0), 0);
      const holds = p.recipes.length + (p.recipes.length === 1 ? " recipe" : " recipes") + ", " +
        nSwitches + (nSwitches === 1 ? " switch" : " switches") + (parsed.draft ? ", an unapplied recipe draft" : "");
      const base = p.baseline ? p.baseline.model + " / " + p.baseline.version + " (label only; firmware files are never stored)" : "none recorded";
      const kv = (k, v) => el("tr", {}, el("th", { scope: "row" }, k), el("td", {}, v));
      // One line per button, each named for its outcome; Esc takes the safe choice, and the
      // sentence says nothing is deleted.
      body = el("div", {},
        el("p", {}, found),
        el("table", { className: "dlg-kv dlg-kv-plain" }, kv("Holds", holds), kv("Baseline", base)),
        el("ul", { className: "dlg-choices" },
          el("li", {}, el("strong", {}, "Restore it"), " opens that work in this page."),
          el("li", {}, el("strong", {}, "Start with the examples"), " (or Esc) keeps your v" + meta.release +
            " work as a backup. To get it later: Save your work → Restore autosave backup. Nothing is deleted.")));
    }
    const ok = await confirmDialog(
      "Restore an autosave from v" + meta.release + "?",
      body,
      // At boot the default is the user's own work, so Enter never hides it.
      { ok: "Restore it", cancel: fromBackup ? "Keep the current workspace" : "Start with the examples", focusOk: !fromBackup },
    );
    if (!ok) return fail("declined", "you chose not to restore data saved by v" + meta.release);
    askedReplace = !!fromBackup;
  }
  // Ask before dropping port assignments whose interface no longer exists. Cancel keeps the
  // stored autosave intact (backed up; nothing is overwritten).
  if (!(await confirmAndDropUnmatchedPorts(parsed.p.recipes, "autosave restore")))
    return fail("declined", "unmatched port assignments were not accepted");
  const result = { status: "restored", ...parsed, meta, key, fromBackup, askedReplace,
    migrationNotes: parsed.p._migrationNotes.slice() };
  if (!(opts && opts.prepareOnly)) {
    if (!sourceUnchanged()) return fail("failed", "the browser copy changed during restore");
    try { replaceWorkspace(result, null, "boot"); }
    catch (e) { return fail("failed", "the editor could not open this workspace: " + String(e.message || e)); }
  }
  return result;
}
// Unwraps any saved workspace (plain project, autosave wrapper or backup envelope) and
// validates it. Shared by boot restore, backup restore and Open project.
function parseWorkspaceFile(data) {
  for (let depth = 0; data && data.format === "switchcard-autosave-backup"; depth++) {
    if (depth >= 3 || typeof data.raw !== "string") throw Error("Invalid autosave backup wrapper.");
    data = JSON.parse(data.raw);
  }
  const wrapped = data && data.format === CONFIG.AUTOSAVE_FORMAT;
  const p = validateProject(wrapped ? data.project : data);
  let draft = wrapped && data.draft != null ? data.draft : null;
  // A draft that cannot be restored must not block the whole workspace.
  // The recipes open; the draft is parked verbatim (kept in autosave + downloads) and reported.
  let parkedDraft = wrapped && data.parkedDraft != null ? data.parkedDraft : null;
  let parkedReason = "";
  if (draft !== null) {
    if (typeof draft !== "object" || Array.isArray(draft) || !p.recipes.some((r) => r.id === draft.recipeId))
      parkedReason = "it does not match any recipe in this workspace";
    else if (["recipeName", "recipeModel", "firmwareRule", "template", "interfaces", "roleAccess", "roleTrunk", "roleUnused", "roleRouted", "mgmtInterface", "mgmtSources", "teamHintsDraft", "teamPoliciesDraft"]
      .some((k) => draft[k] !== undefined && typeof draft[k] !== "string"))
      parkedReason = "it has a field that is not text";
    if (parkedReason) { parkedDraft = draft; draft = null; }
  }
  return { p, draft, parkedDraft, parkedReason,
    preservedAutosaveRaw: wrapped && typeof data.preservedAutosaveRaw === "string" ? data.preservedAutosaveRaw : null };
}
function stripNestedPreserved(raw) {
  try {
    const o = JSON.parse(raw);
    if (o && typeof o === "object" && typeof o.preservedAutosaveRaw === "string") {
      delete o.preservedAutosaveRaw;
      return JSON.stringify(o);
    }
  } catch (e) {}
  return raw;
}
// Keep the pending edit eligible for pagehide while a restore question is open.
let restorePendingEdit = false;
async function restoreSelectedBackup() {
  if (storageGuard || sessionOnly) return message("Workspace autosave is paused. Download a copy or reload before restoring a backup.");
  const wasPaused = autosavePaused;
  restorePendingEdit = !!autosaveTimer && !wasPaused;
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  autosavePaused = true;
  let stage = "validation", originalList, journal;
  try {
    const slot = selectedBackupSlot();
    const entries = loadAutosaveBackups(true);
    const snapshot = new Map(backupStorageKeys.map((key) => [key, localStorage.getItem(key)]));
    originalList = snapshot.get(CONFIG.AUTOSAVE_BACKUP_KEY);
    const legacy = slot >= entries.length;
    const b = legacy ? legacyBackupEntries((key) => snapshot.get(key))[slot - entries.length] : entries[slot];
    if (!backupSelectionMatches(slot, b)) throw Error("the backup list changed. Select the backup again");
    const result = await restoreAutosaveRaw(b.raw, b.from || "backup", { fromBackup: true, prepareOnly: true });
    if (result.status !== "restored") throw Error(result.reason);
    if (!result.askedReplace && !(await confirmReplaceUnsavedWork("autosave backup"))) throw Error("you cancelled");
    const checkCopies = () => {
      if (!browserCopyUnchanged()) throw Error("another tab changed the browser copy");
      if (backupStorageKeys.some((key) => localStorage.getItem(key) !== snapshot.get(key)))
        throw Error("the backup list changed. Select the backup again");
    };
    checkCopies();
    const stored = browserHead;
    const live = autosavePayload();
    // If the stored autosave differs from what is on screen, keep its exact bytes too.
    let same = false;
    try {
      const prior = JSON.parse(stored);
      same = JSON.stringify(prior.project) === JSON.stringify(live.project) &&
        JSON.stringify(prior.draft || null) === JSON.stringify(live.draft || null) &&
        JSON.stringify(prior.parkedDraft ?? null) === JSON.stringify(live.parkedDraft ?? null) &&
        (prior.preservedAutosaveRaw || null) === (live.preservedAutosaveRaw || null);
    } catch (e) {}
    // Keep ONE level only: a nested preservedAutosaveRaw inside the stored bytes is
    // dropped (it is an older workspace already covered by the backup ring), so sizes stay bounded.
    if (stored && !same) live.preservedAutosaveRaw = stripNestedPreserved(stored);
    const saved = backupEntry(same ? stored : JSON.stringify(live), AUTOSAVE_KEY, "replaced by restoring an autosave backup (live workspace and draft)");
    const omitHead = saved.raw === b.raw;
    const remaining = entries.filter((x, i) => i !== slot && x.raw !== saved.raw);
    // A legacy copy has no slot in the current ring to exchange. Never evict a
    // current backup without letting the operator download it first.
    if (legacy && !omitHead && remaining.length >= CONFIG.MAX_AUTOSAVE_BACKUPS) {
      const drop = remaining.length - CONFIG.MAX_AUTOSAVE_BACKUPS + 1;
      if (!await confirmDialog("Make room for the current workspace?",
        "Restoring this legacy copy replaces the oldest " + drop + " current backup(s). Cancel to download them first. The legacy original stays in place.",
        { ok: "Replace oldest", danger: true })) throw Error("you cancelled");
      remaining.length -= drop;
    }
    const next = omitHead ? remaining : [saved, ...remaining];
    stage = "editor preview";
    replaceWorkspace(result, null, "backup", () => {
      // Serialize the rendered, migrated workspace using the current schema.
      const nextRaw = JSON.stringify(autosavePayload());
      checkCopies();
      stage = "preservation";
      const restoreTransaction = { previous: entries, nextRaw, omitHead, priorHash: quickHash(stored) };
      journal = writeAutosaveBackups([{ ...saved, restoreTransaction }, ...remaining], true);
      stage = "current autosave write";
      if (!browserCopyUnchanged() || localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY) !== journal)
        throw Error("another tab changed the recovery copies");
      localStorage.setItem(AUTOSAVE_KEY, nextRaw);
      browserHead = nextRaw;
      stage = "committed";
    });
    // Both sides are durable. Leave an interrupted journal for recovery if needed.
    let finalized = false;
    try {
      if (localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY) === journal) {
        writeAutosaveBackups(next, true);
        finalized = true;
      }
    } catch { /* The journal retains both copies. */ }
    autosavePaused = !finalized;
    autosaveUnavailable = false;
    showStorageGuard();
    if (!finalized) setAutosaveHint("paused");
    message($("status").textContent +
      (omitHead ? " The selected backup already matched the current workspace." : " Current workspace and any unapplied draft were kept in the newest backup.") +
      (legacy ? " The original legacy backup is unchanged." : " The selected entry became current. Other distinct backups were kept.") +
      (stored && !same ? " Earlier autosave bytes are included as preservedAutosaveRaw." : "") +
      (finalized ? "" : " Backup cleanup could not be confirmed. Autosave is paused. Reload to check the backups."));
    refreshBackupButtons();
    return true;
  } catch (e) {
    if (stage === "committed") {
      autosavePaused = true;
      setAutosaveHint("paused");
      message("Restored the backup into the current browser autosave, but the editor could not refresh: " + String(e.message || e) +
        ". The previous workspace and all other backups are kept. Autosave is paused; reload to show the restored workspace.");
      return false;
    }
    // Restore the exact prior list only if this is still our journal.
    let rollbackKept = false;
    if (stage === "current autosave write") {
      try {
        if (localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY) !== journal) throw Error();
        if (originalList === null) localStorage.removeItem(CONFIG.AUTOSAVE_BACKUP_KEY);
        else localStorage.setItem(CONFIG.AUTOSAVE_BACKUP_KEY, originalList);
      } catch { rollbackKept = true; }
    }
    autosavePaused = wasPaused || !!storageGuard || stage === "current autosave write";
    showStorageGuard();
    if (autosavePaused) setAutosaveHint("paused");
    else if (restorePendingEdit) scheduleAutosave();
    else setAutosaveHint(browserHead ? (editorPending || policyDraft !== null ? "draft" : "workspace") : "");
    message("Autosave backup was NOT restored (" + stage + "): " + String(e.message || e).replace(/\.+$/, "") +
      ". Current workspace and draft kept. " +
      (rollbackKept ? "Backup cleanup is unconfirmed. Check your recovery copies. " : "") +
      (autosavePaused ? "Autosave is paused. Save a separate copy or retry Restore." : ""));
    return false;
  } finally {
    restorePendingEdit = false;
  }
}
function showOnboarding() {
  try {
    const dismissed = localStorage.getItem(ONBOARD_KEY) === "1";
    $("onboarding").hidden = dismissed;
  } catch (e) {
    try {
      $("onboarding").hidden = false;
    } catch (e2) {}
  }
}
// Compatibility wrapper: tab(true) opens Manage, tab(false) the card builder.
function tab(maintenance) {
  showView(maintenance ? "manage" : "build");
}
function option(v, t) {
  const o = document.createElement("option");
  o.value = v;
  o.textContent = t;
  return o;
}
// One grammar for discovery, required inputs, rendering and the editor. Offsets are
// textarea offsets (end exclusive). Lines and columns are 1-based, including CRLF input.
function recipeTokens(text) {
  const tokens = [];
  let line = 1, start = 0, next = text.indexOf("\n");
  function advance(to) {
    while (next !== -1 && next < to) {
      line++;
      start = next + 1;
      next = text.indexOf("\n", start);
    }
  }
  for (const m of text.matchAll(/{{\s*([A-Z][A-Z0-9_]*)\s*}}/g)) {
    advance(m.index);
    const token = { key: m[1], start: m.index, end: m.index + m[0].length, line, col: m.index - start + 1 };
    advance(token.end);
    token.endLine = line;
    tokens.push(token);
  }
  return tokens;
}
function keys(t) {
  return [...new Set(recipeTokens(t).map((token) => token.key))];
}
// Substitution is single-pass. Values (including '$&' and nested block text) are literal.
// A preview can collect origins as each piece is emitted, independently of the output.
function expandRecipeTokens(text, values, tokens, trace) {
  let out = "", at = 0, line = 1;
  for (const token of tokens) {
    const literal = text.slice(at, token.start);
    const value = Object.hasOwn(values, token.key) ? String(values[token.key]) : "{{" + token.key + "}}";
    out += literal + value;
    if (trace) {
      if (literal) trace(literal, line);
      trace(value, token.line, token.key);
    }
    at = token.end;
    line = token.endLine;
  }
  const tail = text.slice(at);
  if (trace && (tail || !tokens.length)) trace(tail, line);
  return out + tail;
}
// Device fields that will actually be emitted: placeholders in the main template plus
// those in role templates used by at least one port. Unused roles are ignored.
// Management interface used for {{MGMT_INTERFACE}}: "svi" (Vlan<MGMT_VLAN>) or "loopback"
// (Loopback<MGMT_LOOPBACK>). Recipes without the field (older files) are SVI recipes.
function mgmtInterfaceMode(r) {
  return r && CONFIG.MGMT_INTERFACE_MODES.includes(r.mgmtInterface) ? r.mgmtInterface : "svi";
}
// The per-device field that {{MGMT_INTERFACE}} binds in this recipe.
function mgmtImpliedKey(r) {
  return mgmtInterfaceMode(r) === "loopback" ? "MGMT_LOOPBACK" : "MGMT_VLAN";
}
function mgmtSourcesText(r) {
  return r && typeof r.mgmtSources === "string" ? r.mgmtSources : CONFIG.MGMT_SOURCES_DEFAULT;
}
// True when {{MGMT_INTERFACE}} is emitted anywhere: template, a used role, or a used {{MGMT_SOURCES}} block.
function usesMgmtInterface(r) {
  return effectiveTemplateTexts(r).some((t) => keys(t).includes("MGMT_INTERFACE"));
}
function effectiveTemplateTexts(r) {
  const texts = [r.template || ""];
  // {{MGMT_SOURCES}} pulls in the recipe's management source block; its placeholders count too.
  if (keys(r.template || "").includes("MGMT_SOURCES")) texts.push(mgmtSourcesText(r));
  if (keys(r.template || "").includes("PORTS")) {
    const used = new Set();
    if (Array.isArray(r.ports)) {
      for (const p of r.ports) {
        if (p && typeof p.role === "string" && ROLE_NAMES.includes(p.role)) used.add(p.role);
      }
    }
    ensureRoles(r);
    for (const role of used) {
      if (typeof r.roles[role] === "string") texts.push(r.roles[role]);
    }
  }
  return texts;
}
function deviceKeys(r) {
  const skip = ["PORTS", "VLANS", "MGMT_SOURCES", ...CONFIG.RESERVED_VALUE_KEYS];
  const out = new Set();
  for (const k of effectiveTemplateTexts(r).flatMap(keys)) {
    // {{MGMT_INTERFACE}} is derived: it binds MGMT_VLAN (SVI) or MGMT_LOOPBACK (Loopback) instead.
    if (k === "MGMT_INTERFACE") out.add(mgmtImpliedKey(r));
    else if (!skip.includes(k)) out.add(k);
  }
  return [...out];
}
function findPortByName(ports, name) {
  if (!Array.isArray(ports)) return null;
  const exact = ports.find((p) => p && p.name === name);
  if (exact) return exact;
  const lower = String(name || "").toLowerCase();
  const ci = ports.filter((p) => p && typeof p.name === "string" && p.name.toLowerCase() === lower);
  return ci.length === 1 ? ci[0] : null;
}
// Re-matches port assignments to the current interface list by name (case-insensitive when
// unambiguous). opts.allowDrop=true discards unmatched ports (Apply / confirmed load); by default
// they are PRESERVED so opening or rendering never silently loses assignments.
function normalizePorts(r, opts) {
  opts = opts || {};
  const allowDrop = !!opts.allowDrop;
  const oldPorts = Array.isArray(r.ports) ? r.ports.slice() : [];
  const used = new Set();
  const kept = [];
  const added = [];
  const aligned = (r.interfaces || []).map((name, i) => {
    const prev = findPortByName(oldPorts, name);
    if (prev && !used.has(prev)) {
      used.add(prev);
      if (typeof prev.ip !== "string") prev.ip = "";
      if (typeof prev.mask !== "string") prev.mask = "";
      prev.name = name;
      kept.push(name);
      return prev;
    }
    added.push(name);
    return {
      name,
      role: i === 0 ? "trunk" : "unused",
      vlan: "",
      description: i === 0 ? "Uplink" : "",
      ip: "",
      mask: "",
    };
  });
  const orphanPorts = oldPorts.filter((p) => p && !used.has(p));
  const orphanMeta = orphanPorts.map((p) => ({
    name: p.name || "(unnamed)",
    role: typeof p.role === "string" ? p.role : "?",
    vlan: typeof p.vlan === "string" ? p.vlan : "",
    description: typeof p.description === "string" ? p.description : "",
  }));
  if (allowDrop || !orphanPorts.length) {
    r.ports = aligned;
    return { kept, dropped: orphanMeta, added, orphans: [] };
  }
  // Preserve unmatched assignments until the user confirms a drop (Apply / load confirm).
  for (const p of orphanPorts) {
    if (typeof p.ip !== "string") p.ip = "";
    if (typeof p.mask !== "string") p.mask = "";
  }
  r.ports = aligned.concat(orphanPorts);
  return { kept, dropped: [], added, orphans: orphanMeta };
}
function formatPortRemapReport(report) {
  // Prefer a non-empty `dropped`; [] is truthy, so `||` would pick the wrong list.
  const lost =
    report && Array.isArray(report.dropped) && report.dropped.length
      ? report.dropped
      : report && Array.isArray(report.orphans) && report.orphans.length
        ? report.orphans
        : [];
  if (!lost.length) return "";
  const label =
    report.dropped && report.dropped.length ? "Dropped" : "Unmatched (preserved)";
  return (
    label +
    " port assignments (no matching interface name): " +
    lost
      .map((d) => {
        let s = d.name + " (" + d.role;
        if (d.vlan) s += ", vlan " + d.vlan;
        if (d.description) s += ", " + d.description;
        return s + ")";
      })
      .join(", ") +
    "."
  );
}
function portRemapProbe(r) {
  const probe = {
    interfaces: Array.isArray(r.interfaces) ? r.interfaces.slice() : [],
    ports: Array.isArray(r.ports) ? r.ports.map((p) => ({ ...p })) : [],
  };
  return normalizePorts(probe, { allowDrop: true });
}
function collectRecipePortDropLines(recipeList) {
  const lines = [];
  for (const r of recipeList || []) {
    const report = portRemapProbe(r);
    if (!report.dropped.length) continue;
    const who = (r && r.name) || "(unnamed recipe)";
    lines.push(
      who +
        ": " +
        report.dropped
          .map((d) => d.name + " (" + d.role + ")")
          .join(", "),
    );
  }
  return lines;
}
// Confirms before permanently dropping unmatched ports on load/restore. Returns false if cancelled.
async function confirmAndDropUnmatchedPorts(recipeList, actionLabel) {
  const lines = collectRecipePortDropLines(recipeList);
  // Per-switch port settings (v0.8.0) on interfaces the recipe does not have are listed too.
  for (const r of recipeList || []) {
    const msg = formatSwitchOverrideDrops(probeSwitchOverrideDrops(r, r.interfaces));
    if (msg) lines.push(((r && r.name) || "(unnamed recipe)") + ": " + msg);
  }
  const align = () => {
    for (const r of recipeList || []) {
      normalizePorts(r, { allowDrop: true });
      alignSwitchOverrides(r, { allowDrop: true });
    }
  };
  if (!lines.length) {
    align();
    return true;
  }
  const msg =
    "Unmatched port assignments would be dropped (" +
    (actionLabel || "load") +
    "):\n\n" +
    lines.join("\n") +
    "\n\nSurvivors keep roles by interface name; new interfaces get defaults. " +
    "Cancel keeps the previous workspace / skips restore.";
  if (!(await confirmDialog("Drop unmatched port assignments?", msg, { ok: "Drop and continue", danger: true })))
    return false;
  align();
  return true;
}
function ensureRoles(r) {
  if (!r.roles) r.roles = {};
  for (const k of ROLE_NAMES) {
    if (typeof r.roles[k] !== "string") r.roles[k] = ROLES[k];
  }
  // Management-interface choice and {{MGMT_SOURCES}} block (v0.6.0). Older files get the defaults,
  // which leave their output unchanged: neither placeholder appears in an older template.
  if (!CONFIG.MGMT_INTERFACE_MODES.includes(r.mgmtInterface)) r.mgmtInterface = "svi";
  if (typeof r.mgmtSources !== "string") r.mgmtSources = CONFIG.MGMT_SOURCES_DEFAULT;
  // Export history per hostname (v0.7.0): the last exported text, for the "changes since" view.
  if (!r.exports || typeof r.exports !== "object" || Array.isArray(r.exports)) r.exports = {};
  return r;
}
