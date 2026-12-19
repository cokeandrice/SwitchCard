// Use the exact last-seen bytes. A timestamp can collide and a hash would miss a
// concurrent clear. localStorage has no compare-and-swap across browser processes.
let browserHead, storageGuard = "", sessionOnly = false, reloadingCopy = false, autosaveUnavailable = false;
function markLegacyImported() {
  try { localStorage.setItem(CONFIG.LEGACY_AUTOSAVE_READ_KEY, "1"); } catch { /* original remains available */ }
}
function showStorageGuard() {
  const reason = storageGuard || (sessionOnly ? "Session only. Browser autosave is off for this tab." :
    autosavePaused ? "Browser autosave is paused to protect your recovery copies." :
    autosaveUnavailable ? "Browser autosave failed. Keep this tab open until you have a copy." : "");
  $("storageNotice").hidden = !reason;
  $("storageReason").textContent = reason;
  $("reloadSaved").hidden = !storageGuard;
  const toggle = $("sessionOnly");
  toggle.checked = sessionOnly;
  // run() temporarily locks the controls. Update the state it will restore
  // without re-enabling a control in the middle of a save.
  if (toggle.dataset.beforeDisabled !== undefined) toggle.dataset.beforeDisabled = storageGuard ? "1" : "0";
  else toggle.disabled = !!storageGuard;
  if (storageGuard || sessionOnly) setAutosaveHint("paused");
}
function guardBrowserCopy(reason) {
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  if (protectBrowserWorkspace) dirty = true;
  storageGuard = reason;
  autosavePaused = true;
  showStorageGuard();
}
function browserCopyUnchanged() {
  if (storageGuard) return false;
  try {
    if (browserHead !== undefined && localStorage.getItem(AUTOSAVE_KEY) === browserHead) return true;
    guardBrowserCopy("The browser copy changed in another tab. Autosave is paused here.");
  } catch {
    guardBrowserCopy("Cannot read the existing browser copy. Autosave is paused.");
  }
  return false;
}
$("sessionOnly").onchange = async () => {
  if ($("sessionOnly").checked) {
    sessionOnly = true;
    clearTimeout(autosaveTimer);
    autosaveTimer = null;
    showStorageGuard();
    message("Workspace autosave paused for this tab. Save a project before closing.");
    return;
  }
  if (autosavePaused || !browserCopyUnchanged()) return showStorageGuard();
  if (!(await confirmDialog("Resume browser autosave?",
    "Save this tab’s workspace and drafts in the current browser slot. This will replace the earlier browser copy.",
    { ok: "Resume autosave" }))) return showStorageGuard();
  if (!browserCopyUnchanged()) return;
  sessionOnly = false;
  if (!autosave()) {
    // A failed resume must never turn later private edits into browser writes.
    sessionOnly = true;
    showStorageGuard();
    message("Autosave could not resume. Session only is still on. Save a separate copy before closing.");
  } else message("Browser autosave resumed with this tab’s workspace and drafts.");
};
$("saveSessionCopy").onclick = () => {
  try {
    const raw = JSON.stringify(autosavePayload());
    if (enc.encode(raw).length > MAX_PROJECT_BYTES)
      throw Error("This workspace exceeds the project file size limit. Keep the tab open and reduce its size before saving a copy.");
    download(new Blob([raw], { type: "application/json" }),
      "switchcard-workspace-" + new Date().toISOString().replace(/[:.]/g, "-") + ".json");
    message("Separate copy requested with this tab’s drafts. Check Downloads before reloading. Use Open project to restore it.");
  } catch (e) { message(e.message); }
};
$("reloadSaved").onclick = async () => {
  if (!(await confirmDialog("Reload this tab?",
    "This replaces everything in this tab, including drafts. Save a separate copy first. Reload the baseline folder after opening the browser copy.",
    { ok: "Reload browser copy", danger: true }))) return;
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (raw) parseWorkspaceFile(JSON.parse(raw));
    else return message("There is no browser copy to reload. Save your separate copy before opening another project.");
  } catch {
    return message("The browser copy cannot be restored right now. Save a separate copy and keep this tab open.");
  }
  reloadingCopy = true;
  clearTimeout(autosaveTimer);
  autosaveTimer = null;
  location.reload();
};
