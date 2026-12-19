"""SC-09, SC-11, SC-12, SC-27, SC-36. Interactions against the built offline file."""
import pytest

from helpers import click_dialog, ev


FIRST = "GigabitEthernet1/1"
SECOND = "GigabitEthernet1/2"
DIALOG = "dialog[open]"


@pytest.fixture(autouse=True)
def clean_browser(page):
    page.set_default_timeout(7000)
    yield
    assert page.problems == []


def snapshot(page):
    return ev(page, "() => JSON.stringify(current().ports)")


def open_csv(page, csv):
    ev(page, "() => { $('portCsvPanel').open = true; }")
    page.fill("#portCsv", csv)
    page.click("#applyPortCsv")


def new_profile(page, name, role, vlan="", description=""):
    page.click("#newPortProfile")
    page.fill("#portProfileName", name)
    page.select_option("#portProfileRole", role)
    if vlan:
        page.fill("#portProfileVlan", vlan)
    if description:
        page.fill("#portProfileDescription", description)
    click_dialog(page, "Save profile")


def test_sc09_immediate_inheritance_clear_omit_and_cancel(page):
    ev(page, """() => {
        const r = current();
        r.switches = [{ id: 'sw-test', values: { HOSTNAME: 'Pump-01' }, ports: {} }];
        showView('switches');
    }""")
    opener = "#swRows button.sw-ports"
    desc = page.locator(f"{DIALOG} [data-attr=description][data-port='{FIRST}']")
    source = page.locator(".sc-port-source").first

    def own():
        return ev(page, "() => current().switches[0].ports")

    def resolved():
        return ev(page, "() => generate(switchRowRecipe(current(), current().switches[0]).rr).text")

    page.click(opener)
    desc.fill("Core-01")
    click_dialog(page, "Done")
    before = resolved()
    assert "\r\n description Core-01\r\n" in before
    page.click(opener)
    desc.fill("")
    assert desc.get_attribute("placeholder") == "Uplink"
    assert desc.get_attribute("aria-describedby") == source.get_attribute("id")
    assert source.inner_text() == "Shared · Uplink"
    assert page.inner_text(".sc-port-own-count") == "0 port overrides"
    assert page.locator(f"{DIALOG} .use-table").count() == 0
    assert "description Uplink" in page.text_content("#swPreview")
    assert "Core-01" not in resolved()
    click_dialog(page, "Cancel")
    assert resolved() == before

    page.click(opener)
    page.get_by_role("button", name=f"Omit description for {FIRST}", exact=True).click()
    assert own() == {FIRST: {"omitDescription": True}}
    assert "Omitted" in source.inner_text()
    assert f"interface {FIRST}\r\n switchport mode trunk\r\n" in resolved()
    assert "description MANAGEMENT\r\n" in resolved()
    assert "description Uplink" not in page.text_content("#swPreview")
    page.keyboard.press("Escape")
    assert resolved() == before
    page.click(opener)
    page.get_by_role("button", name=f"Omit description for {FIRST}", exact=True).click()
    click_dialog(page, "Done")
    page.click(opener)
    assert "Omitted" in source.inner_text()
    desc.fill("Local")
    assert own() == {FIRST: {"description": "Local"}}
    page.locator(f"{DIALOG} [data-attr=vlan]").first.fill("30")
    page.get_by_role("button", name=f"Use shared for {FIRST}", exact=True).click()
    assert desc.get_attribute("placeholder") == "Uplink"
    assert own() == {FIRST: {"vlan": "30"}}
    assert "1 port override" == page.inner_text(".sc-port-own-count")
    page.click(f"{DIALOG} button.use-table")
    assert own() == {}
    click_dialog(page, "Done")
    page.click(opener)
    assert desc.get_attribute("placeholder") == "Uplink"
    assert resolved() == ev(page, "() => generate({...current(), values: {...current().values, HOSTNAME:'Pump-01'}}).text")
    click_dialog(page, "Done")


