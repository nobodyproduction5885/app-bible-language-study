#!/usr/bin/env node
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";

import { createReviewMigrationFixture } from "../../tests/theory-verification-reviews.mjs";
import { serializeTheoryWorkingSet } from "../src/theory-persistence.js";

const STORE = "theoryWorkingSet", FALLBACK = "bibleapp:lab:theory-working-set:v1";
const THEORY_A = "theory:salvation-security:a";
const MENU = ".selection-action-menu:not([hidden])";
const FEEDBACK = ".reader-citation-feedback:not([hidden])";
const ROW = ".reader-collector-row:not([hidden])";
const snapshot = page => page.evaluate(() => window.__readerCitations);

function health(page, origin) {
  const failures = [];
  page.on("console", message => { if (message.type() === "error") failures.push("console: " + message.text()); });
  page.on("pageerror", error => failures.push("page: " + error.message));
  page.on("requestfailed", request => failures.push("request: " + request.url() + " " + request.failure()?.errorText));
  page.on("response", response => { if (response.url().startsWith(origin) && response.status() >= 400) failures.push("http: " + response.status() + " " + response.url()); });
  return () => assert.deepEqual(failures, [], "Browser console/page/request health");
}

async function installInstrumentation(context, fallback = false) {
  await context.addInitScript(({ fallback }) => {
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
        const key = value?.name ?? value;
        if (key === "theoryWorkingSet") window.__theoryAccesses.push({ backend: "indexedDB", method, key, database: this.transaction.db.name });
        return original.call(this, value, ...args);
      };
    }
    if (fallback) Object.defineProperty(window, "indexedDB", { configurable: true, value: undefined });
  }, { fallback });
}

async function ready(page, profile = "lab", status = "saved") {
  await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 10" &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") && document.querySelectorAll(".strong-token").length > 0);
  if (profile === "lab") await durable(page, status);
  await page.waitForLoadState("networkidle");
}

async function durable(page, status = "saved") {
  await page.waitForFunction(expected => window.__readerCitations?.persistence?.status === expected, status);
  return snapshot(page);
}

async function persisted(page, fallback = false, database = "bibleapp-lab") {
  return page.evaluate(async ({ fallback, database }) => {
    if (fallback) return localStorage.getItem("bibleapp:lab:theory-working-set:v1");
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(database, 2);
      request.onsuccess = () => {
        const db = request.result, transaction = db.transaction("user_stores", "readonly");
        let value = null;
        const read = transaction.objectStore("user_stores").get("theoryWorkingSet");
        read.onsuccess = () => { value = read.result?.value ?? null; };
        transaction.oncomplete = () => { db.close(); resolve(value); };
        transaction.onerror = () => { db.close(); reject(transaction.error); };
      };
      request.onerror = () => reject(request.error);
    });
  }, { fallback, database });
}

async function seed(page, value, fallback) {
  await page.evaluate(async ({ value, fallback }) => {
    if (fallback) { localStorage.setItem("bibleapp:lab:theory-working-set:v1", value); return; }
    await new Promise((resolve, reject) => {
      const request = indexedDB.open("bibleapp-lab", 2);
      request.onupgradeneeded = () => request.result.createObjectStore("user_stores", { keyPath: "name" });
      request.onsuccess = () => {
        const db = request.result, transaction = db.transaction("user_stores", "readwrite");
        transaction.objectStore("user_stores").put({ name: "theoryWorkingSet", value });
        transaction.oncomplete = () => { db.close(); resolve(); };
        transaction.onerror = () => { db.close(); reject(transaction.error); };
      };
      request.onerror = () => reject(request.error);
    });
  }, { value, fallback });
}

async function stableAuthority(page, fallback) {
  return page.evaluate(async ({ fallback }) => {
    const { STABLE_STORAGE_IDENTITIES: stable } = await import("/src/platform/storage-identities.js");
    const local = Object.fromEntries(Object.values(stable.localStorageKeys).map(key => [key, localStorage.getItem(key)]));
    if (fallback) return { local, indexed: null };
    const indexed = await new Promise((resolve, reject) => {
      const request = indexedDB.open(stable.userDatabase, stable.userDatabaseVersion);
      request.onsuccess = () => {
        const db = request.result, transaction = db.transaction(stable.userObjectStore, "readonly");
        let records;
        const read = transaction.objectStore(stable.userObjectStore).getAll(); read.onsuccess = () => { records = read.result; };
        transaction.oncomplete = () => { db.close(); resolve(records); };
        transaction.onerror = () => { db.close(); reject(transaction.error); };
      };
      request.onerror = () => reject(request.error);
    });
    return { local, indexed };
  }, { fallback });
}

