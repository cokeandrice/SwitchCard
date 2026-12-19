"""SC25 regressions. Only synthetic files, fresh Chromium contexts and the local HTML."""
import json

import pytest

from helpers import HTML, click_dialog, ev, stub_downloads
from test_next_cards import setup_cards


def reload_app(page):
    page.reload()
    page.wait_for_function("() => bootDone")


def open_json(page, project):
    page.set_input_files("#projectInput", dict(name="test.json", mimeType="application/json",
                                              buffer=json.dumps(project).encode()))
    page.wait_for_function("() => !busy || document.querySelector('dialog[open]')")


def save_panel(page):
    ev(page, "() => { showView('build'); $('saveWorkPanel').open = true; }")


def freeze_debounce(page):
    page.clock.install(time="2026-01-01T00:00:00Z")
    page.clock.pause_at("2026-01-01T00:01:00Z")


@pytest.mark.parametrize("action", ["saveProject", "savePackage"])
def test_denied_download_keeps_session_only_work_protected(page, action):
    setup_cards(page, 1)
    save_panel(page)
    page.check("#sessionOnly")
    page.fill("#value_SITE", "Only in this tab")
    page.context.new_cdp_session(page).send("Page.setDownloadBehavior", {"behavior": "deny"})
    with page.expect_download() as pending:
        page.click("#" + action)
    assert pending.value.failure()
    assert ev(page, "() => !dispatchEvent(new Event('beforeunload', {cancelable:true}))")


def test_open_after_reload_preserves_browser_only_draft(page):
    incoming = ev(page, "() => project()")
    page.fill("#value_SITE", "Only local")
    page.click("#railManage")
    ev(page, "() => { $('teamHintsPanel').open = true }")
    page.fill("#teamPoliciesEditor", "forbid LOCAL_DRAFT")
    reload_app(page)
    assert ev(page, "() => policyDraft") == "forbid LOCAL_DRAFT"
    open_json(page, incoming)
    if page.locator("dialog[open]").count():
        page.keyboard.press("Escape")
    page.wait_for_function("() => !busy && !autosaveTimer")
    assert ev(page, """() => [localStorage.getItem(AUTOSAVE_KEY), ...loadAutosaveBackups().map(b => b.raw)]
        .some(raw => raw?.includes('Only local') && raw.includes('LOCAL_DRAFT'))""")


def test_clear_cannot_remove_a_copy_created_during_confirmation(page):
    save_panel(page)
    with page.context.new_page() as other:
        other.goto(HTML.as_uri())
        other.wait_for_function("() => bootDone")
        page.click("#clearAutosave")  # The displayed count is zero.
        other.fill("#value_SITE", "Other tab")
        page.wait_for_function("() => !!storageGuard")
        saved = ev(page, "() => localStorage.getItem(AUTOSAVE_KEY)")
        assert "Other tab" in saved
        click_dialog(page, "Clear")
        assert ev(page, "raw => localStorage.getItem(AUTOSAVE_KEY) === raw", saved)


def test_save_then_clear_really_cancels_the_previous_timer(page):
    stub_downloads(page)
    save_panel(page)
    freeze_debounce(page)
    page.fill("#value_SITE", "Must stay cleared")
    page.click("#saveProject")
    page.click("#clearAutosave")
    click_dialog(page, "Clear")
    assert ev(page, "() => localStorage.getItem(AUTOSAVE_KEY) === null")
    page.clock.fast_forward(1000)
    assert ev(page, "() => localStorage.getItem(AUTOSAVE_KEY) === null")


def test_cancel_backup_restore_keeps_pending_edit_on_reload(page):
    save_panel(page)
    ev(page, """() => { autosave(); backupAutosave(localStorage.getItem(AUTOSAVE_KEY), AUTOSAVE_KEY, 'test');
        refreshBackupButtons(); }""")
    freeze_debounce(page)
    page.fill("#value_SITE", "Newest edit")
    page.click("#restoreBackup")
    click_dialog(page, "Cancel")
    reload_app(page)
    assert page.input_value("#value_SITE") == "Newest edit"


def test_previous_release_backup_array_is_still_recoverable(page):
    raw = ev(page, """() => { const a = structuredClone(autosavePayload());
        a.project.version = 5; a.release = '0.8.0'; a.project.recipes[0].values.SITE = 'Only backup';
        const b = backupEntry(JSON.stringify(a), 'switchcard-autosave-v21', 'declined');
        b.backedUpBy = a.release;
        localStorage.setItem('switchcard-autosave-backups', JSON.stringify([b])); return b.raw; }""")
    reload_app(page)
    assert ev(page, "raw => listAutosaveBackups().some(({b}) => b.raw === raw)", raw)


