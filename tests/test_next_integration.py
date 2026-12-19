"""Interactions across recipe, fleet, storage and export subsystems."""
from helpers import ev, click_dialog
from test_next_cards import setup_cards


def test_custom_role_address_roundtrip_and_grid(page):
    setup_cards(page,2)
    data=ev(page,r"""()=>{
      const r=current(), name=r.interfaces[0];
      r.roles.trunk='interface {{ INTERFACE }}\n ip address {{ PORT_IP }} {{ PORT_MASK }}\n description {{ ZONE }}\n!';
      r.fieldSpecs={ZONE:{title:'Zone',type:'choice',options:['East','West'],scope:'row',example:'',sensitive:false}};
      r.values.ZONE='West';
      r.ports[0].ip='198.51.100.10';r.ports[0].mask='255.255.255.0';
      const [a,b]=r.switches;
      a.values.ZONE='East';a.ports[name]={role:'trunk',ip:'198.51.100.20'};
      b.ports[name]={ip:'198.51.100.20'};
      renderAll();showView('switches');
      const cols=checkSwitchRows(r,r.switches), s=cols.rows;
      const parsed=switchRowsFromCsv(r,switchRowsToCsv(r,r.switches).text);
      const schedule=portSchedulePlan(r,'HOSTNAME,INTERFACE,ROLE,IP,MASK\n'+s[0].host+',Gi1/1,trunk,198.51.100.11,255.255.255.0');
      return [s[0].errors,s[0].text,s[1].errors,cols.warnings,parsed.errors,schedule.errors,portTableCsv(r),name];
    }""")
    assert not data[0] and "ip address 198.51.100.20 255.255.255.0" in data[1]
    assert any('ZONE' in e for e in data[2])
    assert any('198.51.100.20' in w for w in data[3])
    assert not data[4] and not data[5]
    assert "198.51.100.10" in data[6]
    page.locator('#swRows button.sw-ports').first.click()
    field=page.locator(f'dialog [data-port="{data[7]}"][data-attr=ip]')
    assert field.is_editable()
    field.fill("198.51.100.21")
    click_dialog(page,'Done')
    assert ev(page,"()=>checkSwitchRows(current()).warnings")==[]
    assert not page.problems


def test_scope_reset_optional_metadata_and_validation(page):
    setup_cards(page,2)
    result=ev(page,r"""()=>{
      const r=current();
      r.template+='\n! {{AREA}} / {{CELL}}';
      r.fieldSpecs={AREA:{title:'Area',example:'',type:'text',options:[],sensitive:false,scope:'site'},
        CELL:{title:'Cell',example:'',type:'integer',options:[],sensitive:true,scope:'device'}};
      r.values.AREA='Shared';r.values.CELL='765';
      r.switches[0].values.CELL='766';renderAll();showView("switches");
      const copy=structuredClone(r);clearDeviceDefaults(copy);
      return [copy.values.AREA,copy.values.CELL,validateProject(structuredClone(projectPayload())).recipes[0].fieldSpecs.CELL.type,
        ['HOSTNAME','MGMT_IP','PORTS','constructor','__proto__'].map(k=>{
          const p=structuredClone(projectPayload());
          p.recipes[0].fieldSpecs=Object.fromEntries([[k,r.fieldSpecs.CELL]]);
          try{validateProject(p);return false}catch{return true}
        })];
    }""")
    assert result==['Shared','','integer',[True]*5]
    assert page.get_attribute('#value_CELL','type')=='password'
    x=page.locator('#swRows input[data-key=CELL]').first
    assert x.get_attribute('type')=='password'
    assert x.get_attribute('placeholder')!='765'
    assert x.get_attribute('title')!='766'


def test_trace_trunk_options_does_not_shift_following_sources(page):
    result=ev(page,"""()=>{
      const r=current();Object.assign(r.ports[0],{nativeVlan:'10',allowedVlans:'10,20'});
      const g=generate(r,{trace:true}),lines=g.text.split('\\r\\n');
      const src=(prefix)=>g.sourceMap[lines.findIndex(l=>l.startsWith(prefix))];
      return [g.errors,src(' switchport trunk native'),src(' switchport trunk allowed'),src('interface '+r.ports[1].name),r.ports[1].name];
    }""")
    assert result[0]==[]
    for refs in result[1:3]:
        assert any(r.get('attr')=='trunkSettings' for r in refs)
    assert any(r.get('name')==result[4] for r in result[3])


def test_defaults_preview_cancel_does_not_modify_fleet(page):
    setup_cards(page,3)
    before=ev(page,"()=>{showView('build');return JSON.stringify(project())}")
    page.click('#editDefaults')
    page.fill('#default_SITE','Another location')
    page.locator('.scope-changes summary').first.click()
    assert 'Another location' in page.locator('dialog pre').first.text_content()
    assert 'undefined' not in page.locator('dialog pre').first.text_content()
    click_dialog(page,'Cancel')
    assert before==ev(page,"()=>JSON.stringify(project())")
    page.click('#newSwitch')
    click_dialog(page,'Preview reset')
    click_dialog(page,'Cancel')
    assert before==ev(page,"()=>JSON.stringify(project())")
