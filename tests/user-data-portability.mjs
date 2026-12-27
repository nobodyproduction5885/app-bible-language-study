import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { configureUserStorageAdapter, createUserDataExport, initStores } from "../app/src/stores.js";
import { createMemoryUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { createUserDataPortability } from "../app/src/user-data-portability.js";
import { compactUserDataBackup } from "../app/src/portable-backup.js";
import { createReaderCitationSession, prepareReaderCitation } from "../app/src/reader-citation-session.js";
import { upgradeTheoryWorkingSet, applyTheoryCommand } from "../app/src/theory-working-set.js";
import { createVerseTarget } from "../app/src/semantic-targets.js";
import { exportPortableTheoryBundle } from "../app/src/theory-portability.js";
import { prepareImportedTheoryWorkingSet } from "../app/src/theory-import-persistence.js";
import { projectGeneratedTheoryProof } from "../app/src/theory-generated-proof.js";
import { boundedPlanCommand, localReviewCommand, projectBoundedReview } from "../app/src/theory-review-presentation.js";

const clone = value => JSON.parse(JSON.stringify(value));
const lab = { profile: "lab" };
const read = path => JSON.parse(readFileSync(new URL("../" + path, import.meta.url), "utf8"));
const john = read("app/data/verses/bsb/john.json"), packageManifest = read("app/data/package-manifest.json");
function pristine() { return upgradeTheoryWorkingSet(createReaderCitationSession("lab").getSnapshot().working, lab); }
function fixture(suffix = "a") {
  let working = pristine();
  const version = working.theory_versions[0].id;
  const capture = prepareReaderCitation({ target: createVerseTarget("john:10:27", "bsb"),
    quote: john.chapters[10][27], verseBook: john, packageManifest });
  working = applyTheoryCommand(working, { id: "command:portable-coordinator:" + suffix, type: "add_citation",
    theory_version_id: version, citation_id: "citation:portable-coordinator:" + suffix,
    role: "supports", ...capture.input }, { ...lab, context_bundles: [capture.bundle] });
  working = applyTheoryCommand(working, boundedPlanCommand(working, version), lab);
  const values = { directness: "direct", theory_fit: "exact", context_fit: "consistent", textual_stability: "stable", review_confidence: "reviewed" };
  const judgments = Object.fromEntries(Object.entries(values).map(([key, value]) => [key, { value, rationale: "Explicit deterministic portability test judgment." }]));
  const citation = working.citations[0], plan = projectBoundedReview(working, version).plan;
  return applyTheoryCommand(working, localReviewCommand(working, "review_citation", {
    theory_version_id: version, plan_version_id: plan.id, citation_id: citation.id, citation_snapshot: citation, judgments,
  }), lab);
}
function setup({ profile = "lab", working = pristine(), replacement = null, flush = null } = {}) {
  const storage = createMemoryUserStorageAdapter(), writes = [], calls = { snapshot: 0, replace: 0, flush: 0, recovery: 0 };
  const save = storage.save.bind(storage);
  storage.save = (name, value) => { writes.push(name); return save(name, value); };
  configureUserStorageAdapter(storage);
  const state = {};
  createUserDataExport(state);
  const service = {
    snapshot() { calls.snapshot++; return working; },
    async replacePrepared(value) { calls.replace++; working = value; if (replacement) await replacement(value); },
  };
  const api = createUserDataPortability({ profile, state, theories: service,
    beginRecovery() { calls.recovery++; }, cancelRecovery() {},
    async flushOrdinary() { calls.flush++; if (flush) await flush(calls.flush); },
  });
  return { api, state, storage, writes, calls, setWorking(value) { working = value; }, get working() { return working; } };
}
const ordinary = state => createUserDataExport(state);
const input = (state, working) => ({ ...ordinary(state), version: 4,
  stores: { ...ordinary(state).stores, theories: clone(exportPortableTheoryBundle(working)) } });
const ordinarySnapshot = state => clone(ordinary(state).stores);

export async function runUserDataPortabilityTests() {
  let passed = 0;
  const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; } };
  await check("pristine Lab and Stable ordinary exports remain v3", () => {
    const current = setup(); assert.equal(current.api.exportBackup().version, 3);
    assert.equal(Object.hasOwn(current.api.exportBackup().stores, "theories"), false);
    const stable = setup({ profile: "stable", working: fixture() });
    assert.equal(stable.api.exportBackup().version, 3); assert.equal(stable.calls.snapshot, 0);
  });
  await check("populated Lab export carries only the semantic v4 theory bundle", () => {
    const current = setup({ working: fixture() }), payload = current.api.exportBackup();
    assert.equal(payload.version, 4); assert.equal(payload.stores.theories.kind, "bibleapp:theory-bundle");
    assert.deepEqual(payload.stores.theories, exportPortableTheoryBundle(current.working));
    assert.equal(Object.hasOwn(payload.stores.theories, "command_log"), false);
  });
  await check("v1-v3 and theory-free v4 imports never inspect or replace theory authority", async () => {
    for (const version of [1, 2, 3, 4]) for (const mode of ["merge", "replace"]) {
      const current = setup({ working: fixture() }), before = current.working;
      const payload = { ...ordinary(current.state), version };
      await current.api.importBackup(payload, mode);
      assert.equal(current.working, before); assert.equal(current.calls.snapshot, 0); assert.equal(current.calls.replace, 0);
      assert.equal(current.writes.includes("theoryWorkingSet"), false);
    }
  });
  await check("legacy unknown theory property does not authorize theory access", async () => {
    const current = setup({ working: fixture() }), payload = ordinary(current.state);
    payload.stores.theories = { untrusted: "not a v4 authority claim" };
    await current.api.importBackup(payload, "replace");
    assert.equal(current.calls.snapshot, 0); assert.equal(current.calls.replace, 0);
  });
  await check("Stable rejects theory-bearing v4 before writes, recovery or theory service access", async () => {
    const current = setup({ profile: "stable" }), payload = input(current.state, fixture());
    await assert.rejects(current.api.importBackup(payload, "replace"), /requires Lab/);
    assert.deepEqual(current.writes, []); assert.equal(current.calls.snapshot, 0);
    assert.equal(current.calls.replace, 0); assert.equal(current.calls.recovery, 0);
  });
  await check("malformed ordinary section fails before theory snapshot and recovery", async () => {
    const current = setup(), payload = input(current.state, fixture()); payload.stores.tags = [];
    await assert.rejects(current.api.importBackup(payload, "replace"), /No local data was changed/);
    assert.deepEqual(current.writes, []); assert.equal(current.calls.snapshot, 0); assert.equal(current.calls.recovery, 0);
  });
  await check("malformed or future theory bundle causes zero ordinary/theory mutation", async () => {
    const current = setup(), payload = input(current.state, fixture()); payload.stores.theories.version = 999;
    await assert.rejects(current.api.importBackup(payload, "replace"));
    assert.deepEqual(current.writes, []); assert.equal(current.calls.replace, 0); assert.equal(current.calls.recovery, 0);
  });
  await check("same-ID incompatible merge fails before recovery or ordinary writes", async () => {
    const current = setup({ working: fixture() }), payload = clone(current.api.exportBackup());
    payload.stores.theories.citations[0].role = "challenges";
    const before = ordinarySnapshot(current.state); current.calls.snapshot = 0;
    await assert.rejects(current.api.importBackup(payload, "merge"), /conflict/i);
    assert.deepEqual(ordinarySnapshot(current.state), before); assert.deepEqual(current.writes, []);
    assert.equal(current.calls.replace, 0); assert.equal(current.calls.recovery, 0);
  });
  await check("replace saves complete pre-import v4 recovery and reproduces semantic proof", async () => {
    const prior = fixture("old"), incoming = fixture("incoming"), current = setup({ working: prior });
    const payload = input(current.state, incoming), before = exportPortableTheoryBundle(prior);
    await current.api.importBackup(payload, "replace");
    const backup = current.storage.current.get("importBackups").backups.at(-1).exported_user_data;
    assert.equal(backup.version, 4); assert.deepEqual(backup.stores.theories, before);
    assert.deepEqual(exportPortableTheoryBundle(current.working), exportPortableTheoryBundle(incoming));
    const id = incoming.theory_versions[0].id;
    assert.deepEqual(projectGeneratedTheoryProof(current.working, id, lab), projectGeneratedTheoryProof(incoming, id, lab));
    assert.equal(current.calls.replace, 1); assert.equal(current.calls.flush, 2);
    assert.equal(current.writes[0], "importBackups");
  });
  await check("exact duplicate merge is semantically idempotent", async () => {
    const current = setup({ working: fixture() }), payload = current.api.exportBackup();
    await current.api.importBackup(payload, "merge");
    const first = exportPortableTheoryBundle(current.working);
    await current.api.importBackup(payload, "merge");
    assert.deepEqual(exportPortableTheoryBundle(current.working), first);
  });
  await check("an ordinary replacement requires its own acknowledged backup before any active store write", async () => {
    const current = setup({ profile: "stable" }), payload = ordinary(current.state);
    current.state.workspaceStore.verse_drafts["john:1:1"] = "Earlier synthetic draft";
    const before = ordinarySnapshot(current.state);
    let rejectWrite;
    const held = new Promise((_resolve, reject) => { rejectWrite = reject; });
    const save = current.storage.save.bind(current.storage);
    current.storage.save = (name, value) => name === "importBackups" ? held : save(name, value);
    const operation = current.api.importBackup(payload, "replace");
    await new Promise(resolve => setImmediate(resolve));
    assert.deepEqual(ordinarySnapshot(current.state), before);
    assert.deepEqual(current.writes, []);
    rejectWrite(new Error("Synthetic interrupted recovery write"));
    await assert.rejects(operation, error => error.mutationStarted === false && error.recoverySaved === false);
    assert.deepEqual(ordinarySnapshot(current.state), before);
    assert.equal(current.state.lastUserDataBackup, undefined);
    assert.equal(current.calls.snapshot, 0);
    current.storage.save = save;
    const result = await current.api.importBackup(payload, "replace");
    assert.equal(result.recovery_saved, true);
    assert.deepEqual(current.storage.current.get("importBackups").backups.at(-1).exported_user_data.stores, before);
  });

  await check("ordinary data changed during an acknowledged recovery write survives replacement", async () => {
    const current = setup({ profile: "stable" }), payload = ordinary(current.state);
    const save = current.storage.save.bind(current.storage);
    current.storage.save = async (name, value) => {
      await save(name, value);
      if (name === "importBackups") current.state.workspaceStore.verse_drafts["john:1:1"] = "New local draft";
    };
    await assert.rejects(current.api.importBackup(payload, "replace"), error =>
      !error.mutationStarted && error.recoverySaved && /changed while/.test(error.message));
    assert.equal(current.state.workspaceStore.verse_drafts["john:1:1"], "New local draft");
    assert.deepEqual(current.writes, ["importBackups"]);
  });

  await check("an unchanged ordinary merge preserves recovery history", async () => {
    const current = setup({ profile: "stable" }), payload = ordinary(current.state);
    await current.api.importBackup(payload, "merge");
    const count = current.writes.filter(name => name === "importBackups").length;
    await current.api.importBackup(ordinary(current.state), "merge");
    assert.equal(current.writes.filter(name => name === "importBackups").length, count);
  });
  for (const mode of ["merge", "replace"]) {
    await check("interrupted ordinary " + mode + " retains the original stores across restart", async () => {
      const current = setup({ profile: "stable" });
      current.state.workspaceStore.verse_drafts["john:1:1"] = "Original draft";
      const before = ordinarySnapshot(current.state), incoming = clone(ordinary(current.state));
      incoming.stores.workspace.verse_drafts["john:1:1"] = "Conflicting draft";
      const save = current.storage.save.bind(current.storage);
      current.storage.save = (name, value) => {
        if (name === "assertions") throw new Error("Synthetic interruption after workspace commit");
        return save(name, value);
      };
      await assert.rejects(current.api.importBackup(incoming, mode), error => error.mutationStarted && /interruption/.test(error.message));
      const restarted = {};
      await initStores(restarted, current.storage);
      assert.equal(restarted.workspaceStore.verse_drafts["john:1:1"], "Conflicting draft");
      const backup = current.storage.current.get("importBackups")?.backups.at(-1);
      assert.deepEqual(backup?.exported_user_data.stores, before, "The overwritten original must remain recoverable");
      assert.equal(backup.exported_user_data.version, 3);
      current.storage.save = save;
      const reopened = createUserDataPortability({ profile: "stable", state: restarted });
      await reopened.importBackup(backup.exported_user_data, "replace");
      assert.deepEqual(ordinarySnapshot(restarted), before);
      assert.equal(current.calls.snapshot, 0);
    });
  }
  await check("replacement preview validates the selected profile without writing or reading theory authority", () => {
    const current = setup({ profile: "stable" }), payload = ordinary(current.state);
    assert.deepEqual(current.api.previewReplacement(payload), { writeups: 0, drafts: 0, labels: 0, theoryBearing: false });
    const theoryPayload = input(current.state, fixture());
    assert.throws(() => current.api.previewReplacement(theoryPayload), /requires Lab/);
    const labCurrent = setup();
    assert.equal(labCurrent.api.previewReplacement(theoryPayload).theoryBearing, true);
    theoryPayload.stores.theories.version = 999;
    assert.throws(() => labCurrent.api.previewReplacement(theoryPayload));
    for (const target of [current, labCurrent]) {
      assert.deepEqual(target.writes, []);
      assert.equal(target.calls.snapshot, 0);
      assert.equal(target.calls.replace, 0);
      assert.equal(target.calls.recovery, 0);
    }
  });
  await check("recovery durability failure stops before ordinary and theory replacement", async () => {
    const current = setup({ working: fixture("old"), flush: async () => { throw new Error("Synthetic recovery durability failure"); } });
    const before = ordinarySnapshot(current.state), prior = current.working;
    await assert.rejects(current.api.importBackup(input(current.state, fixture("incoming")), "replace"), error => !error.mutationStarted);
    assert.deepEqual(ordinarySnapshot(current.state), before); assert.equal(current.working, prior);
    assert.deepEqual(current.writes, ["importBackups"]); assert.equal(current.calls.recovery, 0);
  });
  await check("failure after mutation truthfully reports retained complete recovery", async () => {
    const prior = fixture("old"), current = setup({ working: prior, replacement: async () => { throw new Error("Synthetic theory write failure"); } });
    await assert.rejects(current.api.importBackup(input(current.state, fixture("incoming")), "replace"), error => {
      assert.equal(error.mutationStarted, true); assert.equal(error.recoverySaved, true);
      assert.match(error.message, /recovery copy was retained/); assert.doesNotMatch(error.message, /No local data was changed/); return true;
    });
    assert.deepEqual(current.storage.current.get("importBackups").backups.at(-1).exported_user_data.stores.theories,
      exportPortableTheoryBundle(prior));
  });
  await check("theory changes during recovery persistence invalidate the prepared candidate", async () => {
    let current;
    const changed = fixture("concurrent");
    current = setup({ working: fixture("old"), flush: async count => { if (count === 1) current.setWorking(changed); } });
    await assert.rejects(current.api.importBackup(input(current.state, fixture("incoming")), "replace"), error => {
      assert.equal(error.mutationStarted, false); assert.equal(error.recoverySaved, true); assert.match(error.message, /changed while/); return true;
    });
    assert.equal(current.working, changed); assert.deepEqual(current.writes, ["importBackups"]); assert.equal(current.calls.replace, 0);
  });
  await check("ordinary changes during recovery persistence invalidate the prepared candidate", async () => {
    let current;
    current = setup({ working: fixture("old"), flush: async count => {
      if (count === 1) current.state.workspaceStore.verse_drafts["john:10:28"] = "Concurrent user edit";
    } });
    await assert.rejects(current.api.importBackup(input(current.state, fixture("incoming")), "replace"), error => !error.mutationStarted);
    assert.equal(current.state.workspaceStore.verse_drafts["john:10:28"], "Concurrent user edit");
    assert.deepEqual(current.writes, ["importBackups"]); assert.equal(current.calls.replace, 0);
  });
  await check("import success awaits strict theory replacement", async () => {
    let release, entered = false, finished = false;
    const barrier = new Promise(resolve => { release = resolve; });
    const current = setup({ replacement: async () => { entered = true; await barrier; } });
    const operation = current.api.importBackup(input(current.state, fixture()), "replace").then(() => { finished = true; });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(entered, true); assert.equal(finished, false); release(); await operation; assert.equal(finished, true);
  });
  await check("v4 compaction preserves every theory semantic record", () => {
    const current = setup({ working: fixture() }), payload = current.api.exportBackup();
    const compact = compactUserDataBackup(payload);
    assert.equal(compact.version, 4); assert.deepEqual(compact.stores.theories, payload.stores.theories);
    assert.equal(Object.hasOwn(compact.stores, "polls"), false);
    assert.deepEqual(exportPortableTheoryBundle(prepareImportedTheoryWorkingSet(compact.stores.theories)), payload.stores.theories);
  });
  return { passed };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runUserDataPortabilityTests(); console.log("My Data portable v4: " + result.passed + " tests passed.");
}
