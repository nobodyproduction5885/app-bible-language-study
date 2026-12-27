import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { featureById } from "../app/src/feature-registry.js";
import { resolveFeatureProfile, featureEnabled } from "../app/src/feature-profiles.js";
import { DETAIL_VIEW_IDS, uiActionContract, normalizeDetailViewId } from "../app/src/ui-contracts.js";
import { STORAGE_KEYS } from "../app/src/config.js";
import { createReaderCitationSession, prepareReaderCitation } from "../app/src/reader-citation-session.js";
import { applyTheoryCommand, upgradeTheoryWorkingSet } from "../app/src/theory-working-set.js";
import { createVerseTarget, createVerseRangeTarget, createTextSpanTarget } from "../app/src/semantic-targets.js";
import { CITATION_ROLES } from "../app/src/theory-citations.js";
import { validateVerificationPlan } from "../app/src/theory-verification-contract.js";
import { PROOF_DIMENSIONS, PROVISIONAL_PVS_CONTRACT } from "../app/src/theory-generated-proof.js";
import { serializeReviewedTheoryWorkingSet, rehydrateReviewedTheoryWorkingSet } from "../app/src/theory-review-persistence.js";
import { projectBoundedReview, boundedPlanCommand, localReviewCommand, BOUNDED_REVIEW_NOTICE,
  REVIEW_ROLE_LABELS, REVIEW_DIMENSION_LABELS } from "../app/src/theory-review-presentation.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const john = JSON.parse(read("app/data/verses/bsb/john.json"));
const packageManifest = JSON.parse(read("app/data/package-manifest.json"));
const lab = { profile: "lab" };
const clone = value => JSON.parse(JSON.stringify(value));
const verse = (number, chapter = 10) => createVerseTarget(`john:${chapter}:${number}`, "bsb");
const span = (number, start = 0, end = 10) => createTextSpanTarget(verse(number), {
  char_start: start, char_end: end, text_snapshot: john.chapters[10][number].slice(start, end),
});
const version = state => state.theory_versions[0].id;
const model = state => projectBoundedReview(state, version(state));
const execute = (state, type, values = {}, options = lab) => applyTheoryCommand(state,
  { id: "command:presentation-test:" + (state.command_log.length + 1), type, ...values }, options);
const save = (state, type, values) => applyTheoryCommand(state, localReviewCommand(state, type, values), lab);
const start = state => applyTheoryCommand(state, boundedPlanCommand(state, version(state)), lab);
const reload = state => rehydrateReviewedTheoryWorkingSet(clone(serializeReviewedTheoryWorkingSet(state, lab)), lab);
const judgments = (context = "consistent", confidence = "reviewed") => Object.fromEntries(Object.entries({
  directness: "direct", theory_fit: "exact", context_fit: context, textual_stability: "stable", review_confidence: confidence,
}).map(([name, value]) => [name, { value, rationale: "Explicit synthetic judgment for this exact captured selection." }]));
function empty() {
  return upgradeTheoryWorkingSet(createReaderCitationSession("lab").getSnapshot().working, lab);
}
function add(state, target, role = "supports", suffix = "one") {
  const quote = target.target_type === "text_span" ? target.anchor.text_snapshot : john.chapters[target.reference.chapter][target.reference.verse_start];
  const capture = prepareReaderCitation({ target, quote, verseBook: john, packageManifest });
  assert.equal(capture.status, "available");
  return execute(state, "add_citation", { ...capture.input, theory_version_id: version(state), role,
    citation_id: "citation:presentation:" + suffix }, { ...lab, context_bundles: capture.bundle ? [capture.bundle] : [] });
}
function fixture() {
  let state = add(empty(), span(27), "supports", "support-span");
  state = add(state, span(27, 10, 20), "challenges", "challenge-span");
  return add(state, verse(28), "supports", "whole-verse");
}
function reviewCitation(state, citation = state.citations[0], values = judgments()) {
  return save(state, "review_citation", { theory_version_id: version(state), plan_version_id: model(state).plan.id,
    citation_id: citation.id, citation_snapshot: citation, judgments: values });
}
function reviewAll(state) {
  for (const citation of state.citations) state = reviewCitation(state, citation);
  const current = model(state), group = current.groups[0];
  state = save(state, "review_evidence_group", { theory_version_id: version(state), plan_version_id: current.plan.id,
    evidence_group_id: group.id, group_snapshot: group, state: "reviewed_independent", unit_id: "unit:local-review:" + group.id,
    rationale: "Explicit synthetic review identifies this consolidated scene as one unit." });
  return save(state, "review_counterevidence", { theory_version_id: version(state), plan_version_id: model(state).plan.id,
    status: "reviewed", rationale: "Explicit synthetic review of all obligations in this bounded scope." });
}

