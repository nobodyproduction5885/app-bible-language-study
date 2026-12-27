#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { createPassageWriteup } from "../src/passage-writeups.js";
import { createVerseTarget } from "../src/semantic-targets.js";
import { storageIdentitiesForProfile } from "../src/platform/storage-identities.js";
import { STUDY_SETS } from "../src/study-set-fixtures.js";
import { reviewedParallelPairs, passageWordDifferences } from "../src/study-sets.js";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const output = process.env.BIBLE_STUDY_SETS_EVIDENCE_DIR;
assert(output && path.isAbsolute(output) && existsSync(output), "BIBLE_STUDY_SETS_EVIDENCE_DIR must be an existing external directory");
const relative = path.relative(await realpath(checkout), await realpath(output));
assert(path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep), "Evidence must stay outside source");
const option = name => process.argv.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const git = args => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
const head = git(["rev-parse", "HEAD"]);
if (option("--expected-head")) assert.equal(head, option("--expected-head"));
const evidence = path.join(output, `study-sets-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
await mkdir(evidence);
const reportPath = path.join(evidence, "report.json");
const report = { source: { head, status: git(["status", "--porcelain=v1"]) }, status: "RUNNING", browserPath: "Browser plugin not available; maintained Playwright/real Edge runner", results: [], limits: { ownerUX: "NOT RUN", screenReaderSpeech: "NOT RUN", nativeInstalled: "NOT RUN" } };
const save = () => writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
const executablePath = ["C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe", "C:/Program Files/Microsoft/Edge/Application/msedge.exe"].find(existsSync);
assert(executablePath, "Microsoft Edge is unavailable");
const jobs = [
  { name: "stable-light-keyboard", profile: "stable", input: "keyboard", viewport: { width: 1440, height: 1000 }, colorScheme: "light" },
  { name: "lab-dark-touch", profile: "lab", input: "touch", viewport: { width: 390, height: 844 }, colorScheme: "dark", hasTouch: true, isMobile: true },
  { name: "stable-forced-colors", profile: "stable", input: "pointer", viewport: { width: 1000, height: 900 }, colorScheme: "light", forcedColors: "active", reducedMotion: "reduce" },
  { name: "failures-and-lifetimes", profile: "stable", input: "pointer", viewport: { width: 1280, height: 900 }, colorScheme: "light", failures: true },
];
if (option("--profile")) assert(jobs.some(job => job.name === option("--profile")), "Unknown profile");
const note = createPassageWriteup({ id: "writeup:study-sets-preservation", title: "Synthetic private note", body: "Preserve this original private study prose.", references: [{ target: createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse: 1 }) }], created_at: "2026-10-29T00:00:00.000Z" });
const { server, url } = await startStaticAppServer({ port: 0 });
report.url = url;
let browser, result;
const equal = (name, a, b) => { assert.deepEqual(a, b, name); result.checks.push(name); };
const check = (name, value) => { assert(value, name); result.checks.push(name); };
const settle = page => page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
async function expectReviewedComparison(page, edition, description) {
  // The first completed status for a reviewed pair must be a comparison in
  // the selected edition. Surface an unavailable/interrupted status promptly
  // rather than timing out while waiting for the retired "Passages opened" copy.
  await page.waitForFunction(() => {
    const message = document.querySelector(".study-set-status")?.textContent || "";
    return message.startsWith("Comparing ") ||
      message.startsWith("Some passages are unavailable.") ||
      message.startsWith("The Reader or Study context changed") ||
      message.startsWith("Loading was interrupted") ||
      message.startsWith("Passages could not be loaded.");
  });
  const message = await page.locator(".study-set-status").textContent();
  assert.ok(message?.startsWith("Comparing ") &&
    message.endsWith(` in ${edition.toUpperCase()}. Reader location unchanged.`),
    `${description}: expected exact-edition reviewed comparison; observed ${JSON.stringify(message)}`);
  result.checks.push(description);
}
async function activate(locator, input) {
  await locator.scrollIntoViewIfNeeded();
  if (input === "touch") await locator.tap();
  else if (input === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else await locator.click();
}
async function destination(page, job, value) {
  await activate(page.locator(`#studyDestinationButtons [data-study-destination="${value}"]`), job.input);
  await page.waitForFunction(value => document.querySelector("#detailPane").dataset.displayedView === value, value);
  await settle(page);
}
const reader = page => page.evaluate(() => ({
  route: location.hash, history: history.length,
  scroll: [document.querySelector("#chapterContent").scrollLeft, document.querySelector("#chapterContent").scrollTop],
  words: [...document.querySelectorAll(".reader-context-word")].map(node => ({ code: node.dataset.strongCode, key: node.dataset.interlinearKey, text: node.textContent })),
  verses: [...document.querySelectorAll(".reader-context-verse")].map(node => node.dataset.refKey || node.dataset.verse),
}));
async function ready(page, job) {
  await page.goto(`${url}/?profile=${job.profile}#/read/bsb/john/1/1`);
  await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "BSB data loaded" && document.querySelectorAll('#studyDestinationButtons button[data-study-destination]').length === 7);
  check("page identity and meaningful Reader content", (await page.title()).includes("Bible") && (await page.locator("#chapterContent").innerText()).includes("Word"));
  await activate(page.locator('.verse-row[data-verse="1"] .strong-token[data-strong-code="G746"]').first(), job.input);
  await page.waitForFunction(() => document.querySelector("#detailPane").dataset.displayedView === "strongs");
  await page.locator(".lexicon-extra .lexical-summary").waitFor();
  if (await page.locator("#openStudyPanel").getAttribute("aria-expanded") !== "true") await activate(page.locator("#openStudyPanel"), job.input);
  await page.locator("#detailPane").evaluate(async pane => { await Promise.all(pane.getAnimations().map(animation => animation.finished)); });
  await settle(page);
}
async function geometry(page) {
  return page.locator(".study-sets-view").evaluate(root => {
    const rect = node => { const r = node.getBoundingClientRect(); return { left: r.left, right: r.right, width: r.width, height: r.height }; };
    const pane = rect(document.querySelector("#detailPane"));
    return { overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, pane,
      cards: [...root.querySelectorAll(".study-set-passage")].map(rect),
      controls: [...root.querySelectorAll("button, select")].map(node => ({ ...rect(node), label: node.getAttribute("aria-label") || node.textContent })) };
  });
}
async function reviewedShortcuts(page, job) {
  const set = STUDY_SETS.find(item => item.set_id === "parables-of-jesus");
  equal("real Parables collection opens instead of the provisional fixture", await page.getByLabel("Study set", { exact: true }).inputValue(), set.set_id);
  equal("first reviewed group is selected without changing source order", await page.getByLabel("Study group", { exact: true }).inputValue(), "sower");
  equal("all source groups retain their original order", await page.getByLabel("Study group", { exact: true }).locator("option").evaluateAll(nodes => nodes.map(node => node.value)), set.groups.map(group => group.group_id));
  const shortcuts = page.locator(".study-set-quick-start button");
  equal("only the four reviewed groups receive shortcuts", await shortcuts.evaluateAll(nodes => nodes.map(node => node.dataset.studyGroup)), ["sower", "mustard-seed", "leaven", "tenants"]);
  check("reviewed shortcuts are visible in the first Study viewport", await shortcuts.evaluateAll(nodes => {
    const host = document.querySelector("#detailContent").getBoundingClientRect();
    return nodes.every(node => { const box = node.getBoundingClientRect(); return box.height >= 44 && box.top >= host.top - 1 && box.bottom <= Math.min(host.bottom, innerHeight) + 1 && box.left >= host.left && box.right <= host.right; });
  }));
  await page.screenshot({ path: path.join(evidence, job.name + "-reviewed-entry.png") });
  result.differenceRuns = [];
  for (const id of ["sower", "mustard-seed", "leaven", "tenants"]) {
    const pair = reviewedParallelPairs(set.groups.find(group => group.group_id === id))[0];
    const expected = await Promise.all(pair.map(async member => {
      const book = JSON.parse(await readFile(path.join(checkout, `app/data/verses/bsb/${member.book_id}.json`), "utf8"));
      return member.segments.flatMap(segment => Array.from({ length: segment.verse_end - segment.verse_start + 1 }, (_, index) => book.chapters[segment.chapter][segment.verse_start + index]));
    }));
    const pagePosition = await page.evaluate(() => [scrollX, scrollY]);
    await activate(page.locator(`.study-set-quick-start [data-study-group="${id}"]`), job.input);
    await expectReviewedComparison(page, "bsb", id + " opens an exact-edition reviewed comparison");
    equal(id + " shortcut selects its owning group", await page.getByLabel("Study group", { exact: true }).inputValue(), id);
    equal(id + " shortcut opens both exact BSB passages", await page.locator(".study-set-words").allTextContents(), expected.flat());
    const afterPosition = await page.evaluate(() => [scrollX, scrollY]);
    check(id + " shortcut does not scroll the Reader document", afterPosition.every((value, index) => Math.abs(value - pagePosition[index]) <= 1));
    if (job.input === "keyboard") equal(id + " keyboard shortcut reveals the comparison controls", await page.evaluate(() => document.activeElement?.getAttribute("aria-label")), "Passage layout");
    if (id === "sower") {
      // Exercise the existing platform clipboard with success and refusal paths.
      await page.evaluate(() => {
        Object.defineProperty(navigator, "clipboard", { configurable: true, value: {
          writeText: async text => { window.__studySetsCopied = text; },
        } });
      });
      const copy = page.getByRole("button", { name: "Copy comparison", exact: true });
      await activate(copy, job.input);
      await page.waitForFunction(() => document.querySelector(".study-set-copy-status")?.textContent === "Selected passages copied.");
      const copied = await page.evaluate(() => window.__studySetsCopied);
      check("copy includes selected BSB edition and both passage labels",
        copied.includes("(edition: bsb)") && copied.includes("Matthew 13:") && copied.includes("Mark 4:"));
      for (const text of expected.flat()) check("copy retains exact packaged verse", copied.includes(text));
      check("successful copy hides manual fallback", await page.getByLabel("Select and copy Study Sets passages").isHidden());
      await page.evaluate(() => {
        navigator.clipboard.writeText = async () => { throw new Error("Synthetic clipboard denial"); };
      });
      await activate(copy, job.input);
      const manual = page.getByLabel("Select and copy Study Sets passages");
      await manual.waitFor({ state: "visible" });
      equal("clipboard refusal exposes exact copied text", await manual.inputValue(), copied);
      check("manual fallback is focused with all text selected",
        await manual.evaluate(node => node === document.activeElement
          && node.selectionStart === 0 && node.selectionEnd === node.value.length));
    }
    const diff = page.getByRole("checkbox", { name: "Show word differences (reading aid)" });
    equal(id + " starts with optional differences off", await diff.isChecked(), false);
    if (["sower", "tenants"].includes(id)) {
      if (id === "sower") await page.screenshot({ path: path.join(evidence, job.name + "-sower-plain.png") });
      await diff.check();
      const raw = passageWordDifferences(...expected.map(verses => verses.join("\n")));
      const wordMarks = raw.left.concat(raw.right).filter(token => token.different).length;
      const runMarks = await page.locator(".study-set-difference").count();
      check(id + " groups adjacent differences into fewer rendered marks", runMarks > 0 && runMarks < wordMarks);
      equal(id + " grouped highlighting retains every exact verse", await page.locator(".study-set-words").allTextContents(), expected.flat());
      const style = await page.locator(".study-set-difference").first().evaluate(node => ({ thickness: getComputedStyle(node).textDecorationThickness, decoration: getComputedStyle(node).textDecorationLine }));
      equal(id + " uses quiet normal or visible forced-color underlines", style.thickness, job.forcedColors === "active" ? "2px" : "1px");
      check(id + " differences retain a non-color visual cue", style.decoration.includes("underline"));
      result.differenceRuns.push({ group: id, wordMarks, runMarks });
      if (id === "sower") await page.screenshot({ path: path.join(evidence, job.name + "-sower-differences.png") });
      await diff.uncheck();
      equal(id + " plain reading restores exact text", await page.locator(".study-set-words").allTextContents(), expected.flat());
    }
  }
}
async function journey(page, context, job) {
  const baseline = await reader(page), storage = await context.storageState({ indexedDB: true });
  await destination(page, job, "study-sets");
  equal("Study Sets preserves selected word and Reader route/scroll/history", await reader(page), baseline);
  await reviewedShortcuts(page, job);
  equal("shortcuts preserve Reader context", await reader(page), baseline);
  equal("shortcuts preserve private profile stores", await context.storageState({ indexedDB: true }), storage);
  await page.getByLabel("Study set", { exact: true }).selectOption("mustard-seed-fixture");
  check("provisional fixture is explicit", (await page.locator(".study-set-notice").first().innerText()).includes("not the imported Parables"));
  equal("changing sets replaces rather than retains old shortcuts", await page.locator(".study-set-quick-start button").evaluateAll(nodes => nodes.map(node => node.dataset.studyGroup)), ["kingdom-growth"]);
  await page.getByLabel("Study group", { exact: true }).selectOption("faith-teaching");
  equal("single passage has no comparison", await page.locator(".study-sets-view > .study-set-actions button").count(), 0);
  await page.getByLabel("Study group", { exact: true }).selectOption("kingdom-growth");
  const compare = page.getByRole("button", { name: /^Compare Matthew/ });
  equal("only the reviewed pair qualifies", await compare.count(), 1);
  await activate(compare, job.input);
  await page.waitForFunction(() => document.querySelectorAll(".study-set-words").length === 5);
  const plain = await page.locator(".study-set-words").allTextContents();
  const expected = [];
  for (const [book, chapter, from, to] of [["matthew", 13, 31, 32], ["mark", 4, 30, 32]]) {
    const source = JSON.parse(await readFile(path.join(checkout, `app/data/verses/bsb/${book}.json`), "utf8"));
    for (let verse = from; verse <= to; verse += 1) expected.push(source.chapters[chapter][verse]);
  }
  equal("displayed verses equal packaged BSB byte-for-byte", plain, expected);
  check("both visible edition identities are BSB", (await page.locator(".study-set-edition").allTextContents()).every(text => text.includes("edition: bsb")));
  equal("plain reading is the default", await page.locator(".study-set-difference").count(), 0);
  const checkbox = page.getByRole("checkbox", { name: "Show word differences (reading aid)" });
  if (job.input === "keyboard") { await checkbox.focus(); await checkbox.press("Space"); } else await checkbox.check();
  check("optional differences are visible", await page.locator(".study-set-difference").count() > 0);
  equal("highlighting never alters wording or verse boundaries", await page.locator(".study-set-words").allTextContents(), plain);
  await page.getByLabel("Passage layout", { exact: true }).selectOption("stacked");
  equal("accessible stacked mode selected", await page.locator(".study-set-columns").getAttribute("data-layout"), "stacked");
  await checkbox.uncheck(); equal("plain alternative restores exact text", await page.locator(".study-set-words").allTextContents(), plain);
  await page.getByLabel("Passage layout", { exact: true }).selectOption("side");
  await page.locator(".study-set-output").scrollIntoViewIfNeeded();
  result.geometry = await geometry(page);
  result.comparisonTracks = await page.locator(".study-set-columns").evaluate(node => ({
    availableWidth: node.getBoundingClientRect().width,
    trackCount: getComputedStyle(node).gridTemplateColumns.trim().split(/\s+/u).length,
  }));
  equal(
    "two-passage layout follows actual Study content width",
    result.comparisonTracks.trackCount,
    2,
  );
  equal("no horizontal page overflow", result.geometry.overflow, 0);
  check("controls have practical touch height", result.geometry.controls.every(r => r.height >= 44));
  check("side-by-side cards retain readable widths", result.geometry.cards.every(r => r.width >= 260));
  check("side-by-side maintains pane-local horizontal scrolling", await page.locator(".study-set-columns").evaluate(node => node.scrollWidth >= node.clientWidth));
  await page.screenshot({ path: path.join(evidence, job.name + ".png") });
  await page.getByLabel("Study Sets edition", { exact: true }).selectOption("kjv");
  equal("edition change clears old results before loading", await page.locator(".study-set-passage").count(), 0);
  await activate(compare, job.input);
  await page.waitForFunction(() => document.querySelectorAll(".study-set-words").length === 5);
  check("explicit KJV choice has visible KJV identity", (await page.locator(".study-set-edition").allTextContents()).every(text => text.includes("edition: kjv")));
  await activate(page.getByRole("button", { name: "Open Matthew 17:20", exact: true }), job.input);
  await page.waitForFunction(() => document.querySelectorAll(".study-set-words").length === 1);
  equal("related passage stays outside comparison", await page.getByRole("checkbox").count(), 0);
  check("related passage remains labeled", (await page.locator(".study-set-passage h4").innerText()).includes("related"));
  await page.evaluate(() => { window.__studySetsRetained = document.querySelector(".study-sets-view"); });
  await destination(page, job, "search");
  await destination(page, job, "study-sets");
  await activate(page.locator("#detailBack"), job.input);
  await page.waitForFunction(() => document.querySelector("#detailPane").dataset.displayedView === "search");
  await activate(page.locator("#detailBack"), job.input);
  await page.waitForFunction(() => document.querySelector("#detailPane").dataset.displayedView === "study-sets");
  await destination(page, job, "study-sets");
  check("history restoration and reopen preserve original controls/results", await page.evaluate(() => document.querySelector(".study-sets-view") === window.__studySetsRetained));
  equal("restored selection preserves chosen edition", await page.getByLabel("Study Sets edition", { exact: true }).inputValue(), "kjv");
  equal("all browsing preserves Reader state", await reader(page), baseline);
  equal("private notes, backups and both profile stores unchanged", await context.storageState({ indexedDB: true }), storage);
  await page.getByLabel("Study set", { exact: true }).selectOption("parables-of-jesus");
  equal("all 25 original Parables groups are browsable", await page.getByLabel("Study group", { exact: true }).locator("option").count(), 25);
  check("recovered source review status shown", (await page.locator(".study-set-notice").first().innerText()).includes("relationships need review"));
  await page.getByLabel("Study group", { exact: true }).selectOption("weeds");
  check("Growing Seed remains related rather than a direct parallel", (await page.locator(".study-set-member").allInnerTexts()).some(text => text.includes("Related · not a direct parallel")));
  check("Weeds explains the distinct Growing Seed account", (await page.locator(".study-set-review").innerText()).includes("farmer sleeps and wakes"));
  equal("reviewed related stories read individually", await page.getByRole("button", { name: /^Compare / }).count(), 0);
  await page.getByLabel("Study group", { exact: true }).selectOption("lost-sheep");
  await page.getByLabel("Study Sets edition", { exact: true }).selectOption("bsb");
  await activate(page.getByRole("button", { name: "Open Matthew 18:10–14", exact: true }), job.input);
  await page.locator(".study-set-unavailable").waitFor();
  equal("missing Matthew 18:11 prevents partial BSB passage", await page.locator(".study-set-words").count(), 0);
  check("incomplete passage disables copy", await page.getByRole("button", { name: "Copy passage" }).isDisabled());
  const edition = page.getByLabel("Study Sets edition", { exact: true });
  const sheepShortcut = page.locator('[data-study-group="lost-sheep"]');
  equal("BSB omits the incomplete comparison shortcut", await sheepShortcut.count(), 0);
  await edition.selectOption("kjv");
  equal("switching edition keeps the Lost Sheep group", await page.getByLabel("Study group", { exact: true }).inputValue(), "lost-sheep");
  await activate(sheepShortcut, job.input);
  await expectReviewedComparison(page, "kjv", "KJV offers the full Lost Sheep pair");
  equal("all ten KJV verses are available for copy", await page.locator(".study-set-words").count(), 10);
  check("copy is enabled for the complete pair", await page.getByRole("button", { name: "Copy comparison" }).isEnabled());
  await edition.selectOption("erv");
  equal("ERV clears the previous comparison", await page.locator(".study-set-words").count(), 0);
  equal("ERV withholds the incomplete comparison", await page.getByRole("button", { name: /^Compare / }).count(), 0);
  equal("ERV withholds the incomplete shortcut", await sheepShortcut.count(), 0);
  await edition.selectOption("bsb");
  equal("recovered Parables browsing preserves Reader context", await reader(page), baseline);
  equal("recovered Parables browsing preserves synthetic stores", await context.storageState({ indexedDB: true }), storage);
  await page.getByLabel("Study group", { exact: true }).selectOption("mustard-seed");
  equal("reviewed mustard-seed has two direct passage comparison buttons",
    await page.getByRole("button", { name: /^Compare Matthew/ }).count(), 2);
  await activate(page.getByRole("button", { name: /^Compare Matthew.*Luke/ }), job.input);
  await page.waitForFunction(() => document.querySelectorAll(".study-set-words").length === 4);
  equal("reviewed parallel uses the same explicit local BSB edition",
    (await page.locator(".study-set-edition").allTextContents()).every(text => text.includes("edition: bsb")), true);
  await page.getByLabel("Study group", { exact: true }).selectOption("sower");
  equal("Sower has two separately reviewed passage comparisons",
    await page.getByRole("button", { name: /^Compare Matthew/ }).count(), 2);
  equal("reviewed relationships preserve Reader context", await reader(page), baseline);
  equal("reviewed relationships preserve synthetic profile stores", await context.storageState({ indexedDB: true }), storage);
}
async function failures(page, context, job) {
  const before = await reader(page);
  let blocked = true;
  await page.route("**/data/verses/dbt/mark.json*", route => blocked ? route.fulfill({ status: 200, contentType: "application/json", body: JSON.stringify({ translation: { id: "wrong" }, book: { id: "mark" }, chapters: {} }) }) : route.continue());
  await destination(page, job, "study-sets");
  await page.getByLabel("Study set", { exact: true }).selectOption("mustard-seed-fixture");
  await page.getByLabel("Study Sets edition", { exact: true }).selectOption("dbt");
  await activate(page.locator('.study-set-quick-start [data-study-group="kingdom-growth"]'), job.input);
  await page.locator(".study-set-unavailable").waitFor();
  equal("unavailable member disables all diff", await page.getByRole("checkbox").isDisabled(), true);
  equal("unavailable member does not invent verse text", await page.locator(".study-set-words").count(), 2);
  blocked = false;
  // Use another edition for retry because successfully fetched malformed DBT is
  // intentionally retained by the shared cache; no cache mutation is authorized.
  await page.getByLabel("Study Sets edition", { exact: true }).selectOption("asv");
  let release, started;
  const requested = new Promise(resolve => { started = resolve; });
  await page.route("**/data/verses/asv/mark.json*", async route => { started(); await new Promise(resolve => { release = resolve; }); await route.continue(); });
  await activate(page.locator('.study-set-quick-start [data-study-group="kingdom-growth"]'), job.input);
  await requested;
  await page.getByLabel("Study group", { exact: true }).selectOption("faith-teaching");
  const response = page.waitForResponse(r => r.url().includes("/verses/asv/mark.json")); release(); await response; await settle(page);
  equal("late group result cannot repopulate changed group", await page.locator(".study-set-passage").count(), 0);
  await page.getByLabel("Study group", { exact: true }).selectOption("kingdom-growth");
  await page.getByLabel("Study Sets edition", { exact: true }).selectOption("web");
  let releaseHistory, historyStarted;
  const historyRequest = new Promise(resolve => { historyStarted = resolve; });
  await page.route("**/data/verses/web/mark.json*", async route => { historyStarted(); await new Promise(resolve => { releaseHistory = resolve; }); await route.continue(); });
  await activate(page.getByRole("button", { name: /^Compare Matthew/ }), job.input); await historyRequest;
  await destination(page, job, "search"); await activate(page.locator("#detailBack"), job.input);
  await page.getByRole("button", { name: "Reload passages", exact: true }).waitFor();
  const historyResponse = page.waitForResponse(r => r.url().includes("/verses/web/mark.json")); releaseHistory(); await historyResponse; await settle(page);
  equal("late result cannot overwrite restored Study history", await page.locator(".study-set-passage").count(), 0);
  await page.unroute("**/data/verses/web/mark.json*");
  await activate(page.getByRole("button", { name: "Reload passages", exact: true }), job.input);
  await page.waitForFunction(() => document.querySelectorAll(".study-set-words").length === 5);
  await expectReviewedComparison(page, "web", "explicit reload succeeds with a complete same-edition comparison");
  let malformed = true;
  await page.route("**/data/verses/wbt/mark.json*", route => malformed ? route.fulfill({ status: 200, contentType: "application/json", body: "{" }) : route.continue());
  await page.getByLabel("Study Sets edition", { exact: true }).selectOption("wbt");
  await activate(page.getByRole("button", { name: /^Compare Matthew/ }), job.input);
  await page.locator(".study-set-unavailable").waitFor();
  malformed = false;
  await activate(page.getByRole("button", { name: "Retry Mark 4:30–32", exact: true }), job.input);
  await page.waitForFunction(() => document.querySelectorAll(".study-set-words").length === 5);
  check("failed parsing offers an explicit same-edition retry", (await page.locator(".study-set-edition").allTextContents()).every(text => text.includes("edition: wbt")));
  equal("failure/retry also preserves Reader state", await reader(page), before);
}
try {
  browser = await chromium.launch({ executablePath, headless: true }); report.browserVersion = browser.version();
  for (const job of jobs.filter(job => !option("--profile") || job.name === option("--profile"))) {
    const { name, input, profile, failures: failureJob, ...settings } = job;
    const context = await browser.newContext(settings);
    await context.addInitScript(({ origin, theme, note, identities }) => {
      if (location.origin !== origin || localStorage.getItem("study-sets-fixture-seeded")) return;
      localStorage.setItem("study-sets-fixture-seeded", "true"); localStorage.setItem("bibleAppTheme", theme);
      for (const id of identities) {
        localStorage.setItem(id.workspace, JSON.stringify({ version: 3, passage_writeups: { [note.id]: note }, preserved_unknown: { text: "keep" } }));
        localStorage.setItem(id.importBackups, JSON.stringify({ retained: "synthetic backup evidence" }));
      }
    }, { origin: new URL(url).origin, theme: job.colorScheme, note, identities: [storageIdentitiesForProfile("stable").localStorageKeys, storageIdentitiesForProfile("lab").localStorageKeys] });
    const page = await context.newPage(), errors = [];
    page.on("pageerror", error => errors.push(error.message));
    page.on("console", message => { if (["error", "warning"].includes(message.type())) errors.push(message.text()); });
    page.setDefaultTimeout(20000);
    result = { name, profile, viewport: job.viewport, status: "RUNNING", checks: [] }; report.results.push(result);
    try {
      await ready(page, job);
      if (failureJob) await failures(page, context, job); else await journey(page, context, job);
      equal("console/runtime health", errors, []);
      check("no error overlay or blank Study", await page.locator(".study-sets-view").isVisible() && await page.locator("vite-error-overlay").count() === 0);
      result.status = "PASS";
    } catch (error) {
      Object.assign(result, { status: "FAIL", error: error.stack, errors, observed: await reader(page).catch(() => null) });
      await page.screenshot({ path: path.join(evidence, name + "-failure.png") }).catch(() => {}); throw error;
    } finally { await save(); await context.close(); }
  }
  report.status = "PASS";
} catch (error) { report.status = "FAIL"; report.firstFailure = error.stack; process.exitCode = 1; }
finally {
  await save(); await browser?.close(); await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({ status: report.status, head, passed: report.results.filter(r => r.status === "PASS").length, total: report.results.length, report: reportPath, firstFailure: report.firstFailure || null }, null, 2));
}
