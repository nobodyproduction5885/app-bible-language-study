#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { checkCitationFeedback } from "../tools/citation-feedback-geometry.mjs";
import { createTextSpanTarget, createVerseTarget } from "../src/semantic-targets.js";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const json = name => JSON.parse(readFileSync(new URL("../data/" + name, import.meta.url), "utf8"));
const option = name => process.argv.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const SUMMARY = ".language-study-selection-summary", ACTION = `${SUMMARY} [data-reader-citation-action]`;
const PICKER = ".reader-citation-picker[open]", FEEDBACK = ".reader-citation-feedback:not([hidden])";
const THEORY_A = "theory:salvation-security:a", THEORY_B = "theory:salvation-security:b";
const cases = [
  { id: "lab-pointer", input: "pointer", profile: "lab", width: 1280, full: true },
  { id: "lab-keyboard", input: "keyboard", profile: "lab", width: 820 },
  { id: "lab-touch-collector", input: "touch", profile: "lab", width: 390, collecting: true },
  { id: "stable-touch", input: "touch", profile: "stable", width: 390 },
  { id: "missing-revision", input: "pointer", profile: "lab", width: 1280 },
  { id: "empty-word-map", input: "pointer", profile: "lab", width: 1280 },
  { id: "pending-tool-change", input: "pointer", profile: "lab", width: 1280, pending: true },
  { id: "pending-reader-aba", input: "pointer", profile: "lab", width: 1280, pending: true },
];
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
const working = page => page.evaluate(() => window.__phraseCitations?.working);
const saved = async page => { await page.waitForFunction(() => window.__phraseCitations?.persistence.status === "saved"); await settle(page); };
async function activate(locator, method) {
  if (method === "touch") await locator.tap();
  else if (method === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else await locator.click();
}
async function snapshot(page) {
  return page.evaluate(() => {
    const pane = document.querySelector("#detailPane"), detail = document.querySelector("#detailContent"), context = document.querySelector("#detailContext");
    const key = selector => [...document.querySelectorAll(selector)].map(node => ({ text: node.textContent, ref: node.dataset.refKey || "", code: node.dataset.strongCode || "", token: node.dataset.tokenIndex || "" }));
    return { route: location.hash, history: history.length, scroll: [scrollX, scrollY, document.querySelector("#chapterContent").scrollTop, detail.scrollTop],
      view: pane.dataset.displayedView, mode: pane.dataset.panelMode, lock: pane.dataset.hoverLocked,
      title: document.querySelector("#detailTitle").textContent, width: document.documentElement.dataset.studyWorkspaceWidth,
      back: document.querySelector("#detailBack").disabled, forward: document.querySelector("#detailForward").disabled,
      wordVerse: { hidden: context.hidden, text: context.textContent, controls: [...context.querySelectorAll("button")].map(node => ({ action: node.dataset.panelAction, scope: node.dataset.panelScope, current: node.getAttribute("aria-current"), expanded: node.getAttribute("aria-expanded") })) },
      phrases: key(".reader-context-phrase"), words: key(".reader-context-word"), verses: key(".reader-context-verse"),
      summary: document.querySelector(".language-study-selection-summary blockquote")?.textContent || null,
      sameSummary: !window.__phraseSummary || document.querySelector(".language-study-selection-summary") === window.__phraseSummary,
    };
  });
}
async function ready(page, profile, pendingSource = false) {
  await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 10" && document.querySelector("#statusText")?.textContent === "BSB data loaded");
  if (profile === "lab") await saved(page);
  if (!pendingSource) await page.waitForLoadState("networkidle");
  await settle(page);
}
async function selectPhrase(page) {
  const body = page.locator('.verse-row[data-verse="27"] .verse-body');
  await body.scrollIntoViewIfNeeded();
  await body.evaluate(node => node.scrollIntoView({ block: "center" }));
  await settle(page);
  const points = await body.evaluate(node => {
    const segment = [...node.querySelectorAll("[data-verse-char-start]")].find(item => item.textContent.length >= 5);
    if (!segment) throw Error("Canonical Reader segment unavailable");
    const text = document.createTreeWalker(segment, NodeFilter.SHOW_TEXT).nextNode();
    const range = document.createRange(); range.setStart(text, 1); range.setEnd(text, Math.min(5, text.length));
    const rect = range.getBoundingClientRect();
    return { x1: rect.left + 1, x2: rect.right - 1, y: rect.top + rect.height / 2 };
  });
  // Range only measures rendered text; a real pointer drag creates the selection
  // in every case. Keyboard/touch labels describe the subsequent action controls.
  await page.mouse.move(points.x1, points.y); await settle(page); await page.mouse.down();
  await page.mouse.move(points.x2, points.y, { steps: 12 }); await page.mouse.up();
  const selected = await page.evaluate(() => getSelection().toString());
  assert(selected.trim(), "Real pointer drag must select visible English Scripture");
  const menu = page.locator(".selection-action-menu:not([hidden])");
  await menu.waitFor();
  assert.equal(await menu.locator('[data-ui-action="language-study"]').count(), 0,
    "The selected-text menu must not duplicate the Language Study destination");
  return menu;
}
async function openVerseLanguage(page, method) {
  await activate(page.locator('.verse-row[data-verse="27"] .verse-study-button'), method);
  await activate(page.locator('#detailContext [data-ui-action="language-study"]'), method);
}
async function openPhrase(page, method, wait = true, beforeStudy = null) {
  const menu = await selectPhrase(page);
  const before = await working(page);
  await activate(menu.locator("[data-reader-citation-action]"), method);
  await activate(page.locator(PICKER).getByRole("button", { name: "Cancel", exact: true }), method);
  await page.locator(PICKER).waitFor({ state: "hidden" });
  assert.deepEqual(await working(page), before, "Entry through Cite and Cancel must not mutate citation authority");
  assert(await page.locator(".reader-context-phrase").count() > 0,
    "The supported Reader Cite action must retain its exact committed phrase after Cancel");
  await beforeStudy?.();
  await openVerseLanguage(page, method);
  assert.equal(await page.locator("#detailPane").getAttribute("data-hover-locked"), "true", "Explicit phrase study commits its session before asynchronous source loading");
  if (!wait) return;
  await page.locator(SUMMARY).waitFor();
  await page.waitForLoadState("networkidle");
  await page.locator(SUMMARY).scrollIntoViewIfNeeded();
  await page.locator(SUMMARY).evaluate(node => { window.__phraseSummary = node; });
  await settle(page);
}
async function expectedPhrase(page) {
  const selected = await page.locator(SUMMARY).evaluate(node => ({ start: Number(node.dataset.charStart), end: Number(node.dataset.charEnd), quote: node.querySelector("blockquote").textContent }));
  const book = json("verses/bsb/john.json");
  assert.equal(selected.quote, book.chapters[10][27].slice(selected.start, selected.end));
  return { target: createTextSpanTarget(createVerseTarget("john:10:27", "bsb"), { char_start: selected.start, char_end: selected.end, text_snapshot: selected.quote }), quote: selected.quote };
}
async function capture(page, item, expected, check, equal) {
  const control = page.locator(ACTION);
  await control.scrollIntoViewIfNeeded(); await control.focus(); await settle(page);
  const before = await snapshot(page);
  await activate(control, item.input);
  if (!item.collecting) {
    await page.locator(PICKER).waitFor();
    await activate(page.locator(`${PICKER} [data-theory-id="${THEORY_A}"]`), item.input);
  }
  await saved(page);
  equal("Cite/Add preserves the complete Reader/Study snapshot", await snapshot(page), before);
  check("Cite/Add restores the exact invoker", await control.evaluate(node => document.activeElement === node));
  const state = await working(page), citation = state.citations.find(entry => entry.id === state.command_log.at(-1).result_id);
  equal("stored citation retains the exact English target", citation.target, expected.target);
  equal("stored quotation is the packaged English phrase", citation.quoted_snapshot, expected.quote);
  equal("source edition belongs to packaged BSB, not source-token display", citation.source_edition, { translation_id: "bsb", edition_id: "bsb", source_id: "translation-bsb", version: json("package-manifest.json").feature_packs.find(pack => pack.id === "translation-bsb").sha256 });
  equal("existing ordinary/collector role is retained", citation.role, item.collecting ? "challenges" : "supports");
  return citation;
}
async function dismiss(page, item, equal) {
  const control = page.locator(FEEDBACK).getByRole("button", { name: "Dismiss", exact: true });
  await control.focus(); await settle(page); const before = await snapshot(page);
  await activate(control, item.input); await settle(page);
  equal("Dismiss preserves the exact Reader/Study snapshot", await snapshot(page), before);
}
async function completeJourney(page, item, result, check, equal) {
  if (item.profile === "stable" || item.id === "missing-revision") {
    const menu = await selectPhrase(page);
    if (item.profile === "stable") {
      equal("Stable selected text exposes no Lab citation action", await menu.locator("[data-reader-citation-action]").count(), 0);
    } else {
      const unavailable = menu.locator("[data-reader-citation-action]");
      check("missing pack revision disables Reader Cite before phrase commitment", await unavailable.isDisabled());
      check("missing revision explains the disabled action", /revision/i.test(await unavailable.getAttribute("title")) &&
        /revision/i.test(await unavailable.getAttribute("aria-label")));
      equal("missing revision never saves a citation", (await working(page)).citations.length, 0);
    }
    // No Cite action ran in these exclusion cases, so dismiss the native
    // selection explicitly before testing the independent verse controls.
    await menu.getByRole("button", { name: "Speech attribution", exact: true }).press("Escape");
    result.selectionDismissal = "Escape";
    await menu.waitFor({ state: "hidden" });
    // Escape returns focus to a Reader token, which may start an ordinary
    // Strong preview. Settle that setup request before verse navigation.
    await page.mouse.move(0, 0);
    await page.locator('.verse-row[data-verse="27"] .verse-study-button').focus();
    await page.waitForLoadState("networkidle");
    await openVerseLanguage(page, item.input);
    await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "Language Study");
    await page.waitForLoadState("networkidle");
    equal("Uncommitted selection does not manufacture a Language Study phrase", await page.locator(SUMMARY).count(), 0);
    equal("Uncommitted selection exposes no Language Study phrase citation", await page.locator(ACTION).count(), 0);
    if (item.profile === "stable") {
      equal("Stable exposes no citation UI", await page.locator("[data-reader-citation-action], #collectCitations, .reader-citation-picker").count(), 0);
      equal("Stable never accesses Lab theory authority", await page.evaluate(() => window.__theoryAccesses), []);
      equal("Stable has no citation session", await working(page), undefined);
    }
    return;
  }
  await openPhrase(page, item.input, true, item.collecting ? async () => {
    // Commit/cancel the phrase first: starting the collector earlier would turn
    // the Reader action into Add citation and persist a setup-only citation.
    await activate(page.locator("#collectCitations"), item.input);
    await activate(page.locator(`${PICKER} [data-theory-id="${THEORY_B}"]`), item.input);
    await saved(page);
    await activate(page.locator('.reader-collector-row [data-role="challenges"]'), item.input); await saved(page);
  } : null);
  const expected = await expectedPhrase(page);
  result.expected = expected;
  check("source-script and source-token cards never receive citation controls", await page.locator(".source-text-list [data-reader-citation-action], .original-language-word-card [data-reader-citation-action], .translation-alignment [data-reader-citation-action]").count() === 0);
  if (item.id === "empty-word-map") equal("English citation does not depend on source-word overlap", await page.locator(SUMMARY).getAttribute("data-overlapping-source-tokens"), "0");
  check("verified English phrase exposes one enabled action", await page.locator(ACTION).count() === 1 && await page.locator(ACTION).isEnabled());
  if (item.full) {
    const help = page.locator('#detailPane [data-reader-help-topic="study-preview"]');
    await help.focus(); await settle(page); const beforeHelp = await snapshot(page);
    await activate(help, item.input); await page.locator("#readerContextHelp:popover-open").waitFor();
    equal("actual Study Help preserves the frozen phrase", await snapshot(page), beforeHelp);
    await page.keyboard.press("Escape");
    equal("Help Escape preserves Reader route, lock and phrase", await snapshot(page), beforeHelp);
    check("Help Escape returns to its actual invoker", await help.evaluate(node => document.activeElement === node));
  }
  result.stage = "cite";
  await capture(page, item, expected, check, equal);
  result.geometry = await checkCitationFeedback(page, result.id + "-added", { touch: item.input === "touch", screenshot: true });
  if (item.full || item.collecting) {
    const citations = (await working(page)).citations;
    result.stage = "duplicate";
    await capture(page, item, expected, check, equal);
    equal("duplicate retains existing citations", (await working(page)).citations, citations);
    check("duplicate is visibly identified", (await page.locator(FEEDBACK).textContent()).includes("Already cited"));
    for (const label of ["Change", "Context", "Undo"]) {
      const control = page.locator(FEEDBACK).getByRole("button", { name: label, exact: true });
      await control.focus(); await settle(page); const before = await snapshot(page);
      result.stage = label; await activate(control, item.input); await saved(page);
      equal(label + " retains exact Reader/Study context", await snapshot(page), before);
      if (label === "Context") equal("Change uses existing contextualizes role", (await working(page)).citations[0].role, "contextualizes");
      await checkCitationFeedback(page, result.id + "-" + label.toLowerCase(), { touch: item.input === "touch", screenshot: label === "Change" });
    }
    equal("Undo restores only the citation role change", (await working(page)).citations, citations);
  }
  await dismiss(page, item, equal);
  if (item.full) {
    result.stage = "completed-history-reuse";
    await page.locator(ACTION).evaluate(node => { window.__originalPhraseAction = node; });
    await activate(page.locator('.interlinear-verse-section[data-verse="27"] [data-ui-action="definition"]').first(), item.input);
    await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "strongs");
    await page.locator(".lexicon-extra .lexical-summary").waitFor();
    await activate(page.locator("#detailBack"), item.input);
    await page.locator(ACTION).waitFor(); await page.waitForLoadState("networkidle"); await settle(page);
    check("completed Study Back restores the actual citation control", await page.locator(ACTION).evaluate(node => node === window.__originalPhraseAction));
    await capture(page, item, expected, check, equal); await dismiss(page, item, equal);
    result.stage = "stale-picker";
    await activate(page.locator(ACTION), item.input); await page.locator(PICKER).waitFor();
    const prior = await working(page);
    await page.evaluate(() => { location.hash = "#/read/bsb/john/9/1"; });
    await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 9");
    await activate(page.locator(`${PICKER} [data-theory-id="${THEORY_A}"]`), item.input);
    check("stale picker remains unavailable", (await page.locator(PICKER).textContent()).includes("surface changed"));
    equal("stale picker cannot mutate citations", await working(page), prior);
    await activate(page.locator(PICKER).getByRole("button", { name: "Cancel", exact: true }), item.input);
  }
}

