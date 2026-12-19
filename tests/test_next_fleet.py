"""Switches review and editing on the offline build (SC-07, SC-08, SC-10, SC-29, SC-30)."""

from helpers import click_dialog, downloads, ev, stub_downloads


def _switches(page, count=3, setup="", recipe=0):
    return ev(page, """([index, count]) => {
        active = recipes[index].id;
        const r = current();
        normalizePorts(r);
        r.switches = countedUpRows(r, [], count).rows;
        const rows = r.switches, port = r.ports[1].name;
        """ + setup + """
        renderAll();
        showView('switches');
        return rows.map((row) => row.id);
    }""", [recipe, count])


def _visible(page):
    return ev(page, """() => [...$('swRows').querySelectorAll('tr[data-row]:not([hidden])')]
        .map(t => [t.dataset.row, t.querySelector('.num').textContent])""")


def _active_port(page):
    return ev(page, """() => { const t = document.activeElement;
        return [currentView, swSelectedId, t.dataset.port, t.dataset.attr, !!t.closest('dialog')]; }""")


def test_sc07_partial_override_and_mixed_addresses(page):
    ids = _switches(page, recipe=3, setup="""
        rows[0].ports[r.ports[0].name] = {ip: '192.0.2.6'};
        rows[0].values.GATEWAY = '192.0.2.5';
        rows[2].ports[r.ports[0].name] = {mask: '255.255.255.0'};
    """)
    checked = ev(page, """() => {
        const r = current(), a = checkSwitchRows(r, r.switches, [r.ports[0].name]);
        return {warnings: a.warnings, uses: a.collisions[0].uses, errors: a.rows.map(x => x.errors)};
    }""")
    assert checked["errors"] == [[], [], []]
    assert len(checked["warnings"]) == 1
    text = checked["warnings"][0]
    for term in ["row 2", "row 3", "192.0.2.2", "GigabitEthernet1/1", "255.255.255.252", "255.255.255.0"]:
        assert term in text
    assert text in page.inner_text("#swNotes") and "row 1" not in text
    assert [u["rowId"] for u in checked["uses"]] == ids[1:]
    page.select_option("#swFilter", "collisions")
    assert _visible(page) == [[ids[1], "2"], [ids[2], "3"]]
    changed = ev(page, """() => {
        const r = current(), name = r.ports[0].name;
        for (const row of r.switches.slice(1)) row.ports[name] = {ip: "192.0.2.10"};
        const explicit = checkSwitchRows(r, r.switches).warnings;
        r.switches[2].ports[name] = {role: 'unused'};
        const distinct = checkSwitchRows(r, r.switches).warnings;
        r.switches[2].values.MGMT_IP = '192.0.2.10';
        const mixed = checkSwitchRows(r, r.switches).warnings;
        r.template = r.template.replace('{{PORTS}}', '');
        return {explicit, distinct, mixed, hidden: checkSwitchRows(r, r.switches).warnings};
    }""")
    assert "rows 2, 3" in changed["explicit"][0]
    assert changed["distinct"] == changed["hidden"] == []
    assert "MGMT_IP" in changed["mixed"][0] and "GigabitEthernet1/1" in changed["mixed"][0]
    assert page.problems == []


