"""SC-18–23, SC-35. Run against the self-contained build, including its real sticky surfaces."""
import json

import pytest

from helpers import GOLDEN, HTML, click_dialog, downloads, ev, stub_downloads


def _size(page, width, height):
    page.set_viewport_size({"width": width, "height": height})


def _settle(page):
    ev(page, "() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))")


def _rows(page, count=35):
    ev(page, """n => {
        const r = current();
        r.switches = countedUpRows(r, [], n).rows;
        renderAll();
        showView('switches');
        updateRail();
    }""", count)


def _assert_fits(page):
    metrics = ev(page, """() => {
        const width = document.documentElement.clientWidth;
        const outside = [...document.querySelectorAll('header, .rail button, .card, button, input, select, summary, .filebutton')]
          .filter(n => !n.closest('.scroll, [hidden]') && n.getClientRects().length)
          .filter(n => { const b = n.getBoundingClientRect(); return b.left < -1 || b.right > width + 1; })
          .map(n => n.id || n.className || n.tagName);
        return [document.documentElement.scrollWidth - width, outside];
    }""")
    assert metrics == [0, []], (page.viewport_size, metrics)


def _assert_cell(page, n, key):
    _settle(page)
    state = ev(page, """() => {
        const c = document.activeElement, b = c.getBoundingClientRect();
        const hit = document.elementFromPoint(b.x + b.width / 2, b.y + b.height / 2);
        return {key: c.dataset.key, n: c.closest('tr')?.querySelector('.num')?.textContent,
          visible: hit === c && b.top >= 0 && b.bottom <= innerHeight, hit: hit?.tagName,
          x: b.x, y: b.y, scroll: scrollY};
    }""")
    assert (state.get("key"), state.get("n"), state["visible"]) == (key, str(n), True), state


@pytest.mark.parametrize("theme", ["light", "dark"])
@pytest.mark.parametrize("width,height", [(1366, 768), (1280, 720)])
def test_identity_and_live_output_above_fold(page, theme, width, height):
    _size(page, width, height)
    page.select_option("#themeSelect", theme)
    assert page.locator("header label.filebutton").inner_text().strip() == "Open project"
    assert not ev(page, "() => document.querySelector('#onboarding details').open")
    for i in range(4):
        page.select_option("#recipe", index=i)
        _settle(page)
        assert ev(page, "() => scrollY") == 0
        for sel in ("header .filebutton", "header #saveProject", "#recipe", "#waRecipeMode",
                    "#value_HOSTNAME", "#value_MGMT_IP", "#preview .pl:nth-child(3)"):
            box = page.locator(sel).bounding_box()
            assert box and 0 <= box["y"] <= height - box["height"], (i, sel, box)
        assert ("Loopback" if i == 3 else "SVI") in page.inner_text("#waRecipeMode")
        actual = page.text_content("#preview").encode("utf-8")
        assert actual == (GOLDEN / f"example-{i}.txt").read_bytes()
        assert actual.endswith(b"\r\n") and b"\n" not in actual.replace(b"\r\n", b"")
    page.fill("#value_HOSTNAME", "EXAMPLE-WORKSHOP-07")
    assert "hostname EXAMPLE-WORKSHOP-07" in page.text_content("#preview")
    assert "Practice mode" in page.inner_text("#exportWhy")
    assert "firmware baseline" in page.inner_text("#exportWhy")
    assert "Configuration checks" in page.inner_text("#checks")
    assert "Export blocked" not in page.inner_text("#checks")
    assert page.is_disabled("#downloadCard") and page.is_disabled("#downloadConfig")
    assert page.is_enabled("#copyPreview")
    assert page.is_hidden("#waDemo")
    assert page.problems == []


def test_project_controls_share_the_existing_save_open_and_draft_guards(page):
    stub_downloads(page)
    page.fill("#value_HOSTNAME", "DEMO-101")
    page.click("#railSwitches")
    page.click("header #saveProject")
    saved = downloads(page)[0]["text"]
    assert json.loads(saved)["recipes"][0]["values"]["HOSTNAME"] == "DEMO-101"
    page.click("#railManage")
    page.fill("#recipeName", "An unapplied draft")
    page.click("header #saveProject")
    assert "draft" in click_dialog(page, "Cancel")
    assert len(downloads(page)) == 1
    with page.expect_file_chooser() as chooser:
        page.click("header .filebutton")
    chooser.value.set_files({"name": "demo.json", "mimeType": "application/json", "buffer": saved.encode()})
    click_dialog(page, "Open and replace")
    page.wait_for_function("() => !busy && currentView === 'build' && !editorPending")
    assert page.input_value("#value_HOSTNAME") == "DEMO-101"
    assert page.problems == []