export async function runLanguageStudyPhraseCitationTests() {
  const output = process.env.BIBLE_PHRASE_CITATION_EVIDENCE_DIR;
  assert(output && path.isAbsolute(output) && existsSync(output), "BIBLE_PHRASE_CITATION_EVIDENCE_DIR must name an existing external directory");
  const relative = path.relative(await realpath(checkout), await realpath(output));
  assert(path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep), "Evidence must be outside the checkout");
  if (option("--case")) assert(cases.some(item => item.id === option("--case")), "Unknown --case");
  const git = args => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
  const head = git(["rev-parse", "HEAD"]);
  if (option("--expected-head")) assert.equal(head, option("--expected-head"), "Unexpected source SHA");
  const evidence = path.join(output, `language-study-phrase-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
  await mkdir(evidence);
  const previousGeometryDirectory = process.env.CITATION_FEEDBACK_EVIDENCE_DIR;
  process.env.CITATION_FEEDBACK_EVIDENCE_DIR = evidence;
  const reportPath = path.join(evidence, "report.json");
  const report = { source: { head, status: git(["status", "--porcelain=v1"]) }, scope: "Lab exact English phrase in Language Study; no source-token alignment, zoom, or unrelated citation suites", status: "RUNNING", results: [], limits: { native: "NOT RUN", ownerUX: "NOT RUN", screenReaderSpeech: "NOT RUN", installedRelease: "NOT RUN" } };
  const save = () => writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
  const executablePath = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
  assert(existsSync(executablePath), "Microsoft Edge unavailable");
  const { server, url } = await startStaticAppServer({ port: 0 });
  let browser;
  try {
    browser = await chromium.launch({ executablePath, headless: true }); report.browserVersion = browser.version();
    for (const item of cases.filter(item => !option("--case") || item.id === option("--case"))) {
      const context = await browser.newContext({ viewport: { width: item.width, height: item.width === 390 ? 844 : 900 }, colorScheme: item.input === "pointer" ? "light" : "dark", isMobile: item.input === "touch", hasTouch: item.input === "touch" });
      await context.addInitScript(() => {
        window.__theoryAccesses = [];
        document.addEventListener("reader-citations-changed", event => { window.__phraseCitations = event.detail; });
        for (const method of ["get", "put", "add", "delete"]) {
          const original = IDBObjectStore.prototype[method];
          IDBObjectStore.prototype[method] = function(value, ...args) { if ((value?.name ?? value) === "theoryWorkingSet") window.__theoryAccesses.push(method); return original.call(this, value, ...args); };
        }
        for (const method of ["getItem", "setItem", "removeItem"]) {
          const original = Storage.prototype[method];
          Storage.prototype[method] = function(key, ...args) { if (String(key).includes("theory-working-set")) window.__theoryAccesses.push(method); return original.call(this, key, ...args); };
        }
      });
      if (item.id === "missing-revision") {
        const manifest = json("package-manifest.json"); delete manifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256;
        await context.route("**/data/package-manifest.json*", route => route.fulfill({ json: manifest }));
      }
      if (item.id === "empty-word-map") await context.route("**/data/analysis/word-map/bsb/john.json*", route => route.fulfill({ json: { book: { id: "john" }, translation: { id: "bsb" }, chapters: { 10: { 27: [] } } } }));
      const page = await context.newPage(), errors = [], failures = [];
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      page.on("response", response => { if (response.url().startsWith(url) && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
      const result = { id: item.id, selectionInput: "pointer drag", actionInput: item.input, status: "RUNNING", stage: "setup", checks: [] };
      const equal = (name, actual, expected) => { assert.deepEqual(actual, expected, name); result.checks.push(name); };
      const check = (name, condition) => { assert(condition, name); result.checks.push(name); };
      report.results.push(result);
      let release;
      try {
        await page.goto(`${url}/?profile=${item.profile}#/read/bsb/john/10/27`); await ready(page, item.profile);
        if (item.pending) {
          let seen; const requested = new Promise(resolve => { seen = resolve; }), gate = new Promise(resolve => { release = resolve; });
          await context.route("**/data/verses/nestle/john.json*", async route => { seen(); await gate; await route.continue(); });
          result.stage = "pending-source-request"; await openPhrase(page, item.input, false);
          let timer;
          try { await Promise.race([requested, new Promise((_, reject) => { timer = setTimeout(() => reject(Error("Expected pending original-source request was not observed")), 15000); })]); }
          finally { clearTimeout(timer); }
          if (item.id === "pending-tool-change") {
            await activate(page.locator('#studyDestinationButtons [data-study-destination="search"]'), item.input);
            await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "search");
          } else {
            await page.evaluate(() => { location.hash = "#/read/bsb/john/9/1"; });
            await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent === "John 9");
            await page.evaluate(() => { location.hash = "#/read/bsb/john/10/27"; }); await ready(page, item.profile, true);
          }
          await settle(page); const before = await snapshot(page), authority = await working(page);
          result.stage = "release-stale-source"; release();
          await page.waitForLoadState("networkidle"); await settle(page);
          equal("late Language Study construction cannot replace the current Reader/Study view", await snapshot(page), before);
          equal("stale pending construction exposes no phrase citation", await page.locator(ACTION).count(), 0);
          equal("stale pending construction cannot mutate citation authority", await working(page), authority);
        } else await completeJourney(page, item, result, check, equal);
        equal("no runtime or console errors", errors, []); equal("no failed packaged responses", failures, []);
        await page.screenshot({ path: path.join(evidence, item.id + ".png") }); result.status = "PASS";
      } catch (error) {
        Object.assign(result, { status: "FAIL", error: error.stack, observed: await snapshot(page).catch(() => null), errors, failures });
        await page.screenshot({ path: path.join(evidence, item.id + "-failure.png") }).catch(() => {}); throw error;
      } finally { release?.(); await save(); await context.unrouteAll({ behavior: "wait" }); await context.close(); }
    }
    report.status = "PASS";
  } catch (error) { report.status = "FAIL"; report.firstFailure = error.stack; process.exitCode = 1; }
  finally {
    await save(); await browser?.close(); await new Promise(resolve => server.close(resolve));
    if (previousGeometryDirectory === undefined) delete process.env.CITATION_FEEDBACK_EVIDENCE_DIR; else process.env.CITATION_FEEDBACK_EVIDENCE_DIR = previousGeometryDirectory;
    console.log(JSON.stringify({ status: report.status, head, passed: report.results.filter(item => item.status === "PASS").length, total: report.results.length, report: reportPath, firstFailure: report.firstFailure || null }, null, 2));
  }
  return report;
}
