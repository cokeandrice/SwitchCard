# SwitchCard

`v0.9.0` · [Download SwitchCard.html](https://github.com/cokeandrice/SwitchCard/releases/latest/download/SwitchCard.html) · [Try the demo](https://cokeandrice.github.io/SwitchCard/) · offline · single HTML file · CSP `connect-src 'none'` · MIT

**SwitchCard** prepares SD-card media for factory-new or reset-to-default Cisco Industrial Ethernet switches (IE3100, IE3x00 and IE9300 families). It supports a workflow in which a tested on-switch EEM applet reads `editcontent.txt` from the root of the card. Supply your own compatible sync export and recipe. Verify each card on an isolated spare before deployment. This workflow assumes a blank target and has no procedure for overwriting a configured switch.

**Not affiliated with, endorsed by or supported by Cisco.** Not a Cisco product. It does not replace Cisco Swap Drive (`sync sdflash:`) or any platform feature. See [Trademarks and legal](#trademarks-and-legal).

## Contents

| File | Purpose |
|------|---------|
| `SwitchCard.html` | The whole app. Open it in Edge or Chrome; nothing to install. |
| [docs/USER-GUIDE.md](docs/USER-GUIDE.md) | Step-by-step usage: management interface, team policy rules, Switches and Cards, diffs, fingerprints |
| [docs/ROLLOUT-CHECKLIST.md](docs/ROLLOUT-CHECKLIST.md) | Spare-switch test, card verification, reachability, rollback |
| [docs/EEM-CONTRACT.md](docs/EEM-CONTRACT.md) | What SwitchCard assumes about the EEM flow + **spare-switch checklist C1–C9** |
| [docs/SAFETY-EXPORT.md](docs/SAFETY-EXPORT.md) | Every export gate, input check and limit |
| [docs/models-and-interfaces.md](docs/models-and-interfaces.md) | IE3100 / IE3x00 / IE9300 models, interface naming and how the SKU presets were verified |
| [docs/SECURITY-HINTS.md](docs/SECURITY-HINTS.md) | Optional hardening hints (advisory) |
| [docs/TESTED.md](docs/TESTED.md) | Device test matrix (no results recorded yet) |
| [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md) | Source tree, build, tests, release procedure |
| [examples/eem-applet-example.md](examples/eem-applet-example.md) | The workflow's EEM applet (SyncConfig), step by step, and how the baseline card is made with `sync sdflash:` |
| [SECURITY.md](SECURITY.md) | Security model, data handling and private security reports |
| [CONTRIBUTING.md](CONTRIBUTING.md) | How to request features and report bugs |
| [examples/](examples/) | One fictional example project (SVI and Loopback recipes) |
| [tests/](tests/) | Browser tests and golden outputs (run by CI) |
| [CHANGELOG.md](CHANGELOG.md) | Version history |
| `LICENSE` | MIT |

## Quick start

Download [**SwitchCard.html**](https://github.com/cokeandrice/SwitchCard/releases/latest/download/SwitchCard.html) and open it in Edge or Chrome. All code and styles are inside that file. You can work offline. No installation or repository checkout is needed.

**Upgrading from v0.8 or earlier?** Open a copy of your project and save it under a new name. SwitchCard v0.9 reads project versions 1–6 and writes version 6. Keep your original for older releases.

1. Explore an example with **Add sample fleet**. Try editing a row, then inspect the resulting configuration. Examples cannot export switch configurations or cards.
2. Under **Manage recipes & baseline**, select the folder containing the files meant for the card root. Compare the inventory with your known-good source. Check model, software and interface names against the target.
3. Duplicate a recipe and customize the template, management sources, roles and fields. Use only validated lab input. Apply the changes and resolve the checks before attempting export.
4. Use **Build a card** for one device or **Switches** for a grid. Use **Cards** to request ZIPs, retry missing downloads and compare saved files. A browser download request alone does not confirm a file was saved.
5. Extract the ZIP contents to the root of a fresh, compatible SD card. In **Cards → Check downloaded files**, select the intended target and check the root folder. Keep the original sync export untouched.

Follow the [spare-switch checklist](docs/EEM-CONTRACT.md) and the [rollout checklist](docs/ROLLOUT-CHECKLIST.md) before production use.

## Management interface: SVI or Loopback

Each recipe decides what `{{MGMT_INTERFACE}}` means:

| Recipe setting | `{{MGMT_INTERFACE}}` becomes | Build asks for |
|----------------|------------------------------|----------------|
| SVI (default) | `Vlan<MGMT_VLAN>` | Management VLAN |
| Loopback | `Loopback<MGMT_LOOPBACK>` | Management loopback number |

`{{MGMT_SOURCES}}` expands to the recipe's editable list of management-plane source commands. By default that is `ntp source`, `ip radius source-interface`, `logging source-interface` and `ip ssh source-interface`, all pointing at `{{MGMT_INTERFACE}}`. Change the management VLAN on Build, or switch the recipe to a loopback, and every source line follows. A loopback design also needs `ip routing`, a Routed uplink or SVI towards the gateway and `ip route 0.0.0.0 0.0.0.0 {{GATEWAY}}`; SwitchCard adds review notes when those are missing. Details in [docs/USER-GUIDE.md](docs/USER-GUIDE.md).

## Switches, cards, policies and history

- **Build** shows how many switches inherit shared values. Preview changes in **Edit shared defaults**. Use **New switch → Start one-off** to keep a separate device out of the fleet.
- **Switches** supports counted rows, duplication, role-specific columns, CSV templates, spreadsheet ranges and a port schedule keyed by hostname and interface. Search or follow **Next issue** to the cause of a failed check.
- **Manage** includes typed custom fields, a wide recipe editor, a scratch area for a known-good configuration and a policy preview across recipes. Apply changes deliberately. Pending recipe or policy edits can block exports.
- **Cards** distinguishes configuration changes, ZIP requests, file checks and equipment observations. Filters change the view. Review the actual batch before downloading.
- **Port settings** support reviewed bulk changes, reusable profiles and independent access, native and allowed VLAN settings. Verify every port against the target inventory.

See the [user guide](docs/USER-GUIDE.md) for the workflows and [export safeguards](docs/SAFETY-EXPORT.md) for their limits.

## Built-in safeguards

- The preview text **is** the `editcontent.txt` in the ZIP (same bytes, CRLF). The export dialog shows its SHA-256 so the extracted file can be checked, and its download button stays disabled until you tick the review box.
- The whole generated file must be plain printable ASCII; anything else (hidden characters, em dashes, umlauts) blocks export and names the line and column.
- Card exports require eligible configurations and a matching baseline. Text-only exports need no firmware. Check the reason shown for each unavailable action.
- Basic sanity checks: IPv4 shape, subnet/gateway fit, overlapping subnets, VLAN ranges, reserved VLANs, duplicate addresses, role lines with a missing port value, loopback number range, and loopback-mode review notes for routing and gateway reachability.
- It does **not** check Cisco command syntax, topology, licensing or EEM behavior.

## Saving work

- **Save project** writes version 6 JSON without firmware. SwitchCard opens versions 1–6. Save under a new name and keep your original file for older versions.
- **Save team package** includes project data and a baseline for private use. Equipment observations are opt-in. Treat projects, backups and packages as sensitive plaintext even when a field is masked.
- **Browser autosave** is a convenience copy in this browser. It excludes firmware. **Session only** pauses workspace autosaving in this tab. Save a project before switching copies or clearing browser data.

## Try it, verify it

- **Demo** runs the [published build](https://cokeandrice.github.io/SwitchCard/). Use fictional data there. Open the downloaded file for real configurations.
- **Verify a download:** every [release](https://github.com/cokeandrice/SwitchCard/releases) lists the SHA-256 of `SwitchCard.html`. On Windows run `certutil -hashfile SwitchCard.html SHA256`, on Linux or macOS `sha256sum SwitchCard.html`, and compare.
- **Build from source:** `python build.py` assembles the file from `src/`; CI fails if the committed file drifts. See [docs/DEVELOPMENT.md](docs/DEVELOPMENT.md).

## Related tools

- **Cisco Swap Drive** (`sync sdflash:`): Cisco's built-in flash-to-SD copy on IE3100 / IE3x00. In this workflow it produces the **baseline** (the image plus a startup-config that carries the applet) from an empty switch; the applet, not Swap Drive, applies `editcontent.txt`. See [examples/eem-applet-example.md](examples/eem-applet-example.md).
- **[CiscoDevNet industrial-netdevops](https://github.com/ciscodevnet/industrial-netdevops)**: online NETCONF / RESTCONF / Ansible automation, not offline SD media.

## Private data

Real configurations, credentials, SNMP communities, site names and team packages with firmware do not belong in a public repository. The included `.gitignore` excludes the usual exports (`*.zip`, project/backup JSON, `editcontent.txt`) and a `private/` folder as a safety net. See [SECURITY.md](SECURITY.md).

## Trademarks and legal

- Cisco, Cisco IOS, IOS XE, Catalyst and Cisco Industrial Ethernet are trademarks or registered trademarks of Cisco Systems, Inc. and/or its affiliates in the United States and other countries. They appear here only to identify the equipment this tool targets. SwitchCard is an independent project with no affiliation, endorsement, sponsorship or support from Cisco.
- Product IDs, port counts and interface names in the SKU presets and in [docs/models-and-interfaces.md](docs/models-and-interfaces.md) are factual data read from Cisco's public data sheets and configuration guides. They are hints, not a substitute for those documents or for `show ip interface brief` on your own switch.
- SwitchCard contains no Cisco software, firmware, images or documentation text. Firmware and configurations you load stay on your computer; do not publish them. You are responsible for holding the licences and rights to any image you place on a card.
- The code is original and dependency-free. Its ZIP writer and SHA-256 follow the public PKWARE APPNOTE and FIPS 180-4 specifications. It is released under the MIT licence **without warranty of any kind**; a wrong card can take a switch offline, so test on a spare switch first.

## Contributing

Feature requests and bug reports are welcome as [issues](https://github.com/cokeandrice/SwitchCard/issues/new/choose); use placeholder values, never real configurations. Pull requests are read as proposals, and changes are made by the maintainer. See [CONTRIBUTING.md](CONTRIBUTING.md).

## License

MIT — see [LICENSE](LICENSE). Use only with configurations and baselines you own and have tested.
