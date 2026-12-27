#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import vm from "node:vm";
import {
  desktopTargetState, desktopNeutralPoint, desktopRouteReady,
  parkDesktopPointer, prepareDesktopPointerTarget, activateDesktopElement,
  hoverDesktopElement, navigateDesktopReader,
} from "../app/tools/desktop-webdriver-input.mjs";

const key = "element-6066-11e4-a52e-4f735466cecf";
function fixture({ hit = "target", hidden = false, disabled = false, rect = { x: 340, y: 160, width: 32, height: 24 } } = {}) {
  const status = { tagName: "SPAN", id: "", className: "", getAttribute: name => name === "role" ? "status" : null,
    parentElement: { tagName: "DIV", className: "reader-citation-persistence", getAttribute: () => null } };
  const target = { tagName: "BUTTON", id: "", className: "fn-marker", isConnected: true, disabled,
    getClientRects: () => [rect], getAttribute: () => null, contains: node => node === target.child,
    closest: () => null };
  target.child = { tagName: "SPAN", getAttribute: () => null };
  const context = {
    document: { hidden, visibilityState: hidden ? "hidden" : "visible", hasFocus: () => true,
      querySelector: selector => selector === ".fn-marker" ? target : null,
      elementFromPoint: () => hit === "target" ? target : hit === "child" ? target.child : status },
    innerWidth: 1280, innerHeight: 820, scrollX: 0, scrollY: 44,
    location: { hash: "#/read/bsb/psalms/23/1" },
  };
  return { target, context, observe: () => vm.runInNewContext(`(${desktopTargetState.toString()})('.fn-marker')`, context) };
}
function client(states = []) {
  const requests = [], scripts = [];
  let samples = 0;
  const instance = {
    sessionId: "test", requests, scripts, get samples() { return samples; },
    async execute(script, args) {
      scripts.push({ script, args });
      if (script.includes("function desktopNeutralPoint")) return { x: 2, y: 2 };
      if (script.includes("function desktopTargetState")) return states[Math.min(samples++, states.length - 1)];
      return true;
    },
    async request(method, route, payload) { requests.push({ method, route, payload }); return { [key]: "footnote" }; },
    async waitFor(script, args) { scripts.push({ script, args }); return true; },
  };
  return instance;
}
const clear = x => ({ ready: true, geometry: [x, 200, 32, 24, 0, 100, 0, 0] });

test("a restored Study scroll can be repositioned before the one real activation", async () => {
  const c = client([{ready: false, reason: "outside-viewport"}, clear(20)]);
  await activateDesktopElement(c, ".fn-marker");
  assert.equal(c.scripts.filter(entry => entry.script.includes("target.scrollIntoView")).length, 2);
  assert.equal(c.requests.filter(entry => entry.route.endsWith("/click")).length, 1);
});

