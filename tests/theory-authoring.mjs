import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { GENERAL_TOPIC_QUESTION, projectAuthoringPicker, selectedAuthoringTopic,
  theoryAuthoringCommand, createAuthoredTheoryCommand } from "../app/src/theory-authoring.js";
import { createTheoryWorkingSet, upgradeTheoryWorkingSet, applyTheoryCommand, nextTheorySessionSequence,
  projectTheoryPicker } from "../app/src/theory-working-set.js";
import { createReaderCitationSession, prepareReaderCitation } from "../app/src/reader-citation-session.js";
import { createPersistentReaderCitationSession } from "../app/src/reader-citation-persistence.js";
import { createVerseTarget, createTextSpanTarget } from "../app/src/semantic-targets.js";
import { migrateReviewedTheoryWorkingSet, serializeImportedTheoryWorkingSet,
  rehydrateImportedTheoryWorkingSet, prepareImportedTheoryWorkingSet } from "../app/src/theory-import-persistence.js";
import { exportPortableTheoryBundle, THEORY_BUNDLE_VERSION } from "../app/src/theory-portability.js";
import { projectGeneratedTheoryProof } from "../app/src/theory-generated-proof.js";
import { createUserDataPortability } from "../app/src/user-data-portability.js";
import { configureUserStorageAdapter, createUserDataExport } from "../app/src/stores.js";
import { createMemoryUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { STABLE_STORAGE_IDENTITIES, LAB_STORAGE_IDENTITIES } from "../app/src/platform/storage-identities.js";
import { STORAGE_KEYS } from "../app/src/config.js";
import { featureById } from "../app/src/feature-registry.js";
import { resolveFeatureProfile, featureEnabled } from "../app/src/feature-profiles.js";
import { uiActionContract, DETAIL_VIEW_IDS } from "../app/src/ui-contracts.js";
import { createPortableTheoryFixture } from "./theory-portability.mjs";

const lab = { profile: "lab" };
const clone = value => JSON.parse(JSON.stringify(value));
const read = file => readFileSync(new URL("../" + file, import.meta.url), "utf8");
const john = JSON.parse(read("app/data/verses/bsb/john.json"));
const packageManifest = JSON.parse(read("app/data/package-manifest.json"));
const empty = () => migrateReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(createTheoryWorkingSet(lab), lab), lab);
const apply = (state, type, values) => applyTheoryCommand(state, theoryAuthoringCommand(state, type, values), lab);
const create = (state, statement, options = {}) => {
  const command = createAuthoredTheoryCommand(state, { statement, topic_question: GENERAL_TOPIC_QUESTION, ...options });
  return { working: applyTheoryCommand(state, command, lab), command };
};
const current = (state, id) => state.theory_versions.find(version => version.id ===
  state.current_versions.find(mapping => mapping.theory_id === id).theory_version_id);
const reload = state => rehydrateImportedTheoryWorkingSet(serializeImportedTheoryWorkingSet(state, lab), lab);
const capture = (verse, target = createVerseTarget("john:10:" + verse, "bsb"), quote = john.chapters[10][verse]) =>
  prepareReaderCitation({ target, quote, verseBook: john, packageManifest });
function orderedFixture() {
  let working = empty();
  const ids = [];
  for (const name of ["Alpha", "Beta", "Gamma", "Delta", "Epsilon"]) {
    const added = create(working, name + " shared wording", { topic_question: "How does shared grace relate to " + name + "?" });
    working = added.working; ids.push(added.command.theory_id);
  }
  working = apply(working, "set_active_theory", { theory_id: ids[3] });
  working = apply(working, "set_active_theory", { theory_id: ids[2] });
  working = apply(working, "set_active_theory", { theory_id: ids[0] });
  working = apply(working, "set_theory_pinned", { theory_id: ids[1], pinned: true });
  return { working, ids };
}
function strictMemory() {
  let saved = null;
  const writes = [];
  return { writes, get saved() { return saved; }, storage: {
    status: () => ({ profileId: "lab" }),
    readStrict: async name => { assert.equal(name, "theoryWorkingSet"); return saved ? { status: "ok", value: clone(saved) } : { status: "missing" }; },
    save: async (name, value) => { assert.equal(name, "theoryWorkingSet"); saved = clone(value); writes.push(name); },
    preserveCorrupt: () => assert.fail("Valid authoring state must not enter recovery"),
  } };
}

