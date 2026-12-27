#!/usr/bin/env node
// Maintained Edge acceptance for Lab authoring through the existing Reader and Study surfaces.
import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { createPortableTheoryFixture } from "../../tests/theory-portability.mjs";
import { applyTheoryCommand, projectTheoryPicker } from "../src/theory-working-set.js";
import { migrateReviewedTheoryWorkingSet, serializeImportedTheoryWorkingSet, rehydrateImportedTheoryWorkingSet } from "../src/theory-import-persistence.js";
import { exportPortableTheoryBundle } from "../src/theory-portability.js";
import { createReaderCitationSession, prepareReaderCitation } from "../src/reader-citation-session.js";
import { createVerseTarget, createTextSpanTarget } from "../src/semantic-targets.js";

const lab = { profile: "lab" };
const accepted = state => rehydrateImportedTheoryWorkingSet({ kind: "bibleapp:lab-theory-state", version: 3, profile: "lab", working_set: state }, lab);
const json = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const john = json("../data/verses/bsb/john.json"), packageManifest = json("../data/package-manifest.json");
const MENU = ".selection-action-menu:not([hidden])", PICKER = ".reader-citation-picker[open]", MANAGER = ".theory-manager";
const FEEDBACK = ".reader-citation-feedback:not([hidden])";
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const snapshot = page => page.evaluate(() => window.__authoringSnapshot);
const working = async page => (await snapshot(page)).working;
const currentVersion = (state, theoryId) => state.theory_versions.find(version => version.id === state.current_versions.find(entry => entry.theory_id === theoryId).theory_version_id);
const card = (page, id) => page.locator(`${MANAGER} [data-managed-theory="${id}"]`);

// A real accepted working set with historical claims and review revisions, plus
// one review applicable to its current plan. Seeding is test setup, never review UI.
let seededWorking = createPortableTheoryFixture();
const reviewedCitation = seededWorking.citations[0];
const REVIEWED_THEORY = reviewedCitation.theory_id, OLD_VERSION = reviewedCitation.theory_version_id;
const planVersion = seededWorking.current_verification_plans.find(entry => entry.theory_version_id === OLD_VERSION).plan_version_id;
seededWorking = applyTheoryCommand(seededWorking, { id: "command:authoring-acceptance:current-review", type: "review_citation",
  theory_version_id: OLD_VERSION, plan_version_id: planVersion, citation_id: reviewedCitation.id,
  citation_snapshot: reviewedCitation, judgments: seededWorking.citation_reviews[0].judgments,
  provenance: { authority: "explicit_review", source_id: "test:authoring-acceptance", version: "1",
    rationale: "Explicit synthetic exact-capture acceptance review; not accepted exegesis or score calibration." } }, lab);
seededWorking = migrateReviewedTheoryWorkingSet(seededWorking, lab);
const seedEnvelope = serializeImportedTheoryWorkingSet(seededWorking, lab);

