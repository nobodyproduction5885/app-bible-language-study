#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, realpath, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { readerHelpStorageKey, READER_DECORATION_STORAGE_KEY } from "../src/reader-preferences.js";
import { READER_HELP_TIPS } from "../src/reader-help.js";

const checkout = fileURLToPath(new URL("../../", import.meta.url));
const output = process.env.BIBLE_SETTINGS_EVIDENCE_DIR;
assert(output && path.isAbsolute(output) && existsSync(output), "BIBLE_SETTINGS_EVIDENCE_DIR must name an existing external evidence directory");
const relative = path.relative(await realpath(checkout), await realpath(output));
assert(path.isAbsolute(relative) || relative === ".." || relative.startsWith(".." + path.sep), "Evidence must be outside the checkout");
const option = name => process.argv.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const profiles = [
  { name: "standard-light", viewport: { width: 1280, height: 900 }, colorScheme: "light", input: "pointer", widthMode: "standard" },
  { name: "expanded-dark", viewport: { width: 1280, height: 900 }, colorScheme: "dark", input: "keyboard", widthMode: "expanded" },
  { name: "narrow-light", viewport: { width: 820, height: 900 }, colorScheme: "light", input: "keyboard", widthMode: "standard" },
  { name: "touch-light", viewport: { width: 390, height: 844 }, colorScheme: "light", input: "touch", widthMode: "standard", isMobile: true, hasTouch: true },
  { name: "touch-dark", viewport: { width: 390, height: 844 }, colorScheme: "dark", input: "touch", widthMode: "expanded", isMobile: true, hasTouch: true },
  { name: "forced-reduced", viewport: { width: 1024, height: 800 }, colorScheme: "dark", input: "keyboard", widthMode: "standard", forcedColors: "active", reducedMotion: "reduce" },
];
const scenarios = ["context", "contextual", "preferences", "draft", "storage", "profiles"];
const words = [
  { code: "H7462", book: "psalms", chapter: 23, title: "Psalms 23" },
  { code: "G746", book: "john", chapter: 1, title: "John 1" },
];
if (option("--profile")) assert(profiles.some(profile => profile.name === option("--profile")), "Unknown --profile");
if (option("--scenario")) assert(scenarios.includes(option("--scenario")), "Unknown --scenario");
if (option("--word")) assert(words.some(word => word.code === option("--word")), "Unknown --word");
if (option("--feature-profile")) assert(["stable", "lab"].includes(option("--feature-profile")), "Unknown --feature-profile");
const featureProfile = option("--feature-profile") || "stable";
const selectedWords = words.filter(word => !option("--word") || word.code === option("--word"));
const selectedProfiles = profiles.filter(profile => !option("--profile") || profile.name === option("--profile"));
const selectedScenarios = scenarios.filter(scenario => !option("--scenario") || scenario === option("--scenario"));
const git = args => execFileSync("git", args, { cwd: checkout, encoding: "utf8" }).trim();
const head = git(["rev-parse", "HEAD"]);
if (option("--expected-head")) assert.equal(head, option("--expected-head"), "Unexpected source SHA");
const report = { source: { head, status: git(["status", "--porcelain=v1"]) }, scope: "isolated Edge Settings and offline Help; no zoom or Write-ups save/lifecycle tests", limits: { topLevelWindowBlur: "NOT RUN: browser focus-departure coverage is separate from an OS window-focus transition", nativeRestart: "NOT RUN", ownerUX: "NOT RUN", screenReaderSpeech: "NOT RUN", installedRelease: "NOT RUN" }, status: "RUNNING", results: [] };
const evidence = path.join(output, `settings-${new Date().toISOString().replace(/[:.]/g, "-")}-${process.pid}`);
await mkdir(evidence);
const reportPath = path.join(evidence, "report.json");
const saveReport = () => writeFile(reportPath, JSON.stringify(report, null, 2) + "\n");
const executablePath = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
assert(existsSync(executablePath), "Microsoft Edge executable unavailable");
const { server, url } = await startStaticAppServer({ port: 0 });
let browser;
let activeResult;
const check = (name, condition) => { assert(condition, name); activeResult.checks.push(name); };
const equal = (name, actual, expected) => { assert.deepEqual(actual, expected, name); activeResult.checks.push(name); };
const stableKey = readerHelpStorageKey("stable");

