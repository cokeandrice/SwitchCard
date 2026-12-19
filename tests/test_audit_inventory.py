"""Offline ZIP path and baseline inventory contracts, including v5 references."""
import hashlib
import io
import json
import zipfile

from helpers import ev
from test_next_cards import setup_cards


def test_reader_preserves_bom_for_path_rejection(page):
    # A separate writer keeps this a reader test even when SwitchCard refuses the name.
    setup_cards(page, 1)
    config = ev(page, """async () => {
        const files = [{path: 'é.bin', blob: new Blob(['a'])}];
        baseline = {...baseline, files, fingerprint: await fingerprintFiles(files)};
        renderCards();
        return cardRows(current())[0].x.text;
    }""")
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w", zipfile.ZIP_STORED) as archive:
        # Both names are UTF-8 flagged by Python's ZIP writer.
        archive.writestr("é.bin", b"a")
        archive.writestr("\ufeffeditcontent.txt", config.encode("ascii"))
    page.set_input_files("#verifyZips", {
        "name": "inventory.zip", "mimeType": "application/zip", "buffer": buf.getvalue()
    })
    page.wait_for_function("() => !busy")
    assert "0 matched" in page.inner_text("#verificationResult")
    assert not ev(page, "() => Object.values(current().cardJobs || {}).some(j => j.checked)")


def test_writer_refuses_invisible_and_lossy_names(page):
    accepted = ev(page, r"""async () => {
        const accepted = [];
        for (const bad of ['\uFEFF', '\u200b', '\u202E', '\x85', '\u00AD', '\u{E0061}',
                           '\uD800', '\uDC00', '\n', '\t']) {
            try {
                await zip([{path: 'folder/a' + bad + '.bin', blob: new Blob(['x'])}]);
                accepted.push(bad.codePointAt(0).toString(16));
            } catch (e) {
                if (!/path|filename|character/i.test(e.message)) throw e;
            }
        }
        return accepted;
    }""")
    assert not accepted, accepted


def test_lossless_unicode_and_exact_digest_survive_reordering(page):
    paths = ["é.bin", "e\u0301.bin", "北/ラック.bin", "Lab 🔌.bin"]
    result = ev(page, """async paths => {
        const files = paths.map(path => ({path, blob: new Blob(['x'])}));
        const restored = await unzip(await zip(files));
        const fp = await fingerprintFiles(restored);
        const ref = baselineRecord({model: 'IE3100', version: 'test', fingerprint: fp}).fingerprint;
        ref.files.reverse();
        return [restored.map(f => f.path), fp.digest, mediaDigest({fingerprint: fp}),
                consistentInventory(ref), compareFingerprints(ref, fp).same];
    }""", paths)
    rows = [[p, 1, hashlib.sha256(b"x").hexdigest()] for p in sorted(paths)]
    digest = hashlib.sha256(json.dumps(rows, ensure_ascii=False, separators=(",", ":")).encode()).hexdigest()
    assert result == [paths, digest, digest, True, True]


def test_case_only_rename_has_an_exact_diff_even_with_a_stale_digest(page):
    result = ev(page, """async () => {
        const fp = path => fingerprintFiles([{path, blob: new Blob(['x'])}]);
        const before = await fp('Image.bin'), after = await fp('image.bin');
        const stale = {...after, digest: before.digest};
        const cmp = compareFingerprints(before, after);
        return [before.digest !== after.digest, cmp.added, cmp.removed, cmp.same,
                consistentInventory(stale), compareFingerprints(before, stale).same];
    }""")
    assert result == [True, ["image.bin"], ["Image.bin"], False, False, False]


def _v5_reference():
    # Preserve the old writer's stored order. Do not re-sort it in the reader's locale.
    sha = hashlib.sha256(b"x").hexdigest()
    files = [{"path": path, "size": 1, "sha256": sha} for path in ("Ä.bin", "Z.bin")]
    old = f"ä.bin\n1\n{sha}\nz.bin\n1\n{sha}".encode()
    return {"fileCount": 2, "totalBytes": 2, "files": files, "digest": hashlib.sha256(old).hexdigest()}


def test_only_explicit_v5_can_upgrade_a_complete_legacy_inventory(page):
    got = ev(page, """async legacy => {
        const files = legacy.files.map(f => ({path: f.path, blob: new Blob(['x'])}));
        const actual = await fingerprintFiles(files);
        const renamed = await fingerprintFiles([{...files[0], path: 'ä.bin'}, files[1]]);
        const v5 = structuredClone(legacy), notes = [];
        const valid = consistentInventory(v5, 5, notes);
        const broken = structuredClone(legacy);
        broken.files[0].sha256 = '0'.repeat(64);
        return [valid, !!notes.length, compareFingerprints(v5, actual).same,
                compareFingerprints(v5, renamed).same, consistentInventory(legacy, 6),
                consistentInventory(broken, 5, [])];
    }""", _v5_reference())
    assert got == [True, True, True, False, False, False]


def test_unversioned_and_summary_only_legacy_references_require_review(page):
    got = ev(page, """async legacy => {
        const actual = await fingerprintFiles(legacy.files.map(f => ({path: f.path, blob: new Blob(['x'])})));
        if (!consistentInventory(legacy)) throw Error('Lost legacy inventory');
        const summary = {...legacy};
        delete summary.files;
        return [legacy, summary].map(ref => {
            const cmp = compareFingerprints(ref, actual);
            return [cmp.same, /manual|use as reference/i.test(cmp.summary)];
        });
    }""", _v5_reference())
    assert got == [[False, True], [False, True]]


def test_large_inventory_matches_only_a_complete_exact_summary(page):
    got = ev(page, """async () => {
        const files = Array.from({length: CONFIG.MAX_FINGERPRINT_FILES + 1},
            (_, i) => ({path: 'Lab/' + i + '.bin', blob: new Blob(['x'])}));
        const actual = await fingerprintFiles(files);
        const ref = baselineRecord({model: 'IE3100', version: 'Lab', fingerprint: actual}).fingerprint;
        const renamed = actual.files.slice();
        renamed[0] = {...renamed[0], path: renamed[0].path.toLowerCase()};
        const missing = {...ref};
        delete missing.digest;
        return [!ref.files, consistentInventory(ref), compareFingerprints(ref, actual).same,
                compareFingerprints(ref, {...ref, digest: fingerprintDigest(renamed)}).same,
                consistentInventory(missing), compareFingerprints(missing, missing).same];
    }""")
    assert got == [True, True, True, False, False, False]


def test_manifest_validation_rejects_paths_the_archive_cannot_represent(page):
    retained = ev(page, r"""() => {
        const accepted = [];
        for (const paths of [['A.bin','a.bin'], ['nested','Nested/item'], ['a\u00ad.bin'],
                             ['../item'], ['a\ud800.bin']]) {
            const files = paths.map(path => ({path, size: 1, sha256: '1'.repeat(64)}));
            const fp = {fileCount: files.length, totalBytes: files.length, files, digest: fingerprintDigest(files)};
            const p = structuredClone(project());
            p.baseline = {model:'IE3100', version:'Lab', fingerprint:fp};
            if (validateProject(p).baseline.fingerprint) accepted.push(paths);
        }
        return accepted.length;
    }""")
    assert retained == 0