function health(page, origin) {
  const errors = [];
  page.on("console", message => { if (message.type() === "error") errors.push("console: " + message.text()); });
  page.on("pageerror", error => { errors.push("page: " + error.message); console.error("Page error: " + error.message); });
  page.on("requestfailed", request => errors.push("request: " + request.url() + " " + request.failure()?.errorText));
  page.on("response", response => { if (response.url().startsWith(origin) && response.status() >= 400) errors.push("http: " + response.status() + " " + response.url()); });
  return () => assert.deepEqual(errors, [], "No console/page/request/HTTP errors");
}
async function instrument(context) {
  await context.addInitScript(() => {
    window.__authoringSnapshot = null; window.__authoringAccesses = []; window.__authoringTestStore = false;
    document.addEventListener("reader-citations-changed", event => { window.__authoringSnapshot = event.detail; });
    for (const method of ["getItem", "setItem", "removeItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...args) {
        if (!window.__authoringTestStore && String(key).includes("theory-working-set")) window.__authoringAccesses.push({ method, key });
        return original.call(this, key, ...args);
      };
    }
    for (const method of ["get", "put", "add", "delete"]) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function(value, ...args) {
        if (!window.__authoringTestStore && (value?.name ?? value) === "theoryWorkingSet") window.__authoringAccesses.push({ method, store: "theoryWorkingSet" });
        return original.call(this, value, ...args);
      };
    }
  });
}
async function theoryStore(page, value) {
  return page.evaluate(async ({ value, write }) => {
    window.__authoringTestStore = true;
    try {
      return await new Promise((resolve, reject) => {
        const open = indexedDB.open("bibleapp-lab", 2);
        open.onupgradeneeded = () => { if (!open.result.objectStoreNames.contains("user_stores")) open.result.createObjectStore("user_stores", { keyPath: "name" }); };
        open.onsuccess = () => {
          const db = open.result, transaction = db.transaction("user_stores", write ? "readwrite" : "readonly");
          let result;
          if (write) transaction.objectStore("user_stores").put({ name: "theoryWorkingSet", value });
          else { const request = transaction.objectStore("user_stores").get("theoryWorkingSet"); request.onsuccess = () => { result = request.result?.value; }; }
          transaction.oncomplete = () => { db.close(); resolve(result ?? null); };
          transaction.onerror = () => { db.close(); reject(transaction.error); };
        };
        open.onerror = () => reject(open.error);
      });
    } finally { window.__authoringTestStore = false; }
  }, { value: value ?? null, write: value !== undefined });
}
async function ready(page, stable = false) {
  try {
    await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 10" &&
      document.querySelector("#statusText")?.textContent.includes("data loaded") && document.querySelectorAll(".strong-token").length > 0);
  } catch (error) {
    error.message += "\nReader readiness: " + await page.evaluate(() => JSON.stringify({ title: document.querySelector("#chapterTitle")?.textContent,
      status: document.querySelector("#statusText")?.textContent, body: document.body.textContent.slice(-2000) }));
    throw error;
  }
  if (!stable) await durable(page);
  await page.waitForLoadState("networkidle"); await settle(page);
}
async function durable(page) {
  await page.waitForFunction(() => window.__authoringSnapshot?.persistence?.status === "saved"); await settle(page);
}
async function activate(locator, method = "pointer") {
  if (method === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else if (method === "touch") await locator.tap(); else await locator.click();
}
async function selection(page, verse, start = 1, end = 13) {
  const body = page.locator(`.verse-row[data-verse="${verse}"] .verse-body`);
  await body.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - innerHeight / 2));
  await body.locator(".strong-token").first().focus();
  const quote = await body.evaluate((node, offsets) => {
    const point = offset => {
      const segment = [...node.querySelectorAll("[data-verse-char-start][data-verse-char-end]")]
        .find(item => Number(item.dataset.verseCharStart) <= offset && Number(item.dataset.verseCharEnd) >= offset);
      if (!segment) throw new Error("Missing canonical DOM segment at " + offset);
      const walker = document.createTreeWalker(segment, NodeFilter.SHOW_TEXT);
      let remaining = offset - Number(segment.dataset.verseCharStart), text;
      while ((text = walker.nextNode())) { if (remaining <= text.length) return [text, remaining]; remaining -= text.length; }
      throw new Error("Missing canonical text at " + offset);
    };
    const range = document.createRange(); range.setStart(...point(offsets.start)); range.setEnd(...point(offsets.end));
    const selected = getSelection(); selected.removeAllRanges(); selected.addRange(range); return selected.toString();
  }, { start, end });
  await page.keyboard.press("Shift"); await page.locator(MENU).waitFor({ state: "visible" }); return quote;
}
function exactCapture(citation, verse, start = null, end = null) {
  const target = start === null ? createVerseTarget(`john:10:${verse}`, "bsb") : createTextSpanTarget(createVerseTarget(`john:10:${verse}`, "bsb"),
    { char_start: start, char_end: end, text_snapshot: john.chapters[10][verse].slice(start, end) });
  const quote = start === null ? john.chapters[10][verse] : john.chapters[10][verse].slice(start, end);
  const capture = prepareReaderCitation({ target, quote, verseBook: john, packageManifest });
  const session = createReaderCitationSession("lab"); session.add(capture, session.getSnapshot().working.theories[0].id);
  const expected = session.getSnapshot().working.citations[0];
  for (const key of ["target", "quoted_snapshot", "source_edition", "context", "evidence_group"]) assert.deepEqual(citation[key], expected[key], "Exact latched " + key);
  assert.equal(citation.role, "supports");
}
async function readerState(page, retain = false) {
  return page.evaluate(keep => {
    const detail = document.querySelector("#detailContent"), context = document.querySelector("#detailContext");
    const nodes = [...detail.childNodes].filter(node => !node.classList?.contains("reader-citation-verse-tools"));
    if (keep) window.__authoringStudyNodes = { nodes, context: context.firstChild };
    return { route: location.hash, title: document.querySelector("#chapterTitle").textContent,
      book: document.querySelector("#bookSelect").value, chapter: document.querySelector("#chapterSelect").value,
      translation: document.querySelector("#translationSelect").value,
      scroll: [scrollX, scrollY, document.querySelector("#chapterContent").scrollTop],
      detailScroll: detail.scrollTop, panelTitle: document.querySelector("#detailTitle").textContent,
      panelText: nodes.map(node => node.textContent).join(""), mode: document.querySelector("#detailPane").dataset.panelMode,
      width: document.documentElement.dataset.studyWorkspaceWidth,
      back: document.querySelector("#detailBack").disabled, forward: document.querySelector("#detailForward").disabled,
      word: [...document.querySelectorAll(".reader-context-word")].map(node => [node.dataset.verse, node.dataset.tokenIndex, node.dataset.strongCode]) };
  }, retain);
}
async function preserved(page, before, label, panel = true) {
  await settle(page); const after = await readerState(page);
  const reader = state => ({ route: state.route, title: state.title, book: state.book, chapter: state.chapter,
    translation: state.translation, mode: state.mode, width: state.width, word: state.word });
  assert.deepEqual(reader(after), reader(before), label + ": Reader identity/word/lock/width preserved");
  assert(after.scroll.every((value, i) => Math.abs(value - before.scroll[i]) <= 2), label + ": Reader scroll changed " + JSON.stringify({ before: before.scroll, after: after.scroll }));
  if (panel) {
    for (const key of ["panelTitle", "panelText", "back", "forward"]) assert.deepEqual(after[key], before[key], label + ": Study " + key);
    assert(Math.abs(after.detailScroll - before.detailScroll) <= 2, label + ": Study scroll moved");
    assert(await page.evaluate(() => {
      const current = [...document.querySelector("#detailContent").childNodes].filter(node => !node.classList?.contains("reader-citation-verse-tools"));
      return current.length === window.__authoringStudyNodes.nodes.length && current.every((node, i) => node === window.__authoringStudyNodes.nodes[i]) &&
        document.querySelector("#detailContext").firstChild === window.__authoringStudyNodes.context;
    }), label + ": Study nodes were rebuilt");
  }
  assert(await page.evaluate(() => document.activeElement?.isConnected && ![document.body, document.documentElement].includes(document.activeElement)), label + ": recoverable focus");
}
async function geometry(page, label, touch = false) {
  const result = await page.evaluate(() => {
    const roots = [...document.querySelectorAll(".reader-citation-picker[open], .theory-manager")].filter(node => node.getBoundingClientRect().width);
    const controls = roots.flatMap(root => [...root.querySelectorAll("button, input, select, textarea, summary")])
      .filter(node => node.getBoundingClientRect().width && node.getBoundingClientRect().height)
      .map(node => ({ label: node.getAttribute("aria-label") || node.textContent?.slice(0, 60), width: node.getBoundingClientRect().width,
        height: node.getBoundingClientRect().height, overflow: node.scrollWidth - node.clientWidth }));
    return { documentOverflow: document.documentElement.scrollWidth - innerWidth,
      rootsOverflow: roots.map(root => root.scrollWidth - root.clientWidth), controls,
      bars: document.querySelectorAll('[data-reader-command-bar="true"]').length,
      managerInStudy: !document.querySelector(".theory-manager") || document.querySelector("#detailPane").contains(document.querySelector(".theory-manager")),
      forced: matchMedia("(forced-colors: active)").matches, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches };
  });
  assert(result.documentOverflow <= 1 && result.rootsOverflow.every(value => value <= 1), label + ": no horizontal overflow");
  assert.equal(result.bars, 1); assert(result.managerInStudy, "Manager belongs to existing Study workspace");
  // Textarea native scrolling is appropriate for long wording; labels/buttons must wrap.
  if (touch) assert(result.controls.every(control => control.width >= 44 && control.height >= 44), label + ": practical 44px touch controls " + JSON.stringify(result.controls));
  const directory = process.env.THEORY_AUTHORING_SCREENSHOT_DIR;
  if (directory) { mkdirSync(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, label + ".png") }); }
  return result;
}
async function openManager(page, method = "pointer") {
  await activate(page.locator("#manageTheories"), method); await page.locator(MANAGER).waitFor({ state: "visible" }); await settle(page);
  assert.equal(await page.locator(MANAGER).getByRole("heading", { name: "Manage theories", exact: true }).count(), 1);
}
async function inlineCreate(page, statement, { topic = null, method = "pointer" } = {}) {
  const picker = page.locator(PICKER), before = await working(page);
  await activate(picker.getByRole("button", { name: "Create theory", exact: true }), method);
  const field = picker.getByLabel("Theory statement", { exact: true }); await field.fill(statement);
  if (topic) await picker.getByLabel("Topic", { exact: true }).selectOption(topic);
  await activate(picker.getByRole("button", { name: "Create and cite", exact: true }), method);
  await page.locator(PICKER).waitFor({ state: "hidden" }); await durable(page);
  const state = await working(page), added = state.theories.filter(theory => !before.theories.some(old => old.id === theory.id));
  assert.equal(added.length, 1); assert.equal(state.citations.length, before.citations.length + 1);
  assert.equal(currentVersion(state, added[0].id).statement, statement);
  assert.match(await page.locator(`${FEEDBACK} [role="status"]`).textContent(), /^Added John 10:/);
  return { theory: added[0], citation: state.citations.find(citation => !before.citations.some(old => old.id === citation.id)) };
}
async function managerCreate(page, statement, { topic, question, method = "pointer" } = {}) {
  const manager = page.locator(MANAGER), before = await working(page);
  await manager.getByLabel("Topic", { exact: true }).selectOption(question ? "__new" : topic);
  if (question) await manager.getByLabel("Topic question", { exact: true }).fill(question);
  await manager.getByLabel("Theory statement", { exact: true }).fill(statement);
  await activate(manager.getByRole("button", { name: "Create theory", exact: true }), method); await durable(page);
  const state = await working(page), theory = state.theories.find(item => !before.theories.some(old => old.id === item.id));
  assert(theory, "Manager command creates one theory"); assert.equal(currentVersion(state, theory.id).statement, statement);
  if (question) assert.equal(state.topics.find(item => item.id === theory.topic_id).question, question);
  else assert.equal(theory.topic_id, topic);
  return theory;
}
async function openDetails(locator) { if (!(await locator.evaluate(node => node.open))) await locator.locator(":scope > summary").click(); }
async function proof(page, version) {
  return page.evaluate(async id => {
    const { projectGeneratedTheoryProof } = await import("/src/theory-generated-proof.js");
    return projectGeneratedTheoryProof(window.__authoringSnapshot.working, id, { profile: "lab" });
  }, version);
}
async function exportUI(page) {
  await page.locator("#showMyData").click(); await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "My Data");
  await openDetails(page.locator(".advanced-backup-options"));
  await openDetails(page.locator(".manual-json-panel:not(.paste-json-panel)"));
  await page.waitForFunction(() => Boolean(document.querySelector(".export-textarea")?.value));
  return JSON.parse(await page.locator(".export-textarea").inputValue());
}
async function importUI(page, backup) {
  await page.locator("#showMyData").click(); await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "My Data");
  await openDetails(page.locator(".advanced-backup-options")); await openDetails(page.locator(".paste-json-panel"));
  await page.locator(".import-textarea").fill(JSON.stringify(backup));
  await page.getByRole("button", { name: "Replace all local data", exact: true }).click();
  await page.locator(".replace-confirmation button.danger-button").click();
  await page.waitForFunction(() => document.querySelector(".import-status")?.classList.contains("success") && document.querySelector(".import-status").textContent.includes("Local data replaced"));
  await durable(page);
}