def test_sc11_csv_stages_all_rows_and_preserves_unrelated_errors(page):
    page.fill("#value_HOSTNAME", "invalid host")
    original = snapshot(page)
    open_csv(page, "INTERFACE,ROLE,VLAN\nGi1/2,access,10\nGi1/3,access,9000")
    text = click_dialog(page, "Close")
    assert "New errors" in text and "Existing errors" in text
    assert "Row 2" in text and "GigabitEthernet1/3" in text and "9000" in text
    assert snapshot(page) == original
    open_csv(page, "INTERFACE,ROLE,VLAN\nGi1/2,access,10\nGi1/3,access,20")
    assert snapshot(page) == original
    assert "Existing errors" in page.inner_text(DIALOG)
    assert "switchport access vlan 20" in page.inner_text(".sc-port-diff")
    click_dialog(page, "Cancel")
    assert snapshot(page) == original
    page.click("#applyPortCsv")
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports.slice(1,3).map(p=>p.vlan)") == ["10", "20"]
    assert "invalid host" == page.input_value("#value_HOSTNAME")
    page.click("#undoPortChange")
    assert snapshot(page) == original


@pytest.mark.parametrize("row,problem", [
    ('Gi1/2,access,"10,20",,', "access VLAN"),
    ("Gi1/2,access,20,192.0.2.2,", "Routed"),
    ("Gi1/2,routed,,192.0.2.2,255.255.255.0", "overlaps"),
    ("Gi1/2,routed,,192.0.2.2,", "mask is required"),
    ("Gi1/2,unused,20,,", "Access or Trunk"),
    ("Gi1/2,trunk,99-3,,", "Trunk VLAN"),
])
def test_sc11_csv_semantic_rejection(page, row, problem):
    original = snapshot(page)
    open_csv(page, "INTERFACE,ROLE,VLAN,IP,MASK\nGi1/4,access,8,,\n" + row)
    text = click_dialog(page, "Close")
    assert problem in text and "Row 2" in text
    assert snapshot(page) == original
    assert page.is_disabled("#undoPortChange")


def test_sc11_bulk_vlan_list_rejection_and_ten_port_undo(page):
    ev(page, """() => {
        for (const p of current().ports) Object.assign(p, { role: "access", vlan: "4" });
        renderAll();
    }""")
    page.check("#selectAllPorts")
    original = snapshot(page)
    page.fill("#bulkVlan", "10,20")
    page.click("#applyBulkVlan")
    assert "New errors · 10" in click_dialog(page, "Close")
    assert snapshot(page) == original
    page.fill("#bulkVlan", "10")
    page.click("#applyBulkVlan")
    assert "10 ports would change" in page.inner_text(DIALOG)
    assert snapshot(page) == original
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports.every(p=>p.vlan==='10')")
    assert page.is_checked("#selectAllPorts")
    page.fill("#value_SITE", "Panel B")
    page.locator('#ports input[data-attr="description"]').first.fill("Keep this")
    page.click("#undoPortChange")
    assert ev(page, "() => current().ports.every(p=>p.vlan==='4')")
    assert ev(page, "() => current().ports[0].description") == "Keep this"
    assert page.input_value("#value_SITE") == "Panel B"
    assert page.is_disabled("#undoPortChange")


def test_sc11_shared_change_checks_switch_override(page):
    ev(page, """() => {
        const r = current();
        r.ports[0].vlan = "10";
        r.switches = [{id:"sw-a", values:{}, ports:{[r.interfaces[0]]:{role:"access"}}}];
        renderAll();
    }""")
    original = snapshot(page)
    open_csv(page, 'INTERFACE,VLAN\nGi1/1,"10,20"')
    text = click_dialog(page, "Close")
    assert "Switch 1" in text and "Row 1" in text and "access VLAN" in text
    assert snapshot(page) == original


def test_sc11_different_invalid_address_with_the_same_diagnostic_is_new(page):
    ev(page, """() => {
        Object.assign(current().ports[2], {role:'routed', ip:'invalid', mask:'255.255.255.252'});
        renderAll();
    }""")
    original = snapshot(page)
    open_csv(page, "INTERFACE,IP,DESCRIPTION\nGi1/2,,PLC\nGi1/3,bad,")
    text = click_dialog(page, "Close")
    assert "Row 2" in text and "routed IP must be a valid IPv4" in text
    assert snapshot(page) == original