export async function runTheoryAuthoringTests() {
  let passed = 0;
  const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; } };
  await check("authoring is owned by the existing Lab feature and canonical Study action", () => {
    const feature = featureById("theory-collector"), action = uiActionContract("manage-theories");
    assert.equal(feature.lifecycle, "lab"); assert.deepEqual(feature.defaultProfiles, ["lab"]);
    assert.equal(feature.unavailableBehavior, "hide"); assert.deepEqual(feature.storageNamespaces, ["theoryWorkingSet"]);
    assert(feature.ownedControlIds.includes("manageTheories"));
    assert(feature.testOwners.includes("tests/theory-authoring.mjs"));
    assert(feature.testOwners.includes("app/scripts/theory-authoring-interaction-test.mjs"));
    assert.equal(featureEnabled(resolveFeatureProfile("stable"), feature.id), false);
    assert.equal(featureEnabled(resolveFeatureProfile("lab"), feature.id), true);
    assert.equal(action.featureId, feature.id); assert.equal(action.label, "Manage theories");
    assert.equal(action.viewId, DETAIL_VIEW_IDS.theoryManager);
  });
  await check("picker retains active pinned recent remaining order without duplicates", () => {
    const { working, ids } = orderedFixture(), result = projectAuthoringPicker(working);
    assert.deepEqual(result.map(item => item.theory.id), [ids[0], ids[1], ids[2], ids[3], ids[4]]);
    assert.deepEqual(result.map(item => item.group), ["active", "pinned", "recent", "recent", "remaining"]);
    assert.deepEqual(result.map(item => item.theory.id), projectTheoryPicker(working, lab).theory_ids);
    assert.equal(new Set(result.map(item => item.theory.id)).size, working.theories.length);
  });
  await check("search filters current statements and neutral questions while preserving personal order", () => {
    const { working, ids } = orderedFixture();
    assert.deepEqual(projectAuthoringPicker(working, "SHARED").map(item => item.theory.id), projectTheoryPicker(working, lab).theory_ids);
    assert.deepEqual(projectAuthoringPicker(working, "  grace   ALPHA ").map(item => item.theory.id), [ids[0]]);
    assert.deepEqual(projectAuthoringPicker(working, "epsilon wording").map(item => item.theory.id), [ids[4]]);
    assert.deepEqual(projectAuthoringPicker(working, "absent phrase"), []);
    assert.deepEqual(projectAuthoringPicker(working, "   "), projectAuthoringPicker(working));
  });
  await check("topic selection prefers the UI choice then active theory then an available topic", () => {
    const { working, ids } = orderedFixture();
    const preferred = working.theories.find(item => item.id === ids[4]).topic_id;
    assert.equal(selectedAuthoringTopic(working, preferred).id, preferred);
    assert.equal(selectedAuthoringTopic(working, "topic:missing").id, current(working, ids[0]).topic_id);
    const initial = create(empty(), "A local statement").working;
    assert.equal(selectedAuthoringTopic(initial).id, initial.topics[0].id);
    assert.equal(selectedAuthoringTopic(empty()), null);
  });
  await check("one-field creation can use a neutral general topic without a default doctrine", () => {
    const { working, command } = create(empty(), "  A user supplied statement.  ");
    assert.equal(GENERAL_TOPIC_QUESTION, "What does this Scripture teach?");
    assert.equal(working.topics[0].question, GENERAL_TOPIC_QUESTION);
    assert.equal(current(working, command.theory_id).statement, "A user supplied statement.");
    assert.equal(working.topics.length, 1); assert.equal(working.theories.length, 1);
    assert.equal(working.active_theory_id, null); assert.equal(working.citations.length, 0);
    assert.deepEqual(Object.keys(command).sort(), ["id", "statement", "theory_id", "topic", "type"]);
  });
  await check("existing topic reuse preserves its exact historical question whitespace", () => {
    const initial = applyTheoryCommand(empty(), { id: "command:authoring-test:topic", type: "create_theory",
      topic: { id: "topic:historical", question: "  What is grace?\n" }, theory_id: "theory:historical", statement: "First statement" }, lab);
    const added = create(initial, "Second statement", { topic_id: "topic:historical", topic_question: "Ignored replacement" });
    assert.equal(added.working.topics.length, 1); assert.equal(added.command.topic.question, "  What is grace?\n");
    assert.equal(added.working.topics[0], initial.topics[0]);
    assert.equal(current(added.working, added.command.theory_id).topic_id, "topic:historical");
  });
  await check("new neutral topic and first theory are one accepted atomic command", () => {
    const { working, command } = create(empty(), "First position", { topic_question: "  How does this passage describe faith?  " });
    assert.equal(working.command_log.length, 1); assert.equal(command.type, "create_theory");
    assert.equal(working.topics[0].question, "How does this passage describe faith?");
    assert.equal(working.theories[0].topic_id, command.topic.id);
    assert.equal(working.command_log[0].result_id, command.theory_id);
  });
  await check("malformed authoring cannot create a partial topic or command", () => {
    const state = empty(), before = JSON.stringify(state);
    for (const values of [{ statement: " " }, { statement: "Statement", topic_id: "topic:foreign" },
      { statement: "Statement", topic_question: " " }]) assert.throws(() => createAuthoredTheoryCommand(state, values), TypeError);
    assert.throws(() => theoryAuthoringCommand(state, "review_citation", {}), /Unsupported/);
    assert.equal(JSON.stringify(state), before);
  });
  await check("deterministic command allocation requires neither clock nor randomness", () => {
    const state = empty(), values = { statement: "A repeatable position", topic_question: GENERAL_TOPIC_QUESTION };
    const expected = createAuthoredTheoryCommand(state, values), OriginalDate = globalThis.Date, originalRandom = Math.random;
    try {
      globalThis.Date = new Proxy(OriginalDate, { construct() { throw new Error("Clock used"); },
        apply() { throw new Error("Clock used"); }, get(target, key) { if (key === "now") return () => { throw new Error("Clock used"); }; return Reflect.get(target, key); } });
      Math.random = () => { throw new Error("Randomness used"); };
      assert.deepEqual(createAuthoredTheoryCommand(state, values), expected);
      assert.deepEqual(applyTheoryCommand(state, expected, lab), applyTheoryCommand(state, expected, lab));
    } finally { globalThis.Date = OriginalDate; Math.random = originalRandom; }
  });
  await check("authoring command IDs retain exact replay and conflict rejection", () => {
    const state = empty(), command = createAuthoredTheoryCommand(state, { statement: "Exact wording", topic_question: GENERAL_TOPIC_QUESTION });
    const next = applyTheoryCommand(state, command, lab);
    assert.equal(applyTheoryCommand(next, command, lab), next);
    assert.throws(() => applyTheoryCommand(next, { ...command, statement: "Different wording" }, lab), TypeError);
    assert.equal(next.theories.length, 1);
  });
  await check("imported semantic IDs reserve both topic and theory suffixes without a journal", () => {
    let state = empty();
    for (const n of [1, 2]) state = applyTheoryCommand(state, { id: "command:foreign-create:" + n, type: "create_theory",
      topic: { id: "topic:local:" + n, question: "Imported question " + n + "?" },
      theory_id: "theory:local:" + (3 - n), statement: "Imported statement " + n }, lab);
    const imported = prepareImportedTheoryWorkingSet(exportPortableTheoryBundle(state));
    assert.equal(imported.command_log.length, 0); assert.equal(nextTheorySessionSequence(imported), 3);
    const added = create(imported, "Local statement after import");
    assert.equal(added.command.id, "command:theory-authoring:3");
    assert.equal(added.command.theory_id, "theory:local:3"); assert.equal(added.command.topic.id, "topic:local:3");
    assert.equal(added.working.theories.length, 3); assert.equal(added.working.topics.length, 3);
    const reloaded = reload(added.working), again = create(reloaded, "Next local statement");
    assert.equal(again.command.theory_id, "theory:local:4"); assert.equal(again.command.topic.id, "topic:local:4");
    assert.equal(again.working.theories.length, 4); assert.deepEqual(again.working.import_origin, imported.import_origin);
  });
  await check("immutable wording revision keeps old evidence reviews and exact old proof", () => {
    const state = migrateReviewedTheoryWorkingSet(createPortableTheoryFixture(), lab), theoryId = state.citations[0].theory_id;
    const prior = current(state, theoryId), oldProof = projectGeneratedTheoryProof(state, prior.id, lab);
    const selected = apply(state, "set_active_theory", { theory_id: theoryId });
    const revised = apply(selected, "revise_theory", { theory_id: theoryId, statement: "A materially narrower revised statement." });
    const successor = current(revised, theoryId);
    assert.equal(successor.revision, prior.revision + 1); assert.equal(successor.supersedes_id, prior.id);
    assert.equal(revised.active_theory_version_id, successor.id); assert.equal(revised.theory_versions.length, state.theory_versions.length + 1);
    for (const field of ["citations", "claims", "verification_plans", "current_verification_plans", "citation_reviews", "evidence_group_reviews", "counterevidence_reviews"])
      assert.deepEqual(revised[field], state[field], field + " must retain exact prior authority");
    assert.deepEqual(projectGeneratedTheoryProof(revised, prior.id, lab), oldProof);
    const proof = projectGeneratedTheoryProof(revised, successor.id, lab);
    assert.equal(proof.review_state.plan_version_id, null); assert.deepEqual(proof.review_state.applicable_review_ids, []);
    assert.equal(Object.values(proof.by_role).flat().length, 0); assert.deepEqual(proof.claims, []);
    assert.equal(proof.maturity.publishable_mature_score, false); assert.equal(proof.maturity.mature_pvs, null);
    assert.equal(proof.review_state.historical_review_ids.length,
      state.citation_reviews.length + state.evidence_group_reviews.length + state.counterevidence_reviews.length);
  });
  await check("unchanged wording adds no successor and search exposes only current wording", () => {
    const { working, command } = create(empty(), "Original exact wording");
    const same = apply(working, "revise_theory", { theory_id: command.theory_id, statement: "Original exact wording" });
    assert.equal(same.command_log.at(-1).outcome, "unchanged"); assert.equal(same.theory_versions, working.theory_versions);
    const changed = apply(same, "revise_theory", { theory_id: command.theory_id, statement: "Successor wording" });
    assert.equal(projectAuthoringPicker(changed, "Original").length, 0);
    assert.equal(projectAuthoringPicker(changed, "Successor")[0].version.revision, 2);
    assert.equal(changed.theory_versions[0].statement, "Original exact wording");
  });
  await check("inline creation completes the exact latched text span with Supports", () => {
    const target = createTextSpanTarget(createVerseTarget("john:10:27", "bsb"), {
      char_start: 2, char_end: 19, text_snapshot: john.chapters[10][27].slice(2, 19) });
    const selected = capture(27, target, target.anchor.text_snapshot), session = createReaderCitationSession("lab", { workingSet: empty() });
    const command = createAuthoredTheoryCommand(session.getSnapshot().working, { statement: "User text selection theory", topic_question: GENERAL_TOPIC_QUESTION });
    session.execute(command); session.add(selected, command.theory_id);
    const saved = session.getSnapshot().working.citations[0];
    assert.deepEqual(saved.target, selected.input.target); assert.equal(saved.quoted_snapshot, selected.input.quoted_snapshot);
    assert.deepEqual(saved.source_edition, selected.input.source_edition); assert.equal(saved.role, "supports");
    assert.equal(saved.context.status, "available"); assert.equal(saved.evidence_group.id, "evidence-group:john:10:22:30");
    const comparison = createReaderCitationSession("lab", { workingSet: empty() }); comparison.execute(command); comparison.add(selected, command.theory_id);
    assert.deepEqual(saved, comparison.getSnapshot().working.citations[0]);
  });
  await check("whole verse creation keeps exact packaged text and ordinary Supports despite another role", () => {
    const session = createReaderCitationSession("lab", { workingSet: empty() }), selected = capture(28);
    const command = createAuthoredTheoryCommand(session.getSnapshot().working, { statement: "User whole verse theory", topic_question: GENERAL_TOPIC_QUESTION });
    session.execute(command); session.role("challenges"); session.add(selected, command.theory_id);
    const saved = session.getSnapshot().working.citations[0];
    assert.equal(saved.target.target_type, "verse"); assert.deepEqual(saved.target, selected.input.target);
    assert.equal(saved.quoted_snapshot, john.chapters[10][28]); assert.equal(saved.role, "supports");
    assert.deepEqual(saved.source_edition, selected.input.source_edition);
  });
  await check("pin and active commands survive V3 reload while collecting restarts false", async () => {
    const memory = strictMemory(), first = await createPersistentReaderCitationSession({ profile: "lab", storage: memory.storage });
    const command = createAuthoredTheoryCommand(first.getSnapshot().working, { statement: "Persistent authored statement", topic_question: "How is faith described?" });
    first.execute(command); first.collect(command.theory_id);
    first.execute(theoryAuthoringCommand(first.getSnapshot().working, "set_theory_pinned", { theory_id: command.theory_id, pinned: true }));
    first.execute(theoryAuthoringCommand(first.getSnapshot().working, "revise_theory", { theory_id: command.theory_id, statement: "Persistent revised statement" }));
    first.role("contextualizes"); await first.flush();
    assert.equal(memory.saved.version, 3); assert.equal(memory.saved.working_set.schema_version, 3);
    assert.equal(new Set(memory.writes).size, 1);
    const reopened = await createPersistentReaderCitationSession({ profile: "lab", storage: memory.storage });
    assert.deepEqual(reopened.getSnapshot().working, first.getSnapshot().working);
    assert.equal(reopened.getSnapshot().collecting, false); assert.equal(reopened.getSnapshot().working.active_role, "contextualizes");
    assert.equal(current(reopened.getSnapshot().working, command.theory_id).revision, 2);
    reopened.execute(theoryAuthoringCommand(reopened.getSnapshot().working, "set_theory_pinned", { theory_id: command.theory_id, pinned: false }));
    await reopened.flush(); assert.equal(reopened.getSnapshot().working.pinned_theory_ids.includes(command.theory_id), false);
  });
  await check("authored relationships revisions and pins round trip through existing outer v4", async () => {
    configureUserStorageAdapter(createMemoryUserStorageAdapter());
    let source = create(empty(), "Portable first statement", { topic_question: "What does the text say about hope?" });
    let working = apply(source.working, "set_theory_pinned", { theory_id: source.command.theory_id, pinned: true });
    working = apply(working, "revise_theory", { theory_id: source.command.theory_id, statement: "Portable revised statement" });
    const next = create(working, "Portable alternative statement", { topic_id: source.command.topic.id }); working = next.working;
    const state = {}; createUserDataExport(state);
    const service = { snapshot: () => working, replacePrepared: async value => { working = value; } };
    const api = createUserDataPortability({ profile: "lab", state, theories: service });
    const backup = api.exportBackup(), expected = exportPortableTheoryBundle(working);
    assert.equal(backup.version, 4); assert.equal(backup.stores.theories.version, 1); assert.deepEqual(backup.stores.theories, expected);
    working = empty(); await api.importBackup(clone(backup), "replace");
    assert.deepEqual(exportPortableTheoryBundle(working), expected); assert.equal(working.topics.length, 1);
    assert.equal(working.theories.length, 2); assert.equal(current(working, source.command.theory_id).revision, 2);
    assert.deepEqual(working.pinned_theory_ids, [source.command.theory_id]); assert.equal(working.command_log.length, 0);
    assert.deepEqual(exportPortableTheoryBundle(reload(working)), expected);
  });
  await check("semantic portability excludes proof session state and journals without a schema change", () => {
    const { working } = create(empty(), "Portable user statement"), bundle = exportPortableTheoryBundle(working);
    assert.equal(THEORY_BUNDLE_VERSION, 1); assert.equal(bundle.version, 1);
    for (const field of ["proof", "generated_proof", "mature_pvs", "active_theory_id", "recent_theories", "collecting", "command_log", "citation_history"])
      assert.equal(Object.hasOwn(bundle, field), false, field);
    assert.equal(serializeImportedTheoryWorkingSet(working, lab).version, 3);
    configureUserStorageAdapter(createMemoryUserStorageAdapter()); assert.equal(createUserDataExport({}).version, 3);
  });
  await check("Stable never initializes the authoring authority or reads it for an ordinary backup", async () => {
    const forbidden = new Proxy({}, { get() { assert.fail("Stable accessed Lab theory state"); } });
    await assert.rejects(() => createPersistentReaderCitationSession({ profile: "stable", storage: forbidden }), /Lab/);
    configureUserStorageAdapter(createMemoryUserStorageAdapter());
    const api = createUserDataPortability({ profile: "stable", state: {}, theories: forbidden });
    assert.equal(api.exportBackup().version, 3);
    assert.equal(Object.hasOwn(STABLE_STORAGE_IDENTITIES.localStorageKeys, "theoryWorkingSet"), false);
  });
  await check("authoring remains a pure adapter over one frozen storage and Study contract", () => {
    const source = read("app/src/theory-authoring.js"), ui = read("app/src/reader-citation-ui.js"), manager = read("app/src/views/theory-manager-view.js");
    assert.doesNotMatch(source, /\b(?:document|window|localStorage|indexedDB|fetch|XMLHttpRequest|WebSocket)\b/);
    assert.doesNotMatch(source, /Date\.now|new Date\(|Math\.random|randomUUID/);
    assert.doesNotMatch(source, /(?:from|import\s*\()\s*["'](?:node:|https?:|.*platform\/|.*persistence)/);
    assert.match(source, /nextTheorySessionSequence/); assert.match(source, /projectTheoryPicker/);
    assert.doesNotMatch(manager, /\b(?:localStorage|indexedDB|fetch|XMLHttpRequest|WebSocket)\b|\.renderChapter\s*\(/);
    assert.match(manager, /session\.execute/); assert.match(manager, /setDetail\(/); assert.match(manager, /DETAIL_VIEW_IDS\.theoryManager/);
    assert.match(manager, /showProof\(old\.id/); assert.match(manager, /forceHistory:\s*true/);
    assert.match(ui, /featureProfile\.id !== "lab"/); assert.equal((ui.match(/createPersistentReaderCitationSession\(/g) || []).length, 1);
    assert.equal(Object.hasOwn(STORAGE_KEYS, "theoryWorkingSet"), false);
    assert.equal(LAB_STORAGE_IDENTITIES.localStorageKeys.theoryWorkingSet, "bibleapp:lab:theory-working-set:v1");
    assert.doesNotMatch(read("app/src/stores.js"), /theoryWorkingSet|citation_reviews|verification_plans/);
  });
  return { passed, failed: 0, scope: "Lab authoring, ordered search, immutable revisions and unchanged V3/v4 portability" };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(await runTheoryAuthoringTests());
