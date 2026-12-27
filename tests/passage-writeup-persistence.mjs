#!/usr/bin/env node
// #147: isolated, synthetic store/backup/adapter tests. No personal data,
// disk/native filesystem, WebView, network, or installed-app interaction.
import assert from "node:assert/strict";
import {
  configureUserStorageAdapter, createUserDataExport, deletePassageWriteup,
  findSavedPassageWriteups, getPassageWriteup, getUserDataSummary,
  importUserData, initStores, savePassageWriteup,
} from "../app/src/stores.js";
import {
  createPassageWriteup, findPassageWriteups, formatPassageWriteup,
  normalizePassageWriteupCollection, revisePassageWriteup,
  PASSAGE_WRITEUP_TOMBSTONE_SCHEMA,
} from "../app/src/passage-writeups.js";
import {
  createBrowserUserStorageAdapter, createMemoryUserStorageAdapter,
} from "../app/src/platform/browser-user-storage.js";
import { createTauriUserStorageAdapter } from "../app/src/platform/tauri-user-storage.js";
import { createVerseRangeTarget, createVerseTarget } from "../app/src/semantic-targets.js";
import { compactUserDataBackup } from "../app/src/portable-backup.js";
import { createWorkspaceTestLocks } from "./workspace-storage-fixtures.mjs";

const clone = value => JSON.parse(JSON.stringify(value));
const CREATED = "2026-10-20T12:00:00.000Z";
const EDITED = "2026-10-20T13:00:00.000Z";
const DELETED = "2026-10-20T14:00:00.000Z";
const john = createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: 1 });
const romans = createVerseRangeTarget({ translation_id: "bsb", book_id: "romans", chapter: 8, verse_start: 28, verse_end: 30 });
const kjv = createVerseTarget({ translation_id: "kjv", book_id: "john", chapter: 1, verse_start: 1 });
const draft = (id = "writeup:fixture_1", targets = [john, romans]) => createPassageWriteup({
  id, title: "A private study", body: "User interpretation; no Scripture quotation generated.",
  tag_ids: ["favorite"], references: targets.map(target => ({ target })),
  created_at: CREATED,
});
const id = "writeup:fixture_1";
async function memory() {
  const adapter = createMemoryUserStorageAdapter();
  const state = { translationId: "bsb" };
  configureUserStorageAdapter(adapter);
  await initStores(state, adapter);
  return { state, adapter };
}
const same = (left, right) => assert.deepEqual(clone(left), clone(right));
let cases = 0;
async function check(name, run) {
  try { await run(); cases++; }
  catch (error) { error.message = name + ": " + error.message; throw error; }
}

