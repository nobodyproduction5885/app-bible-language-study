#!/usr/bin/env node

import assert from "node:assert/strict";
import { webcrypto } from "node:crypto";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { ApplicationPlatformStartupError, resolveApplicationPlatform } from "../app/src/platform/application-platform.js";
import { inspectGlobalTauri, TauriBridgeError } from "../app/src/platform/tauri-bridge.js";
import { createTauriDataAdapter } from "../app/src/platform/tauri-data.js";
import { createTauriFileService } from "../app/src/platform/tauri-files.js";
import { createTauriPhysicalPackServices } from "../app/src/platform/tauri-physical.js";
import { createTauriPlatform } from "../app/src/platform/tauri-platform.js";
import { createTauriRuntimeService } from "../app/src/platform/tauri-runtime.js";
import { createTauriUserStorageAdapter } from "../app/src/platform/tauri-user-storage.js";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

async function javascriptFiles(root) {
  const result = [];
  for (const entry of await fs.readdir(root, { withFileTypes: true })) {
    const candidate = path.join(root, entry.name);
    if (entry.isDirectory()) result.push(...await javascriptFiles(candidate));
    else if (entry.isFile() && /\.(?:js|mjs)$/.test(entry.name)) result.push(candidate);
  }
  return result;
}

// Production bridge access remains centralized. The one explicit Windows
// ACL-denial probe intentionally observes the injected bridge from isolated
// test-only WebDriver/CDP callbacks; do not exempt other application files.
const deniedWindowProbe = path.join(repoRoot, "app", "tools", "run-native-acl-denial.mjs");
const authorizedProbeReferences = [
  ["window.__TAURI__?.window?.getCurrentWindow?.()?.label", 2],
  ["window.__TAURI__?.core?.invoke", 2],
  ["window.__TAURI__.core.invoke(arguments[0],{})", 1],
  ["window.__TAURI__.core.invoke(command, {})", 1],
];
for (const file of await javascriptFiles(path.join(repoRoot, "app"))) {
  const source = await fs.readFile(file, "utf8");
  if (file.endsWith(`${path.sep}tauri-bridge.js`)) continue;
  if (file === deniedWindowProbe) {
    assert.match(source, /DENIED_WINDOW_LABEL/, "ACL probe must use the specifically denied window");
    assert.match(source, /assessDenialResult/, "ACL probe must verify native permission refusal");
    let unexpected = source;
    for (const [expression, expected] of authorizedProbeReferences) {
      const count = unexpected.split(expression).length - 1;
      assert.equal(count, expected,
        `The test-only ACL probe changed its approved Tauri bridge access: ${expression}`);
      unexpected = unexpected.split(expression).join("");
    }
    assert.equal(unexpected.includes("__TAURI__"), false,
      "Unreviewed Tauri global use was added to the test-only ACL probe");
    continue;
  }
  assert.equal(source.includes("__TAURI__"), false,
    `Direct Tauri global access escaped the bridge module: ${path.relative(repoRoot, file)}`);
}

assert.deepEqual(inspectGlobalTauri({}), { present: false, bridge: null });
assert.throws(() => inspectGlobalTauri({ __TAURI__: {} }), (error) => error instanceof TauriBridgeError && error.code === "malformed_tauri_bridge");
await assert.rejects(
  resolveApplicationPlatform({ windowObject: { __TAURI__: {} } }),
  (error) => error instanceof ApplicationPlatformStartupError && error.code === "malformed_tauri_bridge",
);

