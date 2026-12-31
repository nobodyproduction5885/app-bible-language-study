import { test } from "node:test";
import assert from "node:assert/strict";
import { setup, assertActive } from "../../tests/helpers/pack-fixture.mjs";

test("install, update, verify, roll back and remove a synthetic physical pack", async () => {
  const s = await setup();
  const id = "search-verses";
  await s.manager.install(id);
  const first = await assertActive(s, "v1");
  s.select("v2");
  await s.manager.update(id);
  const second = await assertActive(s, "v2");
  assert.notEqual(second.active_cache, first.active_cache);
  assert.equal(second.rollback_cache, first.active_cache);
  await s.manager.rollback(id);
  const restored = await s.registry.getRecord(id);
  assert.equal(restored.pack_version, "v1");
  assert.equal(restored.state, "update_available");
  assert.equal(restored.rollback_cache, second.active_cache);
  const checked = await s.manager.verifyStoredPack({ cacheName: restored.active_cache, manifest: restored.active_manifest });
  assert.equal(checked.files, 1);
  assert.equal(restored.active_cache, first.active_cache);
  assert.equal(await s.manager.remove(id), true);
  assert.equal(await s.registry.getRecord(id), null);
  assert.deepEqual(await s.bytes.listStoreIdentities(), []);
  assert.equal(await s.manager.remove(id), false);
  await assert.rejects(s.manager.rollback(id), error => error.code === "not_installed");
});