def test_sc11_reviewed_csv_bulk_and_undo_conflict(page):
    # The v0.7.2 UI test assumed a synchronous commit and an intermediate Access role
    # without a VLAN. Keep its checks here across the review and the combined role/VLAN edit.
    open_csv(page, "INTERFACE,DESCRIPTION\nGi1/4,Camera-01\n")
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports[3].description") == "Camera-01"
    page.click(".sc-port-select summary")
    page.fill("#portRange", "5-7")
    page.click("#selectPortRange")
    page.select_option("#bulkRole", "access")
    page.click("#applyBulkRole")
    assert "access VLAN" in click_dialog(page, "Close")
    page.fill("#bulkVlan", "20")
    page.click("#applyBulkRole")
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports.slice(4,7).every(p=>p.role==='access' && p.vlan==='20')")
    assert ev(page, "() => generate(current()).errors") == []
    assert page.locator("#ports .portPick:checked").evaluate_all("els => els.map(e=>e.dataset.port)") == [
        "GigabitEthernet1/5", "GigabitEthernet1/6", "GigabitEthernet1/7",
    ]
    page.fill("#bulkVlan", "21")
    page.click("#applyBulkVlan")
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports.slice(4,7).every(p=>p.vlan==='21')")
    page.locator("#ports input[data-attr=vlan]").nth(6).fill("25")
    after = snapshot(page)
    page.click("#undoPortChange")
    assert snapshot(page) == after and "Cannot undo safely" in page.inner_text("#status")


def test_sc12_strip_range_role_master_and_deliberate_protected_change(page):
    first = page.locator("#portStrip button").first
    first.focus()
    page.keyboard.press("ArrowRight")
    page.keyboard.press("Space")
    assert page.locator("#ports .portPick").nth(1).is_checked()
    assert ev(page, "() => $('selectAllPorts').indeterminate")
    assert page.locator("#portStrip button").nth(1).get_attribute("aria-pressed") == "true"
    page.click("#portCandidates")
    assert page.inner_text("#portCount") == "9 of 10 selected"
    assert not page.locator("#ports .portPick").first.is_checked()
    page.click(".sc-port-select summary")
    page.fill("#portRange", "Gi1/2-4, 9")
    page.click("#selectPortRange")
    assert page.inner_text("#portCount") == "4 of 10 selected"
    page.fill("#portRange", "2, 25")
    page.press("#portRange", "Enter")
    assert page.inner_text("#portCount") == "4 of 10 selected"
    assert page.get_attribute("#portRange", "aria-invalid") == "true"
    page.select_option("#portByRole", "trunk")
    assert page.inner_text("#portCount") == "1 of 10 selected"
    assert FIRST in page.inner_text("#portProtected")
    page.select_option("#portByMedia", "GigabitEthernet")
    assert page.is_checked("#selectAllPorts")
    assert page.inner_text("#portCount") == "10 of 10 selected"
    page.select_option("#bulkRole", "access")
    page.fill("#bulkVlan", "20")
    page.click("#applyBulkRole")
    assert FIRST in page.inner_text(DIALOG)
    assert "Before · Access 0 · Trunk 1" in page.inner_text(DIALOG)
    assert "After · Access 10 · Trunk 0" in page.inner_text(DIALOG)
    assert page.is_disabled(f"{DIALOG} .primary")
    page.check(f"{DIALOG} input[type=checkbox]")
    click_dialog(page, "Apply changes")
    assert page.is_checked("#selectAllPorts")
    assert page.locator("#portStrip [aria-pressed=true]").count() == 10
    assert page.is_hidden("#portProtected")
    assert ev(page, "() => current().ports.every(p=>p.role==='access' && p.vlan==='20')")
    page.click("#undoPortChange")
    assert page.is_checked("#selectAllPorts") and FIRST in page.inner_text("#portProtected")


