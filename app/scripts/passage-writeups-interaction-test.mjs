#!/usr/bin/env node
// #147 isolated Microsoft Edge journey. Never use owner browser profiles,
// personal notes, installed-app data, another host, or remote services.
import assert from "node:assert/strict";
import { existsSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { formatPassageWriteup } from "../src/passage-writeups.js";

const executablePath = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
assert(executablePath, "Microsoft Edge is required for this Reader UI gate.");
// Reuse accepted main/lifecycle evidence when only the later isolated journeys failed.
const argumentsAfterScript = process.argv.slice(2);
assert(argumentsAfterScript.length === 0 ||
  (argumentsAfterScript.length === 1 &&
    ["--scenario=remaining", "--scenario=after-authority"].includes(argumentsAfterScript[0])),
  "Use the full journey, --scenario=remaining, or --scenario=after-authority.");
const remainingOnly = argumentsAfterScript.length === 1;
const afterAuthorityOnly = argumentsAfterScript[0] === "--scenario=after-authority";
const screenshotDir = process.env.BIBLE_WRITEUPS_SCREENSHOT_DIR || null;
if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });
async function capture(page, name) {
  if (screenshotDir) await page.screenshot({ path: join(screenshotDir, name + ".png") });
}

const { server, url } = await startStaticAppServer({ port: 0 });
let browser;
const checks = [];
const verify = (condition, label) => {
  assert(condition, label);
  checks.push(label);
};
async function ready(page) {
  await page.waitForFunction(() =>
    document.querySelector(".verse-row[data-verse='1']") &&
    document.querySelector("#chapterTitle")?.textContent?.includes("John 1"),
  );
}
async function workspace(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const databaseName = document.documentElement.dataset.userStorageDatabase;
    const request = indexedDB.open(databaseName, 2);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const query = db.transaction("user_stores").objectStore("user_stores").get("workspace");
      query.onsuccess = () => { db.close(); resolve(query.result?.value || {}); };
      query.onerror = () => { db.close(); reject(query.error); };
    };
  }));
}
async function persisted(page, condition) {
  // Condition must be checked against the authoritative workspace, not just
  // its existence. The first write can be persisted before the edit/delete
  // we are waiting for, so one early workspace read is not sufficient.
  for (let attempt = 0; attempt < 80; attempt++) {
    const state = await workspace(page);
    if (condition(state)) {
      verify(true, "authoritative IndexedDB workspace matches expected write-up state");
      return state;
    }
    await page.waitForTimeout(50);
  }
  assert.fail("The expected write-up change was not confirmed in IndexedDB.");
}

async function openWriteups(page) {
  await page.locator("#showWriteups").click();
  await page.locator(".passage-writeups-view[data-writeup-mode='list']").waitFor();
}
async function openDisclosure(page, selector) {
  const disclosure = page.locator(selector);
  if (!(await disclosure.evaluate(node => node.open))) await disclosure.locator(":scope > summary").click();
}
async function editTitle(page, value) {
  await openDisclosure(page, ".passage-writeup-options");
  await page.getByLabel("Title (optional)", { exact: true }).fill(value);
}
async function chooseTag(page, id) {
  await openDisclosure(page, ".passage-writeup-options");
  const tag = page.locator('.passage-writeup-tag[data-tag-id="' + id + '"]');
  await tag.click();
  verify(await tag.getAttribute("aria-pressed") === "true", "catalog tag selected without typing its identity");
}
async function waitForPassageChoices(page) {
  await page.waitForFunction(() => document.querySelector(".passage-writeup-chooser")?.dataset.loadState === "ready");
}
async function choosePassage(page, { book, chapter, first, last = "" }) {
  await openDisclosure(page, ".passage-writeup-chooser");
  await waitForPassageChoices(page);
  if (await page.getByLabel("Passage book").inputValue() !== book) {
    await page.getByLabel("Passage book").selectOption(book);
    await waitForPassageChoices(page);
  }
  await page.getByLabel("Passage chapter").selectOption(String(chapter));
  await page.getByLabel("First verse", { exact: true }).selectOption(String(first));
  await page.getByLabel("Last verse (optional)").selectOption(String(last));
}
async function addPassage(page, selection) {
  await choosePassage(page, selection);
  const count = await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count();
  await page.getByRole("button", { name: "Add passage" }).click();
  const completion = await page.waitForFunction(n => {
    const current = document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length;
    if (current === n + 1) return "added";
    const status = document.querySelector(".passage-writeup-status");
    if (status?.dataset.status === "error") return "rejected: " + status.textContent;
    return null;
  }, count);
  assert.equal(await completion.jsonValue(), "added", "Passage addition must succeed, not silently time out.");
}
async function expectAutoAttachedVerse(page, exactLabel) {
  await page.waitForFunction(label => {
    const refs = document.querySelectorAll(".passage-writeup-queue-label");
    return refs.length === 1 && refs[0].textContent === label &&
      !document.querySelector(".passage-writeup-current");
  }, exactLabel);
  verify(await page.locator(".passage-writeup-queue-label").allTextContents().then(
      labels => labels.length === 1 && labels[0] === exactLabel) &&
    await page.locator(".passage-writeup-current").count() === 0,
    "new Write-up independently verifies the explicit " + exactLabel + " Reader verse without a duplicate");
}
async function invalidateSourceCache(page) {
  await page.evaluate(async () => {
    const { invalidatePhysicalPackData } = await import("/src/data-service.js");
    invalidatePhysicalPackData();
  });
}

// Inspect the actual Edge accessibility tree, not inferred DOM roles or
// source-only accessibility claims. This does not reproduce Narrator/NVDA speech.
async function accessibleNodes(locator) {
  const nodes = [];
  function visit(value) {
    if (Array.isArray(value)) { value.forEach(visit); return; }
    if (!value || typeof value !== "object") return;
    if (typeof value.role === "string") nodes.push(value);
    for (const child of value.children || []) visit(child);
  }
  visit(await locator.ariaSnapshotJSON());
  return nodes;
}
const hasAccessibleName = (nodes, role, name) =>
  nodes.some(node => node.role === role && node.name === name);
