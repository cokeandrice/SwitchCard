"""SC-03, SC-13, SC-14, SC-28 and SC-31. Exercise only the built offline file."""
import csv
import io

import pytest

from helpers import click_dialog, downloads, ev, stub_downloads


def switches(page, count=3):
    ev(page, """(n) => {
      const r = current();
      r.switches = n ? countedUpRows(r, [], n).rows : [];
      renderAll();
      showView('switches');
    }""", count)


def state(page):
    """Include all saved data, selection-independent config bytes and autosave, not just row count."""
    return ev(page, """() => {
      const r = current();
      return {stored: JSON.stringify(projectPayload()), dirty, autosave: localStorage.getItem(AUTOSAVE_KEY),
              hashes: checkSwitchRows(r, r.switches || []).rows.map(x => x.sha256),
              build: sha256Hex(generate(structuredClone(r)).text)};
    }""")


def load_csv(page, data, name="fleet.csv", selector="dialog[open] input[type=file]"):
    if isinstance(data, str):
        data = data.encode("utf-8")
    page.set_input_files(selector, {"name": name, "mimeType": "text/csv", "buffer": data})


def csv_rows(download):
    text = download["text"]
    assert text.endswith("\r\n") and "\n" not in text.replace("\r\n", "") and "\r\r" not in text
    return list(csv.reader(io.StringIO(text)))


def action(page, label):
    return page.locator("dialog[open] .dialog-actions").get_by_role("button", name=label, exact=True)


def paste(page, text, key="HOSTNAME", index=0):
    ev(page, """([text, key, i]) => {
        const target = [...$('swRows').querySelectorAll('input[data-key]')].filter(x => x.dataset.key === key)[i];
        target.focus();
        const dt = new DataTransfer();
        dt.setData("text/plain", text);
        const event = new ClipboardEvent("paste", { clipboardData: dt, bubbles: true, cancelable: true });
        target.dispatchEvent(event);
        if (!event.defaultPrevented) throw Error("native input would join the pasted cells");
    }""", [text, key, index])


@pytest.mark.parametrize("delimiter", [",", ";", "\t"])
def test_sc03_quotes_crlf_physical_lines_and_bom(page, delimiter):
    result = ev(page, r"""d => {
      const r = current();
      const value = '"Pump, ""West"";\r\nBay 2"';
      const csv = header => '\uFEFF\r\n' + header + d + (header === 'PORT' ? 'DESCRIPTION' : 'SITE') +
        '\r\n' + (header === 'PORT' ? 'Gi1/2' : 'SW-01') + d + value + '\r\n';
      const port = applyPortCsv(r, csv('PORT')), fleet = switchRowsFromCsv(r, csv('HOSTNAME'));
      const parsed = parseCsv(csv('PORT'));
      const bad = parseCsv(csv('PORT') + 'Gi1/3' + d + 'a' + d + 'b');
      return { raw: parsed.rawRows[0][1], d: parsed.delimiter, port: port.ports[1].description,
               site: fleet.rows[0].values.SITE, warnings: [port.warnings, fleet.warnings], bad: bad.errors };
    }""", delimiter)
    assert result["d"] == delimiter
    assert result["raw"] == 'Pump, "West";\r\nBay 2'
    assert result["port"] == result["site"] == 'Pump, "West"; Bay 2'
    assert all("quoted cell" in w[0] for w in result["warnings"])
    assert "Row 5, column 3" in result["bad"][0] and "expected 2 fields" in result["bad"][0]


@pytest.mark.parametrize(("value", "error"), [
    ("Pump, West", "expected 2 fields, got 3"),
    ("Pump,", "expected 2 fields, got 3"),
    ('"Pump\nSW-02,West', "unclosed quote"),
    ('"a"b', "closing quote"),
    ('Pump"West', "unexpected quote"),
    ("bad\ufffd", "UTF-8"),
    ("bad\u0000value", "control characters"),
])
def test_sc03_reject_whole_file_and_no_hash_changes(page, value, error):
    switches(page)
    before = state(page)
    res = ev(page, r"""v => {
        const r = current();
        const a = applyPortCsv(r, 'INTERFACE,DESCRIPTION\nGi1/1,ok\nGi1/2,' + v);
        const b = switchRowsFromCsv(r, 'HOSTNAME,SITE\nSW-01,ok\nSW-02,' + v);
        return [a.errors, b.errors, !!a.ports, b.rows.length];
    }""", value)
    assert error in res[0][0] and error in res[1][0]
    assert res[2:] == [False, 0]
    assert state(page) == before


