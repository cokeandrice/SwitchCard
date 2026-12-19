"""Offline recipe editing, source tracing and export gates (SC-04/17/32/33/38)."""
import json

import pytest

from helpers import ROOT, click_dialog, downloads, ev, stub_downloads


def workbench(page):
    page.click("#railManage")
    page.click("#recipeWide")
    assert page.is_visible("#recipeWorkbench")


def reviewed(page):
    page.wait_for_function("() => $('recipeWorkbench').getAttribute('aria-busy') === 'false'")


def selected(page, element):
    return page.locator(element).evaluate("(t) => t.value.slice(t.selectionStart, t.selectionEnd)")


def test_sc04_one_grammar_for_discovery_requirements_and_bytes(page):
    cases = ev(page, r"""() => ROLE_NAMES.map(role => ['', ' ', '\t', ' \t '].map(pad => {
        const r = structuredClone(current());
        r.interfaces = ['Gi1/1'];
        r.ports = [{name: 'Gi1/1', role, description: 'room $&', ip: '', mask: '', vlan: ''}];
        const ph = k => '{{' + pad + k + pad + '}}';
        r.template = ph('PORTS');
        r.roles[role] = ['interface ' + ph('INTERFACE'), ' allow ' + ph('VLAN'),
          ' address ' + ph('PORT_IP') + ' ' + ph('PORT_MASK'), ' description ' + ph('DESCRIPTION'),
          ' custom ' + ph('ZONE_9')].join('\r\n');
        r.values.ZONE_9 = 'A$&';
        const bad = generate(r);
        Object.assign(r.ports[0], {vlan: '007', ip: '203.0.113.2', mask: '255.255.255.0'});
        const good = generate(r, {trace:true});
        return {fields:deviceKeys(r), errors:bad.errors, locations:bad.findings.filter(f=>f.where.role)
          .map(f=>[f.where.attr,f.where.line,f.where.name,f.where.role]), fixed:good.errors,
          text:good.text, mapped:good.sourceMap.length, same:good.text === generate(r).text};
    }))""")
    for role, variants in zip(("access", "trunk", "unused", "routed"), cases):
        assert all(case == variants[0] for case in variants)
        case = variants[0]
        assert case["locations"] == [[attr, line, "Gi1/1", role] for attr, line in (("vlan", 2), ("ip", 3), ("mask", 3))]
        assert case["fields"] == ["ZONE_9"] and case["fixed"] == []
        assert case["text"] == ("interface Gi1/1\r\n allow 7\r\n address 203.0.113.2 255.255.255.0\r\n"
                                " description room $&\r\n custom A$&\r\n")
        assert case["same"] and case["mapped"] == 5
    assert ev(page, r"""() => {
        const s = 'abc\r\n\t{{ \tVLAN }} \n{{\n PORT_MASK\n}}';
        return recipeTokens(s).map(t => [t.line, t.col, t.endLine, s.slice(t.start, t.end)]);
    }""") == [[2, 2, 2, "{{ \tVLAN }}"], [3, 1, 5, "{{\n PORT_MASK\n}}"]]
    assert page.problems == []