async function choose(page) {
  const picker = page.locator(".reader-citation-picker[open]");
  await picker.waitFor({ state: "visible" });
  await picker.locator(`[data-theory-id="${THEORY_A}"]`).click();
  await picker.waitFor({ state: "hidden" });
}

async function wholeVerse(page, verse, collecting = false) {
  const row = page.locator(`.verse-row[data-verse="${verse}"]`);
  await row.hover(); await row.locator(".verse-study-button").click();
  const action = page.locator('.reader-citation-verse-tools [data-reader-citation-action="verse"]');
  await action.waitFor({ state: "visible" });
  assert.equal(await action.textContent(), collecting ? "Add citation" : "Cite");
  await action.click();
  if (!collecting) await choose(page);
}

async function selectText(page, verse, start, end) {
  const body = page.locator(`.verse-row[data-verse="${verse}"] .verse-body`);
  await body.scrollIntoViewIfNeeded();
  await body.locator(".strong-token").first().focus();
  const quote = await body.evaluate((node, offsets) => {
    function point(offset) {
      const segment = [...node.querySelectorAll("[data-verse-char-start][data-verse-char-end]")]
        .find(item => Number(item.dataset.verseCharStart) <= offset && Number(item.dataset.verseCharEnd) >= offset);
      if (!segment) throw new Error("Missing canonical Scripture offset: " + offset);
      const walker = document.createTreeWalker(segment, NodeFilter.SHOW_TEXT);
      let remaining = offset - Number(segment.dataset.verseCharStart), text;
      while ((text = walker.nextNode())) { if (remaining <= text.length) return [text, remaining]; remaining -= text.length; }
      throw new Error("Missing source text node");
    }
    const range = document.createRange(); range.setStart(...point(offsets.start)); range.setEnd(...point(offsets.end));
    const selection = getSelection(); selection.removeAllRanges(); selection.addRange(range); return selection.toString();
  }, { start, end });
  await page.keyboard.press("Shift");
  await page.locator(MENU).waitFor({ state: "visible" });
  return quote;
}

async function portableExclusion(page, fallback) {
  const before = await persisted(page, fallback);
  await page.evaluate(async ({ fallback }) => {
    const stores = await import("/src/stores.js");
    const { createBrowserUserStorageAdapter } = await import("/src/platform/browser-user-storage.js");
    const adapter = createBrowserUserStorageAdapter({ profileId: "lab", localStorage,
      indexedDb: fallback ? null : indexedDB });
    const state = { translationId: "bsb" };
    await stores.initStores(state, adapter);
    const exported = stores.createUserDataExport(state);
    if (exported.kind !== "bibleapp:user-data" || exported.version !== 3) throw new Error("Portable schema changed");
    if (JSON.stringify(exported).includes("theoryWorkingSet") || JSON.stringify(exported).includes("bibleapp:lab-theory-state")) throw new Error("Theory leaked into portable export");
    window.__theoryAccesses = [];
    for (const mode of ["merge", "replace"]) { adapter.beginRecovery(); stores.importUserData(state, exported, mode); }
    await adapter.flush();
    if (window.__theoryAccesses.length) throw new Error("Portable v3 imports accessed theory authority");
  }, { fallback });
  assert.deepEqual(await persisted(page, fallback), before, "Portable v3 merge/replace preserve theory authority exactly");
}

