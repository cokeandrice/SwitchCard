"""Offline evidence regressions. Synthetic fixtures only, using the single session browser."""
import base64
import csv
import hashlib
import io
import json
import zipfile

from helpers import HTML, click_dialog, downloads, ev, stub_downloads
from test_next_cards import send, setup_cards


def _finish(page):
    page.wait_for_function("() => !busy")


def _upload(page, selector, raw, name="card.zip"):
    page.set_input_files(selector, {"name": name, "mimeType": "application/zip", "buffer": raw})


def _download(page, selector):
    with page.expect_download() as pending:
        page.click(selector)
    _finish(page)
    return pending.value.path().read_bytes()


def _sheet(page):
    page.locator("#fieldRecord").evaluate("d => d.open = true")
    return _download(page, "#fieldSheet").decode("utf-8")


def _record_pass(page):
    page.locator("#fieldRecord").evaluate("d => d.open = true")
    page.click("#recordField")
    page.fill("#testDevice", "Synthetic rig v1")
    page.fill("#testNote", "PRIVATE-OBSERVATION-73")
    page.select_option("#testOutcome", "Passed")
    click_dialog(page, "Record observation")
    assert "Passed" in page.inner_text("#fieldStatus")


def _load_folder(page, root, model="IE3100", label="Lab"):
    page.click("#railManage")
    page.select_option("#baseModel", model)
    page.fill("#baseVersion", label)
    page.set_input_files("#folderInput", root)
    _finish(page)


def _package(page):
    page.click("#railBuild")
    page.locator("#saveWorkPanel").evaluate("d => d.open = true")
    return _download(page, "#savePackage")


def test_zip_requires_exact_root_filename(page):
    setup_cards(page, 1)
    # Use an independent writer because the app now refuses the invisible name.
    normal = bytes(ev(page, r"""async () => Array.from(new Uint8Array(
        await (await zip(buildCardFiles(cardRows(current())[0].x))).arrayBuffer()))"""))
    sink = io.BytesIO()
    with zipfile.ZipFile(io.BytesIO(normal)) as original, zipfile.ZipFile(sink, "w") as candidate:
        for item in original.namelist():
            name = "\ufeff" + item if item == "editcontent.txt" else item
            candidate.writestr(name, original.read(item))
    raw = sink.getvalue()
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        assert "editcontent.txt" not in archive.namelist()
        assert "\ufeffeditcontent.txt" in archive.namelist()
    _upload(page, "#verifyZips", raw)
    _finish(page)
    assert not ev(page, "() => Object.values(current().cardJobs || {}).some(j => j.checked)"), (
        page.inner_text("#verificationResult")
    )


def test_failed_recheck_of_same_build_folder_is_visible_at_handoff(page, tmp_path):
    setup_cards(page, 1)
    page.click("#railBuild")
    raw = send(page, "#downloadCard")
    with zipfile.ZipFile(io.BytesIO(raw)) as archive:
        for name in ("editcontent.txt", "image.bin"):
            (tmp_path / name).write_bytes(archive.read(name))
    page.click("#railCards")
    page.select_option("#verifyTarget", "build")
    page.set_input_files("#verifyFolder", tmp_path)
    _finish(page)
    assert "Verified folder" in page.inner_text("#buildEvidence")
    (tmp_path / "image.bin").write_bytes(b"b")
    page.set_input_files("#verifyFolder", tmp_path)
    _finish(page)
    assert "0 matched" in page.inner_text("#verificationResult")
    assert "File status: Verified folder" not in _sheet(page).splitlines()


def test_external_pass_is_not_current_under_another_baseline_family(page, tmp_path):
    setup_cards(page, 1)
    _record_pass(page)
    (tmp_path / "image.bin").write_bytes(b"a")
    (tmp_path / "editcontent.txt").write_bytes(b"old")
    _load_folder(page, tmp_path, "IE9300")
    page.click("#railCards")
    assert "another model" in page.inner_text("#cdGates")
    assert "Device test (operator report): Passed" not in _sheet(page)


def test_rail_refresh_cannot_commit_an_obsolete_readback(page):
    setup_cards(page, 1)
    raw = send(page, ".cd-card")
    page.click("#railBuild")
    # Control disk latency and the normal delayed rail refresh. All edits go via the UI.
    page.clock.install(time="2026-05-01T12:00:00Z")
    page.clock.pause_at("2026-05-01T12:00:05Z")
    ev(page, """() => {
        const read = Blob.prototype.arrayBuffer;
        const waiting = new Promise(done => window.releaseRead = done);
        Blob.prototype.arrayBuffer = async function () {
            window.readStarted = true;
            await waiting;
            return read.call(this);
        };
    }""")
    page.click("#railCards")
    _upload(page, "#verifyZips", raw)
    page.clock.run_for(300)
    page.clock.resume()
    assert ev(page, "() => window.readStarted && busy")
    if page.is_enabled(".cd-status"):
        page.click(".cd-status")
    host = page.locator('#swRows input[data-key="HOSTNAME"]')
    if host.is_visible() and host.is_enabled():
        host.fill("REPLACEMENT")
    ev(page, "() => releaseRead()")
    _finish(page)
    current_host, jobs = ev(page, """() => [
        current().switches[0].values.HOSTNAME, Object.values(current().cardJobs || {})
    ]""")
    assert not [j for j in jobs if j["checked"] and j["host"] != current_host], page.inner_text("#status")