def test_sc04_e08_invalid_nonempty_inputs_in_customized_roles(page):
    cases = ev(page, r"""() => {
        const rows = [];
        for (const [role,key,attr,bad,good,command] of [
          ['trunk','PORT_IP','ip','not-an-ip','198.51.100.11','ip address {} 255.255.255.0'],
          ['trunk','PORT_MASK','mask','255.0.255.0','255.255.255.0','ip address 198.51.100.11 {}'],
          ['unused','VLAN','vlan','9000','22','switchport access vlan {}'],
          ['unused','VLAN','vlan','1002','23','switchport access vlan {}'],
          ['unused','VLAN','vlan','23\n','23','switchport access vlan {}'],
          ['access','PORT_IP','ip','127.0.0.1','192.0.2.11','ip address {} 255.255.255.0'],
          ['access','PORT_IP','ip','192.0.2.0','192.0.2.11','ip address {} {{PORT_MASK}}'],
          ['access','PORT_MASK','mask','0.0.0.0','255.255.255.0','ip address 192.0.2.11 {}'],
          ['routed','VLAN','vlan','10,20','10','switchport access vlan {}'],
        ]) {
          const variants = [];
          for (const gap of ['', ' ', '\t']) {
            const r = structuredClone(current());
            const p = r.ports[0];
            r.interfaces = [p.name];
            r.ports = [p];
            Object.assign(p, {role, vlan:'10', ip:'203.0.113.1', mask:'255.255.255.0', [attr]:bad});
            const token = '{{' + gap + key + gap + '}}';
            r.roles[role] = 'interface {{INTERFACE}}\n ' + command.replace('{}',token) + '\n!';
            const g = generate(r);
            const finding = g.findings.find(f => f.level === 'error' && f.where.attr === attr);
            p[attr] = good;
            const fixed = generate(r);
            const row = {id:'override',values:{},ports:{[p.name]:{[attr]:bad}}};
            const overridden = checkSwitchRows(r,[row]).rows[0];
            r.roles[role] = 'interface {{INTERFACE}}\n!';
            p[attr] = bad;
            variants.push({message:finding?.text, line:finding?.where.line, row:overridden.errors,
              fixed:fixed.errors, text:fixed.text, inactive:generate(r).errors});
          }
          rows.push([role,key,variants]);
        }
        return rows;
    }""")
    for role, key, variants in cases:
        first = variants[0]
        assert all(v == first for v in variants), (role, key, variants)
        assert first.get("line") == 2 and key in first["message"], (role, key, first)
        assert first["message"] in first["row"]
        assert first["fixed"] == first["inactive"] == []
    assert page.problems == []


def test_sc04_build_and_fleet_refuse_missing_actual_role_inputs(page):
    stub_downloads(page)
    ev(page, r"""() => {
        const r = current();
        r.example = false;
        r.template = 'hostname {{HOSTNAME}}\n{{ PORTS }}\nend\n';
        r.roles.trunk = 'interface {{INTERFACE}}\n allow {{ \tVLAN }}\n ip address {{ PORT_IP }} {{\tPORT_MASK\t}}';
        r.switches = [{id:'sw-test',values:{HOSTNAME:'Edge'},ports:{}}];
        baseline = {model:r.model,version:'lab',files:[]};
        renderAll();
        window.__dialogs = [];
        writeDialog = async (opts) => { window.__dialogs.push(opts.title); return false; };
    }""")
    for button in ("downloadConfig", "downloadCard", "copyPreview"):
        assert page.is_disabled("#" + button)
    page.locator("#checks .finding-link", has_text="no VLAN").click()
    assert ev(page, "() => document.activeElement.dataset.attr") == "vlan"
    page.locator("#checks .rw-link", has_text="trunk line 2").click()
    assert selected(page, "#roleTrunk") == " allow {{ \tVLAN }}"
    page.click("#railSwitches")
    page.locator("#swRows tr[data-row='sw-test'] td.num").click()
    assert "no VLAN" in page.text_content("#swChecks") and "no IP" in page.text_content("#swChecks")
    page.click("#railCards")
    assert page.is_disabled("#cdRows .cd-card")
    assert "Rows with errors" in page.text_content("#cdGates")
    ev(page, """async () => {
        for (const mode of ['text','all','changed']) await exportCardsBulk(mode);
        await $('downloadConfig').onclick();
        await $('downloadCard').onclick();
    }""")
    assert downloads(page) == [] and ev(page, "() => window.__dialogs") == []
    page.click("#railBuild")
    for attr, value in (("vlan", "007,20-22"), ("ip", "203.0.113.2"), ("mask", "255.255.255.0")):
        page.locator("#ports [data-attr='%s']" % attr).first.fill(value)
    assert page.is_enabled("#downloadConfig") and page.is_enabled("#downloadCard")
    text = page.text_content("#preview")
    assert " allow 7,20-22\r\n ip address 203.0.113.2 255.255.255.0\r\n" in text
    assert ev(page, "() => buildCardFiles(assertExportReady().g).at(-1).blob.text()") == text
    assert ev(page, "() => checkSwitchRows(current(),current().switches).rows[0].errors") == []
    assert page.problems == []