function createNativeHarness(options = {}) {
  const stores = options.stores || new Map();
  const nativeProfile = options.nativeProfile || "stable";
  const calls = [];
  const remainingWriteFailures = new Map(
    Object.entries(options.failWriteCounts || {}).map(([storeName, count]) => [storeName, Number(count)]),
  );
  const bridge = {
    async invoke(command, args = {}) {
      calls.push({ command, args: structuredClone(args) });
      if (command === "desktop_environment") {
        return {
          applicationId: "com.nobodyworld.bibleappreader",
          applicationVersion: "1.0.0",
          profileId: nativeProfile,
          persistentDataPath: `native-data/${nativeProfile}`,
          logsPath: "native-logs",
          temporaryPath: `native-temp/${nativeProfile}`,
          distributionPath: "packaged-assets",
        };
      }
      if (command === "read_user_store") {
        const key = `${nativeProfile}:${args.storeId}`;
        if (options.corruptStore === args.storeId && !stores.has(key)) return { status: "corrupt", temporaryFiles: 1 };
        return stores.has(key) ? { status: "ok", value: structuredClone(stores.get(key)), temporaryFiles: 0 } : { status: "missing", temporaryFiles: 0 };
      }
      if (command === "write_user_store") {
        const remainingFailures = remainingWriteFailures.get(args.storeId) || 0;
        if (options.failWrite || remainingFailures > 0) {
          if (remainingFailures > 0) remainingWriteFailures.set(args.storeId, remainingFailures - 1);
          throw Object.assign(new Error("C:\\private\\owner\\denied"), { code: "write_failed" });
        }
        const key = nativeProfile + ":" + args.storeId;
        if (args.storeId === "workspace" && args.recoverCorrupt && !Object.hasOwn(args, "expected") &&
            (options.corruptStore !== "workspace" || stores.has(key))) {
          throw Object.assign(new Error("Workspace recovery is stale. Reload before recovering saved data."), { code: "store_conflict" });
        }
        if (Object.hasOwn(args, "expected")) {
          const current = stores.has(key) ? { status: "ok", value: stores.get(key) } : { status: "missing" };
          if (JSON.stringify(current) !== JSON.stringify(args.expected)) {
            throw Object.assign(new Error("Workspace changed in another window. Reload before saving."), { code: "store_conflict" });
          }
        }
        stores.set(key, structuredClone(args.value));
        return { status: "saved", recoveredCorrupt: Boolean(args.recoverCorrupt) };
      }
      if (command === "native_flush_status") return { status: "flushed", profileId: nativeProfile, pendingWrites: args.pendingWrites };
      if (command === "read_packaged_data") return { status: "ok", text: '{"ok":true}', mediaType: "application/json; charset=utf-8" };
      if (command === "save_backup") return options.saveResult || { status: "cancelled" };
      if (command === "open_backup") {
        if (options.openError) throw options.openError;
        return options.openResult || { status: "cancelled" };
      }
      if (command === "open_external_url") return null;
      throw new Error(`Unexpected native command: ${command}`);
    },
  };
  return { bridge, calls, stores };
}

const definitions = [
  { name: "tags", fallback: { version: 1, records: {} } },
  { name: "workspace", fallback: { version: 1 } },
];
const shared = new Map();
const stableHarness = createNativeHarness({ stores: shared });
const labHarness = createNativeHarness({ stores: shared, nativeProfile: "lab" });
const stableStorage = createTauriUserStorageAdapter({ bridge: stableHarness.bridge, profileId: "stable" });
const labStorage = createTauriUserStorageAdapter({ bridge: labHarness.bridge, profileId: "lab" });
await stableStorage.initialize(definitions);
await labStorage.initialize(definitions);
let nativeSelfNotifications = 0;
stableStorage.listen(() => { nativeSelfNotifications += 1; });
stableStorage.save("tags", { version: 1, records: { stable: true } });
labStorage.save("tags", { version: 1, records: { lab: true } });
assert.equal((await stableStorage.flush()).status, "flushed");
assert.equal((await labStorage.flush()).status, "flushed");
assert.equal(nativeSelfNotifications, 0, "A native write in the current window must not masquerade as another-window activity");
assert.equal(shared.get("stable:tags").records.lab, undefined);
assert.equal(shared.get("lab:tags").records.stable, undefined);
assert.equal(stableStorage.identities.notificationChannel, "bibleapp:native:stable:user-data");
assert.equal(labStorage.identities.notificationChannel, "bibleapp:native:lab:user-data");

