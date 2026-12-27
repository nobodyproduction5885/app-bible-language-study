#!/usr/bin/env node
// Windows-only, test-only native runtime denial. Do not call on personal profiles.
// Unlike source/permission-string checks, this invokes an existing command from
// two independently labeled native WebViews with the same bundled app origin.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { promises as fs } from "node:fs";
import { createServer } from "node:net";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { once } from "node:events";
import { chromium } from "playwright-core";
import { ensureDesktopWebDriverTooling } from "./desktop-webdriver-tooling.mjs";
import {
  assessDenialResult, assessMainResult, buildDenialProbeConfig,
  DENIED_WINDOW_LABEL, PROBE_COMMAND,
} from "./native-acl-denial-contract.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const CLI = path.join(REPO, "node_modules", "@tauri-apps", "cli", "tauri.js");
const BINARY = path.join(REPO, "src-tauri", "target", "debug", "bible-app-reader.exe");
const option = (name) => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : null;
};
const evidence = option("--out");
const DIRECT_CDP = process.argv.includes("--direct-cdp");
const REUSE_DEBUG_BINARY = process.argv.includes("--reuse-debug-binary");
assert.ok(!REUSE_DEBUG_BINARY || DIRECT_CDP,
  "Reusing the debug binary is permitted only with direct application CDP");
assert.equal(process.platform, "win32", "A real Windows Tauri WebView2 runtime is required");
assert.equal(os.arch(), "x64", "A Windows x64 native host is required");
assert.ok(evidence && path.isAbsolute(evidence), "Provide an absolute --out owner-local evidence directory");
const OUT = path.resolve(evidence);
assert.ok(!OUT.toLowerCase().startsWith((REPO + path.sep).toLowerCase()), "Never store evidence in tracked source");
const stat = await fs.lstat(OUT);
assert.ok(stat.isDirectory() && !stat.isSymbolicLink(), "Evidence destination must be an existing ordinary directory");
assert.deepEqual(await fs.readdir(OUT), [], "Evidence directory must start empty");

const summary = {
  native_acl_denial: "NOT RUN",
  main_allowed: "NOT RUN",
  unlisted_window_denied: "NOT RUN",
  windows_discovered: "NOT RUN",
  evidence: OUT,
};
let driver = null, logStream = null, client = null, cdpBrowser = null;
let directHost = null, directHostLog = null;
function delay(ms) { return new Promise((resolve) => setTimeout(resolve, ms)); }
async function freePort() {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once("error", reject);
    server.listen(0, "127.0.0.1", () => {
      const address = server.address();
      server.close(() => resolve(address.port));
    });
  });
}
function failure(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}
async function loggedProcess(executable, args, outputFile) {
  const out = await fs.open(outputFile, "wx");
  try {
    await new Promise((resolve, reject) => {
      const child = spawn(executable, args, {
        cwd: REPO, env: { ...process.env }, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
      });
      child.stdout.on("data", (chunk) => { void out.write(chunk); });
      child.stderr.on("data", (chunk) => { void out.write(chunk); });
      child.once("error", reject);
      child.once("exit", (code) =>
        code === 0 ? resolve() : reject(failure("NATIVE_ACL_DEBUG_BUILD_FAILED", "Tauri debug build exited " + code)));
    });
  } finally { await out.close(); }
}

