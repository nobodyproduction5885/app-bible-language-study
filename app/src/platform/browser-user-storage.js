import { storageIdentitiesForProfile, USER_STORE_NAMES } from "./storage-identities.js";

const DEFAULT_TIMEOUT_MS = 3000;

function clone(value) {
  if (value == null) return value;
  return typeof structuredClone === "function" ? structuredClone(value) : JSON.parse(JSON.stringify(value));
}

function mergeFallback(fallback, value) {
  if (value == null) return clone(fallback);
  if (fallback && typeof fallback === "object" && !Array.isArray(fallback) && typeof value === "object" && !Array.isArray(value)) {
    return { ...clone(fallback), ...clone(value) };
  }
  return clone(value);
}

export class BrowserUserStorageAdapter {
  constructor(options = {}) {
    this.profileId = options.profileId === "lab" ? "lab" : "stable";
    this.identities = options.identities || storageIdentitiesForProfile(this.profileId);
    this.indexedDb = options.indexedDb || null;
    this.localStorage = options.localStorage || null;
    this.BroadcastChannelImpl = options.BroadcastChannelImpl || null;
    this.setTimer = options.setTimeoutImpl || setTimeout;
    this.clearTimer = options.clearTimeoutImpl || clearTimeout;
    this.now = options.now || (() => new Date().toISOString());
    this.timeoutMs = options.timeoutMs || DEFAULT_TIMEOUT_MS;
    this.databasePromise = null;
    this.database = null;
    this.channel = null;
    this.current = new Map();
    this.backend = "localStorage";
    this.migration = "not-initialized";
    this.failure = null;
    this.strictReads = new Set();
    this.strictBackends = new Map();
    this.blockedStores = new Set();
    this.recoveryStores = new Set();
    this.strictQueue = Promise.resolve();
    this.strictFailure = null;
    this.ordinaryAuthorityFailure = null;
    this.ordinaryQueue = Promise.resolve();
    this.ordinaryFailures = new Map();
    this.locks = options.locks ?? globalThis.navigator?.locks ?? null;
    this.initializing = false;
    this.workspaceAuthority = null;
    this.workspacePlannedAuthority = null;
    this.workspaceWriteFailure = null;
  }

  assertStore(storeName) {
    if (storeName === USER_STORE_NAMES.theoryWorkingSet && (this.profileId !== "lab" ||
        this.identities.userDatabase !== "bibleapp-lab" || this.identities.userObjectStore !== "user_stores" ||
        this.identities.localStorageKeys.theoryWorkingSet !== "bibleapp:lab:theory-working-set:v1")) {
      throw new TypeError("Theory working-set storage requires the isolated Lab profile.");
    }
  }

  async readStrict(storeName) {
    this.assertStore(storeName);
    if (storeName !== USER_STORE_NAMES.theoryWorkingSet) throw new TypeError("Unsupported strict logical store.");
    // The ordinary portable-store startup chooses the available backend first.
    // Never reinterpret malformed/falsy existing values as an absent store.
    const backend = this.strictBackends.get(storeName) || this.backend;
    this.strictBackends.set(storeName, backend);
    const key = this.storageKey(storeName);
    const raw = this.localStorage?.getItem(key) ?? null;
    let local = { status: "missing" };
    if (raw !== null) {
      try { local = { status: "ok", value: JSON.parse(raw) }; }
      catch { local = { status: "corrupt" }; }
    }
    let result = local;
    if (backend === "indexedDB") {
      const database = await this.openDatabase();
      const indexed = await new Promise((resolve, reject) => {
        const transaction = database.transaction(this.identities.userObjectStore, "readonly");
        const request = transaction.objectStore(this.identities.userObjectStore).get(storeName);
        let value;
        request.onsuccess = () => { value = request.result === undefined ? { status: "missing" } :
          request.result && Object.hasOwn(request.result, "value") ? { status: "ok", value: request.result.value } : { status: "corrupt" }; };
        transaction.oncomplete = () => resolve(value);
        transaction.onerror = () => reject(transaction.error || new Error("Lab theory read failed."));
        request.onerror = () => reject(request.error || new Error("Could not read Lab theory authority."));
        transaction.onabort = () => reject(transaction.error || new Error("Lab theory read aborted."));
      });
      if (indexed.status !== "missing") {
        result = local.status !== "missing" && (local.status !== "ok" || indexed.status !== "ok" ||
          JSON.stringify(local.value) !== JSON.stringify(indexed.value)) ? { status: "corrupt" } : indexed;
      }
    }
    this.strictReads.add(storeName);
    if (result.status === "corrupt") this.preserveCorrupt(storeName);
    if (result.status === "ok") this.current.set(storeName, clone(result.value));
    return { ...result, migrationRequired: backend === "indexedDB" && result === local && local.status === "ok" };
  }