def test_sc12_routed_draft_must_be_explicit_and_protected(page):
    page.locator("#ports .portPick").nth(1).check()
    page.select_option("#bulkRole", "routed")
    page.click("#applyBulkRole")
    assert "mask is required" in page.inner_text(DIALOG)
    click_dialog(page, "Cancel")
    assert ev(page, "() => current().ports[1].role") == "unused"
    page.click("#applyBulkRole")
    click_dialog(page, "Keep as draft")
    assert page.is_disabled("#copyPreview")
    assert SECOND in page.inner_text("#portProtected")
    page.click("#portCandidates")
    assert page.inner_text("#portCount") == "8 of 10 selected"
    assert not page.locator("#ports .portPick").nth(1).is_checked()
    page.fill("#ports [data-attr=ip]", "192.0.2.5")
    after = snapshot(page)
    page.click("#undoPortChange")
    assert snapshot(page) == after and "Cannot undo safely" in page.inner_text("#status")


def test_sc12_new_sku_with_identical_interface_names_retires_old_selection(page):
    page.click("#portCandidates")
    page.select_option("#bulkRole", "access")
    page.fill("#bulkVlan", "20")
    page.click("#applyBulkRole")
    click_dialog(page, "Apply changes")
    before = snapshot(page)
    ev(page, "() => showView('manage')")
    page.select_option("#skuPreset", "IE-3100-8T2C")
    page.click("#applyRecipe")
    assert "10 ports → 10 ports" in click_dialog(page, "Cancel")
    assert not page.is_disabled("#undoPortChange")
    assert page.locator("#ports .portPick:checked").count() == 9
    page.click("#applyRecipe")
    click_dialog(page, "Apply interfaces")
    ev(page, "() => showView('build')")
    assert snapshot(page) == before
    assert page.inner_text("#portCount") == "0 of 10 selected"
    assert page.is_disabled("#undoPortChange")
    assert "IE-3100-8T2C" in page.inner_text("#portHardware")


def test_sc12_sc36_sku_review_uplinks_and_paste_reconciliation(page):
    original = snapshot(page)
    ev(page, "() => showView('manage')")
    page.select_option("#recipeModel", "IE9300")
    page.select_option("#skuPreset", "IE-9320-24T4X")
    page.click("#applyRecipe")
    text = click_dialog(page, "Cancel")
    assert "10 ports → 28 ports" in text and "TenGigabitEthernet1/0/28" in text
    assert "Mark preset uplinks" in text and "Te1/0/25" in text
    assert FIRST in text and "Which ports are uplinks?" in text
    assert original == snapshot(page)
    assert not ev(page, "() => !!current().portHardware")
    page.click("#applyRecipe")
    page.check(f"{DIALOG} input[data-port='TenGigabitEthernet1/0/25']")
    click_dialog(page, "Drop and apply")
    assert ev(page, "() => current().ports.every(p=>p.role==='unused' && !p.description)")
    assert ev(page, "() => current().ports[24].uplink")
    assert ev(page, "() => current().portHardware") == {"model": "IE9300", "sku": "IE-9320-24T4X", "source": "preset"}
    ev(page, """async () => {
        const payload = JSON.parse(JSON.stringify(projectPayload()));
        localStorage.clear();
        await acceptProject(validateProject(payload), null);
        showView('build');
    }""")
    assert "IE-9320-24T4X" in page.inner_text("#portHardware")
    assert page.input_value("#skuPreset") == "IE-9320-24T4X"
    page.click("#portCandidates")
    assert page.inner_text("#portCount") == "27 of 28 selected"
    page.click(".sc-port-select summary")
    page.select_option("#portByMedia", "TenGigabitEthernet")
    assert page.inner_text("#portCount") == "4 of 28 selected"
    page.select_option("#portByMedia", "10G uplinks")
    assert page.inner_text("#portCount") == "4 of 28 selected"
    assert "TenGigabitEthernet1/0/25" in page.inner_text("#portProtected")
    ev(page, "() => { showView('manage'); $('ifaceBriefPaste').closest('details').open = true; }")
    page.fill("#ifaceBriefPaste", "Gi1/0/2 unassigned\nTe1/0/25 up\nVlan100 up")
    page.click("#useIfaceBrief")
    page.click("#applyRecipe")
    text = click_dialog(page, "Drop and apply")
    assert "Pasted output" in text and "Missing" in text
    assert ev(page, "() => current().portHardware.source") == "paste"
    assert ev(page, "() => current().ports[1].uplink")
    assert ev(page, "() => current().interfaces") == ["GigabitEthernet1/0/2", "TenGigabitEthernet1/0/25"]


