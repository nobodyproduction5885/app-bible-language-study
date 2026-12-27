#!/usr/bin/env node
// #181: real Edge, synthetic profile-owned data only. Never an owner profile.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { formatPassageWriteup } from "../src/passage-writeups.js";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
assert(executablePath, "Microsoft Edge is required for this focused acceptance.");
const names = ["durability", "inline", "authority", "source-failure", "boundaries", "backup-recovery", "disabled-my-data", "touch-dark", "forced-colors", "ordered-queues", "queue-keyboard", "queue-touch", "compact-picker", "picker-touch", "picker-keyboard", "picker-interruption", "contextual-recovery", "crossref-discovery", "crossref-touch", "crossref-keyboard", "crossref-unavailable", "crossref-retry"];
const args = process.argv.slice(2);
assert(args.length <= 1 && (!args.length || args[0].startsWith("--scenario=")), "Use only --scenario=<name>.");
const selected = args[0]?.slice("--scenario=".length) || "all";
assert(selected === "all" || names.includes(selected), "Unknown draft acceptance scenario.");
const evidence = process.env.BIBLE_WRITEUPS_SCREENSHOT_DIR
  ? path.resolve(process.env.BIBLE_WRITEUPS_SCREENSHOT_DIR)
  : await mkdtemp(path.join(tmpdir(), "bible-writeup-drafts-"));
const rel = path.relative(repo, evidence);
assert(rel.startsWith("..") || path.isAbsolute(rel), "Evidence must stay outside the source repository.");
await mkdir(evidence, { recursive: true });
const sourceSha = execFileSync("git", ["rev-parse", "HEAD"], { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
const report = { kind: "passage-writeup-drafts-edge", sourceSha, status: "RUNNING", scenario: selected,
  workingTreeDirty: Boolean(execFileSync("git", ["status", "--porcelain"], { cwd: repo, encoding: "utf8", windowsHide: true }).trim()),
  environment: "isolated Microsoft Edge; synthetic data", results: [], evidence };
const { server, url } = await startStaticAppServer({ port: 0 });
let browser, activeResult;
const bodySelector = '.passage-writeup-form textarea[name="body"]';
const editorSelector = '.passage-writeups-view[data-writeup-mode="editor"]';
const savedSelector = ".passage-writeup-results .passage-writeup-card";
const plainBody = "Synthetic private interpretation with distinct authored words.";
function check(condition, message) { assert(condition, message); activeResult.checks.push(message); }
function equal(actual, expected, message) { assert.deepEqual(actual, expected, message); activeResult.checks.push(message); }
async function capture(page, label) { await page.screenshot({ path: path.join(evidence, "drafts-" + activeResult.name + "-" + label + ".png") }); }
async function ready(page) {
  await page.waitForFunction(() => document.querySelector("#statusText")?.textContent.includes("data loaded") &&
    document.querySelector(".verse-row .verse-number"));
}
async function load(page, route = "/#/read/bsb/john/1/1") { await page.goto(url + route); await ready(page); }
async function activate(locator, mode = "pointer") {
  if (mode === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else if (mode === "touch") await locator.tap();
  else await locator.click();
}
async function visibleQueueFocus(page) {
  const focused = await page.evaluate(() => {
    const node = document.activeElement, rect = node.getBoundingClientRect(), pane = document.querySelector("#detailContent").getBoundingClientRect();
    return { name: node.getAttribute("aria-label"), tag: node.tagName, disabled: Boolean(node.disabled), top: rect.top, bottom: rect.bottom, paneTop: pane.top, paneBottom: Math.min(pane.bottom, innerHeight) };
  });
  (activeResult.focusMeasurements ||= []).push(focused);
  check(["BUTTON", "TEXTAREA"].includes(focused.tag) && !focused.disabled && focused.top >= focused.paneTop - 1 && focused.bottom <= focused.paneBottom + 1,
    "Keyboard or writer focus remains enabled and visible after each settled queue change");
}
// Placement is now an action in the actual Scripture queue, not a dropdown.
async function placePassage(page, referenceLabel, placement, mode = "pointer") {
  const quote = page.getByRole("button", {
    name: `Quote ${referenceLabel} ${placement} writing`, exact: true,
  });
  const action = await quote.count() ? quote : page.getByRole("button", {
    name: `Move ${referenceLabel} ${placement} writing`, exact: true,
  });
  await activate(action, mode);
}
async function disclosure(page, selector, mode = "pointer") {
  if (!(await page.locator(selector).evaluate(node => node.open))) await activate(page.locator(selector + " > summary"), mode);
}
async function list(page, mode = "pointer") {
  await activate(page.locator("#showWriteups"), mode);
  if (await page.locator(editorSelector).count()) {
    await activate(page.getByRole("button", { name: "Back to saved write-ups", exact: true }), mode);
  }
  await page.locator('.passage-writeups-view[data-writeup-mode="list"]').waitFor();
}
async function startDraft(page, { mode = "pointer", references = 1 } = {}) {
  await list(page, mode);
  await activate(page.getByRole("button", { name: "New write-up", exact: true }), mode);
  await page.locator(editorSelector).waitFor();
  await page.waitForFunction(count => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === count &&
    document.querySelector('.passage-writeup-form')?.getAttribute("aria-busy") !== "true", references);
  const id = await page.locator(editorSelector).getAttribute("data-writeup-id");
  assert.match(id, /^writeup:/);
  await confirmed(page, id);
  check(await page.locator(bodySelector).evaluate(node => node === document.activeElement), "New draft leaves the writer focused in personal prose");
  return id;
}
async function workspace(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const databaseName = document.documentElement.dataset.userStorageDatabase;
    const request = indexedDB.open(databaseName, 2);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("user_stores").objectStore("user_stores").get("workspace");
      read.onsuccess = () => { db.close(); resolve(read.result?.value || {}); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
}
async function persisted(page, predicate, label) {
  for (let attempt = 0; attempt < 160; attempt++) {
    const value = await workspace(page);
    if (predicate(value)) { check(true, label); return value; }
    await page.waitForTimeout(50);
  }
  const state = await page.locator(editorSelector).evaluate(node => ({ state: node.dataset.writeupState,
    persistence: node.dataset.draftStatus, message: node.querySelector(".passage-writeup-persistence")?.textContent })).catch(() => null);
  assert.fail(label + ": authoritative IndexedDB did not settle; " + JSON.stringify(state));
}
async function confirmed(page, id, expected = {}) {
  await page.waitForFunction(() => {
    const editor = document.querySelector('.passage-writeups-view[data-writeup-mode="editor"]');
    if (editor?.dataset.draftStatus === "error") throw new Error(editor.querySelector(".passage-writeup-persistence")?.textContent || "Draft persistence failed");
    return editor?.dataset.draftStatus === "persisted";
  });
  const value = await persisted(page, store => {
    const draft = store.passage_writeup_drafts?.[id];
    return Boolean(draft && Object.hasOwn(draft, "body") && Object.entries(expected).every(([key, field]) =>
      JSON.stringify(draft[key]) === JSON.stringify(field)));
  }, "Draft is confirmed in the authoritative workspace with expected fields");
  return value.passage_writeup_drafts[id];
}
async function title(page, value) {
  await disclosure(page, ".passage-writeup-options");
  await page.getByLabel("Title (optional)", { exact: true }).fill(value);
}
async function resume(page, id, mode = "pointer") {
  await list(page, mode);
  await activate(page.locator('.passage-writeup-draft-open[data-writeup-id="' + id + '"]'), mode);
  await page.locator(editorSelector).waitFor();
  equal(await page.locator(editorSelector).getAttribute("data-writeup-id"), id, "Resume uses the existing stable note identity");
}
async function caret(page) {
  return page.locator(bodySelector).evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection }));
}
async function writingSelection(page) {
  await page.locator(bodySelector).focus();
  await page.locator(bodySelector).press("Home");
  for (let index = 0; index < 5; index++) await page.keyboard.press("ArrowRight");
  for (let index = 0; index < 3; index++) await page.keyboard.press("Shift+ArrowRight");
  return caret(page);
}
async function choices(page, { edition = "bsb", book = "john", chapter = "1", first = "3", last = "" } = {}, mode = "pointer") {
  await disclosure(page, ".passage-writeup-chooser", mode);
  await page.waitForFunction(() => document.querySelector(".passage-writeup-chooser")?.dataset.loadState === "ready");
  for (const [label, value] of [["Passage translation", edition], ["Passage book", book]]) {
    if (await page.getByLabel(label, { exact: true }).inputValue() !== value) {
      await page.getByLabel(label, { exact: true }).selectOption(value);
      await page.waitForFunction(() => document.querySelector(".passage-writeup-chooser")?.dataset.loadState === "ready");
    }
  }
  await page.getByLabel("Passage chapter", { exact: true }).selectOption(String(chapter));
  await page.getByLabel("First verse", { exact: true }).selectOption(String(first));
  await page.getByLabel("Last verse (optional)", { exact: true }).selectOption(String(last));
}
async function addPassage(page, selection, mode = "pointer") {
  const before = await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count();
  await choices(page, selection, mode);
  await activate(page.getByRole("button", { name: "Add passage", exact: true }), mode);
  await page.waitForFunction(expected => {
    if (document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === expected) return true;
    const status = document.querySelector(".passage-writeup-status");
    if (status?.dataset.status === "error") throw new Error(status.textContent);
    return false;
  }, before + 1);
}
async function save(page, id, mode = "pointer") {
  await activate(page.locator('.passage-writeup-form button[type="submit"]'), mode);
  await page.waitForFunction(() => {
    if (document.querySelector(".passage-writeup-status")?.textContent.startsWith("Save not confirmed")) {
      throw new Error(document.querySelector(".passage-writeup-status").textContent);
    }
    return document.querySelector('.passage-writeups-view')?.dataset.writeupState === "saved";
  });
  const value = await persisted(page, store => store.passage_writeups?.[id]?.body &&
    !Object.hasOwn(store.passage_writeup_drafts?.[id] || {}, "body"), "Explicit Save atomically commits the note and closes its draft");
  return value.passage_writeups[id];
}
async function discard(page, accept = true, mode = "pointer") {
  const prompt = page.waitForEvent("dialog");
  const clicked = activate(page.getByRole("button", { name: "Discard draft", exact: true }), mode);
  const dialog = await prompt;
  equal(dialog.message(), "Discard this draft? Your Saved note will not change.", "Discard presents its explicit Saved-preservation confirmation");
  await (accept ? dialog.accept() : dialog.dismiss());
  await clicked;
  if (accept) await page.locator('.passage-writeups-view[data-writeup-mode="list"]').waitFor();
}
async function packaged(edition, book, chapter, verse) {
  const json = JSON.parse(await readFile(path.join(repo, "app/data/verses", edition, book + ".json"), "utf8"));
  const text = json.chapters[String(chapter)][String(verse)];
  assert.equal(typeof text, "string");
  return text;
}
async function quoteText(page, label) {
  const group = page.getByRole("region", { name: label, exact: true });
  return group.locator(".passage-writeup-scripture blockquote > p").evaluateAll(nodes => nodes.map(node =>
    [...node.childNodes].filter(child => child.nodeType === Node.TEXT_NODE).map(child => child.textContent).join("")));
}
async function quoteReady(page, count) {
  await page.waitForFunction(expected => document.querySelectorAll('.passage-writeup-scripture[data-scripture-status="available"]').length === expected, count);
}
async function manualCopy(page, format) {
  await page.getByRole("button", { name: format === "plain" ? "Copy plain text" : "Copy Markdown", exact: true }).click();
  const copy = page.getByLabel("Select and copy saved write-up", { exact: true });
  await copy.waitFor({ state: "visible" });
  check(await copy.evaluate(node => node.readOnly && node.selectionStart === 0 && node.selectionEnd === node.value.length),
    "Clipboard refusal provides selected read-only manual text");
  return copy.inputValue();
}
async function newContext(settings = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 }, colorScheme: "light", ...settings });
  await context.addInitScript(() => {
    // Explicit negative clipboard capability fixture; source/quotes stay real.
    Object.defineProperty(navigator, "clipboard", { configurable: true,
      value: { writeText: async () => { throw new Error("Synthetic clipboard unavailable"); } } });
  });
  context.on("page", page => {
    page.setDefaultTimeout(20000);
    page.on("pageerror", error => activeResult.pageErrors.push(error.message));
  });
  return context;
}