async function persistedWorkflow(browser, url, fallback) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installInstrumentation(context, fallback);
  const page = await context.newPage(), healthy = health(page, url);
  try {
    await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, "stable");
    assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), []);
    if (fallback) await page.evaluate(async () => {
      const { STABLE_STORAGE_IDENTITIES: stable } = await import("/src/platform/storage-identities.js");
      localStorage.setItem(stable.localStorageKeys.tags, JSON.stringify({ version: 1, slice_d_isolation_marker: "stable" }));
    });
    const stableBefore = await stableAuthority(page, fallback);
    await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
    let state = await snapshot(page);
    assert.equal(state.working.theories.length, 2); assert.equal(state.working.citations.length, 0);
    assert.equal(state.working.command_log.length, 2); assert.equal(state.collecting, false);
    await wholeVerse(page, 27); await durable(page);
    await page.locator(FEEDBACK).getByRole("button", { name: "Change", exact: true }).click();
    await page.locator(".reader-citation-roles").getByRole("button", { name: "Challenges", exact: true }).click(); await durable(page);
    await page.locator("#collectCitations").click(); await choose(page);
    await page.locator(ROW).getByRole("button", { name: "Context", exact: true }).click();
    await durable(page);
    assert.equal(await page.evaluate(() => document.activeElement?.dataset.role), "contextualizes",
      "Asynchronous durability confirmation preserves the active collector role focus");
    const quote = await selectText(page, 28, 1, 13);
    await page.locator(`${MENU} [data-reader-citation-action]`).click(); await durable(page);
    state = await snapshot(page);
    assert.equal(state.collecting, true); assert.equal(state.working.citations.length, 2);
    assert.equal(state.working.citations[0].role, "challenges");
    const selected = state.working.citations.find(citation => citation.target.target_type === "text_span");
    assert.equal(selected.quoted_snapshot, quote); assert.equal(selected.role, "contextualizes");
    assert.equal(selected.target.anchor.char_start, 1); assert.equal(selected.target.anchor.char_end, 13);
    assert.equal(new Set(state.working.citations.map(citation => citation.evidence_group.id)).size, 1);
    assert(state.working.citations.every(citation => citation.evidence_group.id === "evidence-group:john:10:22:30"));
    assert(state.working.citations.every(citation => citation.context.bundle_ids.includes("context-bundle:bsb-john10-22-30:v1")));
    const raw = await persisted(page, fallback), envelope = fallback ? JSON.parse(raw) : raw;
    assert.equal(envelope.kind, "bibleapp:lab-theory-state"); assert.equal(envelope.version, 3); assert.equal(envelope.profile, "lab");
    assert.equal(Object.hasOwn(envelope, "collecting"), false); assert.equal(Object.hasOwn(envelope.working_set, "collecting"), false);
    assert.deepEqual(envelope.working_set, state.working, "One complete persisted value contains the exact accepted working set");
    const expected = state.working;
    await page.reload(); await ready(page);
    state = await snapshot(page);
    assert.deepEqual(state.working, expected, "Reload must restore every field, capture snapshot, provenance and mutation history exactly");
    assert.equal(state.collecting, false); assert.equal(await page.locator(ROW).count(), 0);
    assert.equal(state.working.active_role, "contextualizes");
    await page.getByRole("button", { name: "Undo citation change", exact: true }).click(); await durable(page);
    state = await snapshot(page);
    assert.equal(state.working.citations.length, 1, "Rehydrated undo removes the pre-reload add");
    assert.equal(state.working.command_log.at(-1).command.id, "command:reader-citation:" + (expected.command_log.length + 1));
    assert.equal(state.working.command_log.at(-1).command.type, "undo_citation_mutation");
    assert.equal(state.working.citations[0].role, "challenges");
    assert.equal(await page.locator(FEEDBACK).count(), 0, "History Undo clears stale confirmation actions");
    await page.reload(); await ready(page);
    await page.getByRole("button", { name: "Undo citation change", exact: true }).click(); await durable(page);
    state = await snapshot(page);
    assert.equal(state.working.citations.length, 1); assert.equal(state.working.citations[0].role, "supports",
      "A second restart retains the coherent prior citation reference for undoing its role change");
    await portableExclusion(page, fallback);
    assert.deepEqual(await stableAuthority(page, fallback), stableBefore,
      "All Lab writes, reloads, undo and v3 imports leave Stable IndexedDB and fallback authority unchanged");
    const retained = await persisted(page, fallback);
    await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, "stable");
    assert.equal(await snapshot(page), null, "Stable never initializes a theory controller");
    assert.equal(await page.locator("#collectCitations, .reader-collector-row, .reader-citation-picker, .reader-citation-feedback").count(), 0);
    assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), [], "Stable performs no theory read/write");
    assert.deepEqual(await persisted(page, fallback), retained, "Stable startup preserves the Lab theory authority");
    if (!fallback) assert.equal(await persisted(page, false, "bibleapp"), null, "Stable IndexedDB has no theory store record");
    assert.equal(await page.evaluate(() => Object.keys(localStorage).some(key => key.includes("theory") && key !== "bibleapp:lab:theory-working-set:v1")), false);
    healthy(); return envelope;
  } finally { await context.close(); }
}

