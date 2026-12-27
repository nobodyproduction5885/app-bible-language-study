#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const output = process.env.BIBLE_LEXICAL_EVIDENCE_DIR;
assert(output && path.isAbsolute(output) && existsSync(output), "BIBLE_LEXICAL_EVIDENCE_DIR must name an existing external directory");
const relative = path.relative(await realpath(checkout), await realpath(output));
assert(path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep), "Evidence must remain outside the checkout");
const option = name => process.argv.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const jobs = [
  { name: "stable-pointer", scenario: "discovery", profile: "stable", input: "pointer", colorScheme: "light", viewport: { width: 1280, height: 900 } },
  { name: "lab-touch", scenario: "discovery", profile: "lab", input: "touch", colorScheme: "dark", viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true },
  { name: "stable-keyboard-history", scenario: "history", profile: "stable", input: "keyboard", colorScheme: "light", viewport: { width: 1000, height: 900 } },
  { name: "stable-query-lifetime", scenario: "query", profile: "stable", input: "pointer", colorScheme: "light", viewport: { width: 1000, height: 900 } },
  { name: "stable-partial", scenario: "partial", profile: "stable", input: "pointer", colorScheme: "light", viewport: { width: 1000, height: 900 } },
];
if (option("--profile")) assert(jobs.some(job => job.name === option("--profile")), "Unknown --profile");
if (option("--scenario")) assert(jobs.some(job => job.scenario === option("--scenario")), "Unknown --scenario");
const git = args => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
const head = git(["rev-parse", "HEAD"]);
if (option("--expected-head")) assert.equal(head, option("--expected-head"), "Unexpected source SHA");
const evidence = path.join(output, `lexical-discovery-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
await mkdir(evidence);
const reportPath = path.join(evidence, "report.json");
const report = { source: { head, status: git(["status", "--porcelain=v1"]) }, status: "RUNNING", scope: "Lazy one-hop origin references, separate spelling candidates and current-book verse navigation; isolated real Edge", results: [], limits: { ownerUX: "NOT RUN", native: "NOT RUN", screenReaderSpeech: "NOT RUN", installedRelease: "NOT RUN" } };
const save = () => writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
assert(executablePath, "Microsoft Edge unavailable");
const { server, url } = await startStaticAppServer({ port: 0 });
let browser, result;
const equal = (name, actual, expected) => { assert.deepEqual(actual, expected, name); result.checks.push(name); };
const check = (name, value) => { assert(value, name); result.checks.push(name); };
const settle = page => page.evaluate(() => new Promise(resolve => { let frames = 3; const next = () => --frames ? requestAnimationFrame(next) : resolve(); requestAnimationFrame(next); }));
async function activate(locator, input) {
  await locator.scrollIntoViewIfNeeded();
  if (input === "touch") await locator.tap();
  else if (input === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else await locator.click();
}
async function readerState(page) {
  return page.evaluate(() => ({
    route: location.hash, history: history.length, scroll: [scrollX, scrollY],
    readerScroll: [document.querySelector("#chapterContent").scrollLeft, document.querySelector("#chapterContent").scrollTop],
    mode: document.querySelector("#detailPane").dataset.panelMode,
    words: [...document.querySelectorAll(".reader-context-word")].map(node => ({ code: node.dataset.strongCode, index: node.dataset.tokenIndex, key: node.dataset.interlinearKey })),
    verses: [...document.querySelectorAll(".reader-context-verse")].map(node => node.dataset.refKey || node.dataset.verse),
  }));
}
async function ready(page, job, book = "john", chapter = 1) {
  await page.goto(`${url}/?profile=${job.profile}#/read/bsb/${book}/${chapter}/1`);
  await page.waitForFunction(({ book, chapter }) => document.querySelector("#statusText")?.textContent === "BSB data loaded" &&
    location.hash === `#/read/bsb/${book}/${chapter}/1` && document.querySelectorAll('#studyDestinationButtons button[data-study-destination]').length === 7, { book, chapter });
  if (await page.locator("#openStudyPanel").isVisible()) await activate(page.locator("#openStudyPanel"), job.input);
  await activate(page.locator('#studyDestinationButtons [data-study-destination="search"]'), job.input);
  await page.locator('.search-form input[name="query"]').waitFor();
  await settle(page);
}
async function search(page, job, query, code) {
  const started = performance.now();
  const contextUse = result.timings?.some(item => item.action === "search") ? "reused isolated context" : "first search in isolated context";
  await page.locator('.search-form select[name="collection"]').selectOption("word-study");
  await page.locator('.search-form input[name="query"]').fill(query);
  await page.locator('.search-form input[name="limit"]').fill("250");
  await activate(page.locator('.search-form button[type="submit"]'), job.input);
  await page.locator(`.concept-lemma-group[data-strong-code="${code}"]`).waitFor({ timeout: 60_000 });
  await settle(page);
  equal("existing three lanes retain their order", await page.locator(".search-lane > h4").allTextContents(), ["Exact English", "Source mapping", "Lemma occurrences"]);
  result.timings ||= []; result.timings.push({ action: "search", query, contextUse, interactionMs: performance.now() - started });
}
const group = (page, code) => page.locator(`.concept-lemma-group[data-strong-code="${code}"]`);
async function openLane(page, job, code, lane, expected = "available") {
  const details = group(page, code).locator(`.lexical-discovery-${lane}`);
  const summary = details.locator(":scope > summary");
  await summary.scrollIntoViewIfNeeded();
  if (job.input === "keyboard") await summary.focus();
  await settle(page);
  const before = await readerState(page);
  const counts = await page.locator(".search-results > .search-summary").textContent();
  const started = performance.now();
  await activate(summary, job.input);
  await page.waitForFunction(({ code, lane, expected }) => document.querySelector(`.concept-lemma-group[data-strong-code="${code}"] .lexical-discovery-${lane}`)?.dataset.status === expected, { code, lane, expected }, { timeout: 60_000 });
  equal(`${code} ${lane} disclosure preserves Reader context`, await readerState(page), before);
  equal(`${code} ${lane} discovery does not change existing lane counts`, await page.locator(".search-results > .search-summary").textContent(), counts);
  result.timings ||= []; result.timings.push({ action: "disclosure", code, lane, interactionMs: performance.now() - started });
  return details;
}
async function geometry(page, locator) {
  await locator.scrollIntoViewIfNeeded();
  const measured = await locator.evaluate(node => {
    const r = node.getBoundingClientRect(), pane = document.querySelector("#detailPane").getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { rect: { left: r.left, right: r.right, top: r.top, bottom: r.bottom, height: r.height }, pane: { left: pane.left, right: pane.right }, hit: Boolean(hit && node.contains(hit)), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  });
  check("discovery action remains contained, hit-testable and touch-sized", measured.hit && measured.rect.height >= 44 && measured.rect.left >= measured.pane.left && measured.rect.right <= measured.pane.right && measured.overflow === 0);
  result.geometry ||= []; result.geometry.push(measured);
}
async function discoveryJourney(page, job) {
  await ready(page, job);
  await search(page, job, "love", "G26");
  equal("love preserves the audited Phase1 counts at explicit limit250", await page.locator(".search-results > .search-summary").textContent(), "250 exact English occurrences · 11 supported source lemmas · 513 lemma occurrences.");
  check("origin and spelling remain initially lazy", await page.locator('.lexical-discovery[data-status="idle"]').count() > 0 && await page.locator(".lexical-discovery-result").count() === 0);
  const greek = await openLane(page, job, "G26", "origins");
  equal("G26 follows only its explicit one-hop reference", await greek.locator(".lexical-discovery-result").evaluateAll(nodes => nodes.map(node => node.dataset.strongCode)), ["G25"]);
  check("origin label is truthful", (await greek.textContent()).includes("Lexicon origin reference: G26 → G25"));
  check("origin prose retains the bundled evidence", (await greek.textContent()).includes("From agapao"));
  await activate(greek.locator(".lexical-source-evidence > summary"), job.input);
  check("recorded input hash and actual runtime provenance remain separate", /recorded SHA-256 [a-f0-9]{64} · runtime bundled_static_data · identity bundled_static_data/.test(await greek.locator(".lexical-source-evidence").textContent()));
  await geometry(page, greek.locator('.lexical-discovery-result[data-strong-code="G25"] > button'));
  const route = (await readerState(page)).route;
  await activate(greek.locator('.lexical-discovery-result[data-strong-code="G25"] > button'), job.input);
  await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "strongs" && document.querySelector(".strong-code")?.textContent === "G25");
  equal("opening a discovered Strong’s entry preserves Reader route", (await readerState(page)).route, route);
  await activate(page.locator("#detailBack"), job.input);
  await group(page, "G26").waitFor();
  equal("detail Back restores completed origin results", await group(page, "G26").locator(".lexical-discovery-origins").getAttribute("data-status"), "available");
  const hebrewOrigin = await openLane(page, job, "H160", "origins");
  equal("H160 follows only its explicit Hebrew origin reference", await hebrewOrigin.locator(".lexical-discovery-result").evaluateAll(nodes => nodes.map(node => node.dataset.strongCode)), ["H158"]);
  await page.screenshot({ path: path.join(evidence, `${job.name}-origin-references.png`) });

  await search(page, job, "rule", "G757");
  const noOrigin = await openLane(page, job, "G757", "origins");
  check("G757 does not infer the incoming G758 origin relation", (await noOrigin.textContent()).includes("No supported origin references in this bundled entry."));
  const spellings = await openLane(page, job, "G757", "spelling");
  equal("Greek spelling candidates preserve the audited one-edit result", await spellings.locator(".lexical-discovery-result").evaluateAll(nodes => nodes.map(node => node.dataset.strongCode)), ["G758"]);
  check("Greek count and spelling boundary are visible", (await spellings.textContent()).includes("Showing 1 of 1 spelling candidate.") && (await spellings.textContent()).includes("Spelling similarity is not a lexical relationship or identity."));
  const verseLinks = spellings.locator('.lexical-discovery-result[data-strong-code="G758"] .lexical-discovery-verses');
  await activate(verseLinks.locator(":scope > summary"), job.input);
  await verseLinks.locator("button", { hasText: "John 3:1" }).waitFor();
  equal("current-book mapped navigation has a truthful explicit scope", await verseLinks.locator(":scope > summary").textContent(), "Mapped verses in John · BSB");
  equal("new discovery rows never become an additional citation shell", await spellings.getByRole("button", { name: /^(Cite|Add citation)$/ }).count(), 0);
  await geometry(page, verseLinks.getByRole("button", { name: "John 3:1", exact: true }));
  await page.screenshot({ path: path.join(evidence, `${job.name}-greek-spelling-verses.png`) });
  await activate(verseLinks.getByRole("button", { name: "John 3:1", exact: true }), job.input);
  await page.waitForFunction(() => location.hash === "#/read/bsb/john/3/1" && document.querySelector("#chapterTitle")?.textContent === "John 3");
  result.mappedNavigation = await readerState(page);

  await ready(page, job, "psalms", 23);
  await search(page, job, "shepherd", "H7462");
  const empty = await openLane(page, job, "H7462", "origins");
  equal("H7462 does not manufacture a root relation", await empty.locator(".lexical-discovery-result").count(), 0);
  check("empty origin wording is bounded to this source entry", (await empty.textContent()).includes("No supported origin references in this bundled entry."));
  const hebrewSpelling = await openLane(page, job, "H7462", "spelling");
  equal("Hebrew deterministic cap12 preserves exact candidate ordering", await hebrewSpelling.locator(".lexical-discovery-result").evaluateAll(nodes => nodes.map(node => node.dataset.strongCode)), ["H2673", "H2937", "H3261", "H5584", "H6463", "H6808", "H7200", "H7201", "H7235", "H7287", "H7297", "H7301"]);
  check("Hebrew displays the complete total before the cap", (await hebrewSpelling.textContent()).includes("Showing 12 of 22 spelling candidates."));
  await geometry(page, hebrewSpelling.locator(":scope > summary"));
  await page.screenshot({ path: path.join(evidence, `${job.name}-hebrew-capped-spelling.png`) });
}

