# Safety: export, drafts, and preview ≡ ZIP

Reference for every export gate and input check. SwitchCard does **not** validate Cisco syntax or ensure remote reachability — these guards reduce common operator mistakes when building many cards.

## Unapplied Maintain drafts (`editorPending`)

- Edits on **Manage recipes & baseline** (name, template, interfaces, roles, example flag, SKU fill) set `editorPending` until you click **Apply recipe changes** or **Discard unapplied draft**.
- Build and normal exports use the applied recipe. The workbench separately previews draft output, changes and checks.
- While pending, SwitchCard **blocks**:
  - **Export SD-card ZIP**
  - **Save text only**
  - **Save team package**
  - the **Switches** and **Cards** views (locked until Apply or Discard) and every Cards export
- Status message: "Apply recipe changes or Discard unapplied draft first."
- Copy preview stays allowed (still the applied preview text). Clear the draft with Apply or Discard before packaging a card.

## Example header

- An example flag blocks switch configuration and media file exports, including text-only files. Preview, project and spreadsheet tools are separate. Review every file you share.
- Replacing the example header and clearing the flag are separate deliberate steps. A remaining example marker in a deployment recipe produces a blocking error. Use a tested configuration, then inspect the full preview.

## Export dialog and review tick

Build and Cards show an in-page dialog before writing switch configurations or media. Review the target identities, text hashes, baseline and any warnings. Check the box for this request. Cancel or Escape abandons the request. Browser settings and available disk space can still prevent saving.

**Save text only** and **Text-only ZIP** omit baseline files and bypass only the baseline requirements. Recipe, example, pending policy and configuration checks still apply. Copy preview is for inspection and is not an approval step.

## Team policy rules (blocking)

A policy draft blocks configuration exports until resolved. Preview the effect across recipes. Apply or discard the draft. The editor rejects invalid syntax and excess lines or characters. Blank lines are ignored. Comments count toward the limit.

`require` and `forbid` evaluate case-insensitive regular expressions over positive configuration text. `require-each` and `forbid-each` assess explicit, column-one interface headers and indented commands. An unrecognized header, an empty command block or no recognizable interface blocks prevents an affirmative per-interface check. The checks cannot establish command semantics. Use trusted, simple expressions and inspect generated output independently.

## Switch list (Switches)

`recipe.switches` holds row IDs, values, port overrides and optional routing-domain labels. Each row is evaluated against the applied recipe and the roles it actually uses. Nonempty overrides replace defaults. Explicit omission flags keep a description or VLAN setting blank. A field declared per switch requires its own row value wherever used.

