#!/usr/bin/env node
// #181 follow-up: focused real Edge checks, synthetic isolated profiles only.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const args = process.argv.slice(2);
const names = ["stable-pointer", "lab-pointer", "keyboard-colors", "touch-dark", "mobile-isolation", "boundaries", "source-lifetime"];
assert(args.length <= 1 && (!args.length || args[0].startsWith("--scenario=")), "Use only --scenario=<name>.");
const selected = args[0]?.slice("--scenario=".length) || "all";
assert(selected === "all" || names.includes(selected), "Unknown selection scenario.");
const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
assert(executablePath, "Microsoft Edge is required.");
const evidence = process.env.BIBLE_WRITEUPS_SCREENSHOT_DIR ? path.resolve(process.env.BIBLE_WRITEUPS_SCREENSHOT_DIR)
  : await mkdtemp(path.join(tmpdir(), "bible-writeup-selection-"));
const relativeEvidence = path.relative(repo, evidence);
assert(relativeEvidence.startsWith("..") || path.isAbsolute(relativeEvidence), "Evidence must stay outside source.");
await mkdir(evidence, { recursive: true });
const git = args => execFileSync("git", args, { cwd: repo, encoding: "utf8", windowsHide: true }).trim();
const report = { kind: "writeup-reader-selection-edge", sourceSha: git(["rev-parse", "HEAD"]),
  workingTreeDirty: Boolean(git(["status", "--porcelain"])), status: "RUNNING", scenario: selected, results: [], evidence,
  limits: { ownerVisualAcceptance: "NOT RUN", native: "NOT RUN; prior unchanged qualification credited", screenReaderSpeech: "NOT RUN", release: "NOT RUN",
    narrowTouch: "390px uses the existing full-screen Study drawer; row interaction is checked in the 820px touch split view. Hidden Study does not capture Reader rows." } };
