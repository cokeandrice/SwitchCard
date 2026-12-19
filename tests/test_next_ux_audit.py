"""Offline cross-view scenarios from the interactive keyboard and workflow review."""
import pytest

from helpers import ev


def test_known_good_proposal_survives_navigation_and_needs_explicit_staging(page):
    page.click("#railManage")
    page.click("#recipeWide")
    page.click("#rwOpenAssistant")
    before = page.input_value("#template")
    page.fill("#rwOriginal", "hostname SHOP-A\n!")
    page.locator("#rwOriginal").evaluate("t => t.setSelectionRange(9, 15)")
    page.fill("#rwLiteralKey", "HOSTNAME")
    page.click("#rwReplace")
    assert "hostname {{HOSTNAME}}" in page.text_content("#rwCandidate")
    page.click("#railManage")
    assert page.input_value("#rwOriginal") == "hostname SHOP-A\n!"
    page.click("#applyRecipe")
    assert ev(page, "() => current().template") == before
    assert page.is_visible("#rwRoundTrip")
    assert page.input_value("#rwOriginal") == "hostname SHOP-A\n!"
    assert "Replace draft template" in page.inner_text("#status")
    if page.is_visible("#rwReviewed"):
        page.check("#rwReviewed")
    page.click("#rwUse")
    assert page.input_value("#template") == "hostname {{HOSTNAME}}\n!"
    page.click("#applyRecipe")
    page.wait_for_function("() => current().template.includes('hostname {{HOSTNAME}}') && !editorPending")
    assert ev(page, "() => current().template.trim()") == "hostname {{HOSTNAME}}\n!"
    assert not page.input_value("#rwOriginal")


def test_row_fields_are_explicit_in_all_preview_and_export_paths(page):
    data = ev(page, r"""() => {
        const r = current(); r.template += '\n! Zone {{ZONE}}\n';
        r.fieldSpecs = {ZONE:{title:'Plant zone',type:'choice',options:['North','South'],scope:'row',example:'',sensitive:false}};
        r.values.ZONE = 'North';
        const rows = r.switches = countedUpRows(r, [], 2).rows;
        rows[0].values.ZONE = 'South';
        renderAll(); showView('build');
        const scope = document.querySelector('label[for="value_ZONE"] .scope-count').textContent;
        const checked = checkSwitchRows(r).rows;
        const snapshot = switchSnapshotCsv(r);
        const parsed = switchRowsFromCsv(r, snapshot.text);
        const after = checkSwitchRows(r, parsed.rows).rows;
        return [checked.map(x=>x.text.includes('Zone North')), checked[1].inherited, scope,
            parsed.rows.map(row => row.values.ZONE || ''), after.map(x => x.errors),
            after[1].findings.filter(x=>x.level==='error').map(x=>x.owner),
            inheritedCellsSummary(parsed,r).filter(s=>s.includes('ZONE'))];
    }""")
    assert data[0] == [False, False] and "ZONE" not in data[1]
    assert "per switch" in data[2].lower()
    assert data[3] == ["South", ""]
    assert data[4][0] == [] and len(data[4][1]) == 1 and "ZONE" in data[4][1][0]
    assert data[5] == ["switch"] and not data[6]


def test_renamed_custom_field_reaches_grid_and_picker(page):
    data = ev(page, r"""() => {
        const r = current(); r.template += '\n! Zone {{ZONE}}\n';
        r.fieldSpecs = {ZONE:{title:'Plant zone',type:'text',scope:'row',example:'',sensitive:false}};
        r.switches=countedUpRows(r, [], 2).rows;
        renderAll(); showView('switches');
        const read = () => [$('swHead').querySelector('[data-key=ZONE]').textContent,
            document.querySelector('input[type=checkbox][value=ZONE]').closest('label').textContent,
            $('swRows').querySelector('input[data-key=ZONE]').getAttribute('aria-label')];
        const first = read();
        showView('manage'); r.fieldSpecs.ZONE.title='Rack ID'; renderAll(); showView('switches');
        return [first, read()];
    }""")
    assert all("Plant zone" in t for t in data[0])
    assert all("Rack ID" in t and "Plant zone" not in t for t in data[1])


def test_inactive_sections_cannot_receive_keyboard_actions(page):
    ev(page, """() => {
        const r = current(); r.switches = countedUpRows(r, [], 3).rows;
        showView('switches'); selectSwitch(r.switches[1].id);
    }""")
    for view in ("Cards", "Manage", "Build", "Switches", "Cards"):
        page.click("#rail" + view)
        for action in ("Tab", "Shift+Tab", "Tab"):
            page.keyboard.press(action)
            assert ev(page, """() => Object.entries(VIEW_SECTIONS).every(([v, id]) => v === currentView
                ? !$(id).inert : $(id).inert && !$(id).contains(document.activeElement))""")
    assert ev(page, "() => current().switches.length") == 3


