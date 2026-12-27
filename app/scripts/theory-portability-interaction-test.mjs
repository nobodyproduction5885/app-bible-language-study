#!/usr/bin/env node
// Maintained Edge acceptance for semantic theory/review portability in My Data.
import assert from "node:assert/strict";
import { existsSync, readFileSync, mkdirSync } from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { createReviewMigrationFixture } from "../../tests/theory-verification-reviews.mjs";
import { createTheoryWorkingSet, applyTheoryCommand, upgradeTheoryWorkingSet } from "../src/theory-working-set.js";
import { serializeReviewedTheoryWorkingSet } from "../src/theory-review-persistence.js";
import { consolidateEvidenceGroups } from "../src/theory-verification-contract.js";
import { createJohn10ContextFixture } from "../src/biblical-context/john10-fixture.js";
import { createVerseTarget, createVerseRangeTarget } from "../src/semantic-targets.js";
import { compactUserDataBackup } from "../src/portable-backup.js";

const lab = { profile: "lab" };
const json = relative => JSON.parse(readFileSync(new URL(relative, import.meta.url), "utf8"));
const john = json("../data/verses/bsb/john.json");
const contextBundle = createJohn10ContextFixture(john);
const dependencies = { ...lab, context_bundles: [contextBundle] };
const provenance = Object.freeze({ authority: "explicit_review", source_id: "test:portable-browser-review", version: "1",
  rationale: "Explicit synthetic local browser acceptance review, not accepted exegesis or score calibration." });
const judgments = Object.fromEntries(Object.entries({ directness: "direct", theory_fit: "exact", context_fit: "consistent",
  textual_stability: "stable", review_confidence: "reviewed" }).map(([key, value]) => [key, { value, rationale: "Explicit synthetic exact-capture browser judgment." }]));
const command = (state, type, values) => applyTheoryCommand(state,
  { id: "command:portable-browser:" + (state.command_log.length + 1), type, ...values }, dependencies);

function reviewedV2Fixture() {
  // Accepted V1 fixture includes exact historical context/source snapshots,
  // two theory versions, pins, citation Undo, and a removed citation.
  let state = upgradeTheoryWorkingSet(createReviewMigrationFixture(), lab);
  const citation = state.citations[0], version = citation.theory_version_id;
  state = command(state, "add_citation", { citation_id: "citation:portable:retained-review", theory_version_id: version,
    target: createVerseTarget("john:10:29", "bsb"), quoted_snapshot: john.chapters[10][29], source_edition: citation.source_edition,
    role: "challenges", evidence_group_scope: createVerseRangeTarget("john:10:22", 30, "bsb"), context_ref: contextBundle.id,
    claim: { id: "claim:portable:orphan", statement: "A retained component claim whose citation is later removed." }, note: "Exact retained-capture note." });
  const removedLater = state.citations.find(item => item.id === "citation:portable:retained-review");
  const expected = [citation, removedLater].map(item => ({ evidence_group_id: item.evidence_group.id,
    scope: createVerseRangeTarget("john:10:22", 30, "bsb"), target: item.target, role: item.role }));
  state = command(state, "create_verification_plan", { plan_id: "plan:portable-browser", theory_version_id: version, expected, provenance });
  for (const [item, rationale] of [[citation, "First review"], [citation, "Revised review"], [removedLater, "Review retained after capture removal"]]) {
    state = command(state, "review_citation", { theory_version_id: version, plan_version_id: "plan:portable-browser:v1",
      citation_id: item.id, citation_snapshot: item, judgments: { ...judgments,
        directness: { ...judgments.directness, rationale } }, provenance });
  }
  const group = consolidateEvidenceGroups(state.citations.filter(item => item.theory_version_id === version), expected)[0];
  state = command(state, "review_evidence_group", { theory_version_id: version, plan_version_id: "plan:portable-browser:v1",
    evidence_group_id: group.id, group_snapshot: group, state: "reviewed_independent", unit_id: "unit:portable-browser:john10",
    rationale: "Explicit synthetic review of this one exact consolidated John 10 group.", provenance });
  state = command(state, "review_counterevidence", { theory_version_id: version, plan_version_id: "plan:portable-browser:v1",
    status: "reviewed", rationale: "Explicit synthetic review of this exact bounded expected scope.", provenance });
  state = command(state, "remove_citation", { citation_id: removedLater.id });
  state = command(state, "revise_verification_plan", { plan_version_id: "plan:portable-browser:v1", expected,
    provenance: { ...provenance, rationale: "Explicit new plan revision retains the missing obligation for review." } });
  state = command(state, "review_citation", { theory_version_id: version, plan_version_id: "plan:portable-browser:v2",
    citation_id: citation.id, citation_snapshot: citation, judgments, provenance });
  assert.equal(state.schema_version, 2, "Seed accepted V2 authority; exercise the actual V2 migration on load");
  return serializeReviewedTheoryWorkingSet(state, lab);
}

