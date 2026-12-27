import assert from "node:assert/strict";
import { pathToFileURL } from "node:url";
import { BrowserUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { TauriUserStorageAdapter } from "../app/src/platform/tauri-user-storage.js";

const tick = () => new Promise(resolve => setImmediate(resolve));
function browser({ indexed = false, initial = {} } = {}) {
  const local = new Map(), durable = new Map(Object.entries(initial)), held = [], requests = [], accesses = [];
  const control = { localFailure: false, hold: true, abort: false };
  const localStorage = {
    getItem(key) { accesses.push(["get", key]); return local.get(key) ?? null; },
    setItem(key, value) { accesses.push(["set", key]); if (control.localFailure) throw new Error("Synthetic fallback quota failure"); local.set(key, value); },
    removeItem(key) { accesses.push(["remove", key]); local.delete(key); },
  };
  const database = { transaction(name, mode) {
    assert.equal(name, "user_stores"); assert.equal(mode, "readwrite");
    const transaction = { error: null, objectStore() { return { put(record) {
      const request = {}; requests.push(record.name);
      queueMicrotask(() => {
        request.onsuccess?.();
        const complete = () => {
          if (control.abort) { transaction.error = new Error("Synthetic transaction abort after request success"); transaction.onabort?.(); }
          else { durable.set(record.name, structuredClone(record.value)); transaction.oncomplete?.(); }
        };
        if (control.hold) held.push(complete); else queueMicrotask(complete);
      });
      return request;
    } }; } };
    return transaction;
  } };
  const adapter = new BrowserUserStorageAdapter({ profileId: "lab", localStorage,
    indexedDb: indexed ? {} : null, BroadcastChannelImpl: null });
  if (indexed) { adapter.backend = "indexedDB"; adapter.database = database; adapter.databasePromise = Promise.resolve(database); }
  return { adapter, local, durable, held, requests, accesses, control };
}
export async function runPortableRecoveryStorageTests() {
  let passed = 0;
  const check = async (name, fn) => { try { await fn(); passed++; } catch (error) { error.message = name + ": " + error.message; throw error; } };
  await check("ordinary fallback remains immediately visible and flush confirms it", async () => {
    const h = browser(), value = { version: 1, backups: [{ exported_user_data: { kind: "bibleapp:user-data", version: 4 } }] };
    const write = h.adapter.save("importBackups", value);
    assert.deepEqual(JSON.parse(h.local.get(h.adapter.storageKey("importBackups"))), value);
    await write; await h.adapter.flushOrdinary();
  });
  await check("fallback recovery failure is observed even by a synchronous legacy caller", async () => {
    const h = browser(); h.control.localFailure = true;
    h.adapter.save("importBackups", { version: 1, backups: [] });
    await assert.rejects(h.adapter.flushOrdinary(), /failure/); assert.equal(h.local.size, 0);
  });
  await check("recovery waits for IDB commit rather than request success", async () => {
    const h = browser({ indexed: true }), value = { version: 1, backups: [{ id: "backup:complete-v4" }] };
    let finished = false;
    const write = h.adapter.save("importBackups", value);
    const flush = h.adapter.flushOrdinary().then(() => { finished = true; });
    await tick(); assert.deepEqual(h.requests, ["importBackups"]); assert.equal(finished, false); assert.equal(h.durable.has("importBackups"), false);
    h.held.shift()(); await write; await flush;
    assert.deepEqual(h.durable.get("importBackups"), value); assert.equal(h.local.size, 0);
  });
  await check("aborted IDB recovery cannot be called durable via a shadowed fallback", async () => {
    const old = { version: 1, backups: [{ id: "backup:older" }] };
    const h = browser({ indexed: true, initial: { importBackups: old } }); h.control.abort = true;
    const write = h.adapter.save("importBackups", { version: 1, backups: [{ id: "backup:complete-v4" }] });
    await tick(); h.held.shift()();
    await assert.rejects(write, /abort/); await assert.rejects(h.adapter.flushOrdinary(), /abort/);
    assert.deepEqual(h.durable.get("importBackups"), old); assert.equal(h.adapter.backend, "indexedDB"); assert.equal(h.local.size, 0);
    assert.deepEqual(h.adapter.readCurrent("importBackups", old), old);
    h.control.abort = false; h.control.hold = false;
    const retry = { version: 1, backups: [{ id: "backup:retry" }] };
    await h.adapter.save("importBackups", retry);
    await h.adapter.flushOrdinary();
    assert.deepEqual(h.durable.get("importBackups"), retry);
  });
  await check("ordinary IDB fallback preserves bytes but never falsely confirms authoritative durability", async () => {
    const h = browser({ indexed: true, initial: { tags: { prior: true } } }); h.control.abort = true;
    const write = h.adapter.save("tags", { incoming: true });
    await tick(); h.held.shift()();
    await write.catch(() => {});
    assert.deepEqual(h.durable.get("tags"), { prior: true });
    assert.deepEqual(JSON.parse(h.local.get(h.adapter.storageKey("tags"))), { incoming: true });
    await assert.rejects(h.adapter.flushOrdinary());
    await assert.rejects(async () => h.adapter.save("importBackups", { version: 1, backups: [] }));
    await h.adapter.save("tags", { anotherLocalWrite: true }).catch(() => {});
    await assert.rejects(h.adapter.flushOrdinary(), undefined, "A later fallback write cannot repair stale IDB authority");
  });
  await check("ordinary flush ignores unrelated strict theory failure", async () => {
    const h = browser(); h.adapter.strictFailure = new Error("Preserved unrelated theory authority failure");
    await h.adapter.save("tags", { portable: true }); await h.adapter.flushOrdinary();
    await assert.rejects(h.adapter.flush(), /theory authority failure/);
    assert.equal(h.accesses.some(([, key]) => key.includes("theory-working-set")), false);
  });
  await check("native ordinary flush waits for acknowledged writes and filters theory-only failures", async () => {
    let release;
    const pending = new Promise(resolve => { release = resolve; }), writes = [];
    const adapter = new TauriUserStorageAdapter({ profileId: "lab", bridge: { async invoke(name, args) {
      assert.equal(name, "write_user_store"); writes.push(args.storeId); await pending; return { status: "saved" };
    } } });
    adapter.unresolvedWriteFailures.set("theoryWorkingSet", "Unrelated theory error");
    let finished = false;
    const write = adapter.save("importBackups", { version: 1, backups: [] });
    const flush = adapter.flushOrdinary().then(() => { finished = true; });
    await tick(); assert.equal(finished, false); release(); await write; await flush;
    assert.deepEqual(writes, ["importBackups"]); assert.equal(finished, true);
  });
  await check("native recovery journal publishes confirmed bytes only, including after an interrupted save", async () => {
    const older = { version: 1, backups: [{ id: "retained" }] };
    let fail = true;
    const adapter = new TauriUserStorageAdapter({ profileId: "stable", bridge: { async invoke(command) {
      if (command === "read_user_store") return { status: "ok", value: older };
      if (fail) throw new Error("Synthetic interrupted native journal");
      return { status: "saved" };
    } } });
    await adapter.initialize([{ name: "importBackups", fallback: { version: 1, backups: [] } }]);
    const next = { version: 1, backups: [{ id: "confirmed" }] };
    await assert.rejects(adapter.save("importBackups", next), /interrupted native journal/);
    assert.deepEqual(adapter.readCurrent("importBackups"), older);
    fail = false;
    await adapter.save("importBackups", next);
    await adapter.flushOrdinary();
    assert.deepEqual(adapter.readCurrent("importBackups"), next);
  });
  return { passed };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = await runPortableRecoveryStorageTests(); console.log("Portable recovery storage: " + result.passed + " tests passed.");
}
