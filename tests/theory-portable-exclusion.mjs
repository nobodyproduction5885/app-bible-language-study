import { createWorkspaceTestLocks } from "./workspace-storage-fixtures.mjs";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { BrowserUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { TauriUserStorageAdapter } from "../app/src/platform/tauri-user-storage.js";
import { LAB_STORAGE_IDENTITIES, STABLE_STORAGE_IDENTITIES } from "../app/src/platform/storage-identities.js";
import { STORAGE_KEYS } from "../app/src/config.js";
import { initStores, createUserDataExport, importUserData } from "../app/src/stores.js";
import { compactUserDataBackup } from "../app/src/portable-backup.js";

// Run with a valid serialized fixture supplied by the focused persistence suite.
// Real storage adapters retain the complete theory authority while ordinary v3
// initialization, export, merge and replace use their existing explicit stores.
export async function runTheoryPortableExclusionTests(envelope) {
  assert.equal(envelope.kind, "bibleapp:lab-theory-state");
  assert.ok([1, 2, 3].includes(envelope.version));
  assert.equal(envelope.profile, "lab");
  assert.equal(Object.hasOwn(STORAGE_KEYS, "theoryWorkingSet"), false);
  assert.equal(Object.hasOwn(STABLE_STORAGE_IDENTITIES.localStorageKeys, "theoryWorkingSet"), false);
  const key = LAB_STORAGE_IDENTITIES.localStorageKeys.theoryWorkingSet;
  assert.equal(key, "bibleapp:lab:theory-working-set:v1");
  for (const backend of ["browser-fallback", "native-contract"]) {
    const rawValues = new Map(), writes = [], reads = [];
    const localStorage = {
      getItem(name) { reads.push(name); return rawValues.get(name) ?? null; },
      setItem(name, value) { writes.push(name); rawValues.set(name, String(value)); },
      removeItem(name) { writes.push(name); rawValues.delete(name); },
    };
    const adapter = backend === "browser-fallback"
      ? new BrowserUserStorageAdapter({ profileId: "lab", localStorage, locks: createWorkspaceTestLocks() })
      : new TauriUserStorageAdapter({ profileId: "lab", bridge: { async invoke(command, args = {}) {
        if (command === "read_user_store") {
          reads.push(args.storeId);
          return rawValues.has(args.storeId) ? { status: "ok", value: JSON.parse(rawValues.get(args.storeId)) } : { status: "missing" };
        }
        if (command === "write_user_store") {
          writes.push(args.storeId); rawValues.set(args.storeId, JSON.stringify(args.value)); return { status: "saved" };
        }
        if (command === "native_flush_status") return { status: "flushed", profileId: "lab", pendingWrites: 0 };
        throw new Error("Unexpected native storage command: " + command);
      } } });
    const theoryKey = backend === "browser-fallback" ? key : "theoryWorkingSet";
    rawValues.set(theoryKey, JSON.stringify(envelope));
    const original = rawValues.get(theoryKey);
    adapter.preserveCorrupt("theoryWorkingSet");
    const state = { translationId: "bsb" };
    await initStores(state, adapter);
    assert.equal(reads.includes(theoryKey), false, backend + ": initStores must not initialize theory state");
    assert.equal(writes.includes(theoryKey), false);
    const exported = createUserDataExport(state);
    assert.equal(exported.kind, "bibleapp:user-data");
    assert.equal(exported.version, 3);
    assert.deepEqual(Object.keys(exported.stores).sort(), ["assertions", "packages", "polls", "tags", "workspace"]);
    assert.equal(JSON.stringify(exported).includes("bibleapp:lab-theory-state"), false);
    assert.equal(JSON.stringify(exported).includes("theoryWorkingSet"), false);
    const compact = compactUserDataBackup(exported);
    for (const mode of ["merge", "replace"]) {
      writes.length = 0; reads.length = 0;
      // My Data invokes default recovery before ordinary portable imports.
      // That must neither throw nor authorize replacement of theory authority.
      adapter.beginRecovery();
      assert.equal(adapter.recoveryStores.has("theoryWorkingSet"), false);
      importUserData(state, compact, mode);
      await adapter.flush?.();
      assert.equal(rawValues.get(theoryKey), original, backend + "/" + mode + ": retained theory bytes changed");
      assert.equal(writes.includes(theoryKey), false, backend + "/" + mode + ": theory authority was written");
      assert.equal(reads.includes(theoryKey), false, backend + "/" + mode + ": theory authority was read");
      assert.equal(createUserDataExport(state).version, 3);
    }
  }
  const source = readFileSync(new URL("../app/src/stores.js", import.meta.url), "utf8");
  assert.equal(/theoryWorkingSet|lab-theory-state|theory-working-set/.test(source), false,
    "The portable store initialization/export/import module must remain outside theory persistence");
  console.log("PASS: Slice D theory authority excluded from portable v3 initialization/export/merge/replace");
}