function disjointV2Fixture() {
  let state = createTheoryWorkingSet(lab);
  state = command(state, "create_theory", { topic: { id: "topic:portable-disjoint", question: "A distinct user-created topic?" },
    theory_id: "theory:portable-disjoint", statement: "An independent synthetic user-created theory for merge acceptance." });
  state = command(state, "add_citation", { citation_id: "citation:portable-disjoint", theory_version_id: state.theory_versions[0].id,
    target: createVerseTarget("john:10:30", "bsb"),
    quoted_snapshot: john.chapters[10][30], source_edition: { translation_id: "bsb", edition_id: "bsb", source_id: "translation-bsb", version: "historical-source-revision" },
    evidence_group_scope: createVerseRangeTarget("john:10:22", 30, "bsb"), context_ref: contextBundle.id });
  return serializeReviewedTheoryWorkingSet(upgradeTheoryWorkingSet(state, lab), lab);
}

const fixture = reviewedV2Fixture(), disjointFixture = disjointV2Fixture();
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const snapshot = page => page.evaluate(() => window.__portableReaderSnapshot);

function health(page, origin) {
  const failures = [];
  page.on("console", message => { if (message.type() === "error") failures.push("console: " + message.text()); });
  page.on("pageerror", error => failures.push("page: " + error.message));
  page.on("requestfailed", request => failures.push("request: " + request.url() + " " + request.failure()?.errorText));
  page.on("response", response => { if (response.url().startsWith(origin) && response.status() >= 400) failures.push("http: " + response.status() + " " + response.url()); });
  return () => assert.deepEqual(failures, [], "Console/page/request/HTTP health");
}

async function instrument(context) {
  await context.addInitScript(() => {
    window.__portableReaderSnapshot = null;
    window.__portableTheoryAccesses = [];
    window.__portableTestRead = false;
    document.addEventListener("reader-citations-changed", event => { window.__portableReaderSnapshot = event.detail; });
    for (const method of ["getItem", "setItem", "removeItem"]) {
      const original = Storage.prototype[method];
      Storage.prototype[method] = function(key, ...args) {
        if (!window.__portableTestRead && String(key).includes("theory-working-set")) window.__portableTheoryAccesses.push({ backend: "localStorage", method, key });
        return original.call(this, key, ...args);
      };
    }
    for (const method of ["get", "put", "add", "delete"]) {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function(value, ...args) {
        if (!window.__portableTestRead && (value?.name ?? value) === "theoryWorkingSet") {
          window.__portableTheoryAccesses.push({ backend: "indexedDB", method, database: this.transaction.db.name });
        }
        return original.call(this, value, ...args);
      };
    }
  });
}