def test_sc07_named_domains_isolate_rows_and_link_other_recipes(page):
    ids = _switches(page, 2, recipe=3, setup="""
        rows[1].values.MGMT_IP = rows[0].values.MGMT_IP;
        const other = recipes[1];
        other.routingDomain = "West";
        other.switches = [{id:'peer', values:{HOSTNAME:'PEER', MGMT_IP:'192.0.2.2'}, ports:{}}];
    """)
    assert ev(page, """() => checkSwitchRows(current(), current().switches).rows.every(x =>
        x.errors.some(e => e.startsWith('duplicate MGMT_IP')))""")
    assert "alternate configuration" not in page.inner_text("#swNotes")
    page.click(f"#swRows tr[data-row='{ids[1]}'] td.num")
    assert page.locator("#swChecks button", has_text="MGMT_IP").count() == 1
    page.click("#swDomains")
    page.fill("#swRowDomain", "Cell B")
    click_dialog(page, "Apply domains")
    assert page.is_hidden("#swNotes")
    assert ev(page, "() => checkSwitchRows(current(), current().switches).rows.every(x => !x.errors.length)")
    page.click("#swDomains")
    page.fill("#swRecipeDomain", " west ")
    click_dialog(page, "Apply domains")
    text = page.inner_text("#swNotes")
    assert "alternate configuration" in text and "MGMT_IP" in text and "192.0.2.2" in text
    assert "row 2" not in text
    restored = ev(page, """() => {
        const p = validateProject(JSON.parse(assertProjectSaveSize(projectPayload())));
        const r = p.recipes[3];
        return [r.routingDomain, r.switches[1].routingDomain, checkSwitchRows(r, r.switches).collisions[0].uses.map(a => a.rowId)];
    }""")
    assert restored == ["west", "Cell B", [ids[0], "peer"]]
    ev(page, "() => { recipes[1].switches[0].values.MGMT_IP = '192.0.2.17'; renderSwitches(); }")
    assert page.is_hidden("#swNotes")
    assert page.problems == []


def test_sc08_incoming_role_keys_and_role_only_editor(page):
    ids = _switches(page, 2, setup=r"""
        r.roles.access += '\n! Zone {{ZONE}}';
        r.roles.routed += '\n! Other {{OTHER}}';
    """)
    fields = ev(page, """() => {
        const r = current(), incoming = [{ports:{'Gi1/2':{role:'Access'}}}];
        return [fleetDeviceKeys(r), fleetDeviceKeys(r, incoming), fleetDeviceKeys(r, [{ports:{'Gi9/9':{role:'access'}}}])];
    }""")
    assert "ZONE" not in fields[0] and fields[0] == fields[2]
    assert fields[1] == fields[0] + ["ZONE"]
    port = "GigabitEthernet1/2"
    role = f"dialog [data-port='{port}'][data-attr='role']"
    vlan = f"dialog [data-port='{port}'][data-attr='vlan']"
    button = f"#swRows tr[data-row='{ids[0]}'] .sw-ports"
    page.click(button)
    page.select_option(role, "access")
    page.fill(vlan, "104")
    click_dialog(page, "Done")
    assert page.locator("#swRows input[data-key=ZONE]").count() == 2
    assert page.locator("#swRows input[data-key=ZONE][aria-invalid=true]").count() == 1
    assert page.locator("#swChecks .bad").count() == 1
    # Group the extra unresolved-token symptom only when the missing field explains it.
    assert ev(page, """() => {
        const r = structuredClone(current());
        r.template += '! {{BAD-NAME}}';
        return checkSwitchRows(r, r.switches).rows[0].errors;
    }""") == ["ZONE is required.", "The template contains unresolved or unsupported placeholders."]
    page.locator("#swChecks button", has_text="ZONE is required").click()
    assert ev(page, "() => [document.activeElement.dataset.row, document.activeElement.dataset.key]") == [ids[0], "ZONE"]
    page.keyboard.type("EAST")
    assert "! Zone EAST\r\n" in ev(page, "() => $('swPreview').textContent")
    for new_role in ("unused", "access"):
        page.click(button)
        page.select_option(role, new_role)
        click_dialog(page, "Done")
        assert ev(page, "() => current().switches[0].values.ZONE") == "EAST"
    restored = ev(page, """async () => {
        const p = validateProject(JSON.parse(assertProjectSaveSize(projectPayload())));
        await acceptProject(p, null);
        const r = current();
        return checkSwitchRows(r, r.switches).rows.map(x => [x.errors, x.text.includes('Zone EAST'), x.bound.includes('ZONE')]);
    }""")
    assert restored == [[[], True, True], [[], False, False]]
    assert page.problems == []