def test_sc03_short_surplus_wrong_scope_and_shared_preview_undo(page):
    switches(page)
    ev(page, "() => {showView('build'); $('portCsvPanel').open = true}")
    before = state(page)
    for text, error in [
        ("INTERFACE,DESCRIPTION\nGi1/1,Pump, West", '"Pump, West"'),
        ("INTERFACE,ROLE,DESCRIPTION\nGi1/1,trunk", "expected 3 fields, got 2"),
        ("HOSTNAME,INTERFACE,DESCRIPTION\nA,Gi1/1,West", "Port schedule"),
        ('INTERFACE,DESCRIPTION\nGi1/1,"unfinished', "unclosed quote"),
        ("INTERFACE,VLAN\nGi1/2,\"1\n0\"", "one line"),
    ]:
        page.fill("#portCsv", text)
        assert error in page.inner_text("#portCsvSummary")
        assert page.is_disabled("#applyPortCsv")
        assert state(page) == before
    page.fill("#portCsv", 'INTERFACE,DESCRIPTION\nGi1/1,"Pump,\nWest"')
    assert "Pump, West" in page.inner_text("#portCsvSummary")
    assert state(page) == before
    page.click("#applyPortCsv")
    assert state(page) == before
    assert page.is_disabled("dialog .primary")
    page.get_by_label("Include these protected links in this change").check()
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports[0].description") == "Pump, West"
    page.click("#portCsvUndo")
    assert state(page)["stored"] == before["stored"]
    assert page.problems == []


def test_sc13_read_races_oversize_failure_and_explicit_return(page):
    switches(page, 0)
    before = state(page)
    page.click("#swImport")
    ev(page, """() => {
        const read = File.prototype.text;
        File.prototype.text = function() {
          if (this.name === 'slow.csv') return new Promise(resolve => {window.finishSlow = resolve});
          if (this.name === 'fail.csv') return Promise.reject(Error('test read error'));
          return read.call(this);
        };
    }""")
    load_csv(page, "HOSTNAME\nSW-A", "slow.csv")
    assert action(page, "Add to the list").is_disabled()
    load_csv(page, "HOSTNAME\nSW-B", "b.csv")
    page.wait_for_function("() => document.querySelector('dialog textarea').value.endsWith('SW-B')")
    ev(page, "() => finishSlow('HOSTNAME\\nSW-A')")
    assert page.input_value("dialog textarea") == "HOSTNAME\nSW-B"
    for f, data in [("too-big.csv", b"x" * (2 * 1024 * 1024 + 1)), ("fail.csv", "x")]:
        load_csv(page, data, f)
        assert action(page, "Add to the list").is_disabled()
        assert action(page, "Replace the list").is_disabled()
        assert page.input_value("dialog textarea") == ""
        assert state(page) == before
        page.get_by_role("button", name="Return to previous text").click()
        assert page.input_value("dialog textarea").endswith("SW-B")
    click_dialog(page, "Add to the list")
    assert ev(page, "() => current().switches[0].values.HOSTNAME") == "SW-B"
    page.click("#swCsvUndo")
    assert state(page)["stored"] == before["stored"]
    assert page.problems == []


def test_sc13_matching_ids_counts_confirmation_undo_and_validation(page):
    switches(page, 2)
    before = state(page)
    ids = ev(page, "() => current().switches.map(row => row.id)")
    data = "HOSTNAME,MGMT_IP,SITE\nNEW-03,192.0.2.33,West\n\nIE3100-DEMO-01,192.0.2.10,East"
    page.click("#swImport")
    page.fill("dialog textarea", data)
    assert "1 new · 1 changed · 1 deleted · 1 ignored" in page.inner_text("dialog")
    assert action(page, "Add to the list").is_disabled()
    assert "duplicate HOSTNAME" in page.inner_text("dialog")
    click_dialog(page, "Replace the list")
    assert state(page) == before
    click_dialog(page, "Cancel")
    assert state(page) == before
    page.click("#swImport")
    page.fill("dialog textarea", data)
    click_dialog(page, "Replace the list")
    click_dialog(page, "Confirm replacement")
    after = ev(page, "() => current().switches")
    assert after[0]["id"] not in ids and after[1]["id"] == ids[0]
    assert after[1]["values"]["SITE"] == "East"
    page.click("#swCsvUndo")
    assert state(page)["stored"] == before["stored"]
    assert state(page)["hashes"] == before["hashes"]
    assert page.is_hidden("#swCsvUndo")
    assert page.problems == []


