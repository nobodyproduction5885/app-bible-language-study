import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createPersistentReaderCitationSession } from "../app/src/reader-citation-persistence.js";
import { createReaderCitationSession, prepareReaderCitation, READER_THEORY_FIXTURE } from "../app/src/reader-citation-session.js";
import { serializeImportedTheoryWorkingSet, migrateReviewedTheoryWorkingSet } from "../app/src/theory-import-persistence.js";
import { serializeTheoryWorkingSet } from "../app/src/theory-persistence.js";
import { upgradeTheoryWorkingSet } from "../app/src/theory-working-set.js";
import { createVerseTarget } from "../app/src/semantic-targets.js";
import { BrowserUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { TauriUserStorageAdapter } from "../app/src/platform/tauri-user-storage.js";
import { STABLE_STORAGE_IDENTITIES } from "../app/src/platform/storage-identities.js";
import { runTheoryPortableExclusionTests } from "./theory-portable-exclusion.mjs";

const STORE = "theoryWorkingSet", KEY = "bibleapp:lab:theory-working-set:v1";
const THEORY_A = READER_THEORY_FIXTURE.theories[0].id;
const read = filename => JSON.parse(readFileSync(new URL("../" + filename, import.meta.url), "utf8"));
const john = read("app/data/verses/bsb/john.json"), manifest = read("app/data/package-manifest.json");
const capture = verse => prepareReaderCitation({ target: createVerseTarget("john:10:" + verse, "bsb"),
  quote: john.chapters[10][verse], verseBook: john, packageManifest: manifest });
const fixture = () => serializeImportedTheoryWorkingSet(migrateReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(createReaderCitationSession("lab").getSnapshot().working, { profile: "lab" }), { profile: "lab" }), { profile: "lab" });
const turn = () => new Promise(resolve => setImmediate(resolve));

function localHarness(seed = {}) {
  const values = new Map(Object.entries(seed)), accesses = [];
  const control = { failWrites: false, failReads: false, failRemoves: false };
  return { values, accesses, control, storage: {
    getItem(key) { accesses.push(["get", key]); if (control.failReads) throw new Error("Storage read denied"); return values.get(key) ?? null; },
    setItem(key, value) { accesses.push(["set", key]); if (control.failWrites) throw new Error("Storage quota exceeded"); values.set(key, String(value)); },
    removeItem(key) { accesses.push(["remove", key]); if (control.failRemoves) throw new Error("Storage cleanup denied"); values.delete(key); },
  } };
}

// This harness models request success separately from transaction completion.
// Values are committed only at transaction completion, as real IndexedDB does.
function indexedHarness(seed = {}) {
  const values = new Map(Object.entries(seed).map(([name, value]) => [name, structuredClone(value)]));
  const accesses = [], held = [];
  const control = { failReads: false, failWrites: false, holdWrites: false, failNames: new Set() };
  const database = {
    objectStoreNames: { contains: name => name === "user_stores" }, close() {},
    transaction(name, mode) {
      assert.equal(name, "user_stores");
      const transaction = { error: null, objectStore() { return {
        get(key) {
          accesses.push(["get", key]);
          const request = {};
          queueMicrotask(() => {
            request.result = values.has(key) ? { name: key, value: structuredClone(values.get(key)) } : undefined;
            request.onsuccess?.();
            queueMicrotask(() => {
              if (control.failReads) { transaction.error = new Error("Read transaction aborted after request success"); transaction.onabort?.(); }
              else transaction.oncomplete?.();
            });
          });
          return request;
        },
        put(record) {
          assert.equal(mode, "readwrite"); accesses.push(["put", record.name]);
          const request = {};
          queueMicrotask(() => {
            request.result = record.name; request.onsuccess?.();
            const commit = () => {
              if (control.failWrites || control.failNames.has(record.name)) {
                transaction.error = new Error("Write transaction aborted after request success"); transaction.onabort?.();
              } else { values.set(record.name, structuredClone(record.value)); transaction.oncomplete?.(); }
            };
            if (control.holdWrites) held.push(commit); else queueMicrotask(commit);
          });
          return request;
        },
      }; } };
      return transaction;
    },
  };
  return { values, accesses, control, held, database, indexedDb: { open(name, version) {
    assert.equal(name, "bibleapp-lab"); assert.equal(version, 2); accesses.push(["open", name]);
    const request = {}; queueMicrotask(() => { request.result = database; request.onsuccess?.(); }); return request;
  } } };
}

