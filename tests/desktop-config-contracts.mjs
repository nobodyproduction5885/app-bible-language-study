import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";

const load = name => JSON.parse(readFileSync(new URL("../src-tauri/" + name + ".json", import.meta.url), "utf8"));
const release = load("tauri.conf");
const lab = load("tauri.lab.conf");
const isolated = load("tauri.private-test.conf");

test("the desktop client ships a local frontend with a restricted window", () => {
  assert.equal(release.build.frontendDist, "../.desktop-dist");
  assert.equal(release.build.devUrl, undefined);
  assert.deepEqual(release.bundle.resources, { "../.desktop-resources/data/": "data/" });
  assert.equal(release.bundle.windows.nsis.installMode, "currentUser");
  for (const config of [release, lab, isolated]) {
    assert.equal(config.app.windows.length, 1);
    const [window] = config.app.windows;
    assert.equal(window.label, "main");
    assert.equal(window.devtools, false);
    assert.equal(window.url ?? "index.html", "index.html");
  }
  assert.notEqual(isolated.identifier, release.identifier);
  assert.notEqual(isolated.mainBinaryName, release.mainBinaryName);
});

test("capabilities and allowed origins stay scoped to the local Windows application", () => {
  const policy = release.app.security;
  assert.equal(policy.freezePrototype, true);
  assert.equal(policy.dangerousDisableAssetCspModification, false);
  assert.deepEqual(policy.capabilities, ["main"]);
  const directives = policy.csp.split(";").map(token => token.trim());
  for (const required of ["default-src 'self'", "script-src 'self'", "object-src 'none'",
    "frame-src 'none'", "base-uri 'none'", "connect-src 'self' ipc: http://ipc.localhost"]) {
    assert.ok(directives.includes(required), required);
  }
  const cap = load("capabilities/main");
  assert.equal(cap.remote, undefined);
  assert.deepEqual(cap.windows, ["main"]);
  assert.deepEqual(cap.platforms, ["windows"]);
  assert.deepEqual(cap.permissions, ["core:event:default", "core:window:allow-destroy", "desktop-vertical-slice"]);
});