async function durability(context) {
  let page = await context.newPage();
  await load(page, "/#/read/bsb/john/1");
  const id = await startDraft(page, { mode: "keyboard", references: 0 });
  equal((await workspace(page)).passage_writeups || {}, {}, "An empty zero-reference draft does not manufacture a Saved note or verse");
  await title(page, "Durable draft");
  await page.locator(bodySelector).fill(plainBody);
  const selection = await writingSelection(page);
  await confirmed(page, id, { body: plainBody, selection, references: [] });
  // Healthy drafts expose only the optional text-copy tool, not emergency actions.
  const healthyTools = page.locator(".passage-writeup-recovery");
  equal(await healthyTools.locator(":scope > summary").innerText(), "Draft tools (optional)",
    "Normal editing labels safety controls as optional, not as recovery failure");
  await disclosure(page, ".passage-writeup-recovery");
  check(await page.getByRole("button", { name: "Copy draft text", exact: true }).isVisible(),
    "An optional plain-text safety copy remains available");
  check(await page.getByRole("button", { name: "View Saved version", exact: true }).isHidden() &&
    await page.getByRole("button", { name: "Retry saving draft", exact: true }).isHidden() &&
    await page.getByRole("button", { name: "Discard unconfirmed edits…", exact: true }).isHidden(),
    "Healthy new drafts hide irrelevant compare, retry and discard actions");
  check((await healthyTools.textContent()).includes("For a complete data backup, use My Data"),
    "Optional draft-text copy is not misrepresented as a complete backup");
  await healthyTools.locator(":scope > summary").click();
  await page.locator('.passage-writeup-form button[type="submit"]').click();
  check((await page.locator(".passage-writeup-status").textContent()).includes("at least one verified"), "Zero-reference Save is refused while preserving the draft");
  check(!(await workspace(page)).passage_writeups?.[id], "Refused zero-reference Save leaves Saved authority untouched");
  await page.locator('#studyDestinationButtons [data-study-destination="study-sets"]').click();
  await page.locator("#detailBack").click();
  await page.locator(bodySelector).waitFor();
  equal(await page.locator(bodySelector).inputValue(), plainBody, "Study navigation preserves private draft text");
  equal(await caret(page), selection, "Study Back preserves the writer's selection");
  await page.locator("#hideStudyWorkspace").click();
  await page.locator("#showWriteups").click();
  await page.locator(bodySelector).waitFor();
  equal(await page.locator(bodySelector).inputValue(), plainBody, "Hiding Study preserves the unfinished writer");
  await page.evaluate(() => { location.hash = "#/read/bsb/romans/8"; });
  await ready(page);
  await resume(page, id);
  equal(await page.locator(bodySelector).inputValue(), plainBody, "Reader route changes retain the same durable draft");
  equal(await caret(page), selection, "Returning after a Reader route change preserves the caret");
  await page.reload(); await ready(page); await resume(page, id);
  equal(await page.locator(bodySelector).inputValue(), plainBody, "Page reload restores an unfinished draft without Save");
  equal(await caret(page), selection, "Reload restores the persisted writer selection");
  const route = await page.evaluate(() => location.hash);
  await page.close(); page = await context.newPage(); await load(page, "/" + route); await resume(page, id);
  equal(await page.locator(bodySelector).inputValue(), plainBody, "A fresh page initializes the draft from persistent storage");
  equal(await caret(page), selection, "A fresh page restores draft caret metadata");
  await addPassage(page, { edition: "bsb", book: "john", chapter: "1", first: "3" });
  const saved = await save(page, id);
  equal(saved.schema, "bibleapp:passage-writeup:v1", "Reference-only explicit Save preserves the v1 contract");
  equal(await manualCopy(page, "plain"), formatPassageWriteup(saved), "Legacy v1 plain copy remains byte-exact");
  equal(await manualCopy(page, "markdown"), formatPassageWriteup(saved, { format: "markdown" }), "Legacy v1 Markdown copy remains byte-exact");
  const edited = plainBody + " Separate unfinished revision.";
  await page.locator(bodySelector).fill(edited); await confirmed(page, id, { body: edited });
  equal((await workspace(page)).passage_writeups[id], saved, "Draft edits do not alter the Saved revision");
  await page.reload(); await ready(page); await list(page);
  await page.getByRole("button", { name: "Durable draft", exact: true }).click();
  equal(await page.locator(bodySelector).inputValue(), edited, "Opening a Saved note resumes its separate draft after reload");
  await disclosure(page, ".passage-writeup-recovery");
  await page.getByRole("button", { name: "View Saved version", exact: true }).click();
  equal(await page.locator(".passage-writeup-comparison-text").textContent(), plainBody, "Compare displays the unchanged Saved prose separately");
  await discard(page, false);
  equal(await page.locator(bodySelector).inputValue(), edited, "Cancelling Discard preserves the draft");
  await discard(page, true);
  equal((await workspace(page)).passage_writeups[id], saved, "Confirmed Discard preserves the complete Saved record");
  check(!Object.hasOwn((await workspace(page)).passage_writeup_drafts[id], "body"), "Discard leaves a body-free draft tombstone");
  await capture(page, "discard-preserved-saved");
}

async function inline(context) {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page);
  await title(page, "Inline Scripture"); await page.locator(bodySelector).fill(plainBody);
  const selection = await writingSelection(page);
  await addPassage(page, { edition: "kjv", book: "romans", chapter: "8", first: "28" });
  equal(await caret(page), selection, "Adding an exact alternate-edition passage restores the writer's selection");
  await placePassage(page, "John 1:1 [BSB]", "above");
  await placePassage(page, "Romans 8:28 [KJV]", "below");
  await quoteReady(page, 2);
  equal(await caret(page), selection, "Changing inline placement preserves the writer's caret");
  check(await page.locator(bodySelector).evaluate(node => node === document.activeElement), "Inline insertion returns focus to authored prose");
  const john = await packaged("bsb", "john", 1, 1), romans = await packaged("kjv", "romans", 8, 28);
  equal(await quoteText(page, "Scripture above writing"), [john], "Above block equals exact selected-edition bundled Scripture");
  equal(await quoteText(page, "Scripture below writing"), [romans], "Below block preserves a different exact edition without substitution");
  equal(await page.locator(bodySelector).inputValue(), plainBody, "Scripture is never inserted into personal interpretation text");
  await placePassage(page, "Romans 8:28 [KJV]", "above");
  await quoteReady(page, 2);
  await activate(page.getByRole("button", { name: "Move earlier Romans 8:28 [KJV]", exact: true }), "keyboard");
  await quoteReady(page, 2);
  equal(await quoteText(page, "Scripture above writing"), [romans, john], "Move earlier changes visible passage order without rewriting either text");
  equal(await caret(page), selection, "Keyboard queue reordering preserves the writer caret");
  check(await page.getByRole("button", { name: "Move later Romans 8:28 [KJV]", exact: true })
    .evaluate(node => node === document.activeElement), "At the first position, keyboard focus remains on the available reverse-order action");
  await placePassage(page, "Romans 8:28 [KJV]", "below");
  await quoteReady(page, 2); await confirmed(page, id);
  const saved = await save(page, id);
  equal(saved.schema, "bibleapp:passage-writeup:v2", "Explicit inline Save uses the versioned presentation contract");
  check(!JSON.stringify(saved).includes(john) && !JSON.stringify(saved).includes(romans), "Portable Saved data stores presentation references rather than quote authority");
  for (const format of ["plain", "markdown"]) {
    const text = await manualCopy(page, format);
    check(text.includes(john) && text.includes(romans), format + " copy includes both exact packaged quotations");
    check(text.indexOf(john) < text.indexOf(plainBody) && text.indexOf(romans) > text.indexOf(plainBody), format + " copy preserves above/prose/below placement");
    check(text.includes("Personal interpretation (user-authored)") && text.includes("Scripture quotation") && text.includes("[BSB]") && text.includes("[KJV]"), format + " copy separates authored prose and edition-labeled Scripture");
    if (format === "markdown") check(text.includes("> 1:1 " + john), "Markdown marks verified Scripture as quotation");
  }
  const unsaved = plainBody + " This newer prose is only a draft.";
  await page.locator(bodySelector).fill(unsaved); await confirmed(page, id, { body: unsaved });
  const copied = await manualCopy(page, "plain");
  check(!copied.includes("This newer prose is only a draft."), "Copy Saved never exposes unsaved draft revisions");
  equal((await workspace(page)).passage_writeups[id], saved, "Inline edits do not automatically replace Saved authority");
  await page.reload(); await ready(page); await resume(page, id); await quoteReady(page, 2);
  equal(await quoteText(page, "Scripture above writing"), [john], "Reload re-verifies the above placement from packaged Scripture");
  equal(await quoteText(page, "Scripture below writing"), [romans], "Reload re-verifies mixed-edition below placement");
  await capture(page, "mixed-edition");
}

