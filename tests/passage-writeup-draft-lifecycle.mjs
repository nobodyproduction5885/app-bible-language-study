import assert from "node:assert/strict";
import {
  queuePassageWriteupWorkspaceWrite, drainPassageWriteupWorkspaceWrites,
  registerPassageWriteupDraftEditor, flushPassageWriteupDrafts,
  hasUnconfirmedPassageWriteupDrafts, installPassageWriteupUnloadGuard,
} from "../app/src/passage-writeup-draft-lifecycle.js";
import { createTauriRuntimeService } from "../app/src/platform/tauri-runtime.js";
import { createUserDataPortability } from "../app/src/user-data-portability.js";
import { configureUserStorageAdapter, createUserDataExport } from "../app/src/stores.js";
import { createMemoryUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";

const deferred = () => { let resolve; const promise = new Promise(r => { resolve = r; }); return { promise, resolve }; };
const listeners = new Map();
const uninstall = installPassageWriteupUnloadGuard({
  addEventListener: (name, fn) => listeners.set(name, fn),
  removeEventListener: name => listeners.delete(name),
});
let dirty = true, pending = Promise.resolve(), flushCalls = 0;
const editor = registerPassageWriteupDraftEditor({
  flush() { flushCalls++; return pending; }, hasUnconfirmedChanges: () => dirty,
});
let prevented = 0;
listeners.get("beforeunload")({ preventDefault() { prevented++; } });
assert.equal(prevented, 1, "Unconfirmed input warns before browser unload");
editor.detach();
assert.equal(hasUnconfirmedPassageWriteupDrafts(), true, "Detached dirty editors remain protected");
const barrier = deferred(), entered = deferred(), order = [];
pending = queuePassageWriteupWorkspaceWrite(async () => {
  entered.resolve(); await barrier.promise; order.push("draft"); dirty = false; editor.settled();
});
await entered.promise;
let flushed = false;
const flushing = flushPassageWriteupDrafts().then(() => { flushed = true; });
await Promise.resolve();
assert.equal(flushed, false, "Flush waits for editor work not yet at the adapter");
barrier.resolve(); await flushing;
assert.equal(hasUnconfirmedPassageWriteupDrafts(), false);
listeners.get("beforeunload")({ preventDefault() { prevented++; } });
assert.equal(prevented, 1, "A confirmed Draft never prompts before unload");
const completedCalls = flushCalls; await flushPassageWriteupDrafts();
assert.equal(flushCalls, completedCalls, "Completed detached flushers are removed");
uninstall(); assert.equal(listeners.size, 0);

let failedDirty = true;
const failed = registerPassageWriteupDraftEditor({
  flush: () => Promise.reject(new Error("Synthetic draft conflict")),
  hasUnconfirmedChanges: () => failedDirty,
});
failed.detach();
await assert.rejects(flushPassageWriteupDrafts(), /draft conflict/);
assert.equal(hasUnconfirmedPassageWriteupDrafts(), true);
let close, destroyed = 0, confirms = 0, storageFlushes = 0;
const runtime = createTauriRuntimeService({
  bridge: { onCloseRequested: async fn => { close = fn; }, destroyCurrentWindow: async () => { destroyed++; } },
  userStorage: { save: async () => {}, flush: async () => { storageFlushes++; } },
  windowObject: { confirm() { confirms++; return true; }, alert() {} },
});
await runtime.start({ documentObject: { addEventListener() {} } });
await close({ preventDefault() {} });
assert.equal(destroyed, 0, "An unconfirmed draft cannot be lost through native close");
assert.equal(confirms, 0); assert.equal(storageFlushes, 0);
failedDirty = false; failed.settled();

const nativeBarrier = deferred(), nativeEntered = deferred();
let nativeDirty = true;
const state = { workspaceStore: { version: 1, before: true } };
let nativePending;
const nativeEditor = registerPassageWriteupDraftEditor({
  flush: () => nativePending, hasUnconfirmedChanges: () => nativeDirty,
});
nativePending = queuePassageWriteupWorkspaceWrite(async () => {
  nativeEntered.resolve(); await nativeBarrier.promise;
  state.workspaceStore = { ...state.workspaceStore, durableDraft: "Synthetic note" };
  nativeDirty = false;
});
await nativeEntered.promise;
const routeWrites = [];
runtime.storage.save = async (name, value) => { routeWrites.push(structuredClone(value)); };
assert.equal(runtime.persistRoute(state, "#/read/bsb/john/1/2"), true);
assert.equal(state.workspaceStore.last_reader_route, undefined, "Route cannot mutate a draft's workspace in flight");
let closed = false;
const closing = close({ preventDefault() {} }).then(() => { closed = true; });
await Promise.resolve(); assert.equal(closed, false); assert.equal(destroyed, 0);
nativeBarrier.resolve(); await closing;
assert.equal(routeWrites[0].durableDraft, "Synthetic note", "Route snapshots the workspace after draft confirmation");
assert.equal(routeWrites[0].last_reader_route, "#/read/bsb/john/1/2");
assert.equal(destroyed, 1); assert.equal(storageFlushes, 1);
nativeEditor.detach(); await drainPassageWriteupWorkspaceWrites();

const finalFlush = deferred(), enteredFinalFlush = deferred();
let lateDirty = false, lateClose, lateDestroyed = 0;
const lateEditor = registerPassageWriteupDraftEditor({ flush: async () => {}, hasUnconfirmedChanges: () => lateDirty });
const nativeBody = { inert: false };
const lateRuntime = createTauriRuntimeService({
  bridge: { onCloseRequested: async callback => { lateClose = callback; }, destroyCurrentWindow: async () => { lateDestroyed++; } },
  userStorage: { flush: async () => { enteredFinalFlush.resolve(); await finalFlush.promise; } },
  windowObject: { alert() {}, confirm() { throw new Error("Unconfirmed draft must remain open"); } },
});
await lateRuntime.start({ documentObject: { body: nativeBody, addEventListener() {} } });
const lateClosing = lateClose({ preventDefault() {} });
await enteredFinalFlush.promise;
assert.equal(nativeBody.inert, true, "Authoring cannot accept fresh physical input while native close is flushing");
lateDirty = true; finalFlush.resolve(); await lateClosing;
assert.equal(lateDestroyed, 0, "A late programmatic edit during native IPC cannot be destroyed");
assert.equal(nativeBody.inert, false, "Failed close restores ordinary authoring");
lateDirty = false; lateEditor.detach();
await lateClose({ preventDefault() {} });
assert.equal(lateDestroyed, 1, "Confirmed recovery permits a later close");

const portableStorage = createMemoryUserStorageAdapter();
configureUserStorageAdapter(portableStorage);
const portableState = {}; createUserDataExport(portableState);
const portableBarrier = deferred(); let portableDirty = true;
const portablePending = queuePassageWriteupWorkspaceWrite(async () => {
  await portableBarrier.promise;
  portableState.workspaceStore.future_owner_field = { body: "Synthetic durable draft snapshot" };
  portableDirty = false;
});
const portableEditor = registerPassageWriteupDraftEditor({
  flush: () => portablePending, hasUnconfirmedChanges: () => portableDirty,
});
const portability = createUserDataPortability({ profile: "stable", state: portableState });
let exported = false;
const exporting = portability.exportBackupConfirmed().then(value => { exported = true; return value; });
await Promise.resolve(); assert.equal(exported, false);
portableBarrier.resolve();
const backup = await exporting;
assert.deepEqual(backup.stores.workspace.future_owner_field,
  { body: "Synthetic durable draft snapshot" }, "Backup observes the confirmed latest editor snapshot");
portableEditor.detach();
const olderBackup = structuredClone(backup);
const importBarrier = deferred(); let importDirty = true, imported = false;
const importPending = queuePassageWriteupWorkspaceWrite(async () => {
  await importBarrier.promise;
  portableState.workspaceStore.future_owner_field.body = "Synthetic edit immediately before restore";
  importDirty = false;
});
const importEditor = registerPassageWriteupDraftEditor({
  flush: () => importPending, hasUnconfirmedChanges: () => importDirty,
});
const importing = portability.importBackup(olderBackup, "replace").then(() => { imported = true; });
await Promise.resolve(); assert.equal(imported, false);
importBarrier.resolve(); await importing;
const recovery = portableStorage.current.get("importBackups").backups.at(-1).exported_user_data;
assert.equal(recovery.stores.workspace.future_owner_field.body,
  "Synthetic edit immediately before restore", "Recovery snapshot includes input queued before import");
importEditor.detach();
const deniedExport = createUserDataPortability({ profile: "stable", state: portableState,
  flushOrdinary: async () => { throw new Error("Synthetic storage confirmation failure"); },
});
await assert.rejects(deniedExport.exportBackupConfirmed(), /storage confirmation failure/);
console.log("PASS: draft transitions, unload, native close/route ordering and confirmed backup/recovery snapshots");