def test_sc13_bad_proposed_rows_stale_confirmation_and_late_read(page):
    switches(page)
    initial = state(page)
    page.click("#swImport")
    for data, error in [
        ("HOSTNAME,SITE\nA,Plant,West", "expected 2 fields"),
        ("HOSTNAME,SITE\nA", "trailing separators"),
        ('HOSTNAME,SITE\nA,"Plant\nB,East', "unclosed quote"),
        ("HOSTNAME,MGMT_IP\nX,192.0.2.501", "valid IPv4"),
        ("HOSTNAME,Gi1/2 role,Gi1/2 vlan\nX,access,9999", "access VLAN"),
        ("HOSTNAME,Gi1/2 ip\nX,192.0.2.9", "Routed role"),
        ("HOSTNAME,SITE\nA,Caf\ufffd", "UTF-8"),
    ]:
        page.fill("dialog textarea", data)
        assert error in page.inner_text("dialog")
        for label in ["Replace the list", "Add to the list"]:
            assert action(page, label).is_disabled()
        assert state(page) == initial
    ev(page, """() => { File.prototype.text = () => new Promise(resolve => {window.finish = resolve}); }""")
    load_csv(page, "HOSTNAME\nX")
    page.fill("dialog textarea", "HOSTNAME,MGMT_IP\nY,192.0.2.33")
    ev(page, r"() => finish('HOSTNAME\nX')")
    assert page.input_value("dialog textarea").endswith("Y,192.0.2.33")
    click_dialog(page, "Replace the list")
    ev(page, "() => {current().switches[0].values.SITE = 'concurrent edit'}")
    edited = state(page)
    click_dialog(page, "Confirm replacement")
    assert state(page) == edited
    assert "changed" in page.inner_text("#status")
    assert page.is_hidden("#swCsvUndo")
    assert page.problems == []


def test_sc14_templates_are_private_unless_seeded_and_keep_bom(page):
    switches(page, 1)
    stub_downloads(page)
    ev(page, """() => {
      const r = current();
      r.template += '\\n! {{LOCAL_LABEL}}';
      r.values.LOCAL_LABEL = 'PRIVATE-324';
      r.name = r.values.HOSTNAME = 'PRIVATE-123';
      r.ports[1].description = '  PRIVATE-456, "west"  ';
      const original = download;
      window.boms = [];
      download = (file, name) => {
        window.__dlPending.push(file.slice(0,3).arrayBuffer().then(b => boms.push([...new Uint8Array(b)])));
        original(file, name);
      };
      renderSwitches();
    }""")
    assert page.input_value("#swTemplateData") == "headers"
    page.click("#swTemplatePreview")
    assert "LOCAL_LABEL" in page.inner_text("dialog")
    assert "potentially sensitive" in page.inner_text("dialog")
    assert "PRIVATE-" not in page.inner_text("dialog")
    click_dialog(page, "Cancel")
    assert not downloads(page)
    page.click("#swTemplate")
    page.select_option("#swTemplateData", "fictional")
    page.click("#swTemplate")
    first, second = downloads(page)
    assert "PRIVATE-" not in str([first, second])
    assert len(csv_rows(first)) == 1 and "LOCAL_LABEL" in csv_rows(first)[0]
    assert len(csv_rows(second)) == 3 and "EXAMPLE-SW-02" in csv_rows(second)[2]
    page.select_option("#swTemplateData", "seeded")
    page.click("#swTemplate")
    assert len(downloads(page)) == 2
    assert "PRIVATE-324" in page.inner_text("dialog")
    click_dialog(page, "Download CSV")
    csv_data = csv_rows(downloads(page)[2])
    record = dict(zip(*csv_data))
    assert record["HOSTNAME"] == "PRIVATE-123" and record["LOCAL_LABEL"] == "PRIVATE-324"
    assert record["GigabitEthernet1/2 description"] == '  PRIVATE-456, "west"  '
    assert ev(page, "() => boms") == [[239, 187, 191]] * 3
    assert page.problems == []


def test_sc14_spreadsheet_warning_before_raw_or_prefixed_download(page):
    switches(page, 2)
    stub_downloads(page)
    ev(page, """() => {
      current().switches[1].values.SITE = ' =A1+1';
      current().switches[0].ports = { 'GigabitEthernet1/1': {description: '@WEST'} };
      renderSwitches();
    }""")
    before = state(page)
    for label in ("Cancel", "Download exact raw CSV", "Download spreadsheet copy"):
        n = len(downloads(page))
        page.click("#swExport")
        assert len(downloads(page)) == n
        assert "row 2 SITE" in page.inner_text("dialog") and "formula" in page.inner_text("dialog")
        click_dialog(page, label)
    raw, guarded = downloads(page)
    assert csv_rows(raw)[1][-1] == "@WEST" and csv_rows(raw)[2][5] == " =A1+1"
    assert csv_rows(guarded)[1][-1] == "'@WEST" and csv_rows(guarded)[2][5] == "' =A1+1"
    assert state(page) == before
    assert page.problems == []