await check("workspace create/restart uses existing logical store and no new storage key", async () => {
  const { state, adapter } = await memory();
  const record = draft();
  await savePassageWriteup(state, record, { expected_revision: 0 });
  assert.equal(getUserDataSummary(state).passage_writeups, 1);
  same(getPassageWriteup(state, id), record);
  assert(adapter.current.get("workspace").passage_writeups[id]);
  assert.equal(adapter.current.has("passageWriteups"), false);
  const reloaded = {};
  await initStores(reloaded, adapter);
  same(getPassageWriteup(reloaded, id), record);
  assert.equal(findSavedPassageWriteups(reloaded, { tag_id: "favorite" }).total_matches, 1);
  assert.equal(findSavedPassageWriteups(reloaded, { reference: romans }).total_matches, 1);
  assert.equal(findSavedPassageWriteups(reloaded, { reference: kjv }).total_matches, 0);
  assert(formatPassageWriteup(getPassageWriteup(reloaded, id)).includes("Personal interpretation"));
});
await check("edit commits exactly one revision; stale and id-swapping writes fail", async () => {
  const { state } = await memory();
  const first = draft();
  await savePassageWriteup(state, first, { expected_revision: 0 });
  const edited = revisePassageWriteup(first, { body: "Revised private interpretation" }, {
    expected_revision: 1, updated_at: EDITED,
  });
  await savePassageWriteup(state, edited, { expected_revision: 1 });
  assert.equal(getPassageWriteup(state, id).revision, 2);
  await assert.rejects(savePassageWriteup(state, edited, { expected_revision: 1 }), /Stale/);
  await assert.rejects(savePassageWriteup(state, draft(), { expected_revision: 0 }), /Stale/);
  const foreign = { ...edited, created_at: "2026-10-19T12:00:00.000Z", revision: 3, updated_at: DELETED };
  await assert.rejects(savePassageWriteup(state, foreign, { expected_revision: 2 }), /Stale/);
  assert.equal(getPassageWriteup(state, id).body, "Revised private interpretation");
});
await check("explicit deletion saves a body-free tombstone and cannot reuse the ID", async () => {
  const { state, adapter } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const deleted = await deletePassageWriteup(state, id, { expected_revision: 1, deleted_at: DELETED });
  assert.equal(deleted.schema, PASSAGE_WRITEUP_TOMBSTONE_SCHEMA);
  assert.equal(deleted.revision, 2);
  assert.equal(Object.hasOwn(deleted, "body"), false);
  assert.equal(getPassageWriteup(state, id), null);
  assert.equal(findSavedPassageWriteups(state).total_matches, 0);
  assert.equal(getUserDataSummary(state).passage_writeups, 0);
  same(adapter.current.get("workspace").passage_writeups[id], deleted);
  await assert.rejects(savePassageWriteup(state, draft(), { expected_revision: 0 }), /deleted/);
  await assert.rejects(deletePassageWriteup(state, id, { expected_revision: 1, deleted_at: DELETED }), /No active/);
});
await check("deletion requires matching current revision and advancing time", async () => {
  const { state } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  await assert.rejects(deletePassageWriteup(state, id, { expected_revision: 0, deleted_at: DELETED }), /Stale/);
  await assert.rejects(deletePassageWriteup(state, id, { expected_revision: 1, deleted_at: CREATED }), /advance/);
  assert.equal(getPassageWriteup(state, id).revision, 1);
});
await check("legacy portable version-3 payload with no notes retains existing notes on merge", async () => {
  const { state } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const legacy = createUserDataExport(state);
  assert.equal(legacy.version, 3);
  delete legacy.stores.workspace.passage_writeups;
  importUserData(state, legacy, "merge");
  assert.equal(getPassageWriteup(state, id).revision, 1);
});
await check("disjoint ID import merges, remains idempotent, and keeps other workspace fields", async () => {
  const { state, adapter } = await memory();
  state.workspaceStore.verse_drafts = { "john:1:1": { draft_text: "preserve history", revision: 3 } };
  state.workspaceStore.extra_private_history = { retained: true };
  // This mimics the existing workspace writer persisting its other fields.
  adapter.save("workspace", state.workspaceStore);
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const incoming = createUserDataExport(state);
  incoming.stores.workspace.passage_writeups = {
    "writeup:fixture_2": draft("writeup:fixture_2", [kjv]),
  };
  importUserData(state, incoming, "merge");
  assert.equal(getUserDataSummary(state).passage_writeups, 2);
  const once = createUserDataExport(state).stores;
  importUserData(state, incoming, "merge");
  same(createUserDataExport(state).stores, once);
  assert.equal(getPassageWriteup(state, "writeup:fixture_2").references[0].target.edition_id, "kjv");
  same(state.workspaceStore.verse_drafts, { "john:1:1": { draft_text: "preserve history", revision: 3 } });
  same(state.workspaceStore.extra_private_history, { retained: true });
});
await check("same-ID divergent merge aborts before recovery backup and store mutation", async () => {
  const { state, adapter } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const before = createUserDataExport(state).stores;
  const writes = [];
  const originalSave = adapter.save.bind(adapter);
  adapter.save = (name, value) => { writes.push(name); return originalSave(name, value); };
  const incoming = createUserDataExport(state);
  incoming.stores.workspace.passage_writeups[id].body = "Other writer's different interpretation";
  assert.throws(() => importUserData(state, incoming, "merge"), /Conflicting write-up identity.*No local data was changed/i);
  same(createUserDataExport(state).stores, before);
  same(writes, []);
});
await check("exact repeated write-up snapshot merges without duplication or revision change", async () => {
  const { state } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const exported = createUserDataExport(state);
  importUserData(state, exported, "merge");
  importUserData(state, exported, "merge");
  assert.equal(getUserDataSummary(state).passage_writeups, 1);
  assert.equal(getPassageWriteup(state, id).revision, 1);
});
await check("tombstones prevent older backups from resurrecting deleted content on merge", async () => {
  const { state } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const beforeDelete = createUserDataExport(state);
  await deletePassageWriteup(state, id, { expected_revision: 1, deleted_at: DELETED });
  const afterDelete = createUserDataExport(state);
  assert.throws(() => importUserData(state, beforeDelete, "merge"), /Conflicting write-up identity/);
  assert.equal(getPassageWriteup(state, id), null);
  importUserData(state, afterDelete, "merge");
  assert.equal(getPassageWriteup(state, id), null);
});
await check("incoming tombstone cannot silently delete an active local record", async () => {
  const { state } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const backup = createUserDataExport(state);
  const entry = backup.stores.workspace.passage_writeups[id];
  backup.stores.workspace.passage_writeups[id] = {
    schema: PASSAGE_WRITEUP_TOMBSTONE_SCHEMA, version: 1,
    id, revision: entry.revision + 1, created_at: entry.created_at, deleted_at: DELETED,
  };
  assert.throws(() => importUserData(state, backup, "merge"), /Conflicting write-up identity/);
  assert.equal(getPassageWriteup(state, id).revision, 1);
});
await check("replace captures original write-ups in recovery; explicit recovery restores them", async () => {
  const { state, adapter } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const incoming = createUserDataExport(state);
  delete incoming.stores.workspace.passage_writeups;
  importUserData(state, incoming, "replace");
  assert.equal(getPassageWriteup(state, id), null);
  const backups = adapter.current.get("importBackups")?.backups || [];
  assert.equal(backups.length, 1);
  assert(backups[0].exported_user_data.stores.workspace.passage_writeups[id].body);
  importUserData(state, backups[0].exported_user_data, "replace");
  assert.equal(getPassageWriteup(state, id).references.length, 2);
});
await check("malformed/future write-up records are rejected before writes and recovery", async () => {
  const { state, adapter } = await memory();
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const before = createUserDataExport(state).stores;
  const examples = [
    [], { "writeup:foreign": draft() },
    { [id]: { ...draft(), version: 999 } },
    { [id]: { ...draft(), references: [{ target: { ...john, edition_id: "kjv" } }] } },
    { [id]: { schema: PASSAGE_WRITEUP_TOMBSTONE_SCHEMA, version: 1, id,
      revision: 2, created_at: CREATED, deleted_at: CREATED } },
  ];
  const observed = [];
  const save = adapter.save.bind(adapter);
  adapter.save = (name, value) => { observed.push(name); return save(name, value); };
  for (const candidate of examples) {
    const payload = createUserDataExport(state);
    payload.stores.workspace.passage_writeups = candidate;
    for (const mode of ["merge", "replace"]) {
      assert.throws(() => importUserData(state, payload, mode), /No local data was changed/);
      same(createUserDataExport(state).stores, before);
    }
  }
  same(observed, []);
});
await check("collection rejects foreign key, undefined and unbounded records", () => {
  assert.throws(() => normalizePassageWriteupCollection({ unexpected: draft() }), /Invalid write-up collection key/);
  assert.throws(() => normalizePassageWriteupCollection({ [id]: { ...draft(), id: "writeup:different" } }), /key and record ID/);
  assert.throws(() => normalizePassageWriteupCollection([]), /bounded record/);
  assert.throws(() => normalizePassageWriteupCollection({ [id]: undefined }), /plain record/);
});
await check("download/copy serializer strips only empty default, preserves live and deleted notes", async () => {
  const { state } = await memory();
  const pristine = compactUserDataBackup(createUserDataExport(state));
  assert.equal(Object.hasOwn(pristine.stores.workspace, "passage_writeups"), false);
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  const populated = compactUserDataBackup(createUserDataExport(state));
  assert.equal(populated.stores.workspace.passage_writeups[id].body, draft().body);
  await deletePassageWriteup(state, id, { expected_revision: 1, deleted_at: DELETED });
  const compact = compactUserDataBackup(createUserDataExport(state));
  same(compact.stores.workspace.passage_writeups[id],
    state.workspaceStore.passage_writeups[id]);
  same(compactUserDataBackup(compact), compact);
});
await check("browser Stable and Lab continue to use their independent existing workspace keys", async () => {
  const values = new Map();
  const localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  };
  const browser = profileId => createBrowserUserStorageAdapter({
    profileId, indexedDb: null, localStorage, BroadcastChannelImpl: null, locks: createWorkspaceTestLocks(),
  });
  const stable = {}, lab = {};
  await initStores(stable, browser("stable"));
  await savePassageWriteup(stable, draft(), { expected_revision: 0 });
  await initStores(lab, browser("lab"));
  assert.equal(getPassageWriteup(lab, id), null);
  await savePassageWriteup(lab, draft("writeup:lab_1", [kjv]), { expected_revision: 0 });
  const restartedStable = {}, restartedLab = {};
  await initStores(restartedStable, browser("stable"));
  assert.equal(getPassageWriteup(restartedStable, id).revision, 1);
  assert.equal(getPassageWriteup(restartedStable, "writeup:lab_1"), null);
  await initStores(restartedLab, browser("lab"));
  assert.equal(getPassageWriteup(restartedLab, "writeup:lab_1").references[0].target.edition_id, "kjv");
  assert.notEqual(restartedStable.userStorageProfile, restartedLab.userStorageProfile);
});
await check("native adapter fake bridge roundtrips existing workspace envelope in each profile", async () => {
  const stores = new Map();
  const native = profileId => createTauriUserStorageAdapter({
    profileId,
    bridge: { async invoke(command, args = {}) {
      const key = profileId + ":" + args.storeId;
      if (command === "read_user_store") return stores.has(key)
        ? { status: "ok", value: clone(stores.get(key)) } : { status: "missing" };
      if (command === "write_user_store") {
        stores.set(key, clone(args.value)); return { status: "saved" };
      }
      if (command === "native_flush_status") return { status: "flushed", pendingWrites: 0 };
      throw new Error("Unexpected fake native command: " + command);
    } },
  });
  const stable = {}, lab = {};
  await initStores(stable, native("stable"));
  await savePassageWriteup(stable, draft(), { expected_revision: 0 });
  await initStores(lab, native("lab"));
  assert.equal(getPassageWriteup(lab, id), null);
  await savePassageWriteup(lab, draft("writeup:lab_1", [kjv]), { expected_revision: 0 });
  const reloaded = {};
  await initStores(reloaded, native("stable"));
  assert.equal(getPassageWriteup(reloaded, id).revision, 1);
  assert.equal(getPassageWriteup(reloaded, "writeup:lab_1"), null);
  assert.equal(stores.has("stable:passageWriteups"), false);
  assert(stores.has("stable:workspace"));
});
await check("legacy job history with derived timestamp does not falsely block save", async () => {
  const adapter = createMemoryUserStorageAdapter({
    workspace: {
      version: 3, verse_drafts: {}, token_renderings: {},
      red_letter_ranges: {}, job_events: [{ id: "old:1", type: "completed" }],
    },
  });
  const state = {};
  configureUserStorageAdapter(adapter);
  await initStores(state, adapter);
  assert(state.workspaceStore.job_events[0].updated_at);
  await savePassageWriteup(state, draft(), { expected_revision: 0 });
  assert.equal(getPassageWriteup(state, id).revision, 1);
  assert.equal(state.workspaceStore.job_events[0].id, "old:1");
});
await check("stale second state for same workspace cannot overwrite previously saved note", async () => {
  const adapter = createMemoryUserStorageAdapter();
  const first = {}, stale = {};
  configureUserStorageAdapter(adapter);
  await initStores(first, adapter);
  await initStores(stale, adapter);
  await savePassageWriteup(first, draft(), { expected_revision: 0 });
  await assert.rejects(savePassageWriteup(stale, draft("writeup:second"), {
    expected_revision: 0,
  }), /Stale workspace snapshot/);
  assert.equal(adapter.current.get("workspace").passage_writeups[id].revision, 1);
  assert.equal(getPassageWriteup(stale, "writeup:second"), null);
});
await check("two states sharing one adapter refuse overlapping workspace saves", async () => {
  const adapter = createMemoryUserStorageAdapter();
  const first = {}, second = {};
  configureUserStorageAdapter(adapter);
  await initStores(first, adapter);
  await initStores(second, adapter);
  const save = adapter.save.bind(adapter);
  let release;
  adapter.save = (name, value) => new Promise(resolve => {
    release = () => { save(name, value); resolve(); };
  });
  const pending = savePassageWriteup(first, draft(), { expected_revision: 0 });
  await Promise.resolve();
  await assert.rejects(savePassageWriteup(second, draft("writeup:second"), {
    expected_revision: 0,
  }), /workspace save is already in progress/);
  release();
  await pending;
  assert.equal(getPassageWriteup(first, id).revision, 1);
});
await check("My Data merge/replace refuses pending note write before recovery or mutations", async () => {
  const { state, adapter } = await memory();
  const backup = createUserDataExport(state);
  const original = adapter.save.bind(adapter);
  let release = null;
  adapter.save = (name, value) => new Promise(resolve => {
    release = () => { original(name, value); resolve(); };
  });
  const pending = savePassageWriteup(state, draft(), { expected_revision: 0 });
  await Promise.resolve();
  for (const mode of ["merge", "replace"]) {
    assert.throws(() => importUserData(state, backup, mode), /write-up save is in progress.*No local data was changed/i);
  }
  assert.equal(adapter.current.get("importBackups"), undefined);
  release();
  await pending;
  assert.equal(getPassageWriteup(state, id).revision, 1);
});
await check("rejected native workspace write never reports a saved write-up", async () => {
  const bridge = { async invoke(command) {
    if (command === "read_user_store") return { status: "missing" };
    if (command === "write_user_store") return { status: "failed" };
    throw new Error("Unexpected synthetic native method.");
  } };
  const adapter = createTauriUserStorageAdapter({ profileId: "stable", bridge });
  const state = {};
  await initStores(state, adapter);
  await assert.rejects(savePassageWriteup(state, draft(), { expected_revision: 0 }), /did not confirm workspace/);
  assert.equal(getPassageWriteup(state, id), null);
});
await check("rejected workspace write does not falsely mutate active state", async () => {
  const { state, adapter } = await memory();
  adapter.save = () => { throw new Error("synthetic storage denial"); };
  await assert.rejects(savePassageWriteup(state, draft(), { expected_revision: 0 }), /storage denial/);
  assert.equal(getPassageWriteup(state, id), null);
});
await check("one pending write-up operation refuses overlapping writes", async () => {
  const { state, adapter } = await memory();
  const original = adapter.save.bind(adapter);
  let release = null;
  adapter.save = (name, value) => new Promise(resolve => {
    release = () => { original(name, value); resolve(); };
  });
  const first = savePassageWriteup(state, draft(), { expected_revision: 0 });
  await Promise.resolve();
  await assert.rejects(savePassageWriteup(state, draft("writeup:another"), {
    expected_revision: 0,
  }), /already in progress/);
  assert.equal(typeof release, "function");
  release();
  await first;
  assert.equal(getPassageWriteup(state, id).revision, 1);
  assert.equal(getPassageWriteup(state, "writeup:another"), null);
});
await check("unrelated in-memory workspace mutation during async save blocks success claim", async () => {
  const { state, adapter } = await memory();
  const original = adapter.save.bind(adapter);
  let release = null;
  adapter.save = (name, value) => new Promise(resolve => {
    release = () => { original(name, value); resolve(); };
  });
  const pending = savePassageWriteup(state, draft(), { expected_revision: 0 });
  await Promise.resolve();
  state.workspaceStore.private_history = { retained: true };
  release();
  await assert.rejects(pending, /Workspace changed during write-up persistence/);
  assert.equal(getPassageWriteup(state, id), null);
  same(state.workspaceStore.private_history, { retained: true });
});
function sharedFallback(initial = {}) {
  const values = new Map(Object.entries(initial));
  const locks = createWorkspaceTestLocks();
  const localStorage = {
    getItem: key => values.get(key) ?? null,
    setItem: (key, value) => { values.set(key, String(value)); },
    removeItem: key => { values.delete(key); },
  };
  const browser = (profileId = "stable", options = {}) => createBrowserUserStorageAdapter({
    profileId, indexedDb: null, localStorage, BroadcastChannelImpl: null, locks, ...options,
  });
  return { values, browser, localStorage };
}

