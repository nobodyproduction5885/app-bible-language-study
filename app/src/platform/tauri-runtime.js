import {
  queuePassageWriteupWorkspaceWrite, drainPassageWriteupWorkspaceWrites,
  flushPassageWriteupDrafts, hasUnconfirmedPassageWriteupDrafts,
} from "../passage-writeup-draft-lifecycle.js";

const ROUTE_PATTERN = /^#\/(?:home|read\/[a-z0-9_-]+\/[a-z0-9_-]+\/[0-9]+(?:\/[0-9]+)?)$/;
const EXTERNAL_HOST_ALLOWLIST = Object.freeze(["github.com"]);

function isRestorableRoute(value) {
  return typeof value === "string" && value.length <= 256 && ROUTE_PATTERN.test(value);
}

function boundedFlush(operation, timeoutMs = 5000) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error("Native user-data flush timed out.")), timeoutMs);
  });
  return Promise.race([operation(), timeout]).finally(() => clearTimeout(timer));
}

export class TauriRuntimeService {
  constructor(options = {}) {
    this.bridge = options.bridge;
    this.storage = options.userStorage;
    this.windowObject = options.windowObject;
    this.started = false;
    this.closing = false;
    this.unlistenClose = null;
    this.routeWriteFailure = null;
    this.externalHostAllowlist = EXTERNAL_HOST_ALLOWLIST;
  }

  restoreRoute(state) {
    const windowObject = this.windowObject;
    if (!windowObject || windowObject.location.hash) return null;
    const persisted = state?.workspaceStore?.last_reader_route;
    if (!isRestorableRoute(persisted)) return null;
    windowObject.history.replaceState(windowObject.history.state, "", persisted);
    return persisted;
  }

  persistRoute(state, routeHash) {
    if (!state?.workspaceStore || !isRestorableRoute(routeHash)) return false;
    // Preserve Boolean admission, but read/mutate the latest workspace only
    // after preceding draft commits. Capturing it here would overwrite a draft.
    void queuePassageWriteupWorkspaceWrite(async () => {
      if (state.workspaceStore.last_reader_route === routeHash && !this.routeWriteFailure) return;
      state.workspaceStore.last_reader_route = routeHash;
      await this.storage.save("workspace", state.workspaceStore);
      this.routeWriteFailure = null;
    }).catch(error => { this.routeWriteFailure = error; });
    return true;
  }

  async backupHistory(request) {
    const restoring = request.action === "restore";
    const backup = request.action === "backup";
    if (this.closing) throw new Error("The reader is already closing.");
    if ((backup || restoring) && this.startingBackup) throw new Error("A backup is already starting.");
    if (backup) this.startingBackup = true;
    const body = this.windowObject.document?.body;
    const wasInert = body?.inert;
    if (restoring) {
      this.closing = true;
      if (body) body.inert = true;
    }
    try {
      if (restoring || backup) await this.flushBeforeClose();
      if (backup && this.closing) throw new Error("The reader is closing.");
      const result = await this.bridge.invoke("backup_history", { request });
      if (!result || result.error) throw new Error(result?.error || "Backup service unavailable.");
      if (backup && (!result.ready || !result.manual)) throw new Error("Could not start the backup.");
      if (restoring) {
        if (!result.ready) throw new Error("Could not start a safe restart.");
        await this.bridge.destroyCurrentWindow();
      }
      return result;
    } catch (error) {
      if (restoring) {
        this.closing = false;
        if (body) body.inert = wasInert;
      }
      throw error;
    } finally {
      if (backup) this.startingBackup = false;
    }
  }

  flushBeforeClose() {
    return boundedFlush(async () => {
      await flushPassageWriteupDrafts();
      await drainPassageWriteupWorkspaceWrites();
      if (this.routeWriteFailure) throw this.routeWriteFailure;
      await this.storage.flush();
      if (hasUnconfirmedPassageWriteupDrafts()) throw new Error("Draft changed during native close.");
    });
  }

  async openExternal(url) {
    return this.bridge.invoke("open_external_url", { url });
  }

  installLinkPolicy(documentObject) {
    documentObject.addEventListener("click", (event) => {
      const anchor = event.target?.closest?.("a[href]");
      if (!anchor) return;
      const raw = String(anchor.getAttribute("href") || "").trim();
      if (raw.startsWith("#")) return;
      event.preventDefault();
      event.stopPropagation();
      let parsed;
      try {
        parsed = new URL(raw, this.windowObject.location.href);
      } catch {
        documentObject.documentElement.dataset.externalOpenError = "invalid_url";
        return;
      }
      if (parsed.protocol !== "https:" || !EXTERNAL_HOST_ALLOWLIST.includes(parsed.hostname.toLowerCase())) {
        documentObject.documentElement.dataset.externalOpenError = "external_url_rejected";
        return;
      }
      void this.openExternal(parsed.href).then(
        () => { delete documentObject.documentElement.dataset.externalOpenError; },
        () => { documentObject.documentElement.dataset.externalOpenError = "external_open_failed"; },
      );
    }, true);
  }

  async start({ documentObject }) {
    if (this.started) return;
    this.started = true;
    documentObject.addEventListener("contextmenu", (event) => event.preventDefault());
    this.installLinkPolicy(documentObject);
    this.unlistenClose = await this.bridge.onCloseRequested(async (event) => {
      event.preventDefault();
      if (this.closing) return;
      this.closing = true;
      const body = documentObject.body;
      const wasInert = body?.inert;
      if (body) body.inert = true;
      try {
        await this.flushBeforeClose();
        await this.bridge.destroyCurrentWindow();
      } catch {
        if (hasUnconfirmedPassageWriteupDrafts()) {
          this.closing = false;
          this.windowObject.alert?.("A Write-ups draft could not finish saving. The window remains open. Return to Write-ups to retry or copy your writing.");
          return;
        }
        const exitAnyway = this.windowObject.confirm(
          "Bible App Reader could not finish saving the latest study-data change. Exit anyway?",
        );
        if (exitAnyway) {
          await this.bridge.destroyCurrentWindow();
        } else {
          this.closing = false;
        }
      } finally {
        if (!this.closing && body) body.inert = wasInert;
      }
    });
  }
}

export function createTauriRuntimeService(options = {}) {
  return new TauriRuntimeService(options);
}
