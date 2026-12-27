#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir } from "node:fs/promises";
import { resolve } from "node:path";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { initStores, setTagAssertion, setTokenRendering, applySpeechAttributionRange, createUserDataExport } from "../src/stores.js";
import { createVerseTarget, createSourceTokenTarget, createTagAssertion } from "../src/semantic-targets.js";
import { createMemoryUserStorageAdapter } from "../src/platform/browser-user-storage.js";
import { referenceContextKey } from "../src/reference-context.js";

const fixtureState = { translationId: "bsb" };
await initStores(fixtureState, createMemoryUserStorageAdapter());
setTagAssertion(fixtureState, createVerseTarget("john:1:1"), "favorite", true);
setTagAssertion(fixtureState, createVerseTarget("john:1:1"), "inquiry", true);
setTokenRendering(fixtureState, createSourceTokenTarget("john:1:1", { token_index: 2 }), "My saved wording");
applySpeechAttributionRange(fixtureState, "john:1:1", { start: 0, end: 5, text: "In th" }, "pink");
fixtureState.workspaceStore.opaque_home_test = { retain: ["unknown", 42] };
const fixture = createUserDataExport(fixtureState);
const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
assert(executablePath, "An installed Edge is required");
const evidence = process.env.HOME_SCREENSHOT_DIR;
if (evidence) await mkdir(evidence, { recursive: true });
const { server, url } = await startStaticAppServer({ port: 0 });
const browser = await chromium.launch({ executablePath, headless: true });
const results = [];

async function home(page) {
  await page.locator("#homeButton").click();
  await page.locator(".home-view").waitFor();
  await page.waitForFunction(() => window.scrollY === 0);
}
async function ready(page) {
  await page.waitForFunction(() => document.querySelector(".verse-row") && document.querySelector("#statusText")?.textContent.includes("data loaded") && history.state?.bibleAppReaderNavigation);
}
async function counts(page) {
  return page.locator("[data-home-count]").evaluateAll(nodes => Object.fromEntries(nodes.map(node => [node.dataset.homeCount, Number(node.textContent)])));
}
async function shot(page, name) {
  if (evidence) {
    await page.screenshot({ path: resolve(evidence, `${name}.png`) });
    await page.screenshot({ path: resolve(evidence, `${name}-full.png`), fullPage: true });
  }
}
async function importBackup(page, payload, mode = "merge") {
  const advanced = page.locator(".advanced-backup-options");
  if (!(await advanced.evaluate(node => node.open))) await advanced.locator(":scope > summary").click();
  const paste = page.locator(".paste-json-panel");
  if (!(await paste.evaluate(node => node.open))) await paste.locator(":scope > summary").click();
  await page.locator(".import-textarea").fill(JSON.stringify(payload));
  if (mode === "replace") {
    await page.getByRole("button", { name: "Replace all local data", exact: true }).click();
    await page.locator(".replace-confirmation .danger-button").click();
  } else await page.getByRole("button", { name: "Merge backup", exact: true }).click();
  await page.waitForFunction(() => /Backup merged|Local data replaced/.test(document.querySelector(".import-status")?.textContent));
}