await check("separate fallback adapters refuse stale note and ordinary workspace writers", async () => {
  const h = sharedFallback(), a = h.browser(), b = h.browser(), c = h.browser();
  const first = {}, staleNote = {}, staleOther = {};
  await initStores(first, a); await initStores(staleNote, b); await initStores(staleOther, c);
  configureUserStorageAdapter(a);
  await savePassageWriteup(first, draft(), { expected_revision: 0 });
  const persisted = h.values.get(a.storageKey("workspace"));
  configureUserStorageAdapter(b);
  await assert.rejects(savePassageWriteup(staleNote, draft("writeup:second"), { expected_revision: 0 }), /another tab/);
  assert.equal(h.values.get(a.storageKey("workspace")), persisted);
  await assert.rejects(c.save("workspace", { ...staleOther.workspaceStore,
    verse_drafts: { "john:1:1": { draft_text: "stale other writer" } } }), /another tab/);
  assert.equal(h.values.get(a.storageKey("workspace")), persisted);
  await assert.rejects(b.save("workspace", first.workspaceStore), /another tab/,
    "a conflict cannot silently adopt a newer baseline");
  await b.initialize([{ name: "workspace", fallback: {} }]);
  await b.save("workspace", JSON.parse(persisted));
  assert.equal(h.values.get(a.storageKey("workspace")), persisted);
});