async function boundaryJourney(page, job, lexiconRequests) {
  await ready(page, job);
  await search(page, job, "rule", "G757");
  const cold = ["0000", "1000", "2000", "3000", "4000", "5000"].find(chunk => !lexiconRequests.has(`lexicon/greek/${chunk}.json`));
  check("fixture has an observable unloaded Greek chunk for the lazy scan", Boolean(cold));
  const pattern = new RegExp(`/data/lexicon/greek/${cold}\\.json(?:\\?|$)`);
  let begin, release;
  const begun = new Promise(resolve => { begin = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  await page.route(pattern, async route => {
    begin();
    if (job.scenario === "partial") await route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ schema_version: 1, language: "greek", entries: {} }) });
    else { await gate; await route.continue(); }
  });
  const spelling = group(page, "G757").locator(".lexical-discovery-spelling");
  await activate(spelling.locator(":scope > summary"), job.input);
  let timer;
  try { await Promise.race([begun, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error("Lazy spelling scan did not request the observed cold chunk")), 30_000); })]); }
  finally { clearTimeout(timer); }
  if (job.scenario === "partial") {
    await page.waitForFunction(() => document.querySelector('.concept-lemma-group[data-strong-code="G757"] .lexical-discovery-spelling')?.dataset.status === "partial");
    check("omitted source entries do not manufacture a complete count", (await spelling.textContent()).includes("a complete total is unavailable") && !(await spelling.textContent()).includes("Showing 1 of 1"));
    check("partial results offer explicit retry", await spelling.getByRole("button", { name: "Retry discovery", exact: true }).isVisible());
  } else {
    equal("lazy scan establishes its pending precondition", await spelling.getAttribute("data-status"), "loading");
    const response = page.waitForResponse(value => pattern.test(value.url()));
    if (job.scenario === "history") {
      await activate(group(page, "G757").locator(":scope > .concept-lemma-title"), job.input);
      await page.waitForFunction(() => document.querySelector(".strong-code")?.textContent === "G757");
      release(); await response;
      await activate(page.locator("#detailBack"), job.input);
      await group(page, "G757").waitFor();
      equal("detail restoration cancels pending earlier-intent discovery", await spelling.getAttribute("data-status"), "unavailable");
      equal("stale result is not installed after Study history restoration", await spelling.locator(".lexical-discovery-result").count(), 0);
      await activate(spelling.getByRole("button", { name: "Retry discovery", exact: true }), job.input);
      await page.waitForFunction(() => document.querySelector('.concept-lemma-group[data-strong-code="G757"] .lexical-discovery-spelling')?.dataset.status === "available", undefined, { timeout: 60_000 });
      equal("explicit keyboard retry uses current source", await spelling.locator(".lexical-discovery-result").evaluateAll(nodes => nodes.map(node => node.dataset.strongCode)), ["G758"]);
      await activate(spelling.locator(":scope > summary"), job.input);
      check("keyboard collapse retains the disclosure focus", await spelling.locator(":scope > summary").evaluate(node => document.activeElement === node && !node.parentElement.open));
    } else {
      await page.locator('.search-form input[name="query"]').fill("shepherd");
      release(); await response; await page.waitForLoadState("networkidle"); await settle(page);
      equal("changed query discards every old discovery result", await page.locator(".lexical-discovery-result").count(), 0);
      equal("query invalidation retains its update prompt", await page.locator(".search-results").textContent(), "Search again to update results.");
    }
  }
  await page.screenshot({ path: path.join(evidence, `${job.name}.png`) });
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.browserVersion = browser.version();
  for (const job of jobs.filter(item => (!option("--profile") || item.name === option("--profile")) && (!option("--scenario") || item.scenario === option("--scenario")))) {
    const { name, scenario, profile, input, ...settings } = job;
    const context = await browser.newContext(settings);
    await context.addInitScript(({ origin, theme }) => { if (location.origin === origin) { localStorage.setItem("bibleAppTheme", theme); localStorage.setItem("bibleapp:study-workspace-width:v1", "standard"); } }, { origin: new URL(url).origin, theme: job.colorScheme });
    const page = await context.newPage(), errors = [], failures = [], lexiconRequests = new Set();
    let lexiconRequestCount = 0;
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
    page.on("response", response => { if (response.url().startsWith(url) && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
    page.on("request", request => { const match = new URL(request.url()).pathname.match(/\/data\/(lexicon\/(?:greek|hebrew)\/[0-9]000\.json)$/); if (match) { lexiconRequests.add(match[1]); lexiconRequestCount += 1; } });
    result = { id: name, scenario, profile, status: "RUNNING", checks: [] }; report.results.push(result);
    try {
      if (scenario === "discovery") await discoveryJourney(page, job);
      else await boundaryJourney(page, job, lexiconRequests);
      equal("no runtime or console errors", errors, []); equal("no failing packaged responses", failures, []);
      result.status = "PASS";
    } catch (error) {
      Object.assign(result, { status: "FAIL", error: error.stack, observed: await readerState(page).catch(() => null), errors, failures });
      await page.screenshot({ path: path.join(evidence, `${name}-failure.png`) }).catch(() => {});
      throw error;
    } finally {
      result.lexiconRequests = { observedRequestCount: lexiconRequestCount, uniquePathCount: lexiconRequests.size, paths: [...lexiconRequests].sort() };
      await save(); await context.close();
    }
  }
  report.status = "PASS";
} catch (error) { report.status = "FAIL"; report.firstFailure = error.stack; process.exitCode = 1; }
finally {
  await save(); await browser?.close(); await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({ status: report.status, head, passed: report.results.filter(item => item.status === "PASS").length, total: report.results.length, report: reportPath, firstFailure: report.firstFailure || null }, null, 2));
}
