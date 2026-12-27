import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import {
  createBookTarget, createChapterTarget, createVerseTarget, createVerseRangeTarget,
  createTextSpanTarget, createSourceTokenTarget, createSourceTokenSpanTarget, normalizeTarget,
} from "../app/src/semantic-targets.js";
import { buildReferenceContext, referenceContextKey } from "../app/src/reference-context.js";
import {
  validateBiblicalContextBundle, createBiblicalContextResolver, contextTargetContains,
} from "../app/src/biblical-context.js";
import { createJohn10ContextFixture, JOHN10_FIXTURE_ID } from "../app/src/biblical-context/john10-fixture.js";

const john = JSON.parse(readFileSync(new URL("../app/data/verses/bsb/john.json", import.meta.url)));
const verse = (number, translation = "bsb") => createVerseTarget("john:10:" + number, translation);
const range = (first, last) => createVerseRangeTarget("john:10:" + first, last, "bsb");
const clone = (value) => JSON.parse(JSON.stringify(value));
const byId = (records, id) => records.find((record) => record.id === id);
const roleIds = (result, role) => result.roles.filter((record) => record.role === role).map((record) => record.entity_id);

export function runBiblicalContextTests() {
  const fixture = createJohn10ContextFixture(john);
  const resolve = createBiblicalContextResolver(fixture);
  let passed = 0;
  const check = (name, run) => {
    try { run(); passed += 1; }
    catch (error) { throw new Error(name + ": " + error.message, { cause: error }); }
  };
  const invalid = (mutate, pattern) => {
    const data = clone(fixture);
    mutate(data);
    assert.throws(() => createBiblicalContextResolver(data), pattern);
  };

  check("deterministic records keep entity, mention, frame and source IDs distinct", () => {
    assert.deepEqual(createJohn10ContextFixture(john), fixture);
    assert.equal(fixture.id, JOHN10_FIXTURE_ID);
    assert.equal(validateBiblicalContextBundle(fixture), true);
    assert.equal(byId(fixture.entities, "entity:person:jesus").record_type, "entity");
    const mentions = fixture.mentions.filter((record) => record.entity_id === "entity:person:jesus");
    assert.equal(mentions.length, 2);
    assert.notEqual(mentions[0].id, mentions[1].id);
    assert.equal(fixture.frames[0].scope.target_id, createBookTarget("john").target_id);
    assert.ok(fixture.entities.every((entity) => !/narrator|author/i.test(entity.label)));
    const fathers = fixture.mentions.filter((record) => record.entity_id === "entity:referent:john10-father");
    assert.equal(fathers.length, 2);
    assert.ok(fathers[0].scope.anchor.char_start < fathers[1].scope.anchor.char_start);
    assert.equal(fathers[0].wording, fathers[1].wording);
  });
  check("all supplied reference and text anchors reuse canonical identities", () => {
    assert.equal(fixture.references.length, 9);
    for (const ref of fixture.references) {
      assert.deepEqual(normalizeTarget(ref.target), ref.target);
      assert.equal(ref.text, john.chapters["10"][ref.target.reference.verse_start]);
    }
    for (const mention of fixture.mentions) {
      assert.deepEqual(normalizeTarget(mention.scope), mention.scope);
      assert.equal(john.chapters["10"][mention.scope.reference.verse_start]
        .slice(mention.scope.anchor.char_start, mention.scope.anchor.char_end), mention.wording);
    }
    const result = resolve(verse(27));
    assert.equal(result.reference_key, referenceContextKey(buildReferenceContext({
      translation_id: "bsb", book_id: "john", chapter: 10, verse: 27,
    }), "verse"));
    assert.equal(result.reference_key, "bsb:new:john:10:27");
  });
  check("observation 1: Dedication is an explicit current event, not a theological claim", () => {
    assert.deepEqual(roleIds(resolve(verse(22)), "event"), ["entity:observance:dedication"]);
    const event = byId(resolve(verse(29)).roles, "role:john10:event");
    assert.equal(event.basis, "explicit");
    assert.equal(event.provenance[0].target.anchor.text_snapshot, "Feast of Dedication");
    assert.equal(resolve(verse(22)).interpretive_associations.length, 0);
  });
  check("observation 2: winter is the season inherited across the scene", () => {
    assert.deepEqual(roleIds(resolve(verse(30)), "time"), ["entity:season:winter"]);
    assert.equal(byId(fixture.roles, "role:john10:season").provenance[0].target.anchor.text_snapshot, "It was winter");
  });
  check("observation 3: Jerusalem is explicit setting, with narrower location handled separately", () => {
    assert.deepEqual(roleIds(resolve(verse(22)), "location"), ["entity:place:jerusalem"]);
    assert.deepEqual(roleIds(resolve(verse(24)), "location"), ["entity:place:jerusalem"]);
  });
  check("observation 4: temple courts and Solomon's Colonnade retain exact wording and containment evidence", () => {
    const result = resolve(verse(23));
    assert.deepEqual(roleIds(result, "location"), ["entity:place:solomons-colonnade"]);
    assert.ok(result.mentions.some((record) => record.wording === "temple courts"));
    assert.ok(result.mentions.some((record) => record.wording === "Solomon’s Colonnade"));
    const contains = result.relations.filter((record) => record.predicate === "contains");
    assert.deepEqual(contains.map((record) => [record.subject_id, record.object_id]), [
      ["entity:place:jerusalem", "entity:place:john10-temple-courts"],
      ["entity:place:john10-temple-courts", "entity:place:solomons-colonnade"],
    ]);
    assert.ok(contains.every((record) => record.basis === "inferred_from_passage" && record.confidence === null));
  });
  check("observation 5: the selected wording does not create a universal group label", () => {
    const alias = byId(resolve(verse(24)).aliases, "alias:john10:questioners-bsb");
    assert.equal(alias.wording, "the Jews");
    assert.equal(alias.translation_id, "bsb");
    assert.equal(alias.alias_kind, "selected_translation_wording");
    const entity = byId(fixture.entities, alias.entity_id);
    assert.notEqual(entity.label, alias.wording);
    assert.ok(entity.identity_scope);
    assert.equal(resolve(verse(24, "kjv")).status, "unavailable");
  });
  check("observation 6: the Christ question is attributed to the immediate questioners", () => {
    const question = byId(resolve(verse(24)).relations, "relation:john10:christ-question");
    assert.equal(question.statement_kind, "question");
    assert.equal(question.subject_id, "entity:person:jesus");
    assert.equal(question.object_id, "entity:title:christ");
    assert.equal(question.attributed_to_id, "entity:group:john10-questioners");
    assert.equal(question.provenance[0].target.anchor.text_snapshot, "If You are the Christ, tell us plainly.");
  });
  check("observation 7: the immediate audience is distinguished from the sheep wording", () => {
    const distinction = byId(resolve(verse(26)).relations, "relation:john10:not-my-sheep");
    assert.equal(distinction.subject_id, "entity:group:john10-questioners");
    assert.equal(distinction.object_id, "entity:referent:john10-my-sheep");
    assert.equal(distinction.attributed_to_id, "entity:person:jesus");
    assert.equal(distinction.provenance[0].target.anchor.text_snapshot, "you are not My sheep");
    assert.equal(distinction.scope.target_id, verse(26).target_id);
  });
  check("observation 8: listening, being known, and following are three distinct reported claims", () => {
    const relations = resolve(verse(27)).relations.filter((record) => record.subject_id === "entity:referent:john10-my-sheep");
    assert.deepEqual(relations.map((record) => record.predicate), ["listen_to", "known_by", "follow"]);
    assert.ok(relations.every((record) => record.statement_kind === "reported_speech" &&
      record.attributed_to_id === "entity:person:jesus" && record.object_id === "entity:person:jesus"));
    assert.deepEqual(relations.map((record) => record.provenance[0].target.anchor.text_snapshot),
      ["My sheep listen to My voice", "I know them", "they follow Me"]);
  });
  check("observation 9: both hand statements are separately scoped and attributed", () => {
    for (const [number, id, holder] of [[28, "jesus-hand", "person:jesus"], [29, "father-hand", "referent:john10-father"]]) {
      const record = byId(resolve(verse(number)).relations, "relation:john10:" + id);
      assert.equal(record.predicate, "cannot_be_snatched_from_hand_of");
      assert.equal(record.object_id, "entity:" + holder);
      assert.equal(record.attributed_to_id, "entity:person:jesus");
      assert.match(record.provenance[0].target.anchor.text_snapshot, /^No one can snatch them out of My/);
    }
    assert.equal(resolve(verse(30)).relations.filter((record) => record.predicate.includes("snatched")).length, 0);
  });
  check("speaker, audience and participant roles do not conflate narration or universal identity", () => {
    assert.deepEqual(roleIds(resolve(verse(22)), "speaker"), []);
    assert.deepEqual(roleIds(resolve(verse(23)), "speaker"), []);
    assert.deepEqual(roleIds(resolve(verse(24)), "speaker"), ["entity:group:john10-questioners"]);
    assert.deepEqual(roleIds(resolve(verse(24)), "audience"), ["entity:person:jesus"]);
    assert.deepEqual(roleIds(resolve(verse(30)), "speaker"), ["entity:person:jesus"]);
    assert.deepEqual(roleIds(resolve(verse(30)), "audience"), ["entity:group:john10-questioners"]);
    assert.deepEqual(roleIds(resolve(verse(27)), "participant"), ["entity:person:jesus"]);
    assert.equal(byId(resolve(verse(27)).roles, "role:john10:reply-audience").basis, "inferred_from_passage");
  });
  check("broader roles inherit into range and text targets without losing provenance", () => {
    const target = fixture.mentions.find((record) => record.wording === "My sheep" && record.scope.reference.verse_start === 27).scope;
    for (const result of [resolve(range(26, 29)), resolve(target)]) {
      assert.deepEqual(byId(result.roles, "role:john10:reply-speaker"), byId(fixture.roles, "role:john10:reply-speaker"));
      assert.deepEqual(byId(result.roles, "role:john10:event").provenance, byId(fixture.roles, "role:john10:event").provenance);
    }
  });
  check("narrow records do not become facts about an entire broader query", () => {
    for (const target of [createBookTarget("john"), createChapterTarget("john", 10), range(22, 30)]) {
      const result = resolve(target);
      assert.equal(result.status, "available");
      assert.equal(roleIds(result, "speaker").length, 0);
      assert.equal(result.interpretive_associations.length, 0);
      assert.ok(result.relations.every((record) => record.predicate === "contains"));
    }
  });
  check("explicit narrower override preserves the inherited evidence and does not leak to siblings", () => {
    const result = resolve(verse(23));
    assert.equal(result.overridden_roles.length, 1);
    assert.equal(result.overridden_roles[0].record.id, "role:john10:scene-location");
    assert.deepEqual(result.overridden_roles[0].overridden_by, ["role:john10:walking-location"]);
    assert.deepEqual(result.overridden_roles[0].record.provenance, fixture.roles[0].provenance);
    assert.equal(resolve(verse(24)).overridden_roles.length, 0);
  });
  check("competing narrower overrides both survive, regardless of confidence", () => {
    const data = clone(fixture);
    const first = byId(data.roles, "role:john10:walking-location");
    const second = { ...clone(first), id: "role:john10:alternative-location",
      entity_id: "entity:place:john10-temple-courts", confidence: 0.1, review_status: "needs_review",
      uncertainty: { reason: "Synthetic competing-location test.", competing_group: "test:location" } };
    first.uncertainty = { reason: "Synthetic competing-location test.", competing_group: "test:location" };
    data.roles.push(second);
    const result = createBiblicalContextResolver(data)(verse(23));
    assert.equal(roleIds(result, "location").length, 2);
    assert.equal(result.overridden_roles[0].overridden_by.length, 2);
    assert.equal(result.roles.find((record) => record.id === second.id).confidence, 0.1);
  });
  check("narrower roles are additive unless they explicitly override an ancestor", () => {
    const data = clone(fixture);
    byId(data.roles, "role:john10:walking-location").overrides = [];
    assert.equal(roleIds(createBiblicalContextResolver(data)(verse(23)), "location").length, 2);
    invalid((bundle) => { byId(bundle.roles, "role:john10:walking-location").overrides = ["role:john10:question-speaker"]; }, /same role/);
    invalid((bundle) => { byId(bundle.roles, "role:john10:reply-speaker").overrides = ["role:john10:question-speaker"]; }, /ancestor/);
  });
  check("interpretive readings remain attributed, uncertain and separate from textual claims", () => {
    const result = resolve(verse(27));
    assert.equal(result.interpretive_associations.length, 1);
    assert.equal(result.interpretive_associations[0].basis, "interpretive");
    assert.ok(result.interpretive_associations[0].uncertainty.reason);
    assert.ok([...result.roles, ...result.relations, ...result.mentions, ...result.aliases]
      .every((record) => record.basis !== "interpretive" && record.record_type !== "interpretive_association"));
    invalid((bundle) => { bundle.interpretations[0].basis = "explicit"; }, /own lane/);
    invalid((bundle) => { bundle.roles[0].basis = "interpretive"; }, /own lane/);
    invalid((bundle) => { bundle.interpretations[0].attributed_to_source_id = "source:unknown"; }, /attribution/);
  });
  check("competing interpretation records are never silently ranked", () => {
    const data = clone(fixture);
    const record = clone(data.interpretations[0]);
    record.id = "interpretation:john10:synthetic-alternative";
    record.confidence = 0.01;
    record.review_status = "needs_review";
    record.uncertainty.competing_group = "test:sheep-reading";
    data.interpretations.push(record);
    const result = createBiblicalContextResolver(data)(verse(27));
    assert.equal(result.interpretive_associations.length, 2);
    assert.equal(result.interpretive_associations[1].confidence, 0.01);
  });
  check("invalid, unknown, wrong-translation and partly unsupported ranges are safely unavailable", () => {
    for (const target of [null, "john:10:27", {}, { ...verse(27), target_id: "forged" },
      { ...verse(27), reference: { book_id: "unknown", chapter: 10, verse_start: 27, verse_end: 27 } },
      createVerseTarget("john:99:1"), verse(21), verse(31), verse(27, "kjv"), range(21, 30),
      createTextSpanTarget(verse(27), { char_start: 0, char_end: 3, text_snapshot: "bad" }),
      createSourceTokenTarget(verse(27), { token_index: 999 }),
      createSourceTokenTarget(verse(27), { token_index: 1e100 }),
      createSourceTokenSpanTarget(verse(27), { token_start: 1e100, token_end: 1e100 }),
      { ...createTextSpanTarget(verse(27), { char_start: 0, char_end: 8, text_snapshot: "My sheep" }),
        anchor: { char_start: null, char_end: 8, text_snapshot: "My sheep" } },
    ]) assert.equal(resolve(target).status, "unavailable", JSON.stringify(target));
  });
  check("known source tokens can inherit context without inventing lexical data", () => {
    const data = clone(fixture);
    const token1 = createSourceTokenTarget(verse(27), { token_index: 1, original: "synthetic-one" });
    const token2 = createSourceTokenTarget(verse(27), { token_index: 2, original: "synthetic-two" });
    data.references.find((record) => record.target.reference.verse_start === 27).source_tokens = [token1, token2];
    const resolveSynthetic = createBiblicalContextResolver(data);
    assert.deepEqual(roleIds(resolveSynthetic(token1), "speaker"), ["entity:person:jesus"]);
    const span = createSourceTokenSpanTarget(verse(27), { token_start: 1, token_end: 2, source_snapshots: ["synthetic-one", "synthetic-two"] });
    assert.deepEqual(roleIds(resolveSynthetic(span), "time"), ["entity:season:winter"]);
    assert.equal(resolveSynthetic(createSourceTokenTarget(verse(27), { token_index: 1, original: "different" })).status, "unavailable");
    assert.equal(resolveSynthetic(createSourceTokenSpanTarget(verse(27), { token_start: 1, token_end: 3 })).status, "unavailable");
    assert.ok(fixture.references.every((ref) => ref.source_tokens.length === 0));
  });
  check("containment respects translation, chapter, text and token coordinate lanes", () => {
    assert.equal(contextTargetContains(createBookTarget("john"), verse(27)), true);
    assert.equal(contextTargetContains(createChapterTarget("john", 11), verse(27)), false);
    assert.equal(contextTargetContains(range(25, 30), verse(27, "kjv")), false);
    const outer = createTextSpanTarget(verse(27), { char_start: 0, char_end: 8, text_snapshot: "My sheep" });
    const inner = createTextSpanTarget(verse(27), { char_start: 3, char_end: 8, text_snapshot: "sheep" });
    assert.equal(contextTargetContains(outer, inner), true);
    assert.equal(contextTargetContains(inner, outer), false);
    assert.equal(contextTargetContains(outer, createSourceTokenTarget(verse(27), { token_index: 1 })), false);
  });
  check("malformed bundles reject duplicates, missing entities/sources, unsupported bases and bad confidence", () => {
    invalid((data) => data.entities.push(clone(data.entities[0])), /duplicate/);
    invalid((data) => { data.roles[0].entity_id = "entity:unknown"; }, /unknown entity/);
    invalid((data) => { data.roles[0].provenance[0].source_id = "source:unknown"; }, /provenance/);
    invalid((data) => { data.roles[0].basis = "machine_candidate"; }, /basis/);
    invalid((data) => { data.roles[0].confidence = 1.1; }, /confidence/);
    invalid((data) => { data.aliases[0].translation_id = "kjv"; }, /translation/);
    invalid((data) => { data.mentions[0].wording = "different"; }, /wording/);
    invalid((data) => { data.roles[0].scope = verse(99); }, /unknown scripture/);
    invalid((data) => { data.relations[0].object_id = "entity:person:jesus"; }, /containment/);
    invalid((data) => { byId(data.relations, "relation:john10:christ-question").attributed_to_id = null; }, /unknown entity/);
  });
  check("frame cycles and escaping scopes fail closed", () => {
    invalid((data) => { data.frames[0].parent_id = data.frames[0].id; }, /cycle/);
    invalid((data) => { byId(data.frames, "context:john10:walking").scope = verse(31); }, /unknown scripture/);
    invalid((data) => { byId(data.roles, "role:john10:question-speaker").scope = verse(27); }, /escapes frame/);
  });
  check("transitive overrides preserve every displaced role in the explanation lane", () => {
    const data = clone(fixture);
    const selection = byId(data.mentions, "mention:john10:colonnade").scope;
    data.frames.push({ ...clone(byId(data.frames, "context:john10:walking")),
      id: "context:john10:synthetic-selection", frame_kind: "selection",
      parent_id: "context:john10:walking", scope: selection });
    data.roles.push({ ...clone(byId(data.roles, "role:john10:walking-location")),
      id: "role:john10:synthetic-selection", frame_id: "context:john10:synthetic-selection",
      scope: selection, overrides: ["role:john10:walking-location"] });
    const result = createBiblicalContextResolver(data)(selection);
    assert.deepEqual(result.roles.filter((role) => role.role === "location").map((role) => role.id),
      ["role:john10:synthetic-selection"]);
    assert.deepEqual(result.overridden_roles.map(({ record }) => record.id),
      ["role:john10:scene-location", "role:john10:walking-location"]);
  });
  check("private assertion authorities and unverified source kinds cannot become a bundled context authority", () => {
    invalid((data) => { data.authority = "private_user_annotations"; }, /authority/);
    invalid((data) => { data.sources[0].source_kind = "machine_candidate"; }, /source kind/);
    assert.throws(() => createBiblicalContextResolver({ nodes: [], edges: [] }), /schema version/);
  });
  check("superseded records stay in source but are not applicable claims", () => {
    const data = clone(fixture);
    byId(data.roles, "role:john10:event").review_status = "superseded";
    const result = createBiblicalContextResolver(data)(verse(27));
    assert.deepEqual(roleIds(result, "event"), []);
    assert.equal(data.roles.length, fixture.roles.length);
  });
  check("resolver is pure, protects evidence and does not depend on network or user stores", () => {
    const before = clone(fixture);
    const compiled = createBiblicalContextResolver(fixture);
    const result = compiled(verse(27));
    assert.throws(() => { result.roles[0].provenance[0].note = "changed"; }, TypeError);
    result.roles.length = 0;
    assert.ok(compiled(verse(27)).roles.length > 0);
    assert.deepEqual(fixture, before);
    const visited = new Set();
    function inspect(url) {
      if (visited.has(url.href)) return;
      visited.add(url.href);
      const source = readFileSync(url, "utf8");
      for (const match of source.matchAll(/from\s+["']([^"']+)["']/g)) {
        assert.ok(match[1].startsWith("."), "domain module must not import a framework or backend");
        const dependency = new URL(match[1], url);
        assert.doesNotMatch(dependency.pathname, /semantic-graph|stores|annotation|platform|data-service/);
        inspect(dependency);
      }
    }
    inspect(new URL("../app/src/biblical-context.js", import.meta.url));
    inspect(new URL("../app/src/biblical-context/john10-fixture.js", import.meta.url));
    const oldFetch = globalThis.fetch;
    try {
      globalThis.fetch = () => { throw new Error("Domain context must not fetch."); };
      assert.equal(createBiblicalContextResolver(createJohn10ContextFixture(john))(verse(27)).status, "available");
    } finally { globalThis.fetch = oldFetch; }
    assert.equal(typeof globalThis.document, "undefined");
    assert.equal(typeof globalThis.indexedDB, "undefined");
  });
  check("fixture rejects missing or drifted selected source wording", () => {
    const missing = clone(john);
    delete missing.chapters["10"]["29"];
    assert.throws(() => createJohn10ContextFixture(missing), /Missing BSB/);
    const drifted = clone(john);
    drifted.chapters["10"]["24"] = "Different wording";
    assert.throws(() => createJohn10ContextFixture(drifted), /wording missing/);
    assert.throws(() => createJohn10ContextFixture({ ...john, translation: { id: "kjv" } }), /requires bundled BSB/);
  });
  return { passed, failed: 0, fixture_observations: 9, fixture_id: fixture.id };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(runBiblicalContextTests(), null, 2));
}