await check("simultaneous fallback writers serialize comparison and keep one complete winner", async () => {
  const h = sharedFallback(), a = h.browser(), b = h.browser();
  const definitions = [{ name: "workspace", fallback: { version: 3, passage_writeups: {} } }];
  await a.initialize(definitions); await b.initialize(definitions);
  const outcomes = await Promise.allSettled([
    a.save("workspace", { version: 3, passage_writeups: { [id]: draft() } }),
    b.save("workspace", { version: 3, passage_writeups: { "writeup:second": draft("writeup:second") } }),
  ]);
  assert.equal(outcomes.filter(row => row.status === "fulfilled").length, 1);
  assert.equal(outcomes.filter(row => row.status === "rejected").length, 1);
  assert.equal(Object.keys(JSON.parse(h.values.get(a.storageKey("workspace"))).passage_writeups).length, 1);
});

await check("queued workspace writes retain their preceding expected snapshot", async () => {
  const h = sharedFallback(), a = h.browser();
  await a.initialize([{ name: "workspace", fallback: {} }]);
  const first = a.save("workspace", { first: true });
  const next = a.save("workspace", { first: true, second: true });
  await Promise.all([first, next]);
  same(JSON.parse(h.values.get(a.storageKey("workspace"))), { first: true, second: true });
});