async function desktop(page, browser, url) {
  for (const verse of [27, 28]) { await page.locator(`.verse-row[data-verse="${verse}"] .strong-token`).first().click(); await page.waitForLoadState("networkidle"); }
  await page.locator("[data-study-workspace-width-cycle]").click();
  const quote = await selection(page, 27); assert.equal(quote, john.chapters[10][27].slice(1, 13));
  const before = await readerState(page, true); assert.equal(before.mode, "locked");
  await activate(page.locator(`${MENU} [data-reader-citation-action]`), "keyboard");
  const picker = page.locator(PICKER);
  assert.deepEqual(await picker.locator("[data-theory-id]").evaluateAll(nodes => nodes.map(node => node.dataset.theoryId)), projectTheoryPicker(accepted(await working(page)), lab).theory_ids);
  await picker.getByLabel("Search theories", { exact: true }).fill("genuinely regenerated");
  assert.equal(await picker.locator("[data-theory-id]").count(), 2, "Neutral topic search matches both competing theories without ranking doctrine");
  await picker.getByLabel("Search theories", { exact: true }).fill("no such acceptance theory");
  assert.equal(await picker.locator("[data-theory-id]").count(), 0);
  await geometry(page, "desktop-picker-search");
  const originalTopic = seededWorking.topics[0].id;
  const inline = await inlineCreate(page, "A user-created theory captured while the exact selected Scripture remains latched.", { method: "keyboard" });
  assert.equal(inline.theory.topic_id, originalTopic); exactCapture(inline.citation, 27, 1, 13);
  await preserved(page, before, "Inline selected-text creation");
  assert(await page.locator('.verse-row[data-verse="27"] .reader-context-phrase').count(), "Committed semantic highlight remains visible");

  const priorTitle = await page.locator("#detailTitle").textContent(), priorContent = await page.locator("#detailContent").textContent();
  const managerBefore = await readerState(page);
  await openManager(page, "keyboard"); await preserved(page, managerBefore, "Manager entry", false);
  await page.locator("#detailBack").click(); await settle(page);
  assert.equal(await page.locator("#detailTitle").textContent(), priorTitle);
  assert.equal(await page.locator("#detailContent").textContent(), priorContent, "Back restores prior Study content");
  await page.locator("#detailForward").click(); await page.locator(MANAGER).waitFor({ state: "visible" });
  const topicTheory = await managerCreate(page, "A first tentative explanation for a separately authored neutral question.",
    { question: "How do these passages describe perseverance?", method: "keyboard" });
  const secondTheory = await managerCreate(page, "An alternate tentative explanation for the same neutral question.", { topic: topicTheory.topic_id });
  assert.equal((await working(page)).topics.filter(topic => topic.id === topicTheory.topic_id).length, 1);
  const manager = page.locator(MANAGER);
  await manager.getByLabel("Topic", { exact: true }).selectOption("__new");
  await manager.getByLabel("Topic question", { exact: true }).fill("An unfinished neutral question?");
  await manager.getByLabel("Theory statement", { exact: true }).fill("An unfinished statement kept while organizing.");
  const historyBefore = await readerState(page);
  await card(page, inline.theory.id).getByRole("button", { name: "Pin", exact: true }).click(); await durable(page);
  assert((await working(page)).pinned_theory_ids.includes(inline.theory.id));
  assert.equal(await manager.getByLabel("Topic", { exact: true }).inputValue(), "__new");
  assert.equal(await manager.getByLabel("Topic question", { exact: true }).inputValue(), "An unfinished neutral question?");
  assert.equal(await manager.getByLabel("Theory statement", { exact: true }).inputValue(), "An unfinished statement kept while organizing.");
  await card(page, inline.theory.id).getByRole("button", { name: "Unpin", exact: true }).click(); await durable(page);
  assert(!(await working(page)).pinned_theory_ids.includes(inline.theory.id));
  await card(page, inline.theory.id).getByRole("button", { name: "Pin", exact: true }).click();
  await card(page, secondTheory.id).getByRole("button", { name: "Use theory", exact: true }).click(); await durable(page);
  assert.equal((await working(page)).active_theory_id, secondTheory.id);
  assert.equal(await card(page, secondTheory.id).getByRole("button", { name: "Use theory", exact: true }).getAttribute("aria-pressed"), "true");
  const historyAfter = await readerState(page);
  assert.equal(historyAfter.back, historyBefore.back); assert.equal(historyAfter.forward, historyBefore.forward);
  await geometry(page, "desktop-topic-manager");
  const earlierCard = card(page, REVIEWED_THEORY);
  await openDetails(earlierCard.locator("details").filter({ has: page.getByText("Revise wording", { exact: true }) }));
  await earlierCard.getByLabel("Revised statement", { exact: true }).fill("An older edited draft that must not silently replace a successor.");

  await page.locator("#collectCitations").click();
  let state = await working(page), expectedOrder = projectTheoryPicker(accepted(state), lab).theory_ids;
  assert.deepEqual(await picker.locator("[data-theory-id]").evaluateAll(nodes => nodes.map(node => node.dataset.theoryId)), expectedOrder);
  assert.equal(expectedOrder[0], secondTheory.id); assert.equal(expectedOrder[1], inline.theory.id);
  await picker.getByLabel("Search theories", { exact: true }).fill("PERSEVERANCE");
  assert.deepEqual(await picker.locator("[data-theory-id]").evaluateAll(nodes => nodes.map(node => node.dataset.theoryId)),
    expectedOrder.filter(id => [topicTheory.id, secondTheory.id].includes(id)), "Filtering preserves active/pinned/recent/remaining order");
  const search = picker.getByLabel("Search theories", { exact: true });
  await search.focus(); await search.press("ArrowDown");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.theoryId), secondTheory.id);
  await page.keyboard.press("ArrowDown"); await page.keyboard.press("Home");
  assert.equal(await page.evaluate(() => document.activeElement.dataset.theoryId), secondTheory.id);
  await page.keyboard.press("Enter");
  assert.equal((await snapshot(page)).collecting, true);
  await page.locator(".reader-collector-row").getByRole("button", { name: "Challenges", exact: true }).click();
  await selection(page, 28, 1, 8); await page.locator(`${MENU} [data-reader-citation-action]`).click(); await durable(page);
  assert.equal((await working(page)).citations.at(-1).role, "challenges");
  assert.equal(await page.locator(PICKER).count(), 0);
  await page.locator(".reader-collector-row").getByRole("button", { name: "Done", exact: true }).click();
  assert.equal((await snapshot(page)).collecting, false);

  await page.locator('.verse-row[data-verse="29"]').hover();
  await page.locator('.verse-row[data-verse="29"] .verse-study-button').click();
  const whole = page.locator('.reader-citation-verse-tools [data-reader-citation-action="verse"]');
  await whole.waitFor({ state: "visible" }); await page.waitForLoadState("networkidle"); await settle(page);
  const beforeWhole = await readerState(page, true); await whole.click();
  const wholeNew = await inlineCreate(page, "A user theory created directly from a whole-verse citation.", { topic: topicTheory.topic_id });
  assert.equal(wholeNew.theory.topic_id, topicTheory.topic_id); exactCapture(wholeNew.citation, 29);
  await preserved(page, beforeWhole, "Whole-verse inline creation");
  assert.equal(await page.locator('.verse-row[data-verse="29"] .verse-row-actions button').count(), 1);

  await openManager(page);
  const beforeRevision = await working(page), oldProof = await proof(page, OLD_VERSION);
  assert(oldProof.review_state.applicable_review_ids.length > 0, "Fixture has actual exact-version review authority");
  const reviewedCard = card(page, REVIEWED_THEORY);
  await openDetails(reviewedCard.locator("details").filter({ has: page.getByText("Revise wording", { exact: true }) }));
  await reviewedCard.getByLabel("Revised statement", { exact: true }).fill("A materially revised user theory requiring its own new evidence and review.");
  await reviewedCard.getByRole("button", { name: "Save revision", exact: true }).click(); await durable(page);
  state = await working(page); const successor = currentVersion(state, REVIEWED_THEORY);
  assert.equal(successor.revision, 2); assert.notEqual(successor.id, OLD_VERSION);
  assert.equal(state.theory_versions.find(version => version.id === OLD_VERSION).statement, currentVersion(beforeRevision, REVIEWED_THEORY).statement);
  for (const key of ["citations", "claims", "verification_plans", "citation_reviews", "evidence_group_reviews", "counterevidence_reviews"]) assert.deepEqual(state[key], beforeRevision[key], "Revision retains " + key);
  assert.deepEqual(await proof(page, OLD_VERSION), oldProof, "Old proof remains bound only to the old version");
  const newProof = await proof(page, successor.id);
  assert.deepEqual(newProof.review_state.applicable_review_ids, []); assert.equal(newProof.review_state.plan_version_id, null);
  assert.equal(newProof.maturity.mature_pvs, null); assert.equal(newProof.maturity.publishable_mature_score, false);
  assert.match(await reviewedCard.textContent(), /Revision 2/);
  await reviewedCard.getByLabel("Revised statement", { exact: true }).fill("An unsaved further wording draft.");
  await openDetails(reviewedCard.locator("details").filter({ has: page.getByText("Revision history", { exact: true }) }));
  await reviewedCard.locator('[data-revision="1"]').getByRole("button", { name: "Inspect evidence and reviews", exact: true }).click();
  await page.locator(`.theory-proof[data-theory-version="${OLD_VERSION}"]`).waitFor({ state: "visible" });
  assert((await page.locator(".theory-proof").textContent()).includes(reviewedCitation.quoted_snapshot), "Older evidence remains inspectable");
  await page.locator("#detailBack").click(); await page.locator(MANAGER).waitFor({ state: "visible" });
  assert.equal(await card(page, REVIEWED_THEORY).getByLabel("Revised statement", { exact: true }).inputValue(), "An unsaved further wording draft.", "Study Back preserves an unfinished revision");
  await page.locator("#detailBack").click(); // Whole-verse Study entry.
  await page.locator("#detailBack").click(); // Earlier manager entry, based on revision 1.
  await page.locator(MANAGER).waitFor({ state: "visible" });
  assert.equal(await card(page, REVIEWED_THEORY).getByLabel("Revised statement", { exact: true }).inputValue(), successor.statement,
    "Historical manager refreshes its form to current wording");
  assert.match(await card(page, REVIEWED_THEORY).locator(".theory-manager-stale-draft").textContent(), /An older edited draft/);
  assert.match(await card(page, REVIEWED_THEORY).locator(".theory-manager-stale-draft").textContent(), /based on Revision 1/);
  await page.locator("#detailForward").click(); await page.locator("#detailForward").click();
  await page.locator(MANAGER).waitFor({ state: "visible" });
  await geometry(page, "desktop-revision-history");
  const saved = await working(page), envelope = await theoryStore(page);
  assert.equal(envelope.version, 3); assert.deepEqual(envelope.working_set, saved);
  await page.reload(); await ready(page); assert.deepEqual(await working(page), saved);
  assert.equal((await snapshot(page)).collecting, false);

  const backup = await exportUI(page);
  assert.equal(backup.version, 4); assert.equal(backup.stores.theories.kind, "bibleapp:theory-bundle"); assert.equal(backup.stores.theories.version, 1);
  assert.deepEqual(backup.stores.theories, exportPortableTheoryBundle(accepted(saved)));
  const targetContext = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  try {
    await instrument(targetContext); const target = await targetContext.newPage(), healthy = health(target, url);
    await target.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(target); await importUI(target, backup);
    const imported = await working(target);
    assert.equal(imported.schema_version, 3); assert.deepEqual(exportPortableTheoryBundle(accepted(imported)), backup.stores.theories);
    await target.reload(); await ready(target); assert.deepEqual(await working(target), imported);
    await openManager(target);
    const local = await managerCreate(target, "A fresh local theory created after a semantic V3 import.", { question: "What further explanation should be examined after import?" });
    const after = await working(target);
    assert(!imported.theories.some(theory => theory.id === local.id)); assert(!imported.topics.some(topic => topic.id === local.topic_id));
    for (const key of ["topics", "theories", "theory_versions"]) for (const record of imported[key]) assert.deepEqual(after[key].find(item => item.id === record.id), record, "Post-import creation preserves imported " + key);
    assert.equal(new Set(after.theories.map(theory => theory.id)).size, after.theories.length);
    assert.equal(new Set(after.theory_versions.map(version => version.id)).size, after.theory_versions.length);
    await geometry(target, "desktop-imported-authoring"); healthy();
  } finally { await targetContext.close(); }
}

