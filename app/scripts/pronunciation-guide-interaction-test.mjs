#!/usr/bin/env node
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";
import { transliterationGuideSymbols } from "../src/language-tooltips.js";

const output = process.env.BIBLE_GUIDE_EVIDENCE_DIR;
assert(output && path.isAbsolute(output) && existsSync(output), "An existing external evidence directory is required");
const relativeOutput = path.relative(process.cwd(), output);
assert(path.isAbsolute(relativeOutput) || relativeOutput === ".." || relativeOutput.startsWith(".." + path.sep), "Evidence must be outside the checkout");
const option = name => process.argv.find(arg => arg.startsWith(name + "="))?.slice(name.length + 1);
const profiles = [
  { name: "desktop-light", viewport: { width: 1280, height: 900 }, colorScheme: "light", input: "pointer" },
  { name: "narrow-dark", viewport: { width: 820, height: 900 }, colorScheme: "dark", input: "keyboard" },
  { name: "touch-light", viewport: { width: 390, height: 844 }, colorScheme: "light", input: "touch", isMobile: true, hasTouch: true },
  { name: "touch-dark", viewport: { width: 390, height: 844 }, colorScheme: "dark", input: "touch", isMobile: true, hasTouch: true },
  { name: "forced-reduced", viewport: { width: 1024, height: 800 }, colorScheme: "dark", forcedColors: "active", reducedMotion: "reduce", input: "keyboard" },
];
const words = [
  { language: "hebrew", book: "psalms", chapter: 23, title: "Psalms 23", code: "H7462" },
  { language: "greek", book: "john", chapter: 1, title: "John 1", code: "G746" },
];
for (const [name, values] of [["--profile", profiles.map(p => p.name)], ["--surface", ["strongs", "language-study"]], ["--word", words.map(word => word.code)]]) {
  if (option(name)) assert(values.includes(option(name)), "Unknown " + name);
}
const head = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
if (option("--expected-head")) assert.equal(head, option("--expected-head"), "Unexpected source SHA");
const status = execFileSync("git", ["status", "--porcelain=v1"], { encoding: "utf8" }).trim();
const report = { source: { head, status }, scope: "isolated Edge click-first transliteration symbol hints", results: [], status: "RUNNING" };
const executablePath = "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe";
assert(existsSync(executablePath));
const { server, url } = await startStaticAppServer({ port: 0 });
let browser;

async function snapshot(page) {
  return page.evaluate(() => {
    const pane = document.querySelector("#detailPane");
    const keys = selector => [...document.querySelectorAll(selector)].map(node => ({
      ref: node.dataset.refKey || "", key: node.dataset.interlinearKey || "", code: node.dataset.strongCode || "",
    }));
    return {
      route: location.hash, history: history.length, pageScroll: [scrollX, scrollY],
      readerScroll: document.querySelector("#chapterContent")?.scrollTop,
      detailScroll: document.querySelector("#detailContent")?.scrollTop,
      title: document.querySelector("#detailTitle")?.textContent,
      view: pane?.dataset.displayedView, mode: pane?.dataset.panelMode, locked: pane?.dataset.hoverLocked,
      back: document.querySelector("#detailBack")?.disabled, forward: document.querySelector("#detailForward")?.disabled,
      verses: keys(".reader-context-verse"), words: keys(".reader-context-word"), cards: keys(".interlinear-hover"),
      spelling: [...document.querySelectorAll(".strong-source-word, .strong-overview-translit, .token-original")].map(n => n.textContent),
    };
  });
}
async function activate(locator, input) {
  if (input === "touch") await locator.tap();
  else if (input === "keyboard") { await locator.focus(); await locator.press("Enter"); }
  else await locator.click();
}
async function readerTooltipGeometry(page, token, input, result) {
  if (input === "touch") {
    result.readerTooltip = "NOT RUN: touch activation has no hover; selected-form association is checked below";
    return;
  }
  if (input === "keyboard") await token.focus(); else await token.hover();
  await page.locator(".language-tooltip-layer:visible").waitFor();
  result.readerTooltip = await token.evaluate(node => {
    const rect = element => { const r = element.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }; };
    const layer = document.querySelector(".language-tooltip-layer"), tooltip = rect(layer);
    const headings = [document.querySelector("#chapterTitle"), ...document.querySelectorAll("#chapterContent .presentation-block.section_heading, #chapterContent .presentation-block.psalm_superscription")]
      .filter(heading => heading?.getClientRects().length).map(heading => {
        const bounds = rect(heading);
        return { selector: heading.id || heading.className, rect: bounds, intersectionArea: Math.max(0, Math.min(tooltip.right, bounds.right) - Math.max(tooltip.left, bounds.left)) * Math.max(0, Math.min(tooltip.bottom, bounds.bottom) - Math.max(tooltip.top, bounds.top)) };
      });
    return { token: rect(node), tooltip, headings, pointerEvents: getComputedStyle(layer).pointerEvents, viewport: [innerWidth, innerHeight] };
  });
  // Capture the measured result before an assertion so a regression retains the
  // actual obstruction, not only the later Strong's selection screenshot.
  await page.screenshot({ path: path.join(output, result.id + "-reader-tooltip.png") });
  const measured = result.readerTooltip;
  assert(measured.headings.length > 0, "Reader tooltip diagnostic has real heading geometry");
  assert(measured.headings.every(heading => heading.intersectionArea === 0), "Reader Strong's definition leaves chapter, section and Psalm headings unobscured");
  assert.equal(measured.pointerEvents, "none", "Reader definition retains pointer pass-through");
  assert(measured.tooltip.left >= 10 && measured.tooltip.top >= 10 && measured.tooltip.right <= measured.viewport[0] - 10 && measured.tooltip.bottom <= measured.viewport[1] - 10, "Reader definition retains viewport bounds");
}

