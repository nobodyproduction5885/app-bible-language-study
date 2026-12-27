import { setDetail, els } from "../dom.js";
import { openStudyWorkspace } from "../portrait-workspace.js";
import { DETAIL_VIEW_IDS } from "../ui-contracts.js";
import { ASSESSMENT_DIMENSIONS } from "../theory-citations.js";
import { EVIDENCE_REVIEW_STATES } from "../theory-verification-contract.js";
import { snapshotKey } from "../theory-snapshot-validation.js";
import { projectBoundedReview, boundedPlanCommand, localReviewCommand, BOUNDED_REVIEW_NOTICE,
  REVIEW_ROLE_LABELS, REVIEW_DIMENSION_LABELS } from "../theory-review-presentation.js";

const words = value => String(value).replaceAll("_", " ").replace(/^./, char => char.toUpperCase());
const judgmentLabels = { directness: "Directness", theory_fit: "Theory fit", context_fit: "Context fit",
  textual_stability: "Textual / translation stability", review_confidence: "Review confidence" };
function element(tag, text = null, className = "") {
  const node = document.createElement(tag);
  if (text !== null) node.textContent = text;
  if (className) node.className = className;
  return node;
}
function disclosure(label, node) {
  const details = element("details"); details.append(element("summary", label), node); return details;
}
function inspect(value) { return element("pre", JSON.stringify(value, null, 2), "theory-proof-data"); }
function list(values, empty = "None") {
  const node = element("ul"); for (const value of values.length ? values : [empty]) node.append(element("li", value)); return node;
}
function field(form, label, values, value = "") {
  const wrap = element("label", label);
  const control = values ? element("select") : element("textarea");
  control.setAttribute("aria-label", label);
  control.required = true;
  if (values) {
    const placeholder = element("option", "Choose…"); placeholder.value = ""; control.append(placeholder);
    for (const key of values) { const option = element("option", words(key)); option.value = key; control.append(option); }
  } else control.rows = 2;
  control.value = value;
  wrap.append(control); form.append(wrap); return control;
}