def test_sc28_schedule_set_clear_inherit_roundtrip_and_undo(page):
    switches(page)
    ev(page, """() => {
        current().switches[0].ports['GigabitEthernet1/3'] = {description:'Preserved'};
        current().switches[1].ports['GigabitEthernet1/1'] = {description:'Old own', vlan:'40'};
        renderSwitches();
    }""")
    stub_downloads(page)
    before = state(page)
    page.click("#swSchedule")
    data = ('\ufeffHOSTNAME;INTERFACE;DESCRIPTION;VLAN\r\n'
            'ie3100-demo-01;Gi1/1;"West, ""pump""";\r\n'
            'IE3100-DEMO-02;gigabitethernet1/1;[clear];[inherit]\r\n')
    load_csv(page, data)
    page.wait_for_selector("dialog .sc-csv-review")
    preview = page.inner_text("dialog")
    assert "2 switches changed" in preview and "Old own" in preview and "Cleared" in preview
    assert state(page) == before
    click_dialog(page, "Apply schedule")
    after = state(page)
    assert after["hashes"][2] == before["hashes"][2]
    assert all(a != b for a, b in zip(after["hashes"][:2], before["hashes"][:2]))
    rows = ev(page, "() => current().switches")
    assert rows[0]["ports"]["GigabitEthernet1/3"]["description"] == "Preserved"
    assert rows[0]["ports"]["GigabitEthernet1/1"]["description"] == 'West, "pump"'
    assert rows[1]["ports"] == {"GigabitEthernet1/1": {"omitDescription": True}}
    assert ev(page, """() => {
      const r = current();
      const text = switchRowRecipe(r, r.switches[1]).rr.ports[0].description;
      const saved = validateProject(JSON.parse(assertProjectSaveSize(projectPayload())));
      return text === '' && saved.recipes[0].switches[1].ports['GigabitEthernet1/1'].omitDescription === true;
    }""")
    page.click("#swSchedule")
    page.get_by_role("button", name="Export port schedule").click()
    exported = downloads(page)[0]
    assert len(csv_rows(exported)) == 31
    assert "[clear]" in exported["text"] and "[inherit]" in exported["text"]
    page.fill("dialog textarea", exported["text"])
    assert "No changes to apply" in page.inner_text("dialog")
    click_dialog(page, "Cancel")
    page.click("#swCsvUndo")
    assert state(page)["stored"] == before["stored"]
    page.click("#swSchedule")
    page.fill("dialog textarea", exported["text"])
    click_dialog(page, "Apply schedule")
    assert state(page)["hashes"] == after["hashes"]
    page.click("#swExport")
    sparse = downloads(page)[1]
    assert "omitDescription" in sparse["text"]
    check = ev(page, """s => {
        const r = current(), p = switchRowsFromCsv(r, s);
        return [p.errors, checkSwitchRows(r, p.rows).rows.map(x => x.sha256)];
    }""", sparse["text"])
    assert check == [[], after["hashes"]]
    assert page.problems == []


def test_sc28_refuse_bad_joins_invalid_roles_and_duplicate_aliases(page):
    switches(page)
    before = state(page)
    page.click("#swSchedule")
    prefix = "HOSTNAME,INTERFACE,DESCRIPTION\nIE3100-DEMO-01,Gi1/1,ok\n"
    for data, diagnostic in [
        (prefix + "IE3100-DEMO-01,GigabitEthernet1/1,other", "duplicate target"),
        (prefix + "SW-404,Gi1/2,other", "missing HOSTNAME"),
        (prefix + "IE3100-DEMO-02,Gi1/999,other", "ambiguous INTERFACE"),
        (prefix + "IE3100-DEMO-02,Gi1/1,A,B", "expected 3 fields"),
        ("HOSTNAME,INTERFACE,ROLE,VLAN\nIE3100-DEMO-01,Gi1/2,access,9000", "access VLAN"),
        ("HOSTNAME,INTERFACE,ROLE\nIE3100-DEMO-01,Gi1/2,routed", "routed IP is required"),
        ("HOSTNAME,INTERFACE,DESCRIP\nIE3100-DEMO-01,Gi1/2,x", "unknown schedule setting"),
    ]:
        page.fill("dialog textarea", data)
        assert diagnostic in page.inner_text("dialog")
        assert action(page, "Apply schedule").is_disabled()
        assert state(page) == before
    click_dialog(page, "Cancel")
    ev(page, "() => {current().switches[2].values.HOSTNAME = 'ie3100-demo-01'; renderSwitches()}")
    before = state(page)
    page.click("#swSchedule")
    page.fill("dialog textarea", prefix)
    assert "ambiguous HOSTNAME" in page.inner_text("dialog")
    assert action(page, "Apply schedule").is_disabled()
    click_dialog(page, "Cancel")
    assert state(page) == before
    assert page.problems == []


def test_sc28_alias_ambiguity_and_operation_escaping(page):
    switches(page, 2)
    res = ev(page, r"""() => {
      const r = structuredClone(current());
      const prefix = 'HOSTNAME,INTERFACE,DESCRIPTION\nIE3100-DEMO-01,Gi1/1,';
      const explicit = portSchedulePlan(r, prefix + '[set][clear]');
      const out = portScheduleCsv(r, explicit.rows);
      const roundtrip = portSchedulePlan(r, out.text);
      const restored = portSchedulePlan({...r, switches: explicit.rows}, prefix + '[inherit]');
      r.interfaces.push('GigabitOther1/1');
      const bad = portSchedulePlan(r, prefix + 'ambiguous');
      return [roundtrip.rows[0].ports, restored.rows[0].ports, bad.errors, bad.rows.length];
    }""")
    assert res[0] == {"GigabitEthernet1/1": {"description": "[clear]"}} and res[1] == {}
    assert "ambiguous INTERFACE" in res[2][0] and not res[3]


