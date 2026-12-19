// Project-wide policies use a separate, durable draft. Never trim a live regex to
// satisfy a size limit. Hints remain advisory, with their own editing model.
let policyDraft = null;
function policyInput(raw) {
  const rules = [], errors = [];
  String(raw).split(/\r?\n/).forEach((source, i) => {
    const line = source.trim();
    if (!line) return;
    rules.push(line);
    const where = "Line " + (i + 1) + ": ";
    if (rules.length > CONFIG.MAX_TEAM_POLICIES) {
      if (rules.length === CONFIG.MAX_TEAM_POLICIES + 1)
        errors.push(where + "too many rules. Keep at most " + CONFIG.MAX_TEAM_POLICIES + " non-empty lines.");
    } else if (line.length > CONFIG.MAX_TEAM_POLICY_CHARS)
      errors.push(where + line.length + " characters exceeds the " + CONFIG.MAX_TEAM_POLICY_CHARS + " character limit.");
    else if (singleLineBad(line)) errors.push(where + "remove hidden or control characters.");
    else {
      const parsed = parsePolicyLine(line);
      if (parsed && parsed.error) errors.push(where + parsed.error);
    }
  });
  return { rules, errors };
}
function pendingRuleReason() {
  if (policyDraft === null) return "";
  const input = policyInput(policyDraft);
  return "Team policy: " + (input.errors[0] || "Apply or discard the policy draft in Manage before exporting.");
}
function renderRuleStatus() {
  const edited = policyDraft !== null;
  const entry = policyInput($("teamPoliciesEditor").value);
  const state = $("policyStatus");
  state.replaceChildren(el("strong", {}, entry.rules.length + " / " + CONFIG.MAX_TEAM_POLICIES + " lines · " +
    (edited ? "Draft · " + teamPolicies.length + " applied" : "Applied")),
    ...entry.errors.slice(0, 4).map((msg) => el("div", {}, msg)));
  state.classList.toggle("warning", entry.errors.length > 0);
  $("teamPoliciesEditor").setAttribute("aria-invalid", String(!!entry.errors.length));
  $("applyTeamPolicies").disabled = !edited || !!entry.errors.length;
  $("discardPolicies").disabled = !edited;
  $("previewPolicies").disabled = !entry.rules.length || !!entry.errors.length;
}
function loadPolicyEditor() {
  $("teamPoliciesEditor").value = policyDraft === null ? teamPolicies.join("\n") : policyDraft;
  renderRuleStatus();
}
function stagePolicy() {
  const raw = $("teamPoliciesEditor").value;
  // Reject a whole edit, never silently truncate an expression or persist an
  // unreadable project. The last valid-sized draft remains available to save.
  if (raw.length > MAX_TEMPLATE_CHARS) {
    $("teamPoliciesEditor").value = policyDraft === null ? teamPolicies.join("\n") : policyDraft;
    renderRuleStatus();
    const warning = "Edit rejected. The policy draft exceeds " + MAX_TEMPLATE_CHARS + " characters. Previous rules retained.";
    $("policyStatus").append(el("div", {}, warning));
    $("policyStatus").classList.add("warning");
    return message(warning);
  }
  policyDraft = raw === teamPolicies.join("\n") ? null : raw;
  renderRuleStatus();
  touch();
  renderPreview();
}
function applyPolicy() {
  const result = policyInput($("teamPoliciesEditor").value);
  if (result.errors.length) {
    stagePolicy();
    message(result.errors[0]);
    return;
  }
  teamPolicies = result.rules;
  policyDraft = null;
  loadPolicyEditor();
  touchAndAutosaveNow();
  renderPreview();
  updateRail();
  message(teamPolicies.length ? "Applied " + teamPolicies.length + " policy lines to this project." : "Team policy rules cleared.");
}
// Explicit each-interface scope only recognizes indented IOS interface stanzas.
// An unsupported stanza cannot silently satisfy a requirement or prohibition.
function interfacePolicySections(text) {
  let open = null;
  const sections = [];
  for (const line of text.split(/\r?\n/)) {
    if (!line.trim()) continue;
    if (/^\s*interface(?:\s|$)/i.test(line)) {
      // Only explicit headers at column one have unambiguous command scope.
      // Do not give a clean result based on a subset of the stanzas.
      const m = /^interface\s+([a-z][a-z0-9./:_-]*\d[a-z0-9./:_-]*)\s*$/i.exec(line);
      if (!m) return [];
      open = { name: m[1], commands: [] };
      sections.push(open);
    } else if (/^\S/.test(line)) open = null;
    else if (open) open.commands.push(line);
  }
  if (sections.some((s) => !s.commands.some((line) => !/^\s*!/.test(line)))) return [];
  return sections;
}
function perInterfaceViolations(r, sections) {
  if (!sections.length) return ["Cannot assess per-interface policy. Use explicit interface names and indented commands."];
  const failed = [];
  for (const part of sections) {
    const found = r.re.test(positiveConfigText(part.commands.join("\n")));
    if ((r.mode === "require-each") !== found) failed.push(part.name);
  }
  if (!failed.length) return [];
  return [(r.mode === "require-each" ? "Required pattern missing" : "Forbidden pattern found") + " on " +
    failed.slice(0, 8).join(", ") + (failed.length > 8 ? " and " + (failed.length - 8) + " more" : "") + ": " +
    r.pattern + (r.note ? " (" + r.note + ")" : "")];
}
function previewTeamPolicies() {
  const spec = policyInput($("teamPoliciesEditor").value);
  if (spec.errors.length) return message(spec.errors[0]);
  const parsed = spec.rules.map(parsePolicyLine);
  const list = document.createElement("div");
  let blocked = 0, targets = 0;
  for (const r of recipes) {
    const checks = checkSwitchRows(r, r.switches || []);
    const example = buildTarget(r);
    const rows = [example, ...checks.rows];
    const details = el("details", { open: r.id === active });
    const results = [];
    let bad = 0;
    for (const row of rows) {
      const title = (row.row ? "Row " + row.n : "Build") + (row.host ? " · " + row.host : "");
      const violations = policyViolations(row.text, spec.rules);
      const body = row.text.split(/\r?\n/);
      const matches = [];
      for (let i = 0; i < parsed.length; i++) {
        const policy = parsed[i];
        if (!policy || policy.error || policy.mode.endsWith("-each")) continue;
        const line = body.findIndex((s) => positiveConfigText(s) && policy.re.test(s));
        if (line >= 0) matches.push("Rule " + (i + 1) + " · line " + (line + 1));
      }
      const summary = violations.length ? violations.join(" / ") : "No rule violations";
      if (violations.length) bad++;
      results.push(el("li", {}, el("strong", {}, title), " · " + summary,
        row.errors.length ? " · Configuration has input errors" : "",
        matches.length ? el("div", { className: "muted" }, matches.join(", ")) : null));
    }
    targets += rows.length;
    blocked += bad;
    details.append(el("summary", {}, r.name + " · " + bad + " of " + rows.length + " would fail"), el("ul", {}, results));
    list.append(details);
  }
  list.prepend(el("p", {}, blocked + " of " + targets + " configurations would fail the proposed rules. The current project stays unchanged."),
    el("p", { className: "muted" }, "Uses applied recipes, each Build and its switch list. Match locations show the first matching line per ordinary rule. Device behavior is outside this check."));
  return infoDialog("Policy preview", list);
}