def test_keyboard_chips_are_visible_above_sticky_actions(page):
    page.set_viewport_size({"width": 1280, "height": 720})
    page.click("#railManage")
    page.focus("#templateChips button:first-of-type")
    for i in range(10):
        if i:
            page.keyboard.press("Tab")
        page.evaluate("() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
        assert ev(page, """() => {
            const box = document.activeElement.getBoundingClientRect();
            return document.activeElement.matches('.template-chip') &&
                box.top >= 0 && box.bottom <= document.querySelector('.ed-apply').getBoundingClientRect().top &&
                document.elementFromPoint(box.x + box.width / 2, box.y + box.height / 2) === document.activeElement;
        }""")
    page.keyboard.press("Enter")
    page.wait_for_function("""() => document.activeElement === $('template') &&
        $('template').getBoundingClientRect().top < document.querySelector('.ed-apply').getBoundingClientRect().top""")


@pytest.mark.parametrize("width", [390, 1024, 1366])
def test_cards_fit_their_columns_on_narrow_screens(page, width):
    page.set_viewport_size({"width": width, "height": 800})
    ev(page, """() => {const r = current(); r.switches = countedUpRows(r, [], 3).rows; showView('cards');}""")
    page.wait_for_selector("#cdRows button.cd-card")
    metrics = ev(page, """() => {
        const table=$('cdTable'), scroller=table.closest('.scroll');
        scroller.scrollLeft = scroller.scrollWidth;
        const cells = table.querySelectorAll('thead th, td.cd-files, td.cd-last, td:last-child');
        return [...cells].filter(c => c.scrollWidth > c.clientWidth + 1)
            .map(c=>[c.textContent.slice(0,30),c.scrollWidth,c.clientWidth]);
    }""")
    assert metrics == []
    assert ev(page, "() => document.documentElement.scrollWidth <= window.innerWidth")


@pytest.mark.parametrize("role", ["trunk", "access"])
def test_round_trip_through_other_roles_restores_temporary_port_settings(page, role):
    before = ev(page, """role => {
        const r=current(), first=r.interfaces[0];
        if (role === 'access') r.roles.access += '\\n description {{PORT_IP}} {{PORT_MASK}}';
        r.switches=countedUpRows(r, [], 1).rows;
        const row=r.switches[0];
        row.ports[first]=role==='trunk' ?
          {role,description:'Lab link',nativeVlan:'77',allowedVlans:'77,100,200-202'} :
          {role,description:'Lab link',vlan:'50',ip:'198.51.100.227',mask:'255.255.255.240'};
        showView('switches');
        return structuredClone(row.ports);
    }""", role)
    page.locator("#swRows .sw-ports").first.click()
    pick = page.locator("dialog[open] select[data-attr=role]").first
    pick.focus()
    page.keyboard.press("ArrowDown" if role == "access" else "ArrowUp")
    assert "Done drops settings" in page.inner_text("dialog[open] .sc-port-own-count")
    page.keyboard.press("ArrowUp" if role == "access" else "ArrowDown")
    assert pick.input_value() == role
    assert "Done drops" not in page.inner_text("dialog[open] .sc-port-own-count")
    page.get_by_role("button", name="Done", exact=True).click()
    assert ev(page, "() => current().switches[0].ports") == before
    page.locator("#swRows .sw-ports").first.click()
    pick.select_option("unused")
    page.get_by_role("button", name="Done", exact=True).click()
    after = next(iter(ev(page, "() => current().switches[0].ports").values()))
    assert not {"ip", "mask", "nativeVlan", "allowedVlans"}.intersection(after)
    assert after["description"] == "Lab link"


@pytest.mark.parametrize("width,height", [(320, 568), (375, 667), (1280, 720)])
def test_trunk_error_targets_its_input_and_footer_stays_visible(page, width, height):
    page.set_viewport_size({"width": width, "height": height})
    ev(page, """() => {
        const r=current(); r.switches=countedUpRows(r, [], 1).rows;
        r.switches[0].ports[r.interfaces[0]]={role:'trunk', nativeVlan:'88',allowedVlans:'88,100-0'};
        showView('switches');
    }""")
    page.click("#swNextIssue")
    page.wait_for_selector("dialog[open]")
    page.evaluate("() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
    assert ev(page, "() => document.activeElement.dataset.attr") == "allowedVlans"
    assert ev(page, """() => {
        const active = document.activeElement;
        const note = document.getElementById(active.getAttribute('aria-describedby'));
        return active.getAttribute('aria-invalid') === 'true' && !!note?.closest('dialog[open]') &&
               note.offsetWidth > 0 && note.innerText.includes('Allowed VLANs must');
    }""")
    active = page.locator('dialog[open] [data-attr="allowedVlans"]').first
    active.fill("88,100")
    assert active.get_attribute("aria-invalid") is None
    assert active.get_attribute("aria-describedby") is None
    assert "Allowed VLANs must" not in page.inner_text('dialog[open]')
    active.fill("88,100-0")
    assert active.get_attribute("aria-invalid") == "true"
    controls = page.locator("dialog[open] .dialog-actions button")
    assert controls.count() == 2
    for button in controls.all():
        rect = button.bounding_box()
        assert rect["y"] > 0 and rect["y"] + rect["height"] <= height
    page.keyboard.press("Escape")
    assert page.problems == []


@pytest.mark.parametrize("view", ["Switches", "Cards"])
def test_phone_jump_opens_visible_grid_target(page, view):
    page.set_viewport_size({"width": 360, "height": 720})
    ev(page, "() => {const r=current();r.switches=countedUpRows(r,[],3).rows;renderAll()}")
    page.click("#rail" + view)
    page.click("#waJumpRows")
    page.evaluate("() => new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r)))")
    assert ev(page, """() => {
        const active=document.activeElement, box=active.getBoundingClientRect();
        return !!active.closest('tr[data-row]') && box.y > 0 && box.bottom <= innerHeight &&
            document.elementFromPoint(box.x+box.width/2, box.y+box.height/2) === active;
    }""")
    if view == "Switches":
        assert ev(page, """() => document.activeElement === document.querySelector(
            '#swRows tr[data-row]:not([hidden]) td:not([hidden]) input[data-key]:not(:disabled)')""")
    if view == "Cards":
        assert page.is_disabled("#verifyZips") and page.is_disabled("#verifyFolder")
        assert "matching baseline" in page.inner_text("#verificationWhy")
        assert ev(page, """() => [...document.querySelectorAll('#cdRows .cd-status')].every(
            b => b.scrollWidth <= b.clientWidth+1 && b.getBoundingClientRect().right <= b.parentNode.getBoundingClientRect().right)""")