def test_wide_csv_binds_prospective_role_keys_and_keeps_unused_ones(page):
    switches(page, 0)
    result = ev(page, r"""() => {
      const r = structuredClone(current());
      r.roles.access += '\n! {{ZONE}}';
      r.roles.routed += '\n! {{LOOP_LABEL}}';
      let seen = [];
      const previous = window.fleetDeviceKeys;
      window.fleetDeviceKeys = (x, rows = x.switches || []) => {
        seen.push(rows.some(row => row.ports['GigabitEthernet1/2']?.role === 'access'));
        return [...new Set([...deviceKeys(x), ...rows.flatMap(row => deviceKeys(switchRowRecipe(x,row).rr))])];
      };
      const input = 'HOSTNAME,MGMT_IP,ZONE,LOOP_LABEL,Gi1/2 role,Gi1/2 vlan,NOPE\nA,192.0.2.21,EAST,future,access,10,ignored\nB,192.0.2.22,,,,,ignored\n';
      const first = switchRowsFromCsv(r, input);
      const checks = csvFleetPlan(r, first, true);
      const file = switchRowsToCsv(r, first.rows);
      const missing = switchRowsFromCsv(r, input.replace('EAST', ''));
      const bad = csvFleetPlan(r, missing, true);
      window.fleetDeviceKeys = previous;
      const second = switchRowsFromCsv(r, file.text);
      const text = checkSwitchRows(r, second.rows).rows[0].text;
      return {seen, errors: checks.errors, rejected: bad.errors, cols: file.columns, first: first.rows[0].values,
              second: second.rows[0].values, emitted: text.includes('! EAST')};
    }""")
    assert result["seen"][0] and result["errors"] == [] and result["emitted"]
    assert any("ZONE is required" in e for e in result["rejected"])
    assert "NOPE" not in result["cols"] and "LOOP_LABEL" in result["cols"]
    assert result["first"] == result["second"] == {
        "HOSTNAME": "A", "MGMT_IP": "192.0.2.21", "ZONE": "EAST", "LOOP_LABEL": "future"
    }


def test_sc31_resolved_snapshot_pins_defaults_and_sparse_csv_follows_them(page):
    switches(page, 2)
    stub_downloads(page)
    ev(page, """() => {
      const r = current();
      r.values.SITE = 'Pump, West';
      r.switches[1].values.SITE = 'Fixed site';
      r.switches[1].ports[r.interfaces[0]] = {description: '  Line, "A"  '};
      renderSwitches();
    }""")
    before = state(page)
    page.click("#swExport")
    page.click("#swSnapshot")
    assert "Resolved snapshot" in page.inner_text("dialog")
    click_dialog(page, "Download CSV")
    sparse, snapshot = downloads(page)
    assert csv_rows(sparse)[1][5] == ""
    data = csv_rows(snapshot)
    assert "[RECIPE_VERSION]" in data[0] and "SwitchCard v" in data[1][-1]
    assert data[1][5] == "Pump, West" and data[2][5] == "Fixed site"
    assert state(page) == before
    ev(page, """() => {
      const r = current();
      r.values.SITE = 'Changed site';
      r.ports[0].vlan = '32';
      r.ports[0].description = 'New description';
      r.ports[1].role = 'access';
      r.ports[1].vlan = '45';
      r.ports[1].description = 'Previously empty';
      renderSwitches();
    }""")
    assert ev(page, """s => {
        const r = current(), x = switchRowsFromCsv(r, s);
        return checkSwitchRows(r, x.rows).rows.map(x => x.recipe.values.SITE);
    }""", sparse["text"]) == ["Changed site", "Fixed site"]
    changed = state(page)
    assert changed["hashes"] != before["hashes"]
    page.click("#swImport")
    load_csv(page, snapshot["text"])
    page.wait_for_selector("dialog .sc-csv-counts")
    assert "Resolved snapshot" in page.inner_text("dialog")
    click_dialog(page, "Replace the list")
    click_dialog(page, "Confirm replacement")
    assert state(page)["hashes"] == before["hashes"]
    saved = ev(page, """() => {
        const r = validateProject(JSON.parse(assertProjectSaveSize(projectPayload()))).recipes[0];
        const checked = checkSwitchRows(r, r.switches);
        return [checked.rows.map(x => x.sha256), checked.rows[0].recipe.ports[1]];
    }""")
    assert saved[0] == before["hashes"]
    assert saved[1]["description"] == "" and saved[1]["vlan"] == "" and saved[1]["role"] == "unused"
    page.click("#swCsvUndo")
    assert state(page)["stored"] == changed["stored"]
    assert page.problems == []


