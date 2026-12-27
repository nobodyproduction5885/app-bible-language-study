#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { createEternalSecurityScenario } from "../src/theory-proof-scenario.js";
import { upgradeTheoryWorkingSet, projectTheoryPicker } from "../src/theory-working-set.js";
import { serializeReviewedTheoryWorkingSet } from "../src/theory-review-persistence.js";
import { PROOF_DIMENSIONS } from "../src/theory-generated-proof.js";

// Acceptance-only: the production Reader continues to seed just its two theories.
const json = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const manifest = json("../data/manifest.json");
const packageManifest = json("../data/package-manifest.json");
const names = ["John", "Romans", "Philippians", "1 Peter", "1 John", "Luke", "Hebrews", "2 Peter"];
const verseBooks = Object.fromEntries(names.map(name => {
  const id = manifest.books.find(book => book.name === name).id;
  return [id, json("../data/verses/bsb/" + id + ".json")];
}));
const scenario = createEternalSecurityScenario({ manifest, packageManifest, verseBooks });
const seededWorking = upgradeTheoryWorkingSet(scenario.working_set, { profile: "lab" });
const envelope = serializeReviewedTheoryWorkingSet(seededWorking, { profile: "lab" });
const THEORY_A = seededWorking.theories[0].id;
const VERSION_A = seededWorking.theory_versions.find(version => version.theory_id === THEORY_A);
const CITATIONS_A = seededWorking.citations.filter(citation => citation.theory_version_id === VERSION_A.id);
const JOHN = CITATIONS_A.find(citation => citation.target.reference.book_id === "john" && citation.target.reference.chapter === 10);
const MISSING_CONTEXT = CITATIONS_A.find(citation => citation.context.status !== "available");
const PROOF = ".theory-proof";
const MENU = ".selection-action-menu:not([hidden])";
const NOTICE = "This review scope covers the current evidence set. It is not a claim that the app has found every possible supporting or challenging passage.";
const snapshot = page => page.evaluate(() => window.__readerCitations);
const working = async page => (await snapshot(page)).working;
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const card = (page, id) => page.locator(`.theory-proof-citation[data-citation-id="${id}"]`);

function health(page, origin) {
  const failures = [];
  page.on("console", message => { if (message.type() === "error") failures.push("console: " + message.text()); });
  page.on("pageerror", error => failures.push("page: " + error.message));
  page.on("requestfailed", request => failures.push("request: " + request.url() + " " + request.failure()?.errorText));
  page.on("response", response => { if (response.url().startsWith(origin) && response.status() >= 400) failures.push("http: " + response.status() + " " + response.url()); });
  return () => assert.deepEqual(failures, [], "Browser console/page/request/HTTP health");
}

async function instrument(context) {
  await context.addInitScript(() => {
    window.__readerCitations = null;
    window.__theoryAccesses = [];
    document.addEventListener("reader-citations-changed", event => { window.__readerCitations = event.detail; });
    for (const method of ["getItem", "setItem", "removeItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...args) {
        if (String(key).includes("theory-working-set")) window.__theoryAccesses.push({ backend: "localStorage", method, key });
        return original.call(this, key, ...args);
      };
    }
    for (const method of ["get", "put", "add", "delete"]) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function(value, ...args) {
        if ((value?.name ?? value) === "theoryWorkingSet") window.__theoryAccesses.push({ backend: "indexedDB", method, database: this.transaction.db.name });
        return original.call(this, value, ...args);
      };
    }
  });
}