async function storeValue(page, storeName, profile = "lab", writeValue = undefined) {
  return page.evaluate(async ({ storeName, profile, write, value }) => {
    window.__portableTestRead = true;
    try {
      return await new Promise((resolve, reject) => {
        const request = indexedDB.open(profile === "lab" ? "bibleapp-lab" : "bibleapp", 2);
        request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains("user_stores")) request.result.createObjectStore("user_stores", { keyPath: "name" }); };
        request.onsuccess = () => {
          const database = request.result, transaction = database.transaction("user_stores", write ? "readwrite" : "readonly");
          let result;
          if (write) transaction.objectStore("user_stores").put({ name: storeName, value });
          else { const read = transaction.objectStore("user_stores").get(storeName); read.onsuccess = () => { result = read.result?.value; }; }
          transaction.oncomplete = () => { database.close(); resolve(result ?? null); };
          transaction.onerror = () => { database.close(); reject(transaction.error); };
        };
        request.onerror = () => reject(request.error);
      });
    } finally { window.__portableTestRead = false; }
  }, { storeName, profile, write: writeValue !== undefined, value: writeValue ?? null });
}

async function ready(page, profile = "lab") {
  await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 10" &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") && document.querySelectorAll(".strong-token").length > 0);
  if (profile === "lab") await page.waitForFunction(() => window.__portableReaderSnapshot?.persistence?.status === "saved");
  await page.waitForLoadState("networkidle"); await settle(page);
}
async function openMyData(page, touch = false) {
  if (touch) await page.locator("#showMyData").tap(); else await page.locator("#showMyData").click();
  await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "My Data");
}
async function openDetails(page, selector) {
  const node = page.locator(selector);
  if (!(await node.evaluate(element => element.open))) await node.locator(":scope > summary").click();
}
async function readExport(page) {
  await openDetails(page, ".advanced-backup-options");
  const selector = ".manual-json-panel:not(.paste-json-panel)";
  const node = page.locator(selector);
  if (await node.evaluate(element => element.open)) await node.locator(":scope > summary").click();
  await openDetails(page, selector);
  await settle(page);
  await page.waitForFunction(() => Boolean(document.querySelector(".export-textarea")?.value));
  return JSON.parse(await page.locator(".export-textarea").inputValue());
}
async function importPayload(page, payload, mode = "merge", { file = false, error = false } = {}) {
  await openDetails(page, ".advanced-backup-options");
  if (file) {
    await page.locator("input.user-data-file").setInputFiles({ name: "portable-v4.json", mimeType: "application/json", buffer: Buffer.from(JSON.stringify(payload)) });
    await page.waitForFunction(() => document.querySelector(".import-status")?.textContent.includes("Loaded portable-v4.json"));
  } else {
    await openDetails(page, ".paste-json-panel");
    await page.locator(".import-textarea").fill(JSON.stringify(payload));
  }
  await page.getByRole("button", { name: mode === "merge" ? "Merge backup" : "Replace all local data", exact: true }).click();
  if (mode === "replace") await page.locator(".replace-confirmation button.danger-button").click();
  await page.waitForFunction(({ error, mode }) => {
    const status = document.querySelector(".import-status");
    return error ? status?.classList.contains("error") : status?.classList.contains("success") &&
      status.textContent.includes(mode === "merge" ? "Backup merged" : "Local data replaced");
  }, { error, mode });
  await settle(page);
  return page.locator(".import-status").textContent();
}
async function proofs(page) {
  return page.evaluate(async () => {
    const { projectGeneratedTheoryProof } = await import("/src/theory-generated-proof.js");
    const state = window.__portableReaderSnapshot.working;
    return [...state.theory_versions].sort((a, b) => a.id.localeCompare(b.id)).map(version =>
      projectGeneratedTheoryProof(state, version.id, { profile: "lab" }));
  });
}
const markerPayload = (backup, version, marker) => {
  const incoming = structuredClone(backup); incoming.version = version; delete incoming.stores.theories;
  incoming.stores.workspace ||= {}; incoming.stores.workspace.verse_drafts ||= {};
  incoming.stores.workspace.verse_drafts["portable:test:" + marker] = { draft_text: marker, updated_at: "2026-01-01T00:00:00.000Z" };
  return incoming;
};
async function screenshot(page, name) {
  const root = process.env.THEORY_PORTABILITY_SCREENSHOT_DIR;
  if (root) { mkdirSync(root, { recursive: true }); await page.screenshot({ path: path.join(root, name + ".png") }); }
}
async function noOverflow(page) {
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1), "No document horizontal overflow");
}