def test_sc31_rectangular_clipboard_paste_six_cells_and_undo(page):
    switches(page)
    before = state(page)
    paste(page, "WEST-01\t192.0.2.101\t255.255.255.0\r\nWEST-02\t192.0.2.102\t255.255.255.0\r\n")
    summary = page.inner_text("dialog[open]")
    assert "Rows 1–2" in summary and "2 × 3 = 6 cells" in summary and "4 overwritten" in summary
    assert page.locator("dialog tbody tr").count() == 6
    assert state(page) == before
    click_dialog(page, "Apply range")
    rows = ev(page, "() => current().switches")
    assert rows[0]["values"] == {"HOSTNAME": "WEST-01", "MGMT_IP": "192.0.2.101", "MGMT_MASK": "255.255.255.0"}
    assert rows[1]["values"] == {"HOSTNAME": "WEST-02", "MGMT_IP": "192.0.2.102", "MGMT_MASK": "255.255.255.0"}
    assert page.locator('#swRows input[data-key="HOSTNAME"]').first.input_value() == "WEST-01"
    assert state(page)["hashes"][2] == before["hashes"][2]
    page.click("#swCsvUndo")
    assert state(page)["stored"] == before["stored"]
    assert page.problems == []


def test_sc31_refuse_ambiguous_filtered_overflow_and_bad_cells(page):
    switches(page)
    before = state(page)
    for key, index, text, why in [
        ("HOSTNAME", 2, "A\nB", "beyond"),
        ("SITE", 0, "a\tb", "beyond"),
        ("HOSTNAME", 0, "A\t192.0.2.55\nB", "expected 2 fields"),
        ("HOSTNAME", 0, "DUP\nDUP", "duplicate HOSTNAME"),
        ("MGMT_IP", 0, "192.0.2.400\n192.0.2.88", "valid IPv4"),
    ]:
        paste(page, text, key, index)
        assert why in page.inner_text("dialog")
        assert action(page, "Apply range").is_disabled()
        click_dialog(page, "Cancel")
        assert state(page) == before
    ev(page, """() => { $('swRows').querySelectorAll('tr[data-row]')[2].hidden = true; }""")
    paste(page, "A\nB")
    assert "Clear filters" in page.inner_text("dialog")
    assert action(page, "Apply range").is_disabled()
    click_dialog(page, "Cancel")
    ev(page, """() => {
        $('swRows').querySelectorAll('tr[data-row]')[2].hidden = false;
        $('swHead').querySelector('[data-key]').dataset.key = 'UNBOUND';
    }""")
    paste(page, "A\nB")
    assert "visible columns" in page.inner_text("dialog")
    assert action(page, "Apply range").is_disabled()
    click_dialog(page, "Cancel")
    assert state(page) == before
    assert page.problems == []


def test_sc31_paste_blank_meaning_terminal_cell_and_stale_undo(page):
    switches(page, 2)
    ev(page, """() => {
        const r = current();
        r.switches[0].values.SITE = 'Old Site';
        r.switches[1].values.SITE = 'East';
        renderSwitches();
    }""")
    page.click("#swPaste")
    page.select_option('dialog [aria-label="Starting column"]', "GATEWAY")
    page.fill("dialog textarea", "192.0.2.2\t\n192.0.2.3\tNew Site\n")
    assert "Inherit" in page.inner_text("dialog")
    page.select_option('dialog [aria-label="Blank cells"]', "keep")
    assert "Keep" in page.inner_text("dialog")
    click_dialog(page, "Apply range")
    assert ev(page, "() => current().switches.map(x => x.values.SITE)") == ["Old Site", "New Site"]
    paste(page, "192.0.2.5\t", key="GATEWAY")
    assert "2 cells" in page.inner_text("dialog")
    click_dialog(page, "Apply range")
    assert ev(page, "() => current().switches[0].values.SITE == null")
    page.locator('#swRows input[data-key="SITE"]').first.fill("Later edit")
    assert page.is_hidden("#swCsvUndo")
    assert page.problems == []


def test_sc03_single_column_dialect_detection_empty_switch_and_unicode_controls(page):
    data = ev(page, r'''() => {
        const parsed = parseCsv(' "x" ;"diagnostic"');
        const header = parseCsv('"quoted,comma,here";second\n"say ""hi""";field');
        const r = current();
        const text = switchRowsToCsv(r, [{values:{},ports:{}}]).text;
        const back = switchRowsFromCsv(r, text);
        const bad = applyPortCsv(r, 'INTERFACE,DESCRIPTION\rGi1/1,hidden\u200bfield');
        return [parsed.errors, header.delimiter, header.rows, back.rows.map(x=>x.values), bad.errors];
    }''')
    assert data[0] and data[1:4] == [";", [['say "hi"', "field"]], [{}]]
    assert "control characters" in data[4][0]


