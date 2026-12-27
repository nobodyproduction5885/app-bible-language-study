import { flushPassageWriteupDrafts, queuePassageWriteupWorkspaceWrite } from "./passage-writeup-draft-lifecycle.js";
import {
  createUserDataExport, createConfirmedUserDataBackup, prepareUserDataImport,
  applyPreparedUserDataImport, getUserDataSummary,
} from "./stores.js";
import {
  exportPortableTheoryBundle, preparePortableTheoryMerge, preparePortableTheoryReplace,
} from "./theory-portability.js";
import { prepareImportedTheoryWorkingSet } from "./theory-import-persistence.js";

const has = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
const LAB_REQUIRED = "This backup contains theory/review data and currently requires Lab. No local data was changed.";

// My Data's only profile-aware portability coordinator. The ordinary codec
// continues to own v1-v3; the theory service supplies immutable authority only.
export function createUserDataPortability({ profile, state, theories = null,
  flushOrdinary = async () => {}, beginRecovery = () => {}, cancelRecovery = () => {} }) {
  const isLab = (typeof profile === "string" ? profile : profile?.id) === "lab";
  let importing = false;
  const exportBackup = () => {
    const ordinary = createUserDataExport(state);
    if (!isLab || !theories) return ordinary;
    const bundle = exportPortableTheoryBundle(theories.snapshot());
    return bundle ? { ...ordinary, version: 4, stores: { ...ordinary.stores, theories: bundle } } : ordinary;
  };

  // User-visible exports await editor work as well as adapter writes. The
  // synchronous exportBackup remains an internal/current-state projection.
  async function exportBackupConfirmed() {
    await flushPassageWriteupDrafts();
    return queuePassageWriteupWorkspaceWrite(async () => {
      await flushOrdinary();
      return exportBackup();
    });
  }

  function splitBackup(payload) {
    if (!object(payload) || payload.version !== 4) return { ordinaryPayload: payload, theoryBearing: false };
    if (payload.kind !== "bibleapp:user-data" || !object(payload.stores)) {
      throw new Error("Backup structure is invalid. No local data was changed.");
    }
    const theoryBearing = has(payload.stores, "theories");
    if (theoryBearing && !isLab) throw new Error(LAB_REQUIRED);
    const { theories: _theories, ...ordinaryStores } = payload.stores;
    return { ordinaryPayload: { ...payload, version: 3, stores: ordinaryStores }, theoryBearing };
  }

  function previewReplacement(payload) {
    const { ordinaryPayload, theoryBearing } = splitBackup(payload);
    const candidate = prepareUserDataImport(state, ordinaryPayload, "replace");
    if (theoryBearing) {
      if (!theories) throw new Error("Lab theory authority is unavailable.");
      prepareImportedTheoryWorkingSet(preparePortableTheoryReplace(payload.stores.theories));
    }
    const summary = getUserDataSummary(candidate);
    return { writeups: summary.passage_writeups, drafts: summary.passage_writeup_drafts,
      labels: summary.custom_tags, theoryBearing };
  }

  async function importBackup(payload, mode = "merge") {
    if (importing) throw new Error("Wait for the current backup import to finish.");
    importing = true;
    let mutationStarted = false, recoveryStarted = false, recoverySaved = false;
    try {
      const { ordinaryPayload, theoryBearing } = splitBackup(payload);
      // Validate before asking an editor to write. Then reserve the workspace
      // transition behind all already-queued input and capture fresh recovery.
      prepareUserDataImport(state, ordinaryPayload, mode);
      await flushPassageWriteupDrafts();
      return await queuePassageWriteupWorkspaceWrite(async () => {
      const ordinaryCandidate = prepareUserDataImport(state, ordinaryPayload, mode);
      let reconstructed = null, reviewedWorking = null;
      if (theoryBearing) {
        if (!theories) throw new Error("Lab theory authority is unavailable. No local data was changed.");
        const incoming = preparePortableTheoryReplace(payload.stores.theories);
        reviewedWorking = theories.snapshot();
        const current = exportPortableTheoryBundle(reviewedWorking);
        const bundle = mode === "merge" ? preparePortableTheoryMerge(current, incoming) : incoming;
        // Validate every imported semantic record and prepare the complete new
        // internal authority before any backup/recovery authorization or write.
        reconstructed = prepareImportedTheoryWorkingSet(bundle);
      }

      // A merge can overwrite existing values before a later store fails.
      // Keep the existing journal for changed merges, preserving its five slots
      // on an ordinary merge that would leave every portable store unchanged.
      const ordinary = createUserDataExport(state);
      const ordinaryBefore = JSON.stringify(ordinary.stores);
      if (theoryBearing || mode === "replace" || JSON.stringify(createUserDataExport(ordinaryCandidate).stores) !== ordinaryBefore) {
        const recovery = theoryBearing ? { ...exportBackup(), version: 4 } : ordinary;
        const reason = theoryBearing ? "before-" + mode + "-theory-import" : "before-" + mode + "-import";
        recoveryStarted = true;
        // The native adapter may need explicit permission to preserve and
        // replace a corrupt recovery journal. Other stores remain guarded.
        if (!theoryBearing) beginRecovery(["importBackups"]);
        await createConfirmedUserDataBackup(state, reason, recovery);
        if (theoryBearing) await flushOrdinary();
        recoverySaved = true;
        if ((theoryBearing && theories.snapshot() !== reviewedWorking) ||
            JSON.stringify(createUserDataExport(state).stores) !== ordinaryBefore) {
          throw new Error("Saved study data changed while the import was being prepared. Retry with the current data.");
        }
      }
      beginRecovery(); // Ordinary-store recovery only; no theory-store default.
      mutationStarted = true;
      applyPreparedUserDataImport(state, ordinaryCandidate, {
        mode, createRecovery: false,
      });
      if (theoryBearing) await theories.replacePrepared(reconstructed);
      // Absent theory sections never invoke the theory service (including its
      // flush/snapshot); native ordinary durability remains platform-owned.
      await flushOrdinary();
      return { ...getUserDataSummary(state), theories_imported: theoryBearing,
        recovery_saved: recoverySaved };
      });
    } catch (cause) {
      if (!mutationStarted) cancelRecovery();
      const detail = cause instanceof Error ? cause.message : "Import failed.";
      const error = new Error(mutationStarted
        ? "Backup import could not confirm persistence after changes began. " +
          (recoverySaved ? "The complete pre-import recovery copy was retained. " : "") + detail
        : recoveryStarted ? (recoverySaved ? "" : "Could not confirm the recovery copy. ") +
          detail + " No active study data was changed by this import."
          : detail.includes("No local data was changed.") ? detail : detail + " No local data was changed.");
      error.mutationStarted = mutationStarted;
      error.recoverySaved = recoverySaved;
      error.cause = cause;
      throw error;
    } finally { importing = false; }
  }
  return Object.freeze({ exportBackup, exportBackupConfirmed, previewReplacement, importBackup });
}