async function freshPage(browser, url, { profile = "lab", envelope = null, mobile = false } = {}) {
  const context = await browser.newContext({ viewport: mobile ? { width: 390, height: 844 } : { width: 1280, height: 900 },
    isMobile: mobile, hasTouch: mobile, colorScheme: mobile ? "dark" : "light", permissions: ["clipboard-read", "clipboard-write"] });
  await instrument(context);
  const page = await context.newPage(), healthy = health(page, url);
  await page.goto(url + "/#/read/bsb/john/10/27"); await ready(page, "stable");
  if (envelope) await storeValue(page, "theoryWorkingSet", "lab", envelope);
  if (profile === "lab") { await page.goto(url + "/?profile=lab#/read/bsb/john/10/27"); await ready(page); }
  else if (envelope) { await page.reload(); await ready(page, "stable"); }
  return { context, page, healthy };
}

async function sourceExportWorkflow(browser, url) {
  const source = await freshPage(browser, url, { envelope: fixture });
  try {
    const { page } = source;
    assert.equal((await snapshot(page)).working.schema_version, 3, "Accepted V2 is explicitly migrated to current V3");
    await openMyData(page);
    const backup = await readExport(page), sourceProofs = await proofs(page);
    assert.equal(backup.version, 4);
    assert.equal(backup.stores.theories.kind, "bibleapp:theory-bundle");
    assert.equal(backup.stores.theories.version, 1);
    assert(await page.locator('[data-theory-data-included="true"]').isVisible());
    assert.match(await page.locator('[data-theory-data-included="true"]').textContent(), /theories, citations and review history/i);
    assert(backup.stores.theories.claims.some(claim => claim.id === "claim:portable:orphan"));
    assert(backup.stores.theories.citation_reviews.some(review => review.citation_id === "citation:portable:retained-review"));
    assert(!backup.stores.theories.citations.some(citation => citation.id === "citation:portable:retained-review"));
    for (const key of ["profile", "command_log", "citation_history", "review_history", "active_role", "recent_theories", "generated_proof", "mature_pvs"]) {
      assert.equal(Object.hasOwn(backup.stores.theories, key), false, "Operational/derived field excluded: " + key);
    }
    await page.getByRole("button", { name: "Copy backup JSON", exact: true }).click();
    await page.waitForFunction(() => [...document.querySelectorAll('.inline-status')].some(node => node.textContent === "Copied."));
    const copied = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()));
    assert.deepEqual(copied, JSON.parse(await page.locator(".export-textarea").inputValue()), "Clipboard uses the displayed top-level envelope");
    assert.equal(copied.version, 4); assert.deepEqual(copied.stores, backup.stores);
    const downloadPromise = page.waitForEvent("download");
    await page.getByRole("button", { name: "Download backup", exact: true }).click();
    const download = await downloadPromise, stream = await download.createReadStream(), chunks = [];
    for await (const chunk of stream) chunks.push(chunk);
    const downloaded = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    assert.equal(downloaded.version, 4); assert.deepEqual(downloaded.stores, backup.stores, "Download matches copied semantic stores");
    assert.match(download.suggestedFilename(), /^bibleapp-user-data-\d{4}-\d{2}-\d{2}\.json$/);
    await noOverflow(page); await screenshot(page, "lab-theory-v4-export"); source.healthy();
    return { backup, sourceProofs };
  } finally { await source.context.close(); }
}