def test_sc13_build_reader_stale_file_and_recipe_changes(page):
    ev(page, """() => {
      $('portCsvPanel').open = true;
      const read = File.prototype.text;
      File.prototype.text = function() {
        if (this.name === 'slow.csv') return new Promise(resolve => {window.finishSlow = resolve});
        return read.call(this);
      };
    }""")
    old = "INTERFACE,DESCRIPTION\nGi1/2,Old"
    page.fill("#portCsv", old)
    load_csv(page, b"a" * (1048576 + 1), selector="#portCsvInput")
    assert "too large" in page.inner_text("#portCsvSummary")
    assert page.is_disabled("#applyPortCsv")
    page.click("#portCsvBack")
    assert page.input_value("#portCsv") == old
    load_csv(page, old, "slow.csv", "#portCsvInput")
    assert page.is_disabled("#applyPortCsv")
    load_csv(page, "INTERFACE,DESCRIPTION\nGi1/2,New", "new.csv", "#portCsvInput")
    page.wait_for_function("() => $('portCsv').value.endsWith('New')")
    ev(page, "s => finishSlow(s)", old)
    assert page.input_value("#portCsv").endswith("New")
    load_csv(page, old, "slow.csv", "#portCsvInput")
    page.select_option("#recipe", index=1)
    ev(page, "s => finishSlow(s)", old)
    assert "recipe changed" in page.inner_text("#portCsvSummary")
    assert page.is_disabled("#applyPortCsv")
    assert ev(page, "() => recipes.slice(0,2).every(r => !r.ports[1].description)")
    assert page.problems == []


def test_sc28_dense_schedule_and_proposed_values(page):
    outcome = ev(page, r"""() => {
      const r = structuredClone(current());
      r.interfaces = Array.from({length:28}, (_,i) => 'GigabitEthernet1/' + (i+1));
      normalizePorts(r);
      r.values.MGMT_MASK = '255.255.0.0';
      r.switches = countedUpRows(r, [], 500).rows;
      const header = 'HOSTNAME,INTERFACE,DESCRIPTION';
      const entries = r.switches.flatMap((row,n) => r.interfaces.map((name,i) =>
        row.values.HOSTNAME + ',Gi1/' + (i+1) + ',Panel ' + (n+1) + ' port ' + (i+1)));
      const full = portSchedulePlan(r, [header,...entries].join('\r\n'));
      if (full.errors.length) return full.errors.slice(0,3);
      const out = portScheduleCsv(r, full.rows);
      const restored = portSchedulePlan(r, out.text);
      const eq = restored.rows.every((row,i) => JSON.stringify(row) === JSON.stringify(full.rows[i]));
      return [full.switches, full.changes.length, restored.errors.slice(0,1), restored.rows.length, eq,
        restored.rows[499].ports[r.interfaces[27]].description, !Object.keys(r.switches[0].ports).length];
    }""")
    assert outcome == [500, 14000, [], 500, True, "Panel 500 port 28", True]
    assert page.problems == []


def test_sc31_scoped_preview_layout_and_no_markup_execution(wide_page):
    pg = wide_page
    switches(pg)
    for width in [390, 650, 1280]:
        pg.set_viewport_size({"width": width, "height": 760})
        pg.click("#swPaste")
        pg.select_option('dialog [aria-label="Starting column"]', "SITE")
        pg.fill("dialog textarea", "<b>Plain text</b>\nOther")
        assert not pg.locator("dialog td b").count()
        assert "<b>Plain text</b>" in pg.inner_text("dialog")
        assert ev(pg, """() => [...document.querySelectorAll(
          '.sc-csv-tools,.sc-csv-template,dialog[open],.sc-csv-body,.sc-csv-dialog .dialog-actions'
        )].every(n=>n.scrollWidth <= n.clientWidth + 1)""")
        click_dialog(pg, "Cancel")
    assert pg.problems == []


@pytest.mark.parametrize("probe", ["E06", "E07"])
def test_sparse_port_description_and_fully_inherited_switch_hashes(page, probe):
    """Three-switch v5 workspace with both device and per-port columns in the editing CSV."""
    result = ev(page, r"""async probe => {
        const project = structuredClone(projectPayload());
        const lab = project.recipes[0];
        lab.interfaces = lab.interfaces.slice(0, 2);
        lab.ports = lab.ports.slice(0, 2);
        const p1 = lab.interfaces[0];
        lab.values.HOSTNAME = "LAB-01";
        lab.values.MGMT_IP = "192.0.2.11";
        lab.switches = countedUpRows(lab, [], 3).rows;
        lab.switches[1].ports[p1] = {description: probe === 'E07' ? '  Core, West  ' : 'Core-02'};
        if (probe === 'E06') lab.switches[0].values = {};
        const wrap = parseWorkspaceFile(project);
        await acceptProject(wrap.p, null, wrap);
        const r = current();
        const hashes = rows => checkSwitchRows(r, rows).rows.map(x => x.sha256);
        const csv = switchRowsToCsv(r, r.switches);
        const parsed = switchRowsFromCsv(r, csv.text);
        const replay = switchRowsFromCsv(r, switchRowsToCsv(r, parsed.rows).text);
        const source = csvRecipeCopy(r);
        source.ports[0].description = '  Core, West  ';
        const table = applyPortCsv(r, portTableCsv(source));
        return {before: hashes(r.switches), after: hashes(parsed.rows), twice: hashes(replay.rows),
          errors: parsed.errors.concat(replay.errors), first: parsed.rows[0]?.values,
          description: parsed.rows[1]?.ports[p1]?.description, table: table.ports[0].description,
          raw: csv.text, second: checkSwitchRows(r, replay.rows).rows[1]?.text};
    }""", probe)
    assert not result["errors"]
    assert len(result["after"]) == 3
    assert result["before"] == result["after"] == result["twice"]
    assert result["table"] == "  Core, West  "
    if probe == "E06":
        assert result["first"] == {}
        assert list(csv.reader(io.StringIO(result["raw"])))[1] == [""] * 7
    else:
        assert result["description"] == "  Core, West  "
        assert '"  Core, West  "' in result["raw"]
        assert " description   Core, West  \r\n" in result["second"]
    assert page.problems == []