async function corruptedWorkflow(browser, url, value, fallback, name, seedFallback = fallback) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installInstrumentation(context, fallback);
  const page = await context.newPage(), healthy = health(page, url);
  try {
    // Stable establishes the isolated origin without accessing the Lab store.
    await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, "stable");
    assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), []);
    await seed(page, value, seedFallback);
    await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page, "lab", "blocked");
    let state = await snapshot(page);
    assert.equal(state.working.theories.length, 2); assert.equal(state.working.citations.length, 0);
    assert.equal(state.collecting, false); assert(state.persistence.diagnostic, name + ": explicit persistence diagnostic required");
    assert.deepEqual(await persisted(page, seedFallback), value, name + ": malformed authority must remain byte/value-identical");
    await wholeVerse(page, 27); await durable(page, "blocked");
    assert.equal((await snapshot(page)).working.citations.length, 1, "Safe seeded in-memory Lab interaction still works");
    assert.deepEqual(await persisted(page, seedFallback), value, name + ": safe in-memory use cannot overwrite preserved authority");
    await page.reload(); await ready(page, "lab", "blocked");
    assert.equal((await snapshot(page)).working.citations.length, 0);
    assert.deepEqual(await persisted(page, seedFallback), value, name + ": restart cannot overwrite malformed authority");
    await page.getByRole("button", { name: "Reset Lab theories", exact: true }).click(); await durable(page);
    const replacementRaw = await persisted(page, fallback), replacement = fallback ? JSON.parse(replacementRaw) : replacementRaw;
    assert.equal(replacement.kind, "bibleapp:lab-theory-state"); assert.equal(replacement.version, 3); assert.equal(replacement.profile, "lab");
    assert.equal(replacement.working_set.theories.length, 2); assert.equal(replacement.working_set.citations.length, 0);
    await page.reload(); await ready(page);
    assert.deepEqual((await snapshot(page)).working, replacement.working_set, name + ": explicit recovered state survives restart");
    assert.equal((await snapshot(page)).persistence.diagnostic, null);
    healthy();
  } finally { await context.close(); }
}