async function labImportWorkflow(browser, url, source, disjoint) {
  const target = await freshPage(browser, url);
  try {
    const { page } = target;
    await openMyData(page);
    const pristine = await readExport(page);
    assert.equal(pristine.version, 3); assert.equal(Object.hasOwn(pristine.stores, "theories"), false, "Pristine two-theory bootstrap is omitted");
    const status = await importPayload(page, source.backup, "replace", { file: true });
    assert.match(status, /Theory and review data was saved/i);
    assert.equal((await snapshot(page)).working.schema_version, 3);
    assert.deepEqual((await readExport(page)).stores.theories, source.backup.stores.theories);
    assert.deepEqual(await proofs(page), source.sourceProofs, "Fresh Lab import reproduces exact semantic generated proof");
    await page.reload(); await ready(page); await openMyData(page);
    assert.deepEqual((await readExport(page)).stores.theories, source.backup.stores.theories);
    assert.deepEqual(await proofs(page), source.sourceProofs);
    assert.equal((await snapshot(page)).collecting, false);

    // Absence is not replacement authorization, including when ordinary Replace
    // is used. Byte-exact runtime authority and zero theory I/O are both checked.
    for (const version of [1, 2, 3, 4]) for (const mode of ["merge", "replace"]) {
      const before = await storeValue(page, "theoryWorkingSet");
      const incoming = markerPayload(await readExport(page), version, version + "-" + mode);
      await page.evaluate(() => { window.__portableTheoryAccesses = []; });
      await importPayload(page, incoming, mode);
      assert.deepEqual(await page.evaluate(() => window.__portableTheoryAccesses), [], "Theory-free v" + version + " " + mode + " performs no theory I/O");
      assert.deepEqual(await storeValue(page, "theoryWorkingSet"), before, "Theory-free import retains exact current envelope");
      await page.waitForFunction(marker => {
        const text = document.querySelector(".export-textarea")?.value;
        return text && Object.values(JSON.parse(text).stores.workspace.verse_drafts).some(item => item.draft_text === marker);
      }, version + "-" + mode);
    }
    await importPayload(page, source.backup, "merge");
    assert.deepEqual((await readExport(page)).stores.theories, source.backup.stores.theories, "Exact duplicate theory merge dedupes all IDs/lineages");
    assert.deepEqual(await proofs(page), source.sourceProofs);
    await importPayload(page, disjoint, "merge");
    const combined = await readExport(page);
    assert.equal(combined.stores.theories.theories.length, source.backup.stores.theories.theories.length + disjoint.stores.theories.theories.length);
    for (const original of source.backup.stores.theories.citation_reviews) assert.deepEqual(combined.stores.theories.citation_reviews.find(item => item.id === original.id), original);

    for (const mode of ["merge", "replace"]) {
      const incoming = structuredClone(combined);
      if (mode === "merge") incoming.stores.theories.citations[0].note = "Conflicting exact capture authority";
      else incoming.stores.theories.version = 999;
      incoming.stores.workspace.verse_drafts["portable:must-not-import"] = { draft_text: "Rejected payload must not mutate ordinary data", updated_at: "2026-01-01T00:00:00.000Z" };
      const beforeTheory = await storeValue(page, "theoryWorkingSet"), beforeRecovery = await storeValue(page, "importBackups");
      const beforeOrdinary = (await readExport(page)).stores;
      const error = await importPayload(page, incoming, mode, { error: true });
      assert.match(error, /No local data was changed/i);
      assert.deepEqual((await readExport(page)).stores, beforeOrdinary, "Rejected import makes zero ordinary/semantic mutations");
      assert.deepEqual(await storeValue(page, "theoryWorkingSet"), beforeTheory);
      assert.deepEqual(await storeValue(page, "importBackups"), beforeRecovery, "Rejected import cannot create a recovery snapshot");
    }
    const beforeReplace = await readExport(page);
    await importPayload(page, disjoint, "replace");
    assert.deepEqual((await readExport(page)).stores.theories, disjoint.stores.theories);
    const recovery = (await storeValue(page, "importBackups")).backups.at(-1).exported_user_data;
    assert.equal(recovery.version, 4);
    assert.deepEqual(recovery.stores.theories, beforeReplace.stores.theories, "Recovery includes complete prior theory/review authority");
    assert.deepEqual(compactUserDataBackup(recovery).stores, beforeReplace.stores,
      "Full-fidelity recovery covers the same ordinary and theory authority as the visible pre-import backup");
    await page.reload(); await ready(page); await openMyData(page);
    assert.deepEqual((await readExport(page)).stores.theories, disjoint.stores.theories, "Replacement survives reload");
    await importPayload(page, recovery, "replace");
    assert.deepEqual((await readExport(page)).stores.theories, beforeReplace.stores.theories, "Complete recovery backup is restorable");
    await noOverflow(page); await screenshot(page, "lab-v4-import-recovery"); target.healthy();
  } finally { await target.context.close(); }
}