async function orderedQueues(context, mode = "pointer") {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page, { mode });
  await page.locator(bodySelector).fill(plainBody);
  await addPassage(page, { first: "2" });
  await addPassage(page, { first: "3" });
  await addPassage(page, { edition: "kjv", book: "romans", chapter: "8", first: "28" });
  const selection = await writingSelection(page);
  await confirmed(page, id);
  const readerState = () => page.evaluate(() => {
    const scroll = [];
    for (let node = document.querySelector("#chapterContent"); node; node = node.parentElement) scroll.push(node.scrollTop);
    return { route: location.hash, scroll, windowScroll: scrollY };
  });
  const readerBefore = await readerState();
  await page.evaluate(selector => { window.__queueWriter = document.querySelector(selector); window.__queueDragEvents = [];
    for (const type of ["dragstart", "drop"]) document.addEventListener(type,
      event => window.__queueDragEvents.push({ type, trusted: event.isTrusted }), true);
  }, bodySelector);
  const j1 = "John 1:1 [BSB]", j2 = "John 1:2 [BSB]", j3 = "John 1:3 [BSB]", romans = "Romans 8:28 [KJV]";
  const card = label => page.locator(".passage-writeup-scripture, .passage-writeup-supporting-reference")
    .filter({ has: page.getByText(label, { exact: true }) });
  async function queues(above, below, supporting, moved = true) {
    const expected = { above, below, reference: supporting };
    await page.waitForFunction(expected => Object.entries(expected).every(([name, labels]) =>
      JSON.stringify([...document.querySelectorAll(`[data-quote-queue="${name}"] .passage-writeup-queue-label`)].map(node => node.textContent)) === JSON.stringify(labels)), expected);
    await quoteReady(page, above.length + below.length);
    const draft = await confirmed(page, id);
    const label = target => `${target.reference.book_id === "john" ? "John" : "Romans"} ${target.reference.chapter}:${target.reference.verse_start} [${target.edition_id.toUpperCase()}]`;
    const quoted = new Set(draft.scripture_blocks.map(block => block.target_id));
    const actual = { above: [], below: [], reference: draft.references.filter(row => !quoted.has(row.target.target_id)).map(row => label(row.target)) };
    for (const block of draft.scripture_blocks) actual[block.placement].push(label(draft.references.find(row => row.target.target_id === block.target_id).target));
    equal(actual, expected, "All three visible queues match the exact durable order");
    equal(await caret(page), selection, "Queue movement preserves the writer caret and selected prose");
    equal(await page.locator(bodySelector).inputValue(), plainBody, "Queue movement preserves authored prose");
    check(await page.evaluate(selector => document.querySelector(selector) === window.__queueWriter, bodySelector), "Queue movement retains the original writer DOM");
    equal(await readerState(), readerBefore, "Queue movement preserves the ordinary Reader route and scroll");
    if (moved) await visibleQueueFocus(page);
  }
  async function drag(label, placement, neighbor = null, edge = "before") {
    const target = neighbor ? card(neighbor) : page.locator(`[data-quote-queue="${placement}"]`);
    const count = await page.evaluate(() => window.__queueDragEvents.length);
    const handle = card(label).locator(".passage-writeup-queue-handle");
    await handle.hover();
    const source = await handle.boundingBox();
    await page.mouse.down();
    await page.mouse.move(source.x + source.width / 2 + 12, source.y + source.height / 2, { steps: 4 });
    await target.scrollIntoViewIfNeeded();
    const box = await target.boundingBox();
    const x = box.x + 14, y = box.y + (edge === "after" ? box.height - 8 : 8);
    // HTML drag needs an enter followed by an over after the Study scrollport
    // moves to a distant target. Both are real pointer movements in Edge.
    await page.mouse.move(x, y, { steps: 5 });
    await page.mouse.move(x + 1, y);
    await page.mouse.up();
    const events = await page.evaluate(count => window.__queueDragEvents.slice(count), count);
    (activeResult.drags ||= []).push({ label, placement, neighbor, edge, events });
    check(events.some(event => event.type === "dragstart" && event.trusted) && events.some(event => event.type === "drop" && event.trusted), "Ordering uses actual trusted Edge drag-and-drop events");
  }
  await queues([], [], [j1,j2,j3,romans], false);
  if (mode === "pointer") {
    await drag(j3, "reference", j1); await queues([], [], [j3,j1,j2,romans]);
    await drag(j3, "reference", j2, "after"); await queues([], [], [j1,j2,j3,romans]);
    await drag(j1, "above"); await queues([j1], [], [j2,j3,romans]);
    await drag(j2, "above", j1, "after"); await queues([j1,j2], [], [j3,romans]);
    await drag(j2, "above", j1); await queues([j2,j1], [], [j3,romans]);
    await drag(j2, "above", j1, "after"); await queues([j1,j2], [], [j3,romans]);
    await drag(romans, "below"); await queues([j1,j2], [romans], [j3]);
    await drag(j2, "below", romans); await queues([j1], [j2,romans], [j3]);
    await drag(romans, "above", j1); await queues([romans,j1], [j2], [j3]);
    await drag(j2, "reference", j3); await queues([romans,j1], [], [j2,j3]);
    await placePassage(page, romans, "below", mode);
  } else {
    await activate(page.getByRole("button", { name: "Move earlier supporting reference " + j3, exact: true }), mode);
    await queues([], [], [j1,j3,j2,romans]);
    await activate(page.getByRole("button", { name: "Move later supporting reference " + j3, exact: true }), mode);
    await queues([], [], [j1,j2,j3,romans]);
    await placePassage(page, j1, "above", mode);
    await queues([j1], [], [j2,j3,romans]);
    await placePassage(page, romans, "above", mode);
    await queues([j1,romans], [], [j2,j3]);
    await activate(page.getByRole("button", { name: "Move earlier " + romans, exact: true }), mode);
    await queues([romans,j1], [], [j2,j3]);
    await placePassage(page, romans, "below", mode);
  }
  await placePassage(page, j2, "below", mode);
  await activate(page.getByRole("button", { name: "Move later " + romans, exact: true }), mode);
  await queues([j1], [j2,romans], [j3]);
  if (mode !== "keyboard") check(await page.locator(bodySelector).evaluate(node => node === document.activeElement), "Pointer/touch queue actions return to the writer");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Ordered queues do not create horizontal page clipping");
  await capture(page, "ordered-three-groups");
  await page.locator('[data-quote-queue="above"]').scrollIntoViewIfNeeded();
  await capture(page, "above-queue");
  await page.locator('[data-quote-queue="reference"]').scrollIntoViewIfNeeded();
  await capture(page, "supporting-queue");
  const saved = await save(page, id);
  const texts = [await packaged("bsb", "john", 1, 1), await packaged("bsb", "john", 1, 2), await packaged("kjv", "romans", 8, 28)];
  for (const format of ["plain", "markdown"]) {
    const text = await manualCopy(page, format);
    const positions = [texts[0], plainBody, texts[1], texts[2]].map(value => text.indexOf(value));
    check(positions.every((position, index) => position >= 0 && (!index || position > positions[index - 1])), format + " Saved copy includes exact Above/prose/Below text in queue order across editions");
    const footer = text.split("Supporting references (edition-scoped; no quotation):")[1]?.split("Tags:")[0];
    check(footer?.includes(j3) && !footer.includes(j1) && !footer.includes(j2) && !footer.includes(romans), format + " supporting footer excludes all already quoted passages");
  }
  await placePassage(page, j1, "below", mode); await confirmed(page, id);
  const savedCopy = await manualCopy(page, "plain");
  check(savedCopy.indexOf(texts[0]) >= 0 && savedCopy.indexOf(texts[0]) < savedCopy.indexOf(plainBody), "Copy Saved ignores unsaved queue reordering");
  equal((await workspace(page)).passage_writeups[id], saved, "Queue edits preserve the exact prior Saved record until explicit Save");
  const beforeReload = await confirmed(page, id);
  await page.reload(); await ready(page); await resume(page, id, mode); await quoteReady(page, 3);
  const afterReload = await confirmed(page, id);
  equal(afterReload.references, beforeReload.references, "Reload preserves the mixed-edition supporting order");
  equal(afterReload.scripture_blocks, beforeReload.scripture_blocks, "Reload preserves exact quotation group/order metadata");
  equal(afterReload.selection, beforeReload.selection, "Reload retains the writer caret through queue changes");
  await capture(page, "reloaded-queues");
  if (mode === "pointer") {
    const beforeInterruption = await confirmed(page, id);
    // Fault injection: a missing dragend must not revive an old drag after
    // hide/show. Positive ordering above uses trusted browser drag events.
    await card(j3).locator(".passage-writeup-queue-handle").dispatchEvent("dragstart", { dataTransfer: await page.evaluateHandle(() => new DataTransfer()) });
    await page.locator("#hideStudyWorkspace").click();
    await page.waitForFunction(() => !document.querySelector(".writeup-verse-toggle"));
    await page.locator("#showWriteups").click();
    await page.locator(editorSelector).waitFor();
    await page.locator('[data-quote-queue="above"]').dispatchEvent("drop");
    await page.evaluate(async () => (await import("/src/passage-writeup-draft-lifecycle.js")).flushPassageWriteupDrafts());
    equal((await workspace(page)).passage_writeup_drafts[id], beforeInterruption, "A lost dragend cannot revive an interrupted drag when the same writer reopens");
  }
}

async function compactPicker(context, mode = "pointer") {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page, { mode });
  await page.locator(bodySelector).fill(plainBody);
  const selection = await writingSelection(page);
  const route = await page.evaluate(() => location.hash);
  await page.evaluate(selector => { window.__compactWriter = document.querySelector(selector); }, bodySelector);
  const chooser = page.locator(".passage-writeup-chooser");
  async function closedFallback() {
    equal(await chooser.count(), 1, "Exactly one alternate passage picker exists");
    check(!(await chooser.evaluate(node => node.open)), "Add another passage stays collapsed until requested");
    equal(await chooser.locator("summary").allTextContents(), ["Add another passage"], "The fallback has one plain disclosure and no nested batch picker");
    equal(await chooser.locator("select").count(), 5, "Fallback retains translation/book/chapter/first/optional-last choices");
    equal(await chooser.getByRole("button", { name: "Add passage", exact: true, includeHidden: true }).count(), 1, "Fallback has exactly one Add passage confirmation");
    check(await chooser.locator("select").first().isHidden(), "Collapsed fallback hides its optional fields");
    equal(await page.locator(".passage-writeup-current, .passage-writeup-multi-verses, .passage-writeup-verse-button, .passage-writeup-add-multiple").count(), 0, "Retired current-verse and batch-chip controls are absent");
  }
  async function intact() {
    equal(await page.evaluate(() => location.hash), route, "Alternate passage selection preserves the Reader route");
    equal(await page.locator(bodySelector).inputValue(), plainBody, "Attachment and removal preserve personal prose");
    equal(await caret(page), selection, "Attachment and removal preserve the writer caret");
    check(await page.evaluate(selector => document.querySelector(selector) === window.__compactWriter, bodySelector), "Attachment and removal retain the same editor DOM");
  }
  await closedFallback();
  if (mode !== "touch") {
    for (const verse of [3,5,3]) {
      const target = mode === "keyboard" ? page.getByRole("checkbox", { name: `Select verse ${verse} for this write-up`, exact: true })
        : page.locator(`.verse-row[data-verse="${verse}"] .strong-token`).first();
      await activate(target, mode);
      await confirmed(page, id);
    }
    equal((await confirmed(page, id)).references.map(row => row.target.reference.verse_start), [1,5], "Primary Reader row toggles attach disjoint verses and remove a repeated choice");
    await placePassage(page, "John 1:5 [BSB]", "below", mode);
    await quoteReady(page, 1);
    await activate(page.getByRole("button", { name: "Remove passage John 1:5 [BSB]", exact: true }), mode);
    const remaining = await confirmed(page, id);
    equal(remaining.references.map(row => row.target.reference.verse_start), [1], "The attached-verse remove action removes only its own reference");
    equal(remaining.scripture_blocks, [], "Removing a quoted verse removes only its own placement");
    await intact();
  } else {
    check(await page.locator("#detailPane").evaluate(node => { const rect = node.getBoundingClientRect(); return rect.width >= innerWidth - 2 && rect.left >= -1; }), "Alternate selection is available in the full-width phone Study drawer");
  }
  await addPassage(page, { first: "3" }, mode); await confirmed(page, id);
  await closedFallback(); await intact();
  await addPassage(page, { edition: "kjv", book: "romans", chapter: "8", first: "28", last: "30" }, mode);
  const draft = await confirmed(page, id);
  equal(draft.references.map(row => [row.target.edition_id, row.target.reference.book_id, row.target.reference.chapter, row.target.reference.verse_start, row.target.reference.verse_end]),
    [["bsb","john",1,1,1],["bsb","john",1,3,3],["kjv","romans",8,28,30]], "Single verses and a different-book/edition inclusive range retain exact canonical identities");
  await closedFallback(); await intact();
  await placePassage(page, "John 1:1 [BSB]", "above", mode);
  await placePassage(page, "Romans 8:28–30 [KJV]", "below", mode); await quoteReady(page, 2);
  equal(await quoteText(page, "Scripture below writing"), await Promise.all([28,29,30].map(verse => packaged("kjv", "romans", 8, verse))), "Alternate range quotes every exact KJV verse without edition substitution");
  const remove = page.getByRole("button", { name: "Remove passage John 1:3 [BSB]", exact: true });
  await remove.focus(); await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
  const geometry = await remove.evaluate(node => {
    const rect = node.getBoundingClientRect(), style = getComputedStyle(node), circle = getComputedStyle(node, "::before");
    return { width: rect.width, height: rect.height, radius: style.borderRadius, border: style.borderTopWidth,
      circleWidth: circle.width, circleHeight: circle.height, circleRadius: circle.borderRadius, circleBorder: circle.borderTopWidth,
      focus: node === document.activeElement && node.matches(":focus-visible"), outline: style.outlineStyle, outlineWidth: style.outlineWidth, outlineColor: style.outlineColor };
  });
  activeResult.removeGeometry = geometry;
  check(geometry.width === 44 && geometry.height === 44 && geometry.radius === "50%" && parseFloat(geometry.border) === 0, "Only the compact remove action has a circular 44px transparent target");
  check(parseFloat(geometry.circleWidth) + 2 * parseFloat(geometry.circleBorder) === 26 && parseFloat(geometry.circleHeight) + 2 * parseFloat(geometry.circleBorder) === 26 && geometry.circleRadius === "50%", "Remove has a visibly smaller 26px circular outline");
  check(geometry.focus && geometry.outline !== "none" && parseFloat(geometry.outlineWidth) >= 2, "Remove retains visible keyboard focus");
  if (mode === "keyboard") check(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), "Remove qualification runs with real forced-colors emulation");
  await remove.scrollIntoViewIfNeeded(); await capture(page, "compact-remove-and-picker");
  check(!(await page.locator(".passage-writeup-options").evaluate(node => node.open)) && !(await page.locator(".passage-writeup-recovery").evaluate(node => node.open)), "Tags/title and Recovery remain separate collapsed optional controls");
  await disclosure(page, ".passage-writeup-options", mode);
  await page.getByLabel("Title (optional)", { exact: true }).fill("Synthetic compact picker");
  await activate(page.locator('.passage-writeup-tag[data-tag-id="tag:favorite"]'), mode);
  const saved = await save(page, id, mode);
  equal(saved.tag_ids, ["tag:favorite"], "Existing tag catalog persists through explicit Save");
  equal(saved.references, draft.references, "Save preserves all exact picker and Reader attachments");
  const newer = plainBody + " Unsaved recovery fixture.";
  await page.locator(bodySelector).fill(newer); await confirmed(page, id, { body: newer });
  await page.reload(); await ready(page); await resume(page, id, mode); await quoteReady(page, 2);
  equal(await page.locator(bodySelector).inputValue(), newer, "Reload restores the durable draft after compact-picker Save");
  equal((await workspace(page)).passage_writeups[id], saved, "Draft and reload leave the complete Saved record unchanged");
  await disclosure(page, ".passage-writeup-recovery", mode);
  await activate(page.getByRole("button", { name: "Copy draft text", exact: true }), mode);
  const recovery = page.getByLabel("Local draft recovery text", { exact: true }); await recovery.waitFor();
  check((await recovery.inputValue()).includes(newer) && (await recovery.inputValue()).includes("not a Saved note"), "Recovery still exposes the exact local draft with its existing authority label");
  await discard(page, true, mode);
  equal((await workspace(page)).passage_writeups[id], saved, "Discard preserves Saved prose, tags, references and quotation placements");
  await activate(page.getByRole("button", { name: "Synthetic compact picker", exact: true }), mode);
  equal(await page.locator(bodySelector).inputValue(), plainBody, "Reopening after Discard restores the explicitly Saved writing");
  await capture(page, "saved-reopened");
}