def test_public_hint_is_hosted_only_without_network(browser):
    # Fulfil the one navigation from local bytes. No HTTP server or external asset is involved.
    ctx = browser.new_context(offline=True)
    try:
        p = ctx.new_page()
        url = "https://demo.invalid/SwitchCard.html"
        requests = []
        p.on("request", lambda r: requests.append(r.url))
        p.route(url, lambda route: route.fulfill(content_type="text/html; charset=utf-8", body=HTML.read_bytes()))
        p.goto(url)
        p.wait_for_function("bootDone")
        assert "open the file offline" in p.inner_text("#waDemo")
        assert "connect-src 'none'" in p.locator('meta[http-equiv="Content-Security-Policy"]').get_attribute("content")
        assert requests == [url]
    finally:
        ctx.close()


@pytest.mark.parametrize("width,height", [(1366, 768), (390, 844)])
def test_opt_in_practice_repair_does_not_replace_existing_switches(page, width, height):
    _size(page, width, height)
    _rows(page, 2)
    page.click("#railBuild")
    before = ev(page, "() => JSON.stringify(recipes)")
    page.click("#onboarding summary")
    page.click("#waSample")
    _assert_cell(page, 2, "MGMT_IP")
    assert ev(page, "() => current().example && current().switches.length === 3")
    assert "192.0.2.11" in page.inner_text("#status")
    assert page.locator("#swRows .row-bad").count() == 1
    if width == 390:
        error = page.locator("#swRows .sw-detail .bad").first.bounding_box()
        assert error["y"] + error["height"] <= height
    page.locator("#swRows tr.selected input[data-key=MGMT_IP]").fill("192.0.2.11")
    assert page.locator("#swRows .row-bad").count() == 0
    assert "ip address 192.0.2.11" in page.text_content("#swPreview")
    assert ev(page, "() => JSON.stringify(recipes.slice(0, -1))") == before
    page.click("#railCards")
    assert page.is_disabled("#cdAll") and page.is_disabled("#cdText")
    assert page.problems == []


def test_first_entry_focus_restore_and_explicit_card_jump(page):
    _size(page, 1366, 768)
    _rows(page)
    ev(page, """() => {
        current().switches[4].values.MGMT_IP = 'invalid';
        renderSwitches();
        const c = $('swRows').querySelectorAll('input[data-key=MGMT_IP]')[24];
        c.focus(); c.scrollIntoView({ block: 'center' });
    }""")
    _assert_cell(page, 25, "MGMT_IP")
    y = ev(page, "() => scrollY")
    assert y > 700
    for view in ("Manage", "Cards"):
        page.focus("#rail" + view)
        page.keyboard.press("Enter")
        _settle(page)
        assert ev(page, "() => [document.activeElement.id, scrollY]") == ["viewTitle", 0]
        assert ev(page, "() => $('viewTitle').getBoundingClientRect().top >= document.querySelector('header').offsetHeight")
        ev(page, "() => window.scrollTo(0, 530)")
        page.click("#railSwitches")
        _assert_cell(page, 25, "MGMT_IP")
        assert abs(ev(page, "() => scrollY") - y) <= 1
    page.click("#railCards")
    assert abs(ev(page, "() => scrollY") - 530) <= 1
    page.locator("#cdRows .cd-status").nth(4).click()
    _assert_cell(page, 5, "HOSTNAME")
    assert "Switch 5" in page.inner_text("#swPanelTitle")
    assert page.problems == []


def test_stale_position_is_not_used_after_deletion_or_recipe_change(page):
    _rows(page)
    page.locator("#swRows input[data-key=HOSTNAME]").nth(29).focus()
    _assert_cell(page, 30, "HOSTNAME")
    page.click("#railCards")
    ev(page, "() => current().switches.splice(29, 1)")
    page.click("#railSwitches")
    assert ev(page, "() => [scrollY, swSelectedId, document.activeElement.id]") == [0, None, "viewTitle"]
    page.locator("#swRows input[data-key=HOSTNAME]").nth(27).focus()
    page.click("#railBuild")
    page.select_option("#recipe", index=3)
    page.click("#railSwitches")
    assert page.is_visible("#swEmpty")
    assert ev(page, "() => [scrollY, swSelectedId, document.activeElement.id]") == [0, None, "viewTitle"]
    assert page.problems == []