async function ready(page, profile = "lab") {
  await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 10" &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") && document.querySelectorAll(".strong-token").length > 0);
  if (profile === "lab") await durable(page);
  await page.waitForLoadState("networkidle");
  await settle(page);
}
async function durable(page) {
  await page.waitForFunction(() => window.__readerCitations?.persistence?.status === "saved");
  await settle(page);
  return working(page);
}
async function seed(page) {
  await page.evaluate(async value => {
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("bibleapp-lab", 2);
      request.onupgradeneeded = () => request.result.createObjectStore("user_stores", { keyPath: "name" });
      request.onsuccess = () => {
        const database = request.result, transaction = database.transaction("user_stores", "readwrite");
        transaction.objectStore("user_stores").put({ name: "theoryWorkingSet", value });
        transaction.oncomplete = () => { database.close(); resolve(); };
        transaction.onerror = () => { database.close(); reject(transaction.error); };
      };
      request.onerror = () => reject(request.error);
    });
  }, envelope);
}
async function persisted(page) {
  return page.evaluate(async () => new Promise((resolve, reject) => {
    const request = indexedDB.open("bibleapp-lab", 2);
    request.onsuccess = () => {
      const database = request.result, transaction = database.transaction("user_stores", "readonly");
      let value;
      const read = transaction.objectStore("user_stores").get("theoryWorkingSet");
      read.onsuccess = () => { value = read.result?.value; };
      transaction.oncomplete = () => { database.close(); resolve(value); };
      transaction.onerror = () => { database.close(); reject(transaction.error); };
    };
    request.onerror = () => reject(request.error);
  }));
}
async function projection(page) {
  return page.evaluate(async version => {
    const { projectGeneratedTheoryProof } = await import("/src/theory-generated-proof.js");
    return projectGeneratedTheoryProof(window.__readerCitations.working, version, { profile: "lab" });
  }, VERSION_A.id);
}
async function activate(locator, method = "pointer") {
  if (method === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else if (method === "touch") await locator.tap();
  else await locator.click();
}

async function openProof(page, method = "pointer", expectedPickerOrder = null) {
  await activate(page.locator("#reviewProof"), method);
  await page.waitForFunction(() => document.querySelector(".reader-citation-picker[open]") || document.querySelector(".theory-proof"));
  const picker = page.locator(".reader-citation-picker[open]");
  if (await picker.count()) {
    if (expectedPickerOrder) assert.deepEqual(await picker.locator("[data-theory-id]").evaluateAll(nodes => nodes.map(node => node.dataset.theoryId)), expectedPickerOrder,
      "Review proof uses the accepted active/pinned/recent picker ordering");
    await activate(picker.locator(`[data-theory-id="${THEORY_A}"]`), method);
  }
  await page.locator(PROOF).waitFor({ state: "visible" });
  assert.equal(await page.locator(PROOF).getAttribute("data-theory-version"), VERSION_A.id);
  await settle(page);
}

async function readerState(page) {
  return page.evaluate(() => ({
    route: location.hash, title: document.querySelector("#chapterTitle").textContent,
    translation: document.querySelector("#translationSelect").value, book: document.querySelector("#bookSelect").value,
    chapter: document.querySelector("#chapterSelect").value,
    scroll: [scrollX, scrollY, document.querySelector("#chapterContent").scrollTop],
    mode: document.querySelector("#detailPane").dataset.panelMode,
    width: document.documentElement.dataset.studyWorkspaceWidth,
    phrase: [...document.querySelectorAll(".reader-context-phrase")].map(node => [node.dataset.verseCharStart, node.dataset.verseCharEnd, node.textContent]),
    word: [...document.querySelectorAll(".reader-context-word")].map(node => [node.dataset.verse, node.dataset.tokenIndex, node.dataset.strongCode]),
  }));
}
async function preserved(page, before, label, { mode = true } = {}) {
  await settle(page);
  const after = await readerState(page);
  assert.deepEqual({ ...after, scroll: [], ...(mode ? {} : { mode: null }) },
    { ...before, scroll: [], ...(mode ? {} : { mode: null }) }, label + ": Reader semantic/route/width state");
  assert(after.scroll.every((value, index) => Math.abs(value - before.scroll[index]) <= 2), label + ": Reader scroll changed " + JSON.stringify({ before: before.scroll, after: after.scroll }));
  assert(await page.evaluate(() => document.activeElement?.isConnected && ![document.body, document.documentElement].includes(document.activeElement)), label + ": focus lost");
}

async function committedSelection(page) {
  const body = page.locator('.verse-row[data-verse="27"] .verse-body');
  await body.evaluate(node => window.scrollBy(0, node.getBoundingClientRect().top - innerHeight / 2));
  await body.locator(".strong-token").first().focus();
  await body.evaluate(node => {
    const point = offset => {
      const segment = [...node.querySelectorAll("[data-verse-char-start][data-verse-char-end]")]
        .find(element => Number(element.dataset.verseCharStart) <= offset && Number(element.dataset.verseCharEnd) >= offset);
      const walker = document.createTreeWalker(segment, NodeFilter.SHOW_TEXT);
      let remaining = offset - Number(segment.dataset.verseCharStart), text;
      while ((text = walker.nextNode())) { if (remaining <= text.length) return [text, remaining]; remaining -= text.length; }
      throw new Error("Missing canonical selection text");
    };
    const range = document.createRange(); range.setStart(...point(1)); range.setEnd(...point(13));
    getSelection().removeAllRanges(); getSelection().addRange(range);
  });
  await page.keyboard.press("Shift");
  await page.locator(MENU).waitFor({ state: "visible" });
  const baseline = await working(page);
  assert.equal(await page.locator(MENU).getByRole("button", { name: "Language Study", exact: true }).count(), 0,
    "Selected text must not reintroduce the removed duplicate Language route");
  await page.locator(`${MENU} [data-reader-citation-action]`).click();
  const picker = page.locator(".reader-citation-picker[open]");
  await picker.getByRole("button", { name: "Cancel", exact: true }).click();
  await picker.waitFor({ state: "hidden" });
  assert.deepEqual(await working(page), baseline, "Cancelling Cite commits only selection, never another citation");
  // Establish a Study history entry carrying this phrase before testing
  // Back/Forward; the previous Strong's entry predates the new selection.
  await page.locator('.verse-row[data-verse="27"] .verse-study-button').click();
  await page.locator('#detailContext [data-ui-action="language-study"]').click();
  await page.locator(".language-study-selection-summary").waitFor();
  await page.waitForLoadState("networkidle"); await settle(page);
  assert(await page.locator(".reader-context-phrase").count(), "Established committed Scripture highlight before proof entry");
}

async function exactPresentation(page) {
  const root = page.locator(PROOF);
  const proof = await projection(page);
  assert.match(await root.textContent(), /Mature score withheld/i);
  assert((await root.textContent()).includes(VERSION_A.statement));
  assert((await root.textContent()).includes(VERSION_A.id));
  assert.match(await root.textContent(), /Context incomplete/);
  assert.equal(await page.locator("[data-proof-score]").count(), 0, "Ordinary proof UI does not present a diagnostic numeric score");
  for (const role of ["supports", "challenges", "qualifies", "contextualizes", "background", "parallel", "counterexample"]) {
    const lane = root.locator(`[data-proof-lane="${role}"]`);
    assert.equal(await lane.count(), 1, "Explicit role lane: " + role);
    assert.equal(await lane.locator(".theory-proof-citation").count(), ["supports", "challenges"].includes(role) ? 5 : 0);
  }
  assert.deepEqual((await root.locator("[data-proof-dimension]").evaluateAll(nodes => nodes.map(node => node.dataset.proofDimension))).sort(), [...PROOF_DIMENSIONS].sort());
  for (const dimension of PROOF_DIMENSIONS) {
    const text = await root.locator(`[data-proof-dimension="${dimension}"]`).textContent();
    assert.match(text, /Inputs/i);
    assert(text.includes(proof.dimensions[dimension].rationale), "Inspectable rationale: " + dimension);
    for (const limitation of proof.dimensions[dimension].limitations) {
      assert(text.toLowerCase().includes(limitation.replaceAll("_", " ").toLowerCase()), "Inspectable limitation: " + dimension);
    }
  }
  for (const citation of CITATIONS_A) {
    const element = card(page, citation.id);
    assert.equal(await element.count(), 1);
    // textContent preserves exact newlines in the captured multi-verse quote.
    assert((await element.textContent()).includes(citation.quoted_snapshot), "Exact packaged quote: " + citation.id);
    assert((await element.textContent()).includes(citation.source_edition.source_id));
    assert((await element.textContent()).includes(citation.source_edition.version));
    assert((await element.textContent()).includes(citation.evidence_group.id));
  }
  assert((await card(page, JOHN.id).textContent()).includes("context-bundle:bsb-john10-22-30:v1"));
  assert.match(await card(page, MISSING_CONTEXT.id).textContent(), /missing|unavailable/i);
  assert.equal(proof.evidence_groups.length, 10);
  assert.equal(proof.evidence_groups.filter(group => group.id === "evidence-group:john:10:22:30").length, 1);
  assert.equal(proof.maturity.publishable_mature_score, false); assert.equal(proof.maturity.mature_pvs, null);
  assert(proof.maturity.failed_gates.includes("calibration_provisional"));
}

const judgments = { "Directness": "direct", "Theory fit": "exact", "Context fit": "consistent", "Textual / translation stability": "stable", "Review confidence": "reviewed" };
async function citationReview(page, citation, suffix, method = "pointer") {
  const element = card(page, citation.id);
  const summary = element.getByText("Review citation", { exact: true });
  if (!(await summary.evaluate(node => node.parentElement.open))) await activate(summary, method);
  for (const [label, value] of Object.entries(judgments)) {
    const field = element.getByLabel(label, { exact: true });
    if (label === "Context fit" && citation.context.status !== "available") {
      assert.equal(await field.inputValue(), "unavailable");
      const consistent = field.locator('option[value="consistent"]');
      assert(!(await consistent.count()) || await consistent.isDisabled(), "Unavailable capture cannot be reviewed as consistent");
    } else await field.selectOption(value);
    await element.getByLabel(label + " rationale", { exact: true }).fill("Explicit acceptance review " + suffix + ": " + label + ".");
  }
  const count = (await working(page)).citation_reviews.length;
  await activate(element.getByRole("button", { name: "Save review", exact: true }), method);
  await page.waitForFunction(previous => window.__readerCitations?.working.citation_reviews.length === previous + 1, count);
  await durable(page);
}

async function geometry(page, name, touch = false) {
  const result = await page.evaluate(() => {
    const root = document.querySelector(".theory-proof"), pane = document.querySelector("#detailPane");
    const controls = [...root.querySelectorAll("button, select, textarea, summary")].filter(element => {
      const rectangle = element.getBoundingClientRect();
      return rectangle.width && rectangle.height && getComputedStyle(element).visibility !== "hidden";
    }).map(element => ({ name: element.textContent?.slice(0, 80), width: element.getBoundingClientRect().width,
      height: element.getBoundingClientRect().height, overflow: element.scrollWidth - element.clientWidth }));
    return { overflow: document.documentElement.scrollWidth - innerWidth, paneOverflow: pane.scrollWidth - pane.clientWidth,
      contained: pane.contains(root), bars: document.querySelectorAll('[data-reader-command-bar="true"]').length,
      controls, reduced: matchMedia("(prefers-reduced-motion: reduce)").matches,
      forced: matchMedia("(forced-colors: active)").matches };
  });
  assert(result.contained, name + ": proof remains in existing Study pane");
  assert.equal(result.bars, 1, name + ": single Reader command bar");
  assert(result.overflow <= 1, name + ": document horizontal overflow");
  assert(result.paneOverflow <= 1, name + ": Study pane overflow");
  assert(result.controls.every(control => control.overflow <= 1), name + ": clipped form controls");
  if (touch) assert(result.controls.every(control => control.width >= 44 && control.height >= 44), name + ": coarse-pointer target below 44px");
  const directory = process.env.THEORY_PROOF_SCREENSHOT_DIR;
  if (directory) { mkdirSync(directory, { recursive: true }); await page.screenshot({ path: path.join(directory, name + ".png") }); }
  return result;
}

async function durableWorkflow(page) {
  for (const verse of [27, 28]) {
    await page.locator(`.verse-row[data-verse="${verse}"] .strong-token`).first().click();
    await page.waitForLoadState("networkidle");
  }
  await committedSelection(page);
  await page.locator("[data-study-workspace-width-cycle]").click();
  const before = await readerState(page);
  assert.equal(before.mode, "locked");
  const priorTitle = await page.locator("#detailTitle").textContent();
  const priorContent = await page.locator("#detailContent").textContent();
  await openProof(page, "keyboard", projectTheoryPicker(seededWorking, { profile: "lab" }).theory_ids);
  await preserved(page, before, "Review proof entry");
  await exactPresentation(page);
  await card(page, JOHN.id).locator("blockquote").click();
  await preserved(page, before, "Reading captured quote keeps committed Reader context");
  assert.equal(await page.locator("#detailBack").isEnabled(), true);
  await page.locator("#detailBack").click(); await settle(page);
  assert.equal(await page.locator("#detailTitle").textContent(), priorTitle);
  assert.equal(await page.locator("#detailContent").textContent(), priorContent, "Back restores prior Study content");
  await page.locator("#detailForward").click(); await page.locator(PROOF).waitFor({ state: "visible" });
  await preserved(page, before, "Back/Forward");

  const root = page.locator(PROOF);
  assert((await root.textContent()).includes(NOTICE));
  await activate(root.getByRole("button", { name: "Start bounded review", exact: true }), "keyboard");
  await page.waitForFunction(() => window.__readerCitations?.working.verification_plans.length === 1); await durable(page);
  let state = await working(page);
  const plan = state.verification_plans[0];
  assert.equal(plan.theory_version_id, VERSION_A.id); assert.equal(plan.expected.length, 10);
  assert.equal(plan.provenance.authority, "explicit_review");
  assert.equal(state.citation_reviews.length, 0, "Creating bounded scope invents no citation review");
  assert((await root.textContent()).includes(plan.id));
  await preserved(page, before, "Start bounded review");

  await citationReview(page, JOHN, "first", "keyboard");
  await preserved(page, before, "Citation review save");
  await citationReview(page, JOHN, "revision");
  await preserved(page, before, "Citation review revision");
  state = await working(page);
  assert.equal(state.citation_reviews.length, 2);
  assert.equal(state.citation_reviews[1].supersedes_id, state.citation_reviews[0].id);
  assert.equal(state.citation_reviews[1].revision, 2);
  assert.deepEqual(state.citation_reviews[1].citation_snapshot, JOHN);
  const savedJudgments = card(page, JOHN.id).locator("details").filter({ has: page.getByText("Read saved judgments", { exact: true }) });
  await savedJudgments.locator("summary").click();
  assert.equal(await savedJudgments.locator("dt").count(), Object.keys(state.citation_reviews[1].judgments).length);
  for (const judgment of Object.values(state.citation_reviews[1].judgments)) {
    assert((await savedJudgments.innerText()).includes(judgment.rationale));
  }
  assert(!(await savedJudgments.innerText()).includes("Explicit acceptance review first:"));
  await citationReview(page, MISSING_CONTEXT, "missing-context");
  assert.equal((await projection(page)).assessments.find(assessment => assessment.citation_id === MISSING_CONTEXT.id).dimensions.context_fit.value, "unavailable");

  const group = root.locator('.theory-proof-group[data-evidence-group-id="evidence-group:john:10:22:30"]');
  await group.getByText("Review independence", { exact: true }).click();
  await group.getByLabel("State", { exact: true }).selectOption("candidate_independent");
  await group.getByLabel("Rationale", { exact: true }).fill("Candidate grouping only; distinct references do not establish independence.");
  await group.getByRole("button", { name: "Save independence", exact: true }).click(); await durable(page);
  assert.equal((await working(page)).evidence_group_reviews.at(-1).state, "candidate_independent");
  if (!(await group.getByLabel("State", { exact: true }).isVisible())) await group.getByText("Review independence", { exact: true }).click();
  await group.getByLabel("State", { exact: true }).selectOption("reviewed_independent");
  await group.getByLabel("Rationale", { exact: true }).fill("Explicit synthetic acceptance review of this consolidated unit only.");
  await group.getByRole("button", { name: "Save independence", exact: true }).click(); await durable(page);
  state = await working(page);
  assert.equal(state.evidence_group_reviews.length, 2);
  assert.equal(state.evidence_group_reviews[1].state, "reviewed_independent");
  assert(state.evidence_group_reviews[1].unit_id);
  assert.equal(state.evidence_group_reviews[1].supersedes_id, state.evidence_group_reviews[0].id);
  await preserved(page, before, "Independence reviews");

  const counter = root.locator("[data-proof-counter]");
  assert.match(await counter.textContent(), /expected/i); assert.match(await counter.textContent(), /present/i);
  assert.match(await counter.textContent(), /missing/i); assert.match(await counter.textContent(), /unreviewed/i);
  await counter.getByLabel("Counterevidence status", { exact: true }).selectOption("reviewed");
  await counter.getByLabel("Counterevidence rationale", { exact: true }).fill("Explicit bounded counterevidence review; no exhaustive canon claim.");
  await counter.getByRole("button", { name: "Save counterevidence", exact: true }).click(); await durable(page);
  await preserved(page, before, "Counterevidence review");
  const reviewedProof = await projection(page);
  assert.equal(reviewedProof.counterevidence_coverage.expected_group_ids.length, 5);
  assert.equal(reviewedProof.counterevidence_coverage.present_group_ids.length, 5);
  assert.equal(reviewedProof.counterevidence_coverage.missing_group_ids.length, 0);
  assert.equal(reviewedProof.counterevidence_coverage.unreviewed_group_ids.length, 5);
  assert.equal(reviewedProof.counterevidence_coverage.review.status, "reviewed");
  assert.equal(reviewedProof.maturity.mature_pvs, null); assert.equal(reviewedProof.maturity.publishable_mature_score, false);
  await geometry(page, "proof-desktop-reviewed");

  state = await working(page);
  const saved = await persisted(page);
  assert.equal(saved.version, 3); assert.deepEqual(saved.working_set, state);
  for (const key of ["proof", "generated_proof", "calculation", "mature_pvs", "collecting"]) assert.equal(Object.hasOwn(saved.working_set, key), false);
  await page.reload(); await ready(page);
  assert.deepEqual(await working(page), state, "Reload preserves all evidence, plans, review history and provenance exactly");
  assert.equal((await snapshot(page)).collecting, false);
  await openProof(page);
  assert.deepEqual(await projection(page), reviewedProof, "Rendered reopened proof consumes restored durable reviews");
  const history = root.locator("[data-proof-history]");
  assert.equal(await history.count(), 1);
  assert.equal(await history.getAttribute("open"), null, "History is secondary and initially collapsed");

  // Mutate through the unchanged real Reader citation workflow, not a test-only
  // review/session write. Verse 1 is outside the accepted John 10:22-30 scene.
  await page.locator('.verse-row[data-verse="1"]').hover();
  await page.locator('.verse-row[data-verse="1"] .verse-study-button').click();
  await page.locator('.reader-citation-verse-tools [data-reader-citation-action="verse"]').click();
  const picker = page.locator(".reader-citation-picker[open]");
  await picker.locator(`[data-theory-id="${THEORY_A}"]`).click(); await durable(page);
  await page.locator(".reader-citation-feedback:not([hidden])").getByRole("button", { name: "Change", exact: true }).click();
  await page.locator(".reader-citation-roles").getByRole("button", { name: "Challenges", exact: true }).click(); await durable(page);
  assert.equal((await working(page)).citations.length, 21);
  await openProof(page);
  assert.equal((await working(page)).verification_plans.length, 1, "Evidence mutations never silently rewrite the bounded plan");
  const refresh = root.getByRole("button", { name: "Refresh review scope", exact: true });
  await refresh.click(); await durable(page);
  state = await working(page);
  assert.equal(state.verification_plans.length, 2);
  assert.equal(state.verification_plans[1].revision, 2);
  assert.equal(state.verification_plans[1].supersedes_id, plan.id);
  assert.equal(state.verification_plans[1].expected.length, 11);
  const stale = await projection(page);
  assert.equal(stale.review_state.applicable_review_ids.length, 0);
  assert(stale.review_state.stale_reviews.length >= 4);
  assert(stale.review_state.stale_reviews.every(review => review.reasons.includes("plan_version_changed")));
  const staleHistory = root.locator("[data-proof-history]");
  await staleHistory.locator("summary").click();
  assert.equal(await card(page, JOHN.id).getByText("Read saved judgments", { exact: true }).count(), 0);
  assert.match(await staleHistory.textContent(), /plan.version.changed|plan version changed/i);
  for (const review of state.citation_reviews) assert((await staleHistory.textContent()).includes(review.id), "Prior citation review remains inspectable: " + review.id);
  await card(page, JOHN.id).getByText("Review citation", { exact: true }).click();
  assert.notEqual(await card(page, JOHN.id).getByLabel("Review confidence", { exact: true }).inputValue(), "reviewed", "Stale review is not prefilled as current");
  assert.equal(await card(page, JOHN.id).getByLabel("Directness rationale", { exact: true }).inputValue(), "", "Stale rationale is not silently reused");
  await page.reload(); await ready(page); await openProof(page);
  assert.deepEqual(await projection(page), stale, "Plan revision and stale classification survive reload");
  assert.deepEqual(await working(page), state);

  // A removed historical version must not throw through a recovery notification.
  // This isolated view-adapter probe supplies real domain working sets; it does
  // not alter the app's saved authority or add a production test control.
  await page.evaluate(async () => {
    const { createTheoryProofView } = await import("/src/views/theory-proof-view.js");
    const { applyTheoryCommand } = await import("/src/theory-working-set.js");
    const original = window.__readerCitations;
    const revised = applyTheoryCommand(original.working, { id: "command:proof-recovery-probe", type: "revise_theory",
      theory_id: original.working.theories[0].id, statement: "A revised version used only for recovery acceptance." }, { profile: "lab" });
    let current = { ...original, working: revised }, listener;
    const show = createTheoryProofView({ state: {} }, { getSnapshot: () => current, subscribe: fn => { listener = fn; } });
    show(revised.theory_versions.at(-1).id, document.querySelector("#reviewProof"));
    current = original;
    listener(current);
    if (!document.querySelector(".theory-proof")?.textContent.includes("Theory version unavailable")) throw new Error("Removed-version proof must fail recoverably");
  });
}

async function responsiveWorkflow(page, name, touch) {
  await openProof(page, touch ? "touch" : "keyboard", projectTheoryPicker(seededWorking, { profile: "lab" }).theory_ids);
  await exactPresentation(page);
  await activate(page.locator(PROOF).getByRole("button", { name: "Start bounded review", exact: true }), touch ? "touch" : "keyboard"); await durable(page);
  await citationReview(page, JOHN, name, touch ? "touch" : "keyboard");
  const result = await geometry(page, name, touch);
  if (name.includes("forced")) assert(result.forced);
  if (name.includes("reduced")) assert(result.reduced);
  if (touch) {
    // Existing mobile Study drawer owns dismissal and recoverable focus.
    await page.keyboard.press("Escape"); await settle(page);
    assert(await page.locator("#reviewProof").evaluate(element => document.activeElement === element), "Mobile drawer dismissal returns to Review proof");
    await openProof(page, "touch");
    assert.equal((await working(page)).citation_reviews.length, 1);
  }
}

export async function runTheoryProofInteractionTests() {
  const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  assert(executablePath, "Microsoft Edge is required");
  const { server, url } = await startStaticAppServer({ port: 0 });
  let browser; const results = [];
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    for (const entry of [
      { name: "stable-desktop", stable: true, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
      { name: "desktop-light-durable", full: true, viewport: { width: 1280, height: 900 }, colorScheme: "light" },
      { name: "narrow-dark", viewport: { width: 820, height: 900 }, colorScheme: "dark" },
      { name: "mobile-dark-touch", viewport: { width: 390, height: 844 }, colorScheme: "dark", isMobile: true, hasTouch: true },
      { name: "forced-colors-reduced-motion", viewport: { width: 1024, height: 800 }, colorScheme: "light", forcedColors: "active", reducedMotion: "reduce" },
    ]) {
      const { name, stable, full, ...options } = entry;
      const context = await browser.newContext(options);
      try {
        await instrument(context);
        const page = await context.newPage(), healthy = health(page, url);
        await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, "stable");
        assert.equal(await snapshot(page), null);
        assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), [], "Stable performs no theory/review store access");
        assert.equal(await page.locator("#reviewProof, .theory-proof, [data-proof-lane], [data-proof-dimension]").count(), 0, "Stable has no review entry, placeholder or view");
        await seed(page);
        if (stable) {
          await page.reload(); await ready(page, "stable");
          assert.equal(await snapshot(page), null); assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), []);
          assert.equal(await page.locator("#reviewProof, .theory-proof").count(), 0);
          assert.deepEqual(await persisted(page), envelope, "Stable leaves existing Lab evidence/review authority untouched");
        } else {
          await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
          assert.deepEqual(await working(page), { ...seededWorking, schema_version: 3, import_origin: null },
            "V2 acceptance scenario migrates with every evidence/review field unchanged");
          assert.equal(await page.locator("#reviewProof").getAttribute("data-feature-id"), "theory-collector");
          assert(await page.locator("#reviewProof").evaluate(element => element.closest('[data-reader-command-bar="true"]') === document.querySelector("#collectCitations")?.closest('[data-reader-command-bar="true"]')));
          if (full) await durableWorkflow(page);
          else await responsiveWorkflow(page, name, options.hasTouch === true);
        }
        healthy(); results.push({ name, status: "PASS" });
      } finally { await context.close(); }
    }
    console.log(JSON.stringify({ suite: "Lab rendered proof/review", status: "PASS", browser: "Microsoft Edge", actualBrowserZoom: false, results }, null, 2));
    return results;
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runTheoryProofInteractionTests();
