import assert from "node:assert/strict";

export const DENIED_WINDOW_LABEL = "acl-denial-probe";
export const PROBE_COMMAND = "desktop_environment";

// This JSON Merge Patch is used only by the explicit debug WebDriver probe.
// A second *window* is essential: a WebView within "main" inherits its ACL.
export function buildDenialProbeConfig(base) {
  assert.equal(base?.app?.withGlobalTauri, true, "The app must expose the real Tauri bridge");
  assert.deepEqual(base?.app?.security?.capabilities, ["main"], "Only the reviewed main capability is allowed");
  assert.equal(base?.app?.windows?.length, 1, "Ordinary application must have exactly one window");
  assert.equal(base.app.windows[0].label, "main");
  assert.equal(Object.hasOwn(base.app.windows[0], "url"), false);
  assert.equal(base?.build?.beforeBuildCommand, "npm run desktop:prepare");

  return {
    // Do not let the debug-only probe overwrite an already qualified staged
    // 986 MB corpus; the preflight checks staging before invoking Tauri CLI.
    build: { beforeBuildCommand: null },
    app: {
      security: { capabilities: ["main"] },
      // Tauri JSON Merge Patch replaces the entire windows array.
      windows: [
        structuredClone(base.app.windows[0]),
        {
          label: DENIED_WINDOW_LABEL,
          title: "ACL denial fixture (isolated test root)",
          url: "index.html",
          width: 640,
          height: 480,
          visible: true,
          resizable: false,
          fullscreen: false,
          devtools: false,
          zoomHotkeysEnabled: false,
        },
      ],
    },
  };
}

export function assessDenialResult(probe) {
  if (!probe || probe.label !== DENIED_WINDOW_LABEL || !probe.bridgePresent) return false;
  if (probe.ok !== false || typeof probe.error !== "string") return false;
  return /desktop_environment/i.test(probe.error) &&
    /not allowed|denied|forbidden|permission|unauthorized/i.test(probe.error);
}

export function assessMainResult(main, isolatedRoot) {
  if (!main || main.label !== "main" || !main.bridgePresent || main.ok !== true) return false;
  const environment = main.environment;
  if (!environment || environment.profileId !== "stable") return false;
  if (typeof environment.persistentDataPath !== "string" || !isolatedRoot) return false;
  // Only an isolated E2E root can be used; no real application data is read.
  const root = isolatedRoot.replace(/[\\/]+$/, "").toLowerCase();
  const path = environment.persistentDataPath.toLowerCase();
  return path.startsWith(root + "\\") || path.startsWith(root + "/");
}