async function pickerInterruption(context) {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page); await page.locator(bodySelector).fill(plainBody);
  await choices(page, { edition: "kjv", book: "romans", chapter: "8", first: "28", last: "30" });
  const before = await confirmed(page, id);
  await page.evaluate(async () => (await import("/src/data-service.js")).invalidatePhysicalPackData());
  let release; const gate = new Promise(resolve => { release = resolve; }); const routes = [];
  await page.route("**/data/verses/kjv/romans.json*", route => { const pending = gate.then(() => route.continue()); routes.push(pending); return pending; });
  try {
    const requested = page.waitForRequest("**/data/verses/kjv/romans.json*");
    await page.getByRole("button", { name: "Add passage", exact: true }).click(); await requested;
    check(await page.locator('.passage-writeup-form').getAttribute("aria-busy") === "true", "Final exact-edition verifier is genuinely pending");
    await page.locator(".passage-writeup-chooser").evaluate(node => { window.__pickerClosed = new Promise(resolve => node.addEventListener("toggle", () => resolve(), { once: true })); });
    await page.getByText("Add another passage", { exact: true }).click(); await page.evaluate(() => window.__pickerClosed);
    const busyAfterClose = await page.locator('.passage-writeup-form').getAttribute("aria-busy");
    await disclosure(page, ".passage-writeup-chooser");
    check(await page.locator(".passage-writeup-chooser").evaluate(node => node.open), "Reopening before the old response does not revive its canceled request");
    release(); await Promise.all(routes);
    await page.evaluate(async () => {
      await (await import("/src/data-service.js")).resolveScripturePassage("kjv", { book_id: "romans", chapter: 8, verse_start: 28, verse_end: 30 });
      await (await import("/src/passage-writeup-draft-lifecycle.js")).flushPassageWriteupDrafts();
    });
    const after = await confirmed(page, id);
    activeResult.interruption = { busyAfterClose, beforeReferences: before.references.length, afterReferences: after.references.length };
    equal(after.references, before.references, "Closing the fallback during final verification rejects its late attachment");
    equal(busyAfterClose, "false", "Closing final verification immediately releases pending picker controls");
    equal(after.body, before.body, "Interrupted fallback verification preserves durable personal prose");
    await page.unroute("**/data/verses/kjv/romans.json*");
    await addPassage(page, { edition: "kjv", book: "romans", chapter: "8", first: "28", last: "30" });
    equal((await confirmed(page, id)).references.length, 2, "Explicit reopening and retry can add the verified range once");
    await choices(page, { first: "2" });
    await page.evaluate(async () => (await import("/src/data-service.js")).invalidatePhysicalPackData());
    let releaseRow; const rowGate = new Promise(resolve => { releaseRow = resolve; });
    const rowRoutes = [];
    await page.route("**/data/verses/bsb/john.json*", route => { const pending = rowGate.then(() => route.continue()); rowRoutes.push(pending); return pending; });
    try {
      const requested = page.waitForRequest("**/data/verses/bsb/john.json*");
      await page.getByRole("checkbox", { name: "Select verse 2 for this write-up", exact: true }).click(); await requested;
      await page.locator(".passage-writeup-chooser").evaluate(node => { window.__pickerClosed = new Promise(resolve => node.addEventListener("toggle", () => resolve(), { once: true })); });
      await page.getByText("Add another passage", { exact: true }).click(); await page.evaluate(() => window.__pickerClosed);
      equal(await page.locator('.passage-writeup-form').getAttribute("aria-busy"), "true", "Closing the fallback leaves an independent Reader-row verifier active");
      releaseRow(); await Promise.all(rowRoutes);
      await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-queue-label").length === 3);
      const rowDraft = await confirmed(page, id);
      equal(rowDraft.references.at(-1).target.reference.verse_start, 2, "The independent Reader-row check can attach its exact verse after fallback closure");
    } finally { releaseRow(); await Promise.all(rowRoutes); }
    await capture(page, "retry-after-close");
  } finally { release(); await Promise.all(routes); }
}

async function authority(context) {
  const first = await context.newPage(); await load(first);
  const id = await startDraft(first); await title(first, "Concurrent note");
  await first.locator(bodySelector).fill(plainBody); const saved = await save(first, id);
  const stale = await context.newPage(); await load(stale); await list(stale);
  await stale.getByRole("button", { name: "Concurrent note", exact: true }).click();
  const winner = "Synthetic first-tab durable revision.";
  await first.locator(bodySelector).fill(winner); await confirmed(first, id, { body: winner });
  const winnerSaved = await save(first, id);
  const before = await workspace(first);
  const local = "Synthetic second-tab refused revision remains recoverable.";
  await stale.locator(bodySelector).fill(local);
  await stale.waitForFunction(() => document.querySelector('.passage-writeups-view')?.dataset.draftStatus === "error");
  equal(await workspace(stale), before, "A stale tab cannot overwrite another tab's authoritative Saved/draft state");
  equal(await stale.locator(bodySelector).inputValue(), local, "Rejected draft persistence retains local editor text");
  const failedTools = stale.locator(".passage-writeup-recovery");
  equal(await failedTools.locator(":scope > summary").innerText(), "Draft needs attention",
    "A failed draft write shows a truthful attention state instead of routine tools");
  await disclosure(stale, ".passage-writeup-recovery");
  check(await stale.getByRole("button", { name: "Retry saving draft", exact: true }).isVisible() &&
    await stale.getByRole("button", { name: "Discard unconfirmed edits…", exact: true }).isVisible(),
    "Only failed persistence reveals retry and confirmed-discard options");
  check(await stale.getByRole("button", { name: "Copy draft text", exact: true }).isVisible(),
    "A failure retains the safe text-copy path");
  await disclosure(stale, ".passage-writeup-recovery");
  await stale.getByRole("button", { name: "Copy draft text", exact: true }).click();
  const recovery = stale.getByLabel("Local draft recovery text", { exact: true });
  await recovery.waitFor({ state: "visible" });
  check((await recovery.inputValue()).includes(local) && (await recovery.inputValue()).includes("not a Saved note"), "Conflict recovery exposes clearly labeled local text without claiming it Saved");
  check(await recovery.evaluate(node => node.selectionStart === 0 && node.selectionEnd === node.value.length), "Conflict recovery fallback is selected for copying");
  await capture(stale, "stale-draft-recovery");
  const lab = await context.newPage(); await load(lab, "/?profile=lab#/read/bsb/john/1/2");
  const labId = await startDraft(lab); await lab.locator(bodySelector).fill("Synthetic Lab draft only.");
  await confirmed(lab, labId, { body: "Synthetic Lab draft only." });
  check(!(await workspace(lab)).passage_writeups?.[id] && !(await workspace(lab)).passage_writeup_drafts?.[id], "Lab does not read the live Stable note or draft history");
  check(!(await workspace(first)).passage_writeup_drafts?.[labId], "Stable does not read the live Lab draft");
  equal((await workspace(first)).passage_writeups[id], winnerSaved, "Profile isolation preserves the complete winning Saved revision");
  check(winnerSaved.revision === saved.revision + 1, "Only explicit Save advances the Saved revision");
}

