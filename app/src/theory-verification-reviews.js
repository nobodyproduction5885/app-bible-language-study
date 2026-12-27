import { ASSESSMENT_DIMENSIONS, assessCitation, createEvidenceGroup, validateTheoryRecord, citationDuplicateKey } from "./theory-citations.js";
import { createVerseRangeTarget } from "./semantic-targets.js";
import { copySnapshotData, exactSnapshotFields, freezeSnapshot, snapshotIdentity, snapshotKey } from "./theory-snapshot-validation.js";
import { validateVerificationPlan, validateAssessmentInputs, consolidateEvidenceGroups } from "./theory-verification-contract.js";

const requireValue = (condition, message) => { if (!condition) throw new TypeError("Verification review: " + message); };
const same = (a, b) => snapshotKey(a) === snapshotKey(b);
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const brands = new WeakSet();
const record = value => { const result = freezeSnapshot(value); brands.add(result); return result; };
const byId = (list, id, label) => {
  const value = list.find(entry => entry.id === id);
  requireValue(value, "unknown " + label);
  return value;
};
const collectionByCommand = Object.freeze({
  create_verification_plan: "verification_plans", revise_verification_plan: "verification_plans",
  review_citation: "citation_reviews", review_evidence_group: "evidence_group_reviews", review_counterevidence: "counterevidence_reviews",
});
export const REVIEW_COMMAND_FIELDS = freezeSnapshot({
  create_verification_plan: ["plan_id", "theory_version_id", "expected", "provenance"],
  revise_verification_plan: ["plan_version_id", "expected", "provenance"],
  review_citation: ["theory_version_id", "plan_version_id", "citation_id", "citation_snapshot", "judgments", "provenance"],
  review_evidence_group: ["theory_version_id", "plan_version_id", "evidence_group_id", "group_snapshot", "state", "unit_id", "rationale", "provenance"],
  review_counterevidence: ["theory_version_id", "plan_version_id", "status", "rationale", "provenance"],
});
export const VERIFICATION_STATE_FIELDS = Object.freeze([
  "verification_plans", "current_verification_plans", "citation_reviews", "evidence_group_reviews", "counterevidence_reviews", "review_history",
]);
export function emptyVerificationState() {
  return freezeSnapshot(Object.fromEntries(VERIFICATION_STATE_FIELDS.map(key => [key, []])));
}
function requireStateShape(state) {
  requireValue(state?.profile === "lab" && [2, 3].includes(state.schema_version), "Lab working-set version 2 or 3 required");
  for (const key of VERIFICATION_STATE_FIELDS) requireValue(Array.isArray(state[key]) && Object.isFrozen(state[key]), "invalid " + key);
}
function exactReviewProvenance(input) {
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["authority", "source_id", "version", "rationale"]);
  requireValue(value.authority === "explicit_review" && [value.source_id, value.version, value.rationale].every(nonempty),
    "durable review requires explicit local review authority");
  return value;
}
function planInput(plan) {
  return { theory_version_id: plan.theory_version_id, expected: plan.expected, provenance: plan.provenance };
}
function versionCitations(state, versionId) {
  return state.citations.filter(entry => entry.theory_version_id === versionId).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}