try {
  // Cold Home reads only app manifests. No book, lexicon, or search corpus is
  // fetched just to display counts or choose the local exploration reference.
  const coldContext = await browser.newContext();
  const cold = await coldContext.newPage();
  const coldRequests = [];
  cold.on("request", request => coldRequests.push(request.url()));
  await cold.goto(`${url}/#/home`);
  await cold.locator(".home-view").waitFor();
  assert.deepEqual(await counts(cold), { marks: 0, favorites: 0, interpretations: 0, speech: 0 });
  assert.match(await cold.locator(".home-snapshot-note").textContent(), /Your study starts here/);
  assert.equal(coldRequests.filter(request => /\/data\/(verses|strongs|interlinear|lexicon|search)\//.test(request)).length, 0);
  await shot(cold, "home-empty");
  const exploreText = await cold.locator('[aria-labelledby="home-explore-title"] .home-reference').textContent();
  await cold.getByRole("button", { name: "Open passage", exact: true }).click();
  await ready(cold);
  const exploreHash = await cold.evaluate(() => location.hash);
  await home(cold);
  assert.equal(await cold.locator('[aria-labelledby="home-explore-title"] .home-reference').textContent(), exploreText);
  await coldContext.setOffline(true);
  await cold.getByRole("button", { name: "Open passage", exact: true }).click();
  await ready(cold);
  assert.equal(await cold.evaluate(() => location.hash), exploreHash, "Loaded bundled exploration still opens offline");
  assert.equal(coldRequests.filter(request => !request.startsWith(url)).length, 0, "Home uses no external services");
  await coldContext.close();
  results.push("Cold/empty Home, bounded local requests, stable exploration and offline reopen PASS");

  for (const layout of [
    { name: "desktop-light", width: 1365, height: 900, theme: "light" },
    { name: "desktop-dark", width: 1365, height: 900, theme: "dark" },
    { name: "narrow-light", width: 700, height: 900, theme: "light" },
    { name: "touch-dark", width: 390, height: 844, theme: "dark", touch: true },
    { name: "reflow-320", width: 320, height: 800, theme: "light" },
  ]) {
    const context = await browser.newContext({ viewport: { width: layout.width, height: layout.height }, hasTouch: Boolean(layout.touch), isMobile: Boolean(layout.touch), colorScheme: layout.theme, reducedMotion: "reduce" });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    await page.addInitScript(payload => {
      if (sessionStorage.getItem("home-fixture-seeded")) return;
      localStorage.setItem("bibleapp:verse-tags:v1", JSON.stringify(payload.stores.tags));
      localStorage.setItem("bibleapp:translation-workspace:v1", JSON.stringify(payload.stores.workspace));
      sessionStorage.setItem("home-fixture-seeded", "true");
    }, fixture);
    await page.goto(`${url}/#/read/kjv/john/1/5`);
    await ready(page);
    if (await page.locator("html").getAttribute("data-theme") !== layout.theme) await page.locator("#themeToggle").click();
    let lockedStudy = null;
    if (layout.name === "desktop-light") {
      await page.locator('.verse-row[data-verse="5"] .strong-token').first().click();
      await page.locator(".reader-context-word").waitFor();
      lockedStudy = await page.locator("#detailTitle").textContent();
    }
    await home(page);
    assert.match(await page.locator('[aria-labelledby="home-reading-title"]').textContent(), /King James Version.*John 1:5/s);
    assert.match(await page.locator(".home-excerpt").textContent(), /light shineth/);
    assert.deepEqual(await counts(page), { marks: 2, favorites: 1, interpretations: 1, speech: 1 });
    const saved = await page.evaluate(() => history.state.bibleAppReaderNavigation);
    const bounds = await page.locator(".home-view").evaluate(node => ({ overflow: document.documentElement.scrollWidth - innerWidth,
      invalid: [...node.querySelectorAll("button")].filter(button => button.getBoundingClientRect().height < 44 || !button.textContent.trim()).map(button => button.textContent),
      clipped: [...node.querySelectorAll("p, dt, dd, button")].filter(child => child.scrollWidth > child.clientWidth + 1).map(child => child.textContent),
    }));
    assert(bounds.overflow <= 1, `${layout.name}: horizontal overflow`);
    assert.deepEqual(bounds.invalid, [], "Touch-sized, named actions");
    assert.deepEqual(bounds.clipped, [], "Readable labels and reference text");
    await shot(page, `home-${layout.name}`);
    const continueButton = page.getByRole("button", { name: "Continue reading", exact: true });
    await continueButton.focus();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Shift+Tab");
    assert(await continueButton.evaluate(node => node.matches(":focus-visible")), "Keyboard focus is visible");
    await continueButton.press("Enter");
    await ready(page);
    const restored = await page.evaluate(() => history.state.bibleAppReaderNavigation);
    assert.equal(await page.evaluate(() => location.hash), "#/read/kjv/john/1/5");
    assert.equal(referenceContextKey(restored.readerContext, "verse"), referenceContextKey(saved.readerContext, "verse"));
    for (const key of ["token_index", "strong_code", "original", "language"]) {
      assert.equal(restored.readerContext.word?.[key] ?? null, saved.readerContext.word?.[key] ?? null);
    }
    assert.deepEqual(restored.textSpanTarget, saved.textSpanTarget);
    assert(Math.abs(restored.pageY - saved.pageY) <= 2, "Continue restores Reader scroll");
    if (lockedStudy) {
      assert(saved.readerContext.word?.token_index, "The resume scenario has a real selected source token");
      assert.equal(await page.locator(".reader-context-word").count(), 1, "Selected word highlight survives Home");
      assert.equal(await page.locator("#detailTitle").textContent(), lockedStudy, "Home retains the locked Study surface");
    }
    await home(page);
    await page.reload();
    await page.locator(".home-view").waitFor();
    assert.match(await page.locator('[aria-labelledby="home-reading-title"]').textContent(), /King James Version.*John 1:5/s, "Home reload retains the history entry's reading location");
    assert.equal(await page.locator(".home-excerpt").count(), 0, "Cold Home does not load or invent an excerpt");
    await page.getByRole("button", { name: "Continue reading", exact: true }).click();
    await ready(page);
    assert.equal(await page.evaluate(() => location.hash), "#/read/kjv/john/1/5");

    if (layout.name === "desktop-light") {
      await home(page);
      await page.locator('.home-action[data-ui-action="my-data"]').click();
      await page.getByRole("heading", { name: "Saved study", exact: true }).waitFor();
      const added = structuredClone(fixture);
      const mark = createTagAssertion(createVerseTarget("psalms:23:1"), "favorite");
      added.stores.tags.tag_assertions[mark.id] = mark;
      await importBackup(page, added);
      assert.equal(await page.evaluate(() => location.hash), "#/home", "Import must preserve Home and Reader snapshot");
      assert.deepEqual(await counts(page), { marks: 3, favorites: 2, interpretations: 1, speech: 1 });
      await importBackup(page, { ...fixture, stores: { ...fixture.stores, tags: {}, workspace: {}, assertions: {} } }, "replace");
      assert.deepEqual(await counts(page), { marks: 0, favorites: 0, interpretations: 0, speech: 0 });
      await importBackup(page, fixture, "replace");
      assert.deepEqual(await counts(page), { marks: 2, favorites: 1, interpretations: 1, speech: 1 }, "Restored backup updates Home immediately");
      await page.goto(`${url}/?profile=lab#/home`);
      await page.locator(".home-view").waitFor();
      assert.deepEqual(await counts(page), { marks: 0, favorites: 0, interpretations: 0, speech: 0 }, "Lab has its own empty authority");
      await page.goto(`${url}/#/home`);
      await page.locator(".home-view").waitFor();
      assert.deepEqual(await counts(page), { marks: 2, favorites: 1, interpretations: 1, speech: 1 }, "Stable authority survives Lab and backup flows");
      results.push("Live merge/replace/recovery refresh and Stable/Lab isolation PASS");
    }
    assert.deepEqual(errors, [], `${layout.name}: browser health`);
    await context.close();
    results.push(`${layout.name}: reading context, keyboard resume, reload, layout and browser health PASS`);
  }
  console.log(JSON.stringify({ status: "PASS", results }, null, 2));
} finally {
  await browser.close();
  await new Promise(resolveClose => server.close(resolveClose));
}
