import { projectGeneratedTheoryProof } from "./theory-generated-proof.js";
import { consolidateEvidenceGroups } from "./theory-verification-contract.js";
import { createVerseRangeTarget } from "./semantic-targets.js";
import { freezeSnapshot, snapshotKey } from "./theory-snapshot-validation.js";
import { nextTheorySessionSequence } from "./theory-working-set.js";

export const BOUNDED_REVIEW_NOTICE = "This review scope covers the current evidence set. It is not a claim that the app has found every possible supporting or challenging passage.";
export const REVIEW_ROLE_LABELS = Object.freeze({ supports: "Supports", challenges: "Challenges", qualifies: "Qualifies",
  contextualizes: "Context", background: "Background", parallel: "Parallel", counterexample: "Counterexample" });
export const REVIEW_DIMENSION_LABELS = Object.freeze({ supporting_evidence_strength: "Supporting evidence strength",
  challenging_evidence_strength: "Challenging evidence strength", verification_completeness: "Verification completeness",
  component_claim_coverage: "Component-claim coverage", context_quality: "Context quality",
  textual_translation_stability: "Textual / translation stability", evidence_independence: "Evidence independence",
  provenance_review_quality: "Provenance / review quality" });

// Presentation adapter only: exact captures and commands remain domain-owned.
export function projectBoundedReview(state, versionId) {
  const proof = projectGeneratedTheoryProof(state, versionId, { profile: "lab" });
  const citations = Object.values(proof.by_role).flat();
  const groups = consolidateEvidenceGroups(citations, []);
  const expected = citations.map(citation => {
    const group = groups.find(item => item.citation_ids.includes(citation.id));
    return { evidence_group_id: group.id,
      scope: createVerseRangeTarget({ translation_id: citation.target.translation_id, edition_id: citation.target.edition_id, reference: group.reference }),
      target: citation.target, role: citation.role };
  }).sort((a, b) => snapshotKey(a) < snapshotKey(b) ? -1 : snapshotKey(a) > snapshotKey(b) ? 1 : 0);
  const unique = [...new Map(expected.map(entry => [snapshotKey(entry), entry])).values()];
  const plan = state.verification_plans.find(item => item.id === proof.review_state.plan_version_id) ?? null;
  const canonicalScope = entries => entries.map(snapshotKey).sort();
  const scopeChanged = Boolean(plan && snapshotKey(canonicalScope(plan.expected)) !== snapshotKey(canonicalScope(unique)));
  const records = [...state.citation_reviews, ...state.evidence_group_reviews, ...state.counterevidence_reviews];
  const applicable = records.filter(record => proof.review_state.applicable_review_ids.includes(record.id));
  return freezeSnapshot({ proof, plan, expected: unique, scopeChanged, applicable, records,
    groups: consolidateEvidenceGroups(citations, plan?.expected ?? []) });
}

export function localReviewCommand(state, type, values) {
  const sequence = nextTheorySessionSequence(state);
  return freezeSnapshot({ ...values, id: "command:reader-review:" + sequence, type,
    provenance: { authority: "explicit_review", source_id: "local:reader-proof-review", version: "1",
      rationale: "The local user explicitly chose " + type + " for this exact theory version and bounded evidence scope. " + BOUNDED_REVIEW_NOTICE } });
}

export function boundedPlanCommand(state, versionId) {
  const model = projectBoundedReview(state, versionId);
  if (!model.expected.length) throw new TypeError("Add a Reader citation before starting a bounded review.");
  return model.plan
    ? localReviewCommand(state, "revise_verification_plan", { plan_version_id: model.plan.id, expected: model.expected })
    : localReviewCommand(state, "create_verification_plan", { plan_id: "plan:reader-review:" + nextTheorySessionSequence(state),
      theory_version_id: versionId, expected: model.expected });
}