test("real center hit test accepts the target and its descendants", () => {
  assert.equal(fixture().observe().ready, true);
  assert.equal(fixture({ hit: "child" }).observe().ready, true);
});
test("Lab persistence status overlay remains a hard obstruction with ancestry evidence", () => {
  const result = fixture({ hit: "status" }).observe();
  assert.equal(result.ready, false);
  assert.equal(result.reason, "occluded");
  assert.equal(result.blocker[0].role, "status");
  assert.equal(result.blocker[1].classes, "reader-citation-persistence");
  assert.equal("text" in result.blocker[0], false);
});
test("hidden, disabled and offscreen controls do not become interactable", () => {
  assert.equal(fixture({ hidden: true }).observe().ready, false);
  assert.equal(fixture({ disabled: true }).observe().ready, false);
  assert.equal(fixture({ rect: { x: 10, y: -100, width: 20, height: 10 } }).observe().ready, false);
});
test("fractional in-view center follows WebDriver clipping and floor rules", () => {
  const result = fixture({ rect: { x: -10.5, y: 160.5, width: 30, height: 23 } }).observe();
  assert.equal(result.point.x, 9);
  assert.equal(result.point.y, 172);
});
test("neutral parking refuses all interactive/content hit areas", () => {
  const ctx = { innerWidth: 1280, innerHeight: 820, document: { hidden: false, elementFromPoint: () => ({ closest: () => ({}) }) } };
  assert.equal(vm.runInNewContext(`(${desktopNeutralPoint.toString()})()`, ctx), null);
  ctx.document.elementFromPoint = () => ({ closest: () => null });
  const point = vm.runInNewContext(`(${desktopNeutralPoint.toString()})()`, ctx);
  assert.equal(point.x, 2); assert.equal(point.y, 2);
});
test("parking uses trusted pointer actions rather than dispatching DOM events", async () => {
  const c = client(); await parkDesktopPointer(c);
  assert.equal(c.requests.length, 1);
  assert.equal(c.requests[0].route, "/session/test/actions");
  assert.equal(c.requests[0].payload.actions[0].actions[0].origin, "viewport");
});
test("activation waits for three stationary, unobstructed observations", async () => {
  const c = client([clear(20), clear(30), clear(40), clear(40), clear(40)]);
  await activateDesktopElement(c, ".fn-marker");
  assert.equal(c.samples, 5);
  assert.equal(c.requests.at(-1).route, "/session/test/element/footnote/click");
  assert(c.scripts[0].script.includes("behavior: 'instant'"));
  assert(c.scripts.every(({ script }) => !script.includes(".click(") && !script.includes("dispatchEvent")));
});
test("persistent overlay times out without a click, forced dismissal or retry", async () => {
  const c = client([{ ready: false, reason: "occluded", blocker: [{ role: "status" }] }]);
  await assert.rejects(prepareDesktopPointerTarget(c, ".fn-marker", { timeoutMs: 1 }), error => {
    assert.equal(error.code, "DESKTOP_POINTER_TARGET_BLOCKED");
    assert.equal(error.desktopInput.observation.blocker[0].role, "status");
    return true;
  });
  assert.equal(c.requests.length, 0);
});
test("keyboard path retains WebDriver keys without changing Reader scroll", async () => {
  const c = client(); await activateDesktopElement(c, ".refresh", " ");
  assert.equal(c.scripts.length, 0);
  assert.equal(c.requests.at(-1).route, "/session/test/element/footnote/value");
  assert.equal(c.requests.at(-1).payload.text, " ");
});
test("native click errors are preserved and not automatically retried", async () => {
  const c = client([clear(20)]), original = new Error("element click intercepted");
  const request = c.request;
  c.request = async (...args) => { const value = await request(...args); if (args[1].endsWith("/click")) throw original; return value; };
  await assert.rejects(activateDesktopElement(c, ".fn-marker"), error => error === original && error.desktopInput.selector === ".fn-marker");
  assert.equal(c.requests.filter(request => request.route.endsWith("/click")).length, 1);
});
test("hover still uses a native pointer movement against a settled element", async () => {
  const c = client([clear(20)]); await hoverDesktopElement(c, ".word");
  const action = c.requests.at(-1).payload.actions[0].actions[0];
  assert.equal(action.type, "pointerMove"); assert.equal(action.origin[key], "footnote");
});
test("route readiness rejects an old matching selector until the exact verse renders", () => {
  let refKey = "mark:9:1";
  const controls = { "#translationSelect": { value: "bsb" }, "#bookSelect": { value: "psalms" },
    "#chapterSelect": { value: "23" }, "#statusText": { textContent: "BSB data loaded" },
    ".fn-marker": { closest: () => ({ dataset: { refKey } }) } };
  const ctx = { location: { hash: "#/read/bsb/psalms/23/1" }, document: { querySelector: selector => controls[selector] } };
  const check = () => vm.runInNewContext(`(${desktopRouteReady.toString()})(location.hash,'.fn-marker')`, ctx);
  assert.equal(check(), false); refKey = "psalms:23:1"; assert.equal(check(), true);
  controls["#statusText"].textContent = "Loading"; assert.equal(check(), false);
});
test("route transition parks before navigation and verifies source-native row identity", async () => {
  const c = client(); await navigateDesktopReader(c, "#/read/bsb/psalms/23/1", ".fn-marker");
  assert.equal(c.requests[0].payload.actions[0].actions[0].type, "pointerMove");
  assert(c.scripts[0].script.includes("desktopNeutralPoint"));
  assert(c.scripts[1].script.includes("location.hash=arguments[0]"));
  assert(c.scripts[2].script.includes("dataset.refKey"));
});

test("UI polish failure captures the isolated session before cleanup and preserves the error", async () => {
  const { mkdtemp, readFile, rm, writeFile } = await import("node:fs/promises");
  const { tmpdir } = await import("node:os");
  const path = await import("node:path");
  const { checkDesktopUiPolish } = await import("../app/tools/desktop-ui-polish-acceptance.mjs");
  const root = await mkdtemp(path.join(tmpdir(), "bible-input-fixture-"));
  const original = new Error("Fixture driver failure");
  try {
    await assert.rejects(checkDesktopUiPolish({
      execute: async () => { throw original; },
      screenshot: async destination => { await writeFile(destination, "synthetic screenshot fixture"); },
    }, root), error => error === original);
    const receipt = JSON.parse(await readFile(path.join(root, "ui-polish-failure.json"), "utf8"));
    assert.equal(receipt.status, "FAIL"); assert.equal(receipt.message, original.message);
    assert.match(await readFile(path.join(root, "ui-polish-failure.png"), "utf8"), /synthetic/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
test("pointer waits reject unbounded timing values before touching the client", async () => {
  const c = client();
  for (const timeoutMs of [0, -1, Infinity, 30001]) {
    await assert.rejects(prepareDesktopPointerTarget(c, ".fn-marker", { timeoutMs }));
  }
  assert.equal(c.scripts.length, 0);
});
