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
const output = process.env.BIBLE_NAVIGATION_EVIDENCE_DIR;
assert(output && path.isAbsolute(output) && existsSync(output), "BIBLE_NAVIGATION_EVIDENCE_DIR must name an existing external directory");
const relative = path.relative(await realpath(checkout), await realpath(output));
assert(path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep), "Evidence must remain outside the checkout");
const option = name => process.argv.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const profiles = [
  { name: "wide-light", viewport: { width: 1280, height: 900 }, colorScheme: "light", input: "pointer" },
  { name: "narrow-dark", viewport: { width: 820, height: 900 }, colorScheme: "dark", input: "keyboard" },
  { name: "drawer-light", viewport: { width: 768, height: 900 }, colorScheme: "light", input: "keyboard" },
  { name: "touch-dark", viewport: { width: 390, height: 844 }, colorScheme: "dark", input: "touch", isMobile: true, hasTouch: true },
  { name: "forced-reduced", viewport: { width: 820, height: 900 }, colorScheme: "light", input: "keyboard", forcedColors: "active", reducedMotion: "reduce" },
];
const words = [{ code: "H7462", book: "psalms", chapter: 23, title: "Psalms 23" }, { code: "G746", book: "john", chapter: 1, title: "John 1" }];
const destinations = [
  ["study-sets", "Study Sets", null],
  ["character-profiles", "Character Profiles", null],
  ["language-study", "Language Study", "showInterlinear"],
  ["outline", "Outline", "showOutline"],
  ["search", "Search", "showSearch"],
  ["writeups", "Write-ups", "showWriteups"],
  ["tags", "Tags", "showTags"],
];
const scenarios = ["gateway", "destinations", "draft", "connected"];
for (const [name, values] of [["--profile", profiles.map(p => p.name)], ["--scenario", scenarios], ["--word", words.map(w => w.code)]]) {
  if (option(name)) assert(values.includes(option(name)), "Unknown " + name);
}
const git = args => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
const head = git(["rev-parse", "HEAD"]);
if (option("--expected-head")) assert.equal(head, option("--expected-head"), "Unexpected source SHA");
const evidence = path.join(output, `study-navigation-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
await mkdir(evidence);
const reportPath = path.join(evidence, "report.json");
const report = { source: { head, status: git(["status", "--porcelain=v1"]) }, scope: "Reversible Study navigation candidate; isolated Edge; no zoom or Write-ups save/lifecycle", status: "RUNNING", results: [], limits: { ownerUX: "NOT RUN", native: "NOT RUN", screenReaderSpeech: "NOT RUN", installedRelease: "NOT RUN" } };
const save = () => writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
const executablePath = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
assert(existsSync(executablePath), "Microsoft Edge unavailable");
const { server, url } = await startStaticAppServer({ port: 0 });
let browser, result;
const equal = (name, actual, expected) => { assert.deepEqual(actual, expected, name); result.checks.push(name); };
const check = (name, condition) => { assert(condition, name); result.checks.push(name); };
const settle = page => page.evaluate(() => new Promise(resolve => { let frames = 4; const next = () => --frames ? requestAnimationFrame(next) : resolve(); requestAnimationFrame(next); }));
async function activate(locator, input) {
  await locator.scrollIntoViewIfNeeded();
  if (input === "touch") await locator.tap();
  else if (input === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else await locator.click();
}
async function snapshot(page) {
  return page.evaluate(() => {
    const pane = document.querySelector("#detailPane"), context = document.querySelector("#detailContext"), body = document.querySelector('.passage-writeup-form textarea[name="body"]');
    const keys = selector => [...document.querySelectorAll(selector)].map(node => ({ ref: node.dataset.refKey || "", code: node.dataset.strongCode || "", key: node.dataset.interlinearKey || "" }));
    return {
      route: location.hash, history: history.length, scroll: [scrollX, scrollY], readerScroll: [document.querySelector("#chapterContent").scrollLeft, document.querySelector("#chapterContent").scrollTop],
      detailScroll: document.querySelector("#detailContent").scrollTop, view: pane.dataset.displayedView || "", title: document.querySelector("#detailTitle").textContent,
      mode: pane.dataset.panelMode, locked: pane.dataset.hoverLocked, transient: pane.dataset.detailTransient, modeLabel: document.querySelector("#detailModeStatus").textContent,
      back: document.querySelector("#detailBack").disabled, forward: document.querySelector("#detailForward").disabled,
      context: { hidden: context.hidden, text: context.textContent, controls: [...context.querySelectorAll("button, [role='tab'], [data-panel-scope]")].map(node => ({ scope: node.dataset.panelScope || "", action: node.dataset.panelAction || "", text: node.textContent, current: node.getAttribute("aria-current"), selected: node.getAttribute("aria-selected"), expanded: node.getAttribute("aria-expanded") })) },
      words: keys(".reader-context-word"), verses: keys(".reader-context-verse"), cards: keys(".interlinear-hover"),
      draft: body ? { value: body.value, start: body.selectionStart, end: body.selectionEnd, sameNode: body === window.__navigationDraft } : null,
    };
  });
}
async function ready(page, word = words[0]) {
  await page.goto(`${url}/?profile=stable#/read/bsb/${word.book}/${word.chapter}/1`);
  await page.waitForFunction(title => document.querySelector("#chapterTitle")?.textContent === title && document.querySelector("#statusText")?.textContent === "BSB data loaded" && document.querySelectorAll('#studyDestinationButtons button[data-study-destination]').length === 7, word.title);
  await page.evaluate(() => { window.__navigationChooser = document.querySelector("#studyDestinationNav"); window.__navigationButtons = document.querySelector("#studyDestinationButtons"); });
  await settle(page);
}
async function chooserUnchanged(page) {
  check("Study destination strip retains the existing DOM nodes",
    await page.evaluate(() => window.__navigationChooser === document.querySelector("#studyDestinationNav")
      && window.__navigationButtons === document.querySelector("#studyDestinationButtons")));
}
async function geometry(page, selector, owner) {
  return page.locator(selector).evaluate((node, owner) => {
    const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const r = rect(node), hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return { rect: r, owner: rect(document.querySelector(owner)), hit: Boolean(hit && node.contains(hit)), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth };
  }, owner);
}
function bounded(name, value) {
  check(name, value.hit && value.rect.width >= 44 && value.rect.height >= 44 && value.rect.left >= value.owner.left && value.rect.right <= value.owner.right && value.rect.top >= value.owner.top && value.rect.bottom <= value.owner.bottom && value.overflow === 0);
}
async function opened(page) {
  await page.waitForFunction(() => {
    const pane = document.querySelector("#detailPane");
    return !pane.inert && pane.getAttribute("aria-hidden") !== "true" && (matchMedia("(min-width: 769px)").matches || pane.classList.contains("visible"));
  });
  await page.locator("#detailPane").evaluate(async pane => {
    await Promise.all(pane.getAnimations().map(animation => animation.finished));
  });
  await settle(page);
}
async function choose(page, profile, value) {
  const button = page.locator(`#studyDestinationButtons [data-study-destination="${value}"]`);
  check("chosen Study destination is available", !await button.isDisabled());
  await activate(button, profile.input);
  const displayedView = value === "tags" ? "study-marks" : value;
  await page.waitForFunction(view => document.querySelector("#detailPane")?.dataset.displayedView === view, displayedView);
  await settle(page);
  await chooserUnchanged(page);
}
async function gateway(page, profile) {
  await ready(page);
  const initial = await snapshot(page);
  equal("initial Study remains Following", initial.mode, "follow");
  if (profile.viewport.width > 768) {
    await activate(page.locator("#hideStudyWorkspace"), profile.input);
    await page.waitForFunction(() => document.documentElement.dataset.studyWorkspaceHidden === "true");
    check("hidden desktop sidebar reveals vertical Study shortcuts",
      await page.locator("#studyCollapsedDock").isVisible());
  }
  // Playwright's activate() scrolls the hit target into view before tapping.
  // Complete that preparation BEFORE measuring the invariant; otherwise its
  // own 8px touch-scroll adjustment looks like a Study drawer regression.
  const launcher = page.locator("#openStudyPanel");
  const scrollBeforePreparation = await snapshot(page);
  await launcher.scrollIntoViewIfNeeded();
  await settle(page);
  const before = await snapshot(page);
  result.launcherScrollPreparation = {
    before: scrollBeforePreparation.scroll,
    after: before.scroll,
  };
  check("launcher positioning does not change Reader route or history",
    before.route === scrollBeforePreparation.route &&
    before.history === scrollBeforePreparation.history &&
    before.mode === scrollBeforePreparation.mode);
  result.gateway = await geometry(page, "#openStudyPanel", ".chapter-actions");
  bounded("unhide Study is a visible Reader action", result.gateway);
  await activate(launcher, profile.input);
  await opened(page);
  check("unhide focuses a direct Study destination",
    await page.evaluate(() => document.activeElement?.closest("#studyDestinationButtons") !== null));
  equal("opening Study preserves route, scroll, history and Following", await snapshot(page), before);
  equal("gateway reports the open workspace", await page.locator("#openStudyPanel").getAttribute("aria-expanded"), "true");
  await activate(page.locator("#hideStudyWorkspace"), profile.input);
  await settle(page);
  equal("gateway reports closed workspace", await page.locator("#openStudyPanel").getAttribute("aria-expanded"), "false");
  await activate(page.locator("#openStudyPanel"), profile.input);
  await opened(page);
  equal("reopening retains the original Study state", await snapshot(page), before);
  if (profile.viewport.width > 768) {
    const initialWidthButton = await page.locator("#studyWorkspaceWidthCycle").boundingBox();
    for (const mode of ["expanded", "compact", "standard"]) {
      await activate(page.locator("#studyWorkspaceWidthCycle"), profile.input);
      await page.waitForFunction(expected => document.documentElement.dataset.studyWorkspaceWidth === expected, mode);
      const rect = await page.locator("#studyWorkspaceWidthCycle").boundingBox();
      check("Width remains at one click position", Math.abs(rect.x - initialWidthButton.x) <= 2 &&
        Math.abs(rect.y - initialWidthButton.y) <= 2);
      equal("width cycle preserves Reader and Study", await snapshot(page), before);
    }
  }
  await page.screenshot({ path: path.join(evidence, result.id + ".png") });
}
async function destinationJourney(page, profile) {
  await ready(page);
  if (await page.locator("#openStudyPanel").isVisible()) await activate(page.locator("#openStudyPanel"), profile.input);
  await opened(page);
  const initial = await snapshot(page);
  equal("all Study destinations have direct buttons in useful order",
    await page.locator('#studyDestinationButtons [data-study-destination]').evaluateAll(nodes =>
      nodes.map(node => node.getAttribute("aria-label"))),
    destinations.map(item => item[1]));
  for (const [value, label, original] of destinations) {
    if (original) check("canonical " + label + " control remains enabled",
      await page.locator("#" + original).evaluate(node => !node.hidden && !node.disabled));
    await choose(page, profile, value);
    const after = await snapshot(page);
    equal(label + " preserves Reader route", after.route, initial.route);
    equal(label + " does not push Reader history", after.history, initial.history);
    equal(label + " preserves Reader page scroll", after.scroll, initial.scroll);
    equal(label + " preserves Reader content scroll", after.readerScroll, initial.readerScroll);
    const trigger = page.locator(`#studyDestinationButtons [data-study-destination="${value}"]`);
    await trigger.scrollIntoViewIfNeeded();
    bounded(label + " remains within Study", await geometry(page,
      `#studyDestinationButtons [data-study-destination="${value}"]`, "#detailPane"));
  }
  await page.screenshot({ path: path.join(evidence, result.id + ".png") });
}
async function draftJourney(page, profile) {
  await ready(page);
  await activate(page.locator("#openStudyPanel"), profile.input);
  await opened(page);
  await choose(page, profile, "writeups");
  await activate(page.getByRole("button", { name: "New write-up", exact: true }), profile.input);
  const body = page.locator('.passage-writeup-form textarea[name="body"]');
  await body.fill("Synthetic navigation draft. Preserve this unsaved text and its original editor node.");
  await body.evaluate(node => { node.setSelectionRange(10, 20); window.__navigationDraft = node; });
  await page.locator('#studyDestinationButtons [data-study-destination="study-sets"]').focus();
  await settle(page);
  const before = await snapshot(page);
  await choose(page, profile, "tags");
  await activate(page.locator("#detailBack"), profile.input);
  await body.waitFor();
  await settle(page);
  const restored = await snapshot(page);
  equal("Back restores the actual draft node, text and caret", restored.draft, before.draft);
  equal("Back restores the draft view", restored.view, before.view);
  equal("draft navigation preserves Reader route", restored.route, before.route);
  equal("draft navigation preserves Reader scroll", [restored.scroll, restored.readerScroll], [before.scroll, before.readerScroll]);
  await chooserUnchanged(page);
  await page.screenshot({ path: path.join(evidence, result.id + ".png") });
}
async function connectedJourney(page, profile, word) {
  await ready(page, word);
  await activate(page.locator(`.verse-row[data-verse="1"] .strong-token[data-strong-code="${word.code}"]`).first(), profile.input);
  await page.waitForFunction(code => document.querySelector(".strong-overview")?.textContent.includes(code), word.code);
  await page.locator(".lexicon-extra .lexical-summary").waitFor();
  await opened(page);
  await page.locator("#hideStudyWorkspace").focus();
  await settle(page);
  const selected = await snapshot(page);
  equal("clicked Strong’s remains Locked", selected.locked, "true");
  equal("clicked Strong’s is committed", selected.transient, "false");
  check("clicked Strong’s has actual Word and Verse scopes", selected.context.controls.some(item => item.scope === "word") && selected.context.controls.some(item => item.scope === "verse"));
  await activate(page.locator("#hideStudyWorkspace"), profile.input);
  await settle(page);
  await activate(page.locator("#openStudyPanel"), profile.input);
  await opened(page);
  equal("gateway retains clicked Strong’s Word/Verse, lock and Reader context", await snapshot(page), selected);
  const symbol = page.locator(".strong-transliteration-symbol-slot .transliteration-symbol-chip").first();
  await symbol.scrollIntoViewIfNeeded();
  await symbol.focus();
  await settle(page);
  const before = await snapshot(page);
  await activate(symbol, profile.input);
  const hint = page.locator(".language-tooltip-layer:visible");
  await hint.waitFor();
  check("brief symbol hint names the actual glyph", (await hint.textContent()).includes(await symbol.textContent()));
  equal("symbol hint preserves navigation context", await snapshot(page), before);
  await page.keyboard.press("Escape");
  await hint.waitFor({ state: "hidden" });
  check("symbol dismissal preserves focus", await symbol.evaluate(node => document.activeElement === node));
  const help = page.locator('.detail-title-block [data-reader-help-topic="study-preview"]');
  equal("Study header has exactly one Help button", await page.locator(".detail-header [data-reader-help-topic]").count(), 1);
  await activate(help, profile.input);
  await page.locator("#readerContextHelp:popover-open").waitFor();
  equal("one Study header Help explains preview/lock", await page.locator("#readerContextHelp").getAttribute("data-tip-id"), "study-preview");
  equal("Help opening preserves navigation candidate context", await snapshot(page), before);
  await page.keyboard.press("Escape");
  check("Help dismissal preserves focus", await help.evaluate(node => document.activeElement === node));
  equal("single Help and symbol hint preserve exact context", await snapshot(page), before);
  await chooserUnchanged(page);
  await page.screenshot({ path: path.join(evidence, result.id + ".png") });
}
try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.browserVersion = browser.version();
  for (const profile of profiles.filter(item => !option("--profile") || item.name === option("--profile"))) {
    for (const scenario of scenarios.filter(item => !option("--scenario") || item === option("--scenario"))) {
      for (const word of scenario === "connected" ? words.filter(item => !option("--word") || item.code === option("--word")) : [null]) {
        const { name, input, ...settings } = profile;
        const context = await browser.newContext(settings);
        await context.addInitScript(({ origin, theme }) => { if (location.origin === origin) { localStorage.setItem("bibleAppTheme", theme); localStorage.setItem("bibleapp:study-workspace-width:v1", "standard"); } }, { origin: new URL(url).origin, theme: profile.colorScheme });
        const page = await context.newPage(), errors = [], failures = [];
        page.on("pageerror", error => errors.push(error.message));
        page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
        page.on("response", response => { if (response.url().startsWith(url) && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
        result = { id: `${scenario}-${name}${word ? "-" + word.code : ""}`, profile: name, scenario, word: word?.code || null, status: "RUNNING", checks: [] };
        report.results.push(result);
        try {
          if (scenario === "gateway") await gateway(page, profile);
          if (scenario === "destinations") await destinationJourney(page, profile);
          if (scenario === "draft") await draftJourney(page, profile);
          if (scenario === "connected") await connectedJourney(page, profile, word);
          equal("no runtime or console errors", errors, []); equal("no failing packaged responses", failures, []);
          result.status = "PASS";
        } catch (error) {
          Object.assign(result, { status: "FAIL", error: error.stack, observed: await snapshot(page).catch(() => null), errors, failures });
          await page.screenshot({ path: path.join(evidence, result.id + "-failure.png") }).catch(() => {});
          throw error;
        } finally { await save(); await context.close(); }
      }
    }
  }
  report.status = "PASS";
} catch (error) { report.status = "FAIL"; report.firstFailure = error.stack; process.exitCode = 1; }
finally {
  await save(); await browser?.close(); await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({ status: report.status, head, passed: report.results.filter(item => item.status === "PASS").length, total: report.results.length, report: reportPath, firstFailure: report.firstFailure || null }, null, 2));
}