async function sourceFailure(context) {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page); await title(page, "Source failure");
  await page.locator(bodySelector).fill(plainBody);
  await addPassage(page, { edition: "kjv", book: "romans", chapter: "8", first: "28" });
  await placePassage(page, "Romans 8:28 [KJV]", "below");
  await quoteReady(page, 1); const saved = await save(page, id);
  let denied = 0;
  await page.route("**/data/verses/kjv/romans.json*", route => { denied++; return route.fulfill({ status: 503, body: "Synthetic source unavailable" }); });
  await page.reload(); await ready(page); await list(page);
  await page.getByRole("button", { name: "Source failure", exact: true }).click();
  await page.locator('.passage-writeup-scripture[data-scripture-status="unavailable"]').waitFor();
  check(denied > 0, "Unavailable-source fixture reached the real resolver");
  const retained = plainBody + " Retained while source is unavailable.";
  await page.locator(bodySelector).fill(retained); await confirmed(page, id, { body: retained });
  equal((await workspace(page)).passage_writeups[id], saved, "Source failure preserves the complete Saved record");
  check((await page.locator(".passage-writeup-scripture").textContent()).includes("no other edition was substituted"), "Unavailable exact edition is shown without fabricated or substitute Scripture");
  await page.getByRole("button", { name: "Copy plain text", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".passage-writeup-copy [role=status]")?.textContent.includes("Nothing was copied"));
  check(await page.getByLabel("Select and copy saved write-up", { exact: true }).isHidden(), "Unverified Saved presentation does not expose a partial copy");
  equal(await page.locator(bodySelector).inputValue(), retained, "Failed copy never discards the writer's draft");
  await capture(page, "unavailable-retained");
  await page.unroute("**/data/verses/kjv/romans.json*");
  await page.getByRole("button", { name: "Retry Scripture", exact: true }).click();
  await quoteReady(page, 1);
  equal(await quoteText(page, "Scripture below writing"), [await packaged("kjv", "romans", 8, 28)], "Explicit retry resolves exact original-edition Scripture after availability returns");
  // A delayed result belongs to its original editor, never the next new note.
  let release, requested = false;
  const pendingRoutes = [];
  const held = new Promise(resolve => { release = resolve; });
  const delayedRoute = route => {
    requested = true;
    const completion = held.then(() => route.continue());
    pendingRoutes.push(completion);
    return completion;
  };
  await page.route("**/data/verses/kjv/romans.json*", delayedRoute);
  await page.reload(); await ready(page); await resume(page, id);
  for (let attempt = 0; !requested && attempt < 100; attempt++) await page.waitForTimeout(20);
  check(requested, "The old editor has an actual pending Scripture request");
  await list(page); const newId = await startDraft(page); await page.locator(bodySelector).fill("New editor must not receive old quoted text.");
  await confirmed(page, newId, { body: "New editor must not receive old quoted text." });
  release(); await Promise.all(pendingRoutes);
  await page.unroute("**/data/verses/kjv/romans.json*", delayedRoute);
  await page.evaluate(async () => {
    const { resolveScripturePassage } = await import("/src/data-service.js");
    const result = await resolveScripturePassage("kjv", { book_id: "romans", chapter: 8, verse_start: 28, verse_end: 28 });
    if (result.status !== "available") throw new Error("Released source request did not resolve");
  });
  equal(await page.locator(".passage-writeup-scripture").count(), 0, "Late Scripture completion cannot attach a block to the newer editor");
  equal(await page.locator(bodySelector).inputValue(), "New editor must not receive old quoted text.", "Late Scripture completion preserves newer authored prose");
}

async function boundaries(context) {
  const page = await context.newPage(); await load(page);
  const seeded = await page.evaluate(async () => {
    const stores = await import("/src/stores.js");
    const { createBrowserUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
    const { createPassageWriteupDraft } = await import("/src/passage-writeup-drafts.js");
    const { createPassageWriteup } = await import("/src/passage-writeups.js");
    const { createVerseTarget } = await import("/src/semantic-targets.js");
    const { resolveScripturePassage } = await import("/src/data-service.js");
    const adapter = createBrowserUserStorageAdapter({ profileId: "stable" });
    const state = {}; await stores.initStores(state, adapter);
    const references = [];
    for (let verse = 1; verse <= 64; verse++) {
      const target = createVerseTarget({ translation_id: "bsb", book_id: "psalms", chapter: 119, verse_start: verse });
      const verified = await resolveScripturePassage("bsb", target.reference);
      if (verified.status !== "available") throw new Error("Boundary fixture passage unavailable: " + verse);
      references.push({ target, source_pack_id: null, source_revision: null });
    }
    const old = createPassageWriteup({ id: "writeup:legacy-boundary", title: "Legacy saved fixture", body: "Legacy saved body is not modified by drafts.",
      references: [references[0]], tag_ids: [], created_at: "2026-11-06T00:00:00.000Z" });
    await stores.savePassageWriteup(state, old, { expected_revision: 0 });
    const draft = createPassageWriteupDraft({ id: "writeup:boundary-64", base_saved: null, title: "64 references", body: "Synthetic bounded note.",
      tag_ids: [], references, scripture_blocks: [], selection: { start: 0, end: 0, direction: "none" }, created_at: "2026-11-06T00:00:00.000Z" });
    await stores.savePassageWriteupDraft(state, draft, { expected_revision: 0, begin_session: true });
    return { id: draft.id, legacy: old };
  });
  // Reinitialize the real app after using a separate production adapter to seed.
  await page.reload(); await ready(page); await resume(page, seeded.id);
  equal(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count(), 64, "A valid 64-reference draft remains editable and is not truncated");
  await placePassage(page, "Psalms 119:64 [BSB]", "above", "keyboard");
  await quoteReady(page, 1); await visibleQueueFocus(page);
  equal((await confirmed(page, seeded.id)).references.length, 64, "Moving the last of 64 references to Above retains every attached passage");
  check(await page.locator(".passage-writeup-current, .passage-writeup-multi-verses").count() === 0,
    "The simplified picker has no duplicate current-verse or chapter batch controls at the 64-reference cap");
  await choices(page, { first: "2" });
  await page.getByRole("button", { name: "Add passage", exact: true }).click();
  equal(await page.locator(".passage-writeup-supporting-reference, .passage-writeup-scripture").count(), 64, "The 65th passage is refused without dropping existing references");
  check((await page.locator(".passage-writeup-status").textContent()).includes("64"), "The reference bound has visible feedback");
  await activate(page.getByRole("button", { name: "Remove passage Psalms 119:64 [BSB]", exact: true }), "keyboard");
  await visibleQueueFocus(page);
  await addPassage(page, { first: "2" });
  const saved = await save(page, seeded.id);
  equal(saved.references.length, 64, "Removing one reference allows one verified replacement at the boundary");
  equal((await workspace(page)).passage_writeups[seeded.legacy.id], seeded.legacy, "Draft and boundary operations preserve an existing saved v1 record byte-for-byte");
  await capture(page, "reference-boundary");
  const multiId = await startDraft(page);
  await page.locator(bodySelector).fill("Synthetic noncontiguous draft.");
  check(await page.locator(".passage-writeup-multi-verses, .passage-writeup-add-multiple").count() === 0,
    "No nested several-verse batch selector competes with Reader toggles.");
  await addPassage(page, { first: "3" });
  await addPassage(page, { first: "5" });
  await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 3);
  const multi = await confirmed(page, multiId);
  equal(multi.references.map(row => [row.target.edition_id, row.target.reference.book_id, row.target.reference.chapter,
    row.target.reference.verse_start, row.target.reference.verse_end]),
  [["bsb", "john", 1, 1, 1], ["bsb", "john", 1, 3, 3], ["bsb", "john", 1, 5, 5]],
  "Two confirmed fallback additions preserve independent noncontiguous references without filling their gap");
  await page.reload(); await ready(page); await resume(page, multiId);
  equal(await page.locator(".passage-writeup-queue-label").allTextContents(),
    ["John 1:1 [BSB]", "John 1:3 [BSB]", "John 1:5 [BSB]"], "Reload preserves all selected noncontiguous references");
}