export function createTheoryProofView(ctx, session) {
  let activeRoot = null;
  let lastWorking = null;
  function reference(target) {
    const ref = target.reference;
    const name = ctx.state.manifest?.books?.find(book => book.id === ref.book_id)?.name ?? ref.book_id;
    return `${name} ${ref.chapter}:${ref.verse_start}${ref.verse_end === ref.verse_start ? "" : "–" + ref.verse_end}`;
  }
  function render(root, versionId, message = "") {
    const working = session.getSnapshot().working;
    if (!working.theory_versions.some(version => version.id === versionId)) {
      const heading = element("h2", "Theory version unavailable"); heading.tabIndex = -1;
      root.replaceChildren(heading, element("p", `The exact version ${versionId} is no longer in the current Lab working set. Open Review proof to choose a current theory.`));
      root.dataset.theoryVersion = versionId; lastWorking = working;
      return;
    }
    const model = projectBoundedReview(working, versionId);
    const { proof, plan } = model;
    const open = new Set([...root.querySelectorAll("details[open]")].map(node => node.dataset.disclosure));
    const focused = root.contains(document.activeElement) ? document.activeElement?.dataset.focusKey : null;
    const scroll = els.detail.scrollTop;
    const readerScroll = els.content.scrollTop, viewport = { x: window.scrollX, y: window.scrollY };
    root.replaceChildren(); root.dataset.theoryVersion = versionId;
    const heading = element("h2", proof.theory_version.statement); heading.tabIndex = -1; heading.dataset.focusKey = "heading";
    root.append(heading, element("p", `Revision ${proof.theory_version.revision} · ${versionId}`, "theory-proof-identity"));
    root.append(element("p", proof.maturity.plain_language_status, "theory-proof-status"));
    root.append(element("strong", "MATURE SCORE WITHHELD", "theory-proof-withheld"));
    root.append(element("p", "The calculation remains provisional and uncalibrated. Reviews do not authorize a mature score."));
    const status = element("p", message); status.setAttribute("role", "status"); root.append(status);
    const persistence = element("p", null, "theory-proof-persistence"); persistence.setAttribute("role", "status");
    root.append(persistence); updatePersistence(root, session.getSnapshot().persistence);
    root.append(element("h3", "Maturity blockers"), list(proof.maturity.failed_gates.map(words)));

    function perform(command, success, focusKey) {
      try {
        session.execute(command);
        render(root, versionId, success);
        (root.querySelector(`[data-focus-key="${focusKey}"]`) ?? root.querySelector("h2")).focus({ preventScroll: true });
      } catch (error) { status.textContent = error.message; status.setAttribute("role", "alert"); }
    }
    function action(label, handler, focusKey) {
      const button = element("button", label); button.type = "button"; button.dataset.focusKey = focusKey;
      button.addEventListener("click", handler); return button;
    }
    function saveForm(label, key, initial, build) {
      const form = element("form", null, "theory-proof-form");
      const button = element("button", label); button.type = "submit"; button.dataset.focusKey = key;
      form.addEventListener("submit", event => {
        event.preventDefault();
        if (!form.reportValidity()) return;
        const current = session.getSnapshot().working;
        perform(localReviewCommand(current, initial.type, { theory_version_id: versionId, plan_version_id: plan.id, ...build() }),
          "Review recorded. Prior revisions remain in history.", key);
      });
      return { form, button };
    }
    function details(label, body, key) {
      const node = disclosure(label, body); node.dataset.disclosure = key; node.open = open.has(key); return node;
    }

    const scope = element("section"); scope.dataset.proofScope = "true";
    scope.append(element("h3", "Bounded verification plan"), element("p", BOUNDED_REVIEW_NOTICE));
    scope.append(element("p", plan ? `Plan ${plan.id} · Revision ${plan.revision}` : "No verification plan yet."));
    if (!plan || model.scopeChanged) {
      const label = plan ? "Refresh review scope" : "Start bounded review";
      const start = action(label, () => perform(boundedPlanCommand(session.getSnapshot().working, versionId),
        plan ? "Review scope revised. Previous-plan reviews are historical or stale." : "Bounded review started.", "plan"), "plan");
      start.disabled = !model.expected.length; scope.append(start);
      if (model.scopeChanged) scope.append(element("p", "The current evidence set differs from this plan. Refresh explicitly to create a new plan version; previous reviews will not carry forward."));
      if (!model.expected.length) scope.append(element("p", "Add a Reader citation to define a bounded review scope."));
    }
    if (plan) scope.append(details("Inspect exact plan scope and provenance", inspect(plan), "scope"));
    root.append(scope);

    for (const [role, label] of Object.entries(REVIEW_ROLE_LABELS)) {
      const lane = element("section"); lane.dataset.proofLane = role;
      const citations = proof.by_role[role]; lane.append(element("h3", `${label} · ${citations.length}`));
      if (!citations.length) lane.append(element("p", "No citations in this lane."));
      for (const citation of citations) {
        const card = element("article", null, "theory-proof-citation"); card.dataset.citationId = citation.id;
        const group = model.groups.find(item => item.citation_ids.includes(citation.id));
        const review = model.applicable.find(item => item.citation_id === citation.id);
        const prior = model.records.filter(item => item.citation_id === citation.id && item.id !== review?.id);
        card.append(element("h4", reference(citation.target)), element("p", label), element("blockquote", citation.quoted_snapshot));
        card.append(element("p", `Source: ${citation.source_edition.translation_id} · ${citation.source_edition.edition_id} · ${citation.source_edition.source_id} · ${citation.source_edition.version}`));
        const missingContext = citation.context.status !== "available" || citation.context.queries.some(query => query.status !== "available");
        card.append(element("p", missingContext ? "Context incomplete · Reviewed context unavailable for this capture." : "Context available · Accepted captured context retained; theological use still requires review."));
        card.append(element("p", `Evidence group: ${group.id}`));
        card.append(element("p", review ? `Applicable citation review · Revision ${review.revision}` : "Citation review: unreviewed"));
        if (review) {
          const judgments = element("dl");
          for (const [name, label] of Object.entries(judgmentLabels)) {
            const judgment = review.judgments[name];
            judgments.append(element("dt", label), element("dd", words(judgment.value) + " · " + judgment.rationale));
          }
          card.append(details("Read saved judgments", judgments, "judgments:" + citation.id));
        }
        if (prior.length) card.append(element("p", `${prior.length} stale or historical review(s). Inspect review history below.`));
        card.append(details("Inspect target, source and captured context", inspect(citation), "capture:" + citation.id));
        const inPlan = plan?.expected.some(entry => entry.role === citation.role && entry.evidence_group_id === group.id && snapshotKey(entry.target) === snapshotKey(citation.target));
        if (inPlan) {
          const key = "citation:" + citation.id;
          const controls = {};
          const { form, button } = saveForm("Save review", key, { type: "review_citation" }, () => ({
            citation_id: citation.id, citation_snapshot: citation,
            judgments: Object.fromEntries(Object.entries(controls).map(([name, control]) => [name,
              { value: control.value.value, rationale: control.rationale.value.trim() }])) }));
          for (const [name, values] of Object.entries(ASSESSMENT_DIMENSIONS)) {
            const available = name === "context_fit" && missingContext ? ["unavailable"] : values.filter(value => !["unreviewed", "unavailable"].includes(value));
            const value = field(form, judgmentLabels[name], available, name === "context_fit" && missingContext ? "unavailable" : review?.judgments[name].value ?? "");
            if (name === "context_fit" && missingContext) value.disabled = true;
            const rationale = field(form, judgmentLabels[name] + " rationale", null, review?.judgments[name].rationale ?? "");
            controls[name] = { value, rationale };
          }
          form.append(button); card.append(details("Review citation", form, key));
        } else card.append(element("p", "Start or refresh the bounded scope to review this exact citation and role."));
        lane.append(card);
      }
      root.append(lane);
    }

    const groupsSection = element("section"); groupsSection.append(element("h3", "Evidence independence"),
      element("p", "Different books, verses, citations or translation copies do not establish independence. Only an explicit review can establish a reviewed unit."));
    for (const group of model.groups) {
      const card = element("article", null, "theory-proof-group"); card.dataset.evidenceGroupId = group.id;
      const review = model.applicable.find(item => item.evidence_group_id === group.id);
      card.append(element("h4", reference(group)), element("p", group.id),
        element("p", words(review?.state ?? "not_established")), element("p", review?.rationale ?? "No independence rationale recorded."));
      card.append(list(group.citation_ids.map(id => `${id} · ${reference(working.citations.find(citation => citation.id === id).target)}`)));
      if (plan) {
        const key = "group:" + group.id;
        let state, rationale;
        const { form, button } = saveForm("Save independence", key, { type: "review_evidence_group" }, () => ({
          evidence_group_id: group.id, group_snapshot: group, state: state.value,
          unit_id: state.value === "reviewed_independent" ? "unit:local-review:" + group.id : null, rationale: rationale.value.trim() }));
        state = field(form, "State", EVIDENCE_REVIEW_STATES, review?.state ?? "not_established");
        rationale = field(form, "Rationale", null, review?.rationale ?? "");
        form.append(element("p", "Saving Reviewed independent explicitly affirms this consolidated group as one reviewed unit."), button);
        card.append(details("Review independence", form, key));
      }
      groupsSection.append(card);
    }
    root.append(groupsSection);
    const counter = element("section"); counter.dataset.proofCounter = "true";
    counter.append(element("h3", "Counterevidence review"), element("p", BOUNDED_REVIEW_NOTICE));
    for (const [key, label] of Object.entries({ expected_group_ids: "Expected counterevidence groups", present_group_ids: "Present groups",
      missing_group_ids: "Missing groups", unreviewed_group_ids: "Unreviewed groups" })) {
      counter.append(element("h4", label), list(proof.counterevidence_coverage[key]));
    }
    if (plan) {
      const review = model.applicable.find(item => item.kind === "counterevidence_review");
      let state, rationale;
      const { form, button } = saveForm("Save counterevidence", "counter", { type: "review_counterevidence" }, () => ({ status: state.value, rationale: rationale.value.trim() }));
      state = field(form, "Counterevidence status", ["unreviewed", "reviewed"], review?.status ?? "unreviewed");
      rationale = field(form, "Counterevidence rationale", null, review?.rationale ?? "");
      form.append(button); counter.append(form);
    }
    root.append(counter);
    const dimensions = element("section"); dimensions.append(element("h3", "Verification dimensions"));
    for (const [name, label] of Object.entries(REVIEW_DIMENSION_LABELS)) {
      const value = proof.dimensions[name], card = element("article", null, "theory-proof-dimension"); card.dataset.proofDimension = name;
      card.append(element("h4", label), element("p", value.rationale), list(value.limitations.map(words), "No additional limitation recorded."),
        details("Inspect inputs · provisional and uncalibrated", inspect(value.inputs), "dimension:" + name)); dimensions.append(card);
    }
    root.append(dimensions, element("h3", "Unresolved assumptions"), list(proof.unresolved_assumptions));
    const historyBody = element("div");
    for (const stale of proof.review_state.stale_reviews) {
      const record = model.records.find(item => item.id === stale.review_id);
      historyBody.append(element("h4", "Stale · " + stale.review_id), list(stale.reasons), inspect(record));
    }
    for (const id of proof.review_state.historical_review_ids) historyBody.append(element("h4", "Historical · " + id), inspect(model.records.find(item => item.id === id)));
    const oldPlans = working.verification_plans.filter(item => item.theory_version_id === versionId && item.id !== plan?.id);
    for (const oldPlan of oldPlans) historyBody.append(element("h4", "Historical plan · " + oldPlan.id), inspect(oldPlan));
    const count = proof.review_state.stale_reviews.length + proof.review_state.historical_review_ids.length + oldPlans.length;
    if (!count) historyBody.append(element("p", "No stale or historical review records."));
    const history = details(`Stale and historical reviews · ${count}`, historyBody, "history"); history.dataset.proofHistory = "true"; root.append(history);
    lastWorking = working;
    els.detail.scrollTop = scroll; els.content.scrollTop = readerScroll;
    window.scrollTo({ left: viewport.x, top: viewport.y, behavior: "instant" });
    if (focused) root.querySelector(`[data-focus-key="${focused}"]`)?.focus({ preventScroll: true });
  }
  function updatePersistence(root, persistence) {
    const status = root.querySelector(".theory-proof-persistence");
    if (status) status.textContent = persistence.diagnostic || (persistence.status === "saved"
      ? "Lab reviews saved on this device · Included in My Data backups" : "Saving Lab reviews…");
  }
  session.subscribe(snapshot => {
    if (activeRoot?.isConnected && snapshot.working !== lastWorking) render(activeRoot, activeRoot.dataset.theoryVersion);
    if (activeRoot?.isConnected) updatePersistence(activeRoot, snapshot.persistence);
  });
  return function showTheoryProof(versionId, invoker) {
    const root = element("div", null, "theory-proof"); root.dataset.detailRestore = "true";
    root.tabIndex = -1; root.setAttribute("aria-label", "Theory proof and review");
    root.addEventListener("detail:restore", () => {
      activeRoot = root; render(root, versionId);
      root.querySelector("h2").focus({ preventScroll: true });
    });
    render(root, versionId); activeRoot = root;
    openStudyWorkspace({ invoker, focus: false });
    setDetail("Review proof", root, { viewId: DETAIL_VIEW_IDS.theoryProof, invoker, readerContext: ctx.state.activeReferenceContext, forceHistory: true, focus: false });
    root.querySelector("h2").focus({ preventScroll: true });
  };
}
