import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createTheoryWorkingSet, applyTheoryCommand, upgradeTheoryWorkingSet, validateTheoryWorkingSet, nextTheorySessionSequence } from "../app/src/theory-working-set.js";
import { createReaderCitationSession, prepareReaderCitation, READER_THEORY_FIXTURE } from "../app/src/reader-citation-session.js";
import { createVerseTarget, createVerseRangeTarget } from "../app/src/semantic-targets.js";
import { consolidateEvidenceGroups } from "../app/src/theory-verification-contract.js";
import { serializeReviewedTheoryWorkingSet, rehydrateReviewedTheoryWorkingSet } from "../app/src/theory-review-persistence.js";
import { prepareImportedTheoryWorkingSet, migrateReviewedTheoryWorkingSet, rehydrateImportedTheoryWorkingSet,
  serializeImportedTheoryWorkingSet } from "../app/src/theory-import-persistence.js";
import { projectGeneratedTheoryProof } from "../app/src/theory-generated-proof.js";
import { localReviewCommand } from "../app/src/theory-review-presentation.js";
import { snapshotKey } from "../app/src/theory-snapshot-validation.js";
import { THEORY_BUNDLE_KIND, THEORY_BUNDLE_VERSION, THEORY_SEMANTIC_FIELDS, exportPortableTheoryBundle,
  restorePortableTheoryBundle, isPortableTheoryBundle, preparePortableTheoryMerge, preparePortableTheoryReplace,
  TheoryPortabilityConflict } from "../app/src/theory-portability.js";

const lab = { profile: "lab" };
const clone = value => JSON.parse(JSON.stringify(value));
const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const john = JSON.parse(read("app/data/verses/bsb/john.json"));
const packageManifest = JSON.parse(read("app/data/package-manifest.json"));
const provenance = { authority: "explicit_review", source_id: "test:portable-local-review", version: "1",
  rationale: "Explicit synthetic local review for portability contracts, not accepted exegesis." };
const judgments = () => Object.fromEntries(Object.entries({ directness: "direct", theory_fit: "exact", context_fit: "consistent",
  textual_stability: "stable", review_confidence: "reviewed" }).map(([key, value]) => [key, { value, rationale: "Exact synthetic review judgment." }]));
const command = (state, type, values = {}, suffix = String(state.command_log.length + 1), options = lab) =>
  applyTheoryCommand(state, { id: "command:portable-test:" + suffix, type, ...values }, options);