async function responsive(page, name, touch) {
  const method = touch ? "touch" : "keyboard";
  await selection(page, 27, 2, 11); await activate(page.locator(`${MENU} [data-reader-citation-action]`), method);
  await page.locator(PICKER).getByLabel("Search theories", { exact: true }).fill("preserved");
  const result = await geometry(page, name + "-picker", touch);
  if (name.includes("forced")) assert(result.forced); if (name.includes("reduced")) assert(result.reduced);
  const created = await inlineCreate(page, "A tentative user theory with enough wording to verify practical narrow control wrapping.", { method });
  exactCapture(created.citation, 27, 2, 11);
  await openManager(page, method);
  const newTheory = await managerCreate(page, "An alternative explanation under a newly created neutral topic.", { question: "How should this passage be understood in context?", method });
  await activate(card(page, newTheory.id).getByRole("button", { name: "Pin", exact: true }), method); await durable(page);
  await activate(card(page, newTheory.id).getByRole("button", { name: "Use theory", exact: true }), method); await durable(page);
  assert.equal((await working(page)).active_theory_id, newTheory.id);
  assert((await working(page)).pinned_theory_ids.includes(newTheory.id));
  await geometry(page, name + "-manager", touch);
  if (touch) {
    await page.keyboard.press("Escape"); await settle(page);
    assert(await page.locator("#manageTheories").evaluate(node => document.activeElement === node), "Mobile dismissal restores manager invoker focus");
  }
  const saved = await working(page); await page.reload(); await ready(page); assert.deepEqual(await working(page), saved);
}