async function contextFor(profile, options = {}) {
  const { name, input, widthMode, ...contextOptions } = profile;
  const context = await browser.newContext({ ...contextOptions, ...options });
  await context.addInitScript(() => {
    window.__settingsInputTrace = [];
    for (const type of ["pointerenter", "pointerover", "pointermove", "pointerdown", "keydown", "focusin"]) {
      window.addEventListener(type, event => {
        const target = event.target;
        window.__settingsInputTrace.push({ type, key: event.key, x: event.clientX, y: event.clientY,
          target: target?.id || target?.className || target?.nodeName,
          settings: document.querySelector("#readerSettingsPanel")?.matches(":popover-open"),
          help: document.querySelector("#readerContextHelp")?.matches(":popover-open") });
        if (window.__settingsInputTrace.length > 100) window.__settingsInputTrace.shift();
      }, true);
    }
  });
  await context.addInitScript(({ theme, width, origin }) => {
    if (location.origin !== origin) return;
    localStorage.setItem("bibleAppTheme", theme);
    localStorage.setItem("bibleapp:study-workspace-width:v1", width);
  }, { theme: profile.colorScheme, width: widthMode, origin: new URL(url).origin });
  return context;
}
async function activate(locator, input) {
  if (input === "touch") await locator.tap();
  else if (input === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else await locator.click();
}
async function ready(page, profileId = "stable", word = words[0]) {
  await page.goto(`${url}/?profile=${profileId}#/read/bsb/${word.book}/${word.chapter}/1`);
  await page.waitForFunction(title => document.querySelector("#chapterTitle")?.textContent === title && document.querySelector("#statusText")?.textContent === "BSB data loaded", word.title);
  equal("page identity", await page.title(), "Bible App Reader");
  equal("latched profile", await page.locator("html").getAttribute("data-feature-profile"), profileId);
}
async function settle(page) {
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
}
async function snapshot(page) {
  return page.evaluate(() => {
    const pane = document.querySelector("#detailPane");
    const keys = selector => [...document.querySelectorAll(selector)].map(node => ({ ref: node.dataset.refKey || "", code: node.dataset.strongCode || "", key: node.dataset.interlinearKey || "" }));
    const body = document.querySelector('.passage-writeup-form textarea[name="body"]');
    const detailContext = document.querySelector("#detailContext");
    return {
      route: location.hash, history: history.length, pageScroll: [scrollX, scrollY],
      readerScroll: document.querySelector("#chapterContent")?.scrollTop, detailScroll: document.querySelector("#detailContent")?.scrollTop,
      title: document.querySelector("#detailTitle")?.textContent, view: pane?.dataset.displayedView, mode: pane?.dataset.panelMode, locked: pane?.dataset.hoverLocked,
      drawer: pane?.classList.contains("visible"), back: document.querySelector("#detailBack")?.disabled, forward: document.querySelector("#detailForward")?.disabled,
      wordVerse: {
        hidden: detailContext?.hidden, text: detailContext?.textContent?.trim(),
        scopeOrder: detailContext?.querySelector(".verse-context-tabs")?.dataset.scopeOrder,
        controls: [...(detailContext?.querySelectorAll("button, [role='tab'], [data-panel-scope]") || [])].map(node => ({
          label: node.getAttribute("aria-label") || node.textContent.trim(), scope: node.dataset.panelScope || "", action: node.dataset.panelAction || "",
          selected: node.getAttribute("aria-selected"), expanded: node.getAttribute("aria-expanded"), current: node.getAttribute("aria-current"), controlState: node.dataset.controlState || "",
        })),
      },
      verses: keys(".reader-context-verse"), words: keys(".reader-context-word"), cards: keys(".interlinear-hover"),
      draft: body ? { value: body.value, start: body.selectionStart, end: body.selectionEnd, sameNode: body === window.__settingsDraftNode } : null,
    };
  });
}
async function invoker(page) {
  const inDrawer = await page.evaluate(() => matchMedia("(max-width: 768px)").matches && document.querySelector("#detailPane")?.classList.contains("visible"));
  return page.locator(inDrawer ? "#studySettingsButton" : "#readerSettingsButton");
}
async function openSettings(page, profile) {
  const button = await invoker(page);
  await activate(button, profile.input);
  await page.locator("#readerSettingsPanel:popover-open").waitFor();
  equal("Settings takes focus", await page.evaluate(() => document.activeElement.id), "readerSettingsClose");
  return button;
}
async function openHelpIndex(page, profile) {
  if (!await page.locator("#readerHelpIndex").evaluate(node => node.open)) await activate(page.locator("#readerHelpIndex > summary"), profile.input);
}
async function openIndexedHelp(page, profile, topic) {
  await openHelpIndex(page, profile);
  await page.locator("#readerHelpTopic").selectOption(topic);
  await activate(page.locator("#readerHelpOpen"), profile.input);
  await page.locator("#readerContextHelp:popover-open").waitFor();
  equal("requested Help topic", await page.locator("#readerContextHelp").getAttribute("data-tip-id"), topic);
}
async function dismissHelpOutside(page, input) {
  const point = await page.evaluate(() => {
    const pane = document.querySelector("#detailPane"), help = document.querySelector("#readerContextHelp");
    const r = pane.getBoundingClientRect();
    for (const [x, y] of [[r.left + 3, r.top + 3], [r.right - 3, r.top + 3], [r.left + 3, r.bottom - 3]]) {
      const hit = document.elementFromPoint(x, y);
      if (pane.contains(hit) && !help.contains(hit) && !hit.closest("button, a, input, select, textarea, summary, [tabindex], [data-tooltip], .strong-token")) return { x, y };
    }
    return null;
  });
  check("outside dismissal has an uncovered neutral Study hit target", Boolean(point));
  if (input === "touch") await page.touchscreen.tap(point.x, point.y);
  else await page.mouse.click(point.x, point.y);
}
async function geometry(page, control = "#readerSettingsButton", owner = ".app-header") {
  return page.evaluate(({ control, owner }) => {
    const rect = node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const node = document.querySelector(control), bounds = rect(node), host = rect(document.querySelector(owner));
    const hit = document.elementFromPoint(bounds.left + bounds.width / 2, bounds.top + bounds.height / 2);
    return { control: bounds, owner: host, hit: Boolean(hit && node.contains(hit)), overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth, viewport: [innerWidth, innerHeight] };
  }, { control, owner });
}
function bounded(name, measured) {
  check(`${name}: target and hit ownership`, measured.control.height >= 43.5 && measured.hit);
  check(`${name}: contained and no horizontal overflow`, measured.control.left >= measured.owner.left - 1 && measured.control.right <= measured.owner.right + 1 && measured.control.top >= measured.owner.top - 1 && measured.control.bottom <= measured.owner.bottom + 1 && measured.overflow === 0);
}
async function contextScenario(page, profile) {
  await ready(page);
  equal("requested workspace width is applied", await page.locator("html").getAttribute("data-study-workspace-width"), profile.widthMode);
  activeResult.header = await geometry(page);
  bounded("header Settings", activeResult.header);
  activeResult.brandText = await page.locator("#homeButton h1").evaluate(node => {
    const range = document.createRange();
    range.selectNodeContents(node);
    const owner = node.closest("button").getBoundingClientRect();
    const text = [...range.getClientRects()].map(r => ({ left: r.left, right: r.right, top: r.top, bottom: r.bottom }));
    return { text, owner: { left: owner.left, right: owner.right, top: owner.top, bottom: owner.bottom } };
  });
  const brand = activeResult.brandText;
  check("rendered brand text stays in its header button", brand.text.every(r => r.left >= brand.owner.left && r.right <= brand.owner.right && r.top >= brand.owner.top && r.bottom <= brand.owner.bottom));
  await activate(page.locator('.verse-row[data-verse="1"] .strong-token[data-strong-code="H7462"]').first(), profile.input);
  await page.waitForFunction(() => document.querySelector(".strong-overview")?.textContent.includes("H7462") && document.querySelector(".strong-transliteration-symbol-slot .transliteration-symbol-chip"));
  await page.locator(".lexicon-extra .lexical-summary").waitFor();
  const button = await invoker(page);
  await button.focus();
  await settle(page);
  const before = await snapshot(page);
  check("committed Strong’s selection is locked", before.locked === "true");
  const controlId = await button.getAttribute("id");
  activeResult.invoker = await geometry(page, "#" + controlId, controlId === "studySettingsButton" ? ".detail-header" : ".app-header");
  bounded("active Settings invoker", activeResult.invoker);
  await openSettings(page, profile);
  equal("opening preserves Reader and Study", await snapshot(page), before);
  activeResult.wordControl = await geometry(page, "#readerDecorationMode", "#readerSettingsPanel");
  bounded("relocated word highlights", activeResult.wordControl);
  activeResult.panel = await page.locator("#readerSettingsPanel").evaluate(node => { const r = node.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: innerWidth, height: innerHeight }; });
  const p = activeResult.panel;
  check("Settings panel stays in viewport", p.left >= 7 && p.top >= 7 && p.right <= p.width - 7 && p.bottom <= p.height - 7);
  await page.screenshot({ path: path.join(evidence, activeResult.id + "-open.png") });
  await activate(page.locator("#readerDecorationHelp"), profile.input === "touch" ? "touch" : "pointer");
  equal("neutral Settings prose preserves context", await snapshot(page), before);
  check("prose does not dismiss Settings", await page.locator("#readerSettingsPanel").evaluate(node => node.matches(":popover-open")));
  await page.keyboard.press("Escape");
  await page.locator("#readerSettingsPanel").waitFor({ state: "hidden" });
  equal("Escape returns focus to the actual invoker", await page.evaluate(() => document.activeElement.id), controlId);
  equal("Escape preserves context and drawer", await snapshot(page), before);
  await button.press("Space");
  await page.locator("#readerSettingsPanel:popover-open").waitFor();
  await page.keyboard.press("Tab");
  equal("Tab reaches Settings content", await page.evaluate(() => document.activeElement.className), "reader-settings-body");
  await page.keyboard.press("Tab");
  equal("Tab reaches nearby word highlights Help", await page.evaluate(() => document.activeElement.dataset.readerHelpTopic), "word-highlights");
  await page.keyboard.press("Tab");
  equal("Tab reaches word highlights", await page.evaluate(() => document.activeElement.id), "readerDecorationMode");
  await page.locator("#readerSettingsClose").focus();
  await page.keyboard.press("Shift+Tab");
  await page.locator("#readerSettingsPanel").waitFor({ state: "hidden" });
  equal("Shift+Tab leaves Settings at its invoker", await page.evaluate(() => document.activeElement.id), controlId);
  bounded("keyboard return target is visibly reachable", await geometry(page, "#" + controlId, controlId === "studySettingsButton" ? ".detail-header" : ".app-header"));
  equal("keyboard dismissal preserves context", await snapshot(page), before);
  await openSettings(page, profile);
  await page.locator("#hideStudyWorkspace").focus();
  await page.locator("#readerSettingsPanel").waitFor({ state: "hidden" });
  equal("outside focus is not stolen", await page.evaluate(() => document.activeElement.id), "hideStudyWorkspace");
  equal("focus departure preserves context", await snapshot(page), before);
  await openSettings(page, profile);
  await activate(page.locator(controlId === "studySettingsButton" ? "#detailTitle" : "#chapterTitle"), profile.input === "touch" ? "touch" : "pointer");
  await page.locator("#readerSettingsPanel").waitFor({ state: "hidden" });
  equal("outside neutral light dismissal preserves context", await snapshot(page), before);
  equal("neutral light dismissal returns invoker focus", await page.evaluate(() => document.activeElement.id), controlId);
  await openSettings(page, profile);
  await activate(page.locator("#readerSettingsClose"), profile.input);
  equal("Close returns focus", await page.evaluate(() => document.activeElement.id), controlId);
  equal("Close preserves context", await snapshot(page), before);
  const symbolButton = page.locator(".strong-transliteration-symbol-slot .transliteration-symbol-chip").first();
  await symbolButton.scrollIntoViewIfNeeded();
  await symbolButton.focus();
  await settle(page);
  const guideBefore = await snapshot(page);
  await activate(symbolButton, profile.input);
  const shortHint = page.locator(".language-tooltip-layer:visible");
  await shortHint.waitFor();
  equal("short symbol hint preserves context before Settings", await snapshot(page), guideBefore);
  await openSettings(page, profile);
  check("Settings dismisses the prior inline glyph hint", await shortHint.isHidden());
  equal("symbol to Settings preserves context", await snapshot(page), guideBefore);
  await page.keyboard.press("Escape");
  equal("Settings Escape returns to its invoker", await page.evaluate(() => document.activeElement.id), controlId);
  await activate(symbolButton, profile.input);
  await page.locator(".language-tooltip-layer:visible").waitFor();
  await page.keyboard.press("Escape");
  check("small glyph hint can reopen and retain focus", await symbolButton.evaluate(node => document.activeElement === node));
  equal("symbol reopening preserves context", await snapshot(page), guideBefore);
  if (profile.name === "forced-reduced") {
    const marks = page.locator('#detailContext .target-tag-picker-trigger').first();
    await page.mouse.move(0, 0);
    await marks.hover();
    await page.waitForFunction(() => document.querySelector('#detailContext .target-tag-picker-trigger')?.getAttribute('aria-expanded') === 'true');
    check("real pointer movement still opens Study Marks after dismissal", await marks.getAttribute("aria-expanded") === "true");
    await page.keyboard.press("Escape");
    equal("explicit Marks dismissal restores Word/Verse state", await snapshot(page), guideBefore);
  }
}
async function contextualScenario(page, profile, word) {
  await ready(page, featureProfile, word);
  equal("requested contextual workspace width is applied", await page.locator("html").getAttribute("data-study-workspace-width"), profile.widthMode);
  const token = page.locator(`.verse-row[data-verse="1"] .strong-token[data-strong-code="${word.code}"]`).first();
  await activate(token, profile.input);
  await page.waitForFunction(code => document.querySelector(".strong-overview")?.textContent.includes(code) && document.querySelector(".strong-transliteration-symbol-slot .transliteration-symbol-chip"), word.code);
  await page.locator(".lexicon-extra .lexical-summary").waitFor();
  const sourceHelp = page.locator('.detail-title-block [data-reader-help-topic="study-preview"]');
  await sourceHelp.scrollIntoViewIfNeeded();
  await sourceHelp.focus();
  await settle(page);
  const before = await snapshot(page);
  check("contextual source starts at locked Strong’s selection", before.locked === "true" && before.view === "strongs" && before.words.some(item => item.code === word.code));
  const openSource = async () => {
    await activate(sourceHelp, profile.input);
    await page.locator("#readerContextHelp:popover-open").waitFor();
    equal("source Help uses actual displayed view", await page.locator("#readerContextHelp").getAttribute("data-displayed-view"), before.view);
    equal("source Help preserves the actual Study mode", await page.locator("#readerContextHelp").getAttribute("data-study-mode"), before.mode);
    equal("source Help title", await page.locator("#readerContextHelpTitle").textContent(), READER_HELP_TIPS.find(item => item.id === "study-preview").title);
    equal("source Help takes accessible Close focus", await page.evaluate(() => document.activeElement.id), "readerContextHelpClose");
    equal("source Help preserves exact Reader context", await snapshot(page), before);
  };
  await openSource();
  activeResult.help = await page.locator("#readerContextHelp").evaluate(node => {
    const rect = target => { const r = target.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom }; };
    return { tip: rect(node), host: rect(document.querySelector("#detailPane")), reader: rect(document.querySelector("#chapterContent")), owner: node.dataset.boundsOwner, mobile: matchMedia("(max-width: 768px)").matches };
  });
  const { tip, host, reader, owner, mobile } = activeResult.help;
  check("contextual Help is contained by Study", owner === "detailPane" && tip.left >= host.left && tip.right <= host.right && tip.top >= host.top && tip.bottom <= host.bottom);
  if (!mobile) check("Help does not obscure Reader Scripture", Math.max(0, Math.min(tip.right, reader.right) - Math.max(tip.left, reader.left)) * Math.max(0, Math.min(tip.bottom, reader.bottom) - Math.max(tip.top, reader.top)) === 0);
  bounded("Help Close remains visible and reachable", await geometry(page, "#readerContextHelpClose", "#readerContextHelp"));
  await page.locator(".reader-help-body").focus();
  await page.keyboard.press("End");
  bounded("Help Close remains reachable after body scrolling", await geometry(page, "#readerContextHelpClose", "#readerContextHelp"));
  await activate(page.locator("#readerContextHelpText"), profile.input === "touch" ? "touch" : "pointer");
  equal("neutral Help prose preserves context", await snapshot(page), before);
  check("neutral Help prose leaves the tip open", await page.locator("#readerContextHelp:popover-open").count() === 1);
  await page.screenshot({ path: path.join(evidence, activeResult.id + "-source.png") });
  await page.keyboard.press("Escape");
  check("Help Escape returns focus to actual source invoker", await sourceHelp.evaluate(node => document.activeElement === node));
  equal("Help Escape preserves exact context", await snapshot(page), before);
  await openSource();
  await dismissHelpOutside(page, profile.input);
  await page.locator("#readerContextHelp").waitFor({ state: "hidden" });
  check("neutral outside Help dismissal returns source focus", await sourceHelp.evaluate(node => document.activeElement === node));
  equal("neutral outside Help dismissal preserves context", await snapshot(page), before);
  await openSource();
  await activate(page.locator("#readerHelpDismiss"), profile.input);
  check("Dismiss retains the accessible Help icon",
    await page.locator("#readerContextHelp").isHidden()
      && await sourceHelp.isVisible() && await sourceHelp.textContent() === "?" && await sourceHelp.getAttribute("aria-label") === "Help: Word preview");
  equal("Dismiss leaves the optional hover hint available", await sourceHelp.getAttribute("title"), "Word preview");
  equal("Dismiss makes no preference write", await page.evaluate(key => localStorage.getItem(key), readerHelpStorageKey(featureProfile)), null);
  await openSource();
  await activate(page.locator("#readerHelpNever"), profile.input);
  check("Hiding a hint retains the accessible Help icon",
    await sourceHelp.isVisible() && await sourceHelp.textContent() === "?" && await sourceHelp.getAttribute("aria-label") === "Help: Word preview"
      && await sourceHelp.getAttribute("title") === "Help");
  equal("Never persists only this topic", await page.evaluate(key => JSON.parse(localStorage.getItem(key)).dismissedTipIds, readerHelpStorageKey(featureProfile)), ["study-preview"]);
  await openSource();
  await page.keyboard.press("Escape");
  const symbol = page.locator(".strong-transliteration-symbol-slot .transliteration-symbol-chip").first();
  await activate(symbol, profile.input);
  const hint = page.locator(".language-tooltip-layer:visible");
  await hint.waitFor();
  check("one glyph opens a brief explanation instead of a giant guide",
    (await hint.textContent()).includes(await symbol.textContent())
      && await page.locator(".transliteration-guide-popover").count() === 0);
  await page.keyboard.press("Escape");
  await hint.waitFor({ state: "hidden" });
  check("symbol Escape preserves focus", await symbol.evaluate(node => document.activeElement === node));
  await openSource();
  check("brief hints and the one header Help share the Study surface",
    await page.locator(".transliteration-guide-trigger").count() === 0);
  await page.keyboard.press("Escape");
  equal("symbol hints and Help preserve exact Reader context", await snapshot(page), before);
  const settingsButton = await openSettings(page, profile);
  const wordHelp = page.locator('#readerSettingsPanel [data-reader-help-topic="word-highlights"]');
  await activate(wordHelp, profile.input);
  await page.locator("#readerContextHelp:popover-open").waitFor();
  check("Settings remains open for nested Help", await page.locator("#readerSettingsPanel:popover-open").count() === 1);
  equal("nested Help is bounded by Settings", await page.locator("#readerContextHelp").getAttribute("data-bounds-owner"), "readerSettingsPanel");
  await page.keyboard.press("Escape");
  check("first Escape returns to nested Help invoker", await wordHelp.evaluate(node => document.activeElement === node));
  check("first Escape retains parent Settings", await page.locator("#readerSettingsPanel:popover-open").count() === 1);
  await page.keyboard.press("Escape");
  check("second Escape returns to Settings invoker", await settingsButton.evaluate(node => document.activeElement === node));
  equal("nested Help preserves exact Reader context", await snapshot(page), before);
  for (const topic of ["study-preview"]) {
    const nearby = page.locator(`#detailPane [data-reader-help-topic="${topic}"]`);
    await nearby.focus();
    await settle(page);
    const nearbyBefore = await snapshot(page);
    await activate(nearby, profile.input);
    await page.locator("#readerContextHelp:popover-open").waitFor();
    equal("nearby Study Help matches its requested topic", await page.locator("#readerContextHelp").getAttribute("data-tip-id"), topic);
    equal("nearby Study Help preserves exact context", await snapshot(page), nearbyBefore);
    await page.keyboard.press("Escape");
    check("nearby Study Help returns focus to its actual invoker", await nearby.evaluate(node => document.activeElement === node));
    equal("nearby Study Help dismissal preserves context", await snapshot(page), nearbyBefore);
  }
  if (profile.input !== "touch" && profile.viewport.width > 768) {
    await activate(page.locator("#clearDetail"), profile.input);
    await token.hover();
    await page.waitForFunction(code => document.querySelector("#detailPane")?.dataset.hoverLocked === "false" && document.querySelector(".strong-overview")?.textContent.includes(code), word.code);
    await page.locator(".lexicon-extra .lexical-summary").waitFor();
    await sourceHelp.focus();
    await settle(page);
    const following = await snapshot(page);
    await activate(sourceHelp, profile.input);
    await page.locator("#readerContextHelp:popover-open").waitFor();
    equal("Following Help preserves preview context", await snapshot(page), following);
    await sourceHelp.evaluate(node => { window.__previousHelpInvoker = node; });
    const other = page.locator(`.verse-row[data-verse="1"] .strong-token:not([data-strong-code="${word.code}"])`).first();
    const nextCode = await other.getAttribute("data-strong-code");
    check("Following replacement uses a different real word", Boolean(nextCode) && nextCode !== word.code);
    await other.hover();
    await page.waitForFunction(code => document.querySelector(".strong-overview")?.textContent.includes(code), nextCode);
    await page.locator("#readerContextHelp").waitFor({ state: "hidden", timeout: 8000 });
    check("new Following word dismisses old Help without losing the header control",
      await sourceHelp.getAttribute("aria-expanded") === "false");
    check("single Study Help remains attached across Following previews",
      await page.evaluate(() => window.__previousHelpInvoker.isConnected)
        && await page.locator(".detail-header [data-reader-help-topic]").count() === 1);
    if (await page.locator("#readerContextHelp:popover-open").count()) await page.keyboard.press("Escape");
    equal("replacement preview stays Following", await page.locator("#detailPane").getAttribute("data-hover-locked"), "false");
    equal("replacement preview preserves Reader route", (await snapshot(page)).route, following.route);
  } else activeResult.followingHover = "NOT RUN: touch has no hover; this check belongs to pointer/keyboard desktop contextual cases";
  // Open Tags through its real Reader action; on mobile the Study drawer must
  // first close so the action is actually reachable.
  if (mobile) await activate(page.locator("#hideStudyWorkspace"), profile.input);
  await activate(page.locator("#showTags"), profile.input);
  await page.waitForFunction(() => document.querySelector("#detailPane")?.dataset.displayedView === "study-marks");
  const tagsHelp = page.locator('#detailContent [data-reader-help-topic="study-marks"]');
  await tagsHelp.scrollIntoViewIfNeeded();
  await tagsHelp.focus();
  await settle(page);
  const tagsBefore = await snapshot(page);
  await activate(tagsHelp, profile.input);
  await page.locator("#readerContextHelp:popover-open").waitFor();
  equal("actual Tags affordance opens Study Marks Help", await page.locator("#readerContextHelp").getAttribute("data-tip-id"), "study-marks");
  equal("Tags Help preserves its full displayed context", await snapshot(page), tagsBefore);
  await activate(page.locator("#readerContextHelpClose"), profile.input);
  check("Tags Help Close returns to its actual invoker", await tagsHelp.evaluate(node => document.activeElement === node));
  equal("Tags Help Close preserves its full displayed context", await snapshot(page), tagsBefore);
}
async function preferencesScenario(page, profile) {
  await ready(page);
  await openSettings(page, profile);
  for (const mode of ["always", "verse", "word", "off"]) {
    await page.getByLabel("Word highlights", { exact: true }).selectOption(mode);
    equal("word highlights mode " + mode, await page.evaluate(key => ({ mode: document.documentElement.dataset.readerWordDecoration, stored: localStorage.getItem(key) }), READER_DECORATION_STORAGE_KEY), { mode, stored: mode });
  }
  await page.keyboard.press("Escape");
  await activate(page.locator('.verse-row[data-verse="1"] .strong-token[data-strong-code="H7462"]').first(), profile.input);
  await page.waitForFunction(() => document.querySelector(".strong-overview")?.textContent.includes("H7462"));
  await page.locator(".lexicon-extra .lexical-summary").waitFor();
  check("Strong’s remains interactive with decoration hidden", await page.locator(".strong-overview").isVisible());
  await (await invoker(page)).focus();
  await settle(page);
  const selectedContext = await snapshot(page);
  await openSettings(page, profile);
  for (const mode of ["verse", "off"]) {
    await page.getByLabel("Word highlights", { exact: true }).selectOption(mode);
    equal("changing word highlights preserves committed context", await snapshot(page), selectedContext);
  }
  check("Settings starts with deliberate Help index collapsed", !await page.locator("#readerHelpIndex").evaluate(node => node.open));
  await openIndexedHelp(page, profile, "writeups");
  await activate(page.locator("#readerHelpDismiss"), profile.input);
  check("Dismiss hides only the open tip", await page.locator("#readerContextHelp").isHidden() && await page.locator("#readerSettingsPanel:popover-open").count() === 1);
  equal("Dismiss returns to the actual surviving invoker", await page.evaluate(() => document.activeElement.id), "readerHelpOpen");
  equal("Dismiss does not persist a hidden tip", await page.evaluate(key => localStorage.getItem(key), stableKey), null);
  await openIndexedHelp(page, profile, "writeups");
  await activate(page.locator("#readerHelpNever"), profile.input);
  equal("Don’t show again persists only the tip ID", await page.evaluate(key => JSON.parse(localStorage.getItem(key)).dismissedTipIds, stableKey), ["writeups"]);
  check("suppressed suggestion remains manually available", !await page.locator('#readerHelpTopic option[value="writeups"]').isDisabled());
  await openIndexedHelp(page, profile, "writeups");
  await page.keyboard.press("Escape");
  equal("Help dismissal preserves committed context", await snapshot(page), selectedContext);
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "BSB data loaded");
  await openSettings(page, profile);
  equal("word mode survives reload", await page.locator("#readerDecorationMode").inputValue(), "off");
  equal("hidden suggestion survives reload", await page.evaluate(key => JSON.parse(localStorage.getItem(key)).dismissedTipIds, stableKey), ["writeups"]);
  await openIndexedHelp(page, profile, "writeups");
  await page.keyboard.press("Escape");
  await page.locator("#readerShowTips").uncheck();
  await page.reload();
  await page.waitForFunction(() => document.querySelector("#statusText")?.textContent === "BSB data loaded");
  await openSettings(page, profile);
  check("global tips-off survives reload", !await page.locator("#readerShowTips").isChecked());
  check("tips-off hides extra hover hints but keeps the manual Help",
    await page.locator('#readerSettingsPanel [data-reader-help-topic="word-highlights"]').isVisible()
      && await page.locator('#readerSettingsPanel [data-reader-help-topic="word-highlights"]').getAttribute("title") === "Help");
  await openIndexedHelp(page, profile, "writeups");
  await page.keyboard.press("Escape");
  equal("restore action uses the visible owner label", await page.locator("#readerHelpReset").textContent(), "Restore hidden tips");
  await activate(page.locator("#readerHelpReset"), profile.input);
  check("reset restores short hover hints without duplicate Help labels",
    await page.locator("#readerShowTips").isChecked()
      && await page.locator('#readerSettingsPanel [data-reader-help-topic="word-highlights"]').getAttribute("title") === "Word highlights");
  equal("reset clears only suppressed suggestion IDs", await page.evaluate(key => JSON.parse(localStorage.getItem(key)), stableKey), { version: 1, showTips: true, dismissedTipIds: [] });
  await page.context().setOffline(true);
  await openIndexedHelp(page, profile, "panel-navigation");
  equal("bundled Help remains available offline", await page.locator("#readerContextHelpText").textContent(), READER_HELP_TIPS.find(item => item.id === "panel-navigation").text);
  check("at most one Help card", await page.locator("#readerContextHelp:popover-open").count() === 1);
  await page.screenshot({ path: path.join(evidence, activeResult.id + "-offline.png") });
  await page.context().setOffline(false);
}
async function draftScenario(page, profile) {
  await ready(page);
  await activate(page.locator("#showWriteups"), profile.input);
  await page.locator('.passage-writeups-view[data-writeup-mode="list"]').waitFor();
  await activate(page.getByRole("button", { name: "New write-up", exact: true }), profile.input);
  const body = page.locator('.passage-writeup-form textarea[name="body"]');
  await body.fill("Synthetic unsaved Settings preservation note. No personal study data.");
  await body.evaluate(node => { window.__settingsDraftNode = node; node.setSelectionRange(10, 17); });
  const button = await invoker(page);
  await button.focus();
  await settle(page);
  const before = await snapshot(page);
  await openSettings(page, profile);
  equal("Settings keeps the actual unsaved draft node, text and caret", await snapshot(page), before);
  equal("context Help selects Write-ups", await page.locator("#readerHelpTopic").inputValue(), "writeups");
  await openIndexedHelp(page, profile, "writeups");
  await activate(page.locator("#readerContextHelpText"), profile.input === "touch" ? "touch" : "pointer");
  await page.keyboard.press("Escape");
  check("draft Help Escape keeps Settings available", await page.locator("#readerSettingsPanel:popover-open").count() === 1);
  await page.keyboard.press("Escape");
  equal("draft survives Help and Escape without save/navigation", await snapshot(page), before);
  const nearby = page.locator('.passage-writeups-view [data-reader-help-topic="writeups"]');
  await nearby.scrollIntoViewIfNeeded();
  await nearby.focus();
  await settle(page);
  const nearbyBefore = await snapshot(page);
  await activate(nearby, profile.input);
  await page.locator("#readerContextHelp:popover-open").waitFor();
  equal("nearby Write-ups Help uses the writeups topic", await page.locator("#readerContextHelp").getAttribute("data-tip-id"), "writeups");
  await activate(page.locator("#readerContextHelpClose"), profile.input);
  equal("nearby Help preserves unsaved draft identity, text and caret", await snapshot(page), nearbyBefore);
  await page.screenshot({ path: path.join(evidence, activeResult.id + "-retained.png") });
}
async function storageScenario(page, profile, storageMode) {
  await ready(page);
  equal("Help initialization never writes", await page.evaluate(() => window.__helpWriteCount), 0);
  await openSettings(page, profile);
  await openHelpIndex(page, profile);
  await activate(page.locator("#readerHelpReset"), profile.input);
  await page.locator("#readerShowTips").uncheck();
  check("unavailable/unknown storage reports session-only choices", (await page.locator("#readerHelpStatus").textContent()).includes("session only"));
  check("tips choices remain usable in memory", !await page.locator("#readerShowTips").isChecked());
  await openIndexedHelp(page, profile, "study-preview");
  equal("manual Help stays usable with unavailable storage", await page.locator("#readerContextHelpText").textContent(), READER_HELP_TIPS.find(item => item.id === "study-preview").text);
  check("open Help truthfully reports session-only state", (await page.locator("#readerContextHelpStatus").textContent()).includes("session only"));
  equal("original Help bytes remain unchanged", await page.evaluate(() => window.__readHelpRaw()), storageMode === "malformed" ? "{preserve" : storageMode === "future" ? '{"version":2,"owner":"preserve"}' : null);
  if (storageMode !== "write-denied") equal("blocked or unknown storage never attempts a write", await page.evaluate(() => window.__helpWriteCount), 0);
  await page.screenshot({ path: path.join(evidence, activeResult.id + "-session.png") });
}
async function profileScenario(page, profile) {
  await ready(page);
  await openSettings(page, profile);
  await page.locator("#readerShowTips").uncheck();
  const lab = await page.context().newPage();
  try {
    await ready(lab, "lab");
    await openSettings(lab, profile);
    check("Lab does not inherit Stable tips-off", await lab.locator("#readerShowTips").isChecked());
    await openIndexedHelp(lab, profile, "source-words");
    await activate(lab.locator("#readerHelpNever"), profile.input);
    equal("same-origin profiles use independent Help records", await lab.evaluate(({ stableKey, labKey }) => ({ stable: JSON.parse(localStorage.getItem(stableKey)), lab: JSON.parse(localStorage.getItem(labKey)) }), { stableKey, labKey: readerHelpStorageKey("lab") }), {
      stable: { version: 1, showTips: false, dismissedTipIds: [] }, lab: { version: 1, showTips: true, dismissedTipIds: ["source-words"] },
    });
    // Restoring isolated synthetic browser storage in a fresh context proves
    // browser persistence only; it is not a native or installed restart claim.
    const savedStorage = await page.context().storageState();
    const restored = await contextFor(profile, { storageState: savedStorage });
    try {
      const fresh = await restored.newPage();
      await ready(fresh);
      await openSettings(fresh, profile);
      check("fresh isolated browser context retains Stable Help choice", !await fresh.locator("#readerShowTips").isChecked());
    } finally { await restored.close(); }
  } finally { await lab.close(); }
}