@pytest.mark.parametrize("width,height", [(1280, 720), (1024, 576), (900, 720), (390, 844), (320, 640)])
def test_keyboard_moves_hit_the_actual_cell_across_breakpoints(page, width, height):
    _size(page, width, height)
    _rows(page)
    page.locator("#swRows input[data-key=MGMT_IP]").nth(15).focus()
    _assert_cell(page, 16, "MGMT_IP")
    ev(page, """() => message('A status that can wrap below the stacked navigation. '.repeat(3))""")
    for n in range(15, 4, -1):
        page.keyboard.press("ArrowUp")
        _assert_cell(page, n, "MGMT_IP")
    page.locator("#swRows input[data-key=MGMT_IP]").nth(4).fill("invalid")
    _assert_cell(page, 5, "MGMT_IP")
    for n in range(6, 17):
        page.keyboard.press("ArrowDown" if n % 2 else "Enter")
        _assert_cell(page, n, "MGMT_IP")
    page.keyboard.press("Shift+Enter")
    _assert_cell(page, 15, "MGMT_IP")
    page.keyboard.press("Shift+F10")
    menu = page.locator(".sw-row-menu")
    assert "IE3100-DEMO-15" in menu.inner_text()
    assert menu.evaluate("m => {const b=m.getBoundingClientRect();return b.left>=0 && b.right<=innerWidth && b.top>=0 && b.bottom<=innerHeight}")
    page.keyboard.press("Escape")
    _assert_cell(page, 15, "MGMT_IP")
    assert page.problems == []


@pytest.mark.parametrize("width", [320, 360, 390, 430])
def test_narrow_viewport_with_long_custom_fields_and_jumps(wide_page, width):
    page = wide_page
    _size(page, width, 800)
    ev(page, """() => {
        const r = current();
        r.name = 'Long'.repeat(25);
        r.template = '! {{' + 'ZONE'.repeat(10) + '}}\\n' + r.template;
        r.values['ZONE'.repeat(10)] = 'x'.repeat(95);
        r.values.HOSTNAME = 'WAREHOUSE-'.repeat(4) + '01';
        r.values.SITE = 'Logistics building '.repeat(8);
        renderAll(); loadEditor();
        $('autosaveHint').hidden = false;
        $('autosaveHint').textContent = 'Autosave '.repeat(9);
        for (const d of $('build').querySelectorAll('details')) d.open = true;
    }""")
    page.fill("#value_MGMT_IP", "invalid")
    _assert_fits(page)
    page.click(".wa-device .wa-jump")
    assert ev(page, "() => document.activeElement.id") == "waOutput"
    assert ev(page, "() => $('waOutput').getBoundingClientRect().top >= document.querySelector('.rail-col').getBoundingClientRect().bottom - 1")
    page.locator("#checks .finding-link", has_text="MGMT_IP").first.click()
    assert ev(page, "() => document.activeElement.id") == "value_MGMT_IP"
    page.fill("#value_MGMT_IP", "192.0.2.10")
    _rows(page, 12)
    page.locator("#swRows input[data-key=HOSTNAME]").nth(3).focus()
    _settle(page)
    _assert_fits(page)
    assert page.locator("#swRows .sw-detail").is_visible()
    page.locator("#swRows input[data-key=SITE]").nth(3).focus()
    _assert_cell(page, 4, "SITE")
    assert ev(page, """() => {
        const c = document.activeElement, b = c.getBoundingClientRect();
        return b.right <= c.closest('.scroll').getBoundingClientRect().right &&
          b.left >= c.closest('tr').querySelector('.c-HOSTNAME').getBoundingClientRect().right;
    }""")
    page.locator("#swRows .wa-row-link").click()
    assert ev(page, "() => document.activeElement.id") == "swPanelTitle"
    page.click("#swPanel .wa-back")
    _assert_cell(page, 4, "HOSTNAME")
    for v in ("Cards", "Manage"):
        page.click("#rail" + v)
        _assert_fits(page)
    assert page.problems == []