// These delayed/failing adapter cases use the real view and Study history in
// Edge, with a synthetic memory store. The ordinary journey below separately
// proves the actual browser adapter. No production test hooks are introduced.
async function lifecycleBoundaries(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(url + "/#/read/bsb/john/1/1");
    await ready(page);
    await page.evaluate(async () => {
      const stores = await import("/src/stores.js");
      const { createMemoryUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
      const { createPassageWriteupsView } = await import("/src/views/passage-writeups-view.js");
      const domain = await import("/src/passage-writeups.js");
      const { createVerseTarget } = await import("/src/semantic-targets.js");
      const dom = await import("/src/dom.js");
      const state = { translationId: "bsb", bookId: "john", chapter: 1,
        verseBook: { translation: { id: "bsb" }, book: { id: "john" },
          chapters: { 1: { 1: "Synthetic Reader locator" } } },
        manifest: { translations: [{ id: "bsb", code: "BSB" }, { id: "kjv", code: "KJV" }],
          books: [{ id: "john", name: "John" }, { id: "romans", name: "Romans" }, { id: "jude", name: "Jude" }] } };
      const adapter = createMemoryUserStorageAdapter();
      await stores.initStores(state, adapter);
      const fixture = { state, stores, domain, dom, clipboard: [], clipboardMode: "copied", saveMode: "normal" };
      const ordinarySave = adapter.save.bind(adapter);
      adapter.save = async (name, value) => {
        if (fixture.saveMode === "fail") throw new Error("Synthetic persistence refusal");
        if (fixture.saveMode === "delay") {
          fixture.saveMode = "normal";
          await new Promise(resolve => { fixture.release = resolve; });
        }
        return ordinarySave(name, value);
      };
      const ctx = { state, findBook: id => state.manifest.books.find(book => book.id === id),
        platform: { files: { copyText: async text => {
          fixture.clipboard.push(text);
          if (fixture.clipboardMode === "delay") return new Promise(resolve => {
            fixture.releaseCopy = () => resolve({ status: "unavailable" });
          });
          if (fixture.clipboardMode === "reject") throw new Error("Synthetic clipboard refusal");
          return { status: fixture.clipboardMode };
        } } } };
      fixture.show = createPassageWriteupsView(ctx);
      fixture.other = () => dom.setDetail("Other study tool", document.createElement("div"), { viewId: "my-data" });
      fixture.back = dom.goBackDetail;
      fixture.record = () => Object.values(state.workspaceStore.passage_writeups || {}).find(row => row.body);
      fixture.seedFuture = async () => {
        const record = domain.createPassageWriteup({ id: "writeup:future-clock", title: "Future clock",
          body: "Synthetic future timestamp", created_at: "2099-01-01T00:00:00.000Z",
          references: [{ target: createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: 1 }) }] });
        await stores.savePassageWriteup(state, record, { expected_revision: 0 });
        fixture.show({ selectedId: record.id, history: "replace" });
      };
      window.writeupFixture = fixture;
      fixture.show();
    });
    for (const selection of [
      null,
      { translation_id: "kjv", book_id: "john", chapter: 1, verse: 1 },
      { translation_id: "bsb", book_id: "romans", chapter: 1, verse: 1 },
      { translation_id: "bsb", book_id: "john", chapter: 2, verse: 1 },
      { translation_id: "bsb", book_id: "john", chapter: 1, verse: 2 },
    ]) {
      await page.evaluate(value => {
        window.writeupFixture.state.activeReferenceContext = value;
        window.writeupFixture.show({ selectedId: "new", history: "replace" });
      }, selection);
      verify(await page.locator(".passage-writeup-current").count() === 0 &&
        await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count() === 0,
      "Auto-attachment rejects missing, mismatched or unavailable Reader context without guessing verse 1");
    }
    await page.evaluate(() => {
      window.writeupFixture.state.activeReferenceContext =
        { translation_id: "bsb", book_id: "john", chapter: 1, verse: 1 };
      window.writeupFixture.show({ selectedId: "new", history: "replace" });
    });
    await page.waitForFunction(() =>
      document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 1);
    verify((await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").first().textContent()).includes("John 1:1 [BSB]") &&
      await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
      "a valid committed Reader verse is verified and preattached without stealing writing focus");
    verify(await page.locator(".passage-writeup-current").count() === 0,
      "The already-attached Reader verse needs no redundant Add current action");
    await page.evaluate(() => {
      const state = window.writeupFixture.state;
      state.verseBook.chapters[1][2] = "Synthetic second Reader locator";
      state.activeReferenceContext = { translation_id: "bsb", book_id: "john", chapter: 1, verse: 2 };
      window.writeupFixture.other();
      window.writeupFixture.back();
    });
    verify(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count() === 1 &&
      await page.locator(".passage-writeup-current").count() === 0,
      "Returning to the preserved draft keeps its earlier passage; no duplicate current-verse action is shown");
    await addPassage(page, { book: "john", chapter: 1, first: 2 });
    await addPassage(page, { book: "john", chapter: 1, first: 3 });
    await addPassage(page, { book: "john", chapter: 1, first: 5 });
    await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 4);
    verify(await page.locator(".passage-writeup-multi-verses, .passage-writeup-add-multiple").count() === 0,
      "The fallback no longer presents a competing multi-verse chip selector");
    const selectedLabels = await page.locator(".passage-writeup-queue-label").allTextContents();
    verify(selectedLabels.some(label => label.includes("John 1:3 [BSB]")) &&
      selectedLabels.some(label => label.includes("John 1:5 [BSB]")) &&
      await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
      "Independent fallback single-verse additions preserve disjoint verses and writing focus");
    await page.evaluate(() => {
      delete window.writeupFixture.state.verseBook.chapters[1][2];
      window.writeupFixture.state.activeReferenceContext = null;
      window.writeupFixture.show({ history: "replace" });
    });
    await page.getByRole("button", { name: "New write-up" }).focus();
    await page.keyboard.press("Enter");
    verify(await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
      "keyboard New write-up focuses the personal note body");
    await editTitle(page, "Lifetime fixture");
    const marksBefore = await page.evaluate(() => JSON.stringify(window.writeupFixture.state.tagStore));
    await chooseTag(page, "tag:favorite");
    verify(await page.evaluate(() => JSON.stringify(window.writeupFixture.state.tagStore)) === marksBefore,
      "draft note tag toggles do not mutate Scripture Study Marks");
    await page.getByLabel("Personal interpretation").fill("Saved Hebrew שלום and Greek λόγος <img src=x onerror=alert(1)> **text**");
    await addPassage(page, { book: "john", chapter: 1, first: 1 });
    await page.evaluate(() => window.writeupFixture.show());
    verify(await page.getByLabel("Title (optional)", { exact: true }).inputValue() === "Lifetime fixture",
      "repeated Write-ups activation retains the unsaved draft");
    page.once("dialog", dialog => dialog.dismiss());
    await page.getByRole("button", { name: "Discard draft", exact: true }).click();
    verify(await page.getByLabel("Title (optional)", { exact: true }).inputValue() === "Lifetime fixture",
      "declined discard keeps the draft");
    await page.getByRole("button", { name: "Back to saved write-ups" }).click();
    await page.getByRole("button", { name: "Resume draft: Lifetime fixture", exact: true }).click();
    verify(await page.getByLabel("Title (optional)", { exact: true }).inputValue() === "Lifetime fixture",
      "Back preserves the confirmed draft and Resume reopens the same identity");
    await page.waitForFunction(() => document.querySelector(".passage-writeups-view")?.dataset.draftStatus === "persisted");
    await page.evaluate(() => { window.writeupFixture.saveMode = "delay"; });
    await page.getByRole("button", { name: "Save write-up" }).click();
    await page.waitForFunction(() => typeof window.writeupFixture.release === "function");
    verify(await page.getByLabel("Personal interpretation").isDisabled() &&
      await page.locator('.passage-writeup-tag[data-tag-id="tag:favorite"]').isDisabled(), "pending save freezes the body and draft tag choices");
    await page.evaluate(() => { window.writeupFixture.other(); window.writeupFixture.release(); });
    await page.waitForFunction(() => window.writeupFixture.record()?.revision === 1);
    await page.evaluate(() => window.writeupFixture.back());
    await page.getByRole("button", { name: "Save changes" }).waitFor();
    verify(await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
      "returning after detached save focuses the committed editor");
    await page.getByLabel("Personal interpretation").fill("Unsaved draft must not be copied");
    await page.getByRole("button", { name: "Copy plain text" }).click();
    await page.waitForFunction(() => document.querySelector(".passage-writeup-copy [role=status]")?.textContent === "Saved write-up copied.");
    verify(await page.evaluate(() => {
      const fixture = window.writeupFixture;
      return fixture.clipboard.at(-1) === fixture.domain.formatPassageWriteup(fixture.record());
    }), "clipboard success includes only selected saved text, references and Unicode, excluding unsaved edits");
    verify(await page.locator(".passage-writeups-view img").count() === 0, "HTML-like author text creates no executable DOM");
    for (const mode of ["unavailable", "reject"]) {
      await page.evaluate(value => { window.writeupFixture.clipboardMode = value; }, mode);
      await page.getByRole("button", { name: "Copy Markdown" }).click();
      const fallback = page.getByLabel("Select and copy saved write-up");
      await fallback.waitFor({ state: "visible" });
      verify(await fallback.inputValue() === await page.evaluate(() => {
        const fixture = window.writeupFixture;
        return fixture.domain.formatPassageWriteup(fixture.record(), { format: "markdown" });
      }), "clipboard " + mode + " exposes exact saved Markdown through manual fallback");
    }
    await page.evaluate(() => { window.writeupFixture.clipboardMode = "delay"; });
    const copyCount = await page.evaluate(() => window.writeupFixture.clipboard.length);
    await page.getByRole("button", { name: "Copy plain text" }).click();
    await page.waitForFunction(() => typeof window.writeupFixture.releaseCopy === "function");
    verify(await page.getByRole("button", { name: "Copy Markdown" }).isDisabled() &&
      await page.getByRole("button", { name: "Copy plain text" }).isDisabled(),
    "pending clipboard operation serializes both copy formats");
    await page.getByRole("button", { name: "Copy Markdown" }).evaluate(node => node.click());
    verify(await page.evaluate(() => window.writeupFixture.clipboard.length) === copyCount + 1,
      "disabled second copy cannot reorder clipboard side effects");
    await page.evaluate(() => window.writeupFixture.releaseCopy());
    await page.waitForFunction(() => !document.querySelector(".passage-writeup-copy button")?.disabled);
    verify(await page.getByLabel("Select and copy saved write-up").inputValue() ===
      await page.evaluate(() => window.writeupFixture.domain.formatPassageWriteup(window.writeupFixture.record())),
    "delayed clipboard fallback retains the selected format and saved content");
    await page.evaluate(() => { window.writeupFixture.clipboardMode = "copied"; });
    await page.evaluate(() => { window.writeupFixture.saveMode = "fail"; });
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.startsWith("Save not confirmed"));
    verify(await page.evaluate(() => window.writeupFixture.record().revision === 1) &&
      await page.getByLabel("Personal interpretation").inputValue() === "Unsaved draft must not be copied",
    "failed save retains draft and leaves the existing saved record unchanged");
    const originalTheme = await page.locator("html").getAttribute("data-theme");
    for (const theme of ["light", "dark"]) {
      if (await page.locator("html").getAttribute("data-theme") !== theme) await page.locator("#themeToggle").click();
      const contrast = await page.locator(".passage-writeup-status").evaluate(node => {
        const rgba = value => value.match(/[\d.]+/g)?.map(Number) || [];
        let parent = node, background = [];
        while (parent) {
          background = rgba(getComputedStyle(parent).backgroundColor);
          if (background.length >= 3 && (background.length === 3 || background[3] === 1)) break;
          parent = parent.parentElement;
        }
        const foreground = rgba(getComputedStyle(node).color);
        if (!parent || foreground.length < 3 || (foreground.length > 3 && foreground[3] !== 1)) return 0;
        const luminance = channels => channels.slice(0, 3).map(value => {
          const s = value / 255;
          return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
        }).reduce((sum, value, index) => sum + value * [0.2126, 0.7152, 0.0722][index], 0);
        const a = luminance(foreground), b = luminance(background);
        return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
      });
      verify(contrast >= 4.5, theme + " unsuccessful-save text meets 4.5:1 contrast (" + contrast.toFixed(2) + ")");
      await page.locator(".passage-writeup-status").scrollIntoViewIfNeeded();
      await capture(page, "writeups-unsuccessful-save-" + theme);
    }
    if (await page.locator("html").getAttribute("data-theme") !== originalTheme) await page.locator("#themeToggle").click();
    await capture(page, "writeups-unsuccessful-save");
    await page.evaluate(() => { window.writeupFixture.saveMode = "normal"; });
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForFunction(() => window.writeupFixture.record()?.revision === 2);
    verify(await page.evaluate(() => Object.keys(window.writeupFixture.state.workspaceStore.passage_writeups).length === 1),
      "retry after detached save edits the same identity without creating a duplicate");

    // Retain both an editor and a list in Study history, then delete through a
    // distinct editor. Neither history snapshot may expose the deleted body.
    await page.evaluate(() => window.writeupFixture.other());
    await page.evaluate(() => window.writeupFixture.show());
    await page.evaluate(() => window.writeupFixture.other());
    await page.evaluate(() => window.writeupFixture.show({ selectedId: window.writeupFixture.record().id }));
    await page.locator(".passage-writeup-delete summary").click();
    await page.getByLabel("I want to delete this saved write-up").check();
    await capture(page, "writeups-delete-confirmation");
    await page.getByRole("button", { name: "Confirm deletion" }).click();
    await page.waitForFunction(() => !window.writeupFixture.record());
    await page.evaluate(() => { window.writeupFixture.back(); window.writeupFixture.back(); });
    verify(await page.locator(".passage-writeup-card").count() === 0,
      "restored saved list removes deleted note excerpts");
    await page.evaluate(() => { window.writeupFixture.back(); window.writeupFixture.back(); });
    const deletedView = await page.locator(".passage-writeups-view").evaluate(node => ({
      mode: node.dataset.writeupMode, text: node.textContent,
      editors: node.querySelectorAll(".passage-writeup-form, .passage-writeup-copy").length,
    }));
    verify(deletedView.editors === 0 && !deletedView.text.includes("Unsaved draft must not be copied") &&
      (deletedView.mode === "list" || deletedView.text.includes("no longer available")),
    "restored deleted editor exposes neither body nor copy action: " + JSON.stringify(deletedView));
    await page.evaluate(() => window.writeupFixture.seedFuture());
    await page.getByLabel("Personal interpretation").fill("Future record edited on this device");
    await page.getByRole("button", { name: "Save changes" }).click();
    await page.waitForFunction(() => window.writeupFixture.record()?.revision === 2);
    verify(await page.evaluate(() => window.writeupFixture.record().updated_at > "2099-01-01T00:00:00.000Z"),
      "editing an imported future timestamp advances without stale-time failure");
    const futureSavedAt = await page.evaluate(() => window.writeupFixture.record().updated_at);
    await page.locator(".passage-writeup-delete summary").click();
    await page.getByLabel("I want to delete this saved write-up").check();
    await page.getByRole("button", { name: "Confirm deletion" }).click();
    await page.waitForFunction(() => !window.writeupFixture.record());
    verify(await page.evaluate(previous => window.writeupFixture.state.workspaceStore.passage_writeups["writeup:future-clock"].deleted_at > previous, futureSavedAt),
      "deleting an imported future timestamp advances to a body-free tombstone");

    // The chooser and final verifier have separate async lifetimes. Neither
    // may accept a source result after leaving and restoring this Study view.
    await page.getByRole("button", { name: "New write-up" }).click();
    await openDisclosure(page, ".passage-writeup-chooser");
    await waitForPassageChoices(page);
    await page.getByLabel("Passage book").selectOption("jude");
    await waitForPassageChoices(page);
    let releaseSource;
    let sourceGate = new Promise(resolve => { releaseSource = resolve; });
    let sourceRequested = false;
    await page.route("**/data/verses/kjv/jude.json*", async route => {
      sourceRequested = true;
      await sourceGate;
      await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
        translation: { id: "kjv", code: "KJV" }, book: { id: "jude" }, chapters: { 1: { 1: "Synthetic complete verse" } },
      }) });
    });
    await page.getByLabel("Passage translation").selectOption("kjv");
    for (let attempt = 0; !sourceRequested && attempt < 100; attempt++) await page.waitForTimeout(20);
    verify(sourceRequested, "delayed chooser source fixture was requested");
    await page.evaluate(() => { window.writeupFixture.other(); window.writeupFixture.back(); });
    releaseSource();
    await page.waitForFunction(() => document.querySelector(".passage-writeup-chooser")?.dataset.loadState === "interrupted");
    verify(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count() === 0,
      "restored editor refuses stale chooser completion");
    await page.getByRole("button", { name: "Retry passage choices" }).click();
    await waitForPassageChoices(page);
    await page.getByLabel("Passage chapter").selectOption("1");
    await page.getByLabel("First verse", { exact: true }).selectOption("1");
    await page.getByLabel("Last verse (optional)").selectOption("");
    sourceRequested = false;
    sourceGate = new Promise(resolve => { releaseSource = resolve; });
    await invalidateSourceCache(page);
    await page.getByRole("button", { name: "Add passage" }).click();
    for (let attempt = 0; !sourceRequested && attempt < 100; attempt++) await page.waitForTimeout(20);
    verify(sourceRequested, "final verifier independently requests the changed packaged source");
    await page.evaluate(() => { window.writeupFixture.other(); window.writeupFixture.back(); });
    releaseSource();
    await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.includes("interrupted"));
    verify(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count() === 0,
      "restored editor refuses stale final verification");
    await addPassage(page, { book: "jude", chapter: 1, first: 1 });
    verify(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count() === 1,
      "explicit retry after interruption can add the exact selected passage");
    await referenceBoundaryCases(page);
    await searchAndReplacementCases(page);
    verify(errors.length === 0, "synthetic lifecycle boundary journey has no page errors");
  } finally { await context.close(); }
}