const { server, url } = await startStaticAppServer({ port: 0 });
report.url = url;
let browser, result;
const editor = '.passage-writeups-view[data-writeup-mode="editor"]';
const body = '.passage-writeup-form textarea[name="body"]';
const row = verse => `.verse-row[data-verse="${verse}"]`;
const toggle = verse => row(verse) + " .writeup-verse-toggle[role=checkbox]";
const prose = "Synthetic personal interpretation retains its own exact wording.";
function check(condition, message) { assert(condition, message); result.checks.push(message); }
function equal(actual, expected, message) { assert.deepEqual(actual, expected, message); result.checks.push(message); }
async function capture(page, suffix) { await page.screenshot({ path: path.join(evidence, result.name + "-" + suffix + ".png") }); }
async function activate(locator, mode = "pointer", key = "Enter") {
  await locator.scrollIntoViewIfNeeded();
  if (mode === "keyboard") { await locator.focus(); await locator.press(key); }
  else if (mode === "touch") await locator.tap();
  else await locator.click();
}
async function ready(page, title = "Psalms 23") {
  await page.waitForFunction(title => document.querySelector("#chapterTitle")?.textContent.includes(title) &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") && document.querySelector(".verse-row .verse-number"), title);
}
async function load(page, profile = "stable", route = "psalms/23/2") {
  await page.goto(`${url}/?profile=${profile}#/read/bsb/${route}`); await ready(page, route.startsWith("psalms/23") ? "Psalms 23" : "Psalms 119");
  check(page.url().startsWith(url) && /Bible/i.test(await page.title()), "Page identity matches the isolated Bible Reader server");
  check((await page.locator(".verse-row").count()) > 0, "Reader renders meaningful nonblank content");
  equal(await page.locator("vite-error-overlay, webpack-dev-server-client-overlay").count(), 0, "No framework error overlay appears");
}
async function workspace(page) {
  return page.evaluate(() => new Promise((resolve, reject) => {
    const request = indexedDB.open(document.documentElement.dataset.userStorageDatabase, 2);
    request.onerror = () => reject(request.error);
    request.onsuccess = () => {
      const db = request.result, read = db.transaction("user_stores").objectStore("user_stores").get("workspace");
      read.onsuccess = () => { db.close(); resolve(read.result?.value || {}); };
      read.onerror = () => { db.close(); reject(read.error); };
    };
  }));
}
async function confirmed(page, id, expected = {}) {
  await page.waitForFunction(() => {
    const node = document.querySelector('.passage-writeups-view[data-writeup-mode="editor"]');
    if (node?.dataset.draftStatus === "error") throw new Error(node.querySelector(".passage-writeup-persistence")?.textContent);
    return node?.dataset.draftStatus === "persisted" && node.querySelector("form")?.getAttribute("aria-busy") !== "true";
  });
  for (let attempt = 0; attempt < 160; attempt++) {
    const draft = (await workspace(page)).passage_writeup_drafts?.[id];
    if (draft && Object.entries(expected).every(([key, value]) => JSON.stringify(draft[key]) === JSON.stringify(value))) return draft;
    await page.waitForTimeout(25);
  }
  assert.fail("Expected authoritative draft did not settle: " + JSON.stringify(expected));
}
async function refs(page, id, verses) {
  await page.waitForFunction(verses => {
    const controls = [...document.querySelectorAll('.writeup-verse-toggle[role=checkbox][aria-checked=true]')];
    return JSON.stringify(controls.map(node => Number(node.closest('.verse-row').dataset.verse)).sort((a,b) => a-b)) === JSON.stringify(verses);
  }, [...verses].sort((a,b) => a-b));
  const draft = await confirmed(page, id);
  equal(draft.references.map(item => item.target.reference.verse_start).sort((a,b) => a-b), [...verses].sort((a,b) => a-b), "Checked rows equal exact persisted noncontiguous references: " + verses.join(","));
  check(draft.references.every(item => item.target.edition_id === "bsb" && item.target.reference.book_id === "psalms" && item.target.reference.chapter === 23 && item.target.reference.verse_start === item.target.reference.verse_end), "Every row addition retains one exact current-edition canonical verse");
  return draft;
}
async function list(page, mode = "pointer") {
  await activate(page.locator("#showWriteups"), mode);
  if (await page.locator(editor).count()) await activate(page.getByRole("button", { name: "Back to saved write-ups", exact: true }), mode);
  await page.locator('.passage-writeups-view[data-writeup-mode="list"]').waitFor();
}
async function newDraft(page, mode = "pointer") {
  await list(page, mode); await activate(page.getByRole("button", { name: "New write-up", exact: true }), mode);
  await page.locator(editor).waitFor();
  await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 1 && document.querySelector('.passage-writeup-form')?.getAttribute("aria-busy") !== "true");
  const id = await page.locator(editor).getAttribute("data-writeup-id");
  await confirmed(page, id);
  await page.locator(body).fill(prose);
  await page.locator(body).press("Home");
  await page.locator(body).press("ArrowRight");
  await page.locator(body).press("Shift+ArrowRight");
  await page.locator(body).press("Shift+ArrowRight");
  await page.evaluate(selector => { window.__writeupSelectionBody = document.querySelector(selector); }, body);
  await confirmed(page, id, { body: prose });
  return id;
}
async function resume(page, id, mode = "pointer") {
  await list(page, mode);
  await activate(page.locator(`.passage-writeup-draft-open[data-writeup-id="${id}"]`), mode);
  await page.locator(editor).waitFor();
  equal(await page.locator(editor).getAttribute("data-writeup-id"), id, "Resume keeps the exact draft identity");
}
async function caret(page) { return page.locator(body).evaluate(node => ({ start: node.selectionStart, end: node.selectionEnd, direction: node.selectionDirection })); }
async function intact(page, selectedCaret, focus = true) {
  equal(await page.locator(body).inputValue(), prose, "Row selection preserves all personal prose");
  equal(await caret(page), selectedCaret, "Row selection preserves the writer caret and selected text");
  check(await page.evaluate(selector => document.querySelector(selector) === window.__writeupSelectionBody, body), "Row interaction retains the same editor DOM node");
  if (focus) check(await page.locator(body).evaluate(node => document.activeElement === node), "Pointer row interaction returns focus to the writer");
}
async function noMode(page, label) {
  await page.waitForFunction(() => !document.querySelector('.writeup-verse-toggle, .verse-row.writeup-verse-selectable, .verse-row.writeup-verse-selected'));
  check(true, label + " removes temporary checkbox, selected and selectable state");
}
async function help(page, mode) {
  const helpButton = page.getByRole("button", { name: /^Help:/ }).first();
  const style = await helpButton.evaluate(node => { const r = node.getBoundingClientRect(), s = getComputedStyle(node); return {
    width: r.width, height: r.height, radius: s.borderTopLeftRadius, border: s.borderTopWidth, label: node.getAttribute("aria-label") }; });
  check(style.width >= 44 && style.height >= 44 && Math.abs(style.width - style.height) < 1, "Help has a square 44px-or-larger hit target for its circle");
  check(style.radius === "50%" || parseFloat(style.radius) >= style.width / 2, "Help's computed shape is circular");
  equal(parseFloat(style.border), 0, "Help has no inherited cyan square border");
  check(Boolean(style.label), "Help retains a concise accessible label");
  await helpButton.focus(); await page.keyboard.press("Tab"); await page.keyboard.press("Shift+Tab");
  const focused = await helpButton.evaluate(node => ({ focused: node === document.activeElement, visible: node.matches(":focus-visible"), outline: getComputedStyle(node).outlineStyle, width: getComputedStyle(node).outlineWidth }));
  check(focused.focused && focused.visible && focused.outline !== "none" && parseFloat(focused.width) >= 2, "Help keyboard focus remains visibly outlined");
  await capture(page, "help-focus");
  await activate(helpButton, mode);
  await page.locator("#readerContextHelp").waitFor({ state: "visible" });
  check((await page.locator("#readerContextHelp").innerText()).length > 20, "Circular Help still opens contextual content");
  await page.keyboard.press("Escape");
}