const empty = () => upgradeTheoryWorkingSet(createReaderCitationSession("lab").getSnapshot().working, lab);
const version = state => state.current_versions.find(entry => entry.theory_id === READER_THEORY_FIXTURE.theories[0].id).theory_version_id;
function add(state, verseNumber, id, claim = null) {
  const target = createVerseTarget("john:10:" + verseNumber, "bsb");
  const capture = prepareReaderCitation({ target, quote: john.chapters[10][verseNumber], verseBook: john, packageManifest });
  return command(state, "add_citation", { ...capture.input, theory_version_id: version(state), citation_id: id,
    claim, note: "Exact preserved note \nwith whitespace.", role: "supports" }, undefined,
  { ...lab, context_bundles: [capture.bundle] });
}
function plan(state, id = "plan:portable") {
  const expected = state.citations.map(citation => ({ evidence_group_id: citation.evidence_group.id,
    scope: createVerseRangeTarget("john:10:22", 30, "bsb"), target: citation.target, role: citation.role }));
  return command(state, "create_verification_plan", { plan_id: id, theory_version_id: version(state), expected, provenance });
}
function reviewCitation(state, citation, suffix, judgmentValues = judgments()) {
  const planVersion = state.current_verification_plans.find(entry => entry.theory_version_id === citation.theory_version_id).plan_version_id;
  return command(state, "review_citation", { theory_version_id: citation.theory_version_id, plan_version_id: planVersion,
    citation_id: citation.id, citation_snapshot: citation, judgments: judgmentValues, provenance }, suffix);
}
export function createPortableTheoryFixture() {
  let state = add(empty(), 27, "citation:portable:current", { id: "claim:portable:current", statement: "Retained component claim." });
  state = add(state, 28, "citation:portable:historical", { id: "claim:portable:orphan", statement: "Retain this claim after citation removal." });
  state = plan(state);
  state = reviewCitation(state, state.citations[0]);
  state = reviewCitation(state, state.citations[0]);
  state = reviewCitation(state, state.citations[1]);
  const currentPlan = state.verification_plans.at(-1), group = consolidateEvidenceGroups(state.citations, currentPlan.expected)[0];
  state = command(state, "review_evidence_group", { theory_version_id: version(state), plan_version_id: currentPlan.id,
    evidence_group_id: group.id, group_snapshot: group, state: "reviewed_independent", unit_id: "unit:portable:scene",
    rationale: "Explicit synthetic consolidated scene review.", provenance });
  state = command(state, "review_counterevidence", { theory_version_id: version(state), plan_version_id: currentPlan.id,
    status: "reviewed", rationale: "Explicit bounded counterevidence assessment.", provenance });
  state = command(state, "remove_citation", { citation_id: "citation:portable:historical" });
  state = command(state, "revise_verification_plan", { plan_version_id: currentPlan.id,
    expected: currentPlan.expected.filter(item => item.target.reference.verse_start === 27),
    provenance: { ...provenance, version: "2", rationale: "Explicit revision keeps old reviews historical." } });
  return state;
}
const expectConflict = (fn, code) => assert.throws(fn, error => error instanceof TheoryPortabilityConflict &&
  error.conflicts.some(conflict => conflict.code === code));
const canonical = value => snapshotKey(restorePortableTheoryBundle(value));

