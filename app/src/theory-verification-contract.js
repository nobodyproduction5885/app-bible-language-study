import { ASSESSMENT_DIMENSIONS, CITATION_ROLES, createEvidenceGroup } from "./theory-citations.js";
import { createVerseRangeTarget, normalizeTarget } from "./semantic-targets.js";
import { copySnapshotData, exactSnapshotFields, freezeSnapshot, historicalContextTarget, snapshotKey } from "./theory-snapshot-validation.js";
export const EVIDENCE_REVIEW_STATES = Object.freeze(["not_established", "candidate_independent", "reviewed_independent"]);
const requireValue = (condition, message) => { if (!condition) throw new TypeError("Verification contract: " + message); };
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const sorted = values => [...new Set(values)].sort();
const contains = (outer, inner) => outer.book_id === inner.book_id && outer.chapter === inner.chapter && outer.verse_start <= inner.verse_start && outer.verse_end >= inner.verse_end;
const overlaps = (a, b) => a.book_id === b.book_id && a.chapter === b.chapter && a.verse_start <= b.verse_end && b.verse_start <= a.verse_end;
export function validateReviewProvenance(value) {
  exactSnapshotFields(value, ["authority", "source_id", "version", "rationale"]);
  requireValue(["explicit_review", "provisional_project_scenario"].includes(value.authority) &&
    [value.source_id, value.version, value.rationale].every(nonempty), "invalid review provenance");
  return value;
}
export function validateVerificationPlan(input) {
  if (input === null) return null;
  const plan = copySnapshotData(input);
  exactSnapshotFields(plan, ["theory_version_id", "expected", "provenance"]);
  requireValue(nonempty(plan.theory_version_id) && Array.isArray(plan.expected) && plan.expected.length > 0, "invalid coverage plan");
  validateReviewProvenance(plan.provenance);
  for (const entry of plan.expected) {
    exactSnapshotFields(entry, ["evidence_group_id", "scope", "target", "role"]);
    const target = normalizeTarget(entry.target);
    requireValue(target && ["verse", "verse_range", "text_span"].includes(target.target_type) &&
      snapshotKey(target) === snapshotKey(entry.target) &&
      [target.reference.chapter, target.reference.verse_start, target.reference.verse_end,
        target.anchor?.char_start, target.anchor?.char_end].filter(value => value !== undefined).every(Number.isSafeInteger),
    "expected target must be a canonical bounded Reader selection");
    requireValue(CITATION_ROLES.includes(entry.role) && createEvidenceGroup(entry.scope).id === entry.evidence_group_id &&
      contains(entry.scope.reference, entry.target.reference) && entry.target.reference.verse_end - entry.target.reference.verse_start < 1000,
    "invalid expected group");
  }
  // A bounded Reader plan can retain several selected spans/roles in one scene.
  // These are distinct capture obligations, never additional independent groups.
  requireValue(new Set(plan.expected.map(entry => snapshotKey({ evidence_group_id: entry.evidence_group_id,
    target: entry.target, role: entry.role }))).size === plan.expected.length, "duplicate expected obligation");
  return plan;
}
export function validateAssessmentInputs(input) {
  if (input === null) return null;
  const value = copySnapshotData(input);
  exactSnapshotFields(value, ["theory_version_id", "citations", "groups", "counterevidence_review"]);
  requireValue(nonempty(value.theory_version_id) && Array.isArray(value.citations) && Array.isArray(value.groups), "invalid assessment inputs");
  for (const entry of value.citations) {
    exactSnapshotFields(entry, ["citation_id", "citation_snapshot", "judgments", "provenance"]);
    requireValue(nonempty(entry.citation_id), "citation identity required");
    validateReviewProvenance(entry.provenance);
    // The accepted citation assessor owns judgment values. Validate even stale
    // inputs here so malformed review data cannot masquerade as a version change.
    exactSnapshotFields(entry.judgments, [], Object.keys(ASSESSMENT_DIMENSIONS));
    for (const [name, judgment] of Object.entries(entry.judgments)) {
      exactSnapshotFields(judgment, ["value", "rationale"]);
      requireValue(ASSESSMENT_DIMENSIONS[name].includes(judgment.value) && nonempty(judgment.rationale), "invalid review judgment");
    }
    requireValue(entry.judgments.review_confidence?.value !== "reviewed" || entry.provenance.authority === "explicit_review",
      "seeded or machine inputs are not reviewed");
  }
  for (const entry of value.groups) {
    exactSnapshotFields(entry, ["evidence_group_id", "state", "unit_id", "rationale", "provenance"]);
    requireValue(nonempty(entry.evidence_group_id) && EVIDENCE_REVIEW_STATES.includes(entry.state) && nonempty(entry.rationale), "invalid independence review");
    validateReviewProvenance(entry.provenance);
    requireValue(entry.state === "reviewed_independent" ? nonempty(entry.unit_id) && entry.provenance.authority === "explicit_review" : entry.unit_id === null,
      "reviewed independence requires an explicit shared unit identity");
  }
  for (const [entries, key] of [[value.citations, "citation_id"], [value.groups, "evidence_group_id"]]) {
    requireValue(new Set(entries.map(entry => entry[key])).size === entries.length, "duplicate review input");
  }
  const counter = value.counterevidence_review;
  if (counter === null) return value; // Absence is not an invented review record.
  exactSnapshotFields(counter, ["status", "rationale", "provenance"]);
  validateReviewProvenance(counter.provenance);
  requireValue(["unreviewed", "reviewed"].includes(counter.status) && nonempty(counter.rationale) &&
    (counter.status !== "reviewed" || counter.provenance.authority === "explicit_review"), "invalid counterevidence review");
  return value;
}

// Shared by durable review commands and derived proof; no independent grouping contract.
export function consolidateEvidenceGroups(citations, expected) {
  // Union overlapping scopes, including expected scenes and verse subdivisions.
  // Edition, translation, role, citation count and verse count are not unit keys.
  const units = [];
  const capturedScenes = citations.flatMap(citation => citation.context.frames.filter(frame => frame.frame_kind === "scene")
    .map(frame => historicalContextTarget(frame.scope_target_id)).filter(target => ["verse", "verse_range"].includes(target.target_type))
    .map(createEvidenceGroup));
  for (const item of [...capturedScenes, ...expected.map(entry => ({ id: entry.evidence_group_id, reference: entry.scope.reference })),
    ...citations.map(entry => entry.evidence_group)].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0)) {
    const hits = units.filter(unit => overlaps(unit.reference, item.reference));
    const reference = { ...item.reference };
    const memberIds = [item.id];
    for (const unit of hits) {
      reference.verse_start = Math.min(reference.verse_start, unit.reference.verse_start);
      reference.verse_end = Math.max(reference.verse_end, unit.reference.verse_end);
      memberIds.push(...unit.member_ids);
      units.splice(units.indexOf(unit), 1);
    }
    const group = createEvidenceGroup(createVerseRangeTarget({ translation_id: "bsb", reference }));
    units.push({ id: group.id, reference, member_ids: sorted(memberIds) });
  }
  units.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return freezeSnapshot(units.map(unit => ({ ...unit, citation_ids: citations.filter(citation => contains(unit.reference, citation.evidence_group.reference)).map(citation => citation.id).sort() })));
}