async function backupRecovery(context) {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page);
  await title(page, "Synthetic portable draft");
  await page.locator(bodySelector).fill(plainBody);
  await addPassage(page, { first: "3" });
  await placePassage(page, "John 1:1 [BSB]", "above");
  await placePassage(page, "John 1:3 [BSB]", "below");
  await quoteReady(page, 2); await confirmed(page, id);
  const latestBody = plainBody + " Pending input must enter the portable backup.";
  // Hold one real IndexedDB workspace transaction inside this isolated page.
  // The app still creates its own draft, queues it and confirms the real write.
  await page.evaluate(async ({ id, latestBody }) => {
    const { BrowserUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
    const prototype = BrowserUserStorageAdapter.prototype;
    const original = prototype.compareAndWriteIndexedWorkspace;
    const gate = { entered: false, used: false };
    const pending = new Promise(resolve => { gate.release = resolve; });
    prototype.compareAndWriteIndexedWorkspace = async function(expected, snapshot) {
      if (!gate.used && snapshot.passage_writeup_drafts?.[id]?.body === latestBody) {
        gate.used = true; gate.entered = true; await pending;
      }
      return original.call(this, expected, snapshot);
    };
    gate.restore = () => { prototype.compareAndWriteIndexedWorkspace = original; gate.release(); };
    window.__writeupBackupTransaction = gate;
  }, { id, latestBody });
  await page.locator(bodySelector).fill(latestBody);
  await page.waitForFunction(() => window.__writeupBackupTransaction?.entered);
  check((await workspace(page)).passage_writeup_drafts[id].body !== latestBody,
    "The pending-input fixture holds a real unconfirmed workspace transaction");
  await page.locator("#showMyData").click();
  await page.locator(".user-data-panel").waitFor();
  await disclosure(page, ".advanced-backup-options");
  // The copy button is hidden until its details opens; locate the visible
  // summary directly, rather than filtering on an inaccessible descendant.
  await page.locator(".manual-json-panel > summary")
    .filter({ hasText: /^Show or copy backup JSON$/ }).click();
  await page.getByRole("button", { name: "Copy backup JSON", exact: true }).click();
  const exportedArea = page.getByLabel("Backup JSON", { exact: true });
  equal(await exportedArea.inputValue(), "", "My Data does not expose an outdated backup while draft confirmation is pending");
  await page.evaluate(() => window.__writeupBackupTransaction.restore());
  await page.waitForFunction(({ id, body }) => {
    const area = document.querySelector('.export-textarea');
    try { return JSON.parse(area.value).stores.workspace.passage_writeup_drafts[id].body === body &&
      area === document.activeElement && area.selectionStart === 0 && area.selectionEnd === area.value.length; }
    catch { return false; }
  }, { id, body: latestBody });
  const exported = JSON.parse(await exportedArea.inputValue());
  const originalDraft = exported.stores.workspace.passage_writeup_drafts[id];
  equal(originalDraft, (await workspace(page)).passage_writeup_drafts[id],
    "Actual My Data copy fallback contains the complete confirmed draft, not a stale editor snapshot");
  equal(originalDraft.scripture_blocks.map(block => block.placement), ["above", "below"],
    "Portable backup preserves ordered above/below Scripture placement");
  equal(originalDraft.references.map(row => row.target.edition_id), ["bsb", "bsb"],
    "Portable draft references retain their exact edition identities");
  equal(exported.version, 3, "Ordinary draft backup remains the established portable version 3");
  check(!exported.stores.workspace.passage_writeups?.[id], "Exporting an unfinished draft does not create a Saved note");
  check(await exportedArea.evaluate(node => node.readOnly), "My Data manual backup fallback is read-only");
  await capture(page, "confirmed-my-data-backup");

  async function replaceFromUi(payload) {
    await disclosure(page, ".paste-json-panel");
    await page.getByLabel("Backup JSON to import", { exact: true }).fill(JSON.stringify(payload));
    await page.locator(".import-actions").getByRole("button", { name: "Replace all local data", exact: true }).click();
    const confirmation = page.getByRole("alertdialog", { name: "Replace all local data?", exact: true });
    await confirmation.waitFor({ state: "visible" });
    check((await confirmation.textContent()).includes("A recovery backup will be created first"),
      "Replacement uses the real My Data recovery confirmation");
    await confirmation.getByRole("button", { name: "Replace all local data", exact: true }).click();
    await page.waitForFunction(() => {
      const status = document.querySelector(".import-status");
      if (status?.classList.contains("error")) throw new Error(status.textContent);
      return status?.classList.contains("success");
    });
    await confirmation.waitFor({ state: "hidden" });
  }
  const old = structuredClone(exported);
  delete old.stores.workspace.passage_writeup_drafts;
  await replaceFromUi(old);
  equal((await workspace(page)).passage_writeup_drafts[id], originalDraft,
    "Actual old-v3 replacement without a draft field preserves the current substantive draft");

  const replacement = structuredClone(exported);
  const replacementDraft = replacement.stores.workspace.passage_writeup_drafts[id];
  replacementDraft.body += " Explicitly imported replacement.";
  replacementDraft.revision += 1;
  replacementDraft.updated_at = new Date(Date.parse(originalDraft.updated_at) + 1000).toISOString();
  replacementDraft.scripture_blocks = [...replacementDraft.scripture_blocks].reverse();
  await replaceFromUi(replacement);
  equal((await workspace(page)).passage_writeup_drafts[id], replacementDraft,
    "Confirmed My Data replacement installs the selected complete draft record");
  const recovery = await page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open(document.documentElement.dataset.userStorageDatabase, 2);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result;
      const read = db.transaction("user_stores").objectStore("user_stores").get("importBackups");
      read.onsuccess = () => { db.close(); resolve(read.result?.value?.backups?.at(-1)); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
  check(recovery?.reason === "before-replace-import", "The browser retained a durable pre-replacement recovery copy");
  equal(recovery.exported_user_data.stores.workspace.passage_writeup_drafts[id], originalDraft,
    "Recovery retains the full prior draft, exact references, ordered placements and caret");
  // Abort a real, later store transaction after the workspace accepts the merge.
  const partial = structuredClone(replacement);
  partial.stores.workspace.verse_drafts = { "john:1:1": "Partial import fixture" };
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function(value, ...args) {
      const request = put.call(this, value, ...args);
      if (this.name === "user_stores" && value?.name === "assertions") {
        IDBObjectStore.prototype.put = put;
        this.transaction.abort();
      }
      return request;
    };
  });
  await page.getByLabel("Backup JSON to import", { exact: true }).fill(JSON.stringify(partial));
  await page.getByRole("button", { name: "Merge backup", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".import-status.error")?.textContent.includes("pre-import recovery copy was retained"));
  await page.reload(); await ready(page);
  equal((await workspace(page)).verse_drafts["john:1:1"], "Partial import fixture",
    "Restart sees the workspace that committed before the later failed store");
  await page.locator("#showMyData").click();
  await disclosure(page, ".advanced-backup-options");
  const picker = page.getByRole("combobox", { name: "Recovery copy", exact: true });
  await picker.waitFor({ state: "visible", timeout: 5000 });
  check((await picker.locator("option").allTextContents()).some(label => label.startsWith("Before merge")),
    "The interrupted merge retained its own identifiable recovery copy across restart");
  await picker.selectOption(recovery.id);
  const selectedRecovery = page.getByLabel("Backup JSON to import", { exact: true });
  equal(JSON.parse(await selectedRecovery.inputValue()), recovery.exported_user_data,
    "The recovery copy is selectable from My Data after restarting the view");
  equal((await workspace(page)).passage_writeup_drafts[id], replacementDraft,
    "Selecting a recovery copy leaves the active draft unchanged");
  await page.getByRole("button", { name: "Preview replacement" }).click();
  check((await page.locator(".import-status").innerText()).includes("1 write-up drafts"),
    "The selected recovery copy can be previewed before replacement");
  await page.locator(".import-actions").getByRole("button", { name: "Replace all local data" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Replace all local data" }).click();
  await page.waitForFunction(() => document.querySelector(".import-status.success"));
  equal((await workspace(page)).passage_writeup_drafts[id], originalDraft,
    "Importing the retained recovery payload through My Data restores the exact prior draft");
  await page.reload(); await ready(page); await resume(page, id); await quoteReady(page, 2);
  equal(await page.locator(bodySelector).inputValue(), latestBody, "Restored personal writing survives a real browser reload");
  equal(await quoteText(page, "Scripture above writing"), [await packaged("bsb", "john", 1, 1)],
    "Recovered above-writing Scripture resolves from the original exact edition");
  equal(await quoteText(page, "Scripture below writing"), [await packaged("bsb", "john", 1, 3)],
    "Recovered below-writing Scripture resolves from the original exact edition");
  check(!(await workspace(page)).passage_writeups?.[id], "Backup, replacement and recovery never implicitly Save the draft");
  await capture(page, "recovered-draft-and-scripture");
}

async function disabledMyData(context) {
  await context.addInitScript(() => { window.__BIBLEAPP_TEST_DISABLED_OPTIONAL_PROFILE__ = true; });
  let intercepted = 0;
  await context.route("**/src/platform/browser-platform.js*", async route => {
    const response = await route.fetch(), source = await response.text();
    const fixture = '["search", "commentary", "cross-references", "outlines"]';
    assert(source.includes(fixture), "Expected maintained disabled-feature fixture");
    intercepted++;
    await route.fulfill({ response, body: source.replace(fixture, '["my-data"]') });
  });
  const page = await context.newPage(); await load(page);
  check(intercepted > 0 && await page.locator("#showMyData").isHidden(), "The real My Data feature is disabled in this isolated fixture");
  const id = await startDraft(page); await page.locator(bodySelector).fill("Draft survives without the backup feature UI.");
  await confirmed(page, id, { body: "Draft survives without the backup feature UI." });
  await disclosure(page, ".passage-writeup-recovery");
  const explanation = await page.locator(".passage-writeup-recovery > .passage-writeup-note").innerText();
  check(!explanation.includes("use My Data"), "Draft help does not direct users to unavailable My Data");
  check(explanation.includes("plain text") && explanation.includes("not a complete data backup"),
    "Disabled-My-Data help still distinguishes text copy from a complete backup");
  await page.getByRole("button", { name: "Copy draft text", exact: true }).scrollIntoViewIfNeeded();
  await capture(page, "optional-tools-without-my-data");
  await page.reload(); await ready(page); await resume(page, id);
  equal(await page.locator(bodySelector).inputValue(), "Draft survives without the backup feature UI.", "Write-ups retains usable durable drafts while My Data is disabled");
  await save(page, id); await capture(page, "saved-without-my-data");
}

async function abortWorkspaceWrite(page, id, body, kind = "draft") {
  await page.evaluate(async ({ id, body, kind }) => {
    const original = IDBObjectStore.prototype.put;
    const gate = { aborted: false };
    const { BrowserUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
    const prototype = BrowserUserStorageAdapter.prototype, compare = prototype.compareAndWriteIndexedWorkspace;
    prototype.compareAndWriteIndexedWorkspace = async function(...args) {
      try { return await compare.apply(this, args); }
      catch (error) {
        if (gate.aborted) gate.adapterError = { name: error.name, message: error.message };
        throw error;
      } finally {
        if (gate.aborted) prototype.compareAndWriteIndexedWorkspace = compare;
      }
    };
    IDBObjectStore.prototype.put = function(record, ...args) {
      const value = record?.value;
      const matches = this.name === "user_stores" && record?.name === "workspace" &&
        (kind === "draft" ? value?.passage_writeup_drafts?.[id]?.body === body :
          value?.passage_writeups?.[id]?.body === body && !Object.hasOwn(value?.passage_writeup_drafts?.[id] || {}, "body"));
      const request = original.call(this, record, ...args);
      if (!gate.aborted && matches) {
        gate.aborted = true;
        IDBObjectStore.prototype.put = original;
        const transaction = this.transaction;
        request.addEventListener("error", () => {
          gate.requestError = request.error && { name: request.error.name, message: request.error.message };
        });
        transaction.addEventListener("abort", () => {
          gate.abortEvent = true;
          gate.transactionError = transaction.error && { name: transaction.error.name, message: transaction.error.message };
        });
        transaction.abort();
      }
      return request;
    };
    window.__writeupAbortedTransaction = gate;
  }, { id, body, kind });
}

async function observedStorageError(page) {
  await page.waitForFunction(() => window.__writeupAbortedTransaction?.abortEvent && window.__writeupAbortedTransaction?.adapterError?.message);
  const observed = await page.evaluate(() => window.__writeupAbortedTransaction);
  check(observed?.aborted && observed.abortEvent && observed.requestError?.name === "AbortError" && observed.adapterError?.message,
    "The real abort and propagated adapter error are observed: " + JSON.stringify(observed));
  (activeResult.storageFailures ||= []).push(observed);
  return observed.adapterError.message;
}

async function healthyRecoveryControls(page, { hasSaved = false, mode = "pointer" } = {}) {
  const tools = page.locator(".passage-writeup-recovery");
  equal(await tools.locator(":scope > summary").innerText(), "Draft tools (optional)", "Healthy tools have the optional label");
  check(!(await tools.evaluate(node => node.open)), "Healthy draft tools start collapsed");
  await tools.locator(":scope > summary").scrollIntoViewIfNeeded();
  await capture(page, hasSaved ? "healthy-saved-base-collapsed" : "healthy-new-collapsed");
  await disclosure(page, ".passage-writeup-recovery", mode);
  check(await page.getByRole("button", { name: "Copy draft text", exact: true }).isVisible(), "Healthy draft copy is available after expansion");
  equal(await page.getByRole("button", { name: "View Saved version", exact: true }).isVisible(), hasSaved,
    "The Saved viewer is available exactly when this editor has a Saved base");
  const hidden = await tools.locator("button[hidden]").evaluateAll(nodes => nodes.map(node => ({
    text: node.textContent, display: getComputedStyle(node).display, rects: node.getClientRects().length,
  })));
  equal(hidden.length, hasSaved ? 2 : 3, "Only irrelevant Saved and emergency controls carry hidden state");
  check(hidden.every(node => node.display === "none" && node.rects === 0), "Hidden controls have no rendered box despite global button styling");
  const copy = page.getByRole("button", { name: "Copy draft text", exact: true });
  await copy.focus();
  await page.keyboard.press("Tab");
  check(!(await page.evaluate(() => document.activeElement?.hidden)), "Keyboard traversal does not enter hidden recovery actions");
  await copy.scrollIntoViewIfNeeded();
  await capture(page, hasSaved ? "healthy-saved-base-expanded" : "healthy-new-expanded");
}

async function failedRecoveryControls(page, mode = "pointer") {
  await page.waitForFunction(() => document.querySelector('.passage-writeups-view')?.dataset.draftStatus === "error");
  check(await page.evaluate(() => window.__writeupAbortedTransaction?.aborted), "Failure fixture aborted a real matching workspace transaction");
  equal(await page.locator(".passage-writeup-recovery > summary").innerText(), "Draft needs attention", "Failed persistence changes the contextual summary");
  const message = await observedStorageError(page);
  equal(await page.locator(".passage-writeup-persistence").innerText(),
    "Draft persistence not confirmed. Your writing remains here. " + message, "The actual propagated storage failure is communicated exactly");
  await disclosure(page, ".passage-writeup-recovery", mode);
  for (const name of ["Copy draft text", "Retry saving draft", "Discard unconfirmed edits…"]) {
    const control = page.getByRole("button", { name, exact: true });
    check(await control.isVisible() && await control.isEnabled(), "Failed persistence makes " + name + " available");
  }
}

async function contextualRecovery(context) {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page);
  await page.locator(bodySelector).fill(plainBody); await confirmed(page, id, { body: plainBody });
  await healthyRecoveryControls(page);
  await context.grantPermissions(["clipboard-read", "clipboard-write"], { origin: url });
  await page.evaluate(() => { delete navigator.clipboard; });
  await page.getByRole("button", { name: "Copy draft text", exact: true }).click();
  await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent === "Draft text copied for safekeeping.");
  const copied = await page.evaluate(() => navigator.clipboard.readText());
  check(copied.includes(plainBody) && copied.includes("not a Saved note"), "Native clipboard readback contains the exact draft and its authority label");
  check(await page.getByLabel("Local draft recovery text", { exact: true }).isHidden(), "Successful clipboard copy does not open manual fallback");
  const saved = await save(page, id);
  const kept = plainBody + " Previously confirmed draft.";
  await page.locator(bodySelector).fill(kept); await confirmed(page, id, { body: kept });
  await healthyRecoveryControls(page, { hasSaved: true });
  await page.getByRole("button", { name: "View Saved version", exact: true }).click();
  equal(await page.locator(".passage-writeup-comparison-text").innerText(), saved.body, "Saved viewer shows the separate in-window Saved body");
  check((await page.locator(".passage-writeup-comparison").innerText()).includes("not a live comparison with another tab"), "Saved viewer explicitly disclaims live cross-tab comparison");
  // fill() first selects the old body. Settle that real caret write before
  // taking the authority baseline or installing the failed-input fixture.
  await page.locator(bodySelector).focus();
  await page.locator(bodySelector).press("ControlOrMeta+a");
  const preparedSelection = await caret(page);
  check(preparedSelection.start === 0 && preparedSelection.end === kept.length,
    "Failed-input setup has already selected the complete confirmed body");
  await confirmed(page, id, { body: kept, selection: preparedSelection });
  const authoritative = await workspace(page), local = kept + " Unconfirmed editor words.";
  await abortWorkspaceWrite(page, id, local);
  await page.locator(bodySelector).fill(local);
  await page.waitForFunction(() => document.querySelector('.passage-writeups-view')?.dataset.draftStatus === "error");
  check(await page.locator(bodySelector).evaluate(node => node === document.activeElement), "Asynchronous persistence failure does not steal writer focus");
  equal(await page.locator(bodySelector).inputValue(), local, "Failed draft persistence keeps every editor word");
  const selection = await caret(page);
  await failedRecoveryControls(page);
  equal(await workspace(page), authoritative, "Aborted draft storage preserves the complete authoritative Draft and Saved records");
  await page.evaluate(() => Object.defineProperty(navigator, "clipboard", { configurable: true,
    value: { writeText: async () => { throw new Error("Synthetic clipboard unavailable"); } } }));
  await page.getByRole("button", { name: "Copy draft text", exact: true }).click();
  const manual = page.getByLabel("Local draft recovery text", { exact: true }); await manual.waitFor();
  check((await manual.inputValue()).includes(local) && await manual.evaluate(node => node.readOnly && node.selectionStart === 0 && node.selectionEnd === node.value.length),
    "Failed clipboard access leaves exact unconfirmed words in selected read-only fallback");
  await page.getByRole("button", { name: "Retry saving draft", exact: true }).click();
  await page.getByRole("button", { name: "Retry saving draft", exact: true }).waitFor();
  equal(await workspace(page), authoritative, "Retry respects the existing failed-authority latch and cannot overwrite stored records");
  equal(await caret(page), selection, "Failed retry preserves the writer caret");
  equal(await page.locator(bodySelector).inputValue(), local, "Failed retry preserves editor content");
  await page.getByRole("button", { name: "Retry saving draft", exact: true }).scrollIntoViewIfNeeded();
  await capture(page, "failed-expanded-manual-copy");
  for (const accept of [false, true]) {
    const prompt = page.waitForEvent("dialog"), clicked = page.getByRole("button", { name: "Discard unconfirmed edits…", exact: true }).click();
    const dialog = await prompt;
    equal(dialog.message(), "Discard only changes that were not confirmed in draft storage? Your previously stored Draft and Saved note remain unchanged.", "Emergency discard requires an explicit preservation-aware confirmation");
    await (accept ? dialog.accept() : dialog.dismiss()); await clicked;
    if (accept) await page.locator('.passage-writeups-view[data-writeup-mode="list"]').waitFor();
    else equal(await page.locator(bodySelector).inputValue(), local, "Canceling emergency discard retains unconfirmed text");
    equal(await workspace(page), authoritative, "Emergency discard decision preserves all persisted authority");
  }
  await page.reload(); await ready(page); await resume(page, id);
  equal(await page.locator(bodySelector).inputValue(), kept, "Reload recovers the confirmed Draft after only unconfirmed edits were discarded");
  equal((await workspace(page)).passage_writeups[id], saved, "Emergency recovery does not change the Saved record");

  const fresh = await context.newPage(); await load(fresh);
  const freshId = await startDraft(fresh), freshBody = "Synthetic explicit Save failure retains this original draft.";
  await fresh.locator(bodySelector).fill(freshBody);
  const saveSelection = await writingSelection(fresh); await confirmed(fresh, freshId, { body: freshBody, selection: saveSelection });
  const beforeSave = await workspace(fresh);
  await abortWorkspaceWrite(fresh, freshId, freshBody, "saved");
  await fresh.locator('.passage-writeup-form button[type="submit"]').click();
  await fresh.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.startsWith("Save not confirmed"));
  check(await fresh.evaluate(() => window.__writeupAbortedTransaction?.aborted), "Explicit Save fixture aborts the real Saved commit transaction");
  equal(await workspace(fresh), beforeSave, "Failed explicit Save leaves the complete authoritative workspace unchanged");
  equal(await fresh.locator(".passage-writeup-recovery > summary").innerText(), "Draft needs attention", "Failed explicit Save gets an attention state without a Saved base");
  equal(await fresh.locator(editorSelector).getAttribute("data-writeup-state"), "draft", "Failed explicit Save never claims Saved state");
  const saveError = await observedStorageError(fresh);
  equal(await fresh.locator(".passage-writeup-status").innerText(), "Save not confirmed. Your draft is retained. " + saveError,
    "Failed explicit Save reports the exact propagated error");
  for (const name of ["View Saved version", "Retry saving draft", "Discard unconfirmed edits…"]) {
    check(await fresh.getByRole("button", { name, exact: true }).isHidden(), "A Saved commit failure alone does not expose " + name);
  }
  equal(await fresh.locator(bodySelector).inputValue(), freshBody, "Failed explicit Save retains original editor text");
  equal(await caret(fresh), saveSelection, "Failed explicit Save preserves editor selection");
  await fresh.locator(bodySelector).focus();
  await fresh.locator('#studyDestinationButtons [data-study-destination="study-sets"]').click();
  await fresh.locator("#detailBack").click(); await fresh.locator(bodySelector).waitFor();
  equal(await fresh.locator(bodySelector).inputValue(), freshBody, "Study history retains the failed-Save editor");
  equal(await caret(fresh), saveSelection, "Study history retains the failed-Save caret");
  check(await fresh.locator(bodySelector).evaluate(node => node === document.activeElement), "Study return restores failed-Save writer focus");
  await capture(fresh, "failed-save-retained-writer");
}