function currentPlan(state, versionId) {
  const mapping = state.current_verification_plans.find(entry => entry.theory_version_id === versionId);
  return mapping ? byId(state.verification_plans, mapping.plan_version_id, "current verification plan") : null;
}
function requireCurrentPlan(state, command) {
  byId(state.theory_versions, command.theory_version_id, "theory version");
  const plan = byId(state.verification_plans, command.plan_version_id, "verification plan version");
  requireValue(plan.theory_version_id === command.theory_version_id && currentPlan(state, command.theory_version_id)?.id === plan.id,
    "review requires the current exact-version verification plan");
  return plan;
}
function evidenceSnapshot(state, plan) {
  const citations = versionCitations(state, plan.theory_version_id);
  return copySnapshotData({ expected: plan.expected, evidence_groups: consolidateEvidenceGroups(citations, plan.expected), citations });
}
function familySubject(type, input) {
  return type === "review_citation" ? input.citation_id : type === "review_evidence_group" ? input.evidence_group_id : null;
}
function priorReview(state, type, plan, command) {
  return [...state[collectionByCommand[type]]].sort((a, b) => b.revision - a.revision).find(entry => entry.theory_version_id === plan.theory_version_id &&
    byId(state.verification_plans, entry.plan_version_id, "review plan").plan_id === plan.plan_id &&
    familySubject(type, entry) === familySubject(type, command)) ?? null;
}
function validateReviewInputs(theoryVersionId, citations, groups, counter) {
  validateAssessmentInputs({ theory_version_id: theoryVersionId, citations, groups, counterevidence_review: counter });
}
function transition(state, input) {
  const command = copySnapshotData(input);
  requireValue(snapshotIdentity(command.id) && Object.hasOwn(REVIEW_COMMAND_FIELDS, command.type), "invalid review command");
  exactSnapshotFields(command, ["id", "type", ...REVIEW_COMMAND_FIELDS[command.type]]);
  const collection = collectionByCommand[command.type];
  let value;
  let fields = {};
  if (command.type === "create_verification_plan" || command.type === "revise_verification_plan") {
    let previous = null, planId, versionId;
    if (command.type === "create_verification_plan") {
      requireValue(snapshotIdentity(command.plan_id) && !state.verification_plans.some(entry => entry.plan_id === command.plan_id),
        "verification plan identity already used or invalid");
      planId = command.plan_id;
      versionId = command.theory_version_id;
    } else {
      previous = byId(state.verification_plans, command.plan_version_id, "verification plan version");
      requireValue(currentPlan(state, previous.theory_version_id)?.id === previous.id, "only the current plan version can be revised");
      planId = previous.plan_id;
      versionId = previous.theory_version_id;
    }
    byId(state.theory_versions, versionId, "plan theory version");
    const scope = validateVerificationPlan({ theory_version_id: versionId, expected: command.expected, provenance: command.provenance });
    const revision = (previous?.revision ?? 0) + 1;
    requireValue(Number.isSafeInteger(revision), "plan revision exhausted");
    value = record({ kind: "verification_plan", id: planId + ":v" + revision, plan_id: planId, revision,
      supersedes_id: previous?.id ?? null, ...scope });
    requireValue(!state.verification_plans.some(entry => entry.id === value.id), "verification plan version identity already used");
    fields.current_verification_plans = [...state.current_verification_plans.filter(entry => entry.theory_version_id !== versionId),
      { theory_version_id: versionId, plan_version_id: value.id }].sort((a, b) => a.theory_version_id < b.theory_version_id ? -1 : 1);
  } else {
    const plan = requireCurrentPlan(state, command);
    const provenance = exactReviewProvenance(command.provenance);
    const previous = priorReview(state, command.type, plan, command);
    const revision = (previous?.revision ?? 0) + 1;
    requireValue(Number.isSafeInteger(revision), "review revision exhausted");
    const common = { id: "review:" + command.id, revision, supersedes_id: previous?.id ?? null,
      theory_version_id: plan.theory_version_id, plan_version_id: plan.id };
    if (command.type === "review_citation") {
      const citation = byId(state.citations, command.citation_id, "citation");
      requireValue(citation.theory_version_id === plan.theory_version_id && same(citation, command.citation_snapshot),
        "review no longer matches exact citation capture");
      exactSnapshotFields(command.judgments, Object.keys(ASSESSMENT_DIMENSIONS));
      assessCitation(citation, command.judgments);
      const assessment = { citation_id: citation.id, citation_snapshot: command.citation_snapshot, judgments: command.judgments, provenance };
      validateReviewInputs(plan.theory_version_id, [assessment], [], null);
      value = record({ kind: "citation_review", ...common, ...assessment });
    } else if (command.type === "review_evidence_group") {
      const groups = consolidateEvidenceGroups(versionCitations(state, plan.theory_version_id), plan.expected);
      const group = byId(groups, command.evidence_group_id, "consolidated evidence group");
      requireValue(same(group, command.group_snapshot), "review no longer matches consolidated group identity");
      const assessment = { evidence_group_id: group.id, state: command.state, unit_id: command.unit_id, rationale: command.rationale, provenance };
      validateReviewInputs(plan.theory_version_id, [], [assessment], null);
      value = record({ kind: "evidence_group_review", ...common, ...assessment, group_snapshot: command.group_snapshot });
    } else {
      const assessment = { status: command.status, rationale: command.rationale, provenance };
      validateReviewInputs(plan.theory_version_id, [], [], assessment);
      value = record({ kind: "counterevidence_review", ...common, ...assessment, evidence_snapshot: evidenceSnapshot(state, plan) });
    }
    requireValue(![...state.citation_reviews, ...state.evidence_group_reviews, ...state.counterevidence_reviews].some(entry => entry.id === value.id),
      "review identity already used");
  }
  fields = { ...fields, [collection]: [...state[collection], value], review_history: [...state.review_history,
    { command_id: command.id, kind: command.type, record_id: value.id }] };
  return freezeSnapshot({ fields, result_id: value.id });
}