// Actual user interaction: small glyphs alongside the original displayed word,
// no second long "Pronunciation guide" dialog or redundant word-card Help.
async function prepare(page, baseUrl, profile, word, surface, result) {
  await page.goto(baseUrl + "/#/read/bsb/" + word.book + "/" + word.chapter + "/1");
  await page.waitForFunction(title => document.querySelector("#chapterTitle")?.textContent === title
    && document.querySelector("#statusText")?.textContent === "BSB data loaded", word.title);
  if (await page.evaluate(() => document.documentElement.dataset.theme) !== profile.colorScheme) {
    await page.locator("#themeToggle").click();
  }
  if (surface === "strongs") {
    const token = page.locator('.verse-row[data-verse="1"] .strong-token[data-strong-code="' + word.code + '"]').first();
    await readerTooltipGeometry(page, token, profile.input, result);
    await activate(token, profile.input);
    await page.waitForFunction(code =>
      document.querySelector(".strong-overview")?.textContent.includes(code) &&
      document.querySelector(".strong-transliteration-symbol-slot .transliteration-symbol-chip"), word.code);
    return page.locator(".strong-form-value");
  }
  await activate(page.locator('.verse-row[data-verse="1"] .verse-number'), profile.input);
  await page.locator(".parallel-verse.active").waitFor();
  await activate(page.locator('#detailContext [data-panel-scope="verse"] .verse-context-tab[data-visible-label="Language Study"]'), profile.input);
  const card = page.locator('.interlinear-verse-section[data-verse="1"] .original-language-word-card[data-strong-code="' + word.code + '"]').first();
  await card.locator(".original-language-word-source .transliteration-symbol-chip").first().waitFor();
  return card.locator(".original-language-word-source");
}

async function tooltipGeometry(page) {
  return page.evaluate(() => {
    const layer = document.querySelector(".language-tooltip-layer");
    const r = layer.getBoundingClientRect();
    const pane = document.querySelector("#detailPane").getBoundingClientRect();
    return {
      left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      paneLeft: pane.left, paneRight: pane.right,
      viewport: [innerWidth, innerHeight],
      overflow: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      pointerEvents: getComputedStyle(layer).pointerEvents,
    };
  });
}