async function crossrefUnavailable(context, failTransient = false) {
  if (!failTransient) {
    // The maintained isolated disabled-optional-feature profile disables
    // Cross References, not Write-ups or the ordinary passage chooser.
    await context.addInitScript(() => { window.__BIBLEAPP_TEST_DISABLED_OPTIONAL_PROFILE__ = true; });
  }
  let transientAborts = 0;
  if (failTransient) {
    await context.route("**/crossrefs/john.json*", async route => {
      if (transientAborts++ === 0) await route.abort("failed");
      else await route.continue();
    });
  }
  const page = await context.newPage();
  await load(page);
  const id = await startDraft(page);
  const before = await confirmed(page, id);
  const section = page.locator(".passage-writeup-crossrefs");
  if (failTransient) {
    await page.waitForFunction(() =>
      document.querySelector(".passage-writeup-crossrefs")?.dataset.loadState === "unavailable");
    check(transientAborts >= 1, "A real cross-reference shard request failed in the isolated fixture");
    check((await section.locator(":scope > .passage-writeup-note").innerText()).includes("could not be loaded"),
      "Transient unavailable-state copy identifies a failed load");
    const retry = section.getByRole("button", { name: "Retry cross references" });
    check(await retry.isVisible() && await retry.isEnabled(),
      "A retryable cross-reference load error has a visible Retry action");
    await retry.click();
    await page.waitForFunction(() =>
      document.querySelector(".passage-writeup-crossrefs")?.dataset.loadState === "ready");
    check(await section.locator(".passage-writeup-crossref-card").count() > 0,
      "Retry reuses the original cross-reference data authority");
  } else {
    await page.waitForFunction(() =>
      document.querySelector(".passage-writeup-crossrefs > .passage-writeup-note")
        ?.textContent.includes("not available in this profile"));
    check(await section.locator(".passage-writeup-crossref-card").count() === 0,
      "A disabled capability never renders stale or speculative suggestions");
    check(await section.getByRole("button", { name: "Retry cross references" }).isHidden(),
      "A permanently disabled feature does not advertise a meaningless Retry");
  }
  const after = await confirmed(page, id);
  equal(after.references, before.references, "Loading and retrying suggestions never alter authoritative Draft references");
  await choices(page, { edition: "bsb", book: "romans", chapter: "8", first: "28" });
  check(await page.locator(".passage-writeup-choice-preview").evaluate(node => node.dataset.status === "ready"),
    "The secondary source-preview picker remains available independently of Cross References");
  equal((await workspace(page)).passage_writeup_drafts?.[id]?.references, before.references,
    "Previewing another passage never mutates authoritative references");
  await capture(page, failTransient ? "crossrefs-retried" : "crossrefs-disabled");
}