// Independent adapters cannot overwrite each other's durable workspace, even
// when a later ordinary route save follows the refused write-up operation.
const workspaceShared = new Map([["stable:workspace", { legacy: "preserved" }]]);
const writerHarness = createNativeHarness({ stores: workspaceShared });
const staleHarness = createNativeHarness({ stores: workspaceShared });
const writer = createTauriUserStorageAdapter({ bridge: writerHarness.bridge });
const staleWriter = createTauriUserStorageAdapter({ bridge: staleHarness.bridge });
await writer.initialize(definitions);
await staleWriter.initialize(definitions);
const one = { version: 1, legacy: "preserved", passage_writeups: { one: { body: "Synthetic Hebrew שלום Greek λόγος" } } };
const two = { ...one, last_reader_route: "#/read/bsb/john/1/1" };
const firstWrite = writer.save("workspace", one);
const secondWrite = writer.save("workspace", two);
await Promise.all([firstWrite, secondWrite]);
const writerCalls = writerHarness.calls.filter(call => call.command === "write_user_store");
assert.deepEqual(writerCalls.map(call => call.args.expected), [
  { status: "ok", value: { legacy: "preserved" } }, { status: "ok", value: one },
], "Queued writes bind raw durable predecessors, without invented fallback fields");
await assert.rejects(staleWriter.save("workspace", { version: 1, passage_writeups: {} }), /changed in another window/);
await assert.rejects(staleWriter.save("workspace", { version: 1, last_reader_route: "#/read/bsb/psalms/1" }), /changed in another window/);
await assert.rejects(staleWriter.flushOrdinary(), /changed in another window/);
assert.deepEqual(workspaceShared.get("stable:workspace"), two);
assert.equal(staleHarness.calls.filter(call => call.command === "write_user_store").length, 1,
  "A conflicted queue cannot retry against an invented new authority");
await staleWriter.initialize(definitions);
await staleWriter.save("workspace", { ...two, reloaded: true });
assert.equal(workspaceShared.get("stable:workspace").reloaded, true);

for (const present of [false, true]) {
  const stores = new Map(present ? [["stable:workspace", null]] : []);
  const harness = createNativeHarness({ stores });
  const storage = createTauriUserStorageAdapter({ bridge: harness.bridge });
  await storage.initialize(definitions);
  await storage.save("workspace", { version: 1 });
  assert.deepEqual(harness.calls.find(call => call.command === "write_user_store").args.expected,
    present ? { status: "ok", value: null } : { status: "missing" });
}
const blockedWorkspaceHarness = createNativeHarness({ corruptStore: "workspace" });
const blockedWorkspace = createTauriUserStorageAdapter({ bridge: blockedWorkspaceHarness.bridge });
await blockedWorkspace.initialize(definitions);
await assert.rejects(blockedWorkspace.save("workspace", { version: 1 }), /preserved corrupt/);
blockedWorkspace.beginRecovery(["workspace"]);
await blockedWorkspace.save("workspace", { version: 1, recovered: true });
const recoveryWrite = blockedWorkspaceHarness.calls.find(call => call.command === "write_user_store");
assert.equal(recoveryWrite.args.recoverCorrupt, true);
assert.equal(Object.hasOwn(recoveryWrite.args, "expected"), false);
await blockedWorkspace.save("workspace", { version: 1, recovered: true, next: true });
assert.deepEqual(blockedWorkspaceHarness.calls.filter(call => call.command === "write_user_store").at(-1).args.expected,
  { status: "ok", value: { version: 1, recovered: true } });

const repairedStores = new Map();
const firstRecoveryHarness = createNativeHarness({ stores: repairedStores, corruptStore: "workspace" });
const staleRecoveryHarness = createNativeHarness({ stores: repairedStores, corruptStore: "workspace" });
const firstRecovery = createTauriUserStorageAdapter({ bridge: firstRecoveryHarness.bridge });
const staleRecovery = createTauriUserStorageAdapter({ bridge: staleRecoveryHarness.bridge });
await firstRecovery.initialize(definitions);
await staleRecovery.initialize(definitions);
firstRecovery.beginRecovery(["workspace"]);
staleRecovery.beginRecovery(["workspace"]);
await firstRecovery.save("workspace", { version: 1, repaired: "other writer" });
await assert.rejects(staleRecovery.save("workspace", { version: 1, repaired: "stale writer" }), /recovery is stale/);
assert.deepEqual(repairedStores.get("stable:workspace"), { version: 1, repaired: "other writer" });