def test_sc14_header_default_and_explicit_seed_round_trip(page):
    result = ev(page, """() => {
      const results = [];
      for (const source of [recipes[0], recipes[3]]) {
        const r = structuredClone(source);
        normalizePorts(r);
        r.ports[2].role = 'access';
        r.ports[2].vlan = '30';
        r.ports[2].description = '  HMI-02, West  ';
        for (const mode of ['none','description','all']) {
          const empty = fleetCsvTemplate(r, mode);
          const seed = fleetCsvTemplate(r, mode, 'seeded');
          const check = checkFleet(r, seed.text);
          results.push([mode, empty.text === empty.columns.join(',') + '\\n',
            check.errors, check.rows[0].errors, check.rows[0].text === generate(r).text]);
        }
      }
      return results;
    }""")
    for mode, headers_only, parse_errors, row_errors, same in result:
        assert mode in ("none", "description", "all")
        assert headers_only and not parse_errors and not row_errors and same


def test_csv_alias_export_and_blank_routed_column_cannot_hide_warning(page):
    res = ev(page, r"""() => {
        const r = structuredClone(recipes[3]); normalizePorts(r);
        const csv = 'HOSTNAME,MGMT_IP,Gi1/1 ip\nA,198.51.100.10,\nB,198.51.100.11,';
        const checked = checkFleet(r, csv);
        const rows = switchRowsFromCsv(r, csv).rows;
        rows[0].ports['Gi1/1'] = { description: '  Alias, West  ' };
        const out = portScheduleCsv(r, rows);
        rows[0].ports[r.interfaces[0]] = {description: 'Conflicting alias'};
        return [checked.warnings, out.text, portScheduleCsv(r, rows).errors];
    }""")
    assert any("Routed port addresses" in w for w in res[0])
    assert '"  Alias, West  "' in res[1] and "ambiguous" in res[2][0]


def test_proposed_schedule_and_paste_obey_team_policy_without_mutation(page):
    switches(page)
    ev(page, r"""() => { teamPolicies = ['forbid ^hostname BLOCKED', 'forbid description FORBIDDEN']; }""")
    before = state(page)
    page.click("#swSchedule")
    page.fill("dialog textarea", "HOSTNAME,INTERFACE,DESCRIPTION\nIE3100-DEMO-02,Gi1/1,FORBIDDEN")
    assert "Team policy" in page.inner_text("dialog") and action(page, "Apply schedule").is_disabled()
    click_dialog(page, "Cancel")
    paste(page, "BLOCKED\nOK")
    assert "Team policy" in page.inner_text("dialog") and action(page, "Apply range").is_disabled()
    click_dialog(page, "Cancel")
    page.click("#swImport")
    page.fill("dialog textarea", "HOSTNAME,MGMT_IP\nBLOCKED,192.0.2.55")
    assert "Team policy" in page.inner_text("dialog")
    assert action(page, "Replace the list").is_disabled() and action(page, "Add to the list").is_disabled()
    click_dialog(page, "Cancel")
    assert state(page) == before
    assert page.problems == []


def test_sc03_tab_quoted_inside_tsv_and_invalid_mixed_separator(page):
    data = ev(page, r"""() => {
        const r = current();
        const text = 'INTERFACE\tDESCRIPTION\r\nGi1/1\t"Pump\tWest"\r\n';
        const result = applyPortCsv(r, text);
        const mixed = switchRowsFromCsv(r, 'HOSTNAME,SITE\nLAB-01,Tank\tWest');
        const vlan = applyPortCsv(r, 'INTERFACE\tVLAN\nGi1/1\t"1\t0"');
        return [parseCsv(text).rawRows[0][1], result.ports[0].description, result.warnings, mixed.errors, vlan.errors];
    }""")
    assert data[0:2] == ["Pump\tWest", "Pump West"]
    assert "tabs become spaces" in data[2][0]
    assert "unexpected tab" in data[3][0] and "one line" in data[4][0]