class Driver {
  constructor(port) {
    this.url = "http://127.0.0.1:" + port;
    this.id = null;
  }
  async request(method, endpoint, body) {
    const response = await fetch(this.url + endpoint, {
      method, headers: body === undefined ? undefined : { "content-type": "application/json" },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const payload = await response.json().catch(() => ({}));
    if (!response.ok || payload?.value?.error) {
      throw failure("NATIVE_ACL_WEBDRIVER_ERROR",
        "WebDriver request failed: " + method + " " + endpoint + " " + (payload?.value?.error || response.status));
    }
    return payload.value;
  }
  async waitReady() {
    for (let n = 0; n < 150; n++) {
      try { await this.request("GET", "/status"); return; }
      catch { await delay(200); }
    }
    throw failure("NATIVE_ACL_DRIVER_NOT_READY", "Tauri driver readiness timed out");
  }
  async start(application) {
    const result = await this.request("POST", "/session", {
      capabilities: { alwaysMatch: {
        browserName: "wry", "tauri:options": { application },
      }, firstMatch: [{}] },
    });
    assert.ok(result.sessionId, "No native WebDriver session ID");
    this.id = result.sessionId;
    await this.request("POST", "/session/" + this.id + "/timeouts", { script: 15_000 });
  }
  async execute(script, args = []) {
    return this.request("POST", "/session/" + this.id + "/execute/sync", { script, args });
  }
  async executeAsync(script, args = []) {
    return this.request("POST", "/session/" + this.id + "/execute/async", { script, args });
  }
  async close() {
    if (!this.id) return;
    const id = this.id; this.id = null;
    await this.request("DELETE", "/session/" + id).catch(() => {});
  }
}
async function inspectWindow(driverClient, handle) {
  await driverClient.request("POST", "/session/" + driverClient.id + "/window", { handle });
  let description = null;
  for (let attempt = 0; attempt < 100; attempt++) {
    try {
      description = await driverClient.execute(
        "return {ready:document.readyState, label:window.__TAURI__?.window?.getCurrentWindow?.()?.label || null, bridgePresent:typeof window.__TAURI__?.core?.invoke === 'function', origin:location.origin};",
      );
      if (description?.ready === "complete" && description.bridgePresent && description.label) break;
    } catch { /* Loading may briefly invalidate this window's frame. */ }
    await delay(200);
  }
  if (!description?.bridgePresent || !description.label) {
    throw failure("NATIVE_ACL_BRIDGE_NOT_OBSERVABLE", "Unable to observe injected Tauri bridge and exact window label");
  }
  const outcome = await driverClient.executeAsync(
    "const done=arguments[arguments.length-1];" +
    "Promise.resolve().then(()=>window.__TAURI__.core.invoke(arguments[0],{}))" +
    ".then(value=>done({ok:true,environment:{profileId:value?.profileId,persistentDataPath:value?.persistentDataPath}})," +
    "error=>done({ok:false,error:String(error?.message||error).slice(0,1200)}));",
    [PROBE_COMMAND],
  );
  return { label: description.label, bridgePresent: description.bridgePresent, origin: description.origin, ...outcome };
}

try {
  await fs.access(CLI);
  await fs.access(path.join(REPO, ".desktop-dist", "desktop-inventory.json"));
  const sourceConfig = JSON.parse(await fs.readFile(path.join(REPO, "src-tauri", "tauri.conf.json"), "utf8"));
  const override = buildDenialProbeConfig(sourceConfig);

  // Both windows load the identical internal index page, but only "main"
  // matches the production capability. No additional production window,
  // capability grant, source pack or app executable is committed.
  // A direct process launch mirrors Playwright's documented WebView2 setup:
  // the application, rather than tauri-driver, inherits the debug arguments.
  // Keep the existing WebDriver path unchanged for its own regression evidence.
  const tooling = DIRECT_CDP
    ? { toolsRoot: path.join(REPO, ".desktop-tools") }
    : await ensureDesktopWebDriverTooling();
  const runRoot = path.join(tooling.toolsRoot, "e2e", "bibleapp-e2e-acl-" + Date.now() + "-" + process.pid);
  await fs.mkdir(path.dirname(runRoot), { recursive: true });
  await fs.mkdir(runRoot, { recursive: false });
  await fs.writeFile(path.join(runRoot, "acl-override.json"), JSON.stringify(override, null, 2) + "\n", { flag: "wx" });
  await loggedProcess(process.execPath, [path.join(REPO, "app", "tools", "prepare-desktop-frontend.mjs"), "--check"],
    path.join(OUT, "staging-check.log"));
  if (REUSE_DEBUG_BINARY) {
    const roots = await fs.readdir(path.dirname(runRoot), { withFileTypes: true });
    let priorMatchingOverride = false;
    for (const entry of roots) {
      if (!entry.isDirectory() || !entry.name.startsWith("bibleapp-e2e-acl-") ||
          entry.name === path.basename(runRoot)) continue;
      const previous = await fs.readFile(path.join(path.dirname(runRoot), entry.name, "acl-override.json"), "utf8")
        .catch(() => null);
      try {
        if (previous && JSON.stringify(JSON.parse(previous)) === JSON.stringify(override)) {
          priorMatchingOverride = true;
          break;
        }
      } catch { /* A stale or malformed artifact is not evidence. */ }
    }
    if (!priorMatchingOverride) {
      throw failure("NATIVE_ACL_REUSED_BUILD_UNVERIFIED", "No retained equivalent debug ACL build override was found");
    }
    const binaryStat = await fs.stat(BINARY);
    if (!binaryStat.isFile() || binaryStat.size < 1_000_000) {
      throw failure("NATIVE_ACL_REUSED_BINARY_MISSING", "The retained debug application binary is unavailable");
    }
    summary.native_debug_build = "REUSED_PRIOR_PASS";
  } else {
    await loggedProcess(process.execPath, [CLI, "build", "--debug", "--no-bundle", "--config",
      path.join(runRoot, "acl-override.json")], path.join(OUT, "native-debug-build.log"));
    await fs.access(BINARY);
    summary.native_debug_build = "PASS";
  }

  const cdpPort = await freePort();
  let handles = [];
  if (DIRECT_CDP) {
    const debugEnv = {
      ...process.env,
      BIBLEAPP_E2E_ROOT: runRoot,
      WEBVIEW2_USER_DATA_FOLDER: path.join(runRoot, "webview2"),
      // The official Playwright WebView2 recipe puts this exact flag on the
      // application process itself. It is never set globally or on the user.
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=" + cdpPort,
    };
    directHostLog = await fs.open(path.join(OUT, "direct-host.log"), "wx");
    directHost = spawn(BINARY, [], {
      cwd: REPO, env: debugEnv, stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    directHost.stdout.on("data", (chunk) => { void directHostLog.write(chunk); });
    directHost.stderr.on("data", (chunk) => { void directHostLog.write(chunk); });
    directHost.on("error", () => { summary.direct_launch_error = "spawn_error"; });
    await delay(750);
    if (summary.direct_launch_error || directHost.exitCode !== null) {
      throw failure("NATIVE_ACL_DIRECT_HOST_EXITED", "Isolated debug application failed to remain running");
    }
    summary.observation_method = "direct-app-webview2-cdp";
    summary.webdriver_handle_count = "NOT USED";
  } else {
    const driverPort = await freePort(), nativePort = await freePort();
    logStream = await fs.open(path.join(OUT, "tauri-driver.log"), "wx");
    driver = spawn(tooling.tauriDriver.binary, [
      "--port", String(driverPort), "--native-port", String(nativePort),
      "--native-driver", tooling.edgeDriver.binary,
    ], {
      cwd: REPO,
      env: {
        ...process.env, BIBLEAPP_E2E_ROOT: runRoot,
        WEBVIEW2_USER_DATA_FOLDER: path.join(runRoot, "webview2"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-address=127.0.0.1 --remote-debugging-port=" + cdpPort,
      },
      stdio: ["ignore", "pipe", "pipe"], windowsHide: true,
    });
    driver.stdout.on("data", (chunk) => { void logStream.write(chunk); });
    driver.stderr.on("data", (chunk) => { void logStream.write(chunk); });
    client = new Driver(driverPort);
    await client.waitReady();
    await client.start(BINARY);
    handles = await client.request("GET", "/session/" + client.id + "/window/handles");
    if (!Array.isArray(handles)) {
      throw failure("NATIVE_ACL_WEBDRIVER_ERROR", "Expected an array of native WebDriver window handles");
    }
    summary.webdriver_handle_count = handles.length;
  }
  const byLabel = new Map();
  if (!DIRECT_CDP && handles.length === 2) {
    for (const handle of handles) {
      const result = await inspectWindow(client, handle);
      if (!["main", DENIED_WINDOW_LABEL].includes(result.label) || byLabel.has(result.label)) {
        throw failure("NATIVE_ACL_WINDOW_IDENTITY_MISMATCH", "Expected distinct main and unlisted window labels");
      }
      byLabel.set(result.label, result);
    }
    summary.observation_method = "tauri-webdriver";
  } else {
    // Tauri-driver may expose only one native handle even when both Win32
    // WebView2 controls are present. Microsoft's documented CDP hook is
    // enabled only in this ephemeral debug subprocess, on localhost.
    let lastError = null, observedLabels = [];
    for (let attempt = 0; attempt < 35; attempt++) {
      try {
        cdpBrowser ||= await chromium.connectOverCDP("http://127.0.0.1:" + cdpPort, { timeout: 2_500 });
        const pages = cdpBrowser.contexts().flatMap((context) => context.pages()).filter((page) => !page.isClosed());
        const found = new Map();
        for (const page of pages) {
          const description = await page.evaluate(() => ({
            ready: document.readyState,
            label: window.__TAURI__?.window?.getCurrentWindow?.()?.label || null,
            bridgePresent: typeof window.__TAURI__?.core?.invoke === "function",
            origin: location.origin,
          })).catch(() => null);
          if (description?.ready !== "complete" || !description.bridgePresent ||
              !["main", DENIED_WINDOW_LABEL].includes(description.label)) continue;
          if (found.has(description.label)) {
            throw failure("NATIVE_ACL_WINDOW_IDENTITY_MISMATCH", "Duplicate observed Tauri window label");
          }
          found.set(description.label, { page, description });
        }
        observedLabels = [...found.keys()].sort();
        summary.cdp_page_count = pages.length;
        summary.cdp_observed_labels = observedLabels;
        if (found.has("main") && found.has(DENIED_WINDOW_LABEL)) {
          for (const [label, value] of found) {
            const outcome = await value.page.evaluate(async (command) => {
              try {
                const response = await window.__TAURI__.core.invoke(command, {});
                return { ok: true, environment: {
                  profileId: response?.profileId, persistentDataPath: response?.persistentDataPath,
                } };
              } catch (error) {
                return { ok: false, error: String(error?.message || error).slice(0, 1200) };
              }
            }, PROBE_COMMAND);
            byLabel.set(label, {
              label, bridgePresent: true, origin: value.description.origin, ...outcome,
            });
          }
          break;
        }
      } catch (error) {
        if (error?.code === "NATIVE_ACL_WINDOW_IDENTITY_MISMATCH") throw error;
        lastError = error;
      }
      await delay(300);
    }
    if (byLabel.size !== 2) {
      summary.cdp_last_error = String(lastError?.message || lastError || "none")
        .split("\n")[0].slice(0, 260);
      summary.cdp_last_error_code = String(lastError?.cause?.code || lastError?.code || lastError?.name || "unknown");
      try {
        const probe = await fetch("http://127.0.0.1:" + cdpPort + "/json/version", {
          signal: AbortSignal.timeout(1_200),
        });
        summary.cdp_http_status = probe.status;
        summary.cdp_http_ready = probe.ok;
      } catch (error) {
        summary.cdp_http_ready = false;
        summary.cdp_http_error = String(error?.cause?.code || error?.name || "unknown");
      }
      throw failure("NATIVE_ACL_CDP_WINDOWS_UNAVAILABLE",
        "CDP did not expose both isolated windows; observed=" +
        observedLabels.join(",") + " error=" + summary.cdp_last_error_code);
    }
    summary.observation_method = DIRECT_CDP ? "direct-app-webview2-cdp" : "webview2-playwright-cdp";
  }
  summary.windows_discovered = "PASS";
  const main = byLabel.get("main"), probe = byLabel.get(DENIED_WINDOW_LABEL);
  if (!assessMainResult(main, runRoot)) {
    throw failure("NATIVE_ACL_MAIN_POSITIVE_FAILED", "Main-window native environment was not available in isolated stable profile");
  }
  summary.main_allowed = "PASS";
  if (!assessDenialResult(probe)) {
    throw failure("NATIVE_ACL_DENIAL_NOT_ESTABLISHED",
      "Unlisted window lacked a specific Tauri authorization denial for desktop_environment");
  }
  summary.unlisted_window_denied = "PASS";
  summary.probe_command = PROBE_COMMAND;
  summary.probe_label = DENIED_WINDOW_LABEL;
  summary.main_and_probe_origin_match = main.origin === probe.origin;
  assert.equal(summary.main_and_probe_origin_match, true, "Both windows must use the same local app origin");

  // Direct-app CDP deliberately skips tauri-driver. Never turn successful
  // native authorization evidence into FAIL by accessing absent metadata.
  summary.driver_version = DIRECT_CDP ? "NOT USED" : tooling.tauriDriver.version;
  summary.webview_version = DIRECT_CDP ? "NOT INSPECTED" : tooling.webviewVersion;
  // The positive, negative, and same-origin postconditions have now passed.
  summary.native_acl_denial = "PASS";
} catch (error) {
  summary.native_acl_denial = ["NATIVE_ACL_CDP_WINDOWS_UNAVAILABLE", "NATIVE_ACL_MULTIWINDOW_DRIVER_UNAVAILABLE", "NATIVE_ACL_BRIDGE_NOT_OBSERVABLE"].includes(error.code) ? "BLOCKED" : "FAIL";
  summary.error_code = error.code || "NATIVE_ACL_UNKNOWN_FAILURE";
  summary.error_description = String(error.message || error).slice(0,550);
} finally {
  if (cdpBrowser) await cdpBrowser.close().catch(() => {});
  if (directHost) {
    directHost.kill();
    if (directHost.exitCode === null) {
      await Promise.race([once(directHost, "exit").catch(() => {}), delay(3_000)]);
    }
  }
  if (directHostLog) await directHostLog.close();
  if (client) await client.close();
  if (driver) {
    driver.kill();
    if (driver.exitCode === null) await once(driver, "exit").catch(() => {});
  }
  if (logStream) await logStream.close();
  await fs.writeFile(path.join(OUT, "acl-denial-result.json"),
    JSON.stringify(summary, null, 2) + "\n", { flag: "wx" });
}
console.log(JSON.stringify({
  native_acl_denial: summary.native_acl_denial,
  main_allowed: summary.main_allowed,
  unlisted_window_denied: summary.unlisted_window_denied,
  windows_discovered: summary.windows_discovered,
  webdriver_handle_count: summary.webdriver_handle_count ?? null,
  observation_method: summary.observation_method || null,
  cdp_http_ready: summary.cdp_http_ready ?? null,
  cdp_http_error: summary.cdp_http_error || null,
  cdp_last_error_code: summary.cdp_last_error_code || null,
  error_code: summary.error_code || null,
  evidence: OUT,
}, null, 2));
if (summary.native_acl_denial !== "PASS") process.exitCode = 1;