  preserveCorrupt(storeName) {
    this.assertStore(storeName);
    if (storeName !== USER_STORE_NAMES.theoryWorkingSet) throw new TypeError("Unsupported strict logical store.");
    this.blockedStores.add(storeName);
  }

  beginRecovery(storeNames = []) {
    for (const name of storeNames) {
      this.assertStore(name);
      if (this.blockedStores.has(name)) this.recoveryStores.add(name);
    }
  }

  saveStrict(storeName, value) {
    this.assertStore(storeName);
    if (!this.strictReads.has(storeName)) throw new Error("Read Lab theory authority before writing it.");
    const recover = this.recoveryStores.delete(storeName), snapshot = clone(value);
    this.current.set(storeName, snapshot);
    const operation = this.strictQueue.then(async () => {
      if (this.blockedStores.has(storeName) && !recover) throw new Error("Preserved Lab theory data requires explicit recovery.");
      if (this.strictBackends.get(storeName) === "indexedDB") {
        // A failed authoritative write stays failed; silently switching backends
        // would allow stale IndexedDB data to win on the next startup.
        await this.writeIndexed(storeName, snapshot);
        try {
          const key = this.storageKey(storeName);
          if (this.localStorage?.getItem(key) !== null && this.localStorage) this.localStorage.removeItem(key);
        } catch {
          // IDB has committed, but the fallback copy remains. Preserve both
          // and require explicit recovery rather than reporting false success.
          this.preserveCorrupt(storeName);
          throw new Error("Lab theory fallback cleanup failed; stored copies were preserved.");
        }
      } else if (!this.writeLocal(storeName, snapshot)) throw new Error("Could not persist Lab theory data.");
      this.blockedStores.delete(storeName);
      this.strictFailure = null;
      this.publish(storeName);
    }).catch(error => { this.strictFailure = error; throw error; });
    this.strictQueue = operation.catch(() => {});
    return operation;
  }

  async flushOrdinary() {
    await this.ordinaryQueue;
    if (this.ordinaryAuthorityFailure) throw this.ordinaryAuthorityFailure;
    if (this.ordinaryFailures.size) throw new Error([...this.ordinaryFailures.values()].join("; "));
    return { status: "flushed", profileId: this.profileId };
  }

  async flush() {
    await this.flushOrdinary();
    await this.strictQueue;
    if (this.strictFailure) throw this.strictFailure;
    return { status: "flushed", profileId: this.profileId };
  }

  storageKey(storeName) {
    this.assertStore(storeName);
    return this.identities.localStorageKeys[storeName] || null;
  }

  legacyStorageKey(storeName) {
    this.assertStore(storeName);
    return this.identities.legacyLocalStorageKeys[storeName] || null;
  }

  readLocalKey(key, fallback) {
    if (!key || !this.localStorage) return clone(fallback);
    try {
      const raw = this.localStorage.getItem(key);
      return raw ? mergeFallback(fallback, JSON.parse(raw)) : clone(fallback);
    } catch {
      return clone(fallback);
    }
  }

  readLocal(storeName, fallback) {
    const current = this.readLocalKey(this.storageKey(storeName), null);
    if (current != null) return mergeFallback(fallback, current);
    const legacyKey = this.legacyStorageKey(storeName);
    const legacy = this.readLocalKey(legacyKey, null);
    if (legacy == null) return clone(fallback);
    const normalized = mergeFallback(fallback, legacy);
    if (this.writeLocal(storeName, normalized)) this.removeLocalKey(legacyKey);
    return normalized;
  }

  writeLocal(storeName, value) {
    const key = this.storageKey(storeName);
    if (!key || !this.localStorage) {
      this.failure = "localStorage is not available.";
      return false;
    }
    try {
      this.localStorage.setItem(key, JSON.stringify(value));
      return true;
    } catch (error) {
      this.failure = error?.message || `Could not write ${key} to localStorage fallback.`;
      return false;
    }
  }

  removeLocalKey(key) {
    if (!key || !this.localStorage) return;
    try {
      this.localStorage.removeItem(key);
    } catch {
      // Migration cleanup is best-effort; persisted authority is unchanged.
    }
  }