const initializingHarness = createNativeHarness({ stores: new Map([["stable:workspace", { version: 1, before: true }]]) });
let holdLaterRead = false, releaseLaterRead, signalLaterRead;
const laterRead = new Promise(resolve => { signalLaterRead = resolve; });
const initializingStorage = createTauriUserStorageAdapter({ bridge: { async invoke(command, args) {
  if (holdLaterRead && command === "read_user_store" && args.storeId === "tags") {
    signalLaterRead();
    await new Promise(resolve => { releaseLaterRead = resolve; });
  }
  return initializingHarness.bridge.invoke(command, args);
} } });
await initializingStorage.initialize(definitions);
initializingHarness.stores.set("stable:workspace", { version: 1, refreshed: true });
holdLaterRead = true;
const reinitializing = initializingStorage.initialize([...definitions].reverse());
await laterRead;
const initializingCache = initializingStorage.readCurrent("workspace");
const initializingExpected = structuredClone(initializingStorage.workspacePlannedAuthority);
assert.throws(() => initializingStorage.save("workspace", { version: 1, stale: true }), /initializing/);
assert.deepEqual(initializingStorage.readCurrent("workspace"), initializingCache);
assert.deepEqual(initializingStorage.workspacePlannedAuthority, initializingExpected);
await assert.rejects(initializingStorage.initialize(definitions), /already initializing/);
releaseLaterRead();
await reinitializing;
holdLaterRead = false;
await initializingStorage.save("workspace", { version: 1, refreshed: true, after: true });
assert.equal(initializingHarness.stores.get("stable:workspace").after, true);

const partialInitHarness = createNativeHarness({ stores: new Map([["stable:workspace", { newer: "preserved" }]]) });
let failLaterInit = true;
const partialInitStorage = createTauriUserStorageAdapter({ bridge: { async invoke(command, args) {
  if (failLaterInit && command === "read_user_store" && args.storeId === "tags") {
    throw new Error("Synthetic later native read failed");
  }
  return partialInitHarness.bridge.invoke(command, args);
} } });
await assert.rejects(partialInitStorage.initialize([...definitions].reverse()), /later native read failed/);
await assert.rejects(partialInitStorage.save("workspace", { stale: true }), /later native read failed/);
assert.equal(partialInitHarness.calls.filter(call => call.command === "write_user_store").length, 0);
assert.deepEqual(partialInitHarness.stores.get("stable:workspace"), { newer: "preserved" });
failLaterInit = false;
await partialInitStorage.initialize(definitions);
await partialInitStorage.save("workspace", { newer: "preserved", after: true });
assert.equal(partialInitHarness.stores.get("stable:workspace").after, true);

const failingStorage = createTauriUserStorageAdapter({ bridge: createNativeHarness({ failWrite: true }).bridge, profileId: "stable" });
await failingStorage.initialize(definitions);
failingStorage.save("tags", { version: 1, records: { unsafe: true } });
await assert.rejects(failingStorage.flush(), /\[local path\]/);
assert.equal(failingStorage.status().failure.includes("private"), false, "Native errors must not disclose selected local paths");

const stickyHarness = createNativeHarness({ failWriteCounts: { tags: 1 } });
const stickyStorage = createTauriUserStorageAdapter({ bridge: stickyHarness.bridge, profileId: "stable" });
await stickyStorage.initialize(definitions);
stickyStorage.save("tags", { version: 1, records: { first_attempt: true } });
stickyStorage.save("workspace", { version: 1, last_reader_route: "#/read/bsb/psalms/23" });
await assert.rejects(stickyStorage.flush(), /tags: \[local path\]/);
assert.equal(stickyHarness.stores.has("stable:tags"), false, "A failed store must remain visibly unsaved");
assert.equal(stickyHarness.stores.get("stable:workspace").last_reader_route, "#/read/bsb/psalms/23");
assert.deepEqual(stickyStorage.status().unresolvedWriteStores, ["tags"]);
stickyStorage.save("tags", { version: 1, records: { retry_succeeded: true } });
assert.equal((await stickyStorage.flush()).status, "flushed");
assert.equal(stickyHarness.stores.get("stable:tags").records.retry_succeeded, true);
assert.deepEqual(stickyStorage.status().unresolvedWriteStores, []);
assert.equal(stickyStorage.status().failure, null);