def test_explicit_description_omission_round_trips_without_touching_defaults(page):
    _switches(page, 2, setup="""
        rows[0].ports[r.ports[0].name.toLowerCase()] = {omitDescription: true};
        rows[1].ports[r.ports[0].name] = {description: ''};
    """)
    state = ev(page, """async () => {
        const p = validateProject(JSON.parse(assertProjectSaveSize(projectPayload())));
        const notes = p._migrationNotes;
        await acceptProject(p, null);
        const r = current(), name = r.ports[0].name;
        const rows = checkSwitchRows(r, r.switches).rows;
        const refuse = (attr, value) => {
            const test = structuredClone(projectPayload());
            test.recipes[0].switches[0].ports = {[name]:{[attr]:value}};
            try { validateProject(test); return false; } catch { return true; }
        };
        return {notes, shared:r.ports[0].description, blank:rows[0].recipe.ports[0].description,
            cells: rows[0].portSettings, own:Object.values(r.switches[0].ports)[0],
            present:rows.map(x => x.text.includes('description Uplink')), errors:rows.map(x => x.errors),
            blocked:[refuse('omitDescription','true'), refuse('description',true), refuse('ip',false)]};
    }""")
    assert state["notes"] == [] and state["errors"] == [[], []]
    assert state["shared"] == "Uplink" and state["blank"] == ""
    assert state["present"] == [False, True] and all(state["blocked"])
    assert state["cells"][0]["omitDescription"] is True and state["own"] == {"omitDescription": True}
    assert page.problems == []


def test_e02_reject_conflicting_saved_port_aliases_before_alignment(page):
    result = ev(page, """() => {
        const original = projectPayload();
        const name = current().ports[0].name;
        const validate = (entries) => {
            const p = structuredClone(original), r = p.recipes[0];
            r.switches = countedUpRows(r, [], 2).rows;
            r.switches[1].ports = Object.fromEntries(entries);
            try { validateProject(p); } catch (e) { return {error:e.message}; }
            const first = checkSwitchRows(r, r.switches).rows[1].sha256;
            alignSwitchOverrides(r, {allowDrop:true});
            return {notes:p._migrationNotes, ports:r.switches[1].ports,
                unchanged:first === checkSwitchRows(r, r.switches).rows[1].sha256};
        };
        const a = [name, {description:"Core"}], b = [name.toLowerCase(), {description:"Incompatible"}];
        return {
            errors: [validate([a,b]), validate([b,a]), validate([a,[name.toUpperCase(),{omitDescription:true}]]),
                validate([["Gi1/1",{role:"access"}],[name,{role:"trunk"}]])].map(x => x.error),
            one:validate([b]), merged:validate([a, [name.toLowerCase(), {role:'access',vlan:'104'}]])
        };
    }""")
    for error in result["errors"]:
        assert "switch 2" in error and "conflicting" in error and "GigabitEthernet1/1" in error
    assert "description" in result["errors"][0] and "role" in result["errors"][3]
    assert result["one"]["notes"] == [] and result["one"]["unchanged"]
    assert result["merged"]["unchanged"] and "combined compatible" in result["merged"]["notes"][0]
    assert result["merged"]["ports"] == {"GigabitEthernet1/1": {"description": "Core", "role": "access", "vlan": "104"}}
    assert page.problems == []