async function journey(context, { profile = "stable", mode = "pointer" } = {}) {
  const page = await context.newPage(); await load(page, profile); await help(page, mode);
  const id = await newDraft(page, mode), selectedCaret = await caret(page);
  await refs(page, id, [2]);
  if (mode === "pointer") {
    const before = await confirmed(page, id);
    const word = page.locator(row(1) + " .strong-token").first();
    const bounds = await word.boundingBox();
    await page.mouse.move(bounds.x + 2, bounds.y + bounds.height / 2);
    await page.mouse.down();
    await page.mouse.move(bounds.x + bounds.width - 2, bounds.y + bounds.height / 2, { steps: 8 });
    await page.mouse.up();
    check(await page.evaluate(() => Boolean(String(window.getSelection()).trim())), "Dragging Reader text still creates a native text selection");
    equal(await confirmed(page, id), before, "Dragging selected text does not toggle or revise the draft");
    equal(await page.locator("#detailPane").getAttribute("data-displayed-view"), "writeups", "Selecting text does not replace the writer");
    await page.evaluate(() => window.getSelection().removeAllRanges());
  }
  const action = verse => mode === "keyboard" ? page.locator(toggle(verse)) : page.locator(row(verse) + " .verse-body");
  await activate(action(3), mode); await refs(page, id, [2,3]); await intact(page, selectedCaret, mode !== "keyboard");
  await activate(action(2), mode, "Space"); await refs(page, id, [3]); await intact(page, selectedCaret, mode !== "keyboard");
  await activate(action(2), mode); await refs(page, id, [2,3]);
  await activate(action(5), mode); await refs(page, id, [2,3,5]);
  await activate(action(5), mode); await refs(page, id, [2,3]);
  await activate(action(5), mode); await refs(page, id, [2,3,5]);
  await intact(page, selectedCaret, mode !== "keyboard");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "Reader selection and writer do not introduce horizontal clipping");
  const geometry = await page.locator(toggle(2)).evaluate(node => { const r = node.getBoundingClientRect(); return { width: r.width, height: r.height }; });
  check(geometry.width >= 44 && geometry.height >= 44, "Transient checkbox has a practical 44px touch target");
  if (mode === "keyboard") {
    check(await page.evaluate(() => matchMedia("(forced-colors: active)").matches), "Forced-colors rendering is active");
    equal(await page.locator(toggle(2) + " .writeup-verse-check").textContent(), "✓", "Checked state includes a visible non-color marker");
    equal(await page.locator(toggle(1) + " .writeup-verse-check").textContent(), "", "Forced colors cannot reveal a checkmark on an unchecked row");
  }
  const strong = page.locator(row(3) + " .strong-token").first();
  await strong.waitFor();
  if (mode === "pointer") await strong.hover();
  equal(await page.locator("#detailPane").getAttribute("data-displayed-view"), "writeups", "Strong's hover cannot replace the active writer");
  equal(await strong.getAttribute("role"), null, "Strong words do not advertise a Definition button while the row selects Scripture");
  equal(await strong.getAttribute("tabindex"), null, "Keyboard selection uses the explicit checkbox instead of repurposing Strong controls");
  await activate(mode === "keyboard" ? action(3) : strong, mode); await refs(page, id, [2,5]);
  equal(await page.locator("#detailPane").getAttribute("data-displayed-view"), "writeups", "Strong's activation inside a selecting row retains the writer");
  await activate(action(3), mode); const expected = await refs(page, id, [2,3,5]);
  await page.mouse.move(1, 1); await capture(page, "checked-noncontiguous");
  await activate(page.locator("#hideStudyWorkspace"), mode); await noMode(page, "Hidden Study");
  await activate(page.locator("#showWriteups"), mode); await page.locator(body).waitFor();
  await refs(page, id, [2,3,5]);
  equal((await confirmed(page, id)).references, expected.references, "Hide and reopen preserve references without saving the note");
  await page.reload(); await ready(page); await resume(page, id, mode); await refs(page, id, [2,3,5]);
  equal(await page.locator(body).inputValue(), prose, "Reload restores the durable personal draft");
  equal(await caret(page), selectedCaret, "Reload restores durable caret metadata");
  check(!(await workspace(page)).passage_writeups?.[id], "Reader selection never implicitly Saves a note");
  await capture(page, "reloaded");
  if (mode === "pointer") {
    const other = await context.newPage();
    await load(other, profile === "stable" ? "lab" : "stable");
    check(!(await workspace(other)).passage_writeup_drafts?.[id], "Row-selected draft does not leak to the other profile");
    await other.close();
    await isolation(page, id);
  }
}