def test_frozen_identity_column_choices_and_hidden_finding(page):
    _size(page, 1280, 720)
    ev(page, """() => { const r=current(); r.template += '\\n! {{CUSTOM_COLUMN}}';
                         r.values.CUSTOM_COLUMN='Fleet'; }""")
    _rows(page, 110)
    for i in (0, 1, 11, 100):
        host = page.locator("#swRows input[data-key=HOSTNAME]").nth(i)
        assert host.evaluate("n => n.scrollWidth <= n.clientWidth")
    long = "AREA-05-LONG-SHARED-PREFIX-SWITCH-101"
    page.locator("#swRows input[data-key=HOSTNAME]").nth(100).fill(long)
    page.keyboard.press("Tab")
    assert long in page.inner_text("#swPanelTitle")
    assert long in page.get_attribute("#swRows .selected .sw-more", "aria-label")
    assert page.get_attribute("#swRows .selected .sw-ports", "aria-description") == long
    assert long in page.get_attribute("#swRemoveRow", "aria-label")
    ev(page, """() => {const box = $('swTable').closest('.scroll'); box.scrollLeft = box.scrollWidth;}""")
    _settle(page)
    assert ev(page, """() => {
        const box = $('swTable').closest('.scroll'), selected = $('swRows').querySelector('tr.selected');
        const num = selected.querySelector('.num').getBoundingClientRect();
        const host = selected.querySelector('.c-HOSTNAME').getBoundingClientRect();
        return box.scrollLeft > 80 && Math.abs(num.left - box.getBoundingClientRect().left) < 2 &&
          Math.abs(num.right - host.left) < 2 && host.right < box.getBoundingClientRect().right;
    }""")
    page.click("#waColumns summary")
    page.uncheck("#waColumns input[value=CUSTOM_COLUMN]")
    page.uncheck("#waColumns input[value=MGMT_IP]")
    assert page.is_hidden("#swHead .c-CUSTOM_COLUMN")
    assert page.is_hidden("#swRows tr.selected .c-MGMT_IP")
    ev(page, "() => { current().switches[100].values.MGMT_IP='bad'; renderSwitches(); }")
    page.locator("#swChecks .finding-link", has_text="MGMT_IP").click()
    _assert_cell(page, 101, "MGMT_IP")
    assert page.is_checked("#waColumns input[value=MGMT_IP]")
    assert not page.is_checked("#waColumns input[value=CUSTOM_COLUMN]")
    assert ev(page, "() => current().values.CUSTOM_COLUMN") == "Fleet"
    assert page.problems == []


@pytest.mark.parametrize("theme", ["light", "dark"])
def test_selection_labels_contrast_and_forced_colors(page, theme):
    page.select_option("#themeSelect", theme)
    assert page.get_by_role("columnheader", name="Select port").count() == 1
    _rows(page, 3)
    page.locator("#swRows input[data-key=HOSTNAME]").first.focus()
    assert page.get_by_role("region", name="Switch 1 · IE3100-DEMO-01").count() == 1
    # Composite each actual CSS layer (including the selected error tint) using the browser's
    # colour parser. Automated contrast scans can skip text over a gradient.
    for selectors in [[".st-notes", ".pill-quiet"], [".st-what", ".pill-bad", "input.cell-bad"]]:
        if ".pill-bad" in selectors:
            page.locator("#swRows tr.selected input[data-key=MGMT_IP]").fill("bad")
        page.wait_for_function("() => !$('swRows').querySelector('tr.selected').getAnimations({subtree:true}).length")
        contrast = ev(page, r"""selectors => {
            const row = $('swRows').querySelector('tr.selected');
            const ctx = document.createElement('canvas').getContext('2d', {willReadFrequently:true});
            const L = colors => {
                ctx.clearRect(0, 0, 1, 1);
                for (const c of colors) { ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); }
                const rgb = Array.from(ctx.getImageData(0,0,1,1).data).slice(0,3);
                return rgb.map(x => x/255).map(x => x <= .04045 ? x/12.92 : ((x+.055)/1.055)**2.4)
                  .reduce((v,x,i) => v + x*[.2126,.7152,.0722][i], .05);
            };
            const style = getComputedStyle(row);
            const layers = [getComputedStyle(row.closest('.scroll')).backgroundColor, style.backgroundColor];
            const overlay = style.backgroundImage.match(/(?:color|rgba?)\([^)]+\)/);
            if (overlay) layers.push(overlay[0]);
            return Object.fromEntries(selectors.map(selector => {
                const s = getComputedStyle(row.querySelector(selector));
                const back = L([...layers, s.backgroundColor]), ink = L([s.color]);
                return [selector, Math.max(back,ink)/Math.min(back,ink)];
            }));
        }""", selectors)
        assert min(contrast.values()) >= 4.5, contrast
    page.emulate_media(forced_colors="active")
    page.keyboard.press("ArrowDown")
    _assert_cell(page, 2, "MGMT_IP")
    assert page.locator("#swRows .selected").evaluate("r => getComputedStyle(r).outlineStyle") == "solid"
    assert page.problems == []