const corruptHarness = createNativeHarness({ corruptStore: "tags" });
const corruptStorage = createTauriUserStorageAdapter({ bridge: corruptHarness.bridge, profileId: "stable" });
const corruptInit = await corruptStorage.initialize(definitions);
assert.deepEqual(corruptInit.blockedStores, ["tags"]);
corruptStorage.save("tags", { version: 1, records: { ordinary: true } });
await assert.rejects(corruptStorage.flush(), /preserved corrupt native data/);
corruptStorage.beginRecovery(["tags"]);
corruptStorage.save("tags", { version: 1, records: { recovered: true } });
await corruptStorage.flush();
assert.equal(corruptHarness.stores.get("stable:tags").records.recovered, true);

const recoveryHarness = createNativeHarness({ corruptStore: "tags", failWriteCounts: { tags: 1 } });
const recoveryStorage = createTauriUserStorageAdapter({ bridge: recoveryHarness.bridge, profileId: "stable" });
await recoveryStorage.initialize(definitions);
recoveryStorage.beginRecovery(["tags"]);
recoveryStorage.save("tags", { version: 1, records: { failed_recovery: true } });
await assert.rejects(recoveryStorage.flush(), /tags: \[local path\]/);
assert.deepEqual(recoveryStorage.status().recoveryStores, [], "A failed recovery write must consume its authorization");
recoveryStorage.save("tags", { version: 1, records: { unauthorized_retry: true } });
await assert.rejects(recoveryStorage.flush(), /preserved corrupt native data/);
assert.equal(recoveryHarness.stores.has("stable:tags"), false);
recoveryStorage.beginRecovery(["tags"]);
recoveryStorage.save("tags", { version: 1, records: { authorized_retry: true } });
assert.equal((await recoveryStorage.flush()).status, "flushed");
assert.equal(recoveryHarness.stores.get("stable:tags").records.authorized_retry, true);
assert.deepEqual(recoveryStorage.status().unresolvedWriteStores, []);

const queuedRecoveryHarness = createNativeHarness({ corruptStore: "tags", failWriteCounts: { tags: 1 } });
const queuedRecoveryStorage = createTauriUserStorageAdapter({ bridge: queuedRecoveryHarness.bridge, profileId: "stable" });
await queuedRecoveryStorage.initialize(definitions);
queuedRecoveryStorage.beginRecovery(["tags"]);
queuedRecoveryStorage.save("tags", { version: 1, records: { failed_recovery: true } });
queuedRecoveryStorage.save("tags", { version: 1, records: { unauthorized_queued_retry: true } });
await assert.rejects(queuedRecoveryStorage.flush(), /preserved corrupt native data/);
assert.equal(
  queuedRecoveryHarness.stores.has("stable:tags"),
  false,
  "A second queued write must not reuse the first recovery authorization",
);
assert.deepEqual(queuedRecoveryStorage.status().recoveryStores, []);
assert.deepEqual(queuedRecoveryStorage.status().unresolvedWriteStores, ["tags"]);

const fileHarness = createNativeHarness();
const fileService = createTauriFileService({ bridge: fileHarness.bridge, windowObject: { navigator: {} } });
assert.deepEqual(await fileService.saveTextFile({ text: "{}", suggestedName: "../owner:backup" }), { status: "cancelled" });
assert.equal(fileHarness.calls.at(-1).args.suggestedName, "..-owner-backup.json");
assert.deepEqual(await fileService.openTextFile(), { status: "cancelled" });
assert.equal((await fileService.readTextFile()).code, "path_read_prohibited");
const validBackupText = '{"kind":"bibleapp:user-data","version":3,"stores":{}}';
const validFileService = createTauriFileService({
  bridge: createNativeHarness({ openResult: { status: "opened", name: "portable.json", text: validBackupText } }).bridge,
  windowObject: { navigator: {} },
});
assert.deepEqual(await validFileService.openTextFile(), { status: "opened", name: "portable.json", text: validBackupText });
const beforeInvalidOpen = structuredClone(Object.fromEntries(shared));
const invalidFileService = createTauriFileService({
  bridge: createNativeHarness({ openError: Object.assign(new Error("Invalid backup."), { code: "backup_contract_invalid" }) }).bridge,
  windowObject: { navigator: {} },
});
assert.equal((await invalidFileService.openTextFile()).code, "backup_contract_invalid");
assert.deepEqual(Object.fromEntries(shared), beforeInvalidOpen, "A rejected native backup Open must not mutate user stores");