async function isolation(page, id) {
  await list(page); await noMode(page, "Write-ups list");
  const draft = (await workspace(page)).passage_writeup_drafts[id];
  await page.locator(row(2) + " .verse-number").click();
  await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "parallel");
  check(true, "Normal verse-number Translations resume outside the editor");
  equal((await workspace(page)).passage_writeup_drafts[id], draft, "Ordinary Reader activation cannot change the retained draft");
  for (const destination of ["tags", "study-sets", "language-study"]) {
    await resume(page, id);
    await page.locator(`#studyDestinationButtons [data-study-destination="${destination}"]`).click();
    await noMode(page, destination);
    equal((await workspace(page)).passage_writeup_drafts[id], draft, destination + " leaves draft data unchanged");
  }
  await resume(page, id); await page.locator("#clearDetail").click(); await noMode(page, "Clear");
  const normalStrong = page.locator(row(3) + " .strong-token").first();
  equal(await normalStrong.getAttribute("role"), "button", "Exiting selection restores Strong button semantics");
  check((await normalStrong.getAttribute("aria-label")).startsWith("Definition for"), "Exiting selection restores the original Strong accessible name");
  await normalStrong.hover();
  await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "strongs");
  check(true, "Normal Strong hover resumes immediately after Clear");
  await page.locator(row(3) + " .strong-token").first().click();
  await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "strongs");
  check(true, "Normal Strong's activation works immediately after Clear");
  await resume(page, id);
  await page.locator(row(1) + " .fn-marker").click();
  await noMode(page, "Explicit footnote");
  equal((await workspace(page)).passage_writeup_drafts[id], draft, "Footnote action does not toggle its verse");
  await resume(page, id);
  await page.locator(row(3)).hover();
  await page.locator(row(3) + " .verse-study-button").click();
  await noMode(page, "Explicit verse tools");
  equal((await workspace(page)).passage_writeup_drafts[id], draft, "Inline verse tools do not toggle their verse");
  await resume(page, id); await page.evaluate(() => { location.hash = "#/read/bsb/psalms/119/1"; }); await ready(page, "Psalms 119");
  await noMode(page, "Reader route navigation");
  equal((await workspace(page)).passage_writeup_drafts[id], draft, "Reader navigation preserves the prior chapter's draft references");
  await capture(page, "normal-reader-restored");
}

