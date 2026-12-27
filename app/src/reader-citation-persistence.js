import { createReaderCitationSession } from "./reader-citation-session.js";
import { serializeImportedTheoryWorkingSet, rehydrateImportedTheoryWorkingSet, migrateReviewedTheoryWorkingSet } from "./theory-import-persistence.js";
import { upgradeTheoryWorkingSet } from "./theory-working-set.js";
import { USER_STORE_NAMES } from "./platform/storage-identities.js";

const STORE = USER_STORE_NAMES.theoryWorkingSet;
const CORRUPT = "Existing Lab theory data could not be validated and was preserved. Changes are in memory only until you explicitly reset Lab theories.";
const FAILED = "Lab theory saving could not be confirmed. Changes remain available in this session. Review or explicitly reset Lab theory storage before reloading.";

export async function createPersistentReaderCitationSession({ profile, storage }) {
  // Stable must fail before inspecting or calling the storage authority.
  if (profile !== "lab") throw new TypeError("Theory persistence requires Lab.");
  if (storage.status().profileId !== "lab") throw new TypeError("An isolated Lab storage authority is required.");
  let workingSet = null, read = null, blocked = false, internalMigrationRequired = false;
  const freshSession = () => createReaderCitationSession(profile, {
    workingSet: migrateReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(createReaderCitationSession(profile).getSnapshot().working, { profile }), { profile }),
  });
  let persistence = Object.freeze({ status: "saved", diagnostic: null });
  try {
    read = await storage.readStrict(STORE);
    if (read.status === "ok") {
      workingSet = rehydrateImportedTheoryWorkingSet(read.value, { profile });
      internalMigrationRequired = read.value.version < 3;
    }
    else if (read.status !== "missing") throw new TypeError("Preserved invalid theory envelope.");
  } catch {
    blocked = true;
    storage.preserveCorrupt(STORE);
    persistence = Object.freeze({ status: "blocked", diagnostic: CORRUPT });
  }
  let session = workingSet ? createReaderCitationSession(profile, { workingSet }) : freshSession();
  let queue = Promise.resolve(), pending = 0, failure = null, recovery = null, recovering = false;
  const listeners = new Set();
  const getSnapshot = () => Object.freeze({ ...session.getSnapshot(), persistence: Object.freeze({ ...persistence, recovering }) });
  const notify = () => { for (const listener of listeners) listener(getSnapshot()); };
  const persist = () => {
    if (blocked) { notify(); return; }
    const envelope = serializeImportedTheoryWorkingSet(session.getSnapshot().working, { profile });
    pending++;
    persistence = Object.freeze({ status: "saving", diagnostic: null });
    notify();
    // Adapters own write ordering. Enqueue every accepted value immediately so
    // native close-flush observes all pending theory writes, not just the first.
    const operation = (async () => {
      try {
        await storage.save(STORE, envelope);
        failure = null;
      } catch (error) { failure = error; }
      finally {
        pending--;
        if (!pending) persistence = Object.freeze({ status: failure ? "error" : "saved", diagnostic: failure ? FAILED : null });
        notify();
      }
    })();
    queue = Promise.all([queue, operation]).then(() => {});
  };
  const flush = async () => { await queue; if (failure) throw failure; if (blocked) throw new Error(CORRUPT); return persistence; };
  const mutate = (method, args) => {
    if (recovering) throw new Error("Wait for explicit Lab theory recovery to finish.");
    const before = session.getSnapshot().working;
    const result = session[method](...args);
    // Slice B identical-ID replay returns the same immutable state. New log
    // entries, including accepted duplicate outcomes, are durable history.
    if (session.getSnapshot().working !== before) persist();
    return result;
  };
  const api = {
    getSnapshot, picker: () => session.picker(), flush,
    portability: Object.freeze({
      snapshot() {
        if (blocked || recovering || failure) throw new Error(persistence.diagnostic || "Lab theory storage is not ready for portability.");
        return session.getSnapshot().working;
      },
      async replacePrepared(workingSet) {
        // Complete reconstruction/validation before touching either runtime or
        // storage. This replaces one strict authority, never its recovery copy.
        const envelope = serializeImportedTheoryWorkingSet(workingSet, { profile });
        if (blocked || recovering) throw new Error(persistence.diagnostic || "Lab theory storage is not ready for portability.");
        recovering = true;
        notify();
        try {
          await flush();
          persistence = Object.freeze({ status: "saving", diagnostic: null }); notify();
          await storage.save(STORE, envelope);
          session = createReaderCitationSession(profile, { workingSet });
          failure = null;
          persistence = Object.freeze({ status: "saved", diagnostic: null });
        } catch (error) {
          failure = error;
          persistence = Object.freeze({ status: "error", diagnostic: FAILED });
          throw error;
        } finally { recovering = false; notify(); }
        return getSnapshot();
      },
    }),
    subscribe(listener) { listeners.add(listener); return () => listeners.delete(listener); },
    recover() {
      if (recovery) return recovery;
      recovering = true; notify();
      recovery = (async () => {
        try {
          await queue;
          // Explicit invocation alone authorizes replacement. Re-read first
          // so an initial I/O failure cannot hide unknown authority.
          await storage.readStrict(STORE);
          storage.beginRecovery([STORE]);
          session = freshSession();
          blocked = false; failure = null;
          persist();
          await flush();
        } catch (error) {
          blocked = true; storage.preserveCorrupt(STORE);
          persistence = Object.freeze({ status: "blocked", diagnostic: CORRUPT });
          throw error;
        } finally { recovering = false; recovery = null; notify(); }
        return getSnapshot();
      })();
      return recovery;
    },
  };
  for (const method of ["execute", "collect", "done", "role", "add", "change", "undo"]) api[method] = (...args) => mutate(method, args);
  if (!blocked && (read.status === "missing" || read.migrationRequired || internalMigrationRequired)) {
    persist();
    // A save failure must leave the Reader usable with an explicit diagnostic.
    await queue;
  }
  return Object.freeze(api);
}
