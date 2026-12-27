#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  assessDenialResult, assessMainResult, buildDenialProbeConfig,
  DENIED_WINDOW_LABEL,
} from "../app/tools/native-acl-denial-contract.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const base = JSON.parse(await readFile(path.join(root, "src-tauri/tauri.conf.json"), "utf8"));

test("probe config preserves main and explicitly adds only one unprivileged window", () => {
  const original = structuredClone(base);
  const probe = buildDenialProbeConfig(base);
  assert.deepEqual(base, original, "The native test config must not mutate regular Tauri settings");
  assert.deepEqual(probe.app.security.capabilities, ["main"]);
  assert.deepEqual(probe.app.windows[0], base.app.windows[0]);
  assert.deepEqual(probe.app.windows.map((w) => w.label), ["main", DENIED_WINDOW_LABEL]);
  assert.equal(probe.app.windows[1].url, "index.html");
  assert.equal(probe.build.beforeBuildCommand, null, "No restaging of the prepared user-owned tree");
  assert.equal(Object.hasOwn(probe, "bundle"), false, "No installer configuration belongs in the test");
  assert.equal(Object.hasOwn(probe.app, "withGlobalTauri"), false);
});

test("unlisted test window does not inherit production permission by matching main label", () => {
  const probe = buildDenialProbeConfig(base);
  const capability = JSON.parse(JSON.stringify(probe.app.security));
  assert.deepEqual(capability.capabilities, ["main"]);
  assert.notEqual(probe.app.windows[1].label, base.app.windows[0].label);
  assert.notEqual(probe.app.windows[1].title, base.app.windows[0].title);
});

test("configuration drift fails closed without granting another window", () => {
  const widened = structuredClone(base);
  widened.app.security.capabilities.push("extra");
  assert.throws(() => buildDenialProbeConfig(widened), /main capability/);
  const multiple = structuredClone(base);
  multiple.app.windows.push({ label: "other" });
  assert.throws(() => buildDenialProbeConfig(multiple), /exactly one window/);
  const absent = structuredClone(base);
  absent.app.withGlobalTauri = false;
  assert.throws(() => buildDenialProbeConfig(absent), /real Tauri bridge/);
});

test("denial requires actual injected bridge, exact window and named command refusal", () => {
  const good = {
    label: DENIED_WINDOW_LABEL, bridgePresent: true, ok: false,
    error: 'desktop_environment not allowed on window "acl-denial-probe", webview "acl-denial-probe"',
  };
  assert.equal(assessDenialResult(good), true);
  for (const changed of [
    { ...good, label: "main" },
    { ...good, bridgePresent: false },
    { ...good, ok: true },
    { ...good, error: "Unknown command" },
    { ...good, error: "desktop_environment network timeout" },
    { ...good, error: "plugin:window|set_title not allowed on window acl-denial-probe" },
  ]) assert.equal(assessDenialResult(changed), false);
});

test("positive native read requires a known, isolated E2E profile root", () => {
  const rootPath = "C:\\tests\\bibleapp-e2e-acl-123";
  const expected = {
    label: "main", bridgePresent: true, ok: true,
    environment: { profileId: "stable", persistentDataPath: rootPath + "\\user-data\\stable" },
  };
  assert.equal(assessMainResult(expected, rootPath), true);
  assert.equal(assessMainResult({ ...expected, label: DENIED_WINDOW_LABEL }, rootPath), false);
  assert.equal(assessMainResult({
    ...expected, environment: { ...expected.environment, persistentDataPath: "C:\\real-user\\AppData" },
  }, rootPath), false);
  assert.equal(assessMainResult({
    ...expected, environment: { ...expected.environment, profileId: "lab" },
  }, rootPath), false);
});