def test_keyboard_view_entry_announces_heading_with_focus_visible(page):
    page.focus("#railBuild")
    page.keyboard.press("Tab")
    page.keyboard.press("Enter")
    assert page.get_attribute("#railSwitches", "aria-current") == "page"
    assert page.locator("h1:focus-visible").inner_text() == "Switches"
    assert ev(page, """() => {
        const s = getComputedStyle(document.activeElement);
        return s.outlineStyle === 'solid' && parseFloat(s.outlineWidth) >= 2;
    }""")
    assert page.problems == []


def test_reopen_same_ids_clears_the_old_view_and_column_choices(page):
    _rows(page)
    payload = ev(page, "() => JSON.stringify(projectPayload())")
    page.click("#waColumns summary")
    page.uncheck("#waColumns input[value=SITE]")
    assert page.is_hidden("#swHead .c-SITE")
    page.locator("#swRows input[data-key=MGMT_IP]").nth(27).focus()
    _assert_cell(page, 28, "MGMT_IP")
    assert ev(page, "() => JSON.stringify(projectPayload())") == payload
    page.set_input_files("#projectInput", {"name": "same.json", "mimeType": "application/json", "buffer": payload.encode()})
    page.wait_for_function("() => !busy && currentView === 'build'")
    assert ev(page, "() => scrollY") == 0
    page.click("#railSwitches")
    assert ev(page, "() => [scrollY, swSelectedId, document.activeElement.id]") == [0, None, "viewTitle"]
    assert page.is_visible("#swHead .c-SITE") and page.is_checked("#waColumns input[value=SITE]")
    assert page.problems == []


def test_practice_checks_still_link_to_the_input_port_preview_and_policy(page):
    heading = "Configuration checks · 0 errors · 1 note to review"
    assert page.inner_text("#checks .notice-head") == heading
    page.fill("#value_MGMT_IP", "192.0.2.0")
    page.locator("#checks .finding-link", has_text="MGMT_IP").first.click()
    assert page.locator("#value_MGMT_IP.flash:focus").count() == 1
    page.fill("#value_MGMT_IP", "192.0.2.10")
    port = ev(page, """() => {
        const p = current().ports[1];
        Object.assign(p, {role: 'access', vlan: '5000'});
        renderAll();
        return p.name;
    }""")
    page.locator("#checks .finding-link", has_text="access VLAN").first.focus()
    page.keyboard.press("Enter")
    assert page.locator("#ports [data-attr=vlan]:focus").get_attribute("data-port") == port
    template = ev(page, r"""() => {
        const r = current(), original = r.template;
        r.ports[1].vlan = '10';
        r.template = '! café note\n' + original;
        renderAll();
        return original;
    }""")
    page.locator("#checks .finding-link", has_text="column").first.click()
    assert ev(page, "() => [document.activeElement.id, getSelection().toString()]") == ["preview", "! café note"]
    ev(page, "t => {current().template = t; renderAll()}", template)
    assert page.inner_text("#checks .notice-head") == heading
    ev(page, "() => {teamPolicies = ['forbid ^hostname ']; renderPreview()}")
    page.locator("#checks .finding-link", has_text="forbidden pattern").first.click()
    assert page.locator("#teamHintsPanel[open] #teamPoliciesEditor:focus").count() == 1
    ev(page, "() => {teamPolicies = []; showView('build')}")
    _rows(page, 2)
    page.locator("#swRows input[data-key=HOSTNAME]").nth(1).fill("IE3100-DEMO-01")
    page.locator("#swChecks .finding-link", has_text="duplicate HOSTNAME").first.click()
    _assert_cell(page, 2, "HOSTNAME")
    ev(page, """p => {
        const row = current().switches[1];
        row.values.HOSTNAME = 'IE3100-DEMO-02';
        row.ports = {[p]: {vlan: '5000'}};
        renderSwitches();
    }""", port)
    page.locator("#swChecks .finding-link", has_text=port).first.click()
    assert page.locator("dialog[open] [data-attr=vlan]:focus").get_attribute("data-port") == port
    click_dialog(page, "Done")
    assert page.problems == []


