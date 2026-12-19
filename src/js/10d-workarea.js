// Workarea (SC-18–23, SC-35). View preferences are local to this tab and never part of a recipe.
const workarea = (() => {
  const header = document.querySelector("header");
  const rail = $("rail").parentElement;
  const grid = $("swTable").closest(".scroll");
  const stacked = window.matchMedia("(max-width: 980px)");
  let recipe = null;
  const visits = new Map();

  // Nothing is fetched. The same file can be opened directly or served as a demonstration.
  $("waDemo").hidden = !["http:", "https:"].includes(location.protocol);
  function describeRecipe(r, managed) {
    const mode = !managed ? "Management set by template" : mgmtInterfaceMode(r) === "loopback" ? "Loopback" : "SVI";
    $("waRecipeMode").textContent = r.model + " · " + mode;
    $("recipe").title = r.name;
    if (recipe !== r) {
      // Even a reopened project with the same ids is a different workspace.
      recipe = r;
      visits.clear();
      swSelectedId = null;
      swGridKey = null;
      grid.scrollLeft = 0;
      if (busy) window.scrollTo(0, 0); // project opened from the sticky header
    }
  }

  // A dismissed guide can still be opened for this session from the recipe details.
  $("waShowGuide").addEventListener("click", () => {
    const guide = $("onboarding").querySelector("details");
    $("onboarding").hidden = false;
    guide.open = true;
    guide.querySelector("summary").focus();
  });

  // The optional exercise adds a distinct example, never seeds or edits the operator's own list.
  $("waSample").addEventListener("click", () => {
    if (busy || editorPending) return;
    if (recipes.length >= MAX_RECIPES) {
      message("Cannot add a sample fleet. The recipe limit is " + MAX_RECIPES + ".");
      return;
    }
    const label = "IE3100 - Practice fleet";
    const names = new Set(recipes.map((r) => r.name));
    let name = label;
    for (let i = 2; names.has(name); i++) name = label + " (" + i + ")";
    const r = example("IE3100", name);
    const sample = countedUpRows(r, [], 3);
    if (sample.error) {
      message(sample.error);
      return;
    }
    r.switches = sample.rows;
    const repair = r.switches[1];
    repair.values.MGMT_IP = "192.0.2.300";
    recipes.push(r);
    active = r.id;
    touch();
    renderAll();
    loadEditor();
    if (!showView("switches", { user: true })) return;
    message("Practice fleet · Change switch 2’s management IP to 192.0.2.11 to clear its error and see the preview.", { untilEdit: true });
    const cell = $("swRows").querySelector('input[data-row="' + CSS.escape(repair.id) + '"][data-key="MGMT_IP"]');
    focusCell(cell);
    if (cell && PANEL_BELOW.matches) {
      // The sample opens directly on a fault. Let the nav counts and the
      // repair message settle before placing the column names above it.
      updateRail();
      measureChrome();
      grid.parentElement.scrollIntoView({ block: "start", inline: "nearest" });
      keepVisible(cell);
    }
  });

  // Keep genuine errors, policy failures and baseline warnings on the normal gate path.
  // A clean example has a single explanation immediately before the configuration checks.
  function practiceStatus(box, r, reasons) {
    const practice = r.example && !baselineDiffersWarning() &&
      reasons.every((t) => /^Example recipe:|^Load a firmware baseline/.test(t));
    buildPane.classList.toggle("wa-practice", practice);
    if (!practice) {
      if (box.parentElement === buildPane) $("exportNote").before(box);
      return false;
    }
    const text = baseline
      ? "SD export needs a tested recipe with the Example flag cleared."
      : "SD export needs a tested, non-example recipe and a firmware baseline.";
    if (box.parentElement !== buildPane) $("checks").before(box);
    if (box.lastElementChild?.textContent !== text) {
      box.className = "gate";
      box.replaceChildren(
        el("strong", { className: "gate-head" }, "Practice mode · Preview only"),
        el("button", { type: "button", id: "exportFixGate", className: "gate-fix", onclick: openExampleSetting }, "Open recipe editor"),
        el("span", { className: "wa-requirements" }, text),
      );
    }
    return true;
  }

  // Capture before hiding the old section. Restore synchronously after rendering the new one,
  // so an explicit finding, draft or Cards jump made by the caller always has the last word.
  function leaveView(view) {
    if (busy || !bootDone) return;
    const section = $(VIEW_SECTIONS[view]);
    const from = section.contains(document.activeElement) ? document.activeElement : focusNet.previous();
    const entry = { y: window.scrollY, control: section.contains(from) ? from : null };
    if (view === "switches") {
      const row = $("swRows").querySelector("tr.selected[data-row]");
      entry.left = grid.scrollLeft;
      if (row) {
        entry.row = row.dataset.row;
        entry.top = row.getBoundingClientRect().top;
        entry.key = row.contains(from) ? from.dataset.key : null;
      }
    }
    visits.set(view, entry);
  }

  function enterView(view) {
    if (busy || !bootDone) return; // run() and the restore dialog place focus themselves.
    const entry = visits.get(view);
    let y = entry?.y || 0;
    let target = entry?.control;
    if (view === "switches") {
      grid.scrollLeft = entry?.left || 0;
      if (entry?.row) {
        const row = $("swRows").querySelector("tr.selected[data-row]");
        if (row && row.dataset.row === entry.row && !row.hidden) {
          const inputs = [...row.querySelectorAll("input[data-key]")].filter(canFocus);
          target = inputs.find((n) => n.dataset.key === entry.key) || inputs[0];
          y = window.scrollY + row.getBoundingClientRect().top - entry.top;
        } else {
          y = 0; // removed, replaced or filtered
          target = null;
        }
      }
    }
    window.scrollTo(0, y);
    const title = $("viewTitle");
    if (canFocus(target) && target.closest("#swRows")) {
      focusCell(target);
      return;
    }
    const box = canFocus(target) && target.getBoundingClientRect();
    const visible = box && box.top >= inset && box.top < window.innerHeight;
    // A page scrolled by hand may have no focused control to return to. Keep the active
    // navigation item in reach instead of focusing an off-screen heading.
    const atHeading = !y || title.getBoundingClientRect().bottom >= inset;
    const destination = visible ? target : atHeading ? title : $(VIEW_RAIL[view]);
    destination.focus({ preventScroll: true });
    if (!y && title.getBoundingClientRect().bottom > window.innerHeight) title.scrollIntoView({ block: "start" });
  }

  // Measure sticky chrome, including a wrapped status message on the stacked rail. Native Tab,
  // skip links and scrollIntoView get the same safe area as keyboard moves between rows.
  const applyBar = document.querySelector(".ed-apply");
  let inset = 0;
  function measureChrome() {
    const height = getComputedStyle(header).position === "sticky" ? header.offsetHeight : 0;
    const band = stacked.matches && getComputedStyle(rail).position === "sticky" ? rail.offsetHeight : 0;
    const style = document.documentElement.style;
    style.setProperty("--header-h", height + "px");
    inset = height + band + 8;
    style.setProperty("--wa-inset", inset + "px");
    style.setProperty("--wa-footer", (applyBar.offsetHeight ? applyBar.offsetHeight + 24 : 0) + "px");
    checkCell();
  }
  function keepVisible(cell) {
    const box = cell.getBoundingClientRect();
    const bounds = grid.getBoundingClientRect();
    if (!box.width || !box.height) return;
    const bar = stacked.matches ? rail : header;
    const top = getComputedStyle(bar).position === "sticky"
      ? Math.max(inset, bar.getBoundingClientRect().bottom + 6) : inset;
    const delta = box.top < top ? Math.floor(box.top - top) : Math.max(0, Math.ceil(box.bottom - window.innerHeight + 8));
    if (delta) window.scrollBy(0, delta);
    // Tab may have scrolled an address underneath the frozen identity cells.
    if (cell.dataset.key === "HOSTNAME") return;
    const row = cell.closest("tr");
    const number = row.querySelector(".num").getBoundingClientRect();
    const host = row.querySelector(".c-HOSTNAME")?.getBoundingClientRect();
    const left = number.right + (host?.width || 0) + 4;
    if (box.left < left) grid.scrollLeft -= Math.ceil(left - box.left);
    else if (box.right > bounds.right - 5) {
      // If a phone only fits the identity and one field, slide the whole status out of view.
      const gap = host ? host.left - number.right : 0;
      grid.scrollLeft += Math.ceil(Math.max(gap, box.right - bounds.right + 5));
    }
  }
  function focusCell(cell) {
    if (!cell) return;
    cell.focus({ preventScroll: true });
    if (cell === document.activeElement) keepVisible(cell);
  }
  let frame = 0;
  function checkCell() {
    if (frame || !$("swRows").contains(document.activeElement)) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      const cell = document.activeElement;
      if (cell.matches("#swRows tr[data-row] :is(input[data-key], .sw-ports, .sw-more)")) keepVisible(cell);
    });
  }
  // Native focus scroll can stop underneath the Apply bar when the new target is
  // technically inside the viewport. Keep the keyboard target in the usable area.
  function revealEditor(el, caret = false) {
    if (!el || !$("maintain").contains(el) || applyBar.contains(el)) return;
    requestAnimationFrame(() => {
      if (document.activeElement !== el || !el.offsetHeight) return;
      const box = el.getBoundingClientRect();
      const bottom = Math.min(innerHeight - 8, applyBar.getBoundingClientRect().top - 24);
      if (bottom <= inset + 12) return;
      let from = box.top, to = box.bottom;
      if (caret && el.tagName === "TEXTAREA") {
        // Measure the wrapped prefix as rendered, including blank final lines.
        const style = getComputedStyle(el), mirror = document.createElement("div");
        Object.assign(mirror.style, {
          position: "fixed", visibility: "hidden", left: "0", top: "0", boxSizing: "border-box",
          width: el.clientWidth + "px", padding: style.padding, whiteSpace: style.whiteSpace,
          overflowWrap: style.overflowWrap, tabSize: style.tabSize, font: style.font,
          lineHeight: style.lineHeight, letterSpacing: style.letterSpacing,
        });
        mirror.setAttribute("aria-hidden", "true");
        mirror.textContent = el.value.slice(0, el.selectionEnd) + "\u200b";
        document.body.append(mirror);
        const line = parseFloat(style.lineHeight) || 20;
        const offset = mirror.offsetHeight - parseFloat(style.paddingBottom) - line;
        mirror.remove();
        if (offset < el.scrollTop || offset + line > el.scrollTop + el.clientHeight)
          el.scrollTop = Math.max(0, offset - el.clientHeight / 2);
        from = box.top + el.clientTop + offset - el.scrollTop;
        to = from + line;
      }
      const dy = from < inset || to - from > bottom - inset ? from - inset : Math.max(0, to - bottom);
      if (dy) window.scrollBy(0, dy < 0 ? Math.floor(dy) : Math.ceil(dy));
    });
  }
  $("maintain").addEventListener("focusin", (event) => {
    if (event.target.matches(":focus-visible")) revealEditor(event.target);
  });
  $("swRows").addEventListener("focusin", checkCell);
  window.addEventListener("resize", measureChrome);
  if (typeof ResizeObserver === "function") {
    const chrome = new ResizeObserver(measureChrome);
    chrome.observe(header);
    chrome.observe(rail);
    chrome.observe(applyBar);
    new ResizeObserver(checkCell).observe(grid);
  }
  measureChrome();

  // Column choices affect display only. A finding can reveal its own column before focusing it.
  const choices = new WeakMap();
  const count = el("summary", {});
  const list = el("div", { className: "wa-options" });
  const picker = el("details", { id: "waColumns" }, count, list);
  grid.parentElement.prepend(picker);
  function displayColumn(key, shown) {
    for (const cell of $("swTable").getElementsByClassName("c-" + key)) cell.hidden = !shown;
  }
  function setColumn(key, shown) {
    const hidden = choices.get(current());
    if (shown) hidden.delete(key);
    else hidden.add(key);
    displayColumn(key, shown);
    updateCount();
    updateScrollHint(grid);
  }
  function updateCount() {
    const boxes = list.querySelectorAll("input");
    const shown = [...boxes].filter((n) => n.checked).length;
    count.textContent = "Columns · " + shown + " of " + boxes.length;
  }
  function revealColumn(key) {
    if (!choices.get(current())?.has(key)) return;
    const input = [...list.querySelectorAll("input")].find((n) => n.value === key);
    if (input) input.checked = true;
    setColumn(key, true);
  }
  function prepareColumns(cols) {
    const r = current();
    if (!choices.has(r)) choices.set(r, new Set());
    const hidden = choices.get(r);
    // Keep an identity column even for custom templates that omit HOSTNAME.
    const fixed = cols.includes("HOSTNAME") ? "HOSTNAME" : cols[0];
    hidden.delete(fixed);
    picker.hidden = cols.length < 2;
    list.replaceChildren(...cols.map((key) => {
      const box = el("input", { type: "checkbox", value: key, checked: !hidden.has(key), disabled: key === fixed });
      box.addEventListener("change", () => setColumn(key, box.checked));
      return el("label", {}, box, el("span", {}, fieldLabel(key)));
    }));
    for (const key of cols) if (hidden.has(key)) displayColumn(key, false);
    updateCount();
  }

  function nameRow(tr, ports, x) {
    const name = x.host || "no hostname";
    if (ports.getAttribute("aria-description") === name) return;
    ports.setAttribute("aria-description", name);
    tr.querySelector(".sw-more").setAttribute("aria-label", "Row actions, switch " + x.n + ", " + name);
    // Limit leading ellipses to plain hostnames. A bidi change can reorder an invalid value
    // such as "1-zone-2", which the operator must be able to read exactly as entered.
    const host = tr.querySelector("input[data-key=HOSTNAME]");
    if (host) host.classList.toggle("wa-tail", /^[a-z][a-z0-9-]*[a-z0-9]$/i.test(host.value || host.placeholder));
  }
  const back = el("button", { type: "button", className: "wa-row-link wa-back",
    onclick: () => focusSwitchRow(swSelectedId) }, "Back to selected row ↑");
  $("swPanelTitle").after(back);
  function nameActions(actions, detail, title) {
    for (const button of actions.querySelectorAll("button"))
      button.setAttribute("aria-label", button.textContent + ", " + title);
    if (!detail) return;
    back.setAttribute("aria-label", "Back to selected row, " + title);
    const inline = detail.querySelector(".sw-detail-actions");
    for (const button of inline.querySelectorAll("button"))
      button.setAttribute("aria-label", button.textContent + ", " + title);
    inline.append(el("a", { className: "wa-row-link", href: "#swPanelTitle" }, "Checks & preview ↓"));
  }
  function placeMenu(menu, anchor) {
    // A keyboard shortcut can originate several columns away from the row's menu button.
    const at = anchor.getBoundingClientRect();
    const edge = document.documentElement.clientWidth - menu.offsetWidth - 8;
    const below = at.bottom + 4;
    const above = at.top - menu.offsetHeight - 4;
    menu.style.left = Math.max(8, Math.min(edge, at.right - menu.offsetWidth)) + "px";
    menu.style.top = Math.max(8, below + menu.offsetHeight <= window.innerHeight - 8 ? below : above) + "px";
  }
  return { describeRecipe, practiceStatus, leaveView, enterView, revealEditor, focusCell, prepareColumns, revealColumn, nameRow, nameActions, placeMenu };
})();


// Show common actions next to the switch list. On smaller screens the CSV
// template and export options are one disclosure away and remembered per tab.
(() => {
  const narrow = window.matchMedia("(max-width: 860px)");
  const toggle = $("swOptions"), shelf = $("swTransferPanel");
  let preference;
  function view() {
    const expanded = preference ?? !narrow.matches;
    if (!expanded && shelf.contains(document.activeElement)) toggle.focus();
    toggle.setAttribute("aria-expanded", String(expanded));
    shelf.hidden = !expanded;
  }
  toggle.onclick = () => { preference = shelf.hidden; view(); };
  narrow.addEventListener("change", view);
  view();
})();