async function durableReviewMigrationWorkflow(browser, url, fallback) {
  const legacy = serializeTheoryWorkingSet(createReviewMigrationFixture(), { profile: "lab" });
  const reviewFields = ["verification_plans", "current_verification_plans", "citation_reviews", "evidence_group_reviews", "counterevidence_reviews", "review_history"];
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  await installInstrumentation(context, fallback);
  const page = await context.newPage(), healthy = health(page, url);
  try {
    await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, "stable");
    assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), []);
    const stableBefore = await stableAuthority(page, fallback);
    await seed(page, fallback ? JSON.stringify(legacy) : legacy, fallback);
    await page.goto(`${url}/?profile=lab#/read/bsb/john/10/27`); await ready(page);
    let current = await snapshot(page);
    assert.equal(current.working.schema_version, 3);
    assert.equal(current.collecting, false);
    for (const [key, value] of Object.entries(legacy.working_set)) if (key !== "schema_version") {
      assert.deepEqual(current.working[key], value, `V1 migration preserves ${key}`);
    }
    for (const field of reviewFields) assert.deepEqual(current.working[field], [], "Migration creates no review authority: " + field);
    const migrationWrites = await page.evaluate(() => window.__theoryAccesses.filter(entry => ["put", "setItem"].includes(entry.method)));
    assert.equal(migrationWrites.length, 1, "Validated V1 migration commits one complete replacement");
    const migratedRaw = await persisted(page, fallback), migrated = fallback ? JSON.parse(migratedRaw) : migratedRaw;
    assert.equal(migrated.version, 3); assert.deepEqual(migrated.working_set, current.working);

    const reviewed = await page.evaluate(async ({ fallback }) => {
      const sessionModule = "/src/reader-citation-persistence.js";
      const storageModule = "/src/platform/browser-user-storage.js";
      const contractModule = "/src/theory-verification-contract.js";
      const proofModule = "/src/theory-generated-proof.js";
      const targetModule = "/src/semantic-targets.js";
      const { createPersistentReaderCitationSession } = await import(sessionModule);
      const { createBrowserUserStorageAdapter } = await import(storageModule);
      const { consolidateEvidenceGroups } = await import(contractModule);
      const { projectGeneratedTheoryProof } = await import(proofModule);
      const { createVerseRangeTarget } = await import(targetModule);
      const adapter = createBrowserUserStorageAdapter({ profileId: "lab", localStorage, indexedDb: fallback ? null : indexedDB });
      const stores = await import("/src/stores.js");
      await stores.initStores({ translationId: "bsb" }, adapter);
      const session = await createPersistentReaderCitationSession({ profile: "lab", storage: adapter });
      const initial = session.getSnapshot().working;
      if (adapter.status().backend !== (fallback ? "localStorage" : "indexedDB")) throw new Error("Acceptance adapter selected the wrong storage backend");
      if (!initial.citations.length) throw new Error("Review session lacks migrated citation");
      const citation = initial.citations[0], version = citation.theory_version_id;
      const provenance = { authority: "explicit_review", source_id: "test:edge-local-review", version: "1",
        rationale: "Explicit synthetic local review for persistence acceptance; no exegesis or calibration claim." };
      const expected = [{ evidence_group_id: citation.evidence_group.id,
        scope: createVerseRangeTarget({ translation_id: citation.target.translation_id, reference: citation.evidence_group.reference }),
        target: citation.target, role: citation.role }];
      const judgments = Object.fromEntries(Object.entries({ directness: "direct", theory_fit: "exact", context_fit: "consistent",
        textual_stability: "stable", review_confidence: "reviewed" }).map(([key, value]) => [key, { value, rationale: "Explicit synthetic exact-capture judgment." }]));
      let lastCommand;
      const dispatch = (type, values) => {
        lastCommand = { id: "command:edge-review:" + (session.getSnapshot().working.command_log.length + 1), type, ...values };
        return session.execute(lastCommand);
      };
      dispatch("create_verification_plan", { plan_id: "plan:edge-review", theory_version_id: version, expected, provenance });
      let plan = "plan:edge-review:v1";
      const citationReview = () => dispatch("review_citation", { theory_version_id: version, plan_version_id: plan,
        citation_id: citation.id, citation_snapshot: citation, judgments, provenance });
      const groupReview = () => {
        const group = consolidateEvidenceGroups(session.getSnapshot().working.citations.filter(entry => entry.theory_version_id === version), expected)[0];
        dispatch("review_evidence_group", { theory_version_id: version, plan_version_id: plan, evidence_group_id: group.id,
          group_snapshot: group, state: "reviewed_independent", unit_id: "unit:edge-reviewed-john", rationale: "Synthetic explicit group review.", provenance });
      };
      const counterReview = () => dispatch("review_counterevidence", { theory_version_id: version, plan_version_id: plan,
        status: "reviewed", rationale: "Synthetic explicit counterevidence review for the exact plan and evidence.", provenance });
      citationReview(); citationReview(); groupReview(); counterReview();
      dispatch("revise_verification_plan", { plan_version_id: plan, expected,
        provenance: { ...provenance, version: "2", rationale: "Explicit immutable plan revision for browser persistence acceptance." } });
      const stale = projectGeneratedTheoryProof(session.getSnapshot().working, version, { profile: "lab" }).review_state;
      if (stale.applicable_review_ids.length !== 0 || stale.stale_reviews.length !== 3) throw new Error("Plan revision reused prior reviews");
      plan = "plan:edge-review:v2";
      citationReview(); groupReview(); counterReview();
      await session.flush();
      const beforeReplay = session.getSnapshot().working;
      window.__theoryAccesses = [];
      session.execute(lastCommand); await session.flush();
      if (session.getSnapshot().working !== beforeReplay || window.__theoryAccesses.some(entry => ["put", "setItem"].includes(entry.method))) {
        throw new Error("Identical command replay rewrote durable authority");
      }
      session.collect(initial.theories[0].id); await session.flush();
      const working = session.getSnapshot().working;
      const proof = projectGeneratedTheoryProof(working, version, { profile: "lab" });
      return { working, proof, version, collecting: session.getSnapshot().collecting };
    }, { fallback });
    assert.equal(reviewed.collecting, true);
    assert.equal(reviewed.working.verification_plans.length, 2);
    assert.equal(reviewed.working.citation_reviews.length, 3);
    assert.equal(reviewed.working.evidence_group_reviews.length, 2);
    assert.equal(reviewed.working.counterevidence_reviews.length, 2);
    assert.equal(reviewed.working.review_history.length, 9);
    assert.equal(reviewed.proof.review_state.plan_version_id, "plan:edge-review:v2");
    assert.equal(reviewed.proof.review_state.applicable_review_ids.length, 3);
    assert.equal(reviewed.proof.assessments[0].dimensions.review_confidence.value, "reviewed");
    assert.equal(reviewed.proof.maturity.publishable_mature_score, false);
    assert.equal(reviewed.proof.maturity.mature_pvs, null);
    assert(reviewed.proof.maturity.failed_gates.includes("calibration_provisional"));
    const reviewedRaw = await persisted(page, fallback), envelope = fallback ? JSON.parse(reviewedRaw) : reviewedRaw;
    assert.deepEqual(envelope.working_set, reviewed.working);
    for (const field of ["proof", "generated_proof", "calculation", "mature_pvs", "collecting"]) {
      assert.equal(Object.hasOwn(envelope.working_set, field), false, "Derived or transient data is not persisted: " + field);
    }
    await page.reload(); await ready(page);
    current = await snapshot(page);
    assert.equal(current.collecting, false);
    assert.deepEqual(current.working, reviewed.working, "Actual Reader reload preserves all plans, reviews, revisions, evidence and history");
    const restoredProof = await page.evaluate(async version => {
      const modulePath = "/src/theory-generated-proof.js";
      const { projectGeneratedTheoryProof } = await import(modulePath);
      return projectGeneratedTheoryProof(window.__readerCitations.working, version, { profile: "lab" });
    }, reviewed.version);
    assert.deepEqual(restoredProof, reviewed.proof, "Restored factory state supplies the exact generated proof without transient reviews");
    assert.equal(await page.locator("[data-review-action], [data-proof-score]").count(), 0, "This authority gate introduces no review or score UI");
    await portableExclusion(page, fallback);
    assert.deepEqual(await stableAuthority(page, fallback), stableBefore);
    const retained = await persisted(page, fallback);
    await page.goto(`${url}/#/read/bsb/john/10/27`); await ready(page, "stable");
    assert.equal(await snapshot(page), null);
    assert.deepEqual(await page.evaluate(() => window.__theoryAccesses), [], "Stable never accesses migrated review authority");
    assert.deepEqual(await persisted(page, fallback), retained);
    healthy();
  } finally { await context.close(); }
}