def test_real_recipe_still_reports_missing_baseline_and_export_ready(page):
    ev(page, """() => {
        const r = current();
        r.example = false;
        r.template = r.template.replace(CONFIG.EXAMPLE_HEADER_LINE, '! Synthetic configuration');
        renderAll();
    }""")
    assert page.text_content("#checks .notice-head") == "Export blocked · no firmware baseline"
    assert page.is_disabled("#downloadCard")
    ev(page, """() => {
        baseline = {model: current().model, version: 'test', files: [{path: 'a.bin', blob: new Blob(['x'])}]};
        renderAll();
    }""")
    assert page.inner_text("#checks .notice-head") == "Checks passed · 1 note to review"
    assert page.locator("#checks .notice-sub, #checks .notice-gate").count() == 0
    assert page.is_visible("#exportWhy.gate-ok") and page.is_enabled("#downloadCard")
    assert page.problems == []


def test_dismissed_guidance_is_still_available_on_demand(page):
    page.click("#dismissOnboarding")
    assert page.is_hidden("#onboarding")
    page.click(".wa-about summary")
    page.click("#waShowGuide")
    assert page.is_visible("#waSample")
    assert page.locator("#onboarding summary:focus").count() == 1
    assert ev(page, "() => recipes.length") == 4
    assert page.problems == []


def test_custom_columns_without_a_hostname_and_keyboard_actions(page):
    _size(page, 320, 680)
    ev(page, r"""() => {
        const r = current();
        r.switches = countedUpRows(r, [], 5).rows;
        r.template = '! {{ZONE_ID}}\n! {{RACK_ID}}\nend\n';
        r.values.ZONE_ID = 'Z013';
        r.values.RACK_ID = 'R7';
        renderAll();
        showView('switches');
    }""")
    page.click("#waColumns summary")
    assert page.is_disabled("#waColumns input[value=ZONE_ID]")
    page.uncheck("#waColumns input[value=RACK_ID]")
    page.locator("#swRows input[data-key=ZONE_ID]").first.focus()
    page.keyboard.press("ArrowDown")
    _assert_cell(page, 2, "ZONE_ID")
    for button in ("sw-ports", "sw-more"):
        page.keyboard.press("Tab")
        _settle(page)
        assert page.locator(f"#swRows .selected .{button}:focus").evaluate("""node => {
            const b = node.getBoundingClientRect();
            return document.elementFromPoint(b.x + b.width/2, b.y + b.height/2) === node;
        }""")
    assert page.problems == []


@pytest.mark.parametrize("width,height", [(375, 667), (390, 844)])
def test_practice_grid_keeps_context_and_previous_toolbar_in_reach(page, width, height):
    _size(page, width, height)
    page.click("#onboarding summary")
    page.click("#waSample")
    _settle(page)
    _assert_cell(page, 2, "MGMT_IP")
    assert ev(page, """() => {
        const rail = $('rail').parentElement.getBoundingClientRect();
        const head = $('swHead').getBoundingClientRect();
        return head.top >= rail.bottom && head.bottom < document.activeElement.getBoundingClientRect().top;
    }""")
    reached = set()
    # Search and the CSV options can be above the visible portion of the page.
    # Walk back from the selected cell and check the actual hit targets.
    for _ in range(30):
        page.keyboard.press("Shift+Tab")
        _settle(page)
        focus = ev(page, """() => {
            const t = document.activeElement, r = t.getBoundingClientRect();
            const x = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
            return {id:t.id, width:r.width, height:r.height, hit:t === x || t.contains(x)};
        }""")
        if focus["id"] in {"swSearch", "swOptions"}:
            assert focus["hit"] and min(focus["width"], focus["height"]) >= 24, focus
            reached.add(focus["id"])
        if len(reached) == 2:
            break
    assert reached == {"swSearch", "swOptions"}
    assert page.problems == []