await check("fallback without a lock fails closed without a storage write", async () => {
  const h = sharedFallback(), a = h.browser("stable", { locks: {} });
  await a.initialize([{ name: "workspace", fallback: {} }]);
  await assert.rejects(a.save("workspace", { new: true }), /browser locking/);
  assert.equal(h.values.size, 0);
  await assert.rejects(a.flushOrdinary(), /browser locking/);
});

await check("present null authority is not mistaken for an absent workspace", async () => {
  const h = sharedFallback(), a = h.browser();
  h.values.set(a.storageKey("workspace"), "null");
  await a.initialize([{ name: "workspace", fallback: { version: 3 } }]);
  h.values.delete(a.storageKey("workspace"));
  await assert.rejects(a.save("workspace", { version: 3, changed: true }), /another tab/);
  assert.equal(h.values.has(a.storageKey("workspace")), false);
});

await check("state from another adapter or profile cannot save through the current adapter", async () => {
  const h = sharedFallback(), stable = h.browser("stable"), lab = h.browser("lab");
  const stableState = {}, labState = {};
  await initStores(stableState, stable); await initStores(labState, lab);
  await assert.rejects(savePassageWriteup(stableState, draft(), { expected_revision: 0 }), /different storage adapter\/profile/);
  assert.equal(h.values.size, 0);
  assert.equal(stableState.userStorageProfile, "stable");
  assert.equal(labState.userStorageProfile, "lab");
});