export function applyVerificationReviewCommand(state, command) {
  requireStateShape(state);
  return transition(state, command);
}

// Factory provenance prevents manually assembled review authority from entering
// a live working set. The v2 codec reconstructs these records by command replay.
// Audit against historical evidence also checks command payloads and revision
// lineage without recapturing scripture or consulting contemporary #89 data.
export function validateVerificationReviews(state) {
  requireStateShape(state);
  const collections = [...new Set(Object.values(collectionByCommand))];
  for (const name of collections) {
    requireValue(new Set(state[name].map(entry => entry.id)).size === state[name].length, "duplicate " + name);
    for (const value of state[name]) requireValue(brands.has(value) && Object.isFrozen(value), "factory-created review authority required");
  }
  for (const mapping of state.current_verification_plans) {
    requireValue(Object.isFrozen(mapping), "immutable current plan mapping required");
    exactSnapshotFields(mapping, ["theory_version_id", "plan_version_id"]);
    requireValue(byId(state.verification_plans, mapping.plan_version_id, "current plan").theory_version_id === mapping.theory_version_id,
      "foreign current plan");
  }
  requireValue(new Set(state.current_verification_plans.map(entry => entry.theory_version_id)).size === state.current_verification_plans.length,
    "duplicate current plan mapping");
  const logById = new Map(state.command_log.map(entry => [entry.command.id, entry]));
  const baseline = state.schema_version === 3 ? state.import_origin : null;
  const initialReviews = baseline ? Object.fromEntries(VERIFICATION_STATE_FIELDS.map(key => [key, key === "review_history" ? [] : baseline[key]])) : emptyVerificationState();
  let audit = { ...state, ...initialReviews, citations: [] };
  let previousSequence = 0;
  const historyIds = new Set();
  for (const item of state.review_history) {
    requireValue(Object.isFrozen(item), "immutable review history required");
    exactSnapshotFields(item, ["command_id", "kind", "record_id"]);
    const log = logById.get(item.command_id);
    requireValue(log && log.sequence > previousSequence && !historyIds.has(item.command_id) &&
      log.outcome === "applied" && log.result_id === item.record_id && log.command.type === item.kind &&
      Object.hasOwn(REVIEW_COMMAND_FIELDS, item.kind), "review history disagrees with command journal");
    previousSequence = log.sequence;
    historyIds.add(item.command_id);
    const citations = new Map((baseline?.citations ?? []).map(citation => [citation.id, citation]));
    for (const mutation of state.citation_history) {
      const mutationLog = logById.get(mutation.command_id);
      requireValue(mutationLog, "missing evidence history command");
      if (mutationLog.sequence >= log.sequence) continue;
      const citationId = (mutation.before ?? mutation.after).id;
      citations.delete(citationId);
      if (mutation.after !== null) citations.set(citationId, mutation.after);
    }
    audit.citations = [...citations.values()];
    const result = transition(audit, log.command);
    requireValue(result.result_id === item.record_id, "review history result mismatch");
    audit = { ...audit, ...result.fields };
  }
  for (const log of state.command_log) if (Object.hasOwn(REVIEW_COMMAND_FIELDS, log.command.type)) {
    requireValue(log.outcome === "applied" && historyIds.has(log.command.id), "missing review history");
  }
  for (const key of VERIFICATION_STATE_FIELDS) requireValue(same(state[key], audit[key]), "review authority disagrees with history: " + key);
  return true;
}