export async function runTheoryAuthoringInteractionTests() {
  const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  assert(executablePath, "Microsoft Edge is required");
  const { server, url } = await startStaticAppServer({ port: 0 }); let browser; const results = [];
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    for (const scenario of [
      { name: "stable-existing-lab-data", stable: true, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
      { name: "desktop-light-full", full: true, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
      { name: "narrow-dark", viewport: { width: 820, height: 900 }, colorScheme: "dark" },
      { name: "mobile-dark-touch", viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true, isMobile: true },
      { name: "forced-colors-reduced-motion", viewport: { width: 1024, height: 800 }, colorScheme: "light", forcedColors: "active", reducedMotion: "reduce" },
    ]) {
      const { name, stable, full, ...options } = scenario, context = await browser.newContext(options);
      try {
        await instrument(context); const page = await context.newPage(), healthy = health(page, url);
        await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, true); await theoryStore(page, seedEnvelope);
        if (stable) {
          await page.reload(); await ready(page, true);
          assert.equal(await snapshot(page), null); assert.deepEqual(await page.evaluate(() => window.__authoringAccesses), []);
          assert.equal(await page.locator("#manageTheories, .theory-manager, .reader-citation-picker, #collectCitations, #reviewProof").count(), 0);
          await selection(page, 27); assert.equal(await page.locator(`${MENU} [data-reader-citation-action]`).count(), 0);
          assert.deepEqual(await theoryStore(page), seedEnvelope, "Stable does not modify existing Lab authority");
        } else {
          await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
          assert.equal(await page.locator("#manageTheories").getAttribute("data-feature-id"), "theory-collector");
          if (full) await desktop(page, browser, url); else await responsive(page, name, options.hasTouch === true);
        }
        healthy(); results.push({ name, status: "PASS" });
      } finally { await context.close(); }
    }
    console.log(JSON.stringify({ suite: "Lab theory/topic authoring and picker ergonomics", status: "PASS", browser: "Microsoft Edge", actualBrowserZoom: false, results }, null, 2));
    return results;
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runTheoryAuthoringInteractionTests();