await check("corrupt startup write-ups preserve Reader data and raw export for explicit recovery", async () => {
  const corrupt = { [id]: { ...draft(), version: 999 } };
  const adapter = createMemoryUserStorageAdapter({ workspace: {
    version: 3, passage_writeups: corrupt,
    verse_drafts: { "john:1:1": { draft_text: "Unrelated preserved study" } },
    extra_history: { retained: true },
  } });
  const state = {};
  await initStores(state, adapter);
  assert.equal(getUserDataSummary(state).passage_writeups, null);
  assert.equal(getUserDataSummary(state).passage_writeups_unavailable, true);
  same(state.workspaceStore.extra_history, { retained: true });
  same(createUserDataExport(state).stores.workspace.passage_writeups, corrupt);
  assert.throws(() => getPassageWriteup(state, id), /Unsupported/);
  await assert.rejects(savePassageWriteup(state, draft("writeup:other"), { expected_revision: 0 }), /Unsupported/);
  await assert.rejects(deletePassageWriteup(state, id, { expected_revision: 1, deleted_at: DELETED }), /Unsupported/);
  same(adapter.current.get("workspace").passage_writeups, corrupt);
  const recovered = createUserDataExport(state);
  recovered.stores.workspace.passage_writeups = { [id]: draft() };
  importUserData(state, recovered, "replace");
  assert.equal(getUserDataSummary(state).passage_writeups, 1);
  assert.equal(getUserDataSummary(state).passage_writeups_unavailable, false);
  same(adapter.current.get("importBackups").backups[0].exported_user_data.stores.workspace.passage_writeups, corrupt);
  assert.equal(state.workspaceStore.verse_drafts["john:1:1"].draft_text, "Unrelated preserved study");
});