export function runTheoryPortabilityTests() {
  let passed = 0;
  const check = (name, fn) => { try { fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; } };
  check("untouched Reader bootstrap has no portable authority", () => {
    assert.equal(exportPortableTheoryBundle(empty()), null);
    const active = command(empty(), "set_active_theory", { theory_id: READER_THEORY_FIXTURE.theories[0].id });
    assert.equal(exportPortableTheoryBundle(active), null, "session choice is not portable authority");
  });
  check("citation retains only required bootstrap topic theory and version", () => {
    const bundle = exportPortableTheoryBundle(add(empty(), 27, "citation:portable:one"));
    assert.equal(bundle.kind, THEORY_BUNDLE_KIND); assert.equal(bundle.version, THEORY_BUNDLE_VERSION);
    assert.equal(bundle.topics.length, 1); assert.equal(bundle.theories.length, 1); assert.equal(bundle.theory_versions.length, 1);
    assert.equal(bundle.theories[0].id, READER_THEORY_FIXTURE.theories[0].id);
  });
  check("pinning or revising bootstrap becomes durable user authority", () => {
    const pinned = command(empty(), "set_theory_pinned", { theory_id: READER_THEORY_FIXTURE.theories[1].id, pinned: true });
    assert.deepEqual(exportPortableTheoryBundle(pinned).pinned_theory_ids, [READER_THEORY_FIXTURE.theories[1].id]);
    const revised = command(empty(), "revise_theory", { theory_id: READER_THEORY_FIXTURE.theories[0].id, statement: "Explicit user wording." });
    assert.equal(exportPortableTheoryBundle(revised).theory_versions.length, 2);
  });
  const fixture = createPortableTheoryFixture(), populated = exportPortableTheoryBundle(fixture);
  check("populated bundle round trip reconstructs every exact semantic payload", () => {
    const restored = restorePortableTheoryBundle(clone(populated));
    assert.deepEqual(restored, populated); assert.equal(isPortableTheoryBundle(restored), true);
    assert.equal(isPortableTheoryBundle(clone(restored)), false);
    assert.deepEqual(preparePortableTheoryReplace(clone(populated)), restored);
    assert(Object.isFrozen(restored) && Object.isFrozen(restored.citation_reviews));
  });
  check("quote source context and provenance retain exact historical snapshots", () => {
    assert.deepEqual(populated.citations, fixture.citations);
    assert.equal(populated.citations[0].quoted_snapshot, john.chapters[10][27]);
    assert.match(populated.citations[0].source_edition.version, /^sha256:/);
    assert(populated.citations[0].context.frames.some(frame => frame.frame_kind === "scene"));
    assert.deepEqual(populated.evidence_group_reviews[0].provenance, provenance);
  });
  check("orphan claims and removed citation review captures survive", () => {
    assert(populated.claims.some(claim => claim.id === "claim:portable:orphan"));
    assert.equal(populated.citations.some(citation => citation.id === "citation:portable:historical"), false);
    assert(populated.citation_reviews.some(review => review.citation_id === "citation:portable:historical"));
    assert(populated.counterevidence_reviews[0].evidence_snapshot.citations.some(citation => citation.id === "citation:portable:historical"));
  });
  check("review revisions and explicit current mappings survive", () => {
    assert.equal(populated.citation_reviews.length, 3);
    const revised = populated.citation_reviews.find(review => review.revision === 2);
    assert(populated.citation_reviews.some(review => review.id === revised.supersedes_id));
    assert.equal(populated.verification_plans.length, 2);
    assert.equal(populated.current_verification_plans[0].plan_version_id, "plan:portable:v2");
    assert.deepEqual(populated.current_versions, fixture.current_versions.filter(mapping => mapping.theory_id === populated.theories[0].id));
  });
  check("closed bundle excludes operational and derived authority", () => {
    assert.deepEqual(Object.keys(populated).sort(), ["kind", "version", ...THEORY_SEMANTIC_FIELDS].sort());
    for (const key of ["profile", "command_log", "citation_history", "review_history", "active_role", "active_theory_id", "recency", "proof", "candidate_pvs", "mature_pvs", "winner", "popularity"])
      assert.throws(() => restorePortableTheoryBundle({ ...clone(populated), [key]: [] }), TypeError);
  });
  check("malformed unknown future and prototype data fails closed", () => {
    for (const edit of [value => { value.version = 2; }, value => { value.kind = "foreign"; },
      value => { value.theories[0].unknown = true; }, value => { value.citations[0].source_edition.version = null; },
      value => { value.citations[0].context.frames[0].provenance[0].source_version = null; },
      value => { value.citation_reviews[0].judgments.context_fit.value = "invented"; }]) {
      const value = clone(populated); edit(value); const bytes = JSON.stringify(value);
      assert.throws(() => restorePortableTheoryBundle(value), TypeError); assert.equal(JSON.stringify(value), bytes);
    }
    const value = Object.defineProperty({}, "kind", { enumerable: true, get() { throw new Error("must not invoke accessor"); } });
    assert.throws(() => restorePortableTheoryBundle(value), /plain enumerable/);
  });
  check("same IDs with identical records dedupe without losing review history", () => {
    assert.deepEqual(preparePortableTheoryMerge(populated, clone(populated)), populated);
  });
  check("same IDs with incompatible citation capture conflict", () => {
    const incoming = clone(populated); incoming.citations[0].note = "Other first-capture note.";
    expectConflict(() => preparePortableTheoryMerge(populated, incoming), "incompatible_id");
  });
  check("different citation IDs with identical logical identity conflict", () => {
    const incoming = clone(populated); incoming.citations[0].id = "citation:portable:collision";
    expectConflict(() => preparePortableTheoryMerge(populated, incoming), "logical_citation_collision");
  });
  check("disjoint theories merge without selecting a winner", () => {
    let other = createTheoryWorkingSet(lab);
    other = command(other, "create_theory", { topic: { id: "topic:portable:other", question: "Another bounded question?" },
      theory_id: "theory:portable:other", statement: "Another user theory." });
    const merged = preparePortableTheoryMerge(populated, exportPortableTheoryBundle(other));
    assert.equal(merged.theories.length, 2); assert.equal(merged.citations.length, 1);
    assert.equal(Object.hasOwn(merged, "winner"), false);
  });
  check("theory revision descendants supersede prior current mappings deterministically", () => {
    const next = command(fixture, "revise_theory", { theory_id: populated.theories[0].id, statement: "New exact user theory statement." });
    const incoming = exportPortableTheoryBundle(next);
    assert.deepEqual(preparePortableTheoryMerge(populated, incoming), incoming);
    assert.deepEqual(preparePortableTheoryMerge(incoming, populated), incoming);
  });
  check("divergent theory heads reject instead of choosing wording or array order", () => {
    const left = exportPortableTheoryBundle(command(fixture, "revise_theory", { theory_id: populated.theories[0].id, statement: "Branch A." }, "theory-branch-a"));
    const right = exportPortableTheoryBundle(command(fixture, "revise_theory", { theory_id: populated.theories[0].id, statement: "Branch B." }, "theory-branch-b"));
    expectConflict(() => preparePortableTheoryMerge(left, right), "divergent_current_heads");
  });
  check("divergent independent current plan families reject", () => {
    const next = command(fixture, "create_verification_plan", { plan_id: "plan:portable:alternative", theory_version_id: version(fixture),
      expected: fixture.verification_plans.at(-1).expected, provenance });
    const alternative = exportPortableTheoryBundle(next);
    expectConflict(() => preparePortableTheoryMerge(populated, alternative), "divergent_current_heads");
  });
  check("same plan version ID with divergent scope rejects", () => {
    const changed = clone(populated); changed.verification_plans.at(-1).provenance.rationale = "Different scope review authority.";
    expectConflict(() => preparePortableTheoryMerge(populated, changed), "incompatible_id");
  });
  check("divergent review family heads reject", () => {
    const left = exportPortableTheoryBundle(reviewCitation(fixture, fixture.citations[0], "review-branch-a"));
    const right = exportPortableTheoryBundle(reviewCitation(fixture, fixture.citations[0], "review-branch-b"));
    expectConflict(() => preparePortableTheoryMerge(left, right), "divergent_review_family_heads");
  });
  check("dangling theory review and plan lineage rejects", () => {
    for (const edit of [value => { value.theory_versions[0].supersedes_id = "missing:version"; },
      value => { value.verification_plans.at(-1).supersedes_id = "missing:plan"; },
      value => { value.citation_reviews.find(review => review.revision === 2).supersedes_id = "review:missing"; },
      value => { value.current_versions[0].theory_version_id = "missing:version"; },
      value => { value.current_verification_plans[0].plan_version_id = "plan:portable:v1"; }]) {
      const changed = clone(populated); edit(changed); assert.throws(() => restorePortableTheoryBundle(changed), TypeError);
    }
  });
  check("canonical merge and restore are independent of collection ordering", () => {
    const reordered = clone(populated);
    for (const field of THEORY_SEMANTIC_FIELDS) reordered[field].reverse();
    assert.equal(canonical(reordered), canonical(populated));
    assert.deepEqual(preparePortableTheoryMerge(reordered, populated), preparePortableTheoryMerge(populated, reordered));
  });
  check("scenario provenance cannot become durable review authority", () => {
    for (const collection of ["citation_reviews", "evidence_group_reviews", "counterevidence_reviews"]) {
      const changed = clone(populated); changed[collection][0].provenance.authority = "provisional_project_scenario";
      assert.throws(() => restorePortableTheoryBundle(changed), /explicit local review authority/);
    }
  });
  check("exact historical group and counter snapshots are validated", () => {
    for (const edit of [value => { value.evidence_group_reviews[0].group_snapshot.member_ids = ["evidence-group:john:11:1:1"]; },
      value => { value.counterevidence_reviews[0].evidence_snapshot.citations[0].source_edition.version = null; },
      value => { value.counterevidence_reviews[0].evidence_snapshot.expected = []; }]) {
      const changed = clone(populated); edit(changed);
      assert.throws(() => restorePortableTheoryBundle(changed), TypeError);
    }
  });
  check("V2 migration preserves every accepted field and starts no imported authority", () => {
    const envelope = serializeReviewedTheoryWorkingSet(fixture, lab), bytes = JSON.stringify(envelope);
    const migrated = rehydrateImportedTheoryWorkingSet(clone(envelope), lab);
    assert.equal(migrated.schema_version, 3); assert.equal(migrated.import_origin, null);
    for (const [key, value] of Object.entries(fixture)) if (key !== "schema_version") assert.deepEqual(migrated[key], value, key);
    assert.equal(JSON.stringify(envelope), bytes);
    assert.deepEqual(migrateReviewedTheoryWorkingSet(fixture, lab), migrated);
    assert.equal(migrateReviewedTheoryWorkingSet(migrated, lab), migrated);
    const reloaded = rehydrateImportedTheoryWorkingSet(clone(serializeImportedTheoryWorkingSet(migrated, lab)), lab);
    assert.deepEqual(reloaded, migrated);
    assert.throws(() => rehydrateReviewedTheoryWorkingSet(serializeImportedTheoryWorkingSet(migrated, lab), lab), TypeError,
      "accepted V2 reader still rejects the explicit V3 envelope");
  });
  check("V3 semantic reconstruction invents no commands Undo or reviews", () => {
    const restored = prepareImportedTheoryWorkingSet(clone(populated));
    assert.equal(restored.schema_version, 3); assert.equal(restored.profile, "lab");
    assert.deepEqual(restored.command_log, []); assert.deepEqual(restored.citation_history, []); assert.deepEqual(restored.review_history, []);
    assert.deepEqual(restored.recent_theories, []); assert.equal(restored.active_theory_id, null); assert.equal(restored.active_role, "supports");
    assert.equal(validateTheoryWorkingSet(restored, lab), true);
    assert.deepEqual(exportPortableTheoryBundle(restored), populated);
    const session = createReaderCitationSession("lab", { workingSet: restored });
    assert.equal(session.getSnapshot().collecting, false);
    const undone = command(restored, "undo_citation_mutation");
    assert.equal(undone.command_log.at(-1).outcome, "nothing_to_undo"); assert.deepEqual(undone.citations, restored.citations);
  });
  check("imported orphan claims and stale authority survive exact V3 reload", () => {
    const restored = prepareImportedTheoryWorkingSet(populated);
    const envelope = serializeImportedTheoryWorkingSet(restored, lab);
    const reloaded = rehydrateImportedTheoryWorkingSet(clone(envelope), lab);
    assert.deepEqual(reloaded, restored); assert.deepEqual(exportPortableTheoryBundle(reloaded), populated);
    assert.equal(reloaded.claims.length, 2); assert.equal(reloaded.citation_reviews.length, 3);
  });
  check("genuine commands and Undo after import replay against the semantic baseline", () => {
    const restored = prepareImportedTheoryWorkingSet(populated);
    const changed = command(restored, "change_citation_role", { citation_id: restored.citations[0].id, role: "challenges" });
    const reloaded = rehydrateImportedTheoryWorkingSet(clone(serializeImportedTheoryWorkingSet(changed, lab)), lab);
    const undone = command(reloaded, "undo_citation_mutation");
    assert.deepEqual(undone.citations, restored.citations);
    assert.deepEqual(rehydrateImportedTheoryWorkingSet(clone(serializeImportedTheoryWorkingSet(undone, lab)), lab), undone);
  });
  check("generated proof consumes imported reviews with identical semantic assessments", () => {
    const before = projectGeneratedTheoryProof(fixture, version(fixture), lab);
    const restored = prepareImportedTheoryWorkingSet(populated);
    const after = projectGeneratedTheoryProof(restored, version(fixture), lab);
    for (const key of ["theory_version", "claims", "by_role", "dimensions", "maturity", "calculation", "assessments", "evidence_groups", "counterevidence_coverage"]) {
      assert.deepEqual(after[key], before[key], key);
    }
    assert.equal(after.maturity.mature_pvs, null); assert.equal(after.maturity.publishable_mature_score, false);
    assert.deepEqual(after.review_state.applicable_review_ids, before.review_state.applicable_review_ids);
    assert.deepEqual([...after.review_state.historical_review_ids].sort(), [...before.review_state.historical_review_ids].sort());
    assert.deepEqual(after.review_state.stale_reviews.map(snapshotKey).sort(), before.review_state.stale_reviews.map(snapshotKey).sort());
  });
  check("Reader and review deterministic allocation avoids imported record identities", () => {
    const seed = add(empty(), 27, "citation:reader:1");
    const planned = plan(seed, "plan:reader-review:2");
    const reviewed = reviewCitation(planned, planned.citations[0], "unused");
    const portable = clone(exportPortableTheoryBundle(reviewed));
    portable.citation_reviews[0].id = "review:command:reader-review:3";
    const restored = prepareImportedTheoryWorkingSet(portable);
    assert.equal(nextTheorySessionSequence(restored), 4);
    assert.equal(localReviewCommand(restored, "review_counterevidence", {}).id, "command:reader-review:4");
    const session = createReaderCitationSession("lab", { workingSet: restored });
    session.collect(portable.theories[0].id);
    const capture = prepareReaderCitation({ target: createVerseTarget("john:10:29", "bsb"), quote: john.chapters[10][29], verseBook: john, packageManifest });
    session.add(capture);
    assert.equal(session.getSnapshot().working.citations.length, 2);
    assert.equal(new Set(session.getSnapshot().working.citations.map(citation => citation.id)).size, 2);
  });
  check("V3 corrupt future and foreign envelopes remain rejected without mutation", () => {
    const envelope = serializeImportedTheoryWorkingSet(prepareImportedTheoryWorkingSet(populated), lab);
    for (const edit of [value => { value.version = 4; }, value => { value.profile = "stable"; },
      value => { value.working_set.import_origin.citation_reviews[0].provenance.authority = "machine"; },
      value => { value.working_set.claims[0].statement = "unsourced mutation"; }]) {
      const value = clone(envelope); edit(value); const bytes = JSON.stringify(value);
      assert.throws(() => rehydrateImportedTheoryWorkingSet(value, lab), TypeError); assert.equal(JSON.stringify(value), bytes);
    }
    assert.throws(() => rehydrateImportedTheoryWorkingSet(envelope, { profile: "stable" }), /Lab/);
  });
  check("imported journal rejects malformed historical context references", () => {
    const imported = prepareImportedTheoryWorkingSet(populated);
    const capture = prepareReaderCitation({ target: createVerseTarget("john:10:29", "bsb"),
      quote: john.chapters[10][29], verseBook: john, packageManifest });
    const added = command(imported, "add_citation", { ...capture.input, context_ref: null,
      theory_version_id: version(imported), citation_id: "citation:portable:no-context", role: "supports" });
    const envelope = serializeImportedTheoryWorkingSet(added, lab);
    assert.deepEqual(rehydrateImportedTheoryWorkingSet(envelope, lab), added);
    for (const contextRef of [123, {}, [], ""]) {
      const invalid = clone(envelope);
      invalid.working_set.command_log.at(-1).command.context_ref = contextRef;
      assert.throws(() => rehydrateImportedTheoryWorkingSet(invalid, lab), /invalid historical context reference/);
    }
  });
  check("pure codec has no operational platform dependency", () => {
    const source = read("app/src/theory-portability.js");
    assert.doesNotMatch(source, /\b(?:document|window|localStorage|indexedDB|fetch|XMLHttpRequest|Date|Math\.random)\b/);
    assert.doesNotMatch(source, /from\s+["'][^"']*(?:stores|platform|persistence|theory-working-set|reader-citation-session)/);
  });
  check("review supersession cannot move backward within immutable plan lineage", () => {
    const current = reviewCitation(fixture, fixture.citations[0], "current-plan-review");
    const changed = clone(exportPortableTheoryBundle(current));
    const prior = changed.citation_reviews.find(review => review.plan_version_id === "plan:portable:v2");
    assert(prior);
    changed.citation_reviews.push({ ...clone(prior), id: "review:command:portable:backward-plan",
      revision: prior.revision + 1, supersedes_id: prior.id, plan_version_id: "plan:portable:v1" });
    assert.throws(() => restorePortableTheoryBundle(changed), /plan.*lineage|lineage.*plan/);
  });
  check("historical counter snapshots cannot duplicate one logical capture under another ID", () => {
    const changed = clone(populated), counter = changed.counterevidence_reviews[0];
    const duplicate = { ...clone(counter.evidence_snapshot.citations[0]), id: "citation:portable:historical-duplicate" };
    counter.evidence_snapshot.citations.push(duplicate);
    counter.evidence_snapshot.citations.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    counter.evidence_snapshot.evidence_groups = clone(consolidateEvidenceGroups(counter.evidence_snapshot.citations, counter.evidence_snapshot.expected));
    assert.throws(() => restorePortableTheoryBundle(changed), /duplicate historical counterevidence/);
  });
  check("removed imported citation IDs stay reserved through historical review snapshots", () => {
    let source = add(empty(), 27, "citation:reader:1");
    source = plan(source);
    source = reviewCitation(source, source.citations[0]);
    source = command(source, "remove_citation", { citation_id: "citation:reader:1" });
    const imported = prepareImportedTheoryWorkingSet(exportPortableTheoryBundle(source));
    assert.equal(imported.citations.length, 0);
    assert.equal(nextTheorySessionSequence(imported), 2);
    assert.throws(() => add(imported, 28, "citation:reader:1"), /historical citation identity already used/);
  });
  check("V3 cannot omit genuine review suffix history or forge its baseline", () => {
    const imported = prepareImportedTheoryWorkingSet(populated);
    const reviewed = reviewCitation(imported, imported.citations[0], "postimport-review");
    const envelope = clone(serializeImportedTheoryWorkingSet(reviewed, lab));
    assert(envelope.working_set.review_history.length);
    envelope.working_set.review_history = [];
    assert.throws(() => rehydrateImportedTheoryWorkingSet(envelope, lab), /differs|history/);
    const changed = clone(serializeImportedTheoryWorkingSet(imported, lab));
    changed.working_set.import_origin.citation_reviews[0].judgments.directness.rationale = "Different baseline provenance.";
    assert.throws(() => rehydrateImportedTheoryWorkingSet(changed, lab), /differs/);
  });
  check("V2 corrupt replay is rejected before migration and input stays intact", () => {
    const envelope = clone(serializeReviewedTheoryWorkingSet(fixture, lab));
    envelope.working_set.command_log.find(entry => entry.command.type === "review_citation").command.judgments.directness.value = "requires_inference";
    const bytes = JSON.stringify(envelope);
    assert.throws(() => rehydrateImportedTheoryWorkingSet(envelope, lab), TypeError);
    assert.equal(JSON.stringify(envelope), bytes);
  });
  check("import candidates never mutate source bundles even when merge conflicts", () => {
    const left = clone(populated), right = clone(populated);
    right.citations[0].quoted_snapshot += " Different exact captured quote.";
    const beforeLeft = JSON.stringify(left), beforeRight = JSON.stringify(right);
    expectConflict(() => preparePortableTheoryMerge(left, right), "incompatible_id");
    assert.equal(JSON.stringify(left), beforeLeft); assert.equal(JSON.stringify(right), beforeRight);
  });

  return { passed };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(runTheoryPortabilityTests(), null, 2));