def test_only_bound_addresses_appear_in_manifest_and_handoff(page):
    setup_cards(page, 1)
    stale = ev(page, """() => {
        const r = current();
        r.template = r.template.replace('{{MGMT_IP}}', '192.0.2.99');
        renderAll(); showView('cards');
        return r.switches[0].values.MGMT_IP;
    }""")
    page.click(".cd-card")
    assert stale not in click_dialog(page, "Cancel")
    _finish(page)
    stub_downloads(page)
    page.click("#cdAll")
    page.check("dialog[open] input[type=checkbox]")
    page.click("dialog[open] .dialog-actions .primary")
    _finish(page)
    card, manifest = downloads(page)
    with zipfile.ZipFile(io.BytesIO(base64.b64decode(card["b64"]))) as archive:
        config = archive.read("editcontent.txt").decode("ascii")
    assert "192.0.2.99" in config and stale not in config
    row = next(csv.DictReader(io.StringIO(manifest["text"]), delimiter="\t"))
    page.locator("#fieldRecord").evaluate("d => d.open = true")
    page.click("#fieldSheet")
    sheet = downloads(page)[-1]["text"]
    assert stale not in row["mgmt_ip"] and stale not in sheet, (row["mgmt_ip"], sheet)


def test_role_specific_hostname_does_not_collapse_distinct_outputs(page):
    setup_cards(page, 2)
    ev(page, r"""() => {
        const r = current();
        r.template = r.template.replace('hostname {{HOSTNAME}}\n', '');
        r.roles.trunk += '\n! {{HOSTNAME}}';
        for (const row of r.switches) row.ports[r.ports[0].name] = {role:'unused'};
        renderAll(); showView('cards');
    }""")
    stub_downloads(page)
    for button in ("#cdAll", "#cdText"):
        page.click(button)
        page.check("dialog[open] input[type=checkbox]")
        page.click("dialog[open] .dialog-actions .primary")
        _finish(page)
    out = downloads(page)
    manifest = list(csv.DictReader(io.StringIO(out[2]["text"]), delimiter="\t"))
    assert len({x["editcontent_sha256"] for x in manifest}) == 2
    names = [x["file"] for x in manifest]
    assert len(set(names)) == 2 and len(out) == 4, (names, page.inner_text("#status"))


def test_removed_rows_leave_no_private_evidence_in_new_copies(page):
    setup_cards(page, 1)
    _record_pass(page)
    row_key = ev(page, "() => 'row/' + current().switches[0].id")
    send(page, ".cd-card")
    page.click("#railSwitches")
    page.click("#swRemoveAll")
    click_dialog(page, "Remove all")
    project = json.loads(_download(page, "#saveProject"))
    with zipfile.ZipFile(io.BytesIO(_package(page))) as archive:
        team = json.loads(archive.read("_switchcard.json"))
    leaks = []
    for name, data in (("project", project), ("team package", team)):
        recipe = next(r for r in data["recipes"] if r["id"] == data["active"])
        assert not recipe.get("switches")
        for key in ("fieldTests", "cardJobs"):
            if row_key in recipe.get(key, {}):
                leaks.append((name, key))
    assert not leaks, leaks


def test_opening_earlier_package_clears_previous_file_result(page):
    setup_cards(page, 2)
    earlier = _package(page)
    page.click("#railCards")
    _upload(page, "#verifyZips", send(page, ".cd-card"), "private-work-order.zip")
    _finish(page)
    assert "1 matched" in page.inner_text("#verificationResult")
    _upload(page, "#packageInput", earlier, "earlier.zip")
    click_dialog(page, "Open and replace")
    _finish(page)
    assert "Team package opened" in page.inner_text("#status")
    page.click("#railCards")
    assert "0 of 2 verified" in page.inner_text("#chipCards")
    assert "private-work-order.zip" not in page.inner_text("#cards")