try {
  browser = await chromium.launch({ executablePath, headless: true });
  report.browserVersion = browser.version();
  for (const profile of profiles.filter(p => !option("--profile") || option("--profile") === p.name)) {
    for (const word of words.filter(w => !option("--word") || w.code === option("--word"))) {
      for (const surface of ["strongs", "language-study"].filter(s => !option("--surface") || s === option("--surface"))) {
        const { name, input, ...contextOptions } = profile;
        const context = await browser.newContext(contextOptions);
        const page = await context.newPage(), errors = [], failures = [];
        let releaseLexicon;
        if (name === "desktop-light" && surface === "strongs") {
          const pendingLexicon = new Promise(resolve => { releaseLexicon = resolve; });
          await context.route("**/lexicon/**", async route => { await pendingLexicon; await route.continue(); });
        }
        page.on("pageerror", e => errors.push(e.message));
        page.on("console", m => { if (m.type() === "error") errors.push(m.text()); });
        page.on("response", r => { if (r.url().startsWith(url) && r.status() >= 400) failures.push(r.status() + " " + r.url()); });
        const id = name + "-" + word.code + "-" + surface;
        const result = { id, profile: name, language: word.language, surface, status: "RUNNING" };
        report.results.push(result);
        try {
          const owner = await prepare(page, url, profile, word, surface, result);
          const symbol = owner.locator(".transliteration-symbol-chip").first();
          await symbol.scrollIntoViewIfNeeded();
          const spelling = surface === "strongs"
            ? await owner.evaluate(node => {
                const t = node.querySelector(".strong-overview-translit");
                return t && !t.hidden ? t.textContent : node.querySelector(".strong-source-word").textContent;
              })
            : await owner.evaluate(node => {
                const original = node.querySelector(".token-original");
                const transliteration = node.querySelector(".token-translit");
                return original?.querySelector(".transliteration-symbol") ? original.textContent
                  : transliteration?.textContent || "";
              });
          const expected = transliterationGuideSymbols(spelling, word.language).map(item => item.character);
          const actual = await owner.locator(".transliteration-symbol-chip").allTextContents();
          assert(expected.length > 0 && expected.length <= 10, "Expected a small number of supported symbols");
          assert.deepEqual(actual, expected, "Only actual, unique symbols appear as small keys");
          assert.equal(await page.locator(".transliteration-guide-trigger, .transliteration-guide-popover").count(), 0,
            "No old large pronunciation-guide UI remains");
          assert.equal(await owner.locator('[data-reader-help-topic="source-words"]').count(), 0,
            "No redundant Help button beside selected spelling");
          await symbol.focus();
          await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
          const before = await snapshot(page);
          if (input === "pointer") {
            // Real pointer travel from the selected Reader word into Study
            // used to clear its committed highlight at mouseout, although
            // the detail panel remained Locked. Check before activation too.
            await symbol.hover();
            assert.deepEqual(await snapshot(page), before,
              "Pointer travel to the symbol retains the locked Reader word and verse");
          }
          assert((await symbol.boundingBox()).height >= 44, "Symbol key has a practical touch target");
          assert((await symbol.getAttribute("aria-label")).includes(await symbol.textContent()),
            "Accessible name identifies the actual glyph");
          await activate(symbol, input);
          const layer = page.locator(".language-tooltip-layer:visible");
          await layer.waitFor();
          const tooltip = await layer.textContent();
          assert(tooltip.includes(await symbol.textContent()) && tooltip.length < 180,
            "A single glyph opens one concise explanation");
          assert.deepEqual(await snapshot(page), before, "Symbol activation preserves exact Reader and Study context");
          result.tooltip = await tooltipGeometry(page);
          const g = result.tooltip;
          assert(g.left >= g.paneLeft - 1 && g.right <= g.paneRight + 1 && g.top >= 0
            && g.bottom <= g.viewport[1] && g.overflow === 0 && g.pointerEvents === "none",
            "Brief tooltip remains in Study bounds without horizontal overflow");
          if (releaseLexicon) {
            await symbol.evaluate(node => { window.__symbolBeforeHydration = node; });
            releaseLexicon();
            await page.locator(".lexicon-extra .lexical-summary").waitFor();
            assert(await symbol.evaluate(node => node.isConnected && node === window.__symbolBeforeHydration),
              "Unchanged late lexical data must preserve the selected inline symbol");
            assert.deepEqual(await snapshot(page), before, "Late lexical response preserves Reader state");
            result.delayedLexiconHydration = "PASS";
          }
          await page.screenshot({ path: path.join(output, id + "-symbols.png") });
          // Capture the actual node before Escape. When a prior document
          // handler mistakenly resets Study, a re-resolved locator would hang
          // for 30 seconds instead of reporting the lost selection directly.
          await symbol.evaluate(node => { window.__symbolBeforeEscape = node; });
          await page.keyboard.press("Escape");
          await layer.waitFor({ state: "hidden" });
          const dismissed = await page.evaluate(() => ({
            connected: window.__symbolBeforeEscape?.isConnected === true,
            focused: document.activeElement === window.__symbolBeforeEscape,
            view: document.querySelector("#detailPane")?.dataset.displayedView || "",
            locked: document.querySelector("#detailPane")?.dataset.hoverLocked || "",
          }));
          result.escape = dismissed;
          assert(dismissed.connected && dismissed.focused, "Escape must retain and focus the original selected symbol");
          assert.deepEqual(await snapshot(page), before, "Escape preserves Reader and Study");
          assert.deepEqual(errors, [], "No runtime errors");
          assert.deepEqual(failures, [], "No packaged-data failures");
          Object.assign(result, { status: "PASS", spelling, actualSymbols: actual });
        } catch (e) {
          Object.assign(result, { status: "FAIL", error: e.stack, errors, failures, state: await snapshot(page).catch(() => null) });
          await page.screenshot({ path: path.join(output, id + "-failure.png") }).catch(() => {});
          throw e;
        } finally {
          releaseLexicon?.();
          await context.unrouteAll({ behavior: "wait" });
          await context.close();
        }
      }
    }
  }
  report.status = "PASS";
} catch (error) {
  report.status = "FAIL";
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
  await writeFile(path.join(output, "report.json"), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report, null, 2));
}
