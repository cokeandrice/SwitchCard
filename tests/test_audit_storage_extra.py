"""SC25 storage boundaries, using local synthetic work only."""
import json

import pytest

from helpers import click_dialog, downloads, ev, stub_downloads


def save_panel(page):
    ev(page, "() => { $('saveWorkPanel').open = true }")


def seed_backup(page, *, old=False, site="Candidate"):
    return ev(page, """([old,site]) => {
        const a = structuredClone(autosavePayload());
        a.project.recipes[0].values.SITE = site;
        a.project.customSkuPresets = {Incoming:['Gi1/2']};
        if (old) { a.release = '0.8.0'; a.project.version = 5; }
        const key = old ? 'switchcard-autosave-backups' : CONFIG.AUTOSAVE_BACKUP_KEY;
        const b = backupEntry(JSON.stringify(a), old ? 'switchcard-autosave-v21' : AUTOSAVE_KEY, 'sample');
        const raw = JSON.stringify([b]);
        localStorage.setItem(key,raw);
        refreshBackupButtons();
        return raw;
    }""", [old, site])


def test_failed_resume_keeps_session_private_and_presets_intact(page):
    save_panel(page)
    page.fill("#value_SITE", "First")
    first = ev(page, "() => { autosave(); return localStorage.getItem(AUTOSAVE_KEY) }")
    page.check("#sessionOnly")
    page.fill("#value_SITE", "Private")
    ev(page, """() => {
        setCustomSkuPresets({Private:['Gi1/1']});
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
            if (k === AUTOSAVE_KEY) throw new DOMException('Full', 'QuotaExceededError');
            return write.call(this,k,v);
        };
    }""")
    page.uncheck("#sessionOnly")
    click_dialog(page, "Resume autosave")
    assert page.is_checked("#sessionOnly")
    assert ev(page, "() => localStorage.getItem(AUTOSAVE_KEY)") == first
    assert ev(page, "() => localStorage.getItem(CUSTOM_SKU_PRESETS_KEY)") is None
    assert "Private" not in ev(page, "() => JSON.stringify(localStorage)")


def test_failed_browser_write_and_download_request_keep_replace_warning(page):
    stub_downloads(page)
    page.fill("#value_SITE", "Only live")
    ev(page, """() => {
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
            if (k === AUTOSAVE_KEY) throw Error('No space');
            return write.call(this,k,v);
        };
    }""")
    page.click("#saveProject")
    assert json.loads(downloads(page)[0]["text"])["recipes"][0]["values"]["SITE"] == "Only live"
    assert ev(page, "() => dirty && !localStorage.getItem(AUTOSAVE_KEY)")
    assert ev(page, "() => !dispatchEvent(new Event('beforeunload',{cancelable:true}))")


def test_restored_browser_only_edits_need_confirmation_even_without_a_draft(page):
    incoming = ev(page, "() => JSON.stringify(project())")
    page.fill("#value_SITE", "Browser only")
    page.reload()
    page.wait_for_function("() => bootDone")
    page.set_input_files("#projectInput", dict(name="other.json", mimeType="application/json", buffer=incoming.encode()))
    page.wait_for_function("() => !busy || document.querySelector('dialog[open]')")
    assert page.locator("dialog[open]").count()
    click_dialog(page, "Cancel")
    assert page.input_value("#value_SITE") == "Browser only"


def test_clear_checks_replaced_settings_even_when_keys_are_unchanged(page):
    save_panel(page)
    ev(page, "() => localStorage.setItem(CONFIG.THEME_KEY, 'dark')")
    page.click("#clearAutosave")
    ev(page, "() => localStorage.setItem(CONFIG.THEME_KEY, 'light')")
    click_dialog(page, "Clear")
    assert ev(page, "() => localStorage.getItem(CONFIG.THEME_KEY)") == "light"


