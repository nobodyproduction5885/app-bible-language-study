import { setDetail, els } from "../dom.js";
import { openStudyWorkspace } from "../portrait-workspace.js";
import { DETAIL_VIEW_IDS } from "../ui-contracts.js";
import { createAuthoredTheoryCommand, theoryAuthoringCommand, projectAuthoringPicker, selectedAuthoringTopic } from "../theory-authoring.js";

function element(tag, text, className) {
  const node = document.createElement(tag);
  if (text != null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function field(form, name, tag = "textarea") {
  const label = element("label", name), input = element(tag);
  input.setAttribute("aria-label", name);
  input.dataset.focusKey = name;
  label.append(input); form.append(label);
  return input;
}
function button(label, action, key = label) {
  const node = element("button", label);
  node.type = "button"; node.dataset.focusKey = key;
  node.addEventListener("click", action);
  return node;
}

// The session owns all durable state. Topic choice and open disclosures are
// presentation state; the existing Study workspace owns navigation/history.
export function createTheoryManagerView(ctx, session, { showProof, topicChoice, onChange }) {
  let activeRoot = null, lastWorking = null, mutationInProgress = false;
  const retainedDrafts = new WeakMap();
  function persistence(root) {
    const state = session.getSnapshot().persistence;
    root.querySelector(".theory-manager-persistence").textContent = state.diagnostic ||
      (state.status === "saved" ? "Saved on this device · Included in My Data backups" : "Saving Lab theories…");
    for (const node of root.querySelectorAll("button, input, textarea, select")) node.disabled = state.recovering;
  }
  function render(root, message = "", clear = []) {
    const { working } = session.getSnapshot();
    const scroll = els.detail.scrollTop, readerScroll = els.content.scrollTop;
    const viewport = { x: window.scrollX, y: window.scrollY };
    const focused = root.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
    const open = new Set([...root.querySelectorAll("details[open]")].map(node => node.dataset.disclosure));
    const drafts = new Map([...root.querySelectorAll("input, textarea, select")].map(node => [node.dataset.focusKey, node.value]));
    const bases = new Map([...root.querySelectorAll("[data-base-version]")].map(node => [node.dataset.focusKey, {
      id: node.dataset.baseVersion, statement: node.dataset.baseStatement, revision: node.dataset.baseRevision,
    }]));
    const olderDrafts = retainedDrafts.get(root) || new Map(); retainedDrafts.set(root, olderDrafts);
    for (const key of clear) drafts.delete(key);
    root.replaceChildren();
    const heading = element("h2", "Manage theories"); heading.tabIndex = -1;
    const status = element("p", message); status.setAttribute("role", "status");
    root.append(heading, element("p", "Organize your questions and possible answers. Active and pinned choices are personal study preferences."),
      element("p", null, "theory-manager-persistence"), status);
    const perform = (operation, clear = []) => {
      mutationInProgress = true;
      try { const message = operation(); onChange(); render(root, message, clear); }
      catch (error) { status.textContent = error.message; }
      finally { mutationInProgress = false; }
    };
    const execute = (type, values) => session.execute(theoryAuthoringCommand(session.getSnapshot().working, type, values));
    const form = element("form", null, "theory-manager-form");
    const topic = field(form, "Topic", "select");
    for (const entry of working.topics) { const option = element("option", entry.question); option.value = entry.id; topic.append(option); }
    const newTopic = element("option", "New topic"); newTopic.value = "__new"; topic.append(newTopic);
    const retainedTopic = drafts.get("Topic");
    topic.value = retainedTopic === "__new" || working.topics.some(item => item.id === retainedTopic)
      ? retainedTopic : selectedAuthoringTopic(working, topicChoice.id)?.id || "__new";
    const question = field(form, "Topic question", "input"); question.type = "text";
    question.placeholder = "A neutral question with room for different answers";
    question.value = drafts.get("Topic question") || "";
    const statement = field(form, "Theory statement"); statement.required = true; statement.rows = 3;
    statement.placeholder = "One possible answer to this question";
    statement.value = drafts.get("Theory statement") || "";
    const setTopic = () => {
      question.parentElement.hidden = topic.value !== "__new"; question.required = topic.value === "__new";
      topicChoice.id = topic.value === "__new" ? null : topic.value;
    };
    setTopic(); topic.addEventListener("change", setTopic);
    const create = element("button", "Create theory"); create.type = "submit"; create.dataset.focusKey = "create";
    form.append(create);
    form.addEventListener("submit", event => {
      event.preventDefault();
      perform(() => {
        const command = createAuthoredTheoryCommand(session.getSnapshot().working, {
          statement: statement.value, topic_id: topic.value === "__new" ? null : topic.value, topic_question: question.value,
        });
        // Both values are captured before the first accepted command notifies.
        topicChoice.id = command.topic.id;
        session.execute(command);
        execute("set_active_theory", { theory_id: command.theory_id });
        return "Theory created and selected · Revision 1";
      }, ["Topic", "Topic question", "Theory statement"]);
      root.querySelector('[data-focus-key="Theory statement"]')?.focus({ preventScroll: true });
    });
    root.append(form);
    const cards = element("div", null, "theory-manager-list");
    for (const { theory, topic: itemTopic, version } of projectAuthoringPicker(working)) {
      const card = element("article", null, "theory-manager-card"); card.dataset.managedTheory = theory.id;
      card.append(element("p", itemTopic.question, "theory-manager-topic"), element("h3", version.statement),
        element("p", "Revision " + version.revision + (working.active_theory_id === theory.id ? " · Active" : "")));
      const use = button("Use theory", () => perform(() => {
        topicChoice.id = itemTopic.id; execute("set_active_theory", { theory_id: theory.id }); return "Active theory selected";
      }), "use:" + theory.id);
      use.setAttribute("aria-pressed", String(working.active_theory_id === theory.id));
      const pinned = working.pinned_theory_ids.includes(theory.id);
      const pin = button(pinned ? "Unpin" : "Pin", () => perform(() => {
        execute("set_theory_pinned", { theory_id: theory.id, pinned: !pinned }); return pinned ? "Theory unpinned" : "Theory pinned";
      }), "pin:" + theory.id);
      pin.setAttribute("aria-pressed", String(pinned));
      const actions = element("div", null, "theory-manager-actions"); actions.append(use, pin); card.append(actions);
      const details = (label, key) => {
        const node = element("details"); node.dataset.disclosure = key; node.open = open.has(key);
        node.append(element("summary", label)); card.append(node); return node;
      };
      const revision = details("Revise wording", "revise:" + theory.id);
      revision.append(element("p", "A wording change creates a new revision. Earlier evidence and reviews stay with their original wording; they do not verify the new revision."));
      const reviseForm = element("form", null, "theory-manager-form");
      const key = "wording:" + theory.id, base = bases.get(key);
      if (base && base.id !== version.id && drafts.has(key)) {
        if (drafts.get(key) !== base.statement) olderDrafts.set(base.id, { theoryId: theory.id, revision: base.revision, statement: drafts.get(key) });
        drafts.delete(key);
      }
      const wording = field(reviseForm, "Revised statement"); wording.value = drafts.get(key) ?? version.statement; wording.required = true; wording.rows = 3;
      wording.dataset.focusKey = key; wording.dataset.baseVersion = version.id;
      wording.dataset.baseStatement = version.statement; wording.dataset.baseRevision = String(version.revision);
      const revise = element("button", "Save revision"); revise.type = "submit"; revise.dataset.focusKey = "revise:" + theory.id;
      reviseForm.append(revise); revision.append(reviseForm);
      reviseForm.addEventListener("submit", event => {
        event.preventDefault();
        perform(() => {
          const statement = wording.value.trim();
          if (!statement) throw new TypeError("Enter a theory statement");
          const result = execute("revise_theory", { theory_id: theory.id, statement });
          return result.outcome === "unchanged" ? "Wording unchanged" : "New revision saved · Evidence and review are required for this wording";
        }, ["wording:" + theory.id]);
      });
      for (const draft of olderDrafts.values()) if (draft.theoryId === theory.id) {
        const retained = element("section", null, "theory-manager-stale-draft");
        retained.append(element("h4", "Earlier draft · based on Revision " + draft.revision),
          element("p", "Current wording changed while this draft was open. Compare it before choosing to use it."),
          element("blockquote", draft.statement));
        retained.append(button("Use earlier draft", () => {
          wording.value = draft.statement; wording.focus({ preventScroll: true });
        }, "draft:" + theory.id + ":" + draft.revision));
        revision.append(retained);
      }
      const history = details("Revision history", "history:" + theory.id);
      for (const old of working.theory_versions.filter(item => item.theory_id === theory.id).sort((a, b) => b.revision - a.revision)) {
        const entry = element("article"); entry.dataset.revision = String(old.revision);
        entry.append(element("h4", "Revision " + old.revision + (old.id === version.id ? " · Current" : " · Historical")),
          element("p", old.statement));
        const evidence = button("Inspect evidence and reviews", () => showProof(old.id, evidence), "proof:" + old.id);
        entry.append(evidence); history.append(entry);
      }
      cards.append(card);
    }
    root.append(cards); lastWorking = working; persistence(root);
    els.detail.scrollTop = scroll; els.content.scrollTop = readerScroll;
    window.scrollTo({ left: viewport.x, top: viewport.y, behavior: "instant" });
    if (focused) [...root.querySelectorAll("[data-focus-key]")].find(node => node.dataset.focusKey === focused)?.focus({ preventScroll: true });
  }
  session.subscribe(snapshot => {
    if (!activeRoot?.isConnected) return;
    if (snapshot.working !== lastWorking && !mutationInProgress) render(activeRoot);
    else persistence(activeRoot);
  });
  return function showTheoryManager(invoker) {
    const root = element("div", null, "theory-manager");
    root.dataset.detailRestore = "true"; root.tabIndex = -1; root.setAttribute("aria-label", "Manage theories");
    root.addEventListener("detail:restore", () => { activeRoot = root; render(root); root.querySelector("h2").focus({ preventScroll: true }); });
    render(root); activeRoot = root;
    openStudyWorkspace({ invoker, focus: false });
    setDetail("Manage theories", root, { viewId: DETAIL_VIEW_IDS.theoryManager, invoker,
      readerContext: ctx.state.activeReferenceContext, forceHistory: true, focus: false });
    root.querySelector("h2").focus({ preventScroll: true });
  };
}