def test_sc17_repository_and_legacy_examples_stay_protected_until_replaced(page):
    project = json.loads((ROOT / "examples" / "example-project.json").read_text(encoding="utf-8"))
    legacy = "! EXAMPLE ONLY - fictional demo, not a real configuration"
    results = ev(page, r"""(project) => [...recipes, ...validateProject(project).recipes].map(r => {
        r = structuredClone(r);
        normalizePorts(r);
        const g = generate(r);
        r.name = 'Renamed';
        r.example = false;
        const taken = generate(r);
        r.template = r.template.replace(recipeExampleHeader(r.template), '! tested');
        return [g.errors, taken.text === g.text, taken.errors, generate(r).errors];
    })""", project)
    for errors, unchanged, blocked, fixed in results:
        assert errors == fixed == [] and unchanged
        assert len(blocked) == 1 and "example header line" in blocked[0]
    ev(page, """(line) => { const r=current(); r.template = r.template.replace(CONFIG.EXAMPLE_HEADER_LINE,line);
        renderAll(); }""", legacy)
    page.click("#railManage")
    page.click("#duplicate")
    page.uncheck("#exampleFlag")
    page.click("#applyRecipe")
    assert "example header line" in page.text_content("#status")
    page.click("#railBuild")
    assert page.is_disabled("#downloadConfig")
    page.locator("#checks .finding-link", has_text="example header").click()
    assert selected(page, "#template") == legacy
    page.keyboard.insert_text("! tested standard")
    page.click("#applyRecipe")
    page.click("#railBuild")
    # A recipe-only copy starts with a fresh device identity.
    assert page.input_value('#value_HOSTNAME') == ''
    page.fill('#value_HOSTNAME', 'LAB-01')
    page.fill('#value_MGMT_IP', '192.0.2.24')
    assert page.is_enabled("#downloadConfig")
    assert page.text_content("#preview").startswith("! tested standard\r\n")
    assert page.problems == []


def sample_rows(page):
    return ev(page, r"""() => {
        const r = current();
        r.example = false;
        r.template = 'hostname {{HOSTNAME}}\n{{ PORTS }}\nend\n';
        r.interfaces = ['Gi1/1', 'Gi1/2'];
        r.ports = [
          {name:'Gi1/1',role:'trunk',vlan:'',description:'Shared uplink',ip:'',mask:''},
          {name:'Gi1/2',role:'unused',vlan:'',description:'Unused label',ip:'',mask:''}];
        r.switches = [
          {id:'sw-a',values:{HOSTNAME:'North'},ports:{'Gi1/1':{description:'North override'}}},
          {id:'sw-b',values:{HOSTNAME:'South'},ports:{'Gi1/1':{role:'access',vlan:'12'}}}];
        r.values.ZONE = 'Area 7';
        renderAll();
        recordExport(r, 'North', checkSwitchRows(r,r.switches).rows[0].text);
        return JSON.stringify(r);
    }""")