export function runTheoryReviewPresentationTests() {
  let passed = 0;
  const check = (name, fn) => { try { fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; } };
  check("canonical proof action and detail view belong only to the existing Lab collector", () => {
    const feature = featureById("theory-collector"), action = uiActionContract("review-proof");
    assert.equal(action.label, "Review proof"); assert.equal(action.featureId, feature.id);
    assert.equal(action.viewId, DETAIL_VIEW_IDS.theoryProof); assert.equal(normalizeDetailViewId(action.viewId), "theory-proof");
    assert.equal(feature.lifecycle, "lab"); assert.deepEqual(feature.defaultProfiles, ["lab"]);
    assert.equal(feature.unavailableBehavior, "hide"); assert.equal(feature.portableUserData, true);
    assert.deepEqual(feature.storageNamespaces, ["theoryWorkingSet"]);
    assert.ok(feature.ownedControlIds.includes("reviewProof"));
    assert.ok(feature.testOwners.includes("tests/theory-review-presentation.mjs"));
    assert.ok(feature.testOwners.includes("app/scripts/theory-proof-interaction-test.mjs"));
    assert.equal(featureEnabled(resolveFeatureProfile("stable"), feature.id), false);
    assert.equal(featureEnabled(resolveFeatureProfile("lab"), feature.id), true);
  });
  check("all seven lanes and eight inspectable dimensions retain accepted names", () => {
    assert.deepEqual(Object.keys(REVIEW_ROLE_LABELS), CITATION_ROLES);
    assert.equal(REVIEW_ROLE_LABELS.contextualizes, "Context");
    assert.deepEqual(Object.keys(REVIEW_DIMENSION_LABELS), PROOF_DIMENSIONS);
    const proof = model(fixture()).proof;
    for (const key of PROOF_DIMENSIONS) {
      assert.ok(proof.dimensions[key].inputs); assert.equal(typeof proof.dimensions[key].rationale, "string");
      assert.ok(Array.isArray(proof.dimensions[key].limitations));
    }
  });
  check("empty evidence cannot fabricate a bounded review plan", () => {
    const state = empty(), projected = model(state);
    assert.equal(projected.plan, null); assert.deepEqual(projected.expected, []);
    assert.throws(() => boundedPlanCommand(state, version(state)), /Add a Reader citation/);
    assert.equal(state.verification_plans.length, 0);
  });
  check("current captures keep exact spans and roles in one accepted contextual group", () => {
    const state = fixture(), projected = model(state);
    assert.equal(projected.expected.length, 3); assert.equal(projected.groups.length, 1);
    assert.equal(projected.groups[0].id, "evidence-group:john:10:22:30");
    for (const citation of state.citations) {
      const entry = projected.expected.find(value => value.role === citation.role && value.target.target_id === citation.target.target_id);
      assert.deepEqual(entry.target, citation.target); assert.equal(entry.evidence_group_id, projected.groups[0].id);
      assert.deepEqual(entry.scope.reference, projected.groups[0].reference);
    }
    assert.deepEqual(projected, model(fixture()));
    assert.match(BOUNDED_REVIEW_NOTICE, /current evidence set/); assert.match(BOUNDED_REVIEW_NOTICE, /not a claim/);
    assert.ok(Object.isFrozen(projected.expected));
  });
  check("bounded plan records explicit local action with deterministic identity and replay semantics", () => {
    const before = fixture(), command = boundedPlanCommand(before, version(before));
    assert.deepEqual(command, boundedPlanCommand(before, version(before)));
    assert.equal(command.id, "command:reader-review:" + (before.command_log.length + 1));
    assert.equal(command.provenance.authority, "explicit_review");
    assert.equal(command.provenance.source_id, "local:reader-proof-review");
    assert.ok(command.provenance.rationale.includes(BOUNDED_REVIEW_NOTICE));
    const state = applyTheoryCommand(before, command, lab);
    assert.equal(applyTheoryCommand(state, command, lab), state);
    assert.throws(() => applyTheoryCommand(state, { ...command, plan_id: "plan:conflict" }, lab), /reus|different|conflict/i);
    assert.equal(model(state).plan.revision, 1); assert.equal(model(state).scopeChanged, false);
  });
  check("exact duplicate obligations still reject while multiple targets and roles remain valid", () => {
    const state = start(fixture()), plan = model(state).plan;
    const input = { theory_version_id: plan.theory_version_id, expected: clone(plan.expected), provenance: plan.provenance };
    assert.equal(validateVerificationPlan(input).expected.length, 3);
    const sameTargetDifferentRole = { ...clone(input.expected[0]), role: "counterexample" };
    assert.equal(validateVerificationPlan({ ...input, expected: [...input.expected, sameTargetDifferentRole] }).expected.length, 4);
    assert.throws(() => validateVerificationPlan({ ...input, expected: [...input.expected, clone(input.expected[0])] }), /duplicate expected/);
  });
  check("plan target validation rejects noncanonical unsafe and unsupported selections", () => {
    const state = start(fixture()), plan = model(state).plan;
    const original = plan.expected.find(entry => entry.target.target_type === "text_span");
    const input = target => ({ theory_version_id: version(state), expected: [{ ...original, target }], provenance: plan.provenance });
    for (const target of [{ ...original.target, target_id: "forged" },
      { ...original.target, edition_id: "invented" },
      createTextSpanTarget(verse(27), { char_start: Number.MAX_SAFE_INTEGER + 1, char_end: Number.MAX_SAFE_INTEGER + 4, text_snapshot: "x" }),
      { ...original.target, target_type: "chapter" }]) assert.throws(() => validateVerificationPlan(input(target)), TypeError);
  });
  check("bounded selected text is covered by exact capture and never by a different anchor snapshot", () => {
    let state = start(fixture());
    assert.ok(model(state).proof.dimensions.verification_completeness.inputs.expected.every(entry => entry.present));
    const plan = model(state).plan, expected = clone(plan.expected);
    const entry = expected.find(item => item.target.target_type === "text_span");
    entry.target = createTextSpanTarget(entry.target, { ...entry.target.anchor, text_snapshot: "Different captured source wording" });
    state = save(state, "revise_verification_plan", { plan_version_id: plan.id, expected });
    const obligation = model(state).proof.dimensions.verification_completeness.inputs.expected.find(item => item.target.target_id === entry.target.target_id);
    assert.equal(obligation.present, false); assert.equal(model(state).scopeChanged, true);
  });
  check("text spans do not satisfy expected whole-verse or passage coverage", () => {
    let state = start(add(empty(), span(27), "supports", "partial"));
    const original = model(state).plan;
    for (const target of [verse(27), createVerseRangeTarget("john:10:27", 29, "bsb")]) {
      state = save(state, "revise_verification_plan", { plan_version_id: model(state).plan.id,
        expected: [{ ...original.expected[0], target }] });
      assert.equal(model(state).proof.dimensions.verification_completeness.inputs.expected[0].present, false);
    }
  });
  check("counterevidence group collections deduplicate and require every obligation in that group", () => {
    let state = add(empty(), span(27), "challenges", "first-challenge");
    state = start(add(state, span(28), "counterexample", "second-challenge"));
    const group = "evidence-group:john:10:22:30";
    let counter = model(state).proof.counterevidence_coverage;
    assert.deepEqual(counter.expected_group_ids, [group]); assert.deepEqual(counter.present_group_ids, [group]);
    assert.deepEqual(counter.unreviewed_group_ids, [group]);
    state = execute(state, "remove_citation", { citation_id: "citation:presentation:second-challenge" });
    counter = model(state).proof.counterevidence_coverage;
    assert.deepEqual(counter.expected_group_ids, [group]); assert.deepEqual(counter.present_group_ids, []);
    assert.deepEqual(counter.missing_group_ids, [group]); assert.deepEqual(counter.unreviewed_group_ids, [group]);
  });
  check("citation review revisions remain historical and exact current review survives V2 reload", () => {
    let state = start(fixture()); state = reviewCitation(state);
    const first = state.citation_reviews[0];
    state = reviewCitation(state, state.citations[0], judgments("limited", "provisional"));
    const current = state.citation_reviews[1], projected = model(state);
    assert.equal(current.revision, 2); assert.equal(current.supersedes_id, first.id);
    assert.ok(projected.proof.review_state.historical_review_ids.includes(first.id));
    assert.deepEqual(projected.applicable.map(item => item.id), [current.id]);
    assert.deepEqual(current.citation_snapshot, state.citations[0]);
    assert.deepEqual(model(reload(state)), projected);
    assert.equal(serializeReviewedTheoryWorkingSet(state, lab).version, 2);
  });
  check("group and counterevidence reviews retain exact snapshot authority through reload", () => {
    const state = reviewAll(start(fixture())), projected = model(state), restored = reload(state);
    assert.equal(projected.applicable.length, state.citations.length + 2);
    assert.deepEqual(state.evidence_group_reviews[0].group_snapshot, projected.groups[0]);
    assert.equal(projected.proof.dimensions.evidence_independence.inputs.reviewed_independent_group_count, 1);
    assert.equal(projected.proof.counterevidence_coverage.review.status, "reviewed");
    assert.deepEqual(model(restored), projected);
    const session = createReaderCitationSession("lab", { workingSet: restored });
    assert.equal(session.getSnapshot().collecting, false);
    assert.equal(session.getSnapshot().working.current_verification_plans[0].plan_version_id, projected.plan.id);
  });
  check("citation mutation makes review stale immediately and refresh never silently carries reviews forward", () => {
    let state = reviewAll(start(fixture())), oldPlan = model(state).plan;
    const citation = state.citations[0];
    state = execute(state, "change_citation_role", { citation_id: citation.id, role: "qualifies" });
    let projected = model(state);
    assert.equal(projected.scopeChanged, true); assert.equal(projected.plan.id, oldPlan.id);
    assert.ok(projected.proof.review_state.stale_reviews.some(item => item.reasons.includes("citation_capture_changed")));
    const command = boundedPlanCommand(state, version(state));
    assert.equal(command.type, "revise_verification_plan"); assert.equal(command.plan_version_id, oldPlan.id);
    state = applyTheoryCommand(state, command, lab); projected = model(state);
    assert.equal(projected.plan.revision, 2); assert.equal(projected.plan.supersedes_id, oldPlan.id);
    assert.deepEqual(projected.applicable, []); assert.equal(projected.scopeChanged, false);
    assert.ok(projected.proof.review_state.stale_reviews.every(item => item.reasons.includes("plan_version_changed")));
    assert.deepEqual(model(reload(state)), projected);
  });
  check("refresh uses only current capture scope without silently preserving removed expectations", () => {
    let state = start(fixture());
    const original = model(state).plan;
    state = execute(state, "remove_citation", { citation_id: state.citations[0].id });
    assert.equal(model(state).plan.expected.length, original.expected.length);
    assert.equal(model(state).expected.length, original.expected.length - 1);
    assert.equal(model(state).scopeChanged, true);
    state = start(state); assert.equal(model(state).plan.expected.length, original.expected.length - 1);
    assert.equal(state.verification_plans[0], original);
  });
  check("theory wording revision creates an unreviewed exact version while old proof stays inspectable", () => {
    let state = reviewAll(start(fixture())); const oldVersion = version(state), original = model(state);
    state = execute(state, "revise_theory", { theory_id: state.theories[0].id, statement: "A materially revised exact position." });
    const newVersion = state.theory_versions.at(-1).id;
    const current = projectBoundedReview(state, newVersion);
    assert.equal(current.plan, null); assert.deepEqual(current.applicable, []); assert.deepEqual(current.expected, []);
    assert.deepEqual(projectBoundedReview(state, oldVersion).proof, original.proof);
    assert.equal(current.proof.maturity.publishable_mature_score, false);
  });
  check("missing reviewed context stays unavailable despite review input and score stays withheld", () => {
    let state = start(add(empty(), verse(1, 15), "supports", "missing-context"));
    state = reviewCitation(state, state.citations[0], judgments());
    const projected = model(state);
    assert.equal(projected.proof.assessments[0].dimensions.context_fit.value, "unavailable");
    assert.equal(projected.proof.maturity.plain_language_status, "Context incomplete");
    assert.ok(projected.proof.maturity.failed_gates.includes("material_context_missing_or_unreviewed"));
    assert.equal(projected.proof.maturity.mature_pvs, null);
    const view = read("app/src/views/theory-proof-view.js");
    assert.match(view, /missingContext\s*\?\s*\["unavailable"\]/);
    assert.match(view, /name === "context_fit" && missingContext\) value\.disabled = true/);
  });
  check("fully explicit synthetic reviews never calibrate or publish a mature score", () => {
    const proof = model(reviewAll(start(fixture()))).proof;
    assert.equal(PROVISIONAL_PVS_CONTRACT.calibrated, false);
    assert.ok(proof.maturity.failed_gates.includes("calibration_provisional"));
    assert.equal(proof.maturity.publishable_mature_score, false); assert.equal(proof.maturity.mature_pvs, null);
  });
  check("presentation command and projection execution require no clock or randomness", () => {
    const state = fixture(), expected = boundedPlanCommand(state, version(state));
    const SavedDate = globalThis.Date, savedRandom = Math.random;
    try {
      globalThis.Date = new Proxy(SavedDate, { construct() { throw new Error("Clock used"); },
        apply() { throw new Error("Clock used"); }, get(target, key) {
          if (key === "now") return () => { throw new Error("Clock used"); };
          return Reflect.get(target, key);
        } });
      Math.random = () => { throw new Error("Randomness used"); };
      assert.deepEqual(boundedPlanCommand(state, version(state)), expected);
      assert.deepEqual(model(state), model(fixture()));
    } finally { globalThis.Date = SavedDate; Math.random = savedRandom; }
  });
  check("pure adapter and rendered view retain existing authority and frozen portable boundary", () => {
    const adapter = read("app/src/theory-review-presentation.js"), view = read("app/src/views/theory-proof-view.js");
    assert.doesNotMatch(adapter, /\b(?:document|window|localStorage|indexedDB|fetch|XMLHttpRequest|WebSocket)\b/);
    assert.doesNotMatch(adapter, /Date\.now|new Date\(|Math\.random|randomUUID/);
    assert.doesNotMatch(adapter, /(?:from|import\s*\()\s*["'](?:node:|https?:|.*platform\/)/);
    assert.doesNotMatch(view, /\b(?:localStorage|indexedDB|fetch|XMLHttpRequest|WebSocket)\b|__TAURI__|invoke\s*\(/);
    assert.doesNotMatch(view, /\.renderChapter\s*\(|candidate_pvs|raw_balance/);
    assert.match(view, /session\.execute\(command\)/); assert.match(view, /ASSESSMENT_DIMENSIONS/);
    assert.match(view, /MATURE SCORE WITHHELD/); assert.match(view, /forceHistory:\s*true/);
    assert.equal(Object.hasOwn(STORAGE_KEYS, "theoryWorkingSet"), false);
    assert.match(read("app/src/stores.js"), /USER_DATA_EXPORT_VERSION = 3/);
    assert.doesNotMatch(read("app/src/stores.js"), /theoryWorkingSet|citation_reviews|verification_plans/);
    const envelope = serializeReviewedTheoryWorkingSet(reviewAll(start(fixture())), lab);
    assert.equal(envelope.version, 2);
    assert.ok(!Object.keys(envelope.working_set).some(key => /proof|calculation|mature_pvs/.test(key)));
  });
  return { passed, failed: 0, scope: "Rendered Lab proof/review presentation, bounded exact plans and unchanged V2 authority" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(runTheoryReviewPresentationTests());
