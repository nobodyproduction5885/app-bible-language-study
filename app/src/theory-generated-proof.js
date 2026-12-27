import { projectTheoryProof } from "./theory-working-set.js";
import { assessCitation, ASSESSMENT_DIMENSIONS } from "./theory-citations.js";
import { copySnapshotData, exactSnapshotFields, freezeSnapshot, snapshotKey } from "./theory-snapshot-validation.js";

import { validateVerificationPlan, validateAssessmentInputs, consolidateEvidenceGroups } from "./theory-verification-contract.js";
import { projectDurableVerificationInputs } from "./theory-verification-reviews.js";
export { EVIDENCE_REVIEW_STATES } from "./theory-verification-contract.js";
export const PROOF_DIMENSIONS = Object.freeze([
  "supporting_evidence_strength", "challenging_evidence_strength", "verification_completeness",
  "component_claim_coverage", "context_quality", "textual_translation_stability", "evidence_independence", "provenance_review_quality",
]);

// Diagnostic engineering fixtures, not calibrated theological weights. No
// publication is authorized by this contract, even for synthetic reviewed inputs.
export const PROVISIONAL_PVS_CONTRACT = freezeSnapshot({
  id: "provisional-pvs:first-gate:v1", status: "PROVISIONAL", calibrated: false,
  rationale: "Illustrate quality adjustment and midpoint shrinkage reproducibly; these values are not probabilities or calibrated theology weights.",
  factors: {
    directness: { unreviewed: 0.25, direct: 1, requires_inference: 0.5 },
    theory_fit: { unreviewed: 0.25, exact: 1, narrower: 0.5, tension: 0.25 },
    context_fit: { unreviewed: 0.25, consistent: 1, limited: 0.5, unavailable: 0.1 },
    textual_stability: { unreviewed: 0.25, stable: 1, translation_sensitive: 0.5, disputed: 0.25 },
    review_confidence: { unreviewed: 0.25, provisional: 0.5, reviewed: 1 },
  },
  factor_rationale: {
    directness: "An inferential argument receives less diagnostic weight than a direct one.",
    theory_fit: "Narrower or tension-bearing wording cannot stand in for an exact theory fit.",
    context_fit: "Missing context keeps a small diagnostic contribution but always fails maturity.",
    textual_stability: "Unresolved translation dependence reduces diagnostic weight and blocks maturity.",
    review_confidence: "Unreviewed inputs retain a preview contribution, never reviewed authority.",
  },
  strength_aggregation: "Product of five factors per citation; maximum per overlapping passage unit per lane, then sum. Challenges and counterexamples share a lane.",
  completeness_components: ["capture_coverage", "counterevidence_coverage", "context_coverage", "review_coverage",
    "claim_coverage", "textual_coverage", "independence_coverage", "provenance_coverage"],
  completeness_aggregation: "Equal arithmetic mean with fixed expected-group denominators. Capture coverage makes omitted counterevidence observable even before review.",
  empty_claim_coverage: 1, empty_expected_coverage: 0, minimum_reviewed_independent_groups: 2,
  raw_formula: "100 * S / (S + C)", candidate_formula: "50 + (raw_balance - 50) * completeness",
});

const requireValue = (condition, message) => { if (!condition) throw new TypeError("Generated proof: " + message); };
const sorted = values => [...new Set(values)].sort();
const ratio = (n, d) => d ? n / d : PROVISIONAL_PVS_CONTRACT.empty_expected_coverage;
const contains = (outer, inner) => outer.book_id === inner.book_id && outer.chapter === inner.chapter &&
  outer.verse_start <= inner.verse_start && outer.verse_end >= inner.verse_end;
const contextRecords = citation => ["frames", "roles", "relations", "interpretations"].flatMap(key => citation.context[key]);
const contextReviewed = citation => citation.context.status === "available" && contextRecords(citation).length > 0 &&
  contextRecords(citation).every(record => record.review_status === "project_reviewed");
