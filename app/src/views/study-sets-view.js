import { setDetail, option } from "../dom.js";
import { resolveScripturePassage } from "../data-service.js";
import { DETAIL_VIEW_IDS } from "../ui-contracts.js";
import { STUDY_SETS } from "../study-set-fixtures.js";
import { validateStudySet, reviewedParallelPairs, resolveStudyMember, passageWordDifferences, groupDifferenceRuns, formatResolvedStudyPassages } from "../study-sets.js";
import { captureScriptureSurface } from "./scripture-citation-surface.js";

function element(tag, className = "", text = null) {
  const node = document.createElement(tag);
  node.className = className;
  if (text !== null) node.textContent = text;
  return node;
}
function button(label, action) {
  const node = element("button", "study-set-button", label);
  node.type = "button"; node.addEventListener("click", action); return node;
}
function field(label, control) {
  const node = element("label", "study-set-field");
  node.append(element("span", "", label), control); return node;
}

export function createStudySetsView(ctx) {
  const instances = new WeakSet();
  return function showStudySets() {
    const current = document.querySelector("#detailContent > .study-sets-view");
    if (current && instances.has(current)) return current;
    const wrap = element("section", "study-sets-view");
    wrap.dataset.detailRestore = "true";
    wrap.setAttribute("aria-label", "Study Sets browser");
    const sets = STUDY_SETS.filter(set => validateStudySet(set).valid);
    const setChoice = element("select"), groupChoice = element("select"), translation = element("select");
    setChoice.setAttribute("aria-label", "Study set"); groupChoice.setAttribute("aria-label", "Study group"); translation.setAttribute("aria-label", "Study Sets edition");
    for (const set of sets) setChoice.append(option(set.set_id, set.title));
    // Prefer useful reviewed content without reordering or changing source metadata.
    const initialSet = sets.find(set => set.status !== "provisional_fixture" && set.groups.some(group => reviewedParallelPairs(group, ctx.state.translationId).length)) || sets[0];
    if (initialSet) setChoice.value = initialSet.set_id;
    for (const item of ctx.state.manifest?.translations || []) translation.append(option(item.id, `${item.code} · ${item.name}`));
    translation.value = ctx.state.translationId;
    const intro = element("p", "study-set-notice"), review = element("p", "study-set-review");
    const quickStart = element("section", "study-set-quick-start"), quickActions = element("div", "study-set-actions");
    quickStart.setAttribute("aria-label", "Reviewed comparisons");
    quickStart.append(element("h4", "", "Reviewed comparisons"),
      element("p", "study-set-quick-note", "Choose a group to open its first reviewed pair. Other pairs remain below. Availability depends on the selected edition."), quickActions);
    const choices = element("div", "study-set-choices");
    choices.append(field("Set", setChoice), field("Group", groupChoice), field("Edition for these passages", translation));
    const members = element("ul", "study-set-members"), compareActions = element("div", "study-set-actions");
    const status = element("p", "study-set-status", "Choose a passage to read here without moving the Reader.");
    status.setAttribute("role", "status"); status.setAttribute("aria-live", "polite");
    const output = element("div", "study-set-output");
    wrap.append(quickStart, intro, choices, review, members, compareActions, status, output);
    let generation = 0, pending = false, lastRequest = null;
    const selectedSet = () => sets.find(set => set.set_id === setChoice.value);
    const selectedGroup = () => selectedSet()?.groups.find(group => group.group_id === groupChoice.value);
    const referenceLabel = member => `${ctx.findBook(member.book_id)?.name || member.book_id} ${member.segments.map(s => `${s.chapter}:${s.verse_start}${s.verse_end === s.verse_start ? "" : "–" + s.verse_end}`).join("; ")}`;
    function clear() {
      generation += 1; pending = false; lastRequest = null;
      output.replaceChildren(); output.removeAttribute("aria-busy");
      status.textContent = "Choose a passage to read here without moving the Reader.";
    }
    function renderGroup() {
      clear(); members.replaceChildren(); compareActions.replaceChildren();
      const group = selectedGroup();
      if (!group) return;
      review.textContent = group.members.length === 1 && group.review.status === "reviewed"
        ? group.review.note
        : `${group.review.status === "reviewed" ? "Editorial relationship review" : "Relationships need review"}: ${group.review.note}`;
      for (const member of group.members) {
        const row = element("li", "study-set-member");
        row.append(element("span", "study-set-relation", member.relation === "related" ? "Related · not a direct parallel" : member.relation === "parallel" ? (group.review.status === "reviewed" ? "Reviewed parallel" : "Parallel · needs review") : "Anchor"), button(`Open ${referenceLabel(member)}`, () => void load([member])));
        members.append(row);
      }
      const pairs = reviewedParallelPairs(group, translation.value);
      for (const pair of pairs) compareActions.append(button(`Compare ${referenceLabel(pair[0])} with ${referenceLabel(pair[1])}`, () => void load(pair)));
      if (!pairs.length) compareActions.append(element("p", "study-set-notice", group.review.comparison_editions
        ? "A complete reviewed comparison is unavailable in this edition. Open an individual passage or choose another edition."
        : "No reviewed parallel comparison in this group. Open individual passages to read them."));
    }
    function renderSet(retainGroup = false) {
      const set = selectedSet();
      const previousGroup = groupChoice.value;
      intro.textContent = set ? `${set.status === "provisional_fixture" ? "Provisional test fixture. " : set.status === "needs_review" ? "Recovered source · relationships need review. " : ""}${set.description || ""}` : "No valid Study Sets are available.";
      groupChoice.replaceChildren(...(set?.groups || []).map(group => option(group.group_id,
        group.category === "teaching_context" ? group.title + " (teaching context)" : group.title)));
      const reviewedGroups = (set?.groups || []).filter(group => reviewedParallelPairs(group, translation.value).length);
      if (retainGroup) groupChoice.value = previousGroup;
      else if (reviewedGroups.length) groupChoice.value = reviewedGroups[0].group_id;
      quickActions.replaceChildren(); quickStart.hidden = reviewedGroups.length === 0;
      for (const group of reviewedGroups) {
        const shortcut = button(group.title, () => {
          groupChoice.value = group.group_id;
          renderGroup();
          const pair = reviewedParallelPairs(selectedGroup(), translation.value)[0];
          if (pair) void load(pair, { revealFrom: shortcut });
        });
        shortcut.dataset.studyGroup = group.group_id;
        quickActions.append(shortcut);
      }
      renderGroup();
    }
    setChoice.addEventListener("change", () => renderSet());
    groupChoice.addEventListener("change", renderGroup);
    translation.addEventListener("change", () => renderSet(true));
    function interrupted(message) {
      pending = false; output.removeAttribute("aria-busy"); output.replaceChildren(); status.textContent = message;
      if (lastRequest) output.append(button("Reload passages", () => void load(lastRequest)));
    }
    async function load(requested, { revealFrom = null } = {}) {
      const current = ++generation, edition = translation.value;
      const lifetime = captureScriptureSurface(ctx, wrap);
      lastRequest = requested; pending = true; output.replaceChildren(); output.setAttribute("aria-busy", "true");
      status.textContent = "Loading the selected local edition…";
      try {
        const resolved = await Promise.all(requested.map(member => resolveStudyMember(member, edition, ctx.state.manifest, resolveScripturePassage)));
        if (current !== generation) return;
        if (!lifetime.isPendingCurrent()) {
          if (wrap.isConnected) interrupted("The Reader or Study context changed while loading. Reload passages to continue.");
          return;
        }
        pending = false; output.removeAttribute("aria-busy");
        const allAvailable = resolved.every(result => result.status === "available");
        status.textContent = allAvailable
          ? (requested.length === 2
            ? `Comparing ${referenceLabel(requested[0])} and ${referenceLabel(requested[1])} in ${edition.toUpperCase()}. Reader location unchanged.`
            : "Passage opened in Study. Reader location unchanged.")
          : "Some passages are unavailable. No translation was substituted.";
        renderPassages(requested, resolved, edition);
        // Reveal shortcut results only in Study; never scroll the Reader or steal
        // focus after the user has moved to another control while loading.
        if (revealFrom && (document.activeElement === revealFrom || document.activeElement === document.body)) {
          const scroller = wrap.closest("#detailContent");
          if (scroller) {
            scroller.scrollTop += status.getBoundingClientRect().top - scroller.getBoundingClientRect().top - scroller.clientTop;
            output.querySelector("select")?.focus({ preventScroll: true });
          }
        }
      } catch {
        if (current === generation && lifetime.isPendingCurrent()) interrupted("Passages could not be loaded. Try again.");
      }
    }
    function renderPassages(requested, resolved, edition) {
      const info = ctx.state.manifest.translations.find(item => item.id === edition);
      const controls = element("div", "study-set-actions"), columns = element("div", "study-set-columns");
      const layout = element("select"); layout.setAttribute("aria-label", "Passage layout");
      layout.append(option("auto", "Auto · fit available width"), option("side", "Side by side · scroll if narrow"), option("stacked", "Stacked reading"));
      layout.addEventListener("change", () => { columns.dataset.layout = layout.value; });
      columns.dataset.layout = "auto";
      const diff = element("input"); diff.type = "checkbox";
      const verses = resolved.map(result => result.segments?.flatMap(segment => segment.verses) || []);
      const comparison = requested.length === 2 && resolved.every(result => result.status === "available");
      const differences = comparison ? passageWordDifferences(...verses.map(items => items.map(verse => verse.text).join("\n"))) : null;
      const displayRuns = differences?.available ? [groupDifferenceRuns(differences.left), groupDifferenceRuns(differences.right)] : null;
      diff.disabled = !differences?.available;
      if (requested.length === 2) {
        controls.append(field("Layout", layout), field("Show word differences (reading aid)", diff));
        output.append(element("p", "study-set-layout-note", "Select Side by side to keep two columns even in a narrow Study pane; scroll horizontally inside the comparison when needed."));
        output.append(element("p", "study-set-notice", "Passage-level comparison in one edition. Thin underlines group adjacent wording differences, not source-token alignment or interpretive authority. Uncheck for plain reading."));
        if (differences && !differences.available) output.append(element("p", "study-set-notice", differences.reason));
      }
      // Only complete displayed passages in the selected local edition may be copied.
      const complete = resolved.length === requested.length && resolved.every(result => result.status === "available");
      const copyButton = button(requested.length === 2 ? "Copy comparison" : "Copy passage", () => void copyPassages());
      copyButton.disabled = !complete;
      const copyStatus = element("p", "study-set-copy-status");
      copyStatus.setAttribute("role", "status");
      copyStatus.setAttribute("aria-live", "polite");
      copyStatus.hidden = true;
      const manual = element("textarea", "study-set-copy-fallback");
      manual.readOnly = true; manual.rows = 6; manual.hidden = true;
      manual.setAttribute("aria-label", "Select and copy Study Sets passages");
      const requestGeneration = generation;
      const lifetime = captureScriptureSurface(ctx, wrap);
      const stillCurrent = () => requestGeneration === generation && translation.value === edition
        && lifetime.isPendingCurrent() && output.contains(copyButton);
      let copying = false;
      async function copyPassages() {
        if (!complete || copying || !stillCurrent()) return;
        const copiedText = formatResolvedStudyPassages({
          members: requested, results: resolved, editionId: edition,
          editionLabel: (info?.code || edition) + " · " + (info?.name || edition),
          referenceLabels: requested.map(referenceLabel), licenseNote: info?.license_note || "",
        });
        if (!copiedText) return;
        copying = true; copyButton.disabled = true;
        manual.value = ""; manual.hidden = true;
        copyStatus.hidden = false; copyStatus.textContent = "Copying selected passages…";
        try {
          let result;
          try { result = await ctx.platform?.files?.copyText(copiedText); }
          catch { /* Clipboard permission refusal: manual-copy fallback below. */ }
          if (!stillCurrent()) return;
          if (result?.status === "copied") {
            copyStatus.textContent = "Selected passages copied.";
          } else {
            manual.value = copiedText; manual.hidden = false;
            manual.focus(); manual.select();
            copyStatus.textContent = "Clipboard unavailable. Copy the highlighted passages manually.";
          }
        } finally {
          copying = false;
          if (stillCurrent()) copyButton.disabled = false;
        }
      }
      controls.append(copyButton);
      output.append(controls, copyStatus, manual, columns);
      const textNodes = [];
      requested.forEach((member, index) => {
        const card = element("article", "study-set-passage");
        card.setAttribute("aria-label", `${referenceLabel(member)} · ${edition}`);
        card.append(element("h4", "", `${referenceLabel(member)} · ${member.relation}`), element("p", "study-set-edition", `${info?.code || edition} · ${info?.name || edition} · edition: ${edition}`));
        if (info?.license_note) card.append(element("p", "study-set-rights", info.license_note));
        columns.append(card);
        const result = resolved[index];
        if (result.status !== "available") {
          card.append(element("p", "study-set-unavailable", result.message || "Passage unavailable in this edition."), button(`Retry ${referenceLabel(member)}`, () => void load(requested))); return;
        }
        let offset = 0;
        for (const segment of result.segments) {
          const passage = element("div", "study-set-segment"); passage.dataset.targetId = segment.target.target_id;
          if (segment.part) passage.append(element("p", "study-set-relation",
            segment.part === "parable" ? "Parable passage" : segment.part === "explanation" ? "Explanation" : "Passage context"));
          for (const verse of segment.verses) {
            const row = element("p", "study-set-verse");
            const words = element("span", "study-set-words", verse.text); words.dir = "auto";
            row.append(element("span", "study-set-verse-label", `${verse.chapter}:${verse.verse} `), words);
            passage.append(row); textNodes.push({ words, text: verse.text, offset, index }); offset += verse.text.length + 1;
          }
          card.append(passage);
        }
      });
      diff.addEventListener("change", () => {
        for (const item of textNodes) {
          item.words.replaceChildren();
          if (!diff.checked || !displayRuns) { item.words.textContent = item.text; continue; }
          let position = 0;
          for (const token of displayRuns[item.index]) {
            const start = Math.max(item.offset, position), end = Math.min(item.offset + item.text.length, position + token.text.length);
            if (end > start) {
              const value = token.text.slice(start - position, end - position);
              item.words.append(token.different ? element("mark", "study-set-difference", value) : document.createTextNode(value));
            }
            position += token.text.length;
          }
        }
      });
    }
    wrap.addEventListener("detail:restore", () => {
      if (pending) { generation += 1; interrupted("Loading was interrupted while you were away. Reload passages to continue."); }
    });
    renderSet();
    setDetail("Study Sets", wrap, { viewId: DETAIL_VIEW_IDS.studySets, lock: true, invoker: document.activeElement });
    instances.add(wrap);
    requestAnimationFrame(() => { if (wrap.isConnected) (quickActions.querySelector("button") || setChoice).focus({ preventScroll: true }); });
    return wrap;
  };
}