async function crossrefDiscovery(context, mode = "pointer") {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page, { mode });
  const authored = "Synthetic, source-verified nested cross-reference study.";
  await page.locator(bodySelector).fill(authored);
  const selection = await writingSelection(page);
  const prior = await confirmed(page, id, { body: authored, selection });
  const parentId = prior.references[0]?.target.target_id;
  check(Boolean(parentId), "An explicitly selected Reader source verse is attached");
  const crossrefs = page.locator(".passage-writeup-crossrefs");
  const chooser = page.locator(".passage-writeup-chooser");
  check(await crossrefs.evaluate(node => node.open) &&
    !(await chooser.evaluate(node => node.open)), "Cross References is primary; fallback picker starts collapsed");
  await page.waitForFunction(() =>
    document.querySelector(".passage-writeup-crossrefs")?.dataset.loadState === "ready");
  check(await crossrefs.locator(".passage-writeup-crossref-list").evaluate(node => {
    const style = getComputedStyle(node);
    return style.overflowY === "auto" && style.maxHeight !== "none";
  }), "Cross-reference suggestions are scrollable and bounded");

  await page.waitForFunction(() => [...document.querySelectorAll(".passage-writeup-crossref-card")]
    .filter(card => card.querySelector(".passage-writeup-crossref-preview p") &&
      !card.querySelector(".passage-writeup-crossref-pick")?.disabled).length >= 2);
  const candidates = [];
  const cards = crossrefs.locator(".passage-writeup-crossref-card");
  for (let index = 0; index < await cards.count() && candidates.length < 2; index += 1) {
    const card = cards.nth(index), key = await card.getAttribute("data-target-id");
    if (prior.references.some(row => row.target.target_id === key) ||
        !(await card.locator(".passage-writeup-crossref-preview p").count()) ||
        await card.locator(".passage-writeup-crossref-pick").isDisabled()) continue;
    candidates.push({ card, key,
      preview: await card.locator(".passage-writeup-crossref-preview p").allInnerTexts() });
  }
  check(candidates.length === 2, "Two complete unattached cross-reference suggestions exist");
  const [first, second] = candidates;
  check(first.preview.length > 0 && first.preview.every(text => /^\d+:\d+\s+\S/u.test(text)),
    "Actual verse text is readable before any attachment");
  const originalUrl = page.url();
  await capture(page, "nested-before-add");

  await activate(first.card.locator(".passage-writeup-crossref-pick"), mode);
  await persisted(page, state => {
    const draft = state.passage_writeup_drafts?.[id];
    return draft?.cross_reference_links?.some(link =>
      link.anchor_target_id === parentId && link.child_target_id === first.key) &&
      !draft?.scripture_blocks?.some(block => block.target_id === first.key);
  }, "First child persists beneath the selected source, never in Above/Below queues");
  await activate(second.card.locator(".passage-writeup-crossref-pick"), mode);
  let snapshot = await persisted(page, state => {
    const links = state.passage_writeup_drafts?.[id]?.cross_reference_links || [];
    return links.length === 2 && links[0].anchor_target_id === parentId &&
      links[0].child_target_id === first.key && links[1].anchor_target_id === parentId &&
      links[1].child_target_id === second.key;
  }, "Two children persist in their own order under one source");
  check(snapshot.passage_writeup_drafts[id].scripture_blocks.length === 0,
    "Linked children do not become standalone quotations");

  const group = page.locator(".passage-writeup-linked-crossrefs").first();
  check(await group.evaluate(node => node.open) &&
    (await group.locator(".passage-writeup-linked-child").count()) === 2,
    "The two children appear in an expandable list beneath their parent");
  const childAction = (key,action) => page.locator(".passage-writeup-linked-child")
    .filter({has:page.locator(".passage-writeup-linked-label")}).filter({
      has:page.locator("[data-queue-target-id]").filter({hasText:action})
    });
  const secondChild = group.locator('.passage-writeup-linked-child[data-target-id="' + second.key + '"]');
  await activate(secondChild.locator('[data-queue-action="up"]'), mode);
  await persisted(page, state => state.passage_writeup_drafts?.[id]
    ?.cross_reference_links?.[0]?.child_target_id === second.key,
  "Moving one child earlier affects only its sibling order");
  const firstChild = group.locator('.passage-writeup-linked-child[data-target-id="' + first.key + '"]');
  await activate(firstChild.locator('[data-queue-action="remove"]'), mode);
  snapshot = await persisted(page, state => {
    const note = state.passage_writeup_drafts?.[id];
    return note?.cross_reference_links?.length === 1 &&
      note.cross_reference_links[0].anchor_target_id === parentId &&
      note.cross_reference_links[0].child_target_id === second.key &&
      !note.references.some(row => row.target.target_id === first.key);
  }, "Small x removes one child while retaining its parent and other siblings");
  equal(snapshot.passage_writeup_drafts[id].body, authored,
    "Cross-reference actions preserve personal interpretation");
  equal(await caret(page), selection, "Cross-reference controls preserve writer selection");
  equal(page.url(), originalUrl, "Cross-reference selection never navigates the Reader");
  await capture(page, "nested-reordered-and-removed");

  if (mode === "touch") {
    const blockedByDrawer = await page.locator('.verse-row[data-verse="3"]').evaluate(row => {
      const bounds = row.getBoundingClientRect();
      const x = Math.max(0, Math.min(innerWidth - 1, bounds.left + bounds.width / 2));
      const y = Math.max(0, Math.min(innerHeight - 1, bounds.top + bounds.height / 2));
      const hit = document.elementFromPoint(x, y);
      return Boolean(hit && !row.contains(hit) && hit.closest("#detailPane"));
    });
    check(blockedByDrawer, "Full-screen mobile Study drawer prevents hidden Reader taps");
  } else {
    if (mode === "keyboard") {
      await activate(page.locator('.verse-row[data-verse="3"] .writeup-verse-toggle'), mode);
      check(await page.evaluate(() => matchMedia("(forced-colors: active)").matches),
        "Keyboard Reader-source selection is tested under forced colors");
    } else {
      await activate(page.locator('.verse-row[data-verse="3"]'), mode);
    }
    await page.waitForFunction(() => document.querySelector(".passage-writeup-crossrefs > summary")
      ?.textContent.includes("John 1:3 [BSB]"));
    await page.waitForFunction(() =>
      document.querySelector(".passage-writeup-crossrefs")?.dataset.loadState === "ready");
    const afterSwitch = await confirmed(page, id);
    const source = afterSwitch.references.find(row =>
      row.target.reference.book_id === "john" &&
      row.target.reference.verse_start === 3);
    check(Boolean(source) && source.target.target_id !== parentId,
      "Reader-row selection explicitly changes the new cross-reference parent");
    check(afterSwitch.cross_reference_links?.[0]?.anchor_target_id === parentId,
      "Earlier nested links remain attached to their original source after switching");
  }

  await choices(page, { edition: "bsb", book: "romans", chapter: "8", first: "28", last: "30" }, mode);
  const alternative = chooser.locator(".passage-writeup-choice-preview");
  check(await alternative.evaluate(node => node.dataset.status === "ready"),
    "Alternate passage selection offers a source-text preview without adding");
  const previewText = await alternative.innerText();
  check(previewText.includes("Romans 8:28–30 [BSB]") &&
    previewText.includes("28 ") && previewText.includes("29 ") && previewText.includes("30 "),
    "Selected-edition range text appears before Add passage");
  const beforePreview = await workspace(page);
  await capture(page, "alternate-picker-preview");
  equal(await workspace(page), beforePreview, "Alternative preview leaves Draft storage unchanged");
  const saved = await save(page, id, mode);
  check(saved.cross_reference_links?.length === 1 &&
    saved.cross_reference_links[0].child_target_id === second.key,
    "Explicit Save persists the remaining nested source-child relationship");
  check(saved.body === authored, "Explicit Save preserves authored prose");
}
async function presentation(context, mode) {
  const page = await context.newPage(); await load(page);
  const id = await startDraft(page, { mode });
  await page.locator(bodySelector).fill("Synthetic accessible draft.");
  const selection = await writingSelection(page);
  await placePassage(page, "John 1:1 [BSB]", "above", mode);
  await quoteReady(page, 1); await confirmed(page, id);
  equal(await caret(page), selection, "Accessible inline insertion preserves writer selection");
  if (mode === "keyboard") {
    check(await page.getByRole("button", { name: "Move John 1:1 [BSB] below writing", exact: true })
      .evaluate(node => node === document.activeElement), "Keyboard placement retains a useful action on the moved quotation");
  } else {
    check(await page.locator(bodySelector).evaluate(node => node === document.activeElement), "Touch inline insertion restores writing focus");
  }
  const geometry = await page.locator(".passage-writeup-queue-button, .passage-writeup-actions button").evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect(); return { width: rect.width, height: rect.height };
  }));
  check(geometry.every(rect => rect.height >= 44 && rect.width >= 44), "New placement and lifecycle actions retain practical touch targets");
  check(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth <= 2), "Draft and Scripture presentation remain within the viewport");
  if (mode === "keyboard") check(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), "Forced-color rendering is active for this scenario");
  await capture(page, "inline-and-focus");
  await healthyRecoveryControls(page, { mode });
  await activate(page.locator('.passage-writeup-form button[type="submit"]'), mode);
  await page.waitForFunction(() => document.querySelector('.passage-writeups-view')?.dataset.writeupState === "saved");
  equal((await workspace(page)).passage_writeups[id].body, "Synthetic accessible draft.", "Touch/keyboard explicit Save commits the displayed authored prose");
  const before = await workspace(page), failedBody = "Synthetic accessible draft. Unconfirmed local words.";
  await abortWorkspaceWrite(page, id, failedBody);
  await page.locator(bodySelector).fill(failedBody);
  await failedRecoveryControls(page, mode);
  equal(await workspace(page), before, "Accessible recovery controls do not alter persisted authority");
  const recoveryTargets = await page.locator(".passage-writeup-recovery > button:not([hidden])").evaluateAll(nodes => nodes.map(node => {
    const rect = node.getBoundingClientRect(); return { width: rect.width, height: rect.height };
  }));
  check(recoveryTargets.every(rect => rect.width >= 44 && rect.height >= 44), "Visible contextual recovery actions keep practical touch targets");
  const retry = page.getByRole("button", { name: "Retry saving draft", exact: true });
  await retry.focus();
  await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
  check(await retry.evaluate(node => node.matches(":focus-visible") && getComputedStyle(node).outlineStyle !== "none"), "Contextual retry has visible keyboard focus in this presentation");
  await retry.scrollIntoViewIfNeeded();
  await capture(page, "contextual-error-and-focus");
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.browserVersion = browser.version();
  for (const name of names.filter(name => selected === "all" || name === selected)) {
    activeResult = { name, status: "RUNNING", checks: [], pageErrors: [] };
    report.results.push(activeResult);
    console.log(JSON.stringify({ scenario: name, status: "RUNNING", sourceSha }));
    const settings = ["touch-dark", "queue-touch", "picker-touch", "crossref-touch"].includes(name) ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" }
      : ["forced-colors", "queue-keyboard", "picker-keyboard", "crossref-keyboard"].includes(name) ? { viewport: { width: 820, height: 900 }, forcedColors: "active", reducedMotion: "reduce", colorScheme: "light" } : {};
    const context = await newContext(settings);
    try {
      if (name === "durability") await durability(context);
      if (name === "inline") await inline(context);
      if (name === "authority") await authority(context);
      if (name === "source-failure") await sourceFailure(context);
      if (name === "boundaries") await boundaries(context);
      if (name === "backup-recovery") await backupRecovery(context);
      if (name === "disabled-my-data") await disabledMyData(context);
      if (name === "touch-dark") await presentation(context, "touch");
      if (name === "forced-colors") await presentation(context, "keyboard");
      if (name === "ordered-queues") await orderedQueues(context);
      if (name === "queue-keyboard") await orderedQueues(context, "keyboard");
      if (name === "queue-touch") await orderedQueues(context, "touch");
      if (name === "compact-picker") await compactPicker(context);
      if (name === "picker-touch") await compactPicker(context, "touch");
      if (name === "picker-keyboard") await compactPicker(context, "keyboard");
      if (name === "picker-interruption") await pickerInterruption(context);
      if (name === "contextual-recovery") await contextualRecovery(context);
      if (name === "crossref-discovery") await crossrefDiscovery(context);
      if (name === "crossref-touch") await crossrefDiscovery(context, "touch");
      if (name === "crossref-keyboard") await crossrefDiscovery(context, "keyboard");
      if (name === "crossref-unavailable") await crossrefUnavailable(context);
      if (name === "crossref-retry") await crossrefUnavailable(context, true);
      equal(activeResult.pageErrors, [], "Scenario has no unhandled application errors");
      activeResult.status = "PASS";
      console.log(JSON.stringify({ scenario: name, status: "PASS", assertions: activeResult.checks.length }));
    } catch (error) {
      activeResult.status = "FAIL"; activeResult.error = error.stack || String(error);
      report.firstFailure = { scenario: name, message: error.message };
      for (const [index, page] of context.pages().entries()) {
        await capture(page, "failure-" + index).catch(() => {});
      }
      throw error;
    } finally { await context.close(); }
  }
  report.status = "PASS";
} catch (error) {
  report.status = "FAIL"; report.error = error.stack || String(error); process.exitCode = 1;
} finally {
  if (browser) await browser.close();
  await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(evidence, "drafts-edge-" + selected + "-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