def test_foreign_preset_edit_is_not_overwritten_by_stale_or_imported_settings(page):
    ev(page, """async () => {
        localStorage.setItem(CUSTOM_SKU_PRESETS_KEY, JSON.stringify({Elsewhere:['Gi1/3']}));
        const p = structuredClone(project());
        p.customSkuPresets = {Imported:['Gi1/1']};
        await acceptProject(validateProject(p), null);
        setCustomSkuPresets({Here:['Gi1/2']});
    }""")
    assert ev(page, "() => JSON.parse(localStorage.getItem(CUSTOM_SKU_PRESETS_KEY)).Elsewhere") == ["Gi1/3"]


def test_old_and_new_backups_download_restore_and_clear_together(page):
    save_panel(page)
    old = seed_backup(page, old=True, site="Legacy")
    current = seed_backup(page)
    assert page.locator("#backupSlot option").count() == 2
    page.select_option("#backupSlot", index=1)
    stub_downloads(page)
    page.click("#downloadBackup")
    assert downloads(page)[0]["text"] == json.loads(old)[0]["raw"]
    page.click("#restoreBackup")
    click_dialog(page, "Restore it")
    assert page.input_value("#value_SITE") == "Legacy"
    assert ev(page, "() => localStorage.getItem('switchcard-autosave-backups')") == old
    assert ev(page, "() => JSON.parse(localStorage.getItem(AUTOSAVE_KEY)).project.version") == 6
    assert json.loads(current)[0]["raw"] in ev(page, "() => loadAutosaveBackups().map(b => b.raw)")
    page.click("#clearAutosave")
    assert "3 autosave backup" in page.inner_text("dialog[open]")
    click_dialog(page, "Clear")
    assert ev(page, "() => Object.keys(localStorage).filter(k => k.startsWith('switchcard-'))") == [
        "switchcard-autosave-v22-imported"]


def test_restore_aborts_if_backup_list_changes_during_confirmation(page):
    save_panel(page)
    seed_backup(page)
    page.fill("#value_SITE", "Keep live")
    ev(page, "() => autosave()")
    page.click("#restoreBackup")
    page.wait_for_selector("dialog[open]")
    raw = seed_backup(page, site="Other tab")
    click_dialog(page, "Open and replace")
    assert page.input_value("#value_SITE") == "Keep live"
    assert ev(page, "() => localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY)") == raw


@pytest.mark.parametrize("source", ["project", "backup"])
def test_preview_failure_restores_live_state_draft_and_stored_bytes(page, source):
    save_panel(page)
    seed_backup(page)
    page.fill("#value_SITE", "Original")
    page.click("#railManage")
    page.fill("#recipeName", "Pending draft")
    before = ev(page, """() => {
        autosave();
        const preview = renderPreview;
        renderPreview = () => {
            if (current().values.SITE === 'Candidate') throw Error('Synthetic preview failure');
            return preview();
        };
        return [project(), collectDraft(), JSON.stringify(localStorage)];
    }""")
    if source == "project":
        raw = ev(page, "() => readAutosaveBackup(0).raw")
        page.set_input_files("#projectInput", dict(name="copy.json", mimeType="application/json", buffer=raw.encode()))
    else:
        ev(page, "() => { $('restoreBackup').click() }")
    click_dialog(page, "Open and replace")
    page.wait_for_function("() => !busy")
    assert ev(page, "() => [project(), collectDraft(), JSON.stringify(localStorage)]") == before
    assert page.input_value("#recipeName") == "Pending draft"
    assert ev(page, "() => dirty && editorPending && !autosavePaused")
    assert not page.problems


@pytest.mark.parametrize("choice", ["Restore it", "Start with the examples"])
def test_legacy_prompt_cannot_resurrect_a_copy_cleared_elsewhere(page, choice):
    ev(page, """() => {
        const a = structuredClone(autosavePayload());
        a.release = '0.8.0'; a.project.version = 5;
        a.project.recipes[0].values.SITE = 'Old slot';
        localStorage.setItem('switchcard-autosave-v21', JSON.stringify(a));
    }""")
    page.reload()
    page.wait_for_selector("dialog[open]")
    ev(page, """() => {
        localStorage.removeItem('switchcard-autosave-v21');
        localStorage.setItem(CONFIG.LEGACY_AUTOSAVE_READ_KEY, '1');
    }""")
    click_dialog(page, choice)
    page.wait_for_function("() => bootDone")
    assert "Old slot" not in ev(page, "() => JSON.stringify(localStorage)")


