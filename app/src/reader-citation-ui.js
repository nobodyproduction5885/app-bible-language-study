import { prepareReaderCitation, preparePassageCitation, READER_CITATION_ROLES } from "./reader-citation-session.js";
import { createPersistentReaderCitationSession } from "./reader-citation-persistence.js";
import { uiActionContract } from "./ui-contracts.js";
import { featureAccess } from "./feature-profiles.js";
import { createTheoryProofView } from "./views/theory-proof-view.js";
import { createTheoryManagerView } from "./views/theory-manager-view.js";
import { createAuthoredTheoryCommand, projectAuthoringPicker, selectedAuthoringTopic, GENERAL_TOPIC_QUESTION } from "./theory-authoring.js";
import { currentDetailIntent, isDetailIntentCurrent } from "./dom.js";

export async function createReaderCitationUI(ctx, storage, { recoveryOnly = false } = {}) {
  if (ctx.state.featureProfile.id !== "lab" || !ctx.isFeatureEnabled("theory-collector")) return null;
  const session = await createPersistentReaderCitationSession({ profile: "lab", storage });
  if (recoveryOnly) return Object.freeze({ flush: session.flush, portability: session.portability });
  const showProof = createTheoryProofView(ctx, session);
  const topicChoice = { id: null };
  const showManager = createTheoryManagerView(ctx, session, { showProof, topicChoice, onChange: refresh });
  const commandBar = document.querySelector('.chapter-actions[data-reader-command-bar="true"]');
  const collect = button("Collect citations", () => chooseTheory(null, collect));
  collect.id = "collectCitations";
  collect.dataset.uiAction = "collect-citations";
  collect.dataset.featureId = "theory-collector";
  collect.dataset.featureAccess = featureAccess(ctx.state.featureProfile, "theory-collector");
  collect.classList.add("reader-collector-control");
  commandBar.querySelector(".action-group").append(collect);
  const review = button(uiActionContract("review-proof").label, () => {
    const { working } = session.getSnapshot();
    const active = working.theory_versions.find(version => version.id === working.active_theory_version_id);
    const current = working.current_versions.find(version => version.theory_id === active?.theory_id);
    if (current) showProof(current.theory_version_id, review);
    else chooseTheory(null, review, id => {
      const version = session.getSnapshot().working.current_versions.find(item => item.theory_id === id);
      showProof(version.theory_version_id, review);
    });
  });
  review.id = "reviewProof"; review.dataset.uiAction = "review-proof";
  review.dataset.featureId = "theory-collector"; review.dataset.featureAccess = collect.dataset.featureAccess;
  commandBar.querySelector(".action-group").append(review);
  const manage = button(uiActionContract("manage-theories").label, () => showManager(manage));
  manage.id = "manageTheories"; manage.dataset.uiAction = "manage-theories";
  manage.dataset.featureId = "theory-collector"; manage.dataset.featureAccess = collect.dataset.featureAccess;
  commandBar.querySelector(".action-group").append(manage);
  const historyUndo = button("Undo citation change", () => {
    session.undo(); clearFeedback(); refresh(); restoreFocus = collect; focusBack();
  });
  historyUndo.hidden = true;
  commandBar.querySelector(".action-group").append(historyUndo);
  const persistencePanel = document.createElement("div");
  persistencePanel.className = "reader-citation-persistence";
  const persistenceMessage = document.createElement("span");
  persistenceMessage.setAttribute("role", "status");
  const recover = button("Reset Lab theories", async () => {
    recover.disabled = true;
    try { await session.recover(); }
    catch { /* The persistent session supplies the visible failure diagnostic. */ }
    finally { clearFeedback(); recover.disabled = false; refresh(); restoreFocus = collect; focusBack(); }
  });
  persistencePanel.append(persistenceMessage, recover);
  commandBar.append(persistencePanel);
  const row = document.createElement("div");
  row.className = "reader-collector-row";
  row.hidden = true;
  row.setAttribute("role", "group");
  row.setAttribute("aria-label", "Citation collector");
  commandBar.append(row);
  const dialog = document.createElement("dialog");
  dialog.className = "reader-citation-picker";
  dialog.setAttribute("aria-label", "Choose theory");
  const feedback = document.createElement("div");
  feedback.className = "reader-citation-feedback";
  feedback.setAttribute("role", "region");
  feedback.setAttribute("aria-label", "Citation confirmation");
  feedback.hidden = true;
  document.body.append(dialog, feedback);
  const studyPane = document.querySelector("#detailPane");
  const studyContent = document.querySelector("#detailContent");
  studyContent.classList.add("reader-citation-scroll-reserve");
  let studyReserve = 0;
  let studyScrollOffset = studyContent.scrollTop;
  let feedbackInvoker = null;
  let restoreFocus = collect;
  let focusAfterClose = true;
  const roleLabel = (role) => Object.keys(READER_CITATION_ROLES).find((label) => READER_CITATION_ROLES[label] === role) || role;
  function button(label, action) {
    const node = document.createElement("button");
    node.type = "button"; node.textContent = label; node.className = "reader-citation-control";
    node.addEventListener("click", action);
    return node;
  }
  function focusBack(invoker = restoreFocus) {
    const drawerOpen = matchMedia("(max-width: 768px)").matches && studyPane.classList.contains("visible");
    const usable = node => node?.isConnected && node.getClientRects().length && !node.closest("[inert], [hidden], [aria-hidden='true']") &&
      (!drawerOpen || studyPane.contains(node));
    const candidates = drawerOpen ? [invoker, document.querySelector("#hideStudyWorkspace")] : [invoker, document.querySelector("#showStudyWorkspace"), collect];
    const target = candidates.find(usable);
    target?.focus({ preventScroll: true });
  }
  dialog.addEventListener("close", () => { if (focusAfterClose) focusBack(); focusAfterClose = true; });
  function publish() {
    // Immutable event snapshot for Lab integrations; storage stays in the adapter.
    commandBar.dispatchEvent(new CustomEvent("reader-citations-changed", { bubbles: true, detail: session.getSnapshot() }));
  }
  function syncActions() {
    const { collecting } = session.getSnapshot();
    document.querySelectorAll('[data-reader-citation-action]').forEach((node) => {
      const action = uiActionContract(collecting ? "add-citation" : "cite");
      node.textContent = action.label; node.dataset.uiAction = action.id;
      if (node.dataset.captureUnavailable === "true") node.setAttribute("aria-label", action.label + ": " + node.title);
      else node.removeAttribute("aria-label");
    });
  }
  document.querySelector("#detailContent").addEventListener("detail:restore", syncActions);
  function updatePersistence() {
    const { working, persistence } = session.getSnapshot();
    const undone = new Set(working.citation_history.filter(entry => entry.kind === "undo_citation_mutation").map(entry => entry.undo_of));
    historyUndo.hidden = !working.citation_history.some(entry => entry.kind !== "undo_citation_mutation" && !undone.has(entry.command_id));
    persistencePanel.dataset.persistenceStatus = persistence.status;
    persistenceMessage.textContent = persistence.diagnostic || (persistence.status === "saving" ? "Saving Lab theories…" : "Lab theories saved on this device · Back up user theory data in My Data");
    recover.hidden = !["blocked", "error"].includes(persistence.status);
    recover.disabled = persistence.recovering;
    collect.disabled = persistence.recovering;
    review.disabled = persistence.recovering;
    manage.disabled = persistence.recovering;
    historyUndo.disabled = persistence.recovering;
    for (const node of [...row.querySelectorAll("button"), ...feedback.querySelectorAll("button"),
      ...document.querySelectorAll("[data-reader-citation-action]")]) {
      node.disabled = persistence.recovering || node.dataset.captureUnavailable === "true";
    }
  }
  function preserveViewport(update) {
    const viewport = { x: window.scrollX, y: window.scrollY };
    const reader = document.querySelector("#chapterContent"), readerScroll = reader.scrollTop;
    const study = studyContent, studyScroll = study.getClientRects().length ? study.scrollTop : studyScrollOffset;
    update();
    commandBar.getBoundingClientRect();
    reader.scrollTop = readerScroll;
    reserveStudyOffset(studyScroll);
    if (study.getClientRects().length) study.scrollTop = studyScroll;
    studyScrollOffset = studyScroll;
    window.scrollTo({ left: viewport.x, top: viewport.y, behavior: "instant" });
  }
  function reserveStudyOffset(scroll) {
    // A shrinking/dismissed footer must not clamp a bottom-of-list offset.
    // Retain only the empty tail needed for that exact offset, never source DOM.
    // Hidden Study has no measured capacity; keep enough until its owner restores
    // the saved offset on reopen, then trim the reservation to the visible size.
    const naturalMaximum = Math.max(0, studyContent.scrollHeight - studyContent.clientHeight - studyReserve);
    const needed = Math.max(0, Math.ceil(scroll - naturalMaximum));
    if (needed !== studyReserve) {
      studyReserve = needed;
      studyContent.style.setProperty("--reader-citation-scroll-reserve", needed + "px");
    }
  }
  studyContent.addEventListener("scroll", () => {
    if (!studyContent.getClientRects().length) return;
    studyScrollOffset = studyContent.scrollTop;
    reserveStudyOffset(studyScrollOffset);
  });
  function placeFeedback() {
    if (feedback.hidden) return;
    const active = feedback.contains(document.activeElement) ? document.activeElement : null;
    const studyVisible = !studyPane.inert && studyPane.getClientRects().length &&
      document.documentElement.dataset.studyWorkspaceHidden !== "true" &&
      (!matchMedia("(max-width: 768px)").matches || studyPane.classList.contains("visible"));
    feedback.dataset.placement = studyVisible ? "study" : "reader";
    if (studyVisible) {
      // A flex footer reserves its own space outside the unchanged Study
      // scrollport and history nodes. Nothing floats over passage content.
      if (feedback.parentElement !== studyPane) studyPane.append(feedback);
    } else {
      // With Study closed, keep the same confirmation in normal Reader flow,
      // immediately after the cited/context verse, reachable by scrolling/Tab.
      const verse = feedbackInvoker?.closest(".verse-row") || document.querySelector(".reader-context-verse, .reader-context-word, .reader-context-phrase")?.closest(".verse-row");
      const anchor = verse?.isConnected ? verse : commandBar;
      if (anchor.nextElementSibling !== feedback) anchor.after(feedback);
    }
    active?.focus({ preventScroll: true });
  }
  const placementChanged = () => preserveViewport(placeFeedback);
  const placementObserver = new MutationObserver(placementChanged);
  placementObserver.observe(studyPane, { attributes: true, attributeFilter: ["class", "inert", "aria-hidden"] });
  placementObserver.observe(document.documentElement, { attributes: true, attributeFilter: ["data-study-workspace-hidden"] });
  placementObserver.observe(document.querySelector("#chapterContent"), { childList: true });
  placementObserver.observe(studyContent, { childList: true });
  window.addEventListener("resize", placementChanged);
  function dismissFeedback() {
    preserveViewport(() => { feedback.hidden = true; focusBack(feedbackInvoker); });
  }
  function clearFeedback() {
    preserveViewport(() => { feedback.hidden = true; feedback.replaceChildren(); });
  }
  function refresh() {
    preserveViewport(() => {
      const { working, collecting } = session.getSnapshot();
      updatePersistence();
      row.hidden = !collecting;
      row.replaceChildren();
      if (collecting) {
        const text = document.createElement("span");
        text.className = "reader-collector-theory";
        text.textContent = "Collecting for: " + working.theory_versions.find((v) => v.id === working.active_theory_version_id).statement;
        row.append(text);
        for (const [label, role] of Object.entries(READER_CITATION_ROLES)) {
          const choice = button(label, () => { session.role(role); refresh(); row.querySelector(`[data-role="${role}"]`).focus({ preventScroll: true }); });
          choice.dataset.role = role;
          choice.setAttribute("aria-pressed", String(working.active_role === role));
          row.append(choice);
        }
        row.append(button("Done", () => { session.done(); refresh(); collect.focus({ preventScroll: true }); }));
      }
      syncActions();
    });
    publish();
  }
  function confirmation(outcome, reference) {
    preserveViewport(() => {
      feedback.replaceChildren(); feedback.hidden = false;
      const status = document.createElement("span");
      status.setAttribute("role", "status");
      const citation = session.getSnapshot().working.citations.find((c) => c.id === outcome.result_id);
      const prefix = outcome.outcome === "duplicate_citation" ? "Already cited " : outcome.outcome === "unchanged" ? "Role unchanged " :
        outcome.command?.type === "change_citation_role" ? "Updated " : "Added ";
      status.textContent = prefix + reference + " · " + roleLabel(citation.role);
      feedback.append(status);
      feedback.append(button("Change", () => {
        const choices = document.createElement("div"); choices.className = "reader-citation-roles";
        choices.setAttribute("role", "group"); choices.setAttribute("aria-label", "Citation role");
        for (const [label, role] of Object.entries(READER_CITATION_ROLES)) choices.append(button(label, () => {
          const changed = session.change(citation.id, role); refresh(); confirmation({ ...changed, result_id: citation.id }, reference);
          feedback.querySelector("button").focus({ preventScroll: true });
        }));
        preserveViewport(() => { feedback.querySelector(".reader-citation-roles")?.remove(); feedback.append(choices); });
        choices.querySelector("button").focus({ preventScroll: true });
      }));
      if (outcome.outcome === "applied") feedback.append(button("Undo", () => {
        session.undo(); refresh();
        preserveViewport(() => { status.textContent = "Citation change undone"; feedback.replaceChildren(status, button("Dismiss", dismissFeedback)); });
        focusBack(feedbackInvoker);
      }));
      feedback.append(button("Dismiss", dismissFeedback));
      placeFeedback();
    });
  }
  function save(capture, reference, theoryId = null) {
    feedbackInvoker = restoreFocus;
    const result = session.add(capture, theoryId); refresh(); confirmation(result, reference); focusBack();
  }
  function chooseTheory(pending, invoker, onChoose = null) {
    restoreFocus = invoker; dialog.replaceChildren();
    const heading = document.createElement("h2"); heading.textContent = "Choose theory";
    const note = document.createElement("p"); note.textContent = "Lab only · Saved on this device. User theory and review data can be backed up in My Data.";
    dialog.append(heading, note);
    const label = document.createElement("label"); label.textContent = "Search theories";
    const search = document.createElement("input"); search.type = "search"; search.autocomplete = "off";
    search.placeholder = "Statement or topic question"; label.append(search); dialog.append(label);
    const results = document.createElement("div"); results.className = "reader-citation-choices";
    const count = document.createElement("p"); count.setAttribute("role", "status");
    dialog.append(count, results);
    const pendingIsCurrent = () => {
      if (!pending?.isCurrent || pending.isCurrent()) return true;
      count.textContent = "Citation unavailable: the passage surface changed. Cancel and cite the current passage again.";
      return false;
    };
    const selectTheory = id => {
        if (!pendingIsCurrent()) return;
        const { working } = session.getSnapshot();
        topicChoice.id = working.theories.find(theory => theory.id === id).topic_id;
        if (onChoose) focusAfterClose = false;
        preserveViewport(() => dialog.close());
        if (onChoose) { restoreFocus = null; onChoose(id); }
        else if (pending) save(pending.capture, pending.reference, id);
        else { session.collect(id); refresh(); restoreFocus = row.querySelector("button"); focusBack(); }
    };
    const filter = () => {
      results.replaceChildren();
      const choices = projectAuthoringPicker(session.getSnapshot().working, search.value);
      count.textContent = choices.length ? choices.length + (choices.length === 1 ? " theory" : " theories") + " · Active, pinned, recent, then remaining" : "No matching theories";
      for (const { theory, topic, version, group } of choices) {
        const entry = document.createElement("div"); entry.className = "reader-citation-choice";
        const metadata = document.createElement("p");
        metadata.textContent = (group === "remaining" ? "" : group[0].toUpperCase() + group.slice(1) + " · ") + topic.question;
        const choice = button(version.statement, () => selectTheory(theory.id));
        choice.dataset.theoryId = theory.id;
        entry.append(metadata, choice); results.append(entry);
      }
    };
    search.addEventListener("input", filter); filter();
    dialog.addEventListener("keydown", navigateChoices);
    function navigateChoices(event) {
      const choices = [...results.querySelectorAll("[data-theory-id]")];
      const index = choices.indexOf(document.activeElement);
      let next = null;
      if (event.target === search && event.key === "ArrowDown") next = choices[0];
      if (index >= 0) {
        if (event.key === "ArrowDown") next = choices[index + 1] || choices[0];
        if (event.key === "ArrowUp") next = index ? choices[index - 1] : search;
        if (event.key === "Home") next = choices[0];
        if (event.key === "End") next = choices.at(-1);
      }
      if (next) { event.preventDefault(); next.focus(); }
    }
    dialog.addEventListener("close", () => dialog.removeEventListener("keydown", navigateChoices), { once: true });
    if (pending) {
      const form = document.createElement("form"); form.className = "reader-citation-create"; form.hidden = true;
      const statementLabel = document.createElement("label"); statementLabel.textContent = "Theory statement";
      const statement = document.createElement("textarea"); statement.required = true; statement.rows = 3;
      statementLabel.append(statement);
      const topicLabel = document.createElement("label"); topicLabel.textContent = "Topic";
      const topic = document.createElement("select"), { working } = session.getSnapshot();
      topic.setAttribute("aria-label", "Topic");
      for (const item of working.topics) { const option = document.createElement("option"); option.value = item.id; option.textContent = item.question; topic.append(option); }
      if (!working.topics.length) { const option = document.createElement("option"); option.value = ""; option.textContent = GENERAL_TOPIC_QUESTION; topic.append(option); }
      topic.value = selectedAuthoringTopic(working, topicChoice.id)?.id || "";
      topic.addEventListener("change", () => { topicChoice.id = topic.value || null; });
      topicLabel.append(topic);
      const error = document.createElement("p"); error.setAttribute("role", "status");
      const create = document.createElement("button"); create.type = "submit"; create.className = "reader-citation-control"; create.textContent = "Create and cite";
      form.append(statementLabel, topicLabel, error, create);
      form.addEventListener("submit", event => {
        event.preventDefault();
        if (!pendingIsCurrent()) return;
        try {
          const command = createAuthoredTheoryCommand(session.getSnapshot().working, { statement: statement.value,
            topic_id: topic.value || null, topic_question: GENERAL_TOPIC_QUESTION });
          session.execute(command);
          selectTheory(command.theory_id); // The original pending capture is never rebuilt from a changed selection.
        } catch (failure) { error.textContent = failure.message; }
      });
      const expand = button("Create theory", () => {
        form.hidden = false; expand.setAttribute("aria-expanded", "true");
        statement.focus({ preventScroll: true }); statement.scrollIntoView({ block: "nearest" });
      });
      expand.setAttribute("aria-expanded", "false");
      dialog.append(expand, form);
    }
    dialog.append(button("Cancel", () => preserveViewport(() => dialog.close())));
    preserveViewport(() => { dialog.showModal(); search.focus({ preventScroll: true }); });
  }
  function captureAction({ capture, reference, invoker, beforeOpen, isCurrent, onUnavailable, targetType }) {
    const node = button(uiActionContract(session.getSnapshot().collecting ? "add-citation" : "cite").label, () => {
      if (isCurrent && !isCurrent()) {
        onUnavailable?.("The passage surface changed. Reopen it to cite the current passage.");
        return;
      }
      beforeOpen?.(); restoreFocus = invoker || node;
      if (session.getSnapshot().collecting) save(capture, reference);
      else {
        const intent = currentDetailIntent();
        chooseTheory({ capture, reference, isCurrent: isCurrent ? () => isCurrent() && isDetailIntentCurrent(intent) : null }, restoreFocus);
      }
    });
    node.dataset.readerCitationAction = targetType || capture.input?.target.target_type || "unavailable";
    node.dataset.uiAction = session.getSnapshot().collecting ? "add-citation" : "cite";
    node.classList.add("ui-action-control", "reader-citation-action");
    if (capture.status !== "available") { node.dataset.captureUnavailable = "true"; node.disabled = true; node.title = capture.reason; node.setAttribute("aria-label", node.textContent + ": " + capture.reason); }
    if (session.getSnapshot().persistence.recovering) node.disabled = true;
    return node;
  }
  function action({ target, quote, ...options }) {
    return captureAction({ ...options, targetType: target?.target_type, capture: prepareReaderCitation({ target, quote,
      verseBook: ctx.state.verseBook, packageManifest: ctx.state.packageManifest }) });
  }
  function passageAction({ translationId, reference, verses, verseBook, surface, isCurrent }) {
    const capture = preparePassageCitation({ translationId, reference, verses, verseBook, packageManifest: ctx.state.packageManifest });
    const tools = document.createElement("div"); tools.className = "study-citation-tools";
    tools.dataset.scriptureCitationSurface = surface;
    const reason = document.createElement("span"); reason.className = "study-citation-unavailable";
    reason.setAttribute("role", "status");
    const onUnavailable = message => { reason.textContent = message; reason.hidden = false; };
    const ref = capture.input?.target.reference;
    const label = ref ? `${verseBook.book.name || ref.book_id} ${ref.chapter}:${ref.verse_start}${ref.verse_end === ref.verse_start ? "" : "–" + ref.verse_end}` : "Scripture";
    const node = captureAction({ capture, reference: label, isCurrent, onUnavailable });
    reason.hidden = capture.status === "available";
    if (!reason.hidden) onUnavailable(capture.reason);
    tools.append(node, reason);
    return tools;
  }
  let importOrigin = session.getSnapshot().working.import_origin;
  session.subscribe(snapshot => {
    if (snapshot.working.import_origin !== importOrigin) {
      importOrigin = snapshot.working.import_origin;
      clearFeedback();
      refresh(); // Imported authority restarts collector mode without rerendering Scripture.
    } else { preserveViewport(updatePersistence); publish(); }
  });
  refresh();
  return Object.freeze({ action, passageAction, flush: session.flush, portability: session.portability });
}