async function verifyBackupSelection(page, original) {
  await openDetails(page, ".advanced-backup-options");
  await openDetails(page, ".paste-json-panel");
  const input = page.locator(".user-data-file"), area = page.locator(".import-textarea");
  const file = (name, content) => ({ name, mimeType: "application/json", buffer: Buffer.from(content) });
  const first = JSON.stringify(markerPayload(original, 3, "earlier"));
  const latest = JSON.stringify(markerPayload(original, 3, "latest"));
  await page.evaluate(() => {
    const read = File.prototype.text;
    File.prototype.text = function () {
      if (this.name === "earlier.json") return new Promise(resolve => {
        window.finishEarlierBackup = () => resolve(read.call(this));
      });
      if (this.name === "unreadable.json") return Promise.reject(new Error("Synthetic read failure"));
      return read.call(this);
    };
    window.restoreBackupReader = () => { File.prototype.text = read; };
  });
  try {
    await input.setInputFiles(file("earlier.json", first));
    await page.waitForFunction(() => typeof window.finishEarlierBackup === "function");
    assert(await page.getByRole("button", { name: "Merge backup", exact: true }).isDisabled());
    await input.setInputFiles(file("latest.json", latest));
    await page.waitForFunction(text => document.querySelector(".import-textarea").value === text, latest);
    await page.evaluate(() => window.finishEarlierBackup());
    await settle(page);
    assert.equal(await area.inputValue(), latest);

    await input.setInputFiles(file("unreadable.json", "{}"));
    await page.waitForFunction(() => document.querySelector(".import-status.error")?.textContent.includes("Could not read"));
    assert.equal(await area.inputValue(), "");

    await importPayload(page, JSON.parse(latest), "merge");
    const merged = await readExport(page);
    assert(merged.stores.workspace.verse_drafts["portable:test:latest"]);
    assert.equal(merged.stores.workspace.verse_drafts["portable:test:earlier"], undefined);
    await area.fill(first);
    await page.getByRole("button", { name: "Preview replacement", exact: true }).click();
    assert.match(await page.locator(".import-status").textContent(), /Replacement would leave .*saved write-ups/);
    assert.deepEqual((await readExport(page)).stores, merged.stores);
    await page.locator(".import-actions .danger-button").click();
    assert.equal(await page.locator(".replace-confirmation").evaluate(dialog => dialog.matches(":modal")), true);
    assert.equal(await page.locator(".import-actions button").first().evaluate(button => {
      button.focus(); return document.activeElement === button;
    }), false, "Other study and import controls stay inert during confirmation");
    // A change behind an open confirmation must never authorize the new payload.
    await area.evaluate((node, value) => { node.value = value; }, latest);
    await page.locator(".replace-confirmation .danger-button").click();
    await page.waitForFunction(() => document.querySelector(".import-status")?.textContent.includes("selection changed"));
    assert.deepEqual((await readExport(page)).stores, merged.stores);
  } finally {
    await page.evaluate(() => { window.restoreBackupReader(); delete window.restoreBackupReader; delete window.finishEarlierBackup; });
  }
}