// Real IndexedDB transactions in distinct pages of one synthetic browser
// context. A UI save and another ordinary workspace writer share one authority.
async function browserAuthorityBoundaries(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 850 } });
  try {
    const first = await context.newPage(), stale = await context.newPage();
    for (const page of [first, stale]) {
      await page.goto(url + "/#/read/bsb/john/1/1");
      await ready(page); await openWriteups(page);
    }
    // Both tabs start from one settled authority before autosave begins.
    // A stale draft write is itself a workspace contender, not just final Save.
    await first.getByRole("button", { name: "New write-up" }).click();
    await expectAutoAttachedVerse(first, "John 1:1 [BSB]");
    await editTitle(first, "Stable winner");
    await first.getByLabel("Personal interpretation").fill("Synthetic private note A");
    await first.waitForFunction(() => document.querySelector(".passage-writeups-view")?.dataset.draftStatus === "persisted");
    await first.getByRole("button", { name: "Save write-up" }).click();
    await first.getByRole("button", { name: "Save changes" }).waitFor();
    const before = await workspace(first);
    await stale.getByRole("button", { name: "New write-up" }).click();
    await expectAutoAttachedVerse(stale, "John 1:1 [BSB]");
    await editTitle(stale, "Stale draft");
    await stale.getByLabel("Personal interpretation").fill("Synthetic private note B");
    await stale.getByRole("button", { name: "Save write-up" }).click();
    await stale.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.startsWith("Save not confirmed"));
    verify(JSON.stringify(await workspace(stale)) === JSON.stringify(before) &&
      await stale.getByLabel("Title (optional)", { exact: true }).inputValue() === "Stale draft",
      "real IndexedDB stale-tab save refuses overwrite and retains its unsaved draft");
    await capture(stale, "writeups-real-tab-conflict");
    await stale.reload(); await ready(stale); await openWriteups(stale);
    verify(await stale.getByRole("button", { name: "Stable winner", exact: true }).count() === 1 &&
      await stale.locator(".passage-writeup-card").count() === 1,
      "reloaded stale tab sees the independently committed winner");

    // Both live notes coexist: absence is checked before deletion in either profile.
    const lab = await context.newPage();
    await lab.goto(url + "/?profile=lab#/read/bsb/john/1/2");
    await ready(lab); await openWriteups(lab);
    verify(await lab.locator(".passage-writeup-card").count() === 0,
      "Lab cannot retrieve a live Stable note");
    await lab.getByRole("button", { name: "New write-up" }).click();
    await expectAutoAttachedVerse(lab, "John 1:2 [BSB]");
    await editTitle(lab, "Lab independent note");
    await lab.getByLabel("Personal interpretation").fill("Synthetic Lab-only note");
    await lab.getByRole("button", { name: "Save write-up" }).click();
    await lab.getByRole("button", { name: "Save changes" }).waitFor();
    await lab.setViewportSize({ width: 390, height: 844 });
    await capture(lab, "writeups-live-lab-isolation-narrow");
    await first.reload(); await ready(first); await openWriteups(first);
    verify(await first.getByRole("button", { name: "Stable winner", exact: true }).count() === 1 &&
      await first.getByRole("button", { name: "Lab independent note", exact: true }).count() === 0,
      "Stable cannot retrieve a live Lab note while preserving its own live record");

    // Low-level contenders use the real production adapter and IndexedDB. All
    // ordinary workspace saves must compare, not only the Write-ups API.
    const third = await context.newPage();
    await third.goto(url + "/#/read/bsb/john/1/1"); await ready(third);
    for (const page of [first, stale, third]) {
      await page.evaluate(async () => {
        const { createBrowserUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
        const adapter = createBrowserUserStorageAdapter({ profileId: "stable" });
        await adapter.initialize([{ name: "workspace", fallback: { version: 3 } }]);
        window.casFixture = { adapter, baseline: adapter.readCurrent("workspace", {}) };
      });
    }
    const outcomes = await Promise.all([first, stale].map((page, index) =>
      page.evaluate(async index => {
        const { adapter, baseline } = window.casFixture;
        try { await adapter.save("workspace", { ...baseline, synthetic_race: index }); return "saved"; }
        catch { return "refused"; }
      }, index)));
    verify(outcomes.filter(value => value === "saved").length === 1 &&
      outcomes.filter(value => value === "refused").length === 1,
      "simultaneous real IndexedDB transactions retain exactly one complete winner");
    const winner = await workspace(first);
    const ordinary = await third.evaluate(async () => {
      const { adapter, baseline } = window.casFixture;
      try { await adapter.save("workspace", { ...baseline, verse_drafts: {} }); return "saved"; }
      catch { return "refused"; }
    });
    verify(ordinary === "refused" && JSON.stringify(await workspace(third)) === JSON.stringify(winner),
      "stale ordinary workspace save cannot erase a concurrently committed write-up or state");
    verify(Object.values(winner.passage_writeups).some(row => row.title === "Stable winner"),
      "atomic contention preserves existing valid write-ups");
  } finally { await context.close(); }
}

