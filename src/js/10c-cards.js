// --- Cards view: one line per switch with its export state; single and bulk exports. Rebuilt on
//     every render (showView, and updateRail while the view is open), so it follows the recipe,
//     its switches, its template, the baseline and the team policies without a reload. ---

// "YYYY-MM-DD HH:MM" in local time, for the Last export column.
function formatExportAt(iso) {
  const d = new Date(iso);
  if (typeof iso !== "string" || isNaN(d)) return "unknown time";
  const p = (v) => String(v).padStart(2, "0");
  return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes());
}
// Team-policy hits block export, so a row with them counts as a row with errors (fail closed).
function cardRowBad(x) {
  return x.errors.length > 0 || x.policy.length > 0;
}
// What is wrong with a row, in a few words, for the gate and bulk status lines: the first error
// (duplicates name the shared value), else the first team-policy hit.
function rowProblem(x) {
  const e = x.errors[0];
  if (!e) return x.policy.length ? "team policy: " + String(x.policy[0]).replace(/\.$/, "") : "";
  // A row that repeats both the hostname and the address of another says both at once.
  if (/^duplicate HOSTNAME/.test(e) && x.errors.some((y) => /^duplicate MGMT_IP/.test(y)))
    return "duplicate HOSTNAME " + x.host + " and MGMT_IP " + x.ip;
  if (/^duplicate HOSTNAME/.test(e)) return "duplicate HOSTNAME " + x.host;
  if (/^duplicate MGMT_IP/.test(e)) return "duplicate MGMT_IP " + x.ip;
  if (/^The template still contains the example header line/.test(e)) return "template still contains the example header";
  const t = String(e).replace(/\.$/, "");
  // An address check names the value it refused, so the bad cell is found without a hunt.
  const bad = /^(MGMT_IP|GATEWAY|MGMT_MASK) must be a valid IPv4 address/.exec(e);
  const got = bad && x.values && x.values[bad[1]] ? ' (got "' + x.values[bad[1]] + '")' : "";
  return (t.length > 70 ? clauseCut(t, 67) + "…" : t) + got;
}
// A message cut for a short line ends at a clause boundary (", " / "; " / " — " / " (") when one
// sits past the first third, so the cut never lands in the middle of the part that matters.
function clauseCut(t, max) {
  const head = t.slice(0, max);
  let at = -1;
  for (const sep of [" — ", "; ", ", ", " ("]) at = Math.max(at, head.lastIndexOf(sep));
  return at > max / 3 ? head.slice(0, at) : head;
}
// "2, 3 (duplicate MGMT_IP 10.20.30.13) · 5 (template still contains the example header)": rows
// grouped by problem, the first three problems, then "and N more rows".
function badRowsSummary(xs) {
  const groups = new Map();
  for (const x of xs) {
    const why = rowProblem(x);
    if (groups.has(why)) groups.get(why).push(x.n);
    else groups.set(why, [x.n]);
  }
  const list = (ns) => (ns.length > 6 ? ns.slice(0, 5).join(", ") + " +" + (ns.length - 5) + " more" : ns.join(", "));
  const all = [...groups];
  const shown = all.slice(0, 3).map(([why, ns]) => list(ns) + (why ? " (" + why + ")" : ""));
  const rest = all.slice(3).reduce((sum, [, ns]) => sum + ns.length, 0);
  return shown.join(" · ") + (rest ? " · and " + rest + " more row" + (rest === 1 ? "" : "s") : "");
}
// Where the fix is: a row's own values (and a team-policy hit on its text, which the side panel
// names) are fixed in Switches; the example header still in the template is fixed in Manage.
function badRowsFixHint(xs) {
  const recipeLevel = (x) =>
    x.errors.length > 0 && x.errors.every((e) => /^The template still contains the example header line/.test(e));
  const all = xs.every(recipeLevel), none = !xs.some(recipeLevel);
  if (all) return "Fix the recipe in Manage recipes & baseline";
  if (none) return "Fix them in Switches";
  return "Fix them in Switches and the recipe in Manage recipes & baseline";
}
// The checked rows plus their export states, for the current recipe.
function cardRows(r) {
  const rows = r.switches || [];
  const res = rows.length ? checkSwitchRows(r, rows) : { rows: [] };
  return listCardJobs(r, res.rows);
}
// The row button that last had focus ({ row, kind }), so a rebuild can put focus back. Kept while
// focus sits on <body> (a closed dialog, or a button run() disabled), cleared when focus moves
// elsewhere on the page.
let cdFocus = null;
const CD_BUTTONS = ["cd-status", "cd-diff", "cd-card"];
function cardFocusOf(node) {
  const tr = node && node.closest ? node.closest("#cdRows tr[data-row]") : null;
  const kind = tr && node.matches("button") ? CD_BUTTONS.find((k) => node.classList.contains(k)) : null;
  return kind ? { row: tr.dataset.row, kind } : null;
}
// The rows in place: a row whose new rendering equals the old one is kept (its focused button
// keeps focus, nothing is announced again), one that differs is swapped, gone rows leave, and the
// order follows the new list. A bulk run rebuilds the table on every card (operator round 7).
function patchRows(box, rows) {
  const old = new Map();
  for (const t of box.children) old.set(t.dataset.row, t);
  const keep = new Set(rows.map((t) => t.dataset.row));
  for (const t of [...box.children]) if (!keep.has(t.dataset.row)) t.remove();
  rows.forEach((tr, i) => {
    const o = old.get(tr.dataset.row);
    const node = o && o.isEqualNode(tr) ? o : tr;
    if (node !== o && o) o.replaceWith(node);
    if (box.children[i] !== node) box.insertBefore(node, box.children[i] || null);
  });
}
function renderCards(checked) {
  let r;
  try {
    r = current();
  } catch (e) {
    return;
  }
  const results = checked && Array.isArray(checked.rows) ? checked : checkSwitchRows(r, r.switches || []);
  const items = listCardJobs(r, results.rows);
  const gates = blockers(r);
  const blocked = gates.length > 0 || busy;
  const body = items.map(({ x, history: st, st: media }) => {
    const status = switchStatus(x);
    // While a gate blocks, a clean row's result is its checks, not an export verdict: "checks OK
    // · 1 note" in grey beside the muted "blocked" (round 12: green OK beside red blocked read as
    // two opposite answers; the gate line names the cause once).
    if (gates.length && !status.bad) status.text = "checks " + status.text;
    let last;
    // This comparison says nothing about a ZIP download or a physical card.
    if (st.state === "current")
      last = el("td", { className: "cd-last cd-current" },
        el("span", { className: "pill pill-ok" }, "Text matches"), el("span", { className: "cd-when" }, " · " + formatExportAt(st.at)));
    // "changed" is the pill (it opens the diff); the date sits beside it in the same muted text
    // as an up-to-date row's.
    else if (st.state === "changed")
      last = el("td", { className: "cd-last" },
        el("button", { type: "button", className: "cd-diff", disabled: busy, title: "Show the changes since the last export on " + formatExportAt(st.at) }, "changed"),
        el("span", { className: "cd-when" }, " since " + formatExportAt(st.at)));
    else if (st.state === "new") last = el("td", { className: "cd-last" }, el("span", { className: "pill pill-new" }, "No text history"));
    else
      last = el("td", { className: "cd-last", title: "The recipe does not use HOSTNAME, so exports are not remembered." },
        el("span", { className: "pill pill-muted" }, "not tracked"));
    return el("tr", { dataRow: x.row.id },
      el("td", { className: "num" }, String(x.n)),
      el("td", {}, x.host || "(no hostname)"),
      el("td", {}, x.ip),
      el("td", {},
        el("button", { type: "button", className: "cd-status " + (status.bad ? "cd-bad" : "cd-ok"), disabled: busy,
          title: (status.title ? status.title + "\n" : "") + "Open this switch in Switches" }, status.text)),
      last,
      cardJobCell(media),
      // While a gate blocks, every row's button is off: the word beside it and its title say why
      // (round 11), so twelve disabled buttons never sit there without a reason.
      el("td", { className: "cd-action" },
        gates.length && !cardRowBad(x) ? el("span", { className: "cd-gate", title: "Export blocked: " + gateLabel(gates[0]) }, "blocked") : null,
        el("button", {
          type: "button", className: "cd-card", disabled: blocked || cardRowBad(x),
          title: cardRowBad(x) ? "Fix this switch's errors first." : gates.length ? "Export blocked: " + gateLabel(gates[0]) : busy ? "An export is running." : "Download the SD-card ZIP of this switch",
        }, "Card ZIP")));
  });
  const a = document.activeElement;
  const want = cardFocusOf(a) || (!a || a === document.body ? cdFocus : null);
  patchRows($("cdRows"), body);
  if (want) {
    const tr = [...$("cdRows").querySelectorAll("tr[data-row]")].find((t) => t.dataset.row === want.row);
    const b = tr && tr.querySelector("button." + want.kind);
    // Only when its row was rebuilt: a button that kept focus is not focused again (a screen
    // reader would announce it once per card during a bulk run; operator round 7).
    if (b && !b.disabled && document.activeElement !== b) b.focus();
  }
  $("cdTable").hidden = !items.length;
  $("cdTable").classList.toggle("is-blocked", blocked);
  $("cdEmpty").hidden = items.length > 0;
  const badRows = items.filter(({ x }) => cardRowBad(x)).map(({ x }) => x.n);
  const reasons = [...gates];
  if (badRows.length)
    reasons.push("Rows with errors: " + badRowsSummary(items.filter(({ x }) => cardRowBad(x)).map(({ x }) => x)) + ".");
  const repeated = new Set((results.collisions || []).filter((group) =>
    group.uses.every((use) => use.recipeId === r.id && use.kind === "management")).map((group) => group.text));
  renderGate($("cdGates"), reasons, items.length ? "Ready to export " + items.length + " card" + (items.length === 1 ? "" : "s") + "." : "", "cdFixGate",
    null, items.length ? reviewWarnings((results.warnings || []).filter((note) => !repeated.has(note))) : []);
  // The text-only ZIP writes no baseline files, so the baseline gates do not hold it (operator
  // round 7, as Save text only on Build): when they are all that blocks, the gate says so.
  const textGates = blockers(r, null, { textOnly: true });
  const textOpen = items.length > 0 && !busy && !textGates.length && !badRows.length;
  if (gates.length && textOpen)
    $("cdGates").append(el("p", { className: "gate-sub" },
      "Text-only ZIP is still available: it writes editcontent.txt per switch and no baseline files."));
  if (!gates.length && badRows.length && badRows.length < items.length)
    $("cdGates").append(el("p", { className: "gate-sub" },
      "Export all requires every row to pass. Individual ready rows and groups without errors remain available."));
  renderCardPlan(r, items, gates, textGates);
}
// One switch's SD-card ZIP, with the same write dialog as Build's Export SD-card ZIP. Runs inside run().
async function exportOneCard(r, result) {
  if (editorPending) throw Error("Apply recipe changes or Discard unapplied draft first.");
  const gates = blockers(r);
  if (gates.length) throw Error(gates[0]);
  if (cardRowBad(result)) throw Error("Switch " + result.n + " has errors; nothing was exported.");
  await ensureCardFingerprint();
  const g = { text: result.text };
  if (!(await writeDialog({ title: "Export SD-card ZIP?", summary: exportConfirmSummary(result.recipe, g), primary: "Download ZIP",
    warning: cardSummaryWarning(r) }))) {
    message("SD-card ZIP export cancelled.");
    return false;
  }
  const name = (result.host ? exportHostnameForFile(result.recipe) : "switch-" + result.n) +
    "-switchcard-" + RELEASE + "-sdcard.zip";
  download(await zip(buildCardFiles(g), new Date()), name);
  recordExport(r, result.host, result.text);
  rememberCard(r, result, crypto.randomUUID());
  touchAndAutosaveNow();
  message("SD-card ZIP requested for switch " + result.n + " (" + previewSizeLabel(result.text) + ", editcontent.txt SHA-256 " +
    result.sha256.slice(0, 16) + "…). Extract ZIP contents to the card ROOT.");
  return true;
}
// Bulk: which = "all" | "changed" | "text". Rows are re-checked at click time; an included row with
// errors stops the export before any dialog and is named in the status line.
function exportCardsBulk(which) {
  return run(async () => {
    const r = current();
    const items = cardScope(cardRows(r), which);
    if (!items.length) {
      message("No switches match this action.");
      return;
    }
    const bad = items.filter(({ x }) => cardRowBad(x)).map(({ x }) => x);
    if (bad.length) {
      message("Rows with errors: " + badRowsSummary(bad) + ". " + badRowsFixHint(bad) + "; nothing was exported.");
      return;
    }
    await exportSwitchCards(r, items.map(({ x }) => x), { textOnly: which === "text" });
  });
}
// "Changed since" dialog: the diff of the remembered text against the current one.
function showCardDiff(r, x) {
  const st = exportState(r, x.host, x.sha256, x.bound);
  if (!st.entry) return;
  const summary = el("p", {});
  const out = el("pre", { className: "diff" });
  fillDiff(summary, out, st.entry, x.text);
  infoDialog("Changes since the last export · switch " + x.n, el("div", {}, summary, out));
}