function covers(citations, target) {
  // A selected-text obligation is bound to its exact canonical capture, including
  // its anchor snapshot. A selection never satisfies a whole-verse obligation.
  if (target.target_type === "text_span") return citations.some(citation => snapshotKey(citation.target) === snapshotKey(target));
  for (let verse = target.reference.verse_start; verse <= target.reference.verse_end; verse += 1) {
    if (!citations.some(citation => ["verse", "verse_range"].includes(citation.target.target_type) &&
      citation.target.translation_id === target.translation_id && contains(citation.target.reference, { ...target.reference, verse_start: verse, verse_end: verse }))) return false;
  }
  return true;
}
export function calculateCandidatePvs(input) {
  const data = copySnapshotData(input);
  exactSnapshotFields(data, ["S", "C", "completeness"]);
  const { S, C, completeness } = data;
  requireValue([S, C, completeness].every(Number.isFinite) && S >= 0 && C >= 0 && completeness >= 0 && completeness <= 1 &&
    Number.isFinite(S + C), "invalid calculation inputs");
  const raw_balance = S + C === 0 ? null : 100 * (S / (S + C));
  return freezeSnapshot({ contract_id: PROVISIONAL_PVS_CONTRACT.id, S, C, completeness, raw_balance,
    candidate_pvs: raw_balance === null ? null : 50 + (raw_balance - 50) * completeness,
    purpose: "diagnostic_preview_only" });
}