  withTimeout(promise, message) {
    let timer;
    const timeout = new Promise((_, reject) => {
      timer = this.setTimer(() => reject(new Error(message)), this.timeoutMs);
    });
    return Promise.race([promise, timeout]).finally(() => this.clearTimer(timer));
  }

  openDatabase() {
    if (!this.indexedDb) return Promise.reject(new Error("IndexedDB is not available."));
    if (this.databasePromise) return this.databasePromise;
    this.databasePromise = new Promise((resolve, reject) => {
      const request = this.indexedDb.open(this.identities.userDatabase, this.identities.userDatabaseVersion);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains(this.identities.userObjectStore)) {
          database.createObjectStore(this.identities.userObjectStore, { keyPath: "name" });
        }
      };
      request.onsuccess = () => {
        this.database = request.result;
        this.database.onversionchange = () => {
          this.database?.close?.();
          this.database = null;
          this.databasePromise = null;
        };
        resolve(this.database);
      };
      request.onerror = () => reject(request.error || new Error("Could not open user data store."));
      request.onblocked = () => reject(new Error("User data store upgrade was blocked."));
    });
    return this.databasePromise;
  }

  async readIndexed(storeName) {
    this.assertStore(storeName);
    const database = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(this.identities.userObjectStore, "readonly");
      const request = transaction.objectStore(this.identities.userObjectStore).get(storeName);
      request.onsuccess = () => resolve(request.result?.value || null);
      request.onerror = () => reject(request.error || new Error(`Could not read ${storeName}.`));
    });
  }

  async writeIndexed(storeName, value) {
    this.assertStore(storeName);
    const database = await this.openDatabase();
    await new Promise((resolve, reject) => {
      const transaction = database.transaction(this.identities.userObjectStore, "readwrite");
      const request = transaction.objectStore(this.identities.userObjectStore).put({
        name: storeName,
        value: clone(value),
        updated_at: this.now(),
      });
      transaction.oncomplete = () => resolve();
      request.onerror = () => reject(request.error || new Error(`Could not write ${storeName}.`));
      transaction.onerror = () => reject(transaction.error || new Error(`Could not commit ${storeName}.`));
      transaction.onabort = () => reject(transaction.error || new Error(`Aborted ${storeName} write.`));
    });
  }

  // Workspace saves compare the value actually read from durable storage.
  // Defaults/normalization never manufacture a durable baseline, and a queued
  // write expects its predecessor rather than adopting another tab's value.
  rememberWorkspaceAuthority(authority) {
    this.workspaceAuthority = clone(authority);
    this.workspacePlannedAuthority = clone(authority);
    this.workspaceWriteFailure = null;
    this.ordinaryFailures.delete(USER_STORE_NAMES.workspace);
  }

  localWorkspaceAuthority() {
    const key = this.storageKey(USER_STORE_NAMES.workspace);
    try {
      if (!this.localStorage || !key) return { status: "corrupt" };
      const raw = this.localStorage.getItem(key);
      if (raw === null) return { status: "missing" };
      return { status: "ok", value: JSON.parse(raw) };
    } catch { return { status: "corrupt" }; }
  }

  indexedWorkspaceAuthority(record) {
    if (record == null) return { status: "missing" };
    return Object.hasOwn(record, "value")
      ? { status: "ok", value: clone(record.value) } : { status: "corrupt" };
  }

  async initializeIndexedWorkspace(fallback) {
    const database = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(this.identities.userObjectStore, "readwrite");
      const store = transaction.objectStore(this.identities.userObjectStore);
      const request = store.get(USER_STORE_NAMES.workspace);
      let authority, migrated = false;
      request.onsuccess = () => {
        authority = this.indexedWorkspaceAuthority(request.result);
        if (authority.status === "missing") {
          authority = { status: "ok", value: clone(fallback) };
          migrated = true;
          store.put({ name: USER_STORE_NAMES.workspace, value: clone(fallback), updated_at: this.now() });
        }
      };
      transaction.oncomplete = () => resolve({ authority, migrated });
      transaction.onerror = () => reject(transaction.error || new Error("Could not initialize workspace authority."));
      transaction.onabort = () => reject(transaction.error || new Error("Workspace initialization aborted."));
      request.onerror = () => reject(request.error || new Error("Could not read workspace authority."));
    });
  }

  async compareAndWriteIndexedWorkspace(expected, snapshot) {
    const database = await this.openDatabase();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(this.identities.userObjectStore, "readwrite");
      const store = transaction.objectStore(this.identities.userObjectStore);
      const request = store.get(USER_STORE_NAMES.workspace);
      let refusal = null;
      request.onsuccess = () => {
        const actual = this.indexedWorkspaceAuthority(request.result);
        if (JSON.stringify(actual) !== JSON.stringify(expected)) {
          refusal = new Error("Workspace changed in another tab. Reload before saving.");
          transaction.abort();
          return;
        }
        store.put({ name: USER_STORE_NAMES.workspace, value: clone(snapshot), updated_at: this.now() });
      };
      transaction.oncomplete = () => resolve();
      transaction.onerror = () => reject(refusal || transaction.error || new Error("Could not commit workspace."));
      transaction.onabort = () => reject(refusal || transaction.error || new Error("Workspace write aborted."));
      request.onerror = () => reject(request.error || new Error("Could not compare workspace authority."));
    });
  }

  saveWorkspace(value) {
    if (this.initializing) return Promise.reject(new Error("Workspace initialization is in progress. Retry after startup completes."));
    const snapshot = clone(value);
    const expected = clone(this.workspacePlannedAuthority);
    this.current.set(USER_STORE_NAMES.workspace, snapshot);
    this.workspacePlannedAuthority = { status: "ok", value: clone(snapshot) };
    const operation = this.ordinaryQueue.then(async () => {
      if (this.workspaceWriteFailure) throw this.workspaceWriteFailure;
      if (this.ordinaryAuthorityFailure) throw this.ordinaryAuthorityFailure;
      if (!expected || !["missing", "ok"].includes(expected.status)) {
        throw new Error("Workspace authority is unavailable. Reload or recover saved data before saving.");
      }
      if (this.backend === "indexedDB" && this.indexedDb) {
        // Never fall back after a failed authoritative comparison/transaction.
        await this.compareAndWriteIndexedWorkspace(expected, snapshot);
      } else {
        if (typeof this.locks?.request !== "function") {
          throw new Error("Safe workspace saving requires browser locking. Reload in a supported browser.");
        }
        await this.locks.request(this.identities.userDatabase + ":workspace-write", { mode: "exclusive" }, () => {
          if (JSON.stringify(this.localWorkspaceAuthority()) !== JSON.stringify(expected)) {
            throw new Error("Workspace changed in another tab. Reload before saving.");
          }
          if (!this.writeLocal(USER_STORE_NAMES.workspace, snapshot)) {
            throw new Error(this.failure || "Could not persist workspace.");
          }
        });
      }
      this.workspaceAuthority = { status: "ok", value: clone(snapshot) };
      this.ordinaryFailures.delete(USER_STORE_NAMES.workspace);
      this.publish(USER_STORE_NAMES.workspace);
    }).catch(error => {
      this.workspaceWriteFailure = error;
      this.failure = error?.message || "Workspace save failed.";
      this.ordinaryFailures.set(USER_STORE_NAMES.workspace, this.failure);
      throw error;
    });
    this.ordinaryQueue = operation.catch(() => {});
    return operation;
  }

  async initialize(definitions) {
    if (this.initializing) throw new Error("Storage initialization is already in progress.");
    this.initializing = true;
    try {
      for (const definition of definitions) {
        this.assertStore(definition.name);
        if (definition.name === USER_STORE_NAMES.theoryWorkingSet) throw new TypeError("Use the strict Lab theory reader.");
      }
      await this.ordinaryQueue;
      const localValues = Object.fromEntries(definitions.map((definition) => [
        definition.name,
        this.readLocal(definition.name, definition.fallback),
      ]));
      const workspaceDefinition = definitions.find(row => row.name === USER_STORE_NAMES.workspace);
      let localWorkspaceAuthority = null;
      if (workspaceDefinition) {
        localWorkspaceAuthority = this.localWorkspaceAuthority();
        localValues.workspace = localWorkspaceAuthority.status === "ok"
          ? mergeFallback(workspaceDefinition.fallback, localWorkspaceAuthority.value)
          : clone(workspaceDefinition.fallback);
      }
      if (!this.indexedDb) {
        for (const [name, value] of Object.entries(localValues)) this.current.set(name, clone(value));
        if (workspaceDefinition) this.rememberWorkspaceAuthority(localWorkspaceAuthority);
        this.backend = "localStorage";
        this.migration = "indexeddb-unavailable";
        this.failure = "IndexedDB is not available.";
        return { values: localValues, ...this.status() };
      }
      try {
        const indexedValues = await this.withTimeout(
          Promise.all(definitions.map((definition) => definition.name === USER_STORE_NAMES.workspace
            ? this.initializeIndexedWorkspace(localValues.workspace) : this.readIndexed(definition.name))),
          "IndexedDB initialization timed out.",
        );
        const values = {};
        const migrations = [];
        let authorityComplete = true;
        definitions.forEach((definition, index) => {
          const indexed = indexedValues[index];
          if (definition.name === USER_STORE_NAMES.workspace) {
            this.rememberWorkspaceAuthority(indexed.authority);
            values.workspace = indexed.authority.status === "ok"
              ? mergeFallback(definition.fallback, indexed.authority.value) : clone(definition.fallback);
            this.current.set(definition.name, clone(values.workspace));
            if (indexed.migrated) authorityComplete = false;
            return;
          }
          values[definition.name] = indexed == null ? localValues[definition.name] : indexed;
          this.current.set(definition.name, clone(values[definition.name]));
          if (indexed == null) {
            migrations.push(this.writeIndexed(definition.name, values[definition.name]));
            if (definition.requiredForAuthority !== false) authorityComplete = false;
          }
        });
        if (migrations.length) await this.withTimeout(Promise.all(migrations), "IndexedDB migration timed out.");
        this.backend = "indexedDB";
        this.migration = authorityComplete ? "already-indexed" : "migrated-from-localStorage";
        this.failure = null;
        for (const definition of definitions) this.removeLocalKey(this.storageKey(definition.name));
        for (const key of Object.values(this.identities.legacyLocalStorageKeys)) this.removeLocalKey(key);
        return { values, ...this.status() };
      } catch (error) {
        for (const [name, value] of Object.entries(localValues)) this.current.set(name, clone(value));
        if (workspaceDefinition) this.rememberWorkspaceAuthority(localWorkspaceAuthority);
        this.backend = "localStorage";
        this.migration = "indexeddb-open-failed";
        if (workspaceDefinition) {
          // An interrupted initialization may already have committed IDB data,
          // including after a timeout. Never create a shadow workspace authority.
          this.workspaceWriteFailure = new Error("Workspace initialization was not confirmed. Reload before saving.");
          this.ordinaryFailures.set(USER_STORE_NAMES.workspace, this.workspaceWriteFailure.message);
        }
        this.failure = error?.message || "Could not open IndexedDB.";
        return { values: localValues, ...this.status() };
      }
        } finally { this.initializing = false; }
  }

  readCurrent(storeName, fallback) {
    this.assertStore(storeName);
    if (this.current.has(storeName)) return clone(this.current.get(storeName));
    if (storeName === USER_STORE_NAMES.theoryWorkingSet) throw new Error("Use the strict Lab theory reader.");
    let value = this.readLocal(storeName, fallback);
    if (storeName === USER_STORE_NAMES.workspace) {
      const authority = this.localWorkspaceAuthority();
      this.rememberWorkspaceAuthority(authority);
      value = authority.status === "ok" ? mergeFallback(fallback, authority.value) : clone(fallback);
    }
    this.current.set(storeName, clone(value));
    return value;
  }

  save(storeName, value) {
    this.assertStore(storeName);
    if (storeName === USER_STORE_NAMES.theoryWorkingSet) return this.saveStrict(storeName, value);
    if (storeName === USER_STORE_NAMES.workspace) return this.saveWorkspace(value);
    const snapshot = clone(value);
    const recovery = storeName === USER_STORE_NAMES.importBackups;
    if (recovery && this.backend !== "indexedDB" && this.ordinaryAuthorityFailure) throw this.ordinaryAuthorityFailure;
    if (!recovery) this.current.set(storeName, snapshot);
    if (this.backend !== "indexedDB" || !this.indexedDb) {
      // Keep the established synchronous fallback write visible to existing
      // ordinary-store callers while observing its durability for My Data.
      let operation;
      if (this.writeLocal(storeName, snapshot)) {
        if (recovery) this.current.set(storeName, snapshot);
        this.ordinaryFailures.delete(storeName);
        this.publish(storeName);
        operation = Promise.resolve();
      } else {
        const error = new Error(this.failure || "Could not save ordinary data.");
        this.ordinaryFailures.set(storeName, error.message);
        operation = Promise.reject(error);
      }
      this.ordinaryQueue = Promise.all([this.ordinaryQueue, operation.catch(() => {})]).then(() => {});
      return operation;
    }
    const operation = this.ordinaryQueue.then(async () => {
      if (recovery && this.backend !== "indexedDB" && this.ordinaryAuthorityFailure) throw this.ordinaryAuthorityFailure;
      if (this.backend === "indexedDB" && this.indexedDb) {
        try { await this.writeIndexed(storeName, snapshot); }
        catch (error) {
          // An older IndexedDB value can win on restart. Recovery must remain
          // on its authoritative backend; other stores retain legacy fallback
          // bytes but cannot claim confirmed authority after an IDB failure.
          if (recovery) throw error;
          this.ordinaryAuthorityFailure = error;
          // Preserve the established ordinary-store fallback. Its failure must
          // still reject so a recovery copy is never claimed durable falsely.
          this.backend = "localStorage";
          this.failure = error?.message || "Could not write ordinary data to IndexedDB.";
          if (!this.writeLocal(storeName, snapshot)) throw new Error(this.failure || "Could not save ordinary data.");
        }
      } else if (!this.writeLocal(storeName, snapshot)) {
        throw new Error(this.failure || "Could not save ordinary data.");
      }
      if (recovery) this.current.set(storeName, snapshot);
      this.ordinaryFailures.delete(storeName);
      this.publish(storeName);
    }).catch(error => {
      this.ordinaryFailures.set(storeName, error?.message || "Could not save ordinary data.");
      throw error;
    });
    // Every ordinary write is observed even by existing synchronous callers;
    // explicit portability operations await flushOrdinary before success.
    this.ordinaryQueue = operation.catch(() => {});
    return operation;
  }

  getChannel() {
    if (!this.BroadcastChannelImpl) return null;
    if (!this.channel) {
      this.channel = new this.BroadcastChannelImpl(this.identities.notificationChannel);
      this.channel.unref?.();
    }
    return this.channel;
  }

  publish(storeName) {
    try {
      this.getChannel()?.postMessage({
        type: "user-data-changed",
        profile: this.profileId,
        store: storeName,
        changed_at: this.now(),
      });
    } catch {
      // Notifications are advisory; persisted storage remains authoritative.
    }
  }

  listen(onChange) {
    const channel = this.getChannel();
    if (!channel) return null;
    const handler = (event) => {
      if (event?.data?.type !== "user-data-changed" || event.data.profile !== this.profileId) return;
      onChange?.(event.data);
    };
    channel.addEventListener("message", handler);
    return () => channel.removeEventListener("message", handler);
  }

  status() {
    return {
      backend: this.backend,
      authority: this.backend,
      migration: this.migration,
      failure: this.failure,
      profileId: this.profileId,
      identities: this.identities,
      blockedStores: [...this.blockedStores],
    };
  }
}