function assessmentCitation(review) {
  return { citation_id: review.citation_id, citation_snapshot: review.citation_snapshot, judgments: review.judgments, provenance: review.provenance };
}
function assessmentGroup(review) {
  return { evidence_group_id: review.evidence_group_id, state: review.state, unit_id: review.unit_id,
    rationale: review.rationale, provenance: review.provenance };
}
function assessmentCounter(review) {
  return { status: review.status, rationale: review.rationale, provenance: review.provenance };
}
export function projectDurableVerificationInputs(state, theoryVersionId) {
  validateVerificationReviews(state);
  byId(state.theory_versions, theoryVersionId, "theory version");
  const plan = currentPlan(state, theoryVersionId);
  const records = [...state.citation_reviews, ...state.evidence_group_reviews, ...state.counterevidence_reviews];
  const citations = versionCitations(state, theoryVersionId);
  const groups = plan ? consolidateEvidenceGroups(citations, plan.expected) : [];
  const supersededIds = new Set(records.map(entry => entry.supersedes_id).filter(Boolean));
  const applicable = [];
  const stale = [];
  const historical = [];
  for (const review of records) {
    if (review.theory_version_id !== theoryVersionId || supersededIds.has(review.id)) { historical.push(review.id); continue; }
    const reasons = [];
    if (review.plan_version_id !== plan?.id) reasons.push("plan_version_changed");
    if (review.kind === "citation_review") {
      const citation = citations.find(entry => entry.id === review.citation_id);
      if (!citation) reasons.push("citation_missing");
      else if (!same(citation, review.citation_snapshot)) reasons.push("citation_capture_changed");
    } else if (review.kind === "evidence_group_review") {
      const group = groups.find(entry => entry.id === review.evidence_group_id);
      if (!group || !same(group, review.group_snapshot)) reasons.push("group_identity_changed");
    } else if (!plan || !same(evidenceSnapshot(state, plan), review.evidence_snapshot)) reasons.push("counterevidence_capture_changed");
    if (reasons.length) stale.push({ review_id: review.id, kind: review.kind, reasons });
    else applicable.push(review);
  }
  const counter = applicable.find(entry => entry.kind === "counterevidence_review");
  const assessmentInputs = !plan ? null : {
    theory_version_id: theoryVersionId,
    citations: applicable.filter(entry => entry.kind === "citation_review").map(assessmentCitation),
    groups: applicable.filter(entry => entry.kind === "evidence_group_review").map(assessmentGroup),
    counterevidence_review: counter ? assessmentCounter(counter) : null,
  };
  if (assessmentInputs) validateAssessmentInputs(assessmentInputs);
  return freezeSnapshot({ coverage_plan: plan ? planInput(plan) : null, assessment_inputs: assessmentInputs,
    review_state: { plan_version_id: plan?.id ?? null,
      applicable_review_ids: applicable.map(entry => entry.id).sort(), stale_reviews: stale,
      historical_review_ids: historical.sort() } });
}
// Explicit semantic restoration factories share the existing review brand.
// They restore historical authority, never invent or execute review commands.
export function isVerificationReviewRecord(value) { return brands.has(value); }