def test_sc10_missing_port_values_group_and_next_issue_follows_the_fix(page):
    ids = _switches(page, setup="rows[1].ports[port] = {role:'routed'};")
    page.click(f"#swRows tr[data-row='{ids[1]}'] td.num")
    issues = ev(page, """() => checkSwitchRows(current(), current().switches).rows[1].findings
        .filter(f => f.level === 'error').map(f => [f.rowId, f.where.attr, f.owner, f.source, f.related.length])""")
    source = {"kind": "role", "role": "routed", "line": 4}
    assert issues == [[ids[1], "ip", "switch", source, 1], [ids[1], "mask", "switch", source, 1]]
    assert page.locator("#swChecks .bad").count() == 2
    page.locator("#swChecks button", has_text="IP is required").click()
    assert _active_port(page) == ["switches", ids[1], "GigabitEthernet1/2", "ip", True]
    page.keyboard.type("198.51.100.3")
    click_dialog(page, "Done")
    assert page.locator("#swChecks .bad").count() == 1
    assert "mask is required" in page.inner_text("#swChecks")
    page.click("#swNextIssue")
    assert _active_port(page) == ["switches", ids[1], "GigabitEthernet1/2", "mask", True]
    page.keyboard.type("255.255.255.0")
    click_dialog(page, "Done")
    assert page.is_disabled("#swNextIssue")
    assert ev(page, "() => [swSelectedId,current().ports[1].role]") == [ids[1], "unused"]
    assert page.problems == []


def test_sc10_shared_port_and_role_editor_keep_review_context(page):
    ids = _switches(page, 48, setup="""
        r.ports[1].role = 'routed';
        r.ports[1].mask = '255.255.255.0';
        rows[34].ports[port] = {description:'This switch'};
    """)
    page.select_option("#swFilter", "errors")
    ev(page, "(id) => focusSwitchRow(id)", ids[34])
    before = ev(page, "() => window.scrollY")
    assert before > 100
    page.locator("#swChecks button", has_text="IP is required").click()
    assert _active_port(page) == ["build", ids[34], "GigabitEthernet1/2", "ip", False]
    page.click("#railSwitches")
    assert ev(page, "() => [currentView,swSelectedId,$('swFilter').value]") == ["switches", ids[34], "errors"]
    assert abs(ev(page, "() => window.scrollY") - before) < 4
    ev(page, r"""() => {
        const r = current();
        r.ports[1].role = "unused";
        r.roles.access += "\n description {{PORT_IP}}";
        r.switches[34].ports[r.ports[1].name] = {role:"access", vlan:"104"};
        renderAll(); renderSwitches();
    }""")
    page.locator("#swChecks button", has_text="PORT_IP").click()
    # Custom role inputs are editable on the switch that activated the role.
    assert _active_port(page) == ["switches", ids[34], "GigabitEthernet1/2", "ip", True]
    page.keyboard.type("198.51.100.98")
    click_dialog(page, "Done")
    assert ev(page, "() => checkSwitchRows(current()).rows[34].errors") == []
    # A missing role template still targets Manage and preserves the switch context.
    ev(page, "() => {current().roles.access=''; renderAll();renderSwitches();}")
    page.locator("#swChecks .bad button").first.click()
    assert ev(page, "() => [currentView,document.activeElement.id,swSelectedId]") == ["manage", "roleAccess", ids[34]]
    assert page.problems == []


def test_sc10_next_moves_past_multiple_diagnostics_on_one_value_and_wraps(page):
    ids = _switches(page, setup="""
        rows[0].values.HOSTNAME='11{{';
        rows[2].values.MGMT_IP = 'bad';
    """)
    assert ev(page, "() => checkSwitchRows(current(), current().switches).rows[0].errors.length") >= 2
    for key, row in [("HOSTNAME", ids[0]), ("MGMT_IP", ids[2]), ("HOSTNAME", ids[0])]:
        page.click("#swNextIssue")
        assert ev(page, "() => [document.activeElement.dataset.key,swSelectedId]") == [key, row]
    assert page.problems == []