def test_sc32_draft_impact_diff_recovery_and_discard_are_isolated(page):
    stub_downloads(page)
    baseline = sample_rows(page)
    workbench(page)
    assert "Output changes on 0 of 2 switches" in page.text_content("#rwCount")
    page.select_option("#rwSection", "roleTrunk")
    draft = "interface {{INTERFACE}}\n description {{ DESCRIPTION }}\n tag {{ ZONE }}\n allow {{ VLAN }}"
    page.fill("#roleTrunk", draft)
    reviewed(page)
    assert "Output changes on 1 of 2 switches" in page.text_content("#rwCount")
    assert "1 with errors" in page.text_content("#rwCount")
    assert "North" in page.text_content("#rwRows") and "South" not in page.text_content("#rwRows")
    assert " description North override\r\n tag Area 7\r\n" in page.text_content("#rwOutput")
    page.locator("#rwModes [data-mode=rwDiff]").click()
    assert "tag Area 7" in page.text_content("#rwDiff")
    assert "switchport mode trunk" in page.text_content("#rwDiff")
    page.locator("#rwModes [data-mode=rwChecks]").click()
    assert "no VLAN" in page.text_content("#rwChecks")
    page.locator("#rwChecks .rw-link", has_text="trunk line 4").click()
    assert selected(page, "#roleTrunk") == " allow {{ VLAN }}"
    page.select_option("#rwSample", "2")
    assert page.text_content("#rwDiff") == "No differences."
    assert "South" in page.text_content("#rwOutput") and "no VLAN" not in page.text_content("#rwChecks")
    assert ev(page, "() => JSON.stringify(current())") == baseline
    assert ev(page, "() => $('preview').textContent === generate(structuredClone(current())).text")
    payload = ev(page, "() => autosavePayload()")
    assert payload["draft"]["roleTrunk"] == draft
    assert payload["project"]["recipes"][0] == json.loads(baseline)
    page.click("#saveProjectDraft")
    click_dialog(page, "Save without the draft")
    saved = json.loads(downloads(page)[0]["text"])
    assert saved["recipes"][0] == json.loads(baseline) and "draft" not in saved
    page.click("#discardDraft")
    click_dialog(page, "Discard")
    assert ev(page, "() => JSON.stringify(current())") == baseline
    assert ev(page, "() => !editorPending && autosavePayload().draft === null")
    assert page.input_value("#roleTrunk") == json.loads(baseline)["roles"]["trunk"]
    assert page.problems == []


def test_sc32_interface_remap_preview_matches_apply_and_cancellation(page):
    baseline = sample_rows(page)
    workbench(page)
    page.select_option("#rwSection", "interfaces")
    page.fill("#interfaces", "gi1/1\nGi1/1")
    reviewed(page)
    assert "unique" in page.text_content("#rwProblem")
    assert not page.text_content("#rwOutput")
    page.fill("#interfaces", "Gi1/2\nGi1/3")
    reviewed(page)
    assert "2 switches" in page.text_content("#rwProblem")
    proposed = page.text_content("#rwOutput")
    assert "Gi1/3" in proposed and "North override" not in proposed
    assert ev(page, "() => JSON.stringify(current())") == baseline
    page.click("#applyRecipe")
    click_dialog(page, "Cancel")
    assert ev(page, "() => JSON.stringify(current())") == baseline
    assert page.is_visible("#recipeWorkbench")
    page.click("#applyRecipe")
    click_dialog(page, "Drop and apply")
    assert ev(page, "() => checkSwitchRows(current(), current().switches).rows[0].text") == proposed
    assert ev(page, "() => current().switches.map(x=>x.ports)") == [{}, {}]
    assert page.problems == []


def test_sc32_token_insertion_and_role_apply_preserve_custom_fields(page):
    sample_rows(page)
    workbench(page)
    page.select_option("#rwSection", "roleTrunk")
    page.fill("#roleTrunk", "interface {{INTERFACE}}\n description ")
    page.fill("#rwKey", "PORTS")
    page.click("#rwInsert")
    assert "PORTS" not in page.input_value("#roleTrunk")
    page.fill("#rwKey", "ZONE")
    page.click("#rwInsert")
    reviewed(page)
    assert page.input_value("#roleTrunk").endswith(" description {{ZONE}}")
    assert " description Area 7\r\n" in page.text_content("#rwOutput")
    page.click("#recipeWide")
    assert page.is_visible("#recipeCompact")
    page.click("#applyRecipe")
    page.click("#railBuild")
    assert page.input_value("#value_ZONE") == "Area 7"
    assert " description Area 7\r\n" in page.text_content("#preview")
    assert page.problems == []