async function mobile(context) {
  const page = await context.newPage(); await load(page);
  const id = await newDraft(page, "touch"); await help(page, "touch"); await capture(page, "visible-drawer");
  await activate(page.locator("#hideStudyWorkspace"), "touch"); await noMode(page, "Closed mobile drawer");
  const before = (await workspace(page)).passage_writeup_drafts[id];
  await activate(page.locator(row(3) + " .verse-number"), "touch");
  await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "parallel");
  equal((await workspace(page)).passage_writeup_drafts[id], before, "Mobile hidden writer never captures ordinary Reader taps");
  check(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "390px ordinary Reader and drawer stay within the viewport");
  await capture(page, "ordinary-translations");
}

async function boundaries(context) {
  const page = await context.newPage(); await load(page);
  const seeded = await page.evaluate(async () => {
    const stores = await import("/src/stores.js");
    const { createBrowserUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
    const { createPassageWriteupDraft } = await import("/src/passage-writeup-drafts.js");
    const { createPassageWriteup } = await import("/src/passage-writeups.js");
    const { createVerseTarget, createVerseRangeTarget } = await import("/src/semantic-targets.js");
    const { resolveScripturePassage } = await import("/src/data-service.js");
    const state = {}; await stores.initStores(state, createBrowserUserStorageAdapter({ profileId: "stable" }));
    const make = async (chapter, first, last = first) => {
      const input = { translation_id: "bsb", book_id: "psalms", chapter, verse_start: first, verse_end: last };
      const target = last > first ? createVerseRangeTarget(input) : createVerseTarget(input);
      if ((await resolveScripturePassage("bsb", target.reference)).status !== "available") throw new Error("Unverified synthetic fixture");
      return { target, source_pack_id: null, source_revision: null };
    };
    const references = await Promise.all(Array.from({ length: 64 }, (_, i) => make(119, i + 1)));
    const legacy = createPassageWriteup({ id: "writeup:selection-legacy", title: "Existing note", body: "Existing original note survives.", tag_ids: [], references: [references[0]], created_at: "2026-11-06T00:00:00.000Z" });
    await stores.savePassageWriteup(state, legacy, { expected_revision: 0 });
    const range = await make(23, 2, 4);
    for (const [id, selected] of [["writeup:selection-64", references], ["writeup:selection-range", [range]]]) {
      const draft = createPassageWriteupDraft({ id, base_saved: null, title: id, body: "Synthetic bounded note.", tag_ids: [], references: selected,
        scripture_blocks: [{ target_id: selected[0].target.target_id, placement: "above" }], selection: { start: 0, end: 0, direction: "none" }, created_at: "2026-11-06T00:00:00.000Z" });
      await stores.savePassageWriteupDraft(state, draft, { expected_revision: 0, begin_session: true });
    }
    return { legacy };
  });
  await page.reload(); await ready(page); await resume(page, "writeup:selection-64");
  const before = await confirmed(page, "writeup:selection-64");
  await page.locator(row(2) + " .verse-body").click();
  await page.waitForFunction(() => document.querySelector(".passage-writeup-status")?.textContent.includes("64"));
  equal(await confirmed(page, "writeup:selection-64"), before, "65th row reference fails closed with no draft revision change");
  await page.getByRole("button", { name: "Remove passage Psalms 119:64 [BSB]", exact: true }).click();
  await page.locator(row(2) + " .verse-body").click();
  await page.waitForFunction(() => document.querySelector('.verse-row[data-verse="2"] .writeup-verse-toggle')?.getAttribute("aria-checked") === "true");
  equal((await confirmed(page, "writeup:selection-64")).references.length, 64, "Removing one existing reference allows one verified row replacement");
  await list(page);
  await page.evaluate(() => { location.hash = "#/read/bsb/psalms/119/1"; }); await ready(page, "Psalms 119");
  await resume(page, "writeup:selection-64");
  const singletonBefore = await confirmed(page, "writeup:selection-64");
  check(singletonBefore.scripture_blocks.length === 1, "Singleton fixture has an explicitly placed quotation");
  await page.locator(row(1) + " .verse-body").click();
  await page.waitForFunction(() => document.querySelectorAll(".passage-writeup-supporting-reference, .passage-writeup-scripture").length === 63);
  const singletonAfter = await confirmed(page, "writeup:selection-64");
  equal(singletonAfter.scripture_blocks, [], "Removing the exact singleton removes only its own quotation placement");
  equal(singletonAfter.references, singletonBefore.references.filter(ref => ref.target.reference.chapter !== 119 || ref.target.reference.verse_start !== 1), "Singleton removal preserves every other reference and its order");
  equal(singletonAfter.body, singletonBefore.body, "Removing quoted Scripture never removes personal prose");
  await list(page);
  await page.evaluate(() => { location.hash = "#/read/bsb/psalms/23/2"; }); await ready(page);
  await resume(page, "writeup:selection-range");
  await page.waitForFunction(() => document.querySelector('.passage-writeup-scripture')?.dataset.scriptureStatus === "available");
  const rangeBefore = await confirmed(page, "writeup:selection-range");
  const quotation = await page.locator(".passage-writeup-scripture blockquote").innerText();
  await page.locator(row(3) + " .verse-body").click();
  await page.waitForFunction(() => /range|chooser|Add another passage/i.test(document.querySelector(".passage-writeup-status")?.textContent || ""));
  equal(await confirmed(page, "writeup:selection-range"), rangeBefore, "A member click cannot silently destroy a multi-verse range or its placement metadata");
  equal(await page.locator(".passage-writeup-scripture blockquote").innerText(), quotation, "Range refusal preserves its exact rendered quotation");
  equal((await workspace(page)).passage_writeups[seeded.legacy.id], seeded.legacy, "Row operations preserve an existing Saved v1 record exactly");
  await capture(page, "range-preserved");
  const emptyId = await newDraft(page);
  await page.locator(row(2) + " .verse-body").click(); await refs(page, emptyId, []);
  await page.locator('.passage-writeup-form button[type="submit"]').click();
  check((await page.locator(".passage-writeup-status").textContent()).includes("at least one verified"), "Removing the last reference keeps a draft while explicit Save still requires Scripture");
  check(!(await workspace(page)).passage_writeups?.[emptyId], "An empty reference selection is never implicitly Saved");
  await page.locator(row(3) + " .verse-body").click(); await refs(page, emptyId, [3]);
  await page.locator('.passage-writeup-form button[type="submit"]').click();
  await page.waitForFunction(() => document.querySelector('.passage-writeups-view')?.dataset.writeupState === "saved");
  const saved = (await workspace(page)).passage_writeups[emptyId];
  equal(saved.references.map(ref => ref.target.reference.verse_start), [3], "Explicit Save commits the verified row-selected reference");
  equal(saved.body, prose, "Explicit Save retains the original prose");
}

async function sourceLifetime(context) {
  // A bounded test seam wraps the real verifier in this browser only. Ordinary
  // calls still use production source loading; the row result can be held or
  // made invalid to exercise failure/lifetime checks without changing datasets.
  await context.route("**/src/data-service.js*", async route => {
    const response = await route.fetch(), source = await response.text();
    const signature = "export function resolveScripturePassage(translationId, reference) {";
    assert(source.includes(signature), "Verifier fixture signature remains exact");
    const wrapper = `\nexport async function resolveScripturePassage(translationId, reference) {
      const result = await realSelectionVerifier(translationId, reference);
      const fault = globalThis.__selectionFault;
      if (!fault || reference.chapter !== 23 || reference.verse_start !== 3 || reference.verse_end !== 3) return result;
      fault.entered = true;
      if (fault.mode === 'hold') await new Promise(resolve => { fault.release = resolve; });
      if (fault.mode === 'unavailable') return { status: 'unavailable' };
      if (fault.mode === 'wrong-edition') return { ...result, translation_id: 'kjv' };
      if (fault.mode === 'wrong-verse') return { ...result, verses: result.verses.map(item => ({ ...item, verse: 4 })) };
      fault.completed = true; return result;
    }\n`;
    await route.fulfill({ response, body: source.replace(signature, "function realSelectionVerifier(translationId, reference) {") + wrapper });
  });
  const page = await context.newPage(); await load(page); const id = await newDraft(page);
  for (const mode of ["unavailable", "wrong-edition", "wrong-verse"]) {
    const before = await confirmed(page, id);
    await page.evaluate(mode => { window.__selectionFault = { mode }; }, mode);
    await page.locator(row(3) + " .verse-body").click();
    await page.waitForFunction(() => window.__selectionFault?.entered && document.querySelector('.passage-writeup-form')?.getAttribute("aria-busy") !== "true");
    equal(await confirmed(page, id), before, mode + " result cannot change the draft");
    equal(await page.locator(toggle(3)).getAttribute("aria-checked"), "false", mode + " result never leaves a falsely checked row");
    check((await page.locator(".passage-writeup-status").textContent()).length > 0, mode + " refusal has user-visible status");
  }
  await page.evaluate(() => { delete window.__selectionFault; });
  await page.locator(row(3) + " .verse-body").click(); await refs(page, id, [2,3]);
  await page.locator(row(3) + " .verse-body").click(); await refs(page, id, [2]);
  await page.evaluate(() => { window.__selectionFault = { mode: "hold" }; });
  await page.locator(row(3) + " .verse-body").click(); await page.waitForFunction(() => window.__selectionFault?.entered);
  await page.locator(row(3) + " .verse-body").click();
  await page.evaluate(() => window.__selectionFault.release());
  await page.waitForFunction(() => window.__selectionFault.completed);
  await refs(page, id, [2]);
  check(true, "Contradictory click cancels a pending addition without a late mutation");
  await page.evaluate(() => { window.__selectionFault = { mode: "hold" }; });
  await page.locator(row(3) + " .verse-body").click(); await page.waitForFunction(() => window.__selectionFault?.entered);
  await page.locator("#hideStudyWorkspace").click(); await noMode(page, "Hide during verification");
  await page.evaluate(() => window.__selectionFault.release()); await page.waitForFunction(() => window.__selectionFault.completed);
  await page.locator("#showWriteups").click(); await refs(page, id, [2]);
  check(true, "Late completion after hiding cannot mutate the retained editor");
  await page.evaluate(() => { delete window.__selectionFault; });
  await page.locator(row(3) + " .verse-body").click(); await refs(page, id, [2,3]);
  await capture(page, "retry-after-cancellation");
  await page.locator(row(3) + " .verse-body").click(); await refs(page, id, [2]);
  for (const exit of ["list", "clear", "route"]) {
    const before = await confirmed(page, id);
    await page.evaluate(() => { window.__selectionFault = { mode: "hold" }; });
    await page.locator(row(3) + " .verse-body").click();
    await page.waitForFunction(() => window.__selectionFault?.entered);
    if (exit === "list") await list(page);
    if (exit === "clear") await page.locator("#clearDetail").click();
    if (exit === "route") {
      await page.evaluate(() => { location.hash = "#/read/bsb/psalms/119/1"; }); await ready(page, "Psalms 119");
    }
    await noMode(page, "Pending verification exit: " + exit);
    await page.evaluate(() => window.__selectionFault.release());
    await page.waitForFunction(() => window.__selectionFault.completed);
    equal((await workspace(page)).passage_writeup_drafts[id], before, "Late result after " + exit + " leaves the exact durable draft unchanged");
    if (exit === "route") {
      await page.evaluate(() => { location.hash = "#/read/bsb/psalms/23/2"; }); await ready(page);
    }
    await resume(page, id); await refs(page, id, [2]);
  }
  await page.evaluate(() => { delete window.__selectionFault; });
  await page.locator(row(3) + " .verse-body").click(); await refs(page, id, [2,3]);
}

try {
  browser = await chromium.launch({ executablePath, headless: true }); report.browserVersion = browser.version();
  for (const name of names.filter(name => selected === "all" || selected === name)) {
    result = { name, status: "RUNNING", checks: [], pageErrors: [], consoleErrors: [] }; report.results.push(result);
    const settings = name === "touch-dark" ? { viewport: { width: 820, height: 1100 }, isMobile: true, hasTouch: true, colorScheme: "dark" }
      : name === "mobile-isolation" ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, colorScheme: "dark" }
      : name === "keyboard-colors" ? { viewport: { width: 1280, height: 900 }, forcedColors: "active", colorScheme: "light" } : { viewport: { width: 1280, height: 900 }, colorScheme: name === "lab-pointer" ? "dark" : "light" };
    result.settings = settings;
    const context = await browser.newContext({ reducedMotion: "reduce", ...settings });
    context.on("page", page => { page.setDefaultTimeout(20000); page.on("pageerror", error => result.pageErrors.push(error.message)); page.on("console", message => { if (message.type() === "error") result.consoleErrors.push(message.text()); }); });
    console.log(JSON.stringify({ scenario: name, status: "RUNNING", sourceSha: report.sourceSha }));
    try {
      if (name === "stable-pointer") await journey(context);
      if (name === "lab-pointer") await journey(context, { profile: "lab" });
      if (name === "keyboard-colors") await journey(context, { mode: "keyboard" });
      if (name === "touch-dark") await journey(context, { mode: "touch" });
      if (name === "mobile-isolation") await mobile(context);
      if (name === "boundaries") await boundaries(context);
      if (name === "source-lifetime") await sourceLifetime(context);
      equal(result.pageErrors, [], "No unhandled application errors"); equal(result.consoleErrors, [], "No application console errors");
      result.status = "PASS";
    } catch (error) {
      result.status = "FAIL"; result.error = error.stack || String(error);
      report.firstFailure = { scenario: name, message: error.message };
      for (const [index, page] of context.pages().entries()) await capture(page, "failure-" + index).catch(() => {});
      throw error;
    } finally { await context.close(); }
    console.log(JSON.stringify({ scenario: name, status: "PASS", checks: result.checks.length }));
  }
  report.status = "PASS";
} catch (error) { report.status = "FAIL"; report.error = error.stack || String(error); process.exitCode = 1; }
finally {
  if (browser) await browser.close(); await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(evidence, "selection-" + selected + "-report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
}