// V2 consumes saved review authority. V1 retains the explicit pure fixture path.
export function projectGeneratedTheoryProof(state, theoryVersionId, options) {
  options = copySnapshotData(options);
  exactSnapshotFields(options, ["profile"], ["coverage_plan", "assessment_inputs"]);
  const base = projectTheoryProof(state, theoryVersionId, { profile: options.profile });
  const durable = state.schema_version >= 2 ? projectDurableVerificationInputs(state, theoryVersionId) : null;
  if (durable) {
    requireValue(!Object.hasOwn(options, "coverage_plan") && !Object.hasOwn(options, "assessment_inputs"),
      "durable review authority cannot be overridden by transient inputs");
    options = { ...options, coverage_plan: durable.coverage_plan, assessment_inputs: durable.assessment_inputs };
  }
  const theory = state.theories.find(entry => entry.id === base.theory_version.theory_id);
  const citations = Object.values(base.by_role).flat();
  const plan = validateVerificationPlan(options.coverage_plan ?? null);
  const supplied = validateAssessmentInputs(options.assessment_inputs ?? null);
  const versionChanged = [plan, supplied].some(input => input && input.theory_version_id !== theoryVersionId);
  const reviews = supplied?.theory_version_id === theoryVersionId ? supplied : null;
  const expected = plan?.expected ?? [];
  const reviewById = new Map((reviews?.citations ?? []).map(entry => [entry.citation_id, entry]));
  for (const entry of reviewById.values()) {
    const citation = citations.find(item => item.id === entry.citation_id);
    requireValue(citation && snapshotKey(citation) === snapshotKey(entry.citation_snapshot), "review no longer matches exact citation capture; recalculate");
  }
  const assessments = citations.map(citation => assessCitation(citation, reviewById.get(citation.id)?.judgments));
  const assessed = new Map(assessments.map(entry => [entry.citation_id, entry]));
  const isReviewed = citation => reviewById.get(citation.id)?.provenance.authority === "explicit_review" &&
    Object.keys(ASSESSMENT_DIMENSIONS).every(name => !["unreviewed", "unavailable"].includes(assessed.get(citation.id).dimensions[name].value)) &&
    assessed.get(citation.id).dimensions.review_confidence.value === "reviewed";

  const units = consolidateEvidenceGroups(citations, expected);
  const groupReviews = new Map((reviews?.groups ?? []).map(entry => [entry.evidence_group_id, entry]));
  for (const id of groupReviews.keys()) requireValue(units.some(unit => unit.id === id), "review must name the consolidated evidence group");
  const evidenceGroups = units.map(unit => {
    const members = citations.filter(citation => contains(unit.reference, citation.evidence_group.reference));
    const review = groupReviews.get(unit.id);
    return { ...unit, citation_ids: members.map(entry => entry.id).sort(),
      independence: members.length ? review?.state ?? "not_established" : "not_established",
      independent_unit_id: members.length && review?.state === "reviewed_independent" ? review.unit_id : null,
      review: review ?? null,
      rationale: review?.rationale ?? "A distinct passage is not proof of independent evidence; no independence review supplied." };
  });
  const independentUnits = sorted(evidenceGroups.map(group => group.independent_unit_id).filter(Boolean));
  const required = expected.map(entry => {
    const matches = citations.filter(citation => citation.role === entry.role &&
      contains(entry.scope.reference, citation.target.reference));
    return { evidence_group_id: entry.evidence_group_id, role: entry.role,
      target: entry.target, citation_ids: matches.map(citation => citation.id).sort(), present: covers(matches, entry.target),
      reviewed: covers(matches.filter(isReviewed), entry.target),
      context_available: covers(matches.filter(citation => citation.context.status === "available"), entry.target),
      context_reviewed: covers(matches.filter(citation => contextReviewed(citation) && isReviewed(citation) &&
        assessed.get(citation.id).dimensions.context_fit.value === "consistent"), entry.target),
      textual_reviewed: covers(matches.filter(citation => isReviewed(citation) && assessed.get(citation.id).dimensions.textual_stability.value === "stable"), entry.target),
      provenance_reviewed: covers(matches.filter(citation => reviewById.get(citation.id)?.provenance.authority === "explicit_review"), entry.target) };
  });
  const counter = required.filter(entry => ["challenges", "counterexample"].includes(entry.role));
  const actualCounter = citations.filter(citation => ["challenges", "counterexample"].includes(citation.role));
  const counterGroupIds = sorted(counter.map(entry => entry.evidence_group_id));
  const obligationsFor = id => counter.filter(entry => entry.evidence_group_id === id);
  const counterevidence = { expected_group_ids: counterGroupIds,
    present_group_ids: counterGroupIds.filter(id => obligationsFor(id).every(entry => entry.present)),
    missing_group_ids: counterGroupIds.filter(id => obligationsFor(id).some(entry => !entry.present)),
    unreviewed_group_ids: counterGroupIds.filter(id => obligationsFor(id).some(entry => !entry.reviewed)),
    unreviewed_citation_ids: actualCounter.filter(citation => !isReviewed(citation)).map(citation => citation.id),
    review: reviews?.counterevidence_review ?? null,
    limitations: ["The explicit expected scope is a review obligation, not a claim of exhaustive canonical counterevidence."] };
  const claims = base.claims.map(claim => ({ claim, citation_ids: citations.filter(citation => citation.claim_id === claim.id).map(citation => citation.id),
    reviewed: citations.some(citation => citation.claim_id === claim.id && isReviewed(citation)) }));
  const components = {
    capture_coverage: ratio(required.filter(entry => entry.present).length, required.length),
    counterevidence_coverage: ratio(counter.filter(entry => entry.present).length, counter.length),
    context_coverage: ratio(required.filter(entry => entry.context_available).length, required.length),
    review_coverage: ratio(required.filter(entry => entry.reviewed).length, required.length),
    claim_coverage: claims.length ? ratio(claims.filter(entry => entry.reviewed).length, claims.length) : PROVISIONAL_PVS_CONTRACT.empty_claim_coverage,
    textual_coverage: ratio(required.filter(entry => entry.textual_reviewed).length, required.length),
    independence_coverage: ratio(Math.min(independentUnits.length, required.length), required.length),
    provenance_coverage: ratio(required.filter(entry => entry.provenance_reviewed).length, required.length),
  };
  const completeness = Object.values(components).reduce((sum, value) => sum + value, 0) / PROVISIONAL_PVS_CONTRACT.completeness_components.length;
  function strength(roles) {
    const inputs = evidenceGroups.map(group => {
      const candidates = citations.filter(citation => group.citation_ids.includes(citation.id) && roles.includes(citation.role)).map(citation => {
        const dimensions = assessed.get(citation.id).dimensions;
        const factors = Object.fromEntries(Object.entries(PROVISIONAL_PVS_CONTRACT.factors).map(([name, mapping]) => [name, mapping[dimensions[name].value]]));
        return { citation_id: citation.id, factors, contribution: Object.values(factors).reduce((product, value) => product * value, 1) };
      });
      return { evidence_group_id: group.id, candidates, contribution: Math.max(0, ...candidates.map(entry => entry.contribution)) };
    });
    return { inputs, value: inputs.reduce((sum, entry) => sum + entry.contribution, 0), rationale: PROVISIONAL_PVS_CONTRACT.strength_aggregation,
      limitations: ["provisional_uncalibrated_weights", "group_strength_is_not_proven_independence"] };
  }
  const supporting = strength(["supports"]);
  const challenging = strength(["challenges", "counterexample"]);
  const failed = [];
  const gate = (passed, name) => { if (!passed) failed.push(name); };
  gate(!versionChanged, "theory_version_changed");
  gate(plan !== null && required.length > 0, "expected_evidence_scope_missing");
  gate(required.length > 0 && required.every(entry => entry.present), "expected_evidence_missing");
  gate(independentUnits.length >= PROVISIONAL_PVS_CONTRACT.minimum_reviewed_independent_groups, "insufficient_reviewed_independent_groups");
  gate(counter.length > 0 && counter.every(entry => entry.present && entry.reviewed) && actualCounter.every(isReviewed) &&
    reviews?.counterevidence_review?.status === "reviewed", "counterevidence_unreviewed");
  gate(required.length > 0 && required.every(entry => entry.context_reviewed) && citations.every(citation =>
    contextReviewed(citation) && isReviewed(citation) && assessed.get(citation.id).dimensions.context_fit.value === "consistent"), "material_context_missing_or_unreviewed");
  gate(citations.length > 0 && citations.every(isReviewed) && required.every(entry => entry.reviewed), "review_confidence_insufficient");
  gate(claims.every(entry => entry.reviewed), "component_claims_uncovered");
  gate(required.length > 0 && required.every(entry => entry.textual_reviewed) && citations.every(citation =>
    isReviewed(citation) && assessed.get(citation.id).dimensions.textual_stability.value === "stable"), "source_translation_stability_unresolved");
  gate(PROVISIONAL_PVS_CONTRACT.calibrated, "calibration_provisional");
  const dimension = (inputs, rationale, limitations) => ({ inputs, rationale, limitations });
  const dimensions = {
    supporting_evidence_strength: supporting,
    challenging_evidence_strength: challenging,
    verification_completeness: { value: completeness, ...dimension({ components, expected: required },
      PROVISIONAL_PVS_CONTRACT.completeness_aggregation, ["expected_scope_must_not_shrink_when_citations_are_omitted", "preview_completeness_is_not_maturity"]) },
    component_claim_coverage: dimension({ status: claims.length ? "applicable" : "not_applicable", claims },
      "Each existing exact-version claim requires reviewed citation coverage; absent claims are not fabricated.", claims.filter(entry => !entry.reviewed).map(entry => entry.claim.id)),
    context_quality: dimension({ expected: required.map(entry => ({ evidence_group_id: entry.evidence_group_id,
      available: entry.context_available, reviewed: entry.context_reviewed })), captures: citations.map(citation => ({ citation_id: citation.id, context: citation.context,
      unreviewed_record_ids: contextRecords(citation).filter(record => record.review_status !== "project_reviewed").map(record => record.record_id) })) },
      "Historical #89 capture is retained. Availability does not by itself review a theological use.", ["missing_context_cannot_be_upgraded_by_review_arguments"]),
    textual_translation_stability: dimension(citations.map(citation => ({ citation_id: citation.id, source_edition: citation.source_edition,
      judgment: assessed.get(citation.id).dimensions.textual_stability })), "Packaged text identity is separate from review of material textual or translation dependence.", ["packaged_revision_is_not_textual_review"]),
    evidence_independence: dimension({ groups: evidenceGroups, reviewed_independent_unit_ids: independentUnits, reviewed_independent_group_count: independentUnits.length },
      "Overlapping scopes collapse across verses and translations; only explicit reviewed unit identities count.", ["different_references_do_not_establish_independence"]),
    provenance_review_quality: dimension({ coverage_provenance: plan?.provenance ?? null,
      citation_reviews: [...reviewById.values()], group_reviews: reviews?.groups ?? [] },
      "Scenario seeding and machine generation are not review. Every review has an explicit source, version and rationale.", ["no_popularity_or_private_annotation_authority"]),
  };
  const contextIncomplete = required.some(entry => !entry.context_available) || citations.some(citation => citation.context.status !== "available");
  return freezeSnapshot({ theory, theory_version: base.theory_version, claims: base.claims, by_role: base.by_role,
    ...(durable ? { review_state: durable.review_state } : {}),
    assessments, evidence_groups: evidenceGroups, counterevidence_coverage: counterevidence,
    unresolved_assumptions: ["Seed passage associations are provisional, not final exegesis.",
      "No claim is made that the expected passage inventory exhausts meaningful counterevidence.",
      ...(citations.some(citation => citation.context.bundle_ids.includes("context-bundle:bsb-john10-22-30:v1"))
        ? ["John 10 protection from being snatched does not alone settle every form of apostasy."] : [])],
    limitations: sorted([...base.limitations, ...failed]), dimensions,
    calculation: calculateCandidatePvs({ S: supporting.value, C: challenging.value, completeness }),
    maturity: { publishable_mature_score: failed.length === 0, mature_pvs: null, failed_gates: failed,
      status: contextIncomplete ? "context_incomplete" : "preliminary",
      plain_language_status: contextIncomplete ? "Context incomplete" : "Preliminary" } });
}
