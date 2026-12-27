import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createPersistentReaderCitationSession } from "../app/src/reader-citation-persistence.js";
import { createReaderCitationSession, prepareReaderCitation, READER_THEORY_FIXTURE } from "../app/src/reader-citation-session.js";
import { serializeTheoryWorkingSet } from "../app/src/theory-persistence.js";
import { serializeImportedTheoryWorkingSet, rehydrateImportedTheoryWorkingSet } from "../app/src/theory-import-persistence.js";
import { consolidateEvidenceGroups } from "../app/src/theory-verification-contract.js";
import { projectGeneratedTheoryProof } from "../app/src/theory-generated-proof.js";
import { createVerseTarget } from "../app/src/semantic-targets.js";
import { BrowserUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { TauriUserStorageAdapter } from "../app/src/platform/tauri-user-storage.js";
import { LAB_STORAGE_IDENTITIES, STABLE_STORAGE_IDENTITIES } from "../app/src/platform/storage-identities.js";
import { STORAGE_KEYS } from "../app/src/config.js";
import { initStores, createUserDataExport, importUserData } from "../app/src/stores.js";
import { compactUserDataBackup } from "../app/src/portable-backup.js";

const STORE = "theoryWorkingSet", KEY = "bibleapp:lab:theory-working-set:v1", lab = { profile: "lab" };
const clone = value => structuredClone(value);
const read = file => JSON.parse(readFileSync(new URL("../" + file, import.meta.url), "utf8"));
const john = read("app/data/verses/bsb/john.json"), manifest = read("app/data/package-manifest.json");
const theoryId = READER_THEORY_FIXTURE.theories[0].id;
const capture = prepareReaderCitation({ target: createVerseTarget("john:10:27", "bsb"), quote: john.chapters[10][27], verseBook: john, packageManifest: manifest });
const tick = () => new Promise(resolve => setImmediate(resolve));
const reviewFields = ["verification_plans", "current_verification_plans", "citation_reviews", "evidence_group_reviews", "counterevidence_reviews", "review_history"];
const provenance = { authority: "explicit_review", source_id: "test:local-review-runtime", version: "1",
  rationale: "Synthetic explicit local review used only for persistence contract tests." };
const judgments = () => Object.fromEntries(Object.entries({ directness: "direct", theory_fit: "exact", context_fit: "consistent",
  textual_stability: "stable", review_confidence: "reviewed" }).map(([key, value]) => [key, { value, rationale: "Explicit synthetic review of this captured evidence." }]));

function legacyFixture() {
  const session = createReaderCitationSession("lab");
  session.collect(theoryId); session.add(capture); session.change(session.getSnapshot().working.citations[0].id, "challenges");
  session.role("contextualizes");
  session.execute({ id: "command:legacy:pin", type: "set_theory_pinned", theory_id: READER_THEORY_FIXTURE.theories[1].id, pinned: true });
  assert.equal(session.getSnapshot().working.schema_version, 1, "Legacy fixture must exercise the accepted V1 engine");
  return serializeTheoryWorkingSet(session.getSnapshot().working, lab);
}

// Request success and durable transaction completion are deliberately separate.
// This exercises the real BrowserUserStorageAdapter ordering, not a fake service.
function harness(backend, value = null, { fallbackSeed = false } = {}) {
  const local = new Map(), indexed = new Map(), native = new Map(), accesses = [], held = [];
  const control = { holdWrites: false, failWrites: false, failRemoves: false };
  if (value !== null) {
    if (backend === "fallback" || fallbackSeed) local.set(KEY, JSON.stringify(value));
    else if (backend === "indexedDB") indexed.set(STORE, clone(value));
    else native.set(STORE, clone(value));
  }
  const localStorage = {
    getItem(key) { accesses.push(["local:get", key]); return local.get(key) ?? null; },
    setItem(key, value) { accesses.push(["local:set", key]); if (control.failWrites) throw new Error("Atomic fallback replacement denied"); local.set(key, String(value)); },
    removeItem(key) { accesses.push(["local:remove", key]); if (control.failRemoves) throw new Error("Fallback cleanup denied"); local.delete(key); },
  };
  const indexedDb = { open(name, version) {
    assert.equal(name, "bibleapp-lab"); assert.equal(version, 2);
    const request = {};
    queueMicrotask(() => {
      request.result = { close() {}, objectStoreNames: { contains: name => name === "user_stores" }, transaction(name, mode) {
        assert.equal(name, "user_stores");
        const transaction = { error: null, objectStore() { return {
          get(key) {
            accesses.push(["indexed:get", key]); const operation = {};
            queueMicrotask(() => {
              operation.result = indexed.has(key) ? { name: key, value: clone(indexed.get(key)) } : undefined;
              operation.onsuccess?.(); queueMicrotask(() => transaction.oncomplete?.());
            });
            return operation;
          },
          put(record) {
            assert.equal(mode, "readwrite"); accesses.push(["indexed:put", record.name]); const operation = {};
            queueMicrotask(() => {
              operation.onsuccess?.();
              const commit = () => {
                if (control.failWrites) { transaction.error = new Error("Atomic IndexedDB transaction aborted"); transaction.onabort?.(); }
                else { indexed.set(record.name, clone(record.value)); transaction.oncomplete?.(); }
              };
              if (control.holdWrites) held.push(commit); else queueMicrotask(commit);
            });
            return operation;
          },
        }; } };
        return transaction;
      } };
      request.onsuccess?.();
    });
    return request;
  } };
  const bridge = { async invoke(command, args = {}) {
    accesses.push(["native:" + command, args.storeId ?? "flush"]);
    assert.equal(Object.hasOwn(args, "profileId"), false);
    if (command === "read_user_store") return native.has(args.storeId) ? { status: "ok", value: clone(native.get(args.storeId)) } : { status: "missing" };
    if (command === "write_user_store") {
      if (control.holdWrites) await new Promise(resolve => held.push(resolve));
      if (control.failWrites) throw new Error("Atomic native replacement failed");
      native.set(args.storeId, clone(args.value)); return { status: "saved" };
    }
    if (command === "native_flush_status") { assert.equal(args.pendingWrites, 0); return { status: "flushed", pendingWrites: 0, profileId: "lab" }; }
    throw new Error("Unexpected native bridge command: " + command);
  } };
  const adapter = () => backend === "native" ? new TauriUserStorageAdapter({ profileId: "lab", bridge }) :
    new BrowserUserStorageAdapter({ profileId: "lab", localStorage, indexedDb: backend === "indexedDB" ? indexedDb : null });
  const readValue = () => backend === "fallback" ? JSON.parse(local.get(KEY)) : clone((backend === "indexedDB" ? indexed : native).get(STORE));
  const readRaw = () => backend === "fallback" ? local.get(KEY) : JSON.stringify((backend === "indexedDB" ? indexed : native).get(STORE));
  const theoryAccess = entry => entry[1] === STORE || entry[1] === KEY;
  const writes = () => accesses.filter(entry => theoryAccess(entry) && ["local:set", "indexed:put", "native:write_user_store"].includes(entry[0])).length;
  return { backend, local, indexed, native, accesses, held, control, adapter, readValue, readRaw, writes, theoryAccess };
}

async function open(fixture) {
  const storage = fixture.adapter(); await storage.initialize([]);
  return { storage, session: await createPersistentReaderCitationSession({ profile: "lab", storage }) };
}
function send(session, type, fields) {
  const id = "command:review-runtime:" + (session.getSnapshot().working.command_log.length + 1);
  const command = { id, type, ...fields }; session.execute(command); return command;
}
async function addReviewHistory(session) {
  const initial = session.getSnapshot().working, citation = initial.citations[0], version = citation.theory_version_id;
  const expected = [{ evidence_group_id: citation.evidence_group.id, scope: capture.input.evidence_group_scope, target: citation.target, role: citation.role }];
  send(session, "create_verification_plan", { plan_id: "plan:runtime", theory_version_id: version, expected, provenance });
  const reviewAll = (planVersion, revision) => {
    const current = session.getSnapshot().working;
    const explicit = { ...provenance, version: String(revision) };
    const common = { theory_version_id: version, plan_version_id: planVersion, provenance: explicit };
    send(session, "review_citation", { ...common, citation_id: citation.id, citation_snapshot: citation, judgments: judgments() });
    const group = consolidateEvidenceGroups(current.citations.filter(entry => entry.theory_version_id === version), expected)[0];
    send(session, "review_evidence_group", { ...common, evidence_group_id: group.id, group_snapshot: group, state: "reviewed_independent",
      unit_id: "unit:runtime:john10", rationale: "Explicit synthetic review of this consolidated group." });
    send(session, "review_counterevidence", { ...common, status: "reviewed", rationale: "Explicit review of this bounded synthetic obligation." });
  };
  reviewAll("plan:runtime:v1", 1); reviewAll("plan:runtime:v1", 2);
  send(session, "revise_verification_plan", { plan_version_id: "plan:runtime:v1", expected,
    provenance: { ...provenance, version: "2", rationale: "An explicitly revised review obligation retains the prior plan." } });
  reviewAll("plan:runtime:v2", 3);
  await session.flush();
  return { version, expected };
}

export async function runTheoryVerificationPersistenceTests() {
  let passed = 0;
  const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; } };
  for (const backend of ["fallback", "indexedDB", "native"]) {
    await check(backend + ": V1 migration is one atomic complete write and later V3 startup writes nothing", async () => {
      const old = legacyFixture(), fixture = harness(backend, old), { session } = await open(fixture);
      assert.equal(fixture.writes(), 1); assert.equal(session.getSnapshot().persistence.status, "saved");
      const value = fixture.readValue(); assert.equal(value.version, 3); assert.equal(value.working_set.schema_version, 3);
      for (const field of reviewFields) assert.deepEqual(value.working_set[field], []);
      for (const [key, expected] of Object.entries(old.working_set)) if (key !== "schema_version") assert.deepEqual(value.working_set[key], expected, key);
      assert.deepEqual(value, serializeImportedTheoryWorkingSet(session.getSnapshot().working, lab));
      const raw = fixture.readRaw(), restarted = await open(fixture);
      assert.equal(fixture.writes(), 1); assert.equal(fixture.readRaw(), raw);
      assert.deepEqual(restarted.session.getSnapshot().working, session.getSnapshot().working); assert.equal(restarted.session.getSnapshot().collecting, false);
      restarted.session.undo(); await restarted.session.flush();
      assert.equal(restarted.session.getSnapshot().working.citations[0].role, "supports", "Existing pre-migration citation role undo remains executable");
    });
    await check(backend + ": review revisions plans proof and collector reset survive restart", async () => {
      const fixture = harness(backend, legacyFixture()), { session } = await open(fixture);
      session.collect(theoryId);
      const { version } = await addReviewHistory(session);
      const state = session.getSnapshot().working, before = serializeImportedTheoryWorkingSet(state, lab), proof = projectGeneratedTheoryProof(state, version, lab);
      assert.equal(state.verification_plans.length, 2);
      for (const key of ["citation_reviews", "evidence_group_reviews", "counterevidence_reviews"]) assert.equal(state[key].length, 3, key);
      assert.equal(state.review_history.length, 11); assert.equal(session.getSnapshot().collecting, true);
      assert.equal(proof.review_state.plan_version_id, "plan:runtime:v2"); assert.equal(proof.review_state.applicable_review_ids.length, 3);
      assert.equal(proof.dimensions.provenance_review_quality.inputs.citation_reviews.length, 1);
      assert.equal(proof.dimensions.evidence_independence.inputs.reviewed_independent_group_count, 1);
      assert.equal(proof.counterevidence_coverage.review.status, "reviewed");
      assert.equal(proof.maturity.mature_pvs, null); assert(proof.maturity.failed_gates.includes("calibration_provisional"));
      assert.deepEqual(fixture.readValue(), before);
      assert.equal(Object.hasOwn(before.working_set, "proof"), false); assert.equal(Object.hasOwn(before.working_set, "generated_proof"), false);
      assert.equal(Object.hasOwn(before.working_set, "mature_pvs"), false); assert.equal(Object.hasOwn(before.working_set, "collecting"), false);
      const writes = fixture.writes(), reopened = (await open(fixture)).session;
      assert.equal(fixture.writes(), writes, "Valid reviewed V3 startup must not rewrite durable state");
      assert.deepEqual(reopened.getSnapshot().working, state); assert.equal(reopened.getSnapshot().collecting, false);
      assert.deepEqual(projectGeneratedTheoryProof(reopened.getSnapshot().working, version, lab), proof);
      const replay = state.command_log.at(-1).command;
      reopened.execute(clone(replay)); await reopened.flush(); assert.equal(fixture.writes(), writes);
      assert.throws(() => reopened.execute({ ...clone(replay), rationale: "Conflicting reuse of this command ID." }), /command ID reused/i);
      assert.equal(fixture.writes(), writes); assert.deepEqual(fixture.readValue(), before);
      reopened.undo(); await reopened.flush();
      assert.equal(reopened.getSnapshot().working.citations[0].role, "supports");
      assert.deepEqual(reopened.getSnapshot().working.review_history, state.review_history, "Citation Undo never consumes durable review history");
      assert.equal(projectGeneratedTheoryProof(reopened.getSnapshot().working, version, lab).dimensions.provenance_review_quality.inputs.citation_reviews.length, 0);
    });
    await check(backend + ": corrupt foreign future and illegal extended V1 values remain unmodified", async () => {
      for (const change of [value => { value.version = 4; }, value => { value.kind = "foreign"; }, value => { value.profile = "stable"; },
        value => { value.working_set.citation_reviews = []; }, value => { value.working_set.command_log[0].command.statement += " forged"; },
        value => { value.working_set.citation_history[0].after.quoted_snapshot += " forged"; }]) {
        const old = clone(legacyFixture()); change(old); const fixture = harness(backend, old), raw = fixture.readRaw();
        const { session } = await open(fixture);
        assert.equal(session.getSnapshot().persistence.status, "blocked"); assert.equal(fixture.readRaw(), raw); assert.equal(fixture.writes(), 0);
        session.role("parallel"); await assert.rejects(session.flush(), /preserved/);
        assert.equal(fixture.readRaw(), raw); assert.equal(fixture.writes(), 0);
        const restarted = (await open(fixture)).session;
        assert.equal(restarted.getSnapshot().persistence.status, "blocked"); assert.equal(fixture.readRaw(), raw); assert.equal(fixture.writes(), 0);
      }
    });
    await check(backend + ": failed atomic V1 replacement retains original bytes with truthful error", async () => {
      const old = legacyFixture(), fixture = harness(backend, old), raw = fixture.readRaw(); fixture.control.failWrites = true;
      const { session } = await open(fixture);
      assert.equal(session.getSnapshot().working.schema_version, 3); assert.equal(session.getSnapshot().persistence.status, "error");
      assert.equal(fixture.readRaw(), raw); assert.equal(fixture.writes(), 1); await assert.rejects(session.flush(), /replacement|aborted|persist/i);
      fixture.control.failWrites = false;
      const reopened = (await open(fixture)).session;
      assert.equal(reopened.getSnapshot().persistence.status, "saved"); assert.deepEqual(reopened.getSnapshot().working, session.getSnapshot().working);
      assert.equal(fixture.readValue().version, 3); assert.equal(fixture.writes(), 2);
    });
    await check(backend + ": portable V3 initialization export merge replace never touch nonempty review authority", async () => {
      const fixture = harness(backend, legacyFixture()), { session } = await open(fixture); await addReviewHistory(session);
      const expected = fixture.readRaw(), adapter = fixture.adapter(); adapter.preserveCorrupt(STORE); fixture.accesses.length = 0;
      const state = { translationId: "bsb" }; await initStores(state, adapter);
      assert.deepEqual(fixture.accesses.filter(fixture.theoryAccess), [], "Portable startup cannot even read the review store");
      const exported = createUserDataExport(state), compact = compactUserDataBackup(exported);
      assert.equal(exported.kind, "bibleapp:user-data"); assert.equal(exported.version, 3);
      assert.deepEqual(Object.keys(exported.stores).sort(), ["assertions", "packages", "polls", "tags", "workspace"]);
      assert.equal(JSON.stringify(exported).includes("theoryWorkingSet"), false);
      assert.equal(JSON.stringify(exported).includes("citation_reviews"), false);
      for (const mode of ["merge", "replace"]) {
        fixture.accesses.length = 0; adapter.beginRecovery(); assert.equal(adapter.recoveryStores.has(STORE), false);
        importUserData(state, compact, mode); await adapter.flush();
        assert.deepEqual(fixture.accesses.filter(fixture.theoryAccess), [], mode + " must not read/write/remove review authority");
        assert.equal(fixture.readRaw(), expected);
        const injected = clone(compact); injected.stores.theoryWorkingSet = { unwanted_replacement: true };
        fixture.accesses.length = 0;
        try { importUserData(state, injected, mode); } catch (error) { assert(error instanceof Error); }
        await adapter.flush(); assert.deepEqual(fixture.accesses.filter(fixture.theoryAccess), []);
        assert.equal(fixture.readRaw(), expected, "An unexpected portable store field grants no authority to replace reviews");
      }
    });
  }
  await check("IndexedDB V1 fallback migration commits V3 once without an intermediate V1 write", async () => {
    const old = legacyFixture(), fixture = harness("indexedDB", old, { fallbackSeed: true });
    const { session } = await open(fixture);
    assert.equal(session.getSnapshot().persistence.status, "saved"); assert.equal(fixture.writes(), 1);
    assert.equal(fixture.indexed.get(STORE).version, 3); assert.equal(fixture.local.has(KEY), false);
    assert.equal(fixture.accesses.some(([method, key]) => method === "local:set" && key === KEY), false);
    assert.deepEqual(fixture.indexed.get(STORE).working_set, rehydrateImportedTheoryWorkingSet(old, lab));
  });
  for (const backend of ["indexedDB", "native"]) {
    await check(backend + ": migration startup waits for durable replacement rather than request success", async () => {
      const old = legacyFixture(), fixture = harness(backend, old), raw = fixture.readRaw(); fixture.control.holdWrites = true;
      let finished = false; const pending = open(fixture).then(value => { finished = true; return value; });
      try {
        await tick(); assert.equal(fixture.held.length, 1); assert.equal(finished, false); assert.equal(fixture.readRaw(), raw);
        fixture.held.shift()(); const { session } = await pending;
        assert.equal(finished, true); assert.equal(session.getSnapshot().persistence.status, "saved"); assert.equal(fixture.readValue().version, 3);
      } finally { fixture.control.holdWrites = false; for (const release of fixture.held.splice(0)) release(); await pending; }
    });
  }
  await check("failed V1 fallback cleanup preserves complete V3 and original V1 copies until explicit recovery", async () => {
    const old = legacyFixture(), fixture = harness("indexedDB", old, { fallbackSeed: true }), oldRaw = fixture.local.get(KEY);
    fixture.control.failRemoves = true;
    const { session } = await open(fixture);
    assert.equal(session.getSnapshot().persistence.status, "error"); assert.equal(fixture.local.get(KEY), oldRaw);
    const migrated = clone(fixture.indexed.get(STORE)); assert.equal(migrated.version, 3);
    assert.deepEqual(migrated.working_set, rehydrateImportedTheoryWorkingSet(old, lab));
    const writes = fixture.writes(); session.role("parallel"); await assert.rejects(session.flush(), /preserved/i);
    assert.equal(fixture.writes(), writes); assert.deepEqual(fixture.indexed.get(STORE), migrated); assert.equal(fixture.local.get(KEY), oldRaw);
    const blocked = (await open(fixture)).session;
    assert.equal(blocked.getSnapshot().persistence.status, "blocked"); assert.equal(fixture.writes(), writes);
    fixture.control.failRemoves = false; await blocked.recover();
    assert.equal(blocked.getSnapshot().persistence.status, "saved"); assert.equal(fixture.local.has(KEY), false);
    assert.equal(fixture.indexed.get(STORE).version, 3); assert.equal(fixture.indexed.get(STORE).working_set.citations.length, 0);
  });
  await check("native close flush includes every accepted review mutation", async () => {
    const fixture = harness("native", legacyFixture()), { storage, session } = await open(fixture);
    const state = session.getSnapshot().working, citation = state.citations[0], version = citation.theory_version_id;
    const expected = [{ evidence_group_id: citation.evidence_group.id, scope: capture.input.evidence_group_scope, target: citation.target, role: citation.role }];
    fixture.control.holdWrites = true;
    send(session, "create_verification_plan", { plan_id: "plan:close", theory_version_id: version, expected, provenance });
    send(session, "review_citation", { theory_version_id: version, plan_version_id: "plan:close:v1", citation_id: citation.id,
      citation_snapshot: citation, judgments: judgments(), provenance });
    let closed = false; const pending = storage.flush().then(() => { closed = true; });
    try {
      await tick(); assert.equal(closed, false); assert.equal(fixture.held.length, 1);
      assert.equal(fixture.readValue().working_set.verification_plans.length, 0);
      fixture.held.shift()(); await tick(); assert.equal(closed, false); assert.equal(fixture.held.length, 1);
      assert.equal(fixture.readValue().working_set.verification_plans.length, 1); assert.equal(fixture.readValue().working_set.citation_reviews.length, 0);
      fixture.held.shift()(); await pending; assert.equal(closed, true);
      assert.deepEqual(fixture.readValue(), serializeImportedTheoryWorkingSet(session.getSnapshot().working, lab));
      assert.equal(fixture.readValue().working_set.citation_reviews.length, 1);
    } finally { fixture.control.holdWrites = false; for (const release of fixture.held.splice(0)) release(); await pending; await session.flush(); }
  });
  await check("Stable refuses review state before payload storage access and identities stay unchanged", async () => {
    const fixture = harness("fallback", legacyFixture()), { session } = await open(fixture); await addReviewHistory(session);
    const expected = fixture.readRaw(); let accesses = 0;
    const storage = new Proxy({}, { get() { accesses++; throw new Error("Stable inspected Lab storage"); } });
    await assert.rejects(createPersistentReaderCitationSession({ profile: "stable", storage }), /Lab/); assert.equal(accesses, 0);
    const browser = new BrowserUserStorageAdapter({ profileId: "stable", localStorage: { getItem() { accesses++; }, setItem() { accesses++; } } });
    await assert.rejects(browser.readStrict(STORE), /Lab/); assert.throws(() => browser.save(STORE, fixture.readValue()), /Lab/);
    const native = new TauriUserStorageAdapter({ profileId: "stable", bridge: { async invoke() { accesses++; } } });
    await assert.rejects(native.readStrict(STORE), /Lab/); assert.throws(() => native.save(STORE, fixture.readValue()), /Lab/);
    assert.equal(accesses, 0); assert.equal(fixture.readRaw(), expected);
    assert.equal(Object.hasOwn(STORAGE_KEYS, STORE), false); assert.equal(Object.hasOwn(STABLE_STORAGE_IDENTITIES.localStorageKeys, STORE), false);
    assert.equal(LAB_STORAGE_IDENTITIES.localStorageKeys[STORE], KEY);
  });
  return { passed, failed: 0, scope: "Slice E second gate V1 migration, atomic runtime persistence, restored reviews and frozen portable V3; native command harness only" };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(await runTheoryVerificationPersistenceTests());
