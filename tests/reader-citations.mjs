import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createReaderCitationSession, prepareReaderCitation, READER_THEORY_FIXTURE, READER_CITATION_ROLES } from "../app/src/reader-citation-session.js";
import { featureById } from "../app/src/feature-registry.js";
import { resolveFeatureProfile, featureEnabled } from "../app/src/feature-profiles.js";
import { uiActionContract } from "../app/src/ui-contracts.js";
import { createVerseTarget, createTextSpanTarget } from "../app/src/semantic-targets.js";
import { projectTheoryProof } from "../app/src/theory-working-set.js";
const read = (path) => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const john = JSON.parse(read("app/data/verses/bsb/john.json"));
const manifest = JSON.parse(read("app/data/package-manifest.json"));
const verse = (n) => createVerseTarget("john:10:" + n, "bsb");
const capture = (n, values = {}) => prepareReaderCitation({ target: verse(n), quote: john.chapters[10][n], verseBook: john, packageManifest: manifest, ...values });
export function runReaderCitationTests() {
  let passed = 0;
  const check = (name, fn) => { try { fn(); passed++; } catch (e) { e.message = name + ": " + e.message; throw e; } };
  check("feature is Lab-only and its semantic bundle participates in portability", () => {
    const feature = featureById("theory-collector");
    assert.equal(feature.lifecycle, "lab"); assert.deepEqual(feature.defaultProfiles, ["lab"]);
    assert.deepEqual(feature.dependencies, ["reader"]); assert.deepEqual(feature.storageNamespaces, ["theoryWorkingSet"]);
    assert.equal(feature.portableUserData, true); assert.equal(feature.unavailableBehavior, "hide");
    assert.equal(featureEnabled(resolveFeatureProfile("stable"), feature.id), false);
    assert.equal(featureEnabled(resolveFeatureProfile("lab"), feature.id), true);
    assert.ok(feature.testOwners.includes("tests/reader-citations.mjs"));
    assert.ok(feature.testOwners.includes("app/scripts/reader-citation-interaction-test.mjs"));
  });
  check("canonical Reader-only actions and complete visible role mapping", () => {
    for (const id of ["cite", "add-citation", "collect-citations"]) {
      assert.equal(uiActionContract(id).featureId, "theory-collector");
      assert.equal(uiActionContract(id).destination, "reader");
    }
    assert.equal(uiActionContract("cite").label, "Cite");
    assert.deepEqual(READER_CITATION_ROLES, { Supports: "supports", Challenges: "challenges", Context: "contextualizes" });
  });
  check("deterministic fixture uses accepted create commands", () => {
    const left = createReaderCitationSession("lab").getSnapshot();
    assert.deepEqual(left, createReaderCitationSession("lab").getSnapshot());
    assert.deepEqual(left.working.command_log.map((x) => x.command.type), ["create_theory", "create_theory"]);
    assert.equal(left.working.topics[0].question, READER_THEORY_FIXTURE.topic.question);
    assert.deepEqual(left.working.theory_versions.map((v) => v.statement), READER_THEORY_FIXTURE.theories.map((t) => t.statement));
    for (const profile of ["stable", undefined, "Lab"]) assert.throws(() => createReaderCitationSession(profile), /Lab/);
  });
  check("whole verse uses packaged source revision with separate reviewed context provenance", () => {
    const result = capture(27); assert.equal(result.status, "available");
    assert.deepEqual(result.input.target, verse(27)); assert.equal(result.input.quoted_snapshot, john.chapters[10][27]);
    const pack = manifest.feature_packs.find((p) => p.id === "translation-bsb");
    assert.equal(result.input.source_edition.version, pack.sha256); assert.equal(result.input.source_edition.source_id, pack.id);
    assert.equal(result.input.evidence_group_scope.reference.verse_start, 22);
    assert.equal(result.input.evidence_group_scope.reference.verse_end, 30);
    assert.notEqual(result.bundle.sources[0].version, pack.sha256);
  });
  check("exact partial-word whitespace and repeated-word spans remain exact", () => {
    const secondMy = john.chapters[10][27].indexOf("My", 1);
    assert.ok(secondMy > 0);
    for (const [start, end] of [[1, 5], [2, 9], [0, 10], [secondMy, secondMy + 2]]) {
      const quote = john.chapters[10][27].slice(start, end);
      const target = createTextSpanTarget(verse(27), { char_start: start, char_end: end, text_snapshot: quote });
      const result = capture(27, { target, quote });
      assert.equal(result.status, "available"); assert.deepEqual(result.input.target, target);
      assert.equal(result.input.quoted_snapshot, quote);
    }
  });
  check("unsupported provenance and malformed source targets fail truthfully", () => {
    for (const values of [{ packageManifest: {} }, { quote: "Altered quote" }, { target: { ...verse(27), target_id: "forged" } },
      { verseBook: { ...john, translation: { id: "kjv" } } },
      { target: createTextSpanTarget(verse(27), { char_start: 0, char_end: 999, text_snapshot: john.chapters[10][27] }) }]) {
      assert.equal(capture(27, values).status, "unavailable");
    }
  });
  check("missing and unavailable reviewed context remains capturable", () => {
    const unknown = capture(21); assert.equal(unknown.status, "available"); assert.equal(unknown.bundle, null);
    assert.equal(unknown.input.context_ref, null); assert.equal(unknown.input.evidence_group_scope.target_type, "verse");
    const incomplete = structuredClone(john); delete incomplete.chapters[10][22];
    assert.equal(capture(27, { verseBook: incomplete }).bundle, null);
    const kjv = JSON.parse(read("app/data/verses/kjv/john.json"));
    const result = prepareReaderCitation({ target: createVerseTarget("john:10:27", "kjv"), quote: kjv.chapters[10][27], verseBook: kjv, packageManifest: manifest });
    assert.equal(result.status, "available"); assert.equal(result.bundle, null);
  });
  check("ordinary saves always support and duplicate/change/undo use Slice B history", () => {
    const session = createReaderCitationSession("lab"); const a = READER_THEORY_FIXTURE.theories[0].id;
    session.role("challenges"); const saved = session.add(capture(27), a);
    assert.equal(session.getSnapshot().working.citations[0].role, "supports");
    const duplicate = session.add(capture(27), a); assert.equal(duplicate.outcome, "duplicate_citation");
    assert.equal(session.getSnapshot().working.citations.length, 1);
    session.change(saved.result_id, "contextualizes"); session.undo();
    assert.equal(session.getSnapshot().working.citations[0].role, "supports");
    session.undo(); assert.equal(session.getSnapshot().working.citations.length, 0);
  });
  check("collector reuses active version roles and one scene for three verses", () => {
    const session = createReaderCitationSession("lab"); session.collect(READER_THEORY_FIXTURE.theories[0].id);
    session.add(capture(27)); session.role("challenges"); session.add(capture(28)); session.role("contextualizes"); session.add(capture(29));
    const { working } = session.getSnapshot();
    assert.deepEqual(working.citations.map((c) => c.role).sort(), ["challenges", "contextualizes", "supports"]);
    const proof = projectTheoryProof(working, working.active_theory_version_id, { profile: "lab" });
    assert.deepEqual(proof.evidence_group_ids, ["evidence-group:john:10:22:30"]);
    assert.equal(proof.status, "preliminary"); session.done();
    assert.equal(session.getSnapshot().collecting, false); assert.equal(session.getSnapshot().working, working);
  });
  check("accepted sequence IDs and reset are deterministic without a clock", () => {
    const exercise = () => { const s = createReaderCitationSession("lab"); s.collect(READER_THEORY_FIXTURE.theories[0].id); s.add(capture(27)); s.add(capture(27)); s.done(); return s.getSnapshot(); };
    assert.deepEqual(exercise(), exercise());
    const log = exercise().working.command_log;
    assert.deepEqual(log.map((x) => x.command.id), log.map((_, i) => "command:reader-citation:" + (i + 1)));
    assert.equal(createReaderCitationSession("lab").getSnapshot().working.citations.length, 0);
  });
  check("adapter and presenter never use storage or private annotation authority", () => {
    for (const path of ["app/src/reader-citation-session.js", "app/src/reader-citation-ui.js"]) {
      assert.equal(/stores\.js|localStorage|indexedDB|STORAGE_KEYS|USER_STORE_NAMES|bibleapp:user-data|red_letter_ranges|speechAttribution|Date\.|Math\.random/.test(read(path)), false, path);
    }
    const ui = read("app/src/reader-citation-ui.js");
    const initialization = ui.indexOf('await createPersistentReaderCitationSession(');
    assert.ok(initialization > ui.indexOf('ctx.state.featureProfile.id !== "lab"'));
    assert.doesNotMatch(ui, /renderChapter|setDetail|goToLocation/);
    assert.match(ui, /outcome.outcome === "applied"/);
    assert.match(ui, /detail:restore/);
  });
  return { passed, failed: 0, profile: "lab", persistence: "none" };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(runReaderCitationTests(), null, 2));
