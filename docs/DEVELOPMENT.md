# Development

SwitchCard ships as one file, `SwitchCard.html`, but it is edited as a small source tree and assembled by a dependency-free Python script. Nothing here changes what users receive: the committed `SwitchCard.html` is the build output.

## Layout

| Path | Contents |
|------|----------|
| `src/index.html` | HTML shell (header, left rail, Build panel, Maintain panel, Switches and Cards views, footer). The lines `@@STYLES@@` and `@@SCRIPT@@` mark where the CSS and JS are inlined. |
| `src/styles.css` | The single `<style>` block. |
| `src/js/NN-*.js` | The single `<script>` block, split at the code-map sections and concatenated in file-name order. All files share one scope, so nothing is exported or imported. |
| `src/js/04b-dialogs.js` | Element builder `el()` and the in-page dialog kit (`showDialog`, `confirmDialog`, `infoDialog`, `writeDialog` with the review tick). No browser `confirm` / `alert` / `prompt` anywhere. |
| `src/js/09c-switches.js` | Switch list engine, pure apart from reading the team policies: effective switch per row, row checks with a per-row cache, CSV in and out, counted-up rows, export states, switch-list validation, interface alignment. |
| `src/js/10b-views.js` | Left rail and status chips, Switches view (grid, side panel, Import CSV and Ports dialogs), click-to-focus for checks. |
| `src/js/09d-card-jobs.js`, `09e-team-policy.js` | SD-card records, file comparisons and staged team rules. |
| `src/js/10c-cards.js`, `10e-handoff.js` | Individual and batch downloads, verification and separate equipment observations. |
| `src/js/10d-*.js` | Fleet, CSV, ports, recipe editor and responsive workspace tools. |
| `src/js/10f-defaults.js`, `10g-field-specs.js`, `10h-session.js` | Shared defaults, typed fields and browser-copy safeguards. |
| `src/js/11-boot.js` | Boot sequence: first render, then the awaited autosave restore dialog. Kept last so every other file has run. |
| `build.py` | Assembles `SwitchCard.html`; `--check` fails when the committed file differs from the build. |
| `tests/` | pytest + Playwright browser tests against the built file, plus `tests/golden/` with the expected `editcontent.txt` of every built-in example. |
| `.github/workflows/ci.yml` | Build drift check, browser tests, SHA-256 of the shipped file. |
| `.github/workflows/pages.yml` | Publishes the built file as a GitHub Pages demo. |

## Build

```bash
python build.py
```

Writes `SwitchCard.html` and prints its SHA-256. Commit the output together with the source change; CI runs `python build.py --check` and fails if they drift.

## Tests

```bash
pip install -r requirements-dev.txt
python -m playwright install chromium
python -m pytest -q
```

To use an installed browser instead of downloading Chromium, set `SWITCHCARD_PW_CHANNEL` to a Playwright channel, for example Microsoft Edge:

```bash
SWITCHCARD_PW_CHANNEL=msedge python -m pytest -q
```

CI leaves it unset and uses the downloaded Chromium. The tests open the built file in headless Chromium and call the page's own functions (`generate`, `validateProject`, `zip`, ...) through `page.evaluate`, so they exercise exactly the shipped code. Every fresh browser context starts without an autosave, which is why the examples generate deterministically.

For a second pass on Windows, set `$env:SWITCHCARD_FONT_SIM = 'wide'` in a fresh PowerShell session before running the suite. The browser tests exercise the assembled HTML, including recovery and handoff using synthetic files. They cannot check an actual card boot.

Golden files: `tests/golden/example-N.txt` hold the exact CRLF bytes each built-in example produces. When an output change is intended, regenerate them and review the diff:

```bash
python -m pytest -q --update-golden
```

An unintended change to a golden file is the signal that a "no output change" claim in the changelog is wrong.

## Release

1. Update the release number in `src/js/01-config.js`, the header comment, release label and footer in `src/index.html`, the README and the changelog. Only change `PROJECT_VERSION` when the file format requires it.
2. Run `python build.py`, `python build.py --check` and the browser tests. Check the diff and commit the assembled HTML with its sources.
3. Verify the reviewed commit on main, the CI run and the Pages deployment. Check out that exact commit in a clean worktree. Record the HTML file’s SHA-256 in the release notes and publish only that file as the application asset.

```bash
git tag -a v0.9.0 -m "SwitchCard v0.9.0"
git push origin refs/tags/v0.9.0
gh release create v0.9.0 SwitchCard.html --verify-tag --title "SwitchCard v0.9.0" --notes-file ../release-notes.md
```

Compare the published asset and Pages HTML against the local hash. If a release is faulty, keep its tag intact. Correct main through normal review and publish a new patch version.

## Ground rules for changes

- Keep the safety invariants listed at the top of `src/js/01-config.js`: preview text equals the ZIP's `editcontent.txt`, whole-file printable ASCII, export gates, no silent overwrite of stored data, no network access.
- New per-recipe or per-project fields must be optional with a default so older files open unchanged, and must be covered by `validateProject`, the draft collector and the tests.
- No dependencies, no CDN, no build tooling beyond Python's standard library.