@pytest.mark.parametrize("index,key,count", [(0, "MGMT_VLAN", 6), (3, "MGMT_LOOPBACK", 5)])
def test_sc33_management_paths_ranges_and_field_highlights(page, index, key, count):
    page.select_option("#recipe", index=index)
    before = page.text_content("#preview")
    for i, command in enumerate(("ntp source", "ip radius source-interface", "logging source-interface", "ip ssh source-interface")):
        page.locator("#preview .pl", has_text=command).click()
        path = page.text_content("#recipeTrace")
        assert "Management sources line %d" % (i + 1) in path and key in path
    page.locator("#recipeTrace button", has_text=key).click()
    assert ev(page, "() => document.activeElement.id") == "value_" + key
    assert page.locator("#preview .rw-highlight").count() == count
    page.fill("#recipeTrace input", "2-3")
    page.press("#recipeTrace input", "Enter")
    assert "HOSTNAME" in page.text_content("#recipeTrace") and "SITE" in page.text_content("#recipeTrace")
    assert page.locator("#preview .rw-highlight").count() == 2
    assert ev(page, "() => $('preview').textContent === generate(current()).text")
    page.emulate_media(media="print")
    assert page.is_hidden("#recipeTrace") and page.is_hidden("#recipeTraceToggle")
    assert page.text_content("#preview") == before
    page.emulate_media(media="screen")
    page.locator("#recipeTrace button", has_text="Template line 2").click()
    assert selected(page, "#template") == "! Site: {{SITE}}"
    assert page.problems == []


def test_sc33_trace_tracks_omissions_repeated_blocks_vlan_sources_and_provenance(page):
    data = ev(page, r"""() => {
        const r = current();
        r.template = '! literal\r\n{{ VLANS }}\r\nbegin {{PORTS}} end\r\n{{ PORTS }}\r\nend\n\n';
        r.roles.trunk = 'interface {{INTERFACE}}\r\n description {{DESCRIPTION}}\r\n same\r\n same\n\n';
        r.interfaces = ['Gi1/1','Gi1/2'];
        r.ports = r.interfaces.map((name,i) => ({name, role:'trunk', vlan:i ? '11' : '10-11',
          description: i ? 'second' : '', ip:'', mask:''}));
        r.provenanceComments = r.defaultInterface = true;
        renderAll();
        const g = generate(r,{trace:true});
        return {text:g.text, normal:generate(r).text, preview:$('preview').textContent,
          lines:g.text.split('\r\n').slice(0,-1), map:g.sourceMap};
    }""")
    assert data["text"] == data["normal"] == data["preview"]
    assert len(data["lines"]) == len(data["map"])
    pairs = list(zip(data["lines"], data["map"]))
    assert pairs[0][1][0]["id"] == pairs[-1][1][0]["id"] == "optProvenance"
    assert pairs[1][1] == [{"kind": "template", "line": 1}]
    vlan = next(refs for text, refs in pairs if text == "vlan 11")
    assert [ref["name"] for ref in vlan if ref.get("attr") == "vlan"] == ["Gi1/1", "Gi1/2"]
    owners = [(ref["name"], ref["line"]) for text, refs in pairs if text.startswith(" same")
              for ref in refs if ref["kind"] == "role"]
    assert owners == [("Gi1/1", 3), ("Gi1/1", 4), ("Gi1/2", 3), ("Gi1/2", 4)] * 2
    for text, refs in pairs:
        if "default interface" in text:
            assert any(ref.get("id") == "optDefaultInterface" for ref in refs)
        if "description" in text:
            assert text == " description second"
            assert any(ref.get("attr") == "description" and ref["name"] == "Gi1/2" for ref in refs)
    assert page.problems == []


def test_sc33_own_and_shared_description_paths_and_unused_value(page):
    sample_rows(page)
    page.click("#recipeTraceToggle")
    page.locator("#ports [data-attr=description]").nth(1).focus()
    assert "unused in this output" in page.text_content("#recipeTrace")
    workbench(page)
    page.locator("#rwOutput .pl", has_text="description North override").click()
    assert "Switch override" in page.text_content("#rwTrace")
    assert "trunk line 2" in page.text_content("#rwTrace")
    page.select_option("#rwSample", "2")
    page.locator("#rwOutput .pl", has_text="description Shared uplink").click()
    assert "Shared · Gi1/1 description" in page.text_content("#rwTrace")
    assert "access line 2" in page.text_content("#rwTrace")
    page.select_option("#rwSample", "1")
    page.locator("#rwOutput .pl", has_text="description North override").click()
    page.locator("#rwTrace button", has_text="Switch override · Gi1/1 description").click()
    assert ev(page, "() => [currentView,document.activeElement.dataset.attr,document.activeElement.value]") == [
        "switches", "description", "North override"]
    click_dialog(page, "Done")
    assert page.problems == []