const dataHarness = createNativeHarness();
const data = createTauriDataAdapter({
  baseUrl: "http://tauri.localhost/",
  bridge: dataHarness.bridge,
});
assert.deepEqual(await data.fetchJson("data/manifest.json"), { ok: true });
assert.deepEqual(dataHarness.calls.at(-1), { command: "read_packaged_data", args: { relativePath: "data/manifest.json" } });
for (const rejected of ["https://example.com/data.json", "../data.json", "/data/manifest.json", "data/../manifest.json", "file:///owner/private.json"]) {
  await assert.rejects(data.fetchJson(rejected), /packaged data/i);
}

for (const profileId of ["stable", "lab"]) {
  const physical = createTauriPhysicalPackServices({ profileId, cryptoObject: webcrypto, baseUrl: "http://tauri.localhost/" });
  assert.equal(physical.management.mode, "bundled_static_data");
  assert.equal(physical.management.supported, false);
  assert.equal(physical.byteStoreIdentityPrefix, `bibleapp-pack:native-${profileId}:`);
  assert.deepEqual(await physical.bytes.listStoreIdentities(), []);
  await assert.rejects(physical.source.fetch("https://example.com"), (error) => error.code === "native_physical_packs_not_supported");
}

// Manual backups flush first, reject overlapping starts and leave the window open.
{
  const order = [];
  let rejectFlush = true;
  const body = { inert: false };
  const service = createTauriRuntimeService({
    windowObject: { document: { body } },
    userStorage: { async flush() {
      order.push("flush");
      if (rejectFlush) throw new Error("Pending edit");
    } },
    bridge: {
      async invoke(command, args) {
        assert.deepEqual(args, { request: { action: "backup" } });
        order.push(command);
        return { ready: true, manual: { locations: {} } };
      },
      async destroyCurrentWindow() { assert.fail("Back Up Now cannot close the reader"); },
    },
  });
  const start = () => service.backupHistory({ action: "backup" });
  await assert.rejects(start(), /Pending edit/);
  assert.deepEqual(order, ["flush"]);
  rejectFlush = false;
  const pending = start();
  await assert.rejects(start(), /already starting/);
  await pending;
  assert.deepEqual(order, ["flush", "flush", "backup_history"]);
  assert.equal(body.inert, false);
  assert.equal(service.closing, false);
}

// Backup history must flush all drafts and receive a ready signal before shutdown.
for (const failure of ["flush", "invoke", "ready", null]) {
  const order = [];
  const body = { inert: false };
  const runtime = createTauriRuntimeService({
    windowObject: { document: { body } },
    userStorage: { async flush() {
      order.push("flush");
      if (failure === "flush") throw new Error("Unsaved draft");
    } },
    bridge: {
      async invoke(name) {
        order.push(name);
        assert.equal(body.inert, true);
        return failure === "invoke" ? { error: "Damaged copy" } : { ready: failure !== "ready" };
      },
      async destroyCurrentWindow() { order.push("close"); },
    },
  });
  const pending = runtime.backupHistory({ action: "restore" });
  if (failure) {
    await assert.rejects(pending);
    assert.equal(body.inert, false);
    assert.equal(runtime.closing, false);
    assert.deepEqual(order, failure === "flush" ? ["flush"] : ["flush", "backup_history"]);
  } else {
    await pending;
    assert.deepEqual(order, ["flush", "backup_history", "close"]);
  }
}

let closeListener = null;
let destroyed = 0;
let contextPrevented = false;
const runtimeStorage = { save() {}, async flush() { return { status: "flushed" }; } };
const runtime = createTauriRuntimeService({
  bridge: {
    invoke: async () => null,
    onCloseRequested: async (listener) => { closeListener = listener; return () => {}; },
    destroyCurrentWindow: async () => { destroyed += 1; },
  },
  userStorage: runtimeStorage,
  windowObject: {
    location: { href: "http://tauri.localhost/", hash: "" },
    history: { state: null, replaceState(_state, _unused, hash) { this.restored = hash; } },
    confirm: () => false,
  },
});
const listeners = new Map();
const fakeDocument = {
  documentElement: { dataset: {} },
  addEventListener(type, listener) { listeners.set(type, listener); },
};
await runtime.start({ documentObject: fakeDocument });
listeners.get("contextmenu")({ preventDefault() { contextPrevented = true; } });
assert.equal(contextPrevented, true);
await closeListener({ preventDefault() {} });
assert.equal(destroyed, 1, "A successful bounded flush must precede native window destruction");

