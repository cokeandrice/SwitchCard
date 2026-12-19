"""Contract tests for distinct text, media-request and read-back evidence."""
import io
import zipfile
import hashlib
import csv

from helpers import ev, click_dialog


def setup_cards(page, count=3):
    ev(page, """async n => {
      const r=current();
      r.example=false;
      r.template='! Local test only\\n'+r.template.split('\\n').slice(1).join('\\n');
      r.switches=countedUpRows(r,[],n).rows;
      window.setMedia=async (v,old='old')=>{
        const files=[{path:'image.bin',blob:new Blob([v])},{path:'editcontent.txt',blob:new Blob([old])}];
        baseline={model:r.model,version:'Lab',files,fingerprint:await fingerprintFiles(files)};
        renderBaseline(); renderPreview(); updateRail();
      };
      await setMedia('a'); renderAll(); showView('cards');
    }""", count)


def send(page, selector):
    page.locator(selector).first.click()
    dlg = page.locator('dialog.dlg-write[open]')
    dlg.locator('input[type=checkbox]').check()
    with page.expect_download() as pending:
        dlg.locator('.dialog-actions .primary').click()
    page.wait_for_function('()=>!busy')
    return pending.value.path().read_bytes()


def test_text_is_never_a_card_or_a_confirmation(page):
    setup_cards(page)
    out = send(page, '#cdText')
    assert len(zipfile.ZipFile(io.BytesIO(out)).namelist()) == 4
    assert page.inner_text('#cdChanged').endswith('(3)')
    assert page.is_enabled('#cdChanged')
    assert '0 of 3 verified' in page.inner_text('#chipCards')
    assert ev(page, '()=>Object.keys(current().exportStates).length') == 3
    assert 'Text matches' in page.inner_text('#cdRows')
    assert 'up to date' not in page.inner_text('#cdSummary')
    page.evaluate("()=>setMedia('b')")
    assert page.inner_text('#cdChanged').endswith('(3)')


def test_media_only_change_and_crc_verification(page):
    setup_cards(page, 2)
    raw = send(page, '.cd-card')
    assert 'Requested' in page.inner_text('#cdRows')
    assert page.inner_text('#cdRetry').endswith('(1)')
    assert page.inner_text('#cdChanged').endswith('(1)')
    page.evaluate("()=>setMedia('a','totally different old root config')")
    assert page.inner_text('#cdChanged').endswith('(1)')
    page.set_input_files('#verifyZips', {'name':'sample.zip','mimeType':'application/zip','buffer':raw})
    page.wait_for_function('()=>!busy')
    assert '1 of 2 verified' in page.inner_text('#chipCards')
    assert 'Verified ZIP' in page.inner_text('#cdRows')
    assert '1 matched' in page.inner_text('#verificationResult')
    page.evaluate("()=>setMedia('b')")
    assert page.inner_text('#cdChanged').endswith('(2)')
    assert '0 of 2 verified' in page.inner_text('#chipCards')
    page.set_input_files('#verifyZips', {'name':'old.zip','mimeType':'application/zip','buffer':raw})
    page.wait_for_function('()=>!busy')
    assert '0 matched' in page.inner_text('#verificationResult')
    assert 'baseline' in page.inner_text('#verificationResult').lower()
    page.evaluate("()=>setMedia('a')")
    bad = bytearray(raw)
    bad[bad.index(b'Local test only')] ^= 1
    page.set_input_files('#verifyZips', {'name':'bad.zip','mimeType':'application/zip','buffer':bytes(bad)})
    page.wait_for_function('()=>!busy')
    assert 'Integrity check failed' in page.inner_text('#verificationResult')


def test_batch_manifest_and_retry_after_denial(page):
    setup_cards(page, 2)
    client = page.context.new_cdp_session(page)
    client.send('Page.setDownloadBehavior', {'behavior':'deny'})
    denied = []
    page.on('download', lambda d: denied.append(d))
    page.click('#cdAll')
    page.check('dialog[open] input[type=checkbox]')
    page.click('dialog[open] .dialog-actions .primary')
    page.wait_for_function('()=>!busy')
    page.wait_for_timeout(150)
    assert len(denied) == 3 and all(d.failure() for d in denied)
    assert page.is_enabled('#cdRetry') and page.inner_text('#cdRetry').endswith('(2)')
    assert '0 of 2 verified' in page.inner_text('#chipCards')
    assert 'requested' in page.inner_text('#status').lower()
    assert 'finished' not in page.inner_text('#status').lower()


def test_extracted_folder_and_job_identity(page, tmp_path):
    setup_cards(page, 2)
    raw = send(page, '.cd-card')
    root = tmp_path / 'root'
    root.mkdir()
    with zipfile.ZipFile(io.BytesIO(raw)) as z:
        for name in ['editcontent.txt','image.bin']:
            (root / name).write_bytes(z.read(name))
    page.set_input_files('#verifyFolder', root)
    page.wait_for_function('()=>!busy')
    assert 'Verified folder' in page.inner_text('#cdRows')
    project = ev(page,'()=>JSON.parse(JSON.stringify(project()))')
    assert project['version'] == 6
    assert '1 of 2 verified' in page.inner_text('#chipCards')
    ev(page, """()=>{const r=current(); r.switches.reverse();updateRail()}""")
    assert 'Verified folder' in page.locator('#cdRows tr').nth(1).inner_text()
    ev(page, """()=>{const r=current();r.switches[1].id=newSwitchId();updateRail()}""")
    assert '0 of 2 verified' in page.inner_text('#chipCards')
    ev(page, """p=>{const r=validateProject(p).recipes.find(x=>x.id===active);Object.assign(current(),r);updateRail()}""", project)
    assert '1 of 2 verified' in page.inner_text('#chipCards')


def test_download_batch_size_review_and_manifest(page):
    setup_cards(page)
    downloads = []
    page.on('download',lambda d: downloads.append(d))
    page.select_option('#cdBatchSize','1')
    page.click('#cdBatch')
    assert 'each of 1 switch' in page.inner_text('dialog[open]')
    page.check('dialog[open] input[type=checkbox]')
    page.click('dialog[open] .dialog-actions .primary')
    page.wait_for_function('()=>!busy')
    page.wait_for_timeout(150)
    assert len(downloads)==2
    z=zipfile.ZipFile(io.BytesIO(downloads[0].path().read_bytes()))
    manifest = list(csv.DictReader(io.StringIO(downloads[1].path().read_text(encoding='utf8')),delimiter='\t'))
    assert len(manifest)==1
    row=manifest[0]
    assert row['editcontent_sha256']==hashlib.sha256(z.read('editcontent.txt')).hexdigest()
    assert row['baseline_sha256']==ev(page,'()=>mediaDigest(baseline)')
    assert row['job_id'] and row['release'] and row['artifact']=='sd-zip'
    assert page.inner_text('#cdChanged').endswith('(2)')
    assert page.inner_text('#cdRetry').endswith('(1)')


def test_invalid_rows_gate_exact_actions(page):
    setup_cards(page)
    ev(page,"()=>{current().switches[2].values.MGMT_IP='bad';updateRail()}")
    for name in ('#cdAll','#cdText','#cdChanged'):
        assert page.is_disabled(name)
        assert '3' in page.get_attribute(name,'title')
    assert page.locator('.cd-card').first.is_enabled()
    page.fill('#cdSearch','bad')
    assert page.locator('#cdRows tr:visible').count()==1
    assert page.is_disabled('#cdAll')