try {
  browser = await chromium.launch({ executablePath, headless: true, args: ["--disable-background-networking", "--disable-extensions", "--no-default-browser-check", "--no-first-run"] });
  report.browserVersion = browser.version();
  for (const scenario of selectedScenarios) {
    const scenarioProfiles = ["context", "contextual"].includes(scenario) ? selectedProfiles : option("--profile") ? selectedProfiles
      : [selectedProfiles[0], ...(scenario === "preferences" || scenario === "draft" ? selectedProfiles.filter(profile => profile.name === "touch-dark") : [])];
    for (const profile of scenarioProfiles) for (const storageMode of scenario === "storage" ? ["read-denied", "write-denied", "malformed", "future"] : [""]) for (const word of scenario === "contextual" ? selectedWords : [null]) {
      const context = await contextFor(profile);
      if (storageMode) await context.addInitScript(({ key, mode, origin }) => {
        if (location.origin !== origin) return;
        const get = Storage.prototype.getItem, set = Storage.prototype.setItem;
        if (mode === "malformed") set.call(localStorage, key, "{preserve");
        if (mode === "future") set.call(localStorage, key, '{"version":2,"owner":"preserve"}');
        window.__helpWriteCount = 0;
        window.__readHelpRaw = () => get.call(localStorage, key);
        Storage.prototype.getItem = function (name) { if (name === key && mode === "read-denied") throw new DOMException("Synthetic Help-only denial", "SecurityError"); return get.call(this, name); };
        Storage.prototype.setItem = function (name, value) { if (name === key) { window.__helpWriteCount += 1; if (mode === "write-denied") throw new DOMException("Synthetic Help-only quota", "QuotaExceededError"); } return set.call(this, name, value); };
      }, { key: stableKey, mode: storageMode, origin: new URL(url).origin });
      const page = await context.newPage();
      const errors = [], failures = [];
      context.on("page", other => other.on("pageerror", error => errors.push(error.message)));
      page.on("pageerror", error => errors.push(error.message));
      page.on("console", message => { if (message.type() === "error") errors.push(message.text()); });
      page.on("response", response => { if (response.url().startsWith(url) && response.status() >= 400) failures.push(`${response.status()} ${response.url()}`); });
      activeResult = { id: `${scenario}-${profile.name}${word ? "-" + featureProfile + "-" + word.code : ""}${storageMode ? "-" + storageMode : ""}`, scenario, profile: profile.name, featureProfile: word ? featureProfile : "stable", ...(word ? { word: word.code } : {}), status: "RUNNING", checks: [] };
      report.results.push(activeResult);
      try {
        if (scenario === "context") await contextScenario(page, profile);
        if (scenario === "contextual") await contextualScenario(page, profile, word);
        if (scenario === "preferences") await preferencesScenario(page, profile);
        if (scenario === "draft") await draftScenario(page, profile);
        if (scenario === "storage") await storageScenario(page, profile, storageMode);
        if (scenario === "profiles") await profileScenario(page, profile);
        equal("no page/console errors", errors, []);
        equal("no failing app responses", failures, []);
        activeResult.status = "PASS";
      } catch (error) {
        activeResult.status = "FAIL";
        activeResult.error = error.stack || String(error);
        activeResult.observed = await snapshot(page).catch(() => null);
        activeResult.inputTrace = await page.evaluate(() => window.__settingsInputTrace).catch(() => null);
        activeResult.errors = errors; activeResult.responses = failures;
        await page.screenshot({ path: path.join(evidence, activeResult.id + "-failure.png") }).catch(() => {});
        throw error;
      } finally { await saveReport(); await context.close(); }
    }
  }
  report.status = "PASS";
} catch (error) {
  report.status = "FAIL";
  report.firstFailure = error.stack || String(error);
  process.exitCode = 1;
} finally {
  await saveReport();
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  console.log(JSON.stringify({ status: report.status, head, passed: report.results.filter(result => result.status === "PASS").length, total: report.results.length, report: reportPath, firstFailure: report.firstFailure || null }, null, 2));
}