def test_sc29_search_500_rows_keeps_identity_editing_and_full_export(page):
    stub_downloads(page)
    ids = ev(page, """() => {
        const r = current();
        r.values.MGMT_MASK = "255.255.0.0";
        r.values.MGMT_IP = "10.20.0.10";
        r.values.GATEWAY = "10.20.0.1";
        r.switches = countedUpRows(r, [], 500).rows;
        r.switches[486].ports[r.ports[0].name] = {description: "Cold Press"};
        r.switches[498].ports[r.ports[0].name] = {description: "Hot Press"};
        r.switches[486].values.MGMT_IP = 'bad';
        showView("switches");
        window.originalCell = $('swRows').querySelectorAll('input[data-key=MGMT_IP]')[486];
        return r.switches.map(x => x.id);
    }""")
    # Query changes must not recheck the fleet or rebuild the grid.
    elapsed = ev(page, """() => {
        const old = checkSwitchRows, start = performance.now();
        checkSwitchRows = () => { throw Error('search rebuilt checks'); };
        try {
            for (const q of ['#487', 'deMo-487', 'Cold Press', 'no match', '10.20.0.11', 'press']) {
                $('swSearch').value = q;
                $('swSearch').dispatchEvent(new Event("input"));
            }
            return performance.now() - start;
        } finally { checkSwitchRows = old; }
    }""")
    print("500 rows, six search edits %.1f ms" % elapsed)
    assert _visible(page) == [[ids[486], "487"], [ids[498], "499"]]
    page.focus("#swSearch")
    page.keyboard.press("Enter")
    assert ev(page, "() => document.activeElement.dataset.row") == ids[486]
    page.keyboard.press("ArrowDown")
    assert ev(page, "() => document.activeElement.dataset.row") == ids[498]
    page.keyboard.press("ArrowUp")
    assert ev(page, "() => document.activeElement.dataset.row") == ids[486]
    page.fill("#swSearch", "uplink")
    assert len(_visible(page)) == 498
    page.fill("#swSearch", "#487")
    assert _visible(page) == [[ids[486], "487"]]
    page.fill("#swSearch", "10.20.0.11")
    assert _visible(page) == [[ids[1], "2"]]
    page.click("#swClearFilters")
    page.select_option("#swFilter", "errors")
    assert _visible(page) == [[ids[486], "487"]]
    assert "1 of 500" in page.inner_text("#swMatchCount") and "full list" in page.inner_text("#swMatchCount")
    page.click("#swNextIssue")
    assert ev(page, "() => document.activeElement === window.originalCell")
    page.keyboard.press("Control+A")
    page.keyboard.type("10.20.1.240")
    assert ev(page, "() => [document.activeElement === window.originalCell, document.activeElement.value]") == [True, "10.20.1.240"]
    assert "0 of 500" in page.inner_text("#swMatchCount") and "selected switch 487" in page.inner_text("#swMatchCount")
    assert page.is_disabled("#swNextIssue")
    page.click("#swExport")
    exported = downloads(page)[0]["text"]
    assert len(exported.splitlines()) == 501
    assert "Cold Press" in exported.splitlines()[487] and "DEMO-500" in exported.splitlines()[500]
    assert ev(page, "() => current().switches.map(x => x.id)") == ids
    assert page.problems == []


def test_sc29_policy_changes_overrides_and_jump_from_cards(page):
    ids = _switches(page, setup="""
        r.template += '! {{PRIVATE_FIELD}}';
        r.values.PRIVATE_FIELD = 'Secret-test-value';
        rows[1].ports[port] = {omitDescription: true};
        const b = checkSwitchRows(r, rows).rows[1];
        recordExport(r, b.host, b.text);
        rows[1].values.SITE = 'New site';
        teamPolicies = ['forbid ^hostname .*03'];
    """)
    page.fill("#swSearch", "Secret-test-value")
    assert _visible(page) == []
    page.click("#swClearFilters")
    for mode in ["overrides", "changed"]:
        page.select_option("#swFilter", mode)
        assert _visible(page) == [[ids[1], "2"]]
    page.select_option("#swFilter", "errors")
    assert _visible(page) == [[ids[2], "3"]]
    page.click("#swNextIssue")
    assert ev(page, "() => [swSelectedId,document.activeElement.dataset.key]") == [ids[2], "HOSTNAME"]
    page.fill("#swSearch", "#1")
    assert _visible(page) == []
    page.click("#railCards")
    page.click(f"#cdRows tr[data-row='{ids[2]}'] .cd-status")
    assert ev(page, "() => [currentView,document.activeElement.dataset.row]") == ["switches", ids[2]]
    assert _visible(page) == [[ids[2], "3"]]
    assert page.problems == []