await check("null corrupt collection is retained and cannot silently become empty", async () => {
  const adapter = createMemoryUserStorageAdapter({ workspace: { version: 3, passage_writeups: null } });
  const state = {};
  await initStores(state, adapter);
  assert.equal(getUserDataSummary(state).passage_writeups_unavailable, true);
  assert.equal(createUserDataExport(state).stores.workspace.passage_writeups, null);
  assert.throws(() => findSavedPassageWriteups(state), /bounded record/);
  await assert.rejects(savePassageWriteup(state, draft(), { expected_revision: 0 }), /bounded record/);
  assert.equal(adapter.current.get("workspace").passage_writeups, null);
});

await check("collection capacity rejects the next ID before any persistence", async () => {
  const collection = Object.fromEntries(Array.from({ length: 10000 }, (_, index) => {
    const record = draft("writeup:bounded_" + index);
    return [record.id, record];
  }));
  const adapter = createMemoryUserStorageAdapter({ workspace: { version: 3, passage_writeups: collection } });
  const state = {};
  await initStores(state, adapter);
  let writes = 0;
  const save = adapter.save.bind(adapter);
  adapter.save = (...args) => { writes++; return save(...args); };
  await assert.rejects(savePassageWriteup(state, draft(), { expected_revision: 0 }), /bounded record/);
  assert.equal(writes, 0);
  assert.equal(Object.keys(adapter.current.get("workspace").passage_writeups).length, 10000);
  const prior = getPassageWriteup(state, "writeup:bounded_0");
  const updated = revisePassageWriteup(prior, { title: "Edited at capacity" }, { expected_revision: 1, updated_at: EDITED });
  await savePassageWriteup(state, updated, { expected_revision: 1 });
  await deletePassageWriteup(state, prior.id, { expected_revision: 2, deleted_at: DELETED });
  assert.equal(writes, 2);
  assert.equal(getPassageWriteup(state, prior.id), null);
});