def test_sc27_creation_allowed_and_native_are_independent(page):
    original = ev(page, "() => generate(current()).text")
    page.locator("#ports [data-attr=vlan]").first.fill("10,20")
    creation = ev(page, "() => generate(current()).text")
    assert "vlan 10\r\n!\r\nvlan 20\r\n" in creation
    assert "trunk allowed vlan" not in creation and "trunk native vlan" not in creation
    page.click(".sc-port-trunk")
    page.fill("#portNativeVlan", "1003")
    assert page.is_disabled(f"{DIALOG} .primary")
    page.fill("#portNativeVlan", "030")
    page.fill("#portAllowedVlans", "040, 50-52")
    assert "switchport trunk native vlan 30" in page.inner_text(DIALOG)
    click_dialog(page, "Review changes")
    assert ev(page, "() => generate(current()).text") == creation
    page.check(f"{DIALOG} input[type=checkbox]")
    click_dialog(page, "Apply changes")
    data = ev(page, """() => {
        const r = validateProject(JSON.parse(JSON.stringify(projectPayload()))).recipes[0];
        return {g:generate(r), same:r.roles.trunk === ROLES.trunk, vlans:collectLayer2Vlans(r)};
    }""")
    assert data["same"] and data["vlans"] == [10, 20, 100]
    g = data["g"]
    assert not g["errors"]
    assert " switchport mode trunk\r\n switchport trunk native vlan 30\r\n switchport trunk allowed vlan 40,50-52\r\n" in g["text"]
    assert "\n" not in g["text"].replace("\r\n", "")
    assert any("Management VLAN 100 is excluded" in w for w in g["warnings"])
    page.click("#undoPortChange")
    assert ev(page, "() => generate(current()).text") == creation
    page.locator("#ports [data-attr=vlan]").first.fill("")
    assert ev(page, "() => generate(current()).text") == original


def test_sc27_resolved_lists_custom_commands_candidates_and_loopback(page):
    result = ev(page, r"""() => {
        const check = (line, extra={}) => {
          const r = structuredClone(current());
          r.roles.trunk = r.roles.trunk.replace(" no shutdown", " " + line + "\n no shutdown");
          const saved = r.roles.trunk;
          r.ports[0].vlan = "010,020";
          Object.assign(r, extra);
          const g = generate(r);
          return {notes:g.warnings.filter(w=>w.includes("Management VLAN 100")), text:g.text,
            unchanged:r.roles.trunk === saved};
        };
        const p = structuredClone(current().ports);
        Object.assign(p[1], {role:'access', vlan:'100'});
        return [check("switchport trunk allowed vlan {{VLAN}}"),
          check("switchport trunk allowed vlan 10,20"),
          check("switchport trunk allowed vlan 10,90-100"),
          check("switchport trunk allowed vlan add 20"),
          check("switchport trunk allowed vlan 10,20\n switchport trunk allowed vlan remove 10"),
          check("switchport trunk allowed vlan 10,20", {ports:p}),
          check("switchport trunk allowed vlan 10,20", {mgmtInterface:'loopback'}),
          check("channel-group 1 mode active")];
    }""")
    assert all(item["unchanged"] for item in result)
    assert "switchport trunk allowed vlan 10,20\r\n" in result[0]["text"]
    assert all("excluded" in result[i]["notes"][0] for i in (0, 1))
    assert all("unassessed" in result[i]["notes"][0] for i in (3, 4, 7))
    assert all(not result[i]["notes"] for i in (2, 5, 6))


