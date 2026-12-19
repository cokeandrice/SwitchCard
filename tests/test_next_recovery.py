"""Browser autosave and package evidence on real file URLs, using synthetic work."""
import json

from helpers import ev, click_dialog, HTML
from test_next_cards import setup_cards


def test_conflict_preserves_both_tabs(page):
    page.fill('#value_SITE','First site')
    ev(page,'()=>autosave()')
    other=page.context.new_page()
    other.goto(HTML.as_uri())
    other.wait_for_function('()=>bootDone')
    assert other.input_value('#value_SITE')=='First site'
    other.fill('#value_SITE','Second site')
    ev(other,'()=>autosave()')
    page.wait_for_timeout(250)
    page.fill('#value_SITE','Unsent edits')
    ev(page,'()=>autosave()')
    latest=json.loads(ev(page,'()=>localStorage.getItem(AUTOSAVE_KEY)'))
    assert latest['project']['recipes'][0]['values']['SITE']=='Second site'
    assert page.is_visible('#storageNotice') and "paused" in page.inner_text('#autosaveHint').lower()
    with page.expect_download() as dl:
        page.click('#saveSessionCopy')
    fork=json.loads(dl.value.path().read_text(encoding='utf8'))
    assert fork['project']['recipes'][0]['values']['SITE']=='Unsent edits'
    assert ev(page,'raw=>parseWorkspaceFile(raw).p.recipes[0].values.SITE',fork)=='Unsent edits'
    other.close()
    page.click('#reloadSaved')
    click_dialog(page,'Reload browser copy')
    page.wait_for_function("()=>bootDone && current().values.SITE==='Second site'")
    assert not page.is_visible('#storageNotice')


def test_failed_autosave_read_never_replaces_existing_bytes(page):
    page.fill('#value_SITE','Earlier work')
    key,raw=ev(page,"()=>{autosave();return [AUTOSAVE_KEY,localStorage.getItem(AUTOSAVE_KEY)]}")
    page.add_init_script("""(() => {
      const read=Storage.prototype.getItem;
      let once=true;
      Storage.prototype.getItem=function(k){
        if(once && k===%s){once=false;throw new Error('Read unavailable')}
        return read.call(this,k)
      };
    })()""" % json.dumps(key))
    page.reload()
    page.wait_for_function("()=>bootDone")
    page.fill('#value_SITE','Unrelated')
    ev(page,"()=>autosave()")
    assert ev(page,"()=>localStorage.getItem(AUTOSAVE_KEY)")==raw
    assert ev(page,"()=>autosavePaused")
    assert page.is_visible('#storageNotice')


def test_session_only_and_out_of_band_change(page):
    page.fill('#value_SITE','Saved locally')
    old=ev(page,"()=>{autosave();return localStorage.getItem(AUTOSAVE_KEY)}")
    ev(page,'''()=>{$("sessionOnly").closest("details").open=true}''')
    page.check('#sessionOnly')
    page.fill('#value_SITE','Only here')
    ev(page,"()=>autosave()")
    assert ev(page,"()=>localStorage.getItem(AUTOSAVE_KEY)")==old
    assert 'Session' in page.text_content('#autosaveHint')
    page.uncheck('#sessionOnly')
    click_dialog(page,'Resume autosave')
    assert 'Only here' in ev(page,"()=>localStorage.getItem(AUTOSAVE_KEY)")
    ev(page,"raw=>{localStorage.setItem(AUTOSAVE_KEY,raw);autosave()}",old)
    assert ev(page,"()=>localStorage.getItem(AUTOSAVE_KEY)")==old
    assert page.is_visible('#storageNotice')


def test_legacy_autosave_is_a_copy(page):
    older=ev(page,"""()=>{const raw=autosavePayload();raw.project.version=5;
      raw.project.recipes[0].values.SITE="Older version";
      raw.release='0.8.0';localStorage.setItem('switchcard-autosave-v21',JSON.stringify(raw));
      return JSON.stringify(raw)}""")
    page.reload()
    click_dialog(page,'Restore it')
    page.wait_for_function("()=>bootDone")
    assert page.input_value('#value_SITE')=='Older version'
    page.fill('#value_SITE','New version')
    ev(page,'()=>autosave()')
    assert ev(page,"()=>localStorage.getItem('switchcard-autosave-v21')")==older
    assert 'New version' in ev(page,"()=>localStorage.getItem(AUTOSAVE_KEY)")


def test_package_fingerprint_must_be_consistent(page):
    setup_cards(page,1)
    p=ev(page,"()=>structuredClone(projectPayload())")
    for failure in ['shape','count','size','inventory','missing']:
        sample=json.loads(json.dumps(p))
        fp=sample['baseline']['fingerprint']
        if failure=='shape':
            fp['digest']='broken'
        elif failure=='count':
            fp['fileCount']=777
        elif failure=='size':
            fp['totalBytes']+=1
        elif failure=='inventory':
            fp['files'][0]['sha256']='a'*64
        else:
            del sample['baseline']['fingerprint']
        buf=bytes(ev(page,"""async p=>{
          const blob=await zip([{path:'_switchcard.json',blob:new Blob([JSON.stringify(p)])},
            {path:'baseline/image.bin',blob:new Blob(['a'])},
            {path:'baseline/editcontent.txt',blob:new Blob(['old'])}]);
          return Array.from(new Uint8Array(await blob.arrayBuffer()));
        }""",sample))
        ev(page,"()=>{dirty=false;current().values.SITE='Protected';$('status').hidden=true}")
        page.set_input_files('#packageInput',{'name':'test.zip','mimeType':'application/zip','buffer':buf})
        page.wait_for_function("()=>!busy && !$('status').hidden")
        assert 'fingerprint' in page.inner_text('#status').lower()
        assert ev(page,"()=>current().values.SITE")=='Protected'


def test_malformed_role_refused_before_migration(page):
    cause=ev(page,"""()=>{const p=structuredClone(projectPayload());p.recipes[0].roles.trunk=42;
      try{validateProject(p);return ''}catch(e){return e.message}}""")
    assert 'role' in cause.lower()