- Every row gets full generation and policy checks. Effective hostnames and IP addresses, including routed port addresses, are checked for collisions. Only scope addresses to separate routing domains if those networks really are isolated. These labels do not change the generated configuration.
- Stored values outside the current template may survive a change and become active later. Review interface remapping and removed settings before approving a change. Opening a project validates row shapes, names and overrides.
- **Add numbered** starts from Build or the last row. **Duplicate selected** copies overrides and proposes new identity values. A count, address range or hostname that cannot be advanced safely needs attention. The limit is `MAX_FLEET_ROWS` per recipe.
- Import and paste stage the proposed changes, including replacements. Check the scope and errors before applying. Port schedules require an unambiguous hostname and interface. See the [CSV guide](USER-GUIDE.md#one-row-per-port) for the difference between blank, inherited and explicitly empty cells.
- On a standard trunk, VLANs for creation and allowed or native VLANs have separate controls. A custom Trunk role owns the membership commands. Conflicting structured settings require review and correction.

## Card exports (Cards)

- Each action checks the selected scope. A row error blocks that request. Search and filters change display only. Full SD exports need a loaded baseline matching the model and any recipe label restriction.
- `cardJobs` records SD requests and file checks separately from configuration history. Matching uses the current device, configuration, model and packaged media. Missing baseline data prevents comparison. Text-only exports cannot satisfy an SD-card request.
- **Next batch** takes a bounded subset needing new ZIPs. **Retry unverified** retries requests without a matching file check. Cancellation or browser download restrictions can leave an incomplete batch. Verify the files actually on disk.
- **Check ZIPs** and **Check folder** read the selected files and compare the expected root paths, sizes and bytes. Use an explicit target for ambiguous configurations. A failed explicit recheck can remove verified status. A changed configuration or workspace invalidates stale results. An old receipt cannot establish what is currently on a card.
- **Record external test** stores an operator's observation separately. The app has no device connection and cannot verify an observation or infer equipment behavior.

## Export history and diff

`recordExport(recipe, host, text)` stores `{ host, at, release, sha256, text }` per lower-cased hostname in `recipe.exports`, pruned newest-first to `MAX_EXPORT_HISTORY` entries and `MAX_EXPORT_HISTORY_CHARS` characters. `validateProject` keeps only self-consistent entries (key equals the lower-cased host and the stored hash equals the hash of the text) and reports dropped ones. The Build panel and the Switches side panel diff the current text against the entry for the hostname (Myers line diff; beyond `MAX_DIFF_LINES` / `MAX_DIFF_EDITS` only the hashes are shown). Duplicate recipe starts the copy with an empty history.

`recipe.exportStates` also stores bounded configuration hashes by hostname. A previous text export or an imported legacy history entry alone never counts as an SD request. Removing a switch can leave previous text in configuration history. Treat the project as sensitive even after deleting rows.

## Baseline fingerprint

The selected folder has a live inventory. A saved reference and a newly generated project copy are distinct. **Compare inventory** shows available differences. **Use as reference** explicitly replaces the comparison target. Review warnings before authorizing a change. A file match is a local integrity check against a reference you supply. It does not authenticate a software image or establish that all necessary files were supplied.

A downloaded project stores the loaded folder’s fingerprint when available, otherwise the saved reference. It omits firmware bytes. Reopening that project uses its saved fingerprint. A team package includes files and is checked for consistency on open. A derived card replaces the old root `editcontent.txt`. Read-back compares packaged contents, including the new text, against current expectations.

## Project load and port remapping

- SwitchCard v0.9 reads schema versions 1–6 and writes version 6. Older projects can require migration. Keep the unmodified original and review migration notes. New data can include typed fields, port profiles, explicit port omissions, card records, observations and a policy draft. Unapplied recipe drafts are separate from the normal project. Browser recovery and a separate workspace copy can preserve them. An older version of the app may reject the new format.
- Changing the interface list (e.g. a SKU preset) keeps port roles by interface name and asks in a dialog before dropping unmatched assignments and per-switch port settings. Open, team package and autosave restore ask the same way (Cancel = no change); until then, unmatched ports stay visible and block export. Unknown roles are validation errors, never a silent shutdown.
- The export dialog, the ZIP filename and "bound" fields use only placeholders from the main template and the role templates actually assigned to ports.
- Team package save/import require a complete baseline (at least one file besides root `editcontent.txt`).
- Routed port IP/mask are trimmed once; the same normalized values are validated and emitted.
- Save project / team package refuse oversize payloads; opening a file warns if the workspace is dirty or has an unapplied draft; Clear autosave cancels any pending autosave write.

## Input and output checks

- **ASCII file policy:** the entire generated file, including `!` comments, must be printable ASCII 0x20–0x7E plus CRLF line endings. Tabs become single spaces. Errors give line and code-point column; similar characters in fields are described as “also found,” not proven sources. On Open/Apply, templates and roles are refused if they contain a bare CR or other listed control characters. Single-line fields are sanitized with notices/notes, and every placeholder value is trimmed (on output, when leaving the field, and on open). While typing, a field's text is never rewritten except to remove invisible/control characters, so a space typed inside an address stays visible and fails the IPv4 check instead of being joined into a different valid address (round 13). Control characters in a saved port VLAN refuse the file. Non-ASCII template text outside that narrow set stays editable but blocks export. Reserved per-port recipe-value keys are dropped with a migration note and cannot override port data.
- **Addressing:** network/broadcast used as a host, gateway outside the management subnet, 0.0.0.0/8, loopback, multicast/reserved, /32 management mask with a gateway, overlapping routed/SVI subnets → errors. /31 or very large management subnets, routed /32 → warnings. In **Loopback** management mode the /32 and gateway-outside-subnet rules do not apply (a /32 is expected; any other mask warns); notes flag a missing `ip routing`, an `ip default-gateway` without `ip route 0.0.0.0`, and a gateway that sits in no Routed port subnet.
- **Management interface:** `{{MGMT_INTERFACE}}` binds MGMT_VLAN (SVI) or MGMT_LOOPBACK (Loopback; a whole number 0–2147483647, leading zeros dropped) as a required field. `{{MGMT_SOURCES}}` expands the recipe's source block, which has the same size limit and invisible-character refusal as a role template (an empty block warns). `MGMT_INTERFACE` and `MGMT_SOURCES` are never taken from typed values: a saved value with one of those keys is dropped with a migration note, like the per-port keys. Only a bound (visible) management VLAN feeds `{{VLANS}}`.
- **VLANs:** 1002–1005 refused for Access / management and left out of `{{VLANS}}` for trunk lists (warning); >64 `vlan` lines warn, >256 refuse; management VLAN not carried by any Access port or Trunk → warning. Surrounding spaces accepted; leading zeros normalized (`007` → `7`).
- **Role lines:** a role-template line that uses `{{VLAN}}`, `{{PORT_IP}}` or `{{PORT_MASK}}` is an error when that port's value is empty (e.g. `switchport trunk allowed vlan {{VLAN}}` with no VLAN).
- **Descriptions:** empty → no `description` line; >200 characters or non-ASCII → error; `{{`/`}}` → field-specific error.
- **Ports dialog:** edits apply to the row as they are typed (grid, side panel and Cards follow), but autosave is paused while the dialog is open (a pending write of earlier edits goes out first). Done resumes it and writes the autosave at once (`touchAndAutosaveNow()`); Cancel or Esc restores the row's port settings exactly and resumes it. A reload or crash with the dialog open therefore restores the ports as they were when it opened.
- A page-hide event attempts to flush pending edits when autosave is available. Paused, failed or session-only autosave cannot guarantee recovery. Browser shutdown can prevent a final write.
- SwitchCard v0.9 writes `switchcard-autosave-v22`. Older copies use separate keys. A changed browser copy pauses normal writes. Save a separate copy before reloading the other version. Browser storage cannot guarantee coordination across simultaneous writes. Use one editing tab.
- **Optional (off by default):** provenance header/footer comments and `default interface` — see [EEM-CONTRACT.md](EEM-CONTRACT.md).

## Recovery

- Before restoring, download anything you might need. Browser backups and project files exclude the baseline bytes. A restore validates the selected workspace and protects the prior one before replacement.
- SwitchCard keeps up to three ordinary entries in `switchcard-autosave-v22-backups`. Recovery of an interrupted restore can require temporary additional state. Previous-version backups are separate. Browser storage can run out of space or be cleared externally.
- **Draft-aware Open:** opening autosave or backup wrappers restores an unapplied Maintain draft into the editor and says so. Export stays blocked until Apply/Discard. A draft that matches no recipe (or is malformed) does not block the workspace: the recipes open and the draft is kept verbatim as `parkedDraft` in autosave and downloads, with a status note.
- **Cleanup visibility:** Apply writes cleaned names/firmware labels back to the editor and gives a notice. Baseline labels use the same sanitation.
- **Clear browser autosave** affects this storage area, including older recovery copies. Save anything needed first. An open workspace can be saved again on subsequent edits. This does not clear downloaded files or other profiles.
- **Literal interfaces:** subnet/overlap checks only see `{{MGMT_IP}}`/`{{MGMT_MASK}}` and Routed-port addresses. Literal `ip address` lines are advisory-only; detection normalizes case/horizontal spacing and scans the main template plus roles actually used. It is not a Cisco parser. 169.254.0.0/16 management IP / gateway → warning.

## Preview ≡ ZIP identity

The Configuration preview and the ZIP's root `editcontent.txt` come from **separate** calls to `generate(current())` (render vs. `assertExportReady` → `buildCardFiles`). `generate()` is deterministic for the same applied recipe and contains no timestamp (even with the optional provenance header), so both calls produce identical bytes; export is blocked while a Maintain draft is unapplied, so the recipe cannot change in between. Under the preview, `#previewMeter` shows `Lines: N · Bytes: M`; the export dialog shows the SHA-256 so you can check the extracted file (`certutil -hashfile editcontent.txt SHA256`). ZIP entries carry the real export time.

## Size limits (reject, don't truncate)

| Limit | Default |
|-------|---------|
| `MAX_TEMPLATE_CHARS` | 500,000 |
| `MAX_ROLE_CHARS` (each role template and the management source block) | 100,000 |
| `MAX_INTERFACES` / `MAX_PORTS` | 128 |
| `WARN_GENERATED_CHARS` warning | >100,000 chars (still exportable) |
| `MAX_GENERATED_CHARS` hard cap | 2 MiB generated text (refused, not truncated) |
| `MAX_VLAN_STATEMENTS` / `WARN_VLAN_STATEMENTS` | 256 refused / 64 warning (`vlan` lines from `{{VLANS}}`) |
| `MAX_DESCRIPTION_CHARS` | 200 per port description |
| `MAX_RECIPE_NAME_CHARS` / `MAX_PRESET_NAME_CHARS` | 120 / 60 |
| `MAX_TEAM_HINTS` / `MAX_TEAM_HINT_CHARS` | 50 hints / 300 chars each |
| `MAX_TEAM_POLICIES` / `MAX_TEAM_POLICY_CHARS` | 50 rules / 300 chars each |
| `MAX_FLEET_ROWS` | 500 switches per recipe |
| `MAX_EXPORT_HISTORY` / `MAX_EXPORT_HISTORY_CHARS` | 50 hostnames / 512 KiB of text per recipe (diffs) |
| `exportStates` (bounded by `MAX_FLEET_ROWS`) | 500 hash-only configuration records per recipe |
| `MAX_FINGERPRINT_FILES` | 2,000 per-file hashes saved in the project |
| `MAX_DIFF_LINES` / `MAX_DIFF_EDITS` | 6,000 lines / 2,000 edits before the diff falls back to hashes |

Oversized templates/roles/interface lists fail `applyRecipe` and `validateProject` with a clear error.

## Soft remote-access warnings

Warnings (not hard blocks) may note missing default-gateway/default-route markers, missing SVI / `{{VLANS}}`, or soft SSH / credential patterns. Team security hints remain advisory-only. Always confirm reachability on your tested image before production use.