def test_sc27_template_ownership_and_no_false_svi_exclusion(page):
    out = ev(page, r"""() => {
        const r = structuredClone(current());
        Object.assign(r.ports[0], {description:"switchport mode trunk alias", allowedVlans:"10,20"});
        const included = generate({...r, ports:r.ports.map((p,i)=>i===1 ? {...p,role:"trunk"} : p)});
        const exact = generate(r);
        const custom = ROLES.trunk.replace(" no shutdown"," switchport trunk allowed vlan 100\n no shutdown");
        r.roles.trunk = custom;
        const conflict = generate(r);
        delete r.ports[0].allowedVlans;
        const clean = generate(r);
        r.template += "interface range GigabitEthernet1/1-2\n switchport trunk allowed vlan remove 100\n";
        const opaque = generate(r);
        return {included, exact, conflict, clean, opaque, intact:custom === r.roles.trunk};
    }""")
    assert not any("excluded" in w for w in out["included"]["warnings"])
    assert " description switchport mode trunk alias\r\n switchport mode trunk\r\n switchport trunk allowed vlan 10,20\r\n" in out["exact"]["text"]
    assert out["intact"] and any("custom Trunk" in e for e in out["conflict"]["errors"])
    assert not out["clean"]["errors"] and out["clean"]["text"].count("switchport trunk allowed vlan") == 1
    assert "switchport trunk allowed vlan 100\r\n" in out["clean"]["text"]
    assert any("unassessed" in w for w in out["opaque"]["warnings"])


def test_sc36_named_profiles_revision_project_roundtrip_and_safety(page):
    page.locator("#ports [data-attr=description]").nth(1).fill("Keep per port")
    page.locator("#ports .sc-port-uplink input").nth(2).check()
    new_profile(page, "Control PLC", "access", "30", "Panel")
    assert "v1" in page.inner_text("#portProfile")
    page.click("#editPortProfile")
    page.fill("#portProfileName", "Safety PLC")
    page.fill("#portProfileVlan", "20,30")
    assert page.is_disabled(f"{DIALOG} .primary")
    page.fill("#portProfileVlan", "40")
    click_dialog(page, "Save profile")
    assert "v2" in page.inner_text("#portProfile")
    assert "Control PLC" not in page.inner_text("#portProfile")
    page.click("#newPortProfile")
    page.fill("#portProfileName", "SAFETY PLC")
    page.select_option("#portProfileRole", "unused")
    assert page.is_disabled(f"{DIALOG} .primary")
    click_dialog(page, "Cancel")
    ev(page, """async () => {
        const payload = JSON.parse(JSON.stringify(projectPayload()));
        current().portProfiles = [];
        localStorage.clear();
        await acceptProject(validateProject(payload), null);
    }""")
    page.select_option("#portProfile", "Safety PLC")
    page.click(".sc-port-select summary")
    page.fill("#portRange", "1-5")
    page.click("#selectPortRange")
    original = snapshot(page)
    page.click("#applyPortProfile")
    assert snapshot(page) == original
    text = page.inner_text(DIALOG)
    assert "3 ports would change" in text and FIRST in text and "GigabitEthernet1/3" in text
    assert "switchport access vlan 40" in text and "description Panel" in text
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports.slice(0,5).map(p=>[p.role,p.description])") == [
        ["trunk", "Uplink"], ["access", "Keep per port"], ["unused", ""],
        ["access", "Panel"], ["access", "Panel"],
    ]
    assert page.inner_text("#portCount") == "5 of 10 selected"
    page.click("#undoPortChange")
    assert snapshot(page) == original
    page.click("#editPortProfile")
    click_dialog(page, "Delete profile")
    click_dialog(page, "Delete")
    assert ev(page, "() => current().portProfiles") == []


def test_sc36_reject_malformed_saved_profiles_hardware_and_trunk_fields(page):
    new_profile(page, "Spare", "unused")
    checks = ev(page, r"""() => {
        const cases = [
          r => r.portProfiles = {},
          r => r.portProfiles.push({...r.portProfiles[0], name:"SPARE"}),
          r => r.portProfiles[0].version = 0,
          r => r.portProfiles[0].name = "\u200b",
          r => r.portProfiles[0].role = "typo",
          r => r.portProfiles[0].description = "first\nsecond",
          r => r.portProfiles[0].allowedVlans = "20",
          r => r.portHardware = {source:"preset", sku:"invented", model:r.model},
          r => r.portHardware = {source:"paste", sku:"", model:"IE9300"},
          r => r.portHardware = {source:"preset", sku:"custom:a\nb", model:r.model},
          r => r.ports[0].allowedVlans = "1\n shutdown",
          r => r.ports[0].nativeVlan = "9000",
          r => r.ports[1].nativeVlan = "10",
          r => r.ports[0].uplink = "false"
        ];
        return cases.map(change => {
          const p = JSON.parse(JSON.stringify(projectPayload()));
          change(p.recipes[0]);
          try { validateProject(p); return false; } catch (e) { return /profile|hardware|Trunk/.test(e.message); }
        });
    }""")
    assert all(checks)