export class MemoryUserStorageAdapter {
  constructor(seed = {}) {
    this.current = new Map(Object.entries(seed).map(([name, value]) => [name, clone(value)]));
  }
  async initialize(definitions) {
    const values = Object.fromEntries(definitions.map(({ name, fallback }) => [name, this.readCurrent(name, fallback)]));
    return { values, ...this.status() };
  }
  readCurrent(storeName, fallback) {
    return this.current.has(storeName) ? clone(this.current.get(storeName)) : clone(fallback);
  }
  save(storeName, value) {
    this.current.set(storeName, clone(value));
  }
  publish() {}
  listen() { return null; }
  status() {
    return { backend: "memory", authority: "memory", migration: "memory", failure: null, profileId: "test" };
  }
}

export function createBrowserUserStorageAdapter(options = {}) {
  const browserWindow = options.windowObject || globalThis.window || null;
  return new BrowserUserStorageAdapter({
    ...options,
    indexedDb: options.indexedDb ?? browserWindow?.indexedDB ?? null,
    localStorage: options.localStorage ?? browserWindow?.localStorage ?? null,
    locks: options.locks ?? browserWindow?.navigator?.locks ?? globalThis.navigator?.locks ?? null,
    BroadcastChannelImpl: options.BroadcastChannelImpl ?? globalThis.BroadcastChannel ?? null,
    setTimeoutImpl: options.setTimeoutImpl ?? browserWindow?.setTimeout?.bind(browserWindow) ?? setTimeout,
    clearTimeoutImpl: options.clearTimeoutImpl ?? browserWindow?.clearTimeout?.bind(browserWindow) ?? clearTimeout,
  });
}

export function createMemoryUserStorageAdapter(seed = {}) {
  return new MemoryUserStorageAdapter(seed);
}

export { USER_STORE_NAMES };