def test_import_never_leaves_a_mixed_workspace_after_render_error(page):
    page.fill("#value_SITE", "Original")
    page.wait_for_function("() => !autosaveTimer")
    incoming = ev(page, "() => project()")
    incoming["recipes"][0]["values"]["SITE"] = "Incoming"
    # Within the template limit, but spreading one DOM argument per line throws in Chromium.
    incoming["recipes"][0]["template"] = "!\n" * 135000 + "! {{SITE}}"
    open_json(page, incoming)
    if page.locator("dialog[open]").count():
        click_dialog(page, "Open and replace")
    page.wait_for_function("() => !busy")
    assert ev(page, "() => $('template').value === current().template")
    if "Could not finish" in page.text_content("#status"):
        assert page.input_value("#value_SITE") == "Original"
    assert not page.problems


@pytest.mark.parametrize("field", ["preset", "policy"])
def test_ui_cannot_save_an_unopenable_workspace(page, field):
    page.fill("#value_SITE", "Unrelated work")
    page.click("#railManage")
    if field == "preset":
        page.fill("#customSkuName", "Panel\u00a0A")
        page.click("#saveSkuPreset")
        if ev(page, "() => editorPending"):
            page.click("#applyRecipe")
            click_dialog(page, "Apply interfaces")
    else:
        ev(page, "() => { $('teamHintsPanel').open = true }")
        page.fill("#teamPoliciesEditor", "R" * 500001)
    stub_downloads(page)
    page.click("#saveProject")
    page.wait_for_function("() => !autosaveTimer")
    errors = ev(page, """async () => {
        await Promise.all(__dlPending);
        const copies = [localStorage.getItem(AUTOSAVE_KEY), ...__dl.map(d => d.text)].filter(Boolean);
        return copies.map(raw => { try {
            const {p} = parseWorkspaceFile(JSON.parse(raw));
            return p.recipes[0].values.SITE === 'Unrelated work' ? '' : 'Lost SITE'; }
            catch (e) { return e.message; } }).filter(Boolean);
    }""")
    assert not errors
    assert ev(page, "() => dirty || __dl.length > 0")


def test_accepted_port_schedule_fits_save_project(page):
    stub_downloads(page)
    result = ev(page, r"""async () => {
        const r = current();
        r.interfaces = gi(80); normalizePorts(r); r.values.MGMT_MASK = '255.255.0.0';
        const before = r.switches = countedUpRows(r, [], 500).rows;
        const lines = before.flatMap((row, i) => r.interfaces.map((_, j) =>
            row.values.HOSTNAME + ',Gi1/' + (j+1) + ',Panel ' + (i+1) + ' port ' + (j+1) + ' ' + 'X'.repeat(168)));
        const text = ['HOSTNAME,INTERFACE,DESCRIPTION', ...lines].join('\n');
        const plan = portSchedulePlan(r, text);
        if (plan.errors.length) return plan.errors[0];
        csvCommit(r, {...plan, text, box:{value:text}, stamp:csvStamp(r)}, 'Schedule');
        if (r.switches === before) return 'unchanged';
        await $('saveProject').onclick();
        return __dl.length ? 'download' : $('status').textContent;
    }""")
    assert result in ("unchanged", "download")


@pytest.mark.parametrize("names, locale", [
    (("z.bin", "\u00e4.bin"), "sv-SE"),
    (("file\u200b.bin",), "en-US"),
], ids=["locale", "zero-width"])
def test_unmodified_team_package_reopens(browser, tmp_path, names, locale):
    for name in names:
        (tmp_path / name).write_bytes(b"sample")
    with browser.new_context(offline=True, locale="en-US") as sender:
        p = sender.new_page()
        p.goto(HTML.as_uri())
        p.wait_for_function("() => bootDone")
        p.click("#railManage")
        p.fill("#baseVersion", "Lab")
        p.set_input_files("#folderInput", tmp_path)
        p.wait_for_function("() => !busy")
        if locale == "en-US" and ev(p, "() => !baseline"):
            assert "Could not finish" in p.inner_text("#status")
            return  # Rejecting the hidden character before saving also protects the user.
        save_panel(p)
        with p.expect_download() as pending:
            p.click("#savePackage")
        data = pending.value.path().read_bytes()
    with browser.new_context(offline=True, locale=locale) as receiver:
        p = receiver.new_page()
        p.goto(HTML.as_uri())
        p.wait_for_function("() => bootDone")
        p.set_input_files("#packageInput", dict(name="team.zip", mimeType="application/zip", buffer=data))
        p.wait_for_function("() => !busy")
        assert ev(p, "() => baseline?.version") == "Lab", p.inner_text("#status")