export async function runReaderCitationPersistenceTests() {
  const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  assert(executablePath, "Microsoft Edge is required");
  const { server, url } = await startStaticAppServer({ port: 0 });
  let browser; const results = [];
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const envelope = await persistedWorkflow(browser, url, false);
    results.push({ name: "IndexedDB Reader restart/undo/portable exclusion/Stable isolation", status: "PASS" });
    await persistedWorkflow(browser, url, true);
    results.push({ name: "localStorage fallback Reader restart/undo/portable exclusion/Stable isolation", status: "PASS" });
    for (const fallback of [false, true]) {
      await durableReviewMigrationWorkflow(browser, url, fallback);
      results.push({ name: `${fallback ? "Fallback" : "IndexedDB"} V1 migration/durable reviews/reload/proof/portable exclusion`, status: "PASS" });
    }
    for (const [name, value, fallback, seedFallback = fallback] of [
      ["malformed fallback JSON", "{preserve malformed theory JSON", true],
      ["malformed fallback with IndexedDB available", "{preserve malformed fallback before migration", false, true],
      ["future version", { ...envelope, version: 4 }, false],
      ["foreign profile", { ...envelope, profile: "stable" }, false],
      ["malformed IDB value", false, false],
    ]) {
      await corruptedWorkflow(browser, url, value, fallback, name, seedFallback); results.push({ name: name + " preservation and explicit recovery", status: "PASS" });
    }
    console.log(JSON.stringify({ suite: "Reader citation persistence and Slice E durable review migration", status: "PASS", browser: "Edge", results }, null, 2));
    return results;
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runReaderCitationPersistenceTests();