def test_sc30_duplicate_selected_preview_cancel_and_commit(page):
    ids = _switches(page, 12, setup="""
        r.values.GATEWAY='192.0.2.22';
        rows[1].values.SITE = 'West wing';
        rows[1].ports[port] = {role:'access',vlan:'104',description:'Packaging'};
        rows[1].ports[r.ports[0].name] = {omitDescription:true};
        rows[2].values.HOSTNAME = 'ie3100-demo-03';
        rows[6].values.MGMT_IP = '192.0.2.23';
    """)
    before = ev(page, "() => [JSON.stringify(current().switches), dirty]")
    page.fill("#swSearch", "#2")
    page.click(f"#swRows tr[data-row='{ids[1]}'] td.num")
    page.click("#swDuplicate")
    page.fill("#swCopyCount", "2")
    # Moving row 7 to .23 freed .16. Reserve it along with .24 for another site.
    page.fill("#swAllocated", "192.0.2.16, 192.0.2.24")
    preview = page.inner_text("dialog[open]")
    for expected in ["From switch 2", "2 ports", "IE3100-DEMO-13", "IE3100-DEMO-14", "192.0.2.25", "192.0.2.26"]:
        assert expected in preview
    page.click("dialog .fleet-retained summary")
    page.click("#swCopyPreview details.fleet-caution summary")
    preview = page.inner_text("dialog[open]")
    for expected in ["description Packaging", "omit description", "192.0.2.22 (gateway)", "192.0.2.24 (site allocation)"]:
        assert expected in preview
    click_dialog(page, "Cancel")
    assert ev(page, "() => [JSON.stringify(current().switches), dirty]") == before
    page.locator(f"#swRows tr[data-row='{ids[1]}'] input[data-key=HOSTNAME]").focus()
    page.keyboard.press("Shift+F10")
    page.locator(".sw-row-menu [role=menuitem]", has_text="Duplicate and increment").click()
    page.fill("#swAllocated", "bad")
    assert page.is_disabled("dialog .dialog-actions .primary")
    page.fill("#swAllocated", "192.0.2.16, 192.0.2.24")
    page.fill("#swCopyCount", "2")
    click_dialog(page, "Add copies")
    rows = ev(page, "() => current().switches")
    assert len(rows) == 14 and len({x["id"] for x in rows}) == 14
    assert [x["id"] for x in rows[:12]] == ids
    for i, row in enumerate(rows[-2:]):
        assert row["ports"] == rows[1]["ports"]
        assert row["values"] == {"HOSTNAME": f"IE3100-DEMO-{13 + i}", "MGMT_IP": f"192.0.2.{25 + i}", "SITE": "West wing"}
    assert ev(page, """() => {
        const r = current(), rows = r.switches;
        return rows[1].ports[r.ports[1].name] !== rows[12].ports[r.ports[1].name] &&
            checkSwitchRows(r, rows).rows.every(x => !x.errors.length) && swSelectedId === rows[12].id &&
            document.activeElement.dataset.row === rows[12].id;
    }""")
    assert _visible(page) == [[ids[1], "2"], [rows[12]["id"], "13"]]
    assert page.problems == []


def test_sc30_invalid_suffix_exhaustion_and_count_limits(page):
    _switches(page, 1, setup="rows[0].values.HOSTNAME='LINE';")
    page.click("#swRows td.num")
    page.click("#swDuplicate")
    assert "does not end in a number" in page.inner_text("#swCopyPreview")
    assert page.is_disabled("dialog .dialog-actions .primary")
    page.keyboard.press("Escape")
    page.fill("#swRows input[data-key=HOSTNAME]", "LINE-009")
    page.fill("#swRows input[data-key=MGMT_MASK]", "255.255.255.252")
    page.fill("#swRows input[data-key=GATEWAY]", "192.0.2.9")
    page.click("#swDuplicate")
    assert "exhausted" in page.inner_text("#swCopyPreview") and "/30" in page.inner_text("#swCopyPreview")
    for count in ["0", "2.5", "500"]:
        page.fill("#swCopyCount", count)
        assert page.is_disabled("dialog .dialog-actions .primary")
    click_dialog(page, "Cancel")
    assert ev(page, "() => current().switches.length") == 1
    assert page.problems == []