async function referenceBoundaryCases(page) {
  await page.evaluate(() => window.writeupFixture.show({ selectedId: "new", history: "replace" }));
  await page.getByLabel("Personal interpretation").fill("Synthetic reference refusal fixture");
  await addPassage(page, { book: "john", chapter: 1, first: 1 });
  await addPassage(page, { book: "john", chapter: 1, first: 2 });
  await addPassage(page, { book: "john", chapter: 1, first: 3 });
  await page.getByRole("button", { name: "Remove passage" }).nth(1).focus();
  await page.keyboard.press("Enter");
  verify(await page.getByRole("button", { name: "Remove passage" }).nth(1).evaluate(node => node === document.activeElement),
    "removing a middle reference focuses the next remaining removal control");
  await page.keyboard.press("Enter");
  verify(await page.getByRole("button", { name: "Remove passage" }).evaluate(node => node === document.activeElement),
    "removing the last reference in the list focuses the previous remaining control");
  await page.keyboard.press("Enter");
  verify(await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
    "removing the final reference returns keyboard focus to the personal writing editor");
  await addPassage(page, { book: "john", chapter: 1, first: 1 });
  const beforeStore = await page.evaluate(() => JSON.stringify(window.writeupFixture.state.workspaceStore));
  const beforeReferences = await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").allTextContents();
  async function unchanged(label) {
    assert.deepEqual(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").allTextContents(), beforeReferences, label);
    verify(await page.evaluate(() => JSON.stringify(window.writeupFixture.state.workspaceStore)) === beforeStore,
      label + ": no existing saved data changed");
  }
  async function rejected({ book = "john", chapter = 1, first = 1, last = "", message }) {
    await choosePassage(page, { book, chapter: 1, first: 1 });
    // Invalid coordinates cannot be chosen in the ordinary UI. Inject only a
    // test option to retain the independent handler/verifier rejection gate.
    for (const [label, value] of [["Passage chapter", chapter], ["First verse", first], ["Last verse (optional)", last]]) {
      await page.getByLabel(label, { exact: true }).evaluate((select, input) => {
        const value = String(input);
        if (![...select.options].some(option => option.value === value)) {
          select.add(new Option("Synthetic invalid option", value));
        }
        select.value = value;
      }, value);
    }
    await page.getByRole("button", { name: "Add passage" }).click();
    await page.waitForFunction(text => {
      const status = document.querySelector(".passage-writeup-status");
      return status?.dataset.status === "error" && status.textContent.includes(text);
    }, message);
  }
  await rejected({ message: "already in the write-up" });
  await unchanged("duplicate canonical passage is refused");
  await rejected({ first: 2, last: 1, message: "ordered chapter/verse range" });
  await unchanged("reversed range is refused");
  verify(!(await page.getByLabel("First verse", { exact: true }).evaluate(select =>
    [...select.options].some(option => option.value === "250"))),
  "clickable verse choices exclude unsupported source coordinates");
  await rejected({ first: 250, message: "ordered chapter/verse range" });
  await unchanged("unavailable verse boundary is refused");
  verify(!(await page.getByLabel("Passage chapter").evaluate(select =>
    [...select.options].some(option => option.value === "999"))),
  "clickable chapter choices exclude unsupported source coordinates");
  await rejected({ chapter: 999, message: "ordered chapter/verse range" });
  await unchanged("unsupported chapter identity is refused");

  // A valid chooser is not Scripture-verification authority. Simulate source
  // replacement after it loads, then require the final verifier to fail closed.
  let wrongEditionRequests = 0, unavailableRequests = 0;
  let replaceEdition = false, removeVerses = false;
  let includeMiddleVerse = false;
  await page.route("**/data/verses/kjv/romans.json*", async route => {
    wrongEditionRequests++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      translation: { id: replaceEdition ? "bsb" : "kjv", code: replaceEdition ? "BSB" : "KJV" },
      book: { id: "romans" }, chapters: { 1: { 1: "Synthetic source-identity fixture" } },
    }) });
  });
  await page.route("**/data/verses/kjv/john.json*", async route => {
    unavailableRequests++;
    await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({
      translation: { id: "kjv", code: "KJV" }, book: { id: "john" },
      chapters: removeVerses ? {} : { 1: {
        1: "Synthetic available-before-replacement verse",
        ...(includeMiddleVerse ? { 2: "Synthetic verse available during preview" } : {}),
        3: "Synthetic endpoint after an unavailable verse",
      } },
    }) });
  });
  await choosePassage(page, { book: "romans", chapter: 1, first: 1 });
  await page.getByLabel("Passage translation").selectOption("kjv");
  await waitForPassageChoices(page);
  replaceEdition = true;
  await invalidateSourceCache(page);
  await page.getByRole("button", { name: "Add passage" }).click();
  await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.includes("unavailable in that edition"));
  verify(wrongEditionRequests === 2, "valid chooser and wrong-edition verifier fixtures were both requested");
  await unchanged("wrong packaged edition never substitutes its text or reference");
  await choosePassage(page, { book: "john", chapter: 1, first: 1, last: 3 });
  assert.deepEqual(await page.getByLabel("First verse", { exact: true }).evaluate(select =>
    [...select.options].map(option => option.value)), ["1", "3"],
  "chooser offers only actual available verse keys");
  const add = page.getByRole("button", { name: "Add passage" });
  verify(await add.isDisabled() &&
    (await page.locator(".passage-writeup-choice-preview").textContent()).includes("complete selected passage is unavailable"),
    "a gap in the preview explains why Add passage is disabled");
  await unchanged("an incomplete preview cannot add a reference");

  await page.getByLabel("Passage translation").selectOption("bsb");
  await waitForPassageChoices(page);
  includeMiddleVerse = true;
  await invalidateSourceCache(page);
  await page.getByLabel("Passage translation").selectOption("kjv");
  await waitForPassageChoices(page);
  await choosePassage(page, { book: "john", chapter: 1, first: 1, last: 3 });
  verify(await add.isEnabled(), "a complete preview allows independent verification");
  includeMiddleVerse = false;
  await invalidateSourceCache(page);
  await page.getByRole("button", { name: "Add passage" }).click();
  await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.includes("unavailable in that edition"));
  await unchanged("a range with an unavailable intermediate verse fails final verification");
  await page.getByLabel("Last verse (optional)").selectOption("");
  removeVerses = true;
  await invalidateSourceCache(page);
  await page.getByRole("button", { name: "Add passage" }).click();
  await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.includes("unavailable in that edition"));
  verify(unavailableRequests === 4, "the incomplete preview, complete preview and both changed-source verifications were requested");
  await unchanged("missing packaged Scripture never adds an unverified reference");
}

