import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  createTopic, createTheory, createTheoryVersion, reviseTheoryVersion, createClaim,
  createEvidenceGroup, createCitationCapture, changeCitationRole, assessCitation,
  CITATION_ROLES, ASSESSMENT_STATUSES,
} from "../app/src/theory-citations.js";
import { createJohn10TheoryScenario } from "../app/src/theory-citations/john10-scenario.js";
import { createJohn10ContextFixture } from "../app/src/biblical-context/john10-fixture.js";
import { createBiblicalContextResolver } from "../app/src/biblical-context.js";
import { createVerseTarget, createVerseRangeTarget, createTextSpanTarget, createSourceTokenTarget,
  createSourceTokenSpanTarget } from "../app/src/semantic-targets.js";

const john = JSON.parse(readFileSync(new URL("../app/data/verses/bsb/john.json", import.meta.url), "utf8"));
const clone = (value) => JSON.parse(JSON.stringify(value));
const verse = (number) => createVerseTarget(`john:10:${number}`, "bsb");
const range = (first, last) => createVerseRangeTarget(`john:10:${first}`, last, "bsb");
const quote = [27, 28, 29].map((number) => john.chapters["10"][number]).join("\n");

export function runTheoryCitationTests() {
  let passed = 0;
  function check(name, test) {
    try { test(); passed += 1; } catch (error) { error.message = name + ": " + error.message; throw error; }
  }
  const bundle = createJohn10ContextFixture(john);
  const scenario = createJohn10TheoryScenario(john, quote);
  const version = scenario.versions[0];
  const capture = createCitationCapture(bundle);
  const input = (overrides = {}) => ({ id: "citation:test", theory_version: version, target: range(27, 29),
    quoted_snapshot: quote, source_edition: scenario.citation.source_edition,
    evidence_group: scenario.evidence_group, ...overrides });

  check("topic is a neutral question with no winner or consensus authority", () => {
    assert.equal(scenario.topic.question, "Can a genuinely regenerated person finally lose salvation?");
    assert.deepEqual(Object.keys(scenario.topic).sort(), ["id", "question", "record_type", "schema_version"]);
    for (const field of ["winner", "consensus", "popularity", "poll_results"]) {
      assert.throws(() => createTopic({ id: "topic:test", question: "Question?", [field]: "a" }), /unsupported/);
    }
  });
  check("both competing theories coexist without a selected answer", () => {
    assert.equal(scenario.theories.length, 2);
    assert.notEqual(scenario.theories[0].id, scenario.theories[1].id);
    assert.equal(scenario.theories[0].topic_id, scenario.theories[1].topic_id);
    assert.equal(scenario.versions[1].statement, "A genuinely regenerated believer can later abandon faith and forfeit salvation.");
    assert.equal(capture(input({ theory_version: scenario.versions[1] })).theory_version_id, scenario.versions[1].id);
    assert.equal("winner" in scenario, false);
  });
  check("durable theory identity is distinct from immutable exact version", () => {
    assert.equal(version.theory_id, scenario.theories[0].id);
    assert.notEqual(version.id, version.theory_id);
    assert.throws(() => { version.statement = "Changed"; }, TypeError);
    assert.throws(() => { version.id = "version:other"; }, TypeError);
  });
  check("wording revisions create successors and leave old citations attached", () => {
    const citation = capture(input());
    const next = reviseTheoryVersion(version, "Jesus’ sheep cannot be snatched from His hand.");
    assert.equal(next.revision, 2);
    assert.equal(next.supersedes_id, version.id);
    assert.equal(next.theory_id, version.theory_id);
    assert.notEqual(next.id, version.id);
    assert.equal(citation.theory_version_id, version.id);
    assert.equal(capture(input({ theory_version: next })).theory_version_id, next.id);
    assert.equal(reviseTheoryVersion(version, version.statement), version);
    assert.throws(() => reviseTheoryVersion(version, " "), /statement/);
  });
  check("different initial wording and branching revisions cannot share version identity", () => {
    const initial = (statement) => createTheoryVersion({ theory: scenario.theories[0], statement });
    assert.equal(initial(version.statement).id, version.id);
    assert.notEqual(initial("Different position").id, version.id);
    const left = reviseTheoryVersion(version, "First revision");
    const right = reviseTheoryVersion(version, "Different revision");
    assert.notEqual(left.id, right.id);
    assert.notEqual(reviseTheoryVersion(left, "Same final wording").id, reviseTheoryVersion(right, "Same final wording").id);
    assert.notEqual(initial("a\ud800").id, initial("a\ufffd").id);
    assert.notEqual(initial("Exact").id, initial("Exact ").id);
    assert.equal(capture(input({ theory_version: left })).theory_version_id, left.id);
  });
  check("direct citation needs neither proof nor claim nor note", () => {
    const citation = capture(input());
    assert.equal(citation.claim_id, null);
    assert.equal(citation.note, null);
    assert.equal(citation.role, "supports");
    assert.equal("proof_id" in citation, false);
  });
  check("optional claims belong to the exact version", () => {
    const claim = createClaim({ id: "claim:protection", theory_version: version, statement: "Jesus protects His sheep from snatching." });
    assert.equal(capture(input({ claim, note: "  Caller note\n" })).claim_id, claim.id);
    assert.equal(capture(input({ claim, note: "  Caller note\n" })).note, "  Caller note\n");
    assert.throws(() => capture(input({ claim, theory_version: scenario.versions[1] })), /another theory version/);
    assert.throws(() => capture(input({ claim, theory_version: reviseTheoryVersion(version, "Revised wording") })), /another theory version/);
  });
  check("all roles and role revisions preserve captured evidence", () => {
    const original = capture(input());
    const before = clone(original);
    for (const role of CITATION_ROLES) {
      const changed = changeCitationRole(original, role);
      assert.equal(changed.role, role);
      assert.deepEqual({ ...changed, role: original.role }, original);
      assert.equal(assessCitation(changed).citation_role, role);
    }
    assert.deepEqual(original, before);
  });
  check("exact target quote translation and source edition survive capture", () => {
    const request = input({ quoted_snapshot: "  Caller punctuation—\n" + quote + "\n " });
    const citation = capture(request);
    assert.deepEqual(citation.target, request.target);
    assert.equal(citation.quoted_snapshot, request.quoted_snapshot);
    assert.deepEqual(citation.source_edition, request.source_edition);
    request.target.reference.verse_start = 25;
    assert.equal(citation.target.reference.verse_start, 27);
    assert.throws(() => capture(input({ source_edition: { ...request.source_edition, translation_id: "kjv" } })), /source edition/);
  });
  check("canonical phrase and source-token targets remain exact when context is absent", () => {
    const text = john.chapters["10"][27];
    const targets = [createTextSpanTarget(verse(27), { char_start: 0, char_end: 8, text_snapshot: text.slice(0, 8) }),
      createSourceTokenTarget(verse(27), { token_index: 1, language: "greek", original: "τὰ" }),
      createSourceTokenSpanTarget(verse(27), { token_start: 1, token_end: 2, language: "greek", source_snapshots: ["τὰ", "πρόβατα"] })];
    for (const target of targets) {
      const citation = createCitationCapture()(input({ target }));
      assert.deepEqual(citation.target, target);
      assert.equal(assessCitation(citation).status, "context_incomplete");
    }
  });
  check("#89 verse-local observations remain available for a range capture", () => {
    assert.equal(createBiblicalContextResolver(bundle)(range(27, 29)).relations.some((entry) => entry.id.endsWith("sheep-follow")), false);
    const relations = scenario.citation.context.relations;
    for (const suffix of ["sheep-listen", "sheep-known", "sheep-follow", "jesus-hand", "father-hand"]) {
      const relation = relations.find((entry) => entry.record_id === "relation:john10:" + suffix);
      assert.ok(relation);
      assert.equal(relation.basis, "explicit");
      assert.equal(relation.statement_kind, "reported_speech");
      assert.equal(relation.attributed_to_id, "entity:person:jesus");
      assert.notEqual(relation.scope_target_id, range(27, 29).target_id);
      assert.ok(relation.provenance.every((proof) => proof.source_version));
    }
  });
  check("containing scene is inspectable with scoped speaker audience setting question and distinction", () => {
    const context = scenario.citation.context;
    assert.ok(context.roles.some((role) => role.role === "speaker" && role.label === "Jesus"));
    assert.ok(context.roles.some((role) => role.role === "audience" && role.basis === "inferred_from_passage"));
    for (const label of ["Feast of Dedication", "Winter", "Jerusalem", "Solomon’s Colonnade"]) {
      assert.ok(context.roles.some((role) => role.label === label));
    }
    assert.ok(context.relations.some((relation) => relation.object === "Temple complex / courts"));
    assert.ok(context.relations.some((relation) => relation.predicate === "asked_whether_is" && relation.statement_kind === "question"));
    assert.ok(context.relations.some((relation) => relation.predicate === "distinguished_from"));
    assert.equal(context.queries.find((query) => query.target_id === verse(24).target_id).lane, "surrounding");
    assert.ok(context.overridden_roles.some((role) => role.record_id === "role:john10:scene-location"));
  });
  check("context projection contains references and summaries rather than the whole graph", () => {
    const context = scenario.citation.context;
    assert.deepEqual(context.bundle_ids, [bundle.id]);
    for (const key of ["references", "entities", "sources", "mentions", "aliases", "bundle"]) assert.equal(key in context, false);
    assert.equal("confidence" in context.relations[0], false);
    assert.ok(context.frames.every((frame) => frame.record_id && frame.scope_target_id));
  });
  check("context input capture and nested output are immutable and detached", () => {
    const mutable = clone(bundle);
    const localCapture = createCitationCapture(mutable);
    const before = localCapture(input());
    mutable.roles[0].entity_id = "entity:changed";
    mutable.relations[0].predicate = "changed";
    assert.deepEqual(localCapture(input()), before);
    assert.throws(() => { before.context.roles[0].label = "Changed"; }, TypeError);
    assert.throws(() => { before.context.relations[0].provenance[0].source_id = "changed"; }, TypeError);
    assert.deepEqual(bundle, createJohn10ContextFixture(john));
  });
  check("unavailable context lowers completeness without blocking creation", () => {
    const citation = createCitationCapture()(input());
    const assessment = assessCitation(citation, { context_fit: { value: "consistent", rationale: "Caller judgment" } });
    assert.equal(citation.quoted_snapshot, quote);
    assert.equal(assessment.status, "context_incomplete");
    assert.equal(assessment.dimensions.context_fit.value, "unavailable");
    assert.equal(assessment.dimensions.completeness.missing_context_target_ids.length, 4);
  });
  check("partial context preserves available evidence and records missing targets", () => {
    const group = createEvidenceGroup(range(22, 31));
    const citation = capture(input({ target: range(29, 31), evidence_group: group }));
    assert.ok(citation.context.relations.some((entry) => entry.record_id.endsWith("father-hand")));
    const assessment = assessCitation(citation);
    assert.equal(assessment.status, "context_incomplete");
    assert.ok(assessment.dimensions.completeness.missing_context_target_ids.includes(verse(31).target_id));
  });
  check("broader apostasy inference stays outside explicit biblical context", () => {
    const context = scenario.citation.context;
    assert.equal(/apostasy|regenerated|finally fall away/i.test(JSON.stringify(context)), false);
    assert.match(scenario.citation.note, /interpretive step/);
    assert.equal(scenario.assessment.dimensions.directness.value, "requires_inference");
    assert.equal(scenario.assessment.dimensions.theory_fit.value, "narrower");
    assert.ok(context.interpretations.every((entry) => entry.basis === "interpretive"));
    assert.ok(context.relations.every((entry) => entry.basis !== "interpretive"));
  });
  check("verse splits duplicates competing theories and roles share one group", () => {
    const citations = [scenario.citation, ...[27, 28, 29].map((number) => capture(input({
      id: "citation:verse:" + number, target: verse(number), quoted_snapshot: john.chapters["10"][number],
    }))), capture(input({ theory_version: scenario.versions[1], role: "challenges" }))];
    assert.equal(new Set(citations.map((citation) => citation.evidence_group.id)).size, 1);
    const otherTranslation = createEvidenceGroup(createVerseRangeTarget("john:10:22", 30, "kjv"));
    assert.equal(otherTranslation.id, scenario.evidence_group.id);
    assert.ok(citations.every((citation) => assessCitation(citation).dimensions.evidence_independence.value === "not_established"));
  });
  check("captured evidence groups can be reused without losing factory validity", () => {
    const first = capture(input());
    const second = capture(input({ id: "citation:second", target: verse(27), evidence_group: first.evidence_group }));
    assert.equal(second.evidence_group, first.evidence_group);
    const changed = changeCitationRole(second, "qualifies");
    assert.equal(capture(input({ evidence_group: changed.evidence_group })).evidence_group, first.evidence_group);
    assert.throws(() => { first.evidence_group.reference.verse_end = 99; }, TypeError);
  });
  check("one complete group remains preliminary regardless of review or polarity", () => {
    const judgments = { directness: { value: "direct", rationale: "Reviewed wording" },
      theory_fit: { value: "exact", rationale: "Caller interpretation" },
      context_fit: { value: "consistent", rationale: "Caller interpretation" },
      textual_stability: { value: "stable", rationale: "Caller source review" },
      review_confidence: { value: "reviewed", rationale: "Caller review" } };
    for (const role of CITATION_ROLES) {
      const assessment = assessCitation(capture(input({ role })), judgments);
      assert.equal(assessment.status, "preliminary");
      assert.equal(assessment.dimensions.completeness.value, "incomplete");
      assert.equal("score" in assessment, false);
      assert.ok(assessment.dimensions.completeness.limitations.includes("counterevidence_not_reviewed"));
    }
    assert.deepEqual(ASSESSMENT_STATUSES, ["preliminary", "context_incomplete", "balanced_inconclusive"]);
  });
  check("all seven inspectable assessment dimensions exist without numeric weights", () => {
    const dimensions = scenario.assessment.dimensions;
    assert.deepEqual(Object.keys(dimensions).sort(), ["completeness", "context_fit", "directness", "evidence_independence", "review_confidence", "textual_stability", "theory_fit"]);
    assert.equal(dimensions.textual_stability.value, "unreviewed");
    assert.equal(/\"(?:score|weight)\"/.test(JSON.stringify(dimensions)), false);
    assert.throws(() => assessCitation(scenario.citation, { directness: { value: 1, rationale: "Numeric" } }), /dimension/);
  });
  check("malformed references and roles fail closed", () => {
    for (const mutate of [
      (target) => { target.target_id = "target:forged"; },
      (target) => { target.reference.chapter = "10"; },
      (target) => { target.reference.verse_end = 26; },
      (target) => { target.reference.chapter = 1.5; },
      (target) => { target.reference.verse_end = Number.MAX_SAFE_INTEGER + 1; },
      (target) => { target.edition_id = "other"; },
      (target) => { target.reference.book_id = "imaginary"; },
      (target) => { target.reference.extra = 1; },
    ]) {
      const target = range(27, 29); mutate(target);
      assert.throws(() => capture(input({ target })), TypeError);
    }
    for (const role of ["proves", "Supports", "", 1]) {
      assert.throws(() => capture(input({ role })), /role/);
      assert.throws(() => changeCitationRole(scenario.citation, role), /role/);
    }
    assert.throws(() => capture(input({ evidence_group: createEvidenceGroup(range(28, 29)) })), /outside/);
    assert.throws(() => capture(input({ evidence_group: { ...scenario.evidence_group, id: "evidence-group:forged" } })), /invalid evidence/);
  });
  check("polls popularity and private speech annotations have no input authority", () => {
    for (const key of ["polls", "popularity", "speech_attribution", "red_letter_ranges", "context"]) {
      assert.throws(() => capture(input({ [key]: { winner: "a", speaker: "someone else" } })), /unsupported/);
      assert.throws(() => assessCitation(scenario.citation, { [key]: 100 }), /unsupported/);
    }
    assert.throws(() => createCitationCapture({ authority: "private_user_annotation" }), /Biblical context/);
  });
  check("transitive imports stay pure and exclude stores UI platform polling and network", () => {
    const seen = new Set();
    function inspect(url) {
      if (seen.has(url.href)) return;
      seen.add(url.href);
      const source = readFileSync(url, "utf8");
      assert.doesNotMatch(source, /(?:stores\.js|browser-user-storage|indexedDB|localStorage|sessionStorage|\bdocument\.|\bwindow\.|\bfetch\s*\(|@tauri|semantic-polls|semantic-graph)/);
      for (const match of source.matchAll(/(?:import|export)\s[^;]*?from\s+["']([^"']+)["']/g)) {
        assert.ok(match[1].startsWith("."), "External dependency: " + match[1]);
        inspect(new URL(match[1], url));
      }
      assert.doesNotMatch(source, /import\s*\(/);
    }
    inspect(new URL("../app/src/theory-citations.js", import.meta.url));
    inspect(new URL("../app/src/theory-citations/john10-scenario.js", import.meta.url));
    const previous = globalThis.fetch;
    try {
      globalThis.fetch = () => { throw new Error("Network forbidden"); };
      assert.equal(createJohn10TheoryScenario(john, quote).assessment.status, "preliminary");
    } finally { globalThis.fetch = previous; }
    assert.equal(typeof globalThis.document, "undefined");
    assert.equal(typeof globalThis.indexedDB, "undefined");
  });
  check("invalid domain records and foreign claims are rejected", () => {
    assert.throws(() => createTheory({ id: "theory:test", topic: null }), /topic/);
    assert.throws(() => createTheoryVersion({ theory: scenario.topic, statement: "Position" }), /theory/);
    assert.throws(() => createClaim({ id: "claim:test", theory_version: scenario.theories[0], statement: "Claim" }), /theory_version/);
    assert.throws(() => capture(input({ theory_version: { ...version, id: "version:forged" } })), /factory-created/);
    assert.throws(() => createTheoryVersion({ theory: { schema_version: 1, record_type: "theory", id: "theory:test" }, statement: "Position" }), /factory-created/);
    assert.throws(() => capture(input({ claim: { schema_version: 1, record_type: "claim", id: "claim:test", theory_version_id: version.id } })), /factory-created/);
    const malformed = { schema_version: 1, record_type: "theory_citation", id: "citation:test", context: { queries: [] }, evidence_group: { id: "bogus" } };
    assert.throws(() => assessCitation(malformed), /factory-created/);
    assert.throws(() => changeCitationRole({ ...scenario.citation, polls: { winner: "a" } }, "supports"), /factory-created/);
    assert.throws(() => assessCitation(clone(scenario.citation)), /factory-created/);
  });
  return { passed, failed: 0, evidence_groups: 1, status: scenario.assessment.status };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(runTheoryCitationTests(), null, 2));
}
