# User guide

## You need

1. A **known-working sync-export folder**: the files that belong at the SD-card root for your EEM workflow. Typically that is what `sync sdflash:` writes from an empty switch that already holds the SyncConfig applet; see [../examples/eem-applet-example.md](../examples/eem-applet-example.md).
2. A **tested running configuration** to turn into a recipe template.
3. `SwitchCard.html`, opened in **Edge** or **Chrome**.

## Build your first card

1. Open the local HTML file in a separate folder. Back up older projects before opening them in v0.9. Use only factory-new or reset-to-default targets, starting with an isolated spare and console access.
2. **Show quick start & sample fleet** lets you practice with fictional rows. Save work before changing projects. Keep examples out of your deployment list.
3. In **Manage recipes & baseline**, choose the model family and give the baseline a recognizable label.
4. Choose **Select sync export folder**. Select the folder whose contents belong at the card root. Confirm the inventory and version. Keep a separate untouched master.
5. Duplicate a recipe and replace the template with your tested text. The following conventions let SwitchCard edit it.
   - Keep one management interface stanza: `interface {{MGMT_INTERFACE}}` with `ip address {{MGMT_IP}} {{MGMT_MASK}}`. The **Management interface** setting in the recipe editor decides whether that is `Vlan<MGMT_VLAN>` (SVI, the default) or `Loopback<MGMT_LOOPBACK>`; see [Management interface: SVI or Loopback](#management-interface-svi-or-loopback).
   - Put `{{HOSTNAME}}`, `{{MGMT_IP}}`, `{{MGMT_MASK}}`, `{{GATEWAY}}`, `{{SITE}}` where values change. `{{MGMT_INTERFACE}}` implies `{{MGMT_VLAN}}` or `{{MGMT_LOOPBACK}}` as a field (both can also be used directly). Any `{{UPPER_SNAKE}}` name adds a field.
   - Put `{{MGMT_SOURCES}}` where the NTP / RADIUS / logging / SSH source-interface lines belong; they follow the management interface automatically.
   - Put `{{VLANS}}` where Layer-2 `vlan` statements belong and `{{PORTS}}` where interface blocks belong.
   - The standard Trunk role can generate optional native and allowed VLAN commands. A custom Trunk role controls its own membership, so clear conflicting settings first. Review the Access role's portfast and BPDU guard behavior for your installation.
   - Set the interface names, or pick a SKU preset and confirm it with `show ip interface brief`.
6. For a spare-switch test, review a lab-only copy, deliberately uncheck **Example recipe**, and click **Apply recipe changes**. Replace the example header line `! EXAMPLE ONLY - replace with your tested configuration` in the template with your own header first, or export stays blocked. This allows a lab card; it does not approve production use. Complete the spare checklist ([EEM-CONTRACT.md](EEM-CONTRACT.md)) first.
7. Open **Build a card**. Fill in **Device details**, then check **Port assignments**. Review all generated lines, especially addressing, management sources, port shutdown and VLAN membership. Use **Trace lines** to find an input or role in the recipe.
8. Choose **Export SD-card ZIP**. Review the filename, configuration hash and target. If the browser blocks the download, allow it for the local file or retry. Do not treat the request as proof that the file reached disk.
9. Extract the ZIP contents to the root of a fresh card. Under **Cards → Check downloaded files**, select the Build target, then **Check folder**. Check the actual card root again after any changes. Follow the [rollout checklist](ROLLOUT-CHECKLIST.md).

## Next switch with the same recipe

**New switch** clears device-specific values, including routed-port addresses. It keeps the layout, port descriptions, `MGMT_MASK`, `MGMT_VLAN`, `MGMT_LOOPBACK`, `GATEWAY`, `SITE` and any fields you assigned to Site. Recheck every retained value.

With a fleet present, choose **Start one-off** to open a separate recipe and keep existing switches untouched. **Preview reset** shows what a reset would change for inheriting rows. Use **Edit shared defaults** to review shared edits, then **Undo defaults** if needed. Ordinary edits to shared values on Build still affect all rows that inherit them.

**Duplicate recipe → Recipe only** starts without the fleet. The other option includes existing identities and overrides. Change reused hostnames and IP addresses before deploying. Both choices start with empty export history.

### Custom recipes

Use **Wide workbench** to edit templates, management sources and role blocks. Review Output, Changes and Checks before applying. **From known-good text** lets you paste a sanitized configuration and replace selected values with tokens. Scratch text is temporary. **Replace draft template** moves it into the recipe draft. Apply it before saving the recipe in a project. Browser recovery and **Save separate copy** can keep an unapplied draft. Remove credentials before pasting.

Add a token such as `{{CABINET}}`. Both `{{CABINET}}` and `{{ CABINET }}` refer to the same value. After applying, use **Custom fields** to choose text, IPv4, integer, VLAN ID or an allowed list. Site fields survive New switch. Device fields reset with the device. Per-switch fields must be filled on every row that uses them, even with a value on Build. Masking affects display only. Values can be visible in generated text, CSV files, saved projects and backups.

### Ports and profiles

Use the interface map and the list from the device to confirm the layout. **Access candidates** avoids protected ports. Use the range or individual checkboxes when the selection matters. Review the target ports, skipped entries and removed settings before applying a bulk role, VLAN or saved profile. Use **Undo reviewed change** before another edit if necessary.

On a standard trunk, the VLAN list for creation feeds `{{VLANS}}`. Native and allowed VLANs are separate options under trunk settings. Review both outputs. An allowed list alone does not create those VLANs. A role template must include the appropriate description token to emit a description.

**Port CSV** on Build edits the shared table. **Copy table to CSV** gives the current columns. Use **Port schedule** on Switches to change specific switches. In a row's port dialog, clear an override to inherit the shared setting. Use **Omit description** to keep the description empty even if the shared port has one. Cancel or Escape restores the previous row. Done commits the compatible settings and drops any parked settings the new role cannot use.

## Management interface: SVI or Loopback

Every recipe has a **Management interface** setting in the recipe editor (Manage recipes & baseline). It decides what the placeholder `{{MGMT_INTERFACE}}` produces:

| Setting | `{{MGMT_INTERFACE}}` becomes | Build field | Typical design |
|---------|------------------------------|-------------|----------------|
| **SVI** (default) | `Vlan<MGMT_VLAN>` | Management VLAN | Layer-2 access switch: one management VLAN, `ip default-gateway` |
| **Loopback** | `Loopback<MGMT_LOOPBACK>` | Management loopback number | Switch that routes: a Routed uplink (or SVI) carries the transit subnet, the loopback holds the stable management address |

Write `interface {{MGMT_INTERFACE}}` once in the template with `ip address {{MGMT_IP}} {{MGMT_MASK}}`, and use the same placeholder wherever a source interface is needed. Recipes from older SwitchCard versions have no setting and behave as SVI recipes; a template that still says `interface Vlan{{MGMT_VLAN}}` keeps working unchanged.

`{{MGMT_SOURCES}}` expands to the recipe's **management source commands**, edited under *Edit management source commands* in the recipe editor. The default block is:

```text
ntp source {{MGMT_INTERFACE}}
ip radius source-interface {{MGMT_INTERFACE}}
logging source-interface {{MGMT_INTERFACE}}
ip ssh source-interface {{MGMT_INTERFACE}}
```

Change the management VLAN on Build, or switch the recipe to Loopback, and every one of these lines moves with it. Add `ip tacacs source-interface {{MGMT_INTERFACE}}`, `snmp-server trap-source {{MGMT_INTERFACE}}` or similar lines if your standard uses them, and remove lines you do not want. Any other `{{UPPER_SNAKE}}` placeholder in the block becomes a Build field, exactly like one in the template.

In **Loopback** mode the checks change: a /32 mask is expected (any other mask gets a note) and the gateway is expected outside the loopback subnet. Review notes appear when the generated text has no `ip routing`, still uses `ip default-gateway` (ignored once routing is on; use `ip route 0.0.0.0 0.0.0.0 {{GATEWAY}}`), or when the gateway sits in no Routed port subnet. The fourth built-in example, *IE3x00 - Example loopback management (routed uplink)*, shows a complete pattern with documentation addresses.

## Team policy rules

Under **Manage recipes & baseline**, team hints advise and **Policy rules** gate file exports. Rules apply across recipes and their switches. Review with **Preview across recipes**, then **Apply rules** or **Discard rules draft**. Unapplied rules block file exports and are retained in saved drafts. Editing hints continues to be independent.

Write one simple case-insensitive regular expression per line, up to 50 nonempty lines of 300 characters each, including comments. Blank lines are ignored. Place any note after a space and `#`. Only use trusted rules. Complex expressions can make a browser unresponsive.

```text
require ^ip ssh version 2$
forbid snmp-server community
require-each description
```

The last example requires a matching line on **every** explicit interface, including management interfaces. Use `forbid-each` to reject a pattern in any such stanza. Rules check positive configuration text and omit comment lines and `no` commands. Start explicit `interface` headers in column one and indent their commands. Per-interface checks block unsupported headers and empty stanzas. They cannot determine whether a command is valid or takes effect on a particular switch.

## Many switches with one recipe

### Switches

- **Add numbered** counts up names and management IPs from the last row or Build. **Duplicate selected** copies the selected row and its overrides. Check the proposed name and IP before accepting the copy. Resolve collisions, including routed addresses, before export.
- Blanks normally inherit shared values. Per-switch fields need a value in every row that uses them. A port role override can expose a new field. Review the actual generated text in **Selected switch**.
- Use **Routing domains** only where addresses are deliberately isolated. The optional `[ROUTING_DOMAIN]` column carries this label in a CSV. Labels scope address checks and do not generate IOS routing configuration.
- Search, choose visible columns and use **Next issue** to reach a faulty input. The owning setting may be a shared role block. On small screens **Jump to rows** takes focus to the first visible row.

### CSV templates and edits

1. Open **CSV templates & exports**. Choose **Fields + descriptions** for port labels or **All roles + all port settings** to cover future roles. **Headers only** omits current values. Review column names for local identifiers before sharing. Choose **Fictional rows** for examples. **Seed with current values** includes real data.
2. **Preview columns** or **Download template**. Preserve the generated column names. Format identifiers as text in the spreadsheet. Avoid opening untrusted formula-like cells. A spreadsheet-protected copy can change values. Use the original CSV for a lossless round trip.
3. Use **Import CSV** to review additions or replacement. **Paste range** stages a rectangular spreadsheet edit. Confirm the affected rows and warnings before applying. A changed file or invalid edit requires a fresh preview. Use **Undo import** before subsequent conflicting changes.
4. **Export for editing** keeps overrides sparse so inherited fields continue to follow the defaults. **Resolved snapshot** captures effective values and recipe version for review. Reimporting a snapshot can pin values to the rows.

### One row per port

Use **Port schedule** to target existing switches and interfaces. A minimal CSV might read

```csv
HOSTNAME,INTERFACE,DESCRIPTION
LAB-SW-01,GigabitEthernet1/1,"Pump, west"
LAB-SW-01,GigabitEthernet1/2,Panel 02
LAB-SW-02,GigabitEthernet1/1,[inherit]
```

Use the interface names from the recipe. Hostnames must identify a single switch. In this schedule, a blank cell leaves the setting unchanged. `[inherit]` restores the shared setting. `[clear]` explicitly omits a description or VLAN setting. `[set][clear]` writes the literal description `[clear]`. Optional columns include `ROLE`, `VLAN`, `IP`, `MASK`, `NATIVE_VLAN` and `ALLOWED_VLANS`. Quote comma-separated values such as `"10,20-30"`. Review every affected row before applying.

### Cards

**All card ZIPs** requests a ZIP per switch and a manifest. **New or changed ZIPs** works from the SD-card records. **Next batch** takes the first eligible items from that group up to the chosen size. **Retry unverified** requests matching ZIPs again. Filters only change the view. Read the confirmation for the exact scope. **Cancel after this card** can stop a batch partway through.

**Text-only ZIP** groups the configuration files without firmware. It can update configuration history without marking an SD card as requested. Allow multiple downloads only if appropriate. Browsers can silently limit them.

**Check ZIPs** reads original SwitchCard ZIPs. **Check folder** reads the extracted root you choose. Select one switch or the Build target to disambiguate identical outputs. A verified status records a comparison with the expected files at that time. Repeat after changing the configuration, baseline or storage medium. A failed check against an explicit target can revoke an earlier match. This does not test boot, EEM or hardware behavior.

Use **Field checklist & test record** to download a checklist and record an actual operator observation against one target. Keep secrets out. Distinguish file checks from a console-observed boot, a verified configuration and a subsequent reboot.

## Changes since the last export

The Build and Switches panels compare generated configuration text with a previous export for the same hostname. Older text can age out of bounded history, leaving only hashes. A matching text hash says nothing about firmware or whether a ZIP downloaded. Removing a row also removes its card and equipment records. Prior configuration history may still contain that hostname and text.

## Baseline fingerprints

SwitchCard hashes the files you supply and shows their inventory. A matching inventory means the files match the selected reference. It cannot establish vendor authenticity, licensing, switch compatibility or whether the folder is complete. Confirm the target model, label and expected files independently. Saving project JSON does not include firmware.

Use **Compare inventory** to inspect changed, missing and added paths. **Use as reference** adopts the loaded inventory deliberately. Keep the previous project until the replacement is tested. A team package with files that contradict its recorded inventory is refused.

## Interface list from the switch

In the recipe editor, **Fill from show ip interface brief** takes pasted `show ip interface brief` or `show interfaces status` output and fills *Available interface names* with the physical Ethernet ports in device order. `Vlan`, `Loopback`, `Port-channel`, `Tunnel`, `AppGigabitEthernet`, subinterfaces and the out-of-band `GigabitEthernet0/0` port are skipped and listed in the status line. Click **Apply recipe changes** to keep the list. Prefer this over a SKU preset whenever you can reach the switch.

## Clickable checks

Every error and review note in the red and yellow boxes is a button. Click it to jump to what it is about: a Device details field, a cell in the port table, the template, the interface list or the management source block in the recipe editor, the line in the preview for an ASCII error, or the team policy rules in Manage. The target scrolls into view and is outlined briefly. In the Switches side panel a check goes to that switch's cell, or to its Ports dialog when the switch sets that port value itself. If the target no longer exists after a template change, the click opens the template.

## Dialogs

Every question SwitchCard asks is a dialog in the page, never a browser pop-up: restoring an autosave from another version (**Restore it** / **Start with the examples**, which keeps the autosave as a backup), dropping unmatched port assignments (**Drop and continue**, or **Drop and apply** in the recipe editor), opening a file over unsaved work (**Open and replace**), **Save without the draft**, replacing the port CSV text, and the delete and clear actions, which use red buttons. Esc or **Cancel** always means no change. A switch's **Ports** dialog applies each edit as you type (the grid and the preview follow); **Done** keeps them (and writes the browser autosave at once), Esc or **Cancel** puts that switch's port settings back as they were when the dialog opened, and **Use table** undoes one port's settings. Browser autosave pauses while the dialog is open, so a reload or a crash with the dialog still open counts as Cancel. An ordinary edit made just before you reload or close the page is autosaved on the way out. While a dialog is open the rest of the page is veiled and hidden from screen readers: Tab stays inside the dialog, a click or key on anything behind it does nothing, and in the Switches view the links *Skip the switch list* and *Back to the switch toolbar* (shown when they receive focus) let the keyboard pass the grid without visiting every cell. The browser's own "leave this page?" prompt on unsaved work still appears, because a page cannot replace it.

## Theme

The header offers **Auto**, **Dark** and **Light**. Auto follows the operating system. The choice is stored in this browser only and is removed by Clear browser autosave.

## Plain ASCII only

The whole `editcontent.txt`, comments included, must be plain printable ASCII. A project with an em dash in a `!` comment, or a SITE such as `München`, opens fine but **export is blocked** until it is edited: ü→ue, ö→oe, ä→ae, ß→ss, — or – → `-`. The error names the line and column.

When such a character blocks export, a **Transliterate to ASCII** button appears under the Export button. It converts values and port descriptions immediately (umlauts to ue/oe/ae/ss, accents removed, dashes and curly quotes replaced, invisible characters removed) and, when the template, a role template or the source block needs it, loads the converted text into the recipe editor as an unapplied draft for you to review and Apply. Characters it cannot translate stay and remain reported.

## Saving work

- **Save project** writes version 6 JSON with applied recipes, values, switch lists, policies, a pending policy draft, fingerprints, export history and any recorded observations. The normal project excludes firmware files and unapplied recipe edits. Apply recipe edits first or save a separate workspace copy when offered. Open older files using a copy. Versions 1–6 can be read here. An older app may refuse version 6.
- **Save team package** includes a baseline and project data for private sharing. Device observations and notes are excluded unless you opt in for that package. Review all other values and history before sharing. Neither format is encrypted.
- **Session only** pauses workspace autosave in this tab. It does not erase an existing browser copy or prevent manual downloads. Use one editing tab. When another copy changes, **Save separate copy** preserves the current tab. **Reload browser copy** replaces the visible workspace, so save first.

### Autosave backups

Under **Save your work → Browser autosave**, download backups before restoring or clearing them. SwitchCard keeps up to three ordinary recovery entries and shows available older backups separately. Browser storage can be unavailable, shared across tabs or lost. It is never a substitute for a saved project. A local file opened in another directory, browser or profile may use different storage.

Check the workspace name and time before restoring. **Open project** also accepts downloaded autosave and backup files. Review migration notes. If a draft cannot be matched to a recipe, keep the original backup for recovery. Reload the compatible firmware folder after opening a project.
## Maintain helpers

- **Delete recipe**: next to Duplicate; asks first and names how many switches go with the recipe. The last recipe cannot be deleted.
- **Discard unapplied draft**: reloads the editor from the last applied recipe and clears the draft from autosave.
- **Copy preview**: copies the generated text when checks pass. Some `file://` setups block the clipboard; use **Save text only** instead. Save text only is blocked for an *Example recipe* (its text is fictional), like the SD-card export; Copy preview still works.
- **Save text only** downloads `editcontent.txt` after review. It requires no baseline and supplies no boot files. Cancel or Escape closes the review without a download.
- **Clear browser autosave**: removes all SwitchCard data in this browser storage area after a dialog (see [SECURITY.md](../SECURITY.md)). In-memory work stays until reload.
- **Advanced output options** (per recipe, off by default): optional `!` header/footer comments with a SHA-256, and `default interface` before each port. Not device-tested; see [EEM-CONTRACT.md](EEM-CONTRACT.md) before enabling.

## If something looks wrong

Do not install an untested card in a production switch. SwitchCard checks basic fields only, not Cisco behavior; see [ROLLOUT-CHECKLIST.md](ROLLOUT-CHECKLIST.md) for the full procedure.