def select_literal(page, text, start_at=0):
    page.locator("#rwOriginal").evaluate("""(t,args) => {
        const i = t.value.indexOf(args[0], args[1]);
        if (i < 0) throw Error('Missing test literal');
        t.setSelectionRange(i, i + args[0].length);
    }""", [text, start_at])


def test_sc38_local_assistant_replaces_only_approved_literal_and_keeps_unknown_text(page):
    baseline = sample_rows(page)
    workbench(page)
    page.click("#rwOpenAssistant")
    source = "! original Edge01\nhostname Edge01\nodd-command $& <b>Edge01</b>\n unrecognised  value\nend\n"
    page.fill("#rwOriginal", source)
    page.locator("#recipeAssistant details summary").click()
    page.fill("#rwOther", source.replace("hostname Edge01", "hostname Edge02"))
    page.locator("#rwSuggestions button", has_text="Select line 2").click()
    assert selected(page, "#rwOriginal") == "Edge01"
    assert page.input_value("#template") == json.loads(baseline)["template"]
    for invalid in ["HOST NAME", "name", "HOST-NAME", "2SITE", "PORTS", "VLAN", "MGMT_INTERFACE", "{{SITE}}"]:
        page.fill("#rwLiteralKey", invalid)
        page.click("#rwReplace")
        assert page.is_hidden("#rwRoundTrip")
    page.fill("#rwLiteralKey", "HOSTNAME")
    page.click("#rwReplace")
    assert page.text_content("#rwCandidate") == source.replace("hostname Edge01", "hostname {{HOSTNAME}}")
    assert page.text_content("#rwRendered") == source.replace("\n", "\r\n")
    assert "All lines match" in page.text_content("#rwVerdict")
    assert not page.locator("#rwCandidate b, #rwRendered b").count()
    page.click("#rwReplace")
    assert "overlaps" in page.text_content("#rwAssistantNote")
    select_literal(page, "$&")
    page.click("#rwReplace")
    assert "different literal" in page.text_content("#rwAssistantNote")
    page.fill("#rwLiteralKey", "PLANT_TAG")
    page.click("#rwReplace")
    assert "odd-command {{PLANT_TAG}}" in page.text_content("#rwCandidate")
    assert ev(page, "() => !editorPending && autosavePayload().draft === null")
    assert "odd-command" not in ev(page, "() => JSON.stringify(autosavePayload())")
    assert ev(page, "() => JSON.stringify(current())") == baseline
    proposed = page.text_content("#rwCandidate")
    page.click("#rwUse")
    reviewed(page)
    assert page.input_value("#template") == proposed
    assert ev(page, "() => editorPending && !('PLANT_TAG' in current().values)")
    assert "PLANT_TAG is required" in page.text_content("#rwChecks")
    assert "hostname North\r\n" in page.text_content("#rwOutput")
    assert ev(page, "() => JSON.stringify(current())") == baseline
    page.click("#discardDraft")
    click_dialog(page, "Discard")
    assert ev(page, "() => JSON.stringify(current())") == baseline
    assert page.input_value("#rwOriginal") == ""
    assert page.problems == []


def test_sc38_round_trip_exposes_normalization_and_resets_approval(page):
    workbench(page)
    page.click("#rwOpenAssistant")
    page.fill("#rwOriginal", "hostname Edge17\n\tunknown feature  ")
    select_literal(page, "Edge17")
    page.fill("#rwLiteralKey", "HOSTNAME")
    page.click("#rwReplace")
    assert "Differences found" in page.text_content("#rwVerdict")
    assert page.text_content("#rwRendered") == "hostname Edge17\r\n unknown feature\r\n"
    assert page.is_disabled("#rwUse")
    page.check("#rwReviewed")
    assert page.is_enabled("#rwUse")
    page.select_option("#rwNormalize", "output")
    assert "All lines match" in page.text_content("#rwVerdict")
    page.select_option("#rwNormalize", "lines")
    assert page.is_disabled("#rwUse") and not page.is_checked("#rwReviewed")
    page.click("#rwUndo")
    assert page.is_hidden("#rwRoundTrip")
    assert ev(page, "() => !editorPending")
    page.fill("#rwOriginal", "hostname Edge17")
    select_literal(page, "Edge17")
    page.click("#rwReplace")
    assert "Differences found" in page.text_content("#rwVerdict")
    assert "empty line" in page.text_content("#rwRoundDiff")
    assert page.is_disabled("#rwUse")
    assert page.problems == []


