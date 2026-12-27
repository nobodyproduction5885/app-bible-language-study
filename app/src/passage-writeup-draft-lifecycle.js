// One application realm/profile only. Durable data remains in the workspace store;
// this registry owns only outstanding editor work and transition ordering.
const editors = new Set();
let workspaceTail = Promise.resolve();
let generation = 0;

export function queuePassageWriteupWorkspaceWrite(operation) {
  if (typeof operation !== "function") throw new TypeError("A workspace operation is required.");
  generation++;
  const result = workspaceTail.then(operation);
  // A failed operation remains the caller's rejected result. Permit an explicit
  // retry; the editor and storage adapter retain their own failure authority.
  workspaceTail = result.then(() => {}, () => {});
  return result;
}

export async function drainPassageWriteupWorkspaceWrites() {
  let observed;
  do { observed = workspaceTail; await observed; } while (observed !== workspaceTail);
}

function unconfirmed(editor) {
  try { return Boolean(editor.hasUnconfirmedChanges()); }
  catch { return true; }
}

function prune(editor) {
  if (editor.detached && !unconfirmed(editor)) editors.delete(editor);
}

export function registerPassageWriteupDraftEditor({ flush, hasUnconfirmedChanges }) {
  if (typeof flush !== "function" || typeof hasUnconfirmedChanges !== "function") {
    throw new TypeError("A draft editor needs flush and confirmation checks.");
  }
  const editor = { flush, hasUnconfirmedChanges, detached: false };
  editors.add(editor);
  return Object.freeze({
    detach() { editor.detached = true; prune(editor); },
    settled() { prune(editor); },
  });
}

export function hasUnconfirmedPassageWriteupDrafts() {
  return [...editors].some(unconfirmed);
}

export async function flushPassageWriteupDrafts() {
  for (;;) {
    const observedGeneration = generation;
    // Flush editor queues before examining the adapter: an editor may have a
    // pending operation which has not reached storage.save yet.
    const results = await Promise.allSettled([...editors].map(editor =>
      Promise.resolve().then(() => editor.flush())));
    await drainPassageWriteupWorkspaceWrites();
    for (const editor of editors) prune(editor);
    const failure = results.find(result => result.status === "rejected");
    if (failure) throw failure.reason;
    if (observedGeneration !== generation) continue;
    if (hasUnconfirmedPassageWriteupDrafts()) {
      throw new Error("A Write-ups draft has not been saved on this device. Return to Write-ups to retry or preserve it.");
    }
    return;
  }
}

export function installPassageWriteupUnloadGuard(windowObject) {
  const handleBeforeUnload = event => {
    if (!hasUnconfirmedPassageWriteupDrafts()) return;
    event.preventDefault();
    event.returnValue = "";
  };
  windowObject.addEventListener("beforeunload", handleBeforeUnload);
  return () => windowObject.removeEventListener("beforeunload", handleBeforeUnload);
}