function restoreEqual(input, value) {
  requireValue(same(input, value), "noncanonical historical review record");
  return value;
}
function restoreRevision(input, previous, familyMatches) {
  requireValue(snapshotIdentity(input.id) && Number.isSafeInteger(input.revision) && input.revision > 0,
    "invalid historical review identity/revision");
  requireValue(previous ? brands.has(previous) && input.supersedes_id === previous.id &&
    input.revision === previous.revision + 1 && familyMatches(previous) :
    input.supersedes_id === null && input.revision === 1, "dangling or foreign review lineage");
}
export function restoreVerificationPlanSnapshot(input, { theory_version, previous = null }) {
  validateTheoryRecord(theory_version, "theory_version");
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["kind", "id", "plan_id", "revision", "supersedes_id", "theory_version_id", "expected", "provenance"]);
  requireValue(value.kind === "verification_plan" && snapshotIdentity(value.plan_id) &&
    value.theory_version_id === theory_version.id && value.id === value.plan_id + ":v" + value.revision,
  "invalid historical verification plan");
  restoreRevision(value, previous, prior => prior.kind === "verification_plan" && prior.plan_id === value.plan_id &&
    prior.theory_version_id === value.theory_version_id);
  const scope = validateVerificationPlan(planInput(value));
  return restoreEqual(value, record({ kind: "verification_plan", id: value.id, plan_id: value.plan_id,
    revision: value.revision, supersedes_id: value.supersedes_id, ...scope }));
}
function restoreReviewCommon(value, kind, plan, previous, subjectMatches) {
  requireValue(brands.has(plan) && plan.kind === "verification_plan" && value.kind === kind &&
    value.theory_version_id === plan.theory_version_id && value.plan_version_id === plan.id &&
    value.id.startsWith("review:") && snapshotIdentity(value.id.slice(7)), "foreign historical review identity/plan");
  restoreRevision(value, previous, prior => prior.kind === kind && prior.theory_version_id === value.theory_version_id &&
    prior.plan_version_id.slice(0, prior.plan_version_id.lastIndexOf(":v")) === plan.plan_id && subjectMatches(prior));
  exactReviewProvenance(value.provenance);
}
export function restoreCitationReviewSnapshot(input, { plan, previous = null, citation }) {
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["kind", "id", "revision", "supersedes_id", "theory_version_id", "plan_version_id",
    "citation_id", "citation_snapshot", "judgments", "provenance"]);
  restoreReviewCommon(value, "citation_review", plan, previous, prior => prior.citation_id === value.citation_id);
  requireValue(value.citation_id === citation.id && value.theory_version_id === citation.theory_version_id &&
    same(value.citation_snapshot, citation), "historical citation review snapshot mismatch");
  exactSnapshotFields(value.judgments, Object.keys(ASSESSMENT_DIMENSIONS));
  assessCitation(citation, value.judgments);
  validateReviewInputs(value.theory_version_id, [assessmentCitation(value)], [], null);
  return record({ ...value, citation_snapshot: citation });
}
export function validateHistoricalEvidenceGroupSnapshot(input) {
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["id", "reference", "member_ids", "citation_ids"]);
  const group = createEvidenceGroup(createVerseRangeTarget({ translation_id: "bsb", reference: value.reference }));
  requireValue(value.id === group.id && same(value.reference, group.reference) && Array.isArray(value.member_ids) &&
    Array.isArray(value.citation_ids) && value.member_ids.length > 0, "invalid historical consolidated group");
  for (const [list, label] of [[value.member_ids, "member"], [value.citation_ids, "citation"]]) {
    requireValue(list.every(snapshotIdentity) && new Set(list).size === list.length && same(list, [...list].sort()),
      "invalid historical group " + label + " identities");
  }
  const members = value.member_ids.map(id => {
    const match = /^evidence-group:(.+):(\d+):(\d+):(\d+)$/.exec(id);
    requireValue(match, "invalid historical group member");
    const reference = { book_id: match[1], chapter: Number(match[2]), verse_start: Number(match[3]), verse_end: Number(match[4]) };
    const member = createEvidenceGroup(createVerseRangeTarget({ translation_id: "bsb", reference }));
    requireValue(member.id === id && reference.book_id === value.reference.book_id && reference.chapter === value.reference.chapter &&
      reference.verse_start >= value.reference.verse_start && reference.verse_end <= value.reference.verse_end,
    "foreign historical group member");
    return reference;
  }).sort((a, b) => a.verse_start - b.verse_start || a.verse_end - b.verse_end);
  let end = members[0].verse_end;
  for (const member of members.slice(1)) {
    requireValue(member.verse_start <= end, "historical group members do not overlap");
    end = Math.max(end, member.verse_end);
  }
  requireValue(members[0].verse_start === value.reference.verse_start && end === value.reference.verse_end,
    "historical group bounds disagree with members");
  return freezeSnapshot(value);
}
export function restoreEvidenceGroupReviewSnapshot(input, { plan, previous = null }) {
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["kind", "id", "revision", "supersedes_id", "theory_version_id", "plan_version_id",
    "evidence_group_id", "state", "unit_id", "rationale", "provenance", "group_snapshot"]);
  restoreReviewCommon(value, "evidence_group_review", plan, previous, prior => prior.evidence_group_id === value.evidence_group_id);
  const group = validateHistoricalEvidenceGroupSnapshot(value.group_snapshot);
  requireValue(group.id === value.evidence_group_id, "historical reviewed group identity mismatch");
  validateReviewInputs(value.theory_version_id, [], [assessmentGroup(value)], null);
  return record({ ...value, group_snapshot: group });
}
export function restoreCounterevidenceReviewSnapshot(input, { plan, previous = null, restoreCitation }) {
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["kind", "id", "revision", "supersedes_id", "theory_version_id", "plan_version_id",
    "status", "rationale", "provenance", "evidence_snapshot"]);
  restoreReviewCommon(value, "counterevidence_review", plan, previous, () => true);
  validateReviewInputs(value.theory_version_id, [], [], assessmentCounter(value));
  exactSnapshotFields(value.evidence_snapshot, ["expected", "evidence_groups", "citations"]);
  requireValue(same(value.evidence_snapshot.expected, plan.expected) && Array.isArray(value.evidence_snapshot.citations),
    "historical counterevidence plan mismatch");
  const citations = value.evidence_snapshot.citations.map(restoreCitation);
  requireValue(citations.every(citation => citation.theory_version_id === value.theory_version_id) &&
    new Set(citations.map(citation => citation.id)).size === citations.length &&
    new Set(citations.map(citationDuplicateKey)).size === citations.length &&
    same(citations.map(citation => citation.id), citations.map(citation => citation.id).sort()),
  "foreign/duplicate historical counterevidence citations");
  const evidence = { expected: plan.expected, evidence_groups: consolidateEvidenceGroups(citations, plan.expected), citations };
  requireValue(same(evidence, value.evidence_snapshot), "historical counterevidence snapshot differs from consolidation");
  return record({ ...value, evidence_snapshot: evidence });
}