// --- Cards view wiring ---
$("cdRows").addEventListener("click", (e) => {
  if (busy) return;
  const tr = e.target.closest("tr[data-row]");
  if (!tr) return;
  const r = current();
  const x = checkSwitchRows(r, r.switches || []).rows.find((y) => y.row.id === tr.dataset.row);
  if (!x) return;
  if (e.target.closest("button.cd-status")) {
    if (showView("switches")) {
      selectSwitch(x.row.id);
      focusSwitchRow(x.row.id);
    }
  } else if (e.target.closest("button.cd-diff")) showCardDiff(r, x);
  else if (e.target.closest("button.cd-card")) run(() => exportOneCard(r, x));
});
document.addEventListener("focusin", (e) => {
  if (e.target.closest && e.target.closest("dialog")) return;
  cdFocus = cardFocusOf(e.target);
});
$("cdAll").onclick = () => exportCardsBulk("all");
$("cdChanged").onclick = () => exportCardsBulk("changed");
$("cdText").onclick = () => exportCardsBulk("text");
$("cdRetry").onclick = () => exportCardsBulk("retry");
$("cdBatch").onclick = () => exportCardsBulk("batch");
// The shared recipe picker re-renders the list (its onchange, set earlier, switches the recipe).
$("cdRecipe").addEventListener("change", () => {
  if (currentView === "cards") renderCards();
});
