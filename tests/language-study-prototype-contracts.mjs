#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  FIXTURES, VIEWPORTS, SCENARIOS, COMPACT_CSS, PAGE_CSS, PROTOTYPE_CSS,
} from "../app/tools/language-study-layout-prototypes.mjs";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const css = await readFile(path.join(root, "app/styles-study.css"), "utf8");
const html = await readFile(path.join(root, "app/index.html"), "utf8");

test("prototypes reuse exact Hebrew and Greek edition pairs", () => {
  assert.deepEqual(FIXTURES.map((item) => [item.key, ...item.editions]), [
    ["psalms-23", "wlc", "wlco"], ["john-1", "nestle", "tr94"],
  ]);
  for (const fixture of FIXTURES) assert.match(fixture.key, /^[a-z0-9-]+$/);
});

test("comparison matrix contains controlled baseline and both visual mocks", () => {
  assert.deepEqual(SCENARIOS.map((item) => item.key), [
    "baseline-standard", "baseline-expanded", "compact-standard",
    "compact-expanded", "page-expanded", "compact-narrow", "page-narrow",
  ]);
  assert.deepEqual(VIEWPORTS.desktop, { width: 1600, height: 900 });
  assert.deepEqual(VIEWPORTS.narrow, { width: 900, height: 760 });
  for (const item of SCENARIOS) {
    assert.ok(VIEWPORTS[item.viewport], "unknown viewport");
    assert.ok(["baseline", "compact", "page"].includes(item.prototype));
    assert.ok(["standard", "expanded"].includes(item.width));
  }
});

test("test-only CSS never hides or replaces Scripture/actions", () => {
  for (const [mode, rules] of [["compact", COMPACT_CSS], ["page", PAGE_CSS]]) {
    assert.ok(rules.includes('data-qa-language-prototype="' + mode + '"'));
    assert.doesNotMatch(rules, /@import|url\s*\(|display\s*:\s*none\b|visibility\s*:\s*hidden\b|opacity\s*:\s*0\b/i);
    assert.doesNotMatch(rules, /(?:^|[\s;])content\s*:/m);
    assert.doesNotMatch(rules, /(?:background-image|pointer-events)\s*:/i);
    assert.equal(rules.split("{").length, rules.split("}").length);
  }
  assert.match(COMPACT_CSS, /@container study-workspace \(min-width: 600px\)/);
  assert.doesNotMatch(COMPACT_CSS, /position\s*:\s*fixed/i);
  assert.match(PAGE_CSS, /@media \(max-width: 980px\)/);
});

test("mock styles target real Reader structure, not a new route", () => {
  for (const token of [
    ".original-language-word-grid", ".interlinear-token.original-language-word-card",
    ".original-language-word-summary", ".original-language-word-source",
    ".original-language-word-origin",
  ]) assert.ok(css.includes(token), "unknown selector: " + token);
  assert.ok(html.includes('id="detailPane"'));
  assert.ok(html.includes('id="detailContent"'));
  assert.match(PAGE_CSS, /#detailPane/);
  assert.doesNotMatch(PROTOTYPE_CSS, /(?:location\.|history\.|localStorage|indexedDB|fetch\(|window\.open|appendChild|innerHTML)/);
  assert.match(css, /grid-template-columns:\s*repeat\(auto-fit,\s*minmax\(min\(100%,\s*280px\)/);
});
