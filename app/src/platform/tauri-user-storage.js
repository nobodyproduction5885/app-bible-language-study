import { storageIdentitiesForProfile, USER_STORE_NAMES } from "./storage-identities.js";

const ALLOWED_STORES = new Set(Object.values(USER_STORE_NAMES));

function clone(value) {
  if (value == null) return value;
  return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function mergeFallback(fallback, value) {
  if (value == null) return clone(fallback);
  if (fallback && typeof fallback === "object" && !Array.isArray(fallback) && value && typeof value === "object" && !Array.isArray(value)) {
    return { ...clone(fallback), ...clone(value) };
  }
  return clone(value);
}

function safeMessage(error, fallback) {
  const message = String(error?.message || fallback || "Native user storage failed.");
  return message.replace(/[A-Za-z]:[\\/][^\s;]+/g, "[local path]").slice(0, 400);
}

export class TauriUserStorageAdapter {
  constructor(options = {}) {
    if (!options.bridge?.invoke) throw new TypeError("A validated Tauri command bridge is required.");
    this.bridge = options.bridge;
    this.profileId = options.profileId === "lab" ? "lab" : "stable";
    const browserIdentities = storageIdentitiesForProfile(this.profileId);
    this.identities = Object.freeze({
      ...browserIdentities,
      userDatabase: `native-json:${this.profileId}`,
      userObjectStore: "versioned-json-files",
      notificationChannel: `bibleapp:native:${this.profileId}:user-data`,
      physicalRegistryDatabase: `bundled-only:${this.profileId}`,
      physicalBytePrefix: `bibleapp-pack:native-${this.profileId}:`,
    });
    this.current = new Map();
    this.listeners = new Set();
    this.blockedStores = new Set();
    this.recoveryStores = new Set();
    this.unresolvedWriteFailures = new Map();
    this.pending = new Set();
    this.queue = Promise.resolve();
    this.failure = null;
    this.temporaryFiles = 0;
    this.workspaceAuthority = null;
    this.workspacePlannedAuthority = null;
    this.workspaceWriteFailure = null;
    this.initializing = false;
  }

  assertStore(storeName) {
    if (!ALLOWED_STORES.has(storeName)) throw new TypeError(`Unknown native logical store: ${storeName}`);
    if (storeName === USER_STORE_NAMES.theoryWorkingSet && this.profileId !== "lab") throw new TypeError("Theory working-set storage requires Lab.");
  }

  async readStrict(storeName) {
    this.assertStore(storeName);
    if (storeName !== USER_STORE_NAMES.theoryWorkingSet) throw new TypeError("Unsupported strict logical store.");
    const response = await this.bridge.invoke("read_user_store", { storeId: storeName });
    if (!["ok", "missing", "corrupt"].includes(response?.status)) throw new Error("Invalid native theory read status.");
    if (response.status === "corrupt") this.preserveCorrupt(storeName);
    if (response.status === "ok") this.current.set(storeName, clone(response.value));
    return { status: response.status, ...(response.status === "ok" ? { value: clone(response.value) } : {}) };
  }

  preserveCorrupt(storeName) {
    this.assertStore(storeName);
    if (storeName !== USER_STORE_NAMES.theoryWorkingSet) throw new TypeError("Unsupported strict logical store.");
    this.blockedStores.add(storeName);
  }

  unresolvedFailureMessage() {
    if (!this.unresolvedWriteFailures.size) return null;
    return [...this.unresolvedWriteFailures.entries()]
      .sort(([left], [right]) => left.localeCompare(right))
      .map(([storeName, message]) => `${storeName}: ${message}`)
      .join("; ");
  }

  async initialize(definitions) {
    if (this.initializing) throw new Error("Native user storage is already initializing.");
    this.initializing = true;
    try {
      await this.queue;
      // Validate the complete request before any native read.
      for (const definition of definitions) {
        this.assertStore(definition.name);
        if (definition.name === USER_STORE_NAMES.theoryWorkingSet) throw new TypeError("Use the strict Lab theory reader.");
      }
      const values = {};
      const diagnostics = [];
      for (const definition of definitions) {
        this.assertStore(definition.name);
        const response = await this.bridge.invoke("read_user_store", {
          storeId: definition.name,
        });
        this.temporaryFiles += Number(response?.temporaryFiles || 0);
        if (response?.status === "ok") {
          values[definition.name] = mergeFallback(definition.fallback, response.value);
        } else if (response?.status === "missing") {
          values[definition.name] = clone(definition.fallback);
        } else if (response?.status === "corrupt") {
          values[definition.name] = clone(definition.fallback);
          this.blockedStores.add(definition.name);
          diagnostics.push(`${definition.name}: existing native data is malformed and was preserved`);
        } else {
          throw new Error(`Native storage returned an invalid read status for ${definition.name}.`);
        }
        if (definition.name === USER_STORE_NAMES.workspace) {
          // Keep raw native authority separate from the in-memory fallback merge.
          const authority = response.status === "ok"
            ? { status: "ok", value: clone(response.value) } : { status: response.status };
          this.workspaceAuthority = clone(authority);
          this.workspacePlannedAuthority = clone(authority);
          this.workspaceWriteFailure = null;
          this.unresolvedWriteFailures.delete(definition.name);
          if (response.status !== "corrupt") this.blockedStores.delete(definition.name);
        }
        this.current.set(definition.name, clone(values[definition.name]));
      }
      if (this.temporaryFiles) diagnostics.push(`${this.temporaryFiles} interrupted temporary file(s) were preserved for diagnostics`);
      this.failure = diagnostics.length ? diagnostics.join("; ") : null;
      return { values, ...this.status() };
    } catch (error) {
      if (definitions.some(row => row.name === USER_STORE_NAMES.workspace)) {
        this.workspaceWriteFailure = error;
        this.unresolvedWriteFailures.set(USER_STORE_NAMES.workspace,
          safeMessage(error, "Workspace initialization was not confirmed. Reload before saving."));
      }
      throw error;
    } finally {
      this.initializing = false;
    }
  }

  readCurrent(storeName, fallback) {
    this.assertStore(storeName);
    return this.current.has(storeName) ? clone(this.current.get(storeName)) : clone(fallback);
  }

  enqueue(storeName, value) {
    const recoverCorrupt = this.recoveryStores.delete(storeName);
    const isWorkspace = storeName === USER_STORE_NAMES.workspace;
    // Freeze each queued writer's predecessor before a later save advances it.
    const expected = isWorkspace ? clone(this.workspacePlannedAuthority) : null;
    if (isWorkspace) this.workspacePlannedAuthority = { status: "ok", value: clone(value) };
    const operation = this.queue.then(async () => {
      if (isWorkspace && this.workspaceWriteFailure && !recoverCorrupt) throw this.workspaceWriteFailure;
      if (this.blockedStores.has(storeName) && !recoverCorrupt) {
        throw new Error(storeName === USER_STORE_NAMES.theoryWorkingSet
          ? "Preserved Lab theory data requires explicit theory recovery."
          : `${storeName} has preserved corrupt native data; use an explicit backup import to recover it.`);
      }
      if (isWorkspace && !recoverCorrupt && !["missing", "ok"].includes(expected?.status)) {
        throw new Error("Workspace authority is unavailable. Reload or recover saved data before saving.");
      }
      const response = await this.bridge.invoke("write_user_store", {
        storeId: storeName,
        value,
        recoverCorrupt,
        ...(isWorkspace && !recoverCorrupt ? { expected } : {}),
      });
      if (response?.status !== "saved") throw new Error(`Native storage did not confirm ${storeName}.`);
      if (storeName === USER_STORE_NAMES.importBackups) this.current.set(storeName, value);
      if (isWorkspace) {
        this.workspaceAuthority = { status: "ok", value: clone(value) };
        this.workspaceWriteFailure = null;
      }
      this.blockedStores.delete(storeName);
      this.unresolvedWriteFailures.delete(storeName);
      this.failure = null;
    }).catch((error) => {
      if (isWorkspace) this.workspaceWriteFailure = error;
      const message = safeMessage(error, `Could not persist ${storeName}.`);
      this.unresolvedWriteFailures.set(storeName, message);
      this.failure = message;
      throw error;
    });
    this.pending.add(operation);
    operation.finally(() => this.pending.delete(operation)).catch(() => {});
    this.queue = operation.catch(() => {});
    return operation;
  }

  save(storeName, value) {
    this.assertStore(storeName);
    if (storeName === USER_STORE_NAMES.workspace && this.initializing) {
      throw new Error("Workspace is initializing. Wait before saving.");
    }
    const snapshot = clone(value);
    if (storeName !== USER_STORE_NAMES.importBackups) this.current.set(storeName, snapshot);
    return this.enqueue(storeName, snapshot);
  }

  beginRecovery(storeNames = [...this.blockedStores].filter(name => name !== USER_STORE_NAMES.theoryWorkingSet)) {
    for (const storeName of storeNames) {
      this.assertStore(storeName);
      if (this.blockedStores.has(storeName)) this.recoveryStores.add(storeName);
    }
    return [...this.recoveryStores];
  }

  cancelRecovery() {
    this.recoveryStores.clear();
  }

  async flushOrdinary() {
    // Writes share native ordering, but unrelated strict theory failures cannot
    // prevent an ordinary-only backup import or authorize theory recovery.
    await this.queue;
    const failures = [...this.unresolvedWriteFailures.entries()]
      .filter(([name]) => name !== USER_STORE_NAMES.theoryWorkingSet);
    if (failures.length) throw new Error(failures.map(([name, message]) => name + ": " + message).join("; "));
    return { status: "flushed", profileId: this.profileId };
  }

  async flush() {
    await this.queue;
    const failure = this.unresolvedFailureMessage() || this.failure;
    if (failure) throw new Error(failure);
    return this.bridge.invoke("native_flush_status", {
      pendingWrites: this.pending.size,
    });
  }

  publish(storeName) {
    const change = Object.freeze({
      type: "user-data-changed",
      profile: this.profileId,
      store: storeName,
      changed_at: new Date().toISOString(),
    });
    for (const listener of this.listeners) listener(change);
  }

  listen(listener) {
    if (typeof listener !== "function") return null;
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  status() {
    const unresolvedFailure = this.unresolvedFailureMessage();
    return {
      backend: "native-json",
      authority: "native-json",
      migration: "native-no-browser-migration",
      failure: unresolvedFailure || this.failure,
      profileId: this.profileId,
      identities: this.identities,
      blockedStores: [...this.blockedStores].sort(),
      recoveryStores: [...this.recoveryStores].sort(),
      unresolvedWriteStores: [...this.unresolvedWriteFailures.keys()].sort(),
      temporaryFiles: this.temporaryFiles,
      pendingWrites: this.pending.size,
    };
  }
}

export function createTauriUserStorageAdapter(options = {}) {
  return new TauriUserStorageAdapter(options);
}