def test_sc32_workbench_resizes_without_horizontal_overflow(wide_page):
    page = wide_page
    page.set_viewport_size({"width": 1366, "height": 768})
    workbench(page)
    initial = page.locator("#template").bounding_box()
    assert initial["width"] > 475 and initial["y"] < 440
    page.focus("#rwSplit")
    page.keyboard.press("End")
    assert page.locator("#template").bounding_box()["width"] > initial["width"]
    page.keyboard.press("Home")
    for width in (1366, 1024, 768, 390):
        page.set_viewport_size({"width": width, "height": 768})
        assert ev(page, "() => document.documentElement.scrollWidth <= innerWidth")
        left = page.locator("#template").bounding_box()
        right = page.locator("#rwOutput").bounding_box()
        assert (right["y"] > left["y"] + left["height"]) if width == 390 else (right["x"] > left["x"])
    assert page.problems == []


def test_sc32_recovery_keeps_draft_separate_and_omits_assistant_scratch(page):
    sample_rows(page)
    workbench(page)
    page.select_option("#rwSection", "roleTrunk")
    applied = page.input_value("#roleTrunk")
    page.fill("#roleTrunk", applied + "\n! Unapplied custom role")
    page.click("#rwOpenAssistant")
    page.fill("#rwOriginal", "hostname ScratchOnly")
    ev(page, "() => autosave()")
    assert "ScratchOnly" not in ev(page, "() => localStorage.getItem(AUTOSAVE_KEY)")
    page.reload()
    page.wait_for_function("typeof bootDone !== 'undefined' && bootDone === true")
    assert ev(page, "() => [currentView, editorPending, current().roles.trunk]") == ["manage", True, applied]
    assert page.input_value("#roleTrunk") == applied + "\n! Unapplied custom role"
    page.click("#recipeWide")
    assert "Unapplied custom role" in page.text_content("#rwOutput")
    assert "Unapplied custom role" not in page.text_content("#preview")
    assert not page.input_value("#rwOriginal")
    assert page.problems == []


def test_sc32_repeated_large_fleet_review_isolated_from_applied_rows(page):
    result = ev(page, r"""() => {
        const r = current();
        Object.assign(r.values, {MGMT_MASK:'255.255.0.0', MGMT_IP:'10.20.0.10', GATEWAY:'10.20.0.1'});
        r.switches = countedUpRows(r, [], 500).rows;
        r.switches.forEach((x,i) => {
            if (i % 5 === 0) x.ports = {[r.interfaces[0]]:{role:'access',vlan:'50'}};
        });
        renderAll();
        showView('manage');
        const snapshot = JSON.stringify(r);
        const before = checkSwitchRows(r,r.switches).rows.map(x=>x.sha256);
        const cache = switchRowCache;
        setRecipeWide(true);
        const counts = [];
        for (const role of ['roleTrunk','roleAccess']) {
            $(role).value += '\n! test';
            $(role).dispatchEvent(new Event('input',{bubbles:true}));
            reviewRecipe();
            counts.push($('rwRows').childElementCount);
        }
        const reused = cache === switchRowCache;
        const after = checkSwitchRows(r,r.switches).rows.map(x=>x.sha256);
        return {counts,reused,shared:JSON.stringify(r) === snapshot,hashes:before.every((x,i)=>x === after[i])};
    }""")
    assert result == {"counts": [400, 500], "reused": True, "shared": True, "hashes": True}
    assert page.problems == []