async function stableWorkflow(browser, url, source) {
  const target = await freshPage(browser, url, { profile: "stable", envelope: fixture });
  try {
    const { page } = target, beforeLab = await storeValue(page, "theoryWorkingSet");
    assert.deepEqual(await page.evaluate(() => window.__portableTheoryAccesses), []);
    assert.equal(await snapshot(page), null);
    assert.equal(await page.locator("#reviewProof, #collectCitations, .reader-collector-row, .theory-proof").count(), 0);
    await openMyData(page);
    const original = await readExport(page);
    assert.equal(original.version, 3); assert.equal(Object.hasOwn(original.stores, "theories"), false);
    await verifyBackupSelection(page, original);
    for (const version of [1, 2, 3, 4]) for (const mode of ["merge", "replace"]) {
      await importPayload(page, markerPayload(original, version, "stable-" + version + "-" + mode), mode);
      const exported = await readExport(page);
      assert.equal(exported.version, 3);
      assert(Object.values(exported.stores.workspace.verse_drafts).some(item => item.draft_text === "stable-" + version + "-" + mode));
    }
    const before = (await readExport(page)).stores, recovery = await storeValue(page, "importBackups", "stable");
    for (const mode of ["merge", "replace"]) {
      const error = await importPayload(page, source.backup, mode, { error: true });
      assert.match(error, /theory\/review data.*requires Lab/i);
      assert.deepEqual((await readExport(page)).stores, before);
      assert.deepEqual(await storeValue(page, "importBackups", "stable"), recovery);
      assert.deepEqual(await page.evaluate(() => window.__portableTheoryAccesses), [], "Stable import never accesses theory authority");
    }
    assert.deepEqual(await storeValue(page, "theoryWorkingSet"), beforeLab);
    await noOverflow(page); await screenshot(page, "stable-v4-theory-rejection"); target.healthy();
  } finally { await target.context.close(); }
}

export async function runTheoryPortabilityInteractionTests() {
  const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
  assert(executablePath, "Microsoft Edge is required");
  const { server, url } = await startStaticAppServer({ port: 0 });
  let browser; const results = [];
  try {
    browser = await chromium.launch({ executablePath, headless: true });
    const source = await sourceExportWorkflow(browser, url);
    results.push({ name: "Lab populated V2 migration and exact v4 copy/download", status: "PASS" });
    const other = await freshPage(browser, url, { envelope: disjointFixture });
    let disjoint;
    try { await openMyData(other.page); disjoint = await readExport(other.page); other.healthy(); } finally { await other.context.close(); }
    await labImportWorkflow(browser, url, source, disjoint);
    results.push({ name: "Lab file/paste replace/reload/merge/conflict/recovery and absent-theory neutrality", status: "PASS" });
    await stableWorkflow(browser, url, source);
    results.push({ name: "Stable ordinary v1-v4 compatibility and zero-access theory rejection", status: "PASS" });
    const mobile = await freshPage(browser, url, { mobile: true });
    try {
      await openMyData(mobile.page, true);
      assert.equal((await readExport(mobile.page)).version, 3);
      await importPayload(mobile.page, source.backup, "replace");
      assert.deepEqual((await readExport(mobile.page)).stores.theories, source.backup.stores.theories);
      await noOverflow(mobile.page); await screenshot(mobile.page, "mobile-dark-v4-backup"); mobile.healthy();
    } finally { await mobile.context.close(); }
    results.push({ name: "Mobile dark My Data portable import and no overflow", status: "PASS" });
    console.log(JSON.stringify({ suite: "Portable theory/review My Data", status: "PASS", browser: "Microsoft Edge", results }, null, 2));
    return results;
  } finally { if (browser) await browser.close(); await new Promise(resolve => server.close(resolve)); }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) await runTheoryPortabilityInteractionTests();