await check("partial IndexedDB startup cannot authorize a shadow fallback workspace", async () => {
  const h = sharedFallback(), adapter = h.browser("stable", { indexedDb: {} });
  const prior = { version: 3, old: "preserved" };
  h.values.set(adapter.storageKey("workspace"), JSON.stringify(prior));
  adapter.initializeIndexedWorkspace = async () => ({ authority: { status: "ok", value: prior }, migrated: false });
  adapter.readIndexed = async () => { throw new Error("Synthetic other-store startup failure"); };
  const result = await adapter.initialize([{ name: "workspace", fallback: {} }, { name: "tags", fallback: {} }]);
  assert.equal(result.failure, "Synthetic other-store startup failure");
  await assert.rejects(adapter.save("workspace", { changed: true }), /initialization was not confirmed/);
  same(JSON.parse(h.values.get(adapter.storageKey("workspace"))), prior);
});
await check("late workspace initialization after timeout cannot resume fallback writes", async () => {
  const h = sharedFallback(), adapter = h.browser("stable", { indexedDb: {}, timeoutMs: 5 });
  let release;
  adapter.initializeIndexedWorkspace = () => new Promise(resolve => { release = resolve; });
  await adapter.initialize([{ name: "workspace", fallback: {} }]);
  await assert.rejects(adapter.save("workspace", { beforeLateCompletion: true }), /initialization was not confirmed/);
  release({ authority: { status: "ok", value: { committedLate: true } }, migrated: true });
  await Promise.resolve(); await Promise.resolve();
  await assert.rejects(adapter.save("workspace", { afterLateCompletion: true }), /initialization was not confirmed/);
  assert.equal(h.values.size, 0);
  adapter.initializeIndexedWorkspace = async () => ({ authority: { status: "ok", value: {} }, migrated: false });
  adapter.compareAndWriteIndexedWorkspace = async () => {};
  await adapter.initialize([{ name: "workspace", fallback: {} }]);
  await adapter.save("workspace", { confirmedAfterReinitialize: true });
});
await check("ordinary IDB failure cannot redirect workspace saves into matching stale fallback", async () => {
  const h = sharedFallback(), adapter = h.browser();
  const prior = { version: 3, older: "preserved" };
  h.values.set(adapter.storageKey("workspace"), JSON.stringify(prior));
  await adapter.initialize([{ name: "workspace", fallback: {} }]);
  adapter.backend = "indexedDB"; adapter.indexedDb = {};
  adapter.writeIndexed = async () => { throw new Error("Synthetic ordinary IDB failure"); };
  await adapter.save("tags", { version: 3 });
  assert.equal(adapter.backend, "localStorage");
  await assert.rejects(adapter.save("workspace", { changed: true }), /ordinary IDB failure/);
  same(JSON.parse(h.values.get(adapter.storageKey("workspace"))), prior);
});


await check("workspace initialization refuses stale saves and overlapping initialization", async () => {
  const h = sharedFallback(), adapter = h.browser();
  await adapter.initialize([{ name: "workspace", fallback: { version: 3, old: true } }]);
  const old = adapter.readCurrent("workspace", {});
  adapter.indexedDb = {};
  adapter.initializeIndexedWorkspace = async () => ({
    authority: { status: "ok", value: { version: 3, concurrent: "preserved" } }, migrated: false,
  });
  adapter.readIndexed = async () => null;
  let release, writes = 0;
  adapter.writeIndexed = () => new Promise(resolve => { release = resolve; });
  const initializing = adapter.initialize([{ name: "workspace", fallback: {} }, { name: "tags", fallback: {} }]);
  for (let i = 0; !release && i < 20; i++) await Promise.resolve();
  assert.equal(typeof release, "function");
  const baseline = clone(adapter.workspacePlannedAuthority), current = adapter.readCurrent("workspace", {});
  await assert.rejects(adapter.save("workspace", old), /initialization is in progress/);
  await assert.rejects(adapter.initialize([{ name: "workspace", fallback: {} }]), /already in progress/);
  same(adapter.workspacePlannedAuthority, baseline);
  same(adapter.readCurrent("workspace", {}), current);
  assert.equal(h.values.size, 0);
  release(); await initializing;
  adapter.compareAndWriteIndexedWorkspace = async () => { writes++; };
  await adapter.save("workspace", { ...current, fresh: true });
  assert.equal(writes, 1);
});

configureUserStorageAdapter(createMemoryUserStorageAdapter());
console.log(JSON.stringify({ kind: "passage-writeup-persistence", status: "PASS", cases }));
