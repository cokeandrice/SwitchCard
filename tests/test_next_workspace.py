"""Project guardrails and per-recipe custom inputs."""
import json
import pytest
from helpers import ev, click_dialog
from test_next_cards import setup_cards


def policy_text(page, raw):
    ev(page, """raw=>{const t=$('teamPoliciesEditor');t.value=raw;t.dispatchEvent(new Event('input',{bubbles:true}));}""", raw)


def test_policy_draft_caps_and_no_lost_rules(page):
    setup_cards(page)
    ev(page,"()=>{showView('manage');$('teamHintsPanel').open=true}")
    good='\n'.join('require ^hostname  # line '+str(i) for i in range(1,51))
    policy_text(page,good)
    assert page.is_enabled('#applyTeamPolicies')
    page.click('#applyTeamPolicies')
    assert ev(page,"()=>teamPolicies.length")==50
    more=good+'\nrequire ^unmet'
    policy_text(page,more)
    assert page.is_disabled('#applyTeamPolicies')
    assert '51' in page.inner_text('#policyStatus')
    assert page.is_disabled('#downloadConfig')
    assert ev(page,"()=>blockers(current(),null,{textOnly:true}).length")>0
    assert ev(page,"()=>teamPolicies.length")==50
    payload=ev(page,"()=>JSON.parse(JSON.stringify(project()))")
    assert payload['policyDraft']==more
    ev(page,"""async p=>{await acceptProject(validateProject(p),null);showView('manage');}""",payload)
    assert page.input_value('#teamPoliciesEditor')==more
    assert page.is_disabled('#downloadConfig')
    policy_text(page,'require ^hostname  # '+('a'*280))
    assert page.is_disabled('#applyTeamPolicies')
    policy_text(page,'require ^hostname  # '+('a'*279))
    assert page.is_enabled('#applyTeamPolicies')
    policy_text(page,'require ^unmet')
    page.click('#applyTeamPolicies')
    assert page.is_disabled('#downloadConfig')
    assert ev(page,"()=>teamPolicies")==['require ^unmet']
    assert 'unmet' in page.inner_text('#checks')


def test_oversized_policy_in_project_refused(page):
    result=ev(page, """()=>[Array(51).fill('require ^hostname'),['require '+'a'.repeat(300)],['require a\\nforbid b']].map(rules=>{
      const obj=structuredClone(projectPayload());obj.teamPolicies=rules;
      try{validateProject(obj);return 'accepted'}catch(e){return e.message}
    })""")
    assert all('policy' in msg.lower() for msg in result)


def test_stanza_rules_and_preview(page):
    setup_cards(page,2)
    got=ev(page, r"""()=>{
      const txt='interface Gi1/1\r\n description Core\r\n!\r\ninterface Gi1/2\r\n no shutdown\r\n!\r\n';
      return [policyViolations(txt,['require-each description']),policyViolations(txt,['forbid-each Core']),policyViolations('hostname X',['require-each description'])];
    }""")
    assert 'Gi1/2' in got[0][0] and 'Gi1/1' in got[1][0] and got[2]
    ev(page,"()=>{showView('manage');$('teamHintsPanel').open=true}")
    policy_text(page,'require ^hostname\nforbid ^hostname')
    page.click('#previewPolicies')
    assert 'IE3100-DEMO-02' in page.inner_text('dialog[open]')
    page.keyboard.press('Escape')
    assert ev(page,'()=>teamPolicies')==[]
    page.click('#discardPolicies')
    assert page.input_value('#teamPoliciesEditor')==''


def test_one_off_has_separate_defaults_and_undo(page):
    setup_cards(page,3)
    ev(page,"()=>{showView('build');current().switches[1].values.SITE='Protected';renderAll()}")
    before=ev(page,"()=>checkSwitchRows(current(),current().switches).rows.map(x=>x.sha256)")
    page.click('#newSwitch')
    click_dialog(page,'Start one-off')
    assert ev(page,"()=>current().switches.length")==0
    assert page.input_value('#value_HOSTNAME')==''
    assert before==ev(page,"()=>checkSwitchRows(recipes[0],recipes[0].switches).rows.map(x=>x.sha256)")
    page.select_option('#recipe',index=0)
    page.click('#editDefaults')
    page.fill('#default_SITE','New site')
    assert '2' in page.inner_text('#defaultImpact')
    assert '1' in page.inner_text('#defaultImpact')
    click_dialog(page,'Apply defaults')
    assert ev(page,'()=>checkSwitchRows(current(),current().switches).rows.map(x=>x.values.SITE)')==['New site','Protected','New site']
    page.click('#undoDefaults')
    assert before==ev(page,"()=>checkSwitchRows(current(),current().switches).rows.map(x=>x.sha256)")


def test_clone_requires_deliberate_choice(page):
    setup_cards(page,3)
    page.click('#railManage')
    page.click('#duplicate')
    click_dialog(page,'Recipe only')
    assert ev(page,'()=>current().switches.length')==0
    assert ev(page,'()=>recipes[0].switches.length')==3


def test_field_constraints_survive_project_and_fleet(page):
    setup_cards(page,2)
    ev(page,"""()=>{const r=current(); r.template+='\\n! zone {{ZONE}}';
      r.values.ZONE='East';r.switches[1].values.ZONE='West';renderAll();showView('manage');}""")
    page.click('#fieldSettings')
    page.select_option('#fieldKey','ZONE')
    page.fill('#fieldTitle','Assembly cell')
    page.select_option('#fieldType','choice')
    page.fill('#fieldOptions','East\nNorth')
    click_dialog(page,'Save field')
    assert 'Assembly cell' in page.locator('label[for=value_ZONE]').text_content()
    assert ev(page,"()=>checkSwitchRows(current(),current().switches).rows[1].errors.some(s=>s.includes('ZONE'))")
    assert ev(page,"()=>validateProject(structuredClone(projectPayload())).recipes[0].fieldSpecs.ZONE.title")=='Assembly cell'
    ev(page,"()=>{current().switches[1].values.ZONE='North';updateRail()}")
    assert not ev(page,"()=>checkSwitchRows(current(),current().switches).rows[1].errors.length")
    ev(page,"()=>{current().fieldSpecs.ZONE.type='ip';}")
    assert ev(page,"()=>generate(current()).errors.some(s=>s.includes('IPv4'))")
