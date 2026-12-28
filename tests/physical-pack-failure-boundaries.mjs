import assert from "node:assert/strict";
import { test } from "node:test";
import { physicalPackCacheName } from "../app/src/physical-pack-contract.js";
import { setup, assertActive, hash } from "./helpers/pack-fixture.mjs";

for (const action of ["install", "update", "repair"]) {
  test(`${action}: a post-commit history failure preserves the committed version`, async () => {
    const s = await setup();
    let previous;
    if (action !== "install") {
      previous = await s.manager.install("search-verses");
      if (action === "update") s.select("v2");
    }
    s.registry.appendHistory = async () => { throw new Error("history unavailable"); };
    await assert.rejects(s.manager[action]("search-verses"), (error) => error.code === "post_activation_failed" && error.detail.activation_committed === true);
    const record = await assertActive(s, action === "update" ? "v2" : "v1");
    if (previous) {
      assert.equal(record.rollback_cache, previous.active_cache);
      assert.equal(await s.bytes.storeExists(previous.active_cache), true);
    }
  });
}

test("a throwing final progress observer cannot undo activation", async () => {
  const s = await setup();
  await assert.rejects(s.manager.install("search-verses", { onProgress(value) {
    if (value.phase === "active") throw new Error("observer failed");
  } }), (error) => error.code === "post_activation_failed");
  await assertActive(s, "v1");
});

test("cleanup plus history failure after activation preserves active data and orphan evidence", async () => {
  const s = await setup();
  const remove = s.bytes.deleteStore.bind(s.bytes);
  s.bytes.deleteStore = async (name) => {
    if (name.includes(":staging-")) throw new Error("staging locked");
    return remove(name);
  };
  s.registry.appendHistory = async () => { throw new Error("history locked"); };
  await assert.rejects(s.manager.install("search-verses"), (error) => error.code === "post_activation_failed");
  await assertActive(s, "v1");
  assert.ok((await s.bytes.listStoreIdentities()).some((name) => name.includes(":staging-")));
});

test("failed activation write removes only the uncommitted candidate", async () => {
  const s = await setup();
  const previous = await s.manager.install("search-verses");
  s.select("v2");
  const put = s.registry.putRecord.bind(s.registry);
  s.registry.putRecord = async (record) => {
    if (record.pack_version === "v2" && record.state === "rollback_available") throw new Error("commit rejected");
    return put(record);
  };
  await assert.rejects(s.manager.update("search-verses"), /commit rejected/);
  assert.equal((await assertActive(s, "v1")).active_cache, previous.active_cache);
  assert.deepEqual(await s.bytes.listStoreIdentities(), [previous.active_cache]);
});

test("cancellation after the final staged file is checked before the commit", async () => {
  const s = await setup();
  const controller = new AbortController();
  await assert.rejects(s.manager.install("search-verses", { signal: controller.signal, onProgress(value) {
    if (value.phase === "staging" && value.completed === value.total) controller.abort();
  } }), (error) => error.name === "AbortError");
  assert.deepEqual(await s.bytes.listStoreIdentities(), []);
  assert.equal((await s.registry.getRecord("search-verses")).active_cache, null);
});

async function pendingScenario() {
  const s = await setup();
  const names = ["one", "two"].map((id) => physicalPackCacheName("search-verses", "v1", hash(id), `staging-${id}`));
  for (const name of names) await s.bytes.createStore(name);
  await s.registry.putRecord({ pack_id: "search-verses", state: "removing", active_cache: null, pending_deletions: names });
  return { ...s, names };
}

for (const failure of ["throw", "false", "true-with-residue"]) {
  test(`startup removal preserves pending identity when deletion returns ${failure}`, async () => {
    const s = await pendingScenario();
    const remove = s.bytes.deleteStore.bind(s.bytes);
    const calls = [];
    s.bytes.deleteStore = async (name) => {
      calls.push(name);
      if (name === s.names[1]) {
        if (failure === "throw") throw new Error("locked");
        return failure === "true-with-residue";
      }
      return remove(name);
    };
    await s.manager.reconcileStartup();
    const record = await s.registry.getRecord("search-verses");
    assert.ok(record, "failed deletion must retain a registry record");
    assert.equal(record.state, "removing");
    assert.deepEqual(record.pending_deletions, [s.names[1]]);
    assert.equal(record.last_failure.code, "cleanup_failed");
    assert.equal(calls.filter((name) => name === s.names[1]).length, 1, "pending staging must not be swept as an orphan");
    assert.equal((await s.registry.listHistory()).some((entry) => entry.detail.removal_completed === true), false);
    s.bytes.deleteStore = remove;
    await s.manager.reconcileStartup();
    assert.equal(await s.registry.getRecord("search-verses"), null);
    assert.deepEqual(await s.bytes.listStoreIdentities(), []);
  });
}

test("explicit retry consumes pending identities even when active authority is already cleared", async () => {
  const s = await pendingScenario();
  assert.equal(await s.manager.remove("search-verses"), true);
  assert.deepEqual(await s.bytes.listStoreIdentities(), []);
  assert.equal(await s.registry.getRecord("search-verses"), null);
});

test("already absent stores are an idempotent successful deletion", async () => {
  const s = await pendingScenario();
  await s.bytes.deleteStore(s.names[0]);
  await s.manager.reconcileStartup();
  assert.equal(await s.registry.getRecord("search-verses"), null);
});

test("a registry deletion failure retains the durable removal intent for the next attempt", async () => {
  const s = await pendingScenario();
  const removeRecord = s.registry.deleteRecord.bind(s.registry);
  s.registry.deleteRecord = async () => { throw new Error("registry unavailable"); };
  await assert.rejects(s.manager.reconcileStartup(), /registry unavailable/);
  assert.ok(await s.registry.getRecord("search-verses"));
  assert.equal((await s.registry.listHistory()).some((entry) => entry.detail.removal_completed), false);
  s.registry.deleteRecord = removeRecord;
  await s.manager.reconcileStartup();
  assert.equal(await s.registry.getRecord("search-verses"), null);
});

test("history failure after successful explicit removal must not recreate a malformed record", async () => {
  const s = await setup();
  await s.manager.install("search-verses");
  s.registry.appendHistory = async () => { throw new Error("history unavailable"); };
  await assert.rejects(s.manager.remove("search-verses"), /history unavailable/);
  assert.deepEqual(await s.registry.listRecords(), []);
  assert.deepEqual(await s.bytes.listStoreIdentities(), []);
});

test("another profile's pending identity is never deleted", async () => {
  const s = await pendingScenario();
  const foreign = physicalPackCacheName("search-verses", "v1", hash("lab"), "active", "bibleapp-pack:lab:");
  await s.bytes.createStore(foreign);
  await s.registry.putRecord({ pack_id: "search-verses", state: "removing", active_cache: null, pending_deletions: [foreign] });
  await s.manager.reconcileStartup();
  assert.equal(await s.bytes.storeExists(foreign), true);
  assert.deepEqual((await s.registry.getRecord("search-verses")).pending_deletions, [foreign]);
});