async function browserAdapter(local, indexed = null, options = {}) {
  const adapter = new BrowserUserStorageAdapter({ profileId: "lab", localStorage: local.storage, indexedDb: indexed?.indexedDb, ...options });
  await adapter.initialize([]);
  return adapter;
}

function nativeHarness(seed = null, profileId = "lab") {
  const values = new Map(seed === null ? [] : [[STORE, structuredClone(seed)]]), calls = [], held = [];
  const control = { corrupt: false, failWrites: false, holdWrites: false, failNames: new Set() };
  const adapter = new TauriUserStorageAdapter({ profileId, bridge: { async invoke(command, args = {}) {
    calls.push({ command, args: structuredClone(args) });
    assert.equal(Object.hasOwn(args, "profileId"), false, "Frontend cannot choose a native profile");
    if (command === "read_user_store") {
      if (control.corrupt) return { status: "corrupt" };
      return values.has(args.storeId) ? { status: "ok", value: structuredClone(values.get(args.storeId)) } : { status: "missing" };
    }
    if (command === "write_user_store") {
      if (control.holdWrites) await new Promise(resolve => held.push(resolve));
      if (control.failWrites || control.failNames.has(args.storeId)) throw new Error("Native replace failed");
      if (control.corrupt && !args.recoverCorrupt) throw new Error("Preserved corrupt authority requires explicit recovery");
      values.set(args.storeId, structuredClone(args.value)); control.corrupt = false; return { status: "saved" };
    }
    if (command === "native_flush_status") {
      if (args.pendingWrites !== 0) throw new Error("Native persistence still has pending writes.");
      return { status: "flushed", pendingWrites: args.pendingWrites, profileId };
    }
    throw new Error("Unexpected native command: " + command);
  } } });
  return { adapter, values, calls, control, held };
}

