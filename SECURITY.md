# Security

## Security model

SwitchCard is an **offline, local tool**: one HTML file opened in Edge or Chrome.

- The file embeds its own code and styles. It loads no libraries, CDNs or remote fonts. The page policy includes `connect-src 'none'` and `default-src 'none'`. The app makes no API calls to switches or hosted services.
- The browser chooses where downloads go. SwitchCard reads user-selected files and does not modify an input folder. A browser profile, operating system or organization can sync downloads, clipboard data or browser state outside this app.
- Browser recovery uses local storage when available. Firmware bytes are excluded from recovery. Storage behavior for `file://` varies by browser, path and profile.

## What it does not protect

Offline packaging does not make the **content** safe to share. Configurations can contain passwords, SNMP communities, site names and addresses; team packages can contain firmware.

- Keep real configurations, project files and team packages on **approved private storage**, never in a public repository. The included `.gitignore` excludes the usual export files.
- Follow your organization's policies for HTML files, removable media and SD cards.
- SwitchCard is **not** a Cisco configuration validator. It checks basic fields (IPv4 shape, VLAN ranges, address collisions); it does not prove command syntax, topology, licensing or EEM behavior. Test every recipe on a spare switch first ([docs/EEM-CONTRACT.md](docs/EEM-CONTRACT.md)).

## Data to treat as private

- **Projects and browser recovery** can contain complete configurations, custom fields, port overrides, draft policies, previous exports, operator notes, addresses and hostnames. A masked input only hides characters on screen. Clearing a row may leave data in older history, backups or downloads. Browser recovery and separate workspace copies can include unapplied recipe edits. None of these files are encrypted by SwitchCard.
- **Team packages** also include baseline files. Device-test records are omitted unless explicitly included in the next package. Review the entire package, including drafts and retained configuration history, before privately sharing. Use only software you have rights to share.
- **Fingerprints and records** can contain paths, file sizes, hashes, labels, dates, models and switch identities. A matching hash is evidence of a match to your reference. It cannot establish the source's authenticity or prove deployment.
- **CSV and clipboard** exports can contain site data or values a spreadsheet treats as formulas. Use headers only for a blank template. Review even the column names before sharing, and import untrusted cells as text. A spreadsheet-protected export can differ from the original values.
- **Team policy rules** run locally. Complex regular expressions can stall the tab. Only load trusted projects and packages. Hints and policy checks do not validate device commands.
- The public demo loads the app from GitHub Pages. Use fictional data there. Keep operational data on an approved offline machine.

## Recommended practice

1. **Save project** (and team packages when needed) to approved private storage.
2. Share team packages only privately, next to `SwitchCard.html`.
3. Use a fresh, compatible SD card and a blank or reset-to-default spare with a console attached. Preserve the master baseline.
4. Check the extracted card contents against the intended device and test independently before production use.
5. On a shared machine, consider **Session only** before working. It pauses workspace autosaving in that tab. It does not remove existing copies. Save needed data privately before **Clear browser autosave**. That command can also remove recovery data from older versions sharing this storage area. Close the page and handle clipboard contents, downloaded files and other profiles separately.

SwitchCard v0.9 uses separate autosave and backup keys. It keeps up to three ordinary recovery entries plus any accessible legacy backups. Browser storage is limited. If another tab changes the stored workspace or saving fails, keep this tab open and save a separate project before reloading. Check the download on disk. Avoid editing the same workspace in multiple tabs.

## Reporting a problem

Report security problems privately through GitHub's private vulnerability reporting: open the repository's **Security** tab and choose **Report a vulnerability** ([direct link](https://github.com/cokeandrice/SwitchCard/security/advisories/new)). Do not open a public issue for them. Feature requests and ordinary bugs go in [issues](https://github.com/cokeandrice/SwitchCard/issues/new/choose); see [CONTRIBUTING.md](CONTRIBUTING.md).

If the preview and the file applied on a switch ever differ, or the app makes a network request, stop using it for production cards and report the case with the recipe (with placeholder values), the preview SHA-256 and the browser version.

MIT licensed. Not affiliated with Cisco.