def test_sc36_role_on_one_switch_protects_the_shared_port(page):
    ev(page, """() => {
        const r = current();
        r.switches = [{id:"switch-1", values:{}, ports:{[r.interfaces[1]]:{role:"trunk",description:"Own"}}}];
        renderAll();
    }""")
    page.click("#portCandidates")
    assert page.inner_text("#portCount") == "8 of 10 selected"
    new_profile(page, "Station", "access", "60", "Station")
    page.check("#selectAllPorts")
    assert "Trunk on switch 1" in page.inner_text("#portProtected")
    page.click("#applyPortProfile")
    assert "8 ports would change" in page.inner_text(DIALOG)
    click_dialog(page, "Apply changes")
    assert ev(page, "() => current().ports[1].role") == "unused"
    assert ev(page, "() => current().switches[0].ports") == {SECOND: {"role": "trunk", "description": "Own"}}


def test_sc36_custom_hardware_and_trunk_profile_without_browser_storage(page):
    ev(page, """() => {
        for (const key of ['getItem','setItem']) Storage.prototype[key] = () => { throw Error('Storage blocked'); };
        showView('manage');
    }""")
    page.fill("#customSkuName", "Panel A")
    page.click("#saveSkuPreset")
    page.click("#applyRecipe")
    assert "Custom · Panel A" in click_dialog(page, "Apply interfaces")
    ev(page, "() => showView('build')")
    page.click("#newPortProfile")
    page.fill("#portProfileName", "Backhaul")
    page.select_option("#portProfileRole", "trunk")
    page.fill("#portProfileVlan", "150,151")
    page.fill("#portNativeVlan", "150")
    page.fill("#portAllowedVlans", "100,150")
    click_dialog(page, "Save profile")
    page.locator("#ports .portPick").nth(1).check()
    page.click("#applyPortProfile")
    click_dialog(page, "Apply changes")
    before = ev(page, "() => generate(current()).text")
    assert f"interface {SECOND}\r\n switchport mode trunk\r\n switchport trunk native vlan 150\r\n switchport trunk allowed vlan 100,150\r\n" in before
    ev(page, """async () => {
        const payload = JSON.parse(JSON.stringify(projectPayload()));
        customSkuPresets = Object.create(null);
        await acceptProject(validateProject(payload), null);
    }""")
    assert "Panel A" in page.inner_text("#portHardware")
    assert page.input_value("#skuPreset") == "custom:Panel A"
    assert "Backhaul" in page.inner_text("#portProfile")
    assert ev(page, "() => generate(current()).text") == before


def test_sc36_strip_and_edit_dialog_fit_narrow_light_and_dark_layouts(page):
    for width, theme in ((390, "light"), (1280, "dark")):
        page.set_viewport_size({"width": width, "height": 820})
        ev(page, "(theme) => { applyTheme(theme); $('portRange').closest('details').open=true; }", theme)
        assert ev(page, """() => ['bulkPorts', 'portStrip'].every(id => {
            const box = $(id);
            return box.scrollWidth <= box.clientWidth + 1 && box.clientWidth > 0 &&
              box.getBoundingClientRect().right <= innerWidth;
        })""")
        page.click("#newPortProfile")
        page.select_option("#portProfileRole", "trunk")
        assert ev(page, """() => {
            const d = document.querySelector('dialog[open]');
            return d.scrollWidth <= d.clientWidth + 1 && d.getBoundingClientRect().right <= innerWidth;
        }""")
        click_dialog(page, "Cancel")