export async function runTheoryPersistenceServiceTests() {
  let passed = 0;
  async function check(name, fn) {
    try { await fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; }
  }
  await check("Stable is rejected before consulting storage or performing I/O", async () => {
    let inspected = 0;
    const storage = new Proxy({}, { get() { inspected++; throw new Error("Storage consulted"); } });
    for (const profile of ["stable", "Lab", undefined]) await assert.rejects(createPersistentReaderCitationSession({ profile, storage }), /Lab/);
    assert.equal(inspected, 0);
    const local = localHarness(), stable = new BrowserUserStorageAdapter({ profileId: "stable", localStorage: local.storage });
    await assert.rejects(stable.readStrict(STORE), /Lab/);
    assert.throws(() => stable.save(STORE, fixture()), /Lab/);
    await assert.rejects(stable.initialize([{ name: "tags", fallback: {} }, { name: STORE, fallback: {} }]), /Lab/);
    assert.deepEqual(local.accesses, []);
    const wrongIdentity = new BrowserUserStorageAdapter({ profileId: "lab", identities: STABLE_STORAGE_IDENTITIES, localStorage: local.storage });
    await assert.rejects(wrongIdentity.readStrict(STORE), /Lab/); assert.deepEqual(local.accesses, []);
    const native = nativeHarness(null, "stable");
    await assert.rejects(native.adapter.readStrict(STORE), /Lab/);
    assert.throws(() => native.adapter.save(STORE, fixture()), /Lab/);
    await assert.rejects(native.adapter.initialize([{ name: "tags", fallback: {} }, { name: STORE, fallback: {} }]), /Lab/);
    assert.deepEqual(native.calls, []);
  });
  await check("missing authority bootstraps once and deterministic mutations survive fallback restart", async () => {
    const local = localHarness(), adapter = await browserAdapter(local);
    const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
    assert.equal(session.getSnapshot().persistence.status, "saved");
    assert.deepEqual(JSON.parse(local.values.get(KEY)), fixture());
    assert.equal(local.accesses.filter(([action, key]) => action === "set" && key === KEY).length, 1);
    session.collect(THEORY_A); session.role("challenges"); session.add(capture(27)); await session.flush();
    const before = session.getSnapshot(), stored = JSON.parse(local.values.get(KEY));
    assert.equal(before.collecting, true); assert.equal(Object.hasOwn(stored, "collecting"), false);
    assert.equal(Object.hasOwn(stored.working_set, "collecting"), false);
    const writes = local.accesses.filter(([action, key]) => action === "set" && key === KEY).length;
    const reopened = await createPersistentReaderCitationSession({ profile: "lab", storage: await browserAdapter(local) });
    assert.deepEqual(reopened.getSnapshot().working, before.working); assert.equal(reopened.getSnapshot().collecting, false);
    assert.equal(local.accesses.filter(([action, key]) => action === "set" && key === KEY).length, writes, "Valid load must not rewrite authority");
    reopened.undo(); await reopened.flush();
    assert.equal(reopened.getSnapshot().working.citations.length, 0);
    assert.equal(reopened.getSnapshot().working.command_log.at(-1).command.id,
      "command:reader-citation:" + (before.working.command_log.length + 1));
    assert.equal(reopened.getSnapshot().working.citation_history.at(-1).undo_of, before.working.citation_history.at(-1).command_id);
  });
  await check("identical command replay and collector-only Done cause no writes", async () => {
    const local = localHarness(), session = await createPersistentReaderCitationSession({ profile: "lab", storage: await browserAdapter(local) });
    session.collect(THEORY_A); session.add(capture(27)); await session.flush();
    const before = session.getSnapshot().working, bytes = local.values.get(KEY);
    const command = before.command_log.at(-1).command, count = local.accesses.length;
    session.execute(structuredClone(command)); session.done(); session.done(); await session.flush();
    assert.equal(session.getSnapshot().working, before); assert.equal(session.getSnapshot().collecting, false);
    assert.equal(local.values.get(KEY), bytes); assert.equal(local.accesses.length, count);
    const duplicate = session.add(capture(27), THEORY_A); await session.flush();
    assert.equal(duplicate.outcome, "duplicate_citation"); assert.equal(session.getSnapshot().working.citations.length, 1);
    assert.equal(JSON.parse(local.values.get(KEY)).working_set.command_log.at(-1).outcome, "duplicate_citation",
      "A new accepted duplicate command remains durable history; only identical-state replay avoids writing");
  });
  await check("malformed and falsy fallback values stay preserved until explicit recovery", async () => {
    for (const raw of ["", " ", "{broken", "null", "false", "0", '""', "[]"]) {
      const local = localHarness({ [KEY]: raw }), adapter = await browserAdapter(local);
      const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
      assert.equal(session.getSnapshot().persistence.status, "blocked", JSON.stringify(raw));
      assert.match(session.getSnapshot().persistence.diagnostic, /preserved/);
      session.add(capture(27), THEORY_A); assert.equal(session.getSnapshot().working.citations.length, 1);
      await assert.rejects(session.flush(), /preserved/);
      assert.equal(local.values.get(KEY), raw); assert.equal(local.accesses.some(([action]) => action === "set"), false);
      await session.recover(); assert.equal(session.getSnapshot().persistence.status, "saved");
      assert.deepEqual(JSON.parse(local.values.get(KEY)), fixture());
    }
  });
  await check("foreign and future envelopes are quarantined without partial hydration", async () => {
    for (const mutation of [{ kind: "foreign" }, { version: 4 }, { profile: "stable" }]) {
      const raw = JSON.stringify({ ...fixture(), ...mutation }), local = localHarness({ [KEY]: raw });
      const session = await createPersistentReaderCitationSession({ profile: "lab", storage: await browserAdapter(local) });
      assert.equal(session.getSnapshot().persistence.status, "blocked"); assert.deepEqual(session.getSnapshot().working, migrateReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(createReaderCitationSession("lab").getSnapshot().working, { profile: "lab" }), { profile: "lab" }));
      assert.equal(local.values.get(KEY), raw);
    }
  });
  await check("strict IndexedDB values distinguish missing from falsy and wait for a completed read", async () => {
    for (const value of [null, false, 0, ""]) {
      const indexed = indexedHarness({ [STORE]: value }), local = localHarness();
      const adapter = await browserAdapter(local, indexed), result = await adapter.readStrict(STORE);
      assert.equal(result.status, "ok"); assert.equal(result.value, value);
      const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
      assert.equal(session.getSnapshot().persistence.status, "blocked"); assert.equal(indexed.values.get(STORE), value);
      assert.equal(indexed.accesses.some(([action]) => action === "put"), false);
    }
    const indexed = indexedHarness({ [STORE]: fixture() }); indexed.control.failReads = true;
    await assert.rejects((await browserAdapter(localHarness(), indexed)).readStrict(STORE), /aborted/);
  });
  await check("valid fallback migrates as one value while conflicting authorities fail closed", async () => {
    const existing = fixture(), local = localHarness({ [KEY]: JSON.stringify(existing) }), indexed = indexedHarness();
    const session = await createPersistentReaderCitationSession({ profile: "lab", storage: await browserAdapter(local, indexed) });
    assert.equal(session.getSnapshot().persistence.status, "saved"); assert.deepEqual(indexed.values.get(STORE), existing);
    assert.equal(local.values.has(KEY), false); assert.equal(indexed.accesses.filter(([method]) => method === "put").length, 1);
    const corruptLocal = localHarness({ [KEY]: "{keep malformed" }), authoritative = indexedHarness({ [STORE]: existing });
    const blocked = await createPersistentReaderCitationSession({ profile: "lab", storage: await browserAdapter(corruptLocal, authoritative) });
    assert.equal(blocked.getSnapshot().persistence.status, "blocked"); assert.equal(corruptLocal.values.get(KEY), "{keep malformed");
    assert.deepEqual(authoritative.values.get(STORE), existing); assert.equal(authoritative.accesses.some(([method]) => method === "put"), false);
    await blocked.recover(); assert.deepEqual(authoritative.values.get(STORE), fixture()); assert.equal(corruptLocal.values.has(KEY), false);
  });
  await check("flush waits for atomic IndexedDB commit and aborted writes never use fallback", async () => {
    const original = fixture(), local = localHarness(), indexed = indexedHarness({ [STORE]: original });
    const adapter = await browserAdapter(local, indexed); await adapter.readStrict(STORE);
    indexed.control.holdWrites = true;
    let finished = false;
    const save = adapter.save(STORE, original).then(() => { finished = true; });
    await turn(); assert.equal(indexed.held.length, 1); assert.equal(finished, false, "Request success is not transaction durability");
    let flushed = false; const flush = adapter.flush().then(() => { flushed = true; });
    await turn(); assert.equal(flushed, false);
    indexed.held.shift()(); await save; await flush; assert.equal(finished, true); assert.equal(flushed, true);
    indexed.control.holdWrites = false; indexed.control.failWrites = true;
    const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
    session.add(capture(27), THEORY_A); await assert.rejects(session.flush(), /aborted/);
    assert.equal(session.getSnapshot().persistence.status, "error"); assert.equal(session.getSnapshot().working.citations.length, 1);
    assert.deepEqual(indexed.values.get(STORE), original); assert.equal(local.values.has(KEY), false);
    assert.equal(local.accesses.some(([action, key]) => action === "set" && key === KEY), false);
  });
  await check("ordinary portable-store fallback cannot redirect established theory authority", async () => {
    const local = localHarness(), indexed = indexedHarness({ [STORE]: fixture() });
    const adapter = await browserAdapter(local, indexed), session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
    indexed.control.failNames.add("tags"); adapter.save("tags", { version: 1, records: {} });
    await turn(); assert.equal(adapter.backend, "localStorage", "Ordinary store failure reached its existing fallback behavior");
    session.role("challenges"); await session.flush();
    assert.equal(indexed.values.get(STORE).working_set.active_role, "challenges");
    assert.equal(local.values.has(KEY), false, "An ordinary store failure must not split theory authority across backends");
  });
  await check("native adapter round trip, corruption recovery and failed atomic replace stay profile-bound", async () => {
    const native = nativeHarness(), session = await createPersistentReaderCitationSession({ profile: "lab", storage: native.adapter });
    assert.deepEqual(native.values.get(STORE), fixture());
    session.add(capture(27), THEORY_A); await session.flush();
    const saved = structuredClone(native.values.get(STORE));
    const reopened = await createPersistentReaderCitationSession({ profile: "lab", storage: nativeHarness(saved).adapter });
    assert.deepEqual(reopened.getSnapshot().working, session.getSnapshot().working);
    native.control.failWrites = true; session.change(session.getSnapshot().working.citations[0].id, "challenges");
    await assert.rejects(session.flush(), /replace failed/); assert.deepEqual(native.values.get(STORE), saved);
    assert.equal(session.getSnapshot().persistence.status, "error");
    const corrupt = nativeHarness(saved); corrupt.control.corrupt = true;
    const blocked = await createPersistentReaderCitationSession({ profile: "lab", storage: corrupt.adapter });
    blocked.role("contextualizes"); await assert.rejects(blocked.flush(), /preserved/);
    assert.deepEqual(corrupt.values.get(STORE), saved); assert.equal(corrupt.calls.some(call => call.command === "write_user_store"), false);
    await blocked.recover(); assert.deepEqual(corrupt.values.get(STORE), fixture());
    const recovery = corrupt.calls.find(call => call.command === "write_user_store"); assert.equal(recovery.args.recoverCorrupt, true);
    assert(corrupt.calls.every(call => !Object.hasOwn(call.args, "profileId")));
  });
  await check("native close flush waits for both accepted mutations while native writes are delayed", async () => {
    const native = nativeHarness(), session = await createPersistentReaderCitationSession({ profile: "lab", storage: native.adapter });
    native.control.holdWrites = true;
    session.role("challenges");
    session.role("contextualizes");
    // TauriRuntimeService calls the adapter flush when closing the window.
    // Do not await session.flush() first: that would conceal the original race.
    let closeFlushed = false, closeError = null;
    const closeFlush = native.adapter.flush().then(() => { closeFlushed = true; }, error => { closeError = error; });
    try {
      await turn();
      assert.equal(native.held.length, 1, "The first native write is held before atomic replacement");
      assert.equal(closeFlushed, false);
      assert.equal(native.values.get(STORE).working_set.active_role, "supports");
      native.held.shift()();
      await turn();
      assert.equal(native.held.length, 1, "The second accepted mutation reaches the serialized native writer");
      assert.equal(native.values.get(STORE).working_set.active_role, "challenges");
      assert.equal(session.getSnapshot().working.active_role, "contextualizes");
      assert.equal(closeFlushed, false, "Close must not finish after only the first accepted mutation becomes durable");
      assert.equal(closeError, null, "A pending second write must be awaited rather than reported as a flush failure");
      assert.equal(native.calls.some(call => call.command === "native_flush_status"), false,
        "The adapter must not claim native flush completion while the latest accepted theory write is held");
      native.held.shift()();
      await closeFlush;
      assert.equal(closeError, null);
      assert.equal(closeFlushed, true);
      assert.equal(native.values.get(STORE).working_set.active_role, "contextualizes");
      assert.deepEqual(native.values.get(STORE), serializeImportedTheoryWorkingSet(session.getSnapshot().working, { profile: "lab" }),
        "Native close must preserve the complete latest accepted working set");
      assert.deepEqual(native.calls.filter(call => call.command === "native_flush_status").map(call => call.args.pendingWrites), [0]);
    } finally {
      native.control.holdWrites = false;
      for (const release of native.held.splice(0)) release();
      await closeFlush;
      await session.flush();
    }
  });
  await check("concurrent recovery requests share one reset and mutations cannot race queued durability", async () => {
    const local = localHarness(), indexed = indexedHarness({ [STORE]: fixture() });
    const adapter = await browserAdapter(local, indexed);
    const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
    const observations = [];
    session.subscribe(value => observations.push(value.persistence.recovering));
    indexed.control.holdWrites = true;
    session.add(capture(27), THEORY_A); await turn();
    assert.equal(indexed.held.length, 1);
    const before = session.getSnapshot().working;
    const first = session.recover(), second = session.recover();
    assert.equal(first, second, "Repeated Reset invocation must await the same recovery operation");
    assert.equal(session.getSnapshot().persistence.recovering, true);
    for (const attempt of [() => session.role("challenges"), () => session.done(), () => session.collect(THEORY_A),
      () => session.add(capture(28), THEORY_A), () => session.undo(), () => session.change("citation:any", "supports"),
      () => session.execute({ id: "command:race", type: "set_active_role", role: "contextualizes" })]) {
      assert.throws(attempt, /recovery/);
    }
    assert.equal(session.getSnapshot().working, before, "Blocked gestures must not alter the pending working set");
    assert.equal(indexed.held.length, 1, "Reset waits for the previous accepted write");
    indexed.held.shift()(); await turn();
    assert.equal(indexed.held.length, 1, "Exactly one clean-fixture replacement is queued");
    assert.equal(session.getSnapshot().persistence.recovering, true);
    assert.throws(() => session.role("challenges"), /recovery/);
    indexed.held.shift()(); await first; await second;
    assert.deepEqual(indexed.values.get(STORE), fixture());
    assert.equal(indexed.accesses.filter(([action]) => action === "put").length, 2,
      "One old accepted write plus one explicit recovery write, with no second reset");
    assert.equal(session.getSnapshot().persistence.recovering, false);
    assert.equal(session.getSnapshot().persistence.status, "saved");
    assert(observations.includes(true)); assert.equal(observations.at(-1), false);
    session.role("challenges"); await turn(); indexed.held.shift()(); await session.flush();
    assert.equal(indexed.values.get(STORE).working_set.active_role, "challenges", "Mutations resume only after durable recovery");
  });
  await check("unrelated native failures remain visible without mislabeling durable theory writes", async () => {
    const native = nativeHarness(), session = await createPersistentReaderCitationSession({ profile: "lab", storage: native.adapter });
    native.control.failNames.add("tags");
    await assert.rejects(native.adapter.save("tags", { version: 1, records: {} }), /replace failed/);
    await assert.rejects(native.adapter.flush(), /tags:.*replace failed/);
    session.role("challenges"); await session.flush();
    assert.equal(session.getSnapshot().persistence.status, "saved"); assert.equal(session.getSnapshot().persistence.diagnostic, null);
    assert.equal(native.values.get(STORE).working_set.active_role, "challenges");
    assert.deepEqual(native.adapter.status().unresolvedWriteStores, ["tags"], "Theory success must not erase the unrelated failure");
    await assert.rejects(native.adapter.flush(), /tags:.*replace failed/);
    assert.equal(session.getSnapshot().persistence.status, "saved", "Only the theory write acknowledgment controls its own status");
  });
  await check("failed initial IndexedDB read pins recovery before unrelated fallback can redirect it", async () => {
    const prior = createReaderCitationSession("lab"); prior.role("contextualizes");
    const original = serializeTheoryWorkingSet(prior.getSnapshot().working, { profile: "lab" });
    const local = localHarness(), indexed = indexedHarness({ [STORE]: original });
    indexed.control.failReads = true;
    const adapter = await browserAdapter(local, indexed);
    const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
    assert.equal(session.getSnapshot().persistence.status, "blocked");
    assert.equal(session.getSnapshot().working.active_role, "supports", "An aborted read must not partially hydrate its result");
    indexed.control.failNames.add("tags"); adapter.save("tags", { version: 1, records: {} });
    await turn(); assert.equal(adapter.backend, "localStorage");
    const reads = indexed.accesses.filter(([action, key]) => action === "get" && key === STORE).length;
    await assert.rejects(session.recover(), /aborted/);
    assert.equal(indexed.accesses.filter(([action, key]) => action === "get" && key === STORE).length, reads + 1,
      "Explicit recovery must retry the original failed IndexedDB authority");
    assert.equal(session.getSnapshot().persistence.status, "blocked");
    assert.deepEqual(indexed.values.get(STORE), original);
    assert.equal(indexed.accesses.some(([action, key]) => action === "put" && key === STORE), false);
    assert.equal(local.values.has(KEY), false);
    assert.equal(local.accesses.some(([action, key]) => action === "set" && key === KEY), false);
    indexed.control.failReads = false;
    await session.recover();
    assert.equal(session.getSnapshot().persistence.status, "saved");
    assert.deepEqual(indexed.values.get(STORE), fixture(), "Explicit reset replaces only the original IndexedDB authority");
    assert.equal(local.values.has(KEY), false);
    assert.equal(local.accesses.some(([action, key]) => action === "set" && key === KEY), false);
  });
  await check("failed fallback cleanup after IndexedDB migration preserves both copies until explicit recovery", async () => {
    const prior = createReaderCitationSession("lab"); prior.role("contextualizes");
    const original = serializeTheoryWorkingSet(prior.getSnapshot().working, { profile: "lab" });
    const raw = JSON.stringify(original), local = localHarness({ [KEY]: raw }), indexed = indexedHarness();
    const migrated = serializeImportedTheoryWorkingSet(migrateReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(prior.getSnapshot().working, { profile: "lab" }), { profile: "lab" }), { profile: "lab" });
    local.control.failRemoves = true;
    const adapter = await browserAdapter(local, indexed);
    const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
    assert.equal(session.getSnapshot().persistence.status, "error", "A committed migration with failed cleanup cannot report complete success");
    assert(session.getSnapshot().persistence.diagnostic);
    assert(adapter.status().blockedStores.includes(STORE));
    assert.deepEqual(indexed.values.get(STORE), migrated, "The complete V3 migration value did commit atomically");
    assert.equal(local.values.get(KEY), raw, "The old fallback remains exactly preserved");
    const writes = indexed.accesses.filter(([action, key]) => action === "put" && key === STORE).length;
    session.role("challenges"); await assert.rejects(session.flush(), /preserved/i);
    assert.equal(session.getSnapshot().working.active_role, "challenges", "Safe in-memory use remains available");
    assert.equal(indexed.accesses.filter(([action, key]) => action === "put" && key === STORE).length, writes,
      "Later accepted mutations cannot overwrite either ambiguous stored copy");
    assert.deepEqual(indexed.values.get(STORE), migrated); assert.equal(local.values.get(KEY), raw);
    local.control.failRemoves = false;
    await session.recover();
    assert.equal(session.getSnapshot().persistence.status, "saved"); assert.equal(session.getSnapshot().persistence.diagnostic, null);
    assert.equal(adapter.status().blockedStores.includes(STORE), false);
    assert.deepEqual(indexed.values.get(STORE), fixture()); assert.equal(local.values.has(KEY), false);
    const reopened = await createPersistentReaderCitationSession({ profile: "lab", storage: await browserAdapter(local, indexed) });
    assert.equal(reopened.getSnapshot().persistence.status, "saved");
    assert.deepEqual(reopened.getSnapshot().working, migrateReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(createReaderCitationSession("lab").getSnapshot().working, { profile: "lab" }), { profile: "lab" }));
  });
  return { passed, failed: 0, scope: "Slice D persistent session and platform adapters; native command harness is not installed acceptance" };
}

await runTheoryPortableExclusionTests(fixture());
console.log(JSON.stringify(await runTheoryPersistenceServiceTests(), null, 2));