async function searchAndReplacementCases(page) {
  await page.evaluate(async () => {
    const fixture = window.writeupFixture;
    const { createVerseTarget } = await import("/src/semantic-targets.js");
    const [retiredKey, retiredTag] = Object.entries(fixture.state.tagStore.tags)
      .find(([, tag]) => tag.tag_definition_id === "tag:inquiry" || tag.id === "inquiry");
    fixture.state.tagStore.tags[retiredKey] = { ...retiredTag, status: "retired" };
    for (let index = 0; index < 51; index++) {
      const record = fixture.domain.createPassageWriteup({
        id: "writeup:collection-" + String(index).padStart(3, "0"),
        title: index === 0 ? "NeedleTitle observation" : "Collection observation " + index,
        body: index === 1 ? "Bodyneedle שלום λόγος" : index === 4 ? "Mixedneedle observation" : "Collection body " + index,
        tag_ids: index === 0 ? ["tag:inquiry", "tag:legacy-study-label"] : index === 3 || index === 4 ? ["favorite"] : [],
        references: [{ target: createVerseTarget({ translation_id: "bsb",
          book_id: index === 2 ? "romans" : "john", chapter: index === 2 ? 8 : 1,
          verse_start: index === 2 ? 28 : 1 }) }],
        created_at: "2026-10-22T12:00:00.000Z",
      });
      await fixture.stores.savePassageWriteup(fixture.state, record, { expected_revision: 0 });
    }
    fixture.show({ history: "replace" });
  });
  await openDisclosure(page, ".passage-writeup-filters");
  const query = page.getByLabel("Search saved write-ups");
  const tag = page.getByLabel("Filter write-ups by tag");
  async function results(count, total = count) {
    const message = total + " matching write-up" + (total === 1 ? "." : "s.");
    verify(await page.locator(".passage-writeup-card").count() === count &&
      await page.locator(".passage-writeup-count").textContent() === message,
    "saved search reports " + total + " matches and renders " + count + " records");
  }
  await results(50, 51);
  verify((await page.locator(".passage-writeup-results").textContent()).includes("Showing the first 50 matches"),
    "50-result limit has truthful truncation guidance");
  for (const term of ["needletitle", "bodyneedle", "Romans 8:28 [BSB]"]) {
    await query.fill(term);
    await results(1);
  }
  await query.fill("");
  await tag.selectOption("tag:favorite");
  await results(2);
  await query.fill("mixedneedle");
  await results(1);
  verify(!(await page.locator(".passage-writeup-results").textContent()).includes("Showing the first 50 matches"),
    "filtered short result list removes truncation guidance");
  await query.fill("no-matching-writeup-fixture");
  await results(0);
  await query.fill("");
  await tag.selectOption("");
  await results(50, 51);

  await query.fill("needletitle");
  await page.getByRole("button", { name: "NeedleTitle observation" }).click();
  await openDisclosure(page, ".passage-writeup-options");
  verify(await page.locator('.passage-writeup-tag[data-tag-id="tag:legacy-study-label"]').getAttribute("aria-pressed") === "true" &&
    await page.locator('.passage-writeup-tag[data-tag-id="tag:inquiry"]').getAttribute("aria-pressed") === "true",
    "saved unknown and retired tag IDs remain selected and removable");
  const retainedTagState = await page.evaluate(() => ({
    ids: window.writeupFixture.state.workspaceStore.passage_writeups["writeup:collection-000"].tag_ids,
    assertions: JSON.stringify(window.writeupFixture.state.tagStore.tag_assertions),
  }));
  await page.getByLabel("Personal interpretation").fill("Collection body 0 — edited without changing tags");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.waitForFunction(() => window.writeupFixture.state.workspaceStore.passage_writeups["writeup:collection-000"].revision === 2);
  const afterTagEdit = await page.evaluate(() => ({
    ids: window.writeupFixture.state.workspaceStore.passage_writeups["writeup:collection-000"].tag_ids,
    assertions: JSON.stringify(window.writeupFixture.state.tagStore.tag_assertions),
  }));
  assert.deepEqual(afterTagEdit, retainedTagState,
    "ordinary body edit and save preserve retired/unknown tag IDs and all Scripture tag assertions");
  await page.evaluate(() => { window.writeupFixture.clipboardMode = "unavailable"; });
  await page.getByRole("button", { name: "Copy plain text" }).click();
  const manual = page.getByLabel("Select and copy saved write-up");
  await manual.waitFor({ state: "visible" });
  verify((await manual.inputValue()).includes("Collection body 0"), "original saved body is present in manual-copy fallback before replacement");
  await page.getByLabel("Personal interpretation").fill("Unsaved draft retained for comparison");
  await page.waitForFunction(() => document.querySelector(".passage-writeups-view")?.dataset.draftStatus === "persisted");
  await page.evaluate(() => {
    const fixture = window.writeupFixture;
    fixture.other();
    const payload = fixture.stores.createUserDataExport(fixture.state);
    const id = "writeup:collection-000";
    const original = payload.stores.workspace.passage_writeups[id];
    fixture.replacedRecord = { ...original, body: "Explicit replacement at the same ID and revision" };
    payload.stores.workspace.passage_writeups[id] = fixture.replacedRecord;
    fixture.stores.importUserData(fixture.state, payload, "replace");
    fixture.replacedWorkspace = JSON.stringify(fixture.state.workspaceStore);
    fixture.back();
  });
  verify(await page.getByLabel("Personal interpretation").inputValue() === "Unsaved draft retained for comparison" &&
    await page.getByRole("button", { name: "Save changes" }).isDisabled(),
  "same-ID/revision replacement preserves the draft but refuses stale editing");
  verify(await manual.count() === 0 || (await manual.isHidden() && await manual.inputValue() === ""),
    "restoring a replaced note clears and hides stale manual-copy content");
  // A synthetic submit also exercises the handler guard, not merely disabled
  // button styling; the entire workspace must remain byte-for-byte unchanged.
  await page.locator(".passage-writeup-form").evaluate(form => form.requestSubmit());
  verify(await page.evaluate(() => JSON.stringify(window.writeupFixture.state.workspaceStore) ===
    window.writeupFixture.replacedWorkspace), "stale retained draft cannot overwrite the explicit replacement or unrelated records");
  await capture(page, "writeups-replaced-draft-refusal");
}