def test_sc30_loopback_skips_routed_subnet_and_preserves_overrides(page):
    _switches(page, 1, recipe=3, setup="""
        rows[0].values = {HOSTNAME:'L-009',MGMT_IP:'198.51.100.255',GATEWAY:'198.51.101.1'};
        rows[0].ports[r.ports[0].name] = {ip:'198.51.101.2',mask:'255.255.255.252'};
        rows[0].routingDomain = 'Assembly';
    """)
    page.click("#swRows td.num")
    page.click("#swDuplicate")
    text = page.inner_text("dialog[open]")
    for expected in ["Loopback", "L-010", "198.51.101.4", "repeated routed IPs", "198.51.101.2", "Assembly"]:
        assert expected in text
    click_dialog(page, "Add copies")
    assert ev(page, """() => {
        const r = current(), x = checkSwitchRows(r, r.switches).rows[1];
        return [x.row.routingDomain, x.host, x.ip, x.errors, x.recipe.ports[0].ip, x.collisions.length];
    }""") == ["Assembly", "L-010", "198.51.101.4", [], "198.51.101.2", 1]
    assert page.problems == []


def test_sc30_occupied_peer_addresses_and_custom_single_field_recipes(page):
    state = ev(page, """() => {
        const r = current(), peer = recipes[1];
        r.routingDomain = 'A';
        r.switches = [{id:'edited', values:{HOSTNAME:'RACK-008', MGMT_IP:'192.0.2.14'}, ports:{}}];
        peer.routingDomain = 'a';
        peer.switches = [{id:'peer', values:{HOSTNAME:'RACK-009', MGMT_IP:'192.0.2.15', GATEWAY:'192.0.2.16'},
            ports:{'GigabitEthernet1/1':{role:'routed',ip:'192.0.2.17',mask:'255.255.255.252'}}}];
        const plan = () => planFleetCopies(fleetCopyContext(r, 'edited'), 1);
        const both = plan();
        r.template = 'hostname {{HOSTNAME}}';
        const host = plan();
        r.template = 'ip address {{MGMT_IP}} {{MGMT_MASK}}';
        const ip = plan();
        r.template = '! {{SITE}}';
        return [both.rows, host.rows, ip.rows, plan().error];
    }""")
    assert state[:3] == [
        [{"HOSTNAME": "RACK-010", "MGMT_IP": "192.0.2.18"}],
        [{"HOSTNAME": "RACK-010"}], [{"MGMT_IP": "192.0.2.18"}]]
    assert "no Hostname or Management IP" in state[3]
    assert page.problems == []


def test_fleet_controls_and_preview_fit_narrow_layouts(wide_page):
    page = wide_page
    _switches(page, setup="rows[0].ports[port] = {description:'X'.repeat(140)};")
    page.locator("#swRows td.num").first.click()
    for width in (1440, 900, 560, 380):
        page.set_viewport_size({"width": width, "height": 820})
        metrics = ev(page, """() => ['swFleetToolbar','swFleetTools'].map(id => {
            const box = $(id), rect = box.getBoundingClientRect();
            return [id, box.scrollWidth - box.clientWidth, rect.right - innerWidth];
        })""")
        assert all(over <= 1 and off <= 0 for _, over, off in metrics), (width, metrics)
    page.click("#swDuplicate")
    page.click("dialog .fleet-retained summary")
    assert ev(page, """() => {
        const body = topDialog().querySelector('.dialog-body');
        return body.scrollWidth <= body.clientWidth + 1;
    }""")
    assert page.problems == []