def test_interrupted_restore_keeps_unflushed_work_in_journal(page):
    seed_backup(page)
    ev(page, """() => {
        autosave();
        const previous = loadAutosaveBackups();
        const live = structuredClone(autosavePayload());
        live.project.recipes[0].values.SITE = 'Unflushed';
        const saved = backupEntry(JSON.stringify(live), AUTOSAVE_KEY, 'interrupted');
        saved.restoreTransaction = {previous, nextRaw:previous[0].raw, priorHash:quickHash(browserHead)};
        writeAutosaveBackups([saved], true);
    }""")
    page.reload()
    page.wait_for_function("() => bootDone")
    assert ev(page, "() => listAutosaveBackups().map(x => JSON.parse(x.b.raw).project.recipes[0].values.SITE)") == [
        "Unflushed", "Candidate"]


def test_current_write_failure_rolls_back_and_offers_a_separate_copy(page):
    save_panel(page)
    backups = seed_backup(page)
    page.fill("#value_SITE", "Unexported")
    raw = ev(page, """() => {
        autosave();
        const write = Storage.prototype.setItem;
        Storage.prototype.setItem = function(k,v) {
            if (k === AUTOSAVE_KEY) throw Error('Quota');
            return write.call(this,k,v);
        };
        return localStorage.getItem(AUTOSAVE_KEY);
    }""")
    page.click("#restoreBackup")
    click_dialog(page, "Open and replace")
    assert page.input_value("#value_SITE") == "Unexported"
    assert ev(page, "() => localStorage.getItem(AUTOSAVE_KEY)") == raw
    assert ev(page, "() => localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY)") == backups
    assert page.is_visible("#saveSessionCopy")
    assert ev(page, "() => dirty && autosavePaused")


def test_listing_backups_in_another_session_does_not_finalize_active_journal(page):
    save_panel(page)
    page.check("#sessionOnly")
    seed_backup(page)
    stored = ev(page, """() => {
        const previous = loadAutosaveBackups();
        const head = backupEntry(JSON.stringify(autosavePayload()), AUTOSAVE_KEY, 'writing');
        head.restoreTransaction = {previous, nextRaw:previous[0].raw, priorHash:quickHash(null)};
        writeAutosaveBackups([head], true);
        const raw = localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY);
        refreshBackupButtons();
        return raw;
    }""")
    assert ev(page, "() => localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY)") == stored
    page.click("#clearAutosave")
    assert "2 autosave backup" in page.inner_text("dialog[open]")
    click_dialog(page, "Cancel")
    assert ev(page, "() => localStorage.getItem(CONFIG.AUTOSAVE_BACKUP_KEY)") == stored


@pytest.mark.parametrize("action", ["downloadBackup", "restoreBackup"])
def test_delayed_storage_event_cannot_substitute_a_different_backup(page, action):
    save_panel(page)
    seed_backup(page)
    stub_downloads(page)
    before = ev(page, """() => {
        // Simulate a writer before this tab receives its storage event.
        const a = structuredClone(autosavePayload());
        a.project.recipes[0].values.SITE = 'Unexpected';
        backupAutosave(JSON.stringify(a), AUTOSAVE_KEY, 'other tab');
        return JSON.stringify(localStorage);
    }""")
    page.click("#" + action)
    assert downloads(page) == []
    assert ev(page, "() => JSON.stringify(localStorage)") == before
    # The selected copy still exists, now one slot later. A retry must use it.
    page.click("#downloadBackup")
    assert json.loads(downloads(page)[0]["text"])["project"]["recipes"][0]["values"]["SITE"] == "Candidate"


def test_running_save_keeps_session_control_locked_through_a_conflict(page):
    assert ev(page, """async () => {
        let locked;
        await run(async () => {
            autosave();
            locked = $('sessionOnly').disabled;
            localStorage.removeItem(AUTOSAVE_KEY);
            browserCopyUnchanged();
        });
        return [locked, $('sessionOnly').disabled];
    }""") == [True, True]