async function clickFirstReaderJourney(browser) {
  const context = await browser.newContext({
    viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true,
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  try {
    await page.goto(url + "/#/read/bsb/john/1/1");
    await ready(page);
    const route = await page.evaluate(() => location.hash);
    await page.locator("#showWriteups").tap();
    await page.getByRole("button", { name: "New write-up" }).tap();
    verify(await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
      "touch note creation starts in the personal body editor");
    await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 1);
    verify((await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").first().textContent()).includes("John 1:1 [BSB]") &&
      await page.locator(".passage-writeup-current").count() === 0 &&
      await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
      "touch editor preattaches the selected verse and preserves writing focus");
    const prose = "Synthetic body-only study with λόγος and שלום.";
    await page.getByLabel("Personal interpretation").fill(prose);
    await page.locator(".passage-writeup-options > summary").tap();
    await page.locator('.passage-writeup-tag[data-tag-id="tag:favorite"]').tap();
    verify(await page.getByLabel("Title (optional)", { exact: true }).inputValue() === "" &&
      await page.locator('.passage-writeup-tag[data-tag-id="tag:favorite"]').getAttribute("aria-pressed") === "true",
    "only self-authored prose is typed; optional title stays empty and tag is tapped");
    await page.getByRole("button", { name: "Save write-up" }).tap();
    await page.getByRole("button", { name: "Save changes" }).waitFor();
    const stored = await persisted(page, value => Object.values(value.passage_writeups || {}).length === 1);
    const note = Object.values(stored.passage_writeups)[0];
    verify(note.title === "" && note.body === prose &&
      JSON.stringify(note.tag_ids) === JSON.stringify(["tag:favorite"]) &&
      note.references.length === 1 && note.references[0].target.translation_id === "bsb" &&
      note.references[0].target.reference.book_id === "john" &&
      note.references[0].target.reference.chapter === 1 && note.references[0].target.reference.verse_start === 1,
    "body-only touch workflow saves the exact selected verse and catalog tag without manufacturing a title");
    verify(await page.evaluate(() => location.hash) === route, "click-first touch note preserves Reader location");
    await page.reload();
    await ready(page);
    await page.locator("#showWriteups").tap();
    await page.getByRole("button", { name: "John 1:1 [BSB]", exact: true }).tap();
    verify(await page.getByLabel("Personal interpretation").inputValue() === prose,
      "untitled saved note can be reopened by its canonical passage label after reload");
    await page.getByRole("button", { name: "Copy plain text" }).tap();
    await page.waitForFunction(() => {
      const text = document.querySelector(".passage-writeup-copy [role=status]")?.textContent;
      return text === "Saved write-up copied." || text === "Copy the highlighted saved write-up manually.";
    });
    verify(await page.locator(".passage-writeup-copy [role=status]").textContent() === "Saved write-up copied." ||
      await page.getByLabel("Select and copy saved write-up").inputValue() === formatPassageWriteup(note),
    "body-only note has the existing selected-note copy or exact manual-copy path");
    verify(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 2),
      "new click-first controls fit the narrow touch viewport");
    verify(errors.length === 0, "click-first touch workflow has no page errors");
    await capture(page, "writeups-click-first-body-only-touch");
  } finally { await context.close(); }
}

async function disabledMyDataBoundary(browser) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 844 } });
  try {
    await context.addInitScript(() => { window.__BIBLEAPP_TEST_DISABLED_OPTIONAL_PROFILE__ = true; });
    const page = await context.newPage();
    let intercepted = 0;
    await page.route("**/src/platform/browser-platform.js*", async route => {
      const response = await route.fetch(), source = await response.text();
      const fixture = '["search", "commentary", "cross-references", "outlines"]';
      assert(source.includes(fixture), "fixed optional-feature fixture is present");
      intercepted++;
      await route.fulfill({ response, body: source.replace(fixture, '["my-data"]') });
    });
    await page.goto(url + "/#/read/bsb/john/1/1"); await ready(page);
    verify(intercepted === 1, "disabled My Data fixture is active in the actual browser module");
    const data = page.locator("#showMyData");
    const dataState = await data.evaluate(node => {
      const state = {
        owner: node.dataset.featureId,
        access: node.dataset.featureAccess,
        hidden: node.hidden,
        display: getComputedStyle(node).display,
        rectangles: node.getClientRects().length,
      };
      node.focus();
      state.focused = document.activeElement === node;
      return state;
    });
    verify(dataState.owner === "my-data" && dataState.access === "disabled" &&
      dataState.hidden === true && dataState.display === "none" &&
      dataState.rectangles === 0 && !dataState.focused,
      "disabled My Data backup/recovery must be hidden and unfocusable: " +
        JSON.stringify(dataState));
    const writer = page.locator("#showWriteups");
    verify(await writer.getAttribute("data-feature-id") === "writeups" &&
      await writer.getAttribute("data-feature-access") === "ordinary" &&
      await writer.isVisible() && await writer.isEnabled(),
      "independent core Write-ups remains available when My Data recovery is disabled");
    await writer.click();
    await page.locator(".passage-writeups-view[data-writeup-mode='list']").waitFor();
    verify(await page.getByRole("button", { name: "New write-up" }).isVisible(),
      "the independently owned Study writer opens without the My Data feature");
    await capture(page, "writeups-disabled-my-data");
  } finally { await context.close(); }
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  if (!remainingOnly) {
  const context = await browser.newContext({
    viewport: { width: 1280, height: 850 }, colorScheme: "light",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(20000);
  const pageErrors = [], appFailures = [], requestFailures = [];
  const appOrigin = new URL(url).origin;
  page.on("pageerror", error => pageErrors.push(error.message));
  page.on("requestfailed", request => {
    if (request.url().startsWith(appOrigin)) {
      requestFailures.push(request.url() + " " + (request.failure()?.errorText || "failed"));
    }
  });
  page.on("response", response => {
    if (response.url().startsWith(appOrigin) && response.status() >= 400 &&
        !response.url().endsWith("/favicon.ico")) {
      appFailures.push(response.url() + " " + response.status());
    }
  });
  await page.goto(url + "/#/read/bsb/john/1/1");
  await ready(page);
  verify(await page.locator("#showWriteups").getAttribute("data-feature-id") === "writeups" &&
    await page.locator("#showMyData").getAttribute("data-feature-id") === "my-data",
    "Study writing and My Data recovery have separate registered feature owners.");
  const route = await page.evaluate(() => location.hash);
  await openWriteups(page);
  await page.waitForFunction(() => document.activeElement?.textContent?.trim() === "New write-up");
  verify(await page.getByRole("button", { name: "New write-up" }).evaluate(node => node === document.activeElement),
    "opening Write-ups moves keyboard/screen-reader focus to the new Study tool");
  const listTree = await accessibleNodes(page.locator("#detailPane"));
  verify(hasAccessibleName(listTree, "heading", "Write-ups") &&
    hasAccessibleName(listTree, "button", "New write-up"),
    "accessible Study heading and creation control are exposed");
  verify(!(await page.locator(".passage-writeup-filters").evaluate(node => node.open)) &&
    !(await page.getByLabel("Search saved write-ups").isVisible()),
  "empty saved list keeps optional search controls behind a disclosure");
  await openDisclosure(page, ".passage-writeup-filters");
  const filterTree = await accessibleNodes(page.locator("#detailPane"));
  verify(hasAccessibleName(filterTree, "searchbox", "Search saved write-ups") &&
    hasAccessibleName(filterTree, "combobox", "Filter write-ups by tag"),
    "optional search and catalog tag filter have discoverable accessible names");
  verify(await page.getByRole("region", { name: "Saved write-up results" }).count() === 1 &&
    (await accessibleNodes(page.locator(".passage-writeup-count"))).some(node => node.role === "status") &&
    await page.locator(".passage-writeup-results").getAttribute("aria-live") === null &&
    await page.locator(".passage-writeup-count").getAttribute("aria-atomic") === "true",
    "only the result count is live; saved-card content remains separately navigable");
  verify(await page.locator(".passage-writeup-count").textContent() ===
    "0 matching write-ups.", "empty saved-writeups collection");
  await page.getByRole("button", { name: "New write-up" }).click();
  await page.locator(".passage-writeups-view[data-writeup-mode='editor']").waitFor();
  verify(await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
    "new editor focuses the personal note body without a keyboard trap");
  verify(!(await page.locator(".passage-writeup-options").evaluate(node => node.open)) &&
    !(await page.getByLabel("Title (optional)", { exact: true }).evaluate(node => node.required)),
  "optional title and tags do not dominate new-note entry");
  await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 1);
  verify((await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").first().textContent()).includes("John 1:1 [BSB]") &&
    await page.locator(".passage-writeup-current").count() === 0 &&
    await page.getByLabel("Personal interpretation").evaluate(node => node === document.activeElement),
    "new Write-up verifies the explicit Reader verse without redundant clicks or lost editor focus");
  await editTitle(page, "Two passages");
  await page.getByLabel("Personal interpretation").fill("Private initial interpretation, with λόγος.");
  await chooseTag(page, "tag:favorite");
  await chooseTag(page, "tag:inquiry");
  await openDisclosure(page, ".passage-writeup-chooser");
  await waitForPassageChoices(page);
  const editorTree = await accessibleNodes(page.locator("#detailContent"));
  for (const [role, name] of [
    ["textbox", "Title (optional)"], ["textbox", "Personal interpretation"],
    ["button", "Favorite"],
    ["combobox", "Passage translation"], ["combobox", "Passage book"],
    ["combobox", "Passage chapter"], ["combobox", "First verse"],
    ["combobox", "Last verse (optional)"],
    ["group", "Supporting references"],
  ]) {
    verify(hasAccessibleName(editorTree, role, name),
      "Edge accessibility tree contains " + role + " named " + name);
  }
  verify(await page.locator('.passage-writeup-form input[type="number"], .passage-writeup-form input[name="tags"]').count() === 0,
    "ordinary Scripture and tag selection requires no typed numbers or tag IDs");
  await addPassage(page, { book: "romans", chapter: 8, first: 28, last: 30 });
  verify(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count() === 2,
    "two noncontiguous references attached to one unsaved write-up");
  const referenceTree = await accessibleNodes(page.locator(".passage-writeup-reference-list"));
  verify(hasAccessibleName(referenceTree, "list", "Supporting references only") &&
    referenceTree.filter(node => node.role === "listitem").length === 2,
    "screen-reader reference list has exactly two semantic items");
  verify(hasAccessibleName(referenceTree, "button", "Remove passage John 1:1 [BSB]") &&
    hasAccessibleName(referenceTree, "button", "Remove passage Romans 8:28–30 [BSB]"),
    "each repeated Remove passage action identifies its exact Scripture target");
  await capture(page, "writeups-two-verified-passages-light");
  await page.getByRole("button", { name: "Save write-up" }).click();
  await page.getByRole("button", { name: "Save changes" }).waitFor();
  const initial = await persisted(page, data => {
    const records = Object.values(data.passage_writeups || {});
    return records.length === 1 && records[0].revision === 1 &&
      records[0].references.length === 2 && records[0].references[1].target.reference.book_id === "romans";
  });
  const record = Object.values(initial.passage_writeups)[0];
  verify(record.references[0].target.translation_id === "bsb" &&
    record.references[1].target.translation_id === "bsb", "exact target edition preserved");
  const plain = formatPassageWriteup(record);
  verify(plain.includes("Romans 8:28–30 [BSB]") &&
    !plain.includes("In the beginning was the Word"),
  "copy separates private interpretation from unrequested Bible quotation");
  verify(await page.evaluate(() => location.hash) === route,
    "Reader route unchanged during write-up creation");
  await capture(page, "writeups-saved-detail-light");
  await page.getByRole("button", { name: "Back to saved write-ups" }).click();
  const savedListTree = await accessibleNodes(page.locator("#detailContent"));
  verify(hasAccessibleName(savedListTree, "article", "Two passages"),
    "saved study has a named article for screen-reader result navigation");
  await openDisclosure(page, ".passage-writeup-filters");
  await page.getByLabel("Search saved write-ups").fill("λόγος");
  await page.getByRole("button", { name: "Two passages" }).click();
  await page.getByRole("button", { name: "Save changes" }).waitFor();
  await page.reload();
  await ready(page);
  await openWriteups(page);
  await openDisclosure(page, ".passage-writeup-filters");
  await page.getByLabel("Filter write-ups by tag").selectOption("tag:favorite");
  verify(await page.locator(".passage-writeup-card").count() === 1,
    "saved note searchable by tag after reload");
  await page.getByRole("button", { name: "Two passages" }).click();
  verify(await page.getByLabel("Personal interpretation").inputValue() ===
    "Private initial interpretation, with λόγος.", "saved note reopens after restart");
  await page.locator("#themeToggle").click();
  verify(await page.locator("html").getAttribute("data-theme") === "dark",
    "saved write-up uses the shared dark-theme contract");
  await capture(page, "writeups-reopen-dark");
  await page.getByLabel("Personal interpretation").fill("Revised private interpretation.");
  await page.getByRole("button", { name: "Save changes" }).click();
  await page.getByRole("button", { name: "Copy Markdown" }).waitFor();
  const edited = await persisted(page, data =>
    Object.values(data.passage_writeups || {})[0]?.revision === 2);
  verify(Object.values(edited.passage_writeups)[0].body ===
    "Revised private interpretation.", "edited body retained without changing ID");
  const savedTree = await accessibleNodes(page.locator("#detailContent"));
  verify(hasAccessibleName(savedTree, "heading", "Copy saved write-up") &&
    hasAccessibleName(savedTree, "button", "Copy plain text") &&
    hasAccessibleName(savedTree, "button", "Copy Markdown"),
    "copy section and individual formats are navigable by accessible name");
  await page.getByRole("button", { name: "Copy Markdown" }).click();
  await page.waitForFunction(() => {
    const status = document.querySelector(".passage-writeup-copy [role=status]")?.textContent;
    return status === "Saved write-up copied." || status === "Copy the highlighted saved write-up manually.";
  });
  verify(await page.locator(".passage-writeup-copy [role=status]").textContent() === "Saved write-up copied." ||
    await page.getByLabel("Select and copy saved write-up").inputValue() ===
      formatPassageWriteup(Object.values(edited.passage_writeups)[0], { format: "markdown" }),
  "selected saved write-up has a clipboard or manual-copy path");
  const confirm = page.locator(".passage-writeup-delete");
  await confirm.locator("summary").click();
  const deleteTree = await accessibleNodes(confirm);
  verify(hasAccessibleName(deleteTree, "checkbox", "I want to delete this saved write-up") &&
    deleteTree.some(node => node.role === "button" && node.name === "Confirm deletion" && node.disabled === true),
    "expanded delete disclosure exposes named consent and disabled destructive action");
  const deleteButton = page.getByRole("button", { name: "Confirm deletion" });
  verify(await deleteButton.isDisabled(), "deletion requires deliberate checkbox confirmation");
  await confirm.locator("input[type='checkbox']").check();
  await deleteButton.click();
  await page.locator(".passage-writeups-view[data-writeup-mode='list']").waitFor();
  const deleted = await persisted(page, data =>
    Object.values(data.passage_writeups || {})[0]?.schema === "bibleapp:passage-writeup-tombstone:v1");
  const tombstone = Object.values(deleted.passage_writeups)[0];
  verify(!Object.hasOwn(tombstone, "body"), "deletion tombstone contains no active note body");
  verify(await page.locator(".passage-writeup-card").count() === 0,
    "deleted note does not reappear in saved search");
  await page.goto(url + "/?profile=lab#/read/bsb/john/1/1");
  await ready(page);
  await openWriteups(page);
  verify(await page.locator(".passage-writeup-card").count() === 0,
    "Lab profile remains independent from Stable write-ups");
  await page.setViewportSize({ width: 390, height: 844 });
  const measured = await page.evaluate(() => ({
    overflow: document.documentElement.scrollWidth - window.innerWidth,
    visible: Boolean(document.querySelector(".passage-writeups-view")?.getClientRects().length),
  }));
  verify(measured.visible && measured.overflow <= 2,
    "narrow viewport keeps the Write-ups interface accessible without horizontal overflow");
  await capture(page, "writeups-narrow-lab-isolation");
  verify(pageErrors.length === 0 && appFailures.length === 0 &&
    requestFailures.length === 0,
    "Edge journey has no page errors or failed app requests");
  await context.close();
  await lifecycleBoundaries(browser);
  }
  if (!afterAuthorityOnly) await browserAuthorityBoundaries(browser);
  await disabledMyDataBoundary(browser);
  await clickFirstReaderJourney(browser);
  console.log(JSON.stringify({status:"PASS",journey:"passage-writeups-reader",
    scenario:afterAuthorityOnly ? "after-authority" : remainingOnly ? "remaining" : "full",
    assertions:checks.length, platform:"isolated Microsoft Edge", notes:"synthetic only"}));
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
}