def test_import_does_not_reinstate_pass_with_missing_equipment(page):
    setup_cards(page, 1)
    _record_pass(page)
    # The entry form requires tested model/software. Apply the same rule on open.
    status = ev(page, """async () => {
        const p = structuredClone(project());
        Object.values(p.recipes[0].fieldTests)[0].device = '   ';
        let loaded;
        try { loaded = validateProject(p); }
        catch (e) {
            if (/equipment|device|field (test|observation)|operator/i.test(e.message)) return 'rejected';
            throw e;
        }
        await acceptProject(loaded, baseline);
        showView('cards');
        return $('fieldStatus').textContent;
    }""")
    assert "Operator report · Passed" not in status


def test_case_only_path_change_cannot_be_both_match_and_rebuild(page, tmp_path):
    setup_cards(page, 1)
    raw = send(page, ".cd-card")
    _upload(page, "#verifyZips", raw)
    _finish(page)
    page.click("#railManage")
    page.click("#adoptBaseline")
    click_dialog(page, "Use as reference")
    (tmp_path / "Image.bin").write_bytes(b"a")  # previously image.bin
    (tmp_path / "editcontent.txt").write_bytes(b"old")
    _load_folder(page, tmp_path)
    health = page.inner_text("#mediaHealth")
    page.click("#railCards")
    _upload(page, "#verifyZips", raw)
    _finish(page)
    result = page.inner_text("#verificationResult")
    page.click(".cd-card")
    review = click_dialog(page, "Cancel")
    _finish(page)
    assert not ("0 matched" in result and
                ("files match" in health or "matches the project's recorded baseline" in review)), (health, result)


def test_unchanged_team_package_reopens_across_locales(browser, tmp_path):
    (tmp_path / "\u00e4.bin").write_bytes(b"one")
    (tmp_path / "z.bin").write_bytes(b"two")
    # One browser, sequential offline contexts, no edits to the downloaded archive.
    source = browser.new_page(locale="de-DE", offline=True)
    try:
        source.goto(HTML.as_uri())
        source.wait_for_function("() => bootDone")
        _load_folder(source, tmp_path)
        package = _package(source)
    finally:
        source.close()
    target = browser.new_page(locale="sv-SE", offline=True)
    try:
        target.goto(HTML.as_uri())
        target.wait_for_function("() => bootDone")
        _upload(target, "#packageInput", package, "kit.zip")
        _finish(target)
        assert "Team package opened" in target.inner_text("#status")
    finally:
        target.close()


def test_accepted_baseline_paths_survive_team_package_round_trip(page, tmp_path):
    (tmp_path / "lab\u200bimage.bin").write_bytes(b"a")
    _load_folder(page, tmp_path)
    if ev(page, "() => !baseline"):
        assert page.is_disabled("#savePackage")
        return  # Refusing unsupported filenames at folder selection is safe too.
    package = _package(page)
    _upload(page, "#packageInput", package, "untouched.zip")
    _finish(page)
    assert "Team package opened" in page.inner_text("#status")


def test_accepted_baseline_label_preserves_observation_on_reopen(page, tmp_path):
    setup_cards(page, 1)
    (tmp_path / "image.bin").write_bytes(b"b")
    label = "L" * 601
    _load_folder(page, tmp_path, label=label)
    if ev(page, "() => baseline.version") != label:
        return  # A length limit at entry is fine.
    page.click("#railCards")
    _record_pass(page)
    data = json.loads(_download(page, "#saveProject"))
    kept, notes = ev(page, """p => {
        const reopened = validateProject(p);
        return [Object.values(reopened.recipes[0].fieldTests || {}), reopened._migrationNotes];
    }""", data)
    assert len(kept) == 1 and kept[0]["outcome"] == "Passed", notes


def test_build_text_download_updates_only_the_hostname_text_history(page):
    setup_cards(page, 1)
    page.click("#railBuild")
    send(page, "#downloadCard")
    previous = ev(page, "() => current().cardJobs.build")
    page.fill("#value_SITE", "Replacement synthetic site")
    saved = send(page, "#downloadConfig")
    page.click("#railCards")
    assert ev(page, "() => current().cardJobs.build") == previous
    digest = ev(page, "() => lastExport(current(), current().values.HOSTNAME).sha256")
    assert digest == hashlib.sha256(saved).hexdigest(), page.inner_text(".cd-last")


def test_observations_stay_private_unless_explicitly_included_once(page):
    setup_cards(page, 1)
    _record_pass(page)
    marker = b"PRIVATE-OBSERVATION-73"
    assert marker in _download(page, "#saveProject")

    def read_manifest():
        with zipfile.ZipFile(io.BytesIO(_package(page))) as archive:
            return archive.read("_switchcard.json")

    assert marker not in read_manifest()
    page.check("#teamObservations")
    assert marker in read_manifest()
    assert not page.is_checked("#teamObservations")
    assert marker not in read_manifest()
    assert marker in _download(page, "#saveProject")