let blockedCloseListener = null;
let blockedDestroyed = 0;
let flushShouldFail = true;
let closeConfirmations = 0;
const blockedRuntime = createTauriRuntimeService({
  bridge: {
    invoke: async () => null,
    onCloseRequested: async (listener) => { blockedCloseListener = listener; return () => {}; },
    destroyCurrentWindow: async () => { blockedDestroyed += 1; },
  },
  userStorage: {
    save() {},
    async flush() {
      if (flushShouldFail) throw new Error("tags: [local path]");
      return { status: "flushed" };
    },
  },
  windowObject: {
    location: { href: "http://tauri.localhost/", hash: "" },
    history: { state: null, replaceState() {} },
    confirm() {
      closeConfirmations += 1;
      return false;
    },
  },
});
await blockedRuntime.start({
  documentObject: {
    addEventListener() {},
  },
});
await blockedCloseListener({ preventDefault() {} });
assert.equal(blockedDestroyed, 0, "A rejected native flush must keep the window open when the user declines data loss");
assert.equal(closeConfirmations, 1);
flushShouldFail = false;
await blockedCloseListener({ preventDefault() {} });
assert.equal(blockedDestroyed, 1, "A later successful flush must allow a new close request to complete");

const platformHarness = createNativeHarness({ nativeProfile: "lab" });
const platformWindow = {
  location: { href: "http://tauri.localhost/?profile=stable", hash: "" },
  document: { baseURI: "http://tauri.localhost/" },
  fetch: async () => new Response("{}", { status: 200 }),
  crypto: webcrypto,
  navigator: {},
  Blob,
  URL,
};
const platform = await createTauriPlatform({ windowObject: platformWindow, bridge: platformHarness.bridge });
assert.equal(platform.kind, "tauri-windows");
assert.equal(platform.profile.id, "lab");
assert.equal(platform.environment.profileId, "lab");
assert.equal(platform.environment.persistentDataPath, "native-data/lab");
assert.deepEqual(platformHarness.calls[0], { command: "desktop_environment", args: {} });
assert.equal(platform.files.nativeDialogs, true);
assert.equal((await platform.userStorage.initialize(definitions)).backend, "native-json");
assert.equal(platformHarness.calls.at(-1).args.profileId, undefined, "Native storage must not accept a frontend-selected profile");
await assert.rejects(
  createTauriPlatform({ windowObject: platformWindow, bridge: createNativeHarness({ nativeProfile: "unsupported" }).bridge }),
  /unsupported startup profile/,
);
const currentWindow = { onCloseRequested: async () => () => {}, destroy: async () => {} };
const resolvedPlatform = await resolveApplicationPlatform({
  windowObject: {
    ...platformWindow,
    __TAURI__: {
      core: { invoke: platformHarness.bridge.invoke },
      window: { getCurrentWindow: () => currentWindow },
    },
  },
});
assert.equal(resolvedPlatform.kind, "tauri-windows", "A complete bridge must select the Tauri platform");

console.log(JSON.stringify({
  desktop_platform_contracts: "PASS",
  browser_detection_without_tauri: "PASS",
  stable_lab_native_isolation: "PASS",
  native_selected_startup_profile: "PASS",
  native_workspace_raw_compare_and_save: "PASS",
  native_workspace_stale_writer_and_queued_route_refusal: "PASS",
  native_write_failures_stay_sticky_until_same_store_retry: "PASS",
  recovery_authorization_is_one_shot: "PASS",
  queued_recovery_cannot_reuse_authorization: "PASS",
  corruption_recovery_gate: "PASS",
  native_dialog_cancellation: "PASS",
  native_backup_open_and_atomic_rejection: "PASS",
  packaged_data_boundary: "PASS",
  bundled_physical_mode: "PASS",
  bounded_close_flush: "PASS",
  failed_flush_blocks_close_until_retry: "PASS",
}, null, 2));
