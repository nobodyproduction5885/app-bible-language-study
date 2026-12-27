#!/usr/bin/env node
// Read-only, owner-local comparison of actual bundled Hebrew/Greek Language Study.
// Images contain packaged Bible text and must remain outside Git.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "./serve-app.mjs";

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const idx = process.argv.indexOf("--out");
const outputArg = idx >= 0 ? process.argv[idx + 1] : null;
assert.ok(outputArg && path.isAbsolute(outputArg), "Provide an absolute --out evidence directory");
const out = path.resolve(outputArg);
assert.ok(!out.toLowerCase().startsWith((repoRoot + path.sep).toLowerCase()), "Do not store browser evidence in the repo");
const evidenceStat = await fs.lstat(out);
assert.ok(evidenceStat.isDirectory() && !evidenceStat.isSymbolicLink());
assert.deepEqual(await fs.readdir(out), [], "Use a fresh, empty evidence directory");

const candidates = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];
const edge = candidates.find((candidate) => existsSync(candidate));
assert.ok(edge, "Microsoft Edge must be installed (no Chrome fallback)");

const passages = [
  { key: "psalms-23", book: "psalms", chapter: 23, title: "Psalms 23", language: "he" },
  { key: "john-1", book: "john", chapter: 1, title: "John 1", language: "el" },
];
const CARD = '.interlinear-verse-section[data-verse="1"]:not(.interlinear-superscription-section) .original-language-word-card';
let phase = "preflight";
const report = {
  edge_language_study_capture: "NOT RUN",
  qualitative_layout_verdict: "REVIEW_REQUIRED",
  viewport: { width: 1600, height: 900 },
  cases: [],
  images: [],
};
let server, browser;
function rect(node) {
  const r = node?.getBoundingClientRect();
  return r ? { x: +r.x.toFixed(1), y: +r.y.toFixed(1), width: +r.width.toFixed(1),
    height: +r.height.toFixed(1) } : null;
}
async function geometry(page) {
  return page.evaluate(({ cardSelector }) => {
    const rounded = (n) => +n.toFixed(1);
    const box = (node) => {
      const r = node?.getBoundingClientRect();
      return r ? { x: rounded(r.x), y: rounded(r.y), width: rounded(r.width),
        height: rounded(r.height) } : null;
    };
    const cards = [...document.querySelectorAll(cardSelector)];
    const first = cards.slice(0, 8);
    const columns = [];
    for (const card of first) {
      const x = card.getBoundingClientRect().x;
      if (!columns.some((c) => Math.abs(c - x) <= 2)) columns.push(x);
    }
    const pane = document.querySelector("#detailPane");
    const content = document.querySelector("#detailContent");
    const section = document.querySelector(".interlinear-verse-section[data-original-language-study='true']");
    const source = document.querySelector(".original-language-source-card");
    return {
      mode: document.documentElement.dataset.studyWorkspaceWidth || null,
      title: document.querySelector("#detailTitle")?.textContent?.trim() || null,
      chapterTitle: document.querySelector("#chapterTitle")?.textContent?.trim() || null,
      pane: box(pane), source: box(source), section: box(section),
      sourceEditions: [...document.querySelectorAll('.interlinear-verse-section[data-verse="1"]:not(.interlinear-superscription-section) .source-text-row[data-source-id]')].map((n) => n.dataset.sourceId).filter(Boolean),
      totalCards: cards.length,
      columnCountFirstEight: columns.length,
      firstCardIdentities: first.map((c) => ({
        verse: c.closest(".interlinear-verse-section")?.dataset.verse || "",
        token: c.dataset.tokenIndex || "",
      })),
      firstCardGeometry: first.map(box),
      documentOverflowPx: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
      studyOverflowPx: content ? Math.max(0, content.scrollWidth - content.clientWidth) : null,
      focus: document.activeElement?.id || null,
    };
  }, { cardSelector: CARD });
}
async function openLanguageStudy(page, url, fixture) {
  phase = fixture.key + ":route-navigation";
  await page.goto(url + "/#/read/bsb/" + fixture.book + "/" + fixture.chapter + "/1", { waitUntil: "load" });
  phase = fixture.key + ":reader-arrival";
  await page.waitForFunction(({ title }) => (
    document.readyState === "complete" &&
    document.querySelector("#chapterTitle")?.textContent?.includes(title) &&
    !document.body.textContent.includes("Loading data") &&
    Boolean(document.querySelector('.verse-row[data-verse="1"] .verse-study-button:not([disabled])'))
  ), { title: fixture.title }, { timeout: 45_000 });
  phase = fixture.key + ":opening-verse-tools";
  const trigger = page.locator('.verse-row[data-verse="1"] .verse-study-button').first();
  // This is a visual-capture fixture, not an actionability regression.
  // Use the already-maintained Language Study scripted activation pattern.
  await trigger.evaluate((button) => button.click());
  const tab = page.locator("#detailContext [data-panel-scope='verse'] .verse-context-tab[data-visible-label='Language Study']");
  phase = fixture.key + ":language-tab-visible";
  await tab.waitFor({ state: "visible", timeout: 30_000 });
  phase = fixture.key + ":language-tab-click";
  await tab.click();
  phase = fixture.key + ":source-and-word-cards";
  await page.waitForFunction(({ cardSelector }) => (
    document.querySelector("#detailTitle")?.textContent?.trim() === "Language Study" &&
    document.querySelector(".original-language-source-card")?.isConnected === true &&
    document.querySelectorAll(cardSelector).length >= 3
  ), { cardSelector: CARD }, { timeout: 45_000 });
}
async function capture(page, fixture, mode) {
  phase = fixture.key + ":" + mode + ":mode-ready";
  await page.waitForFunction((expected) => (
    document.documentElement.dataset.studyWorkspaceWidth === expected &&
    document.querySelector("#detailTitle")?.textContent?.trim() === "Language Study"
  ), mode, { timeout: 20_000 });
  await page.locator("#detailContent").evaluate((node) => { node.scrollTop = 0; });
  await page.waitForTimeout(150);
  const metrics = await geometry(page);
  assert.equal(metrics.mode, mode);
  assert.equal(metrics.title, "Language Study");
  assert.equal(metrics.chapterTitle, fixture.title);
  assert(metrics.totalCards >= 3 && metrics.pane?.width > 0 && metrics.source?.width > 0);
  phase = fixture.key + ":" + mode + ":source-screenshot";
  const overview = fixture.key + "-" + mode + "-source-overview.png";
  await page.screenshot({ path: path.join(out, overview), fullPage: false });
  report.images.push(overview);

  const card = page.locator(CARD).first();
  await card.evaluate((node) => node.scrollIntoView({ behavior: "instant", block: "start", inline: "nearest" }));
  await page.waitForTimeout(150);
  phase = fixture.key + ":" + mode + ":word-card-screenshot";
  const cards = fixture.key + "-" + mode + "-word-cards.png";
  await page.locator("#detailPane").screenshot({ path: path.join(out, cards) });
  report.images.push(cards);
  return metrics;
}

try {
  const running = await startStaticAppServer({ port: 0 });
  server = running.server;
  browser = await chromium.launch({
    executablePath: edge, headless: true,
    args: ["--disable-gpu", "--disable-dev-shm-usage", "--disable-background-networking",
      "--disable-extensions", "--no-first-run", "--no-default-browser-check"],
  });
  for (const fixture of passages) {
    // A fresh Playwright context starts without a previous personal study
    // profile, previous marks, lab theories or local IndexedDB.
    const context = await browser.newContext({ viewport: report.viewport, deviceScaleFactor: 1 });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (error) => { errors.push({ kind: "pageerror", name: error.name }); });
    page.on("console", (message) => { if (message.type() === "error") errors.push({ kind: "console-error" }); });
    try {
      await openLanguageStudy(page, running.url, fixture);
      const standard = await capture(page, fixture, "standard");
      phase = fixture.key + ":expanded-toggle";
      await page.locator("[data-study-workspace-width-cycle]").click();
      const expanded = await capture(page, fixture, "expanded");
      assert.deepEqual(expanded.firstCardIdentities, standard.firstCardIdentities,
        "Source card identity must be identical across Study widths");
      assert.equal(expanded.totalCards, standard.totalCards);
      assert(standard.sourceEditions.length > 0, "Source witness identities must be present");
      assert.deepEqual(expanded.sourceEditions, standard.sourceEditions, "Source witnesses must not change with width");
      assert(expanded.pane.width > standard.pane.width + 1, "Expanded mode must widen Study");
      assert.deepEqual(errors, [], "Actual application reported an Edge page or console error");
      const heights = (value) => value.firstCardGeometry.map((card) => card.height);
      report.cases.push({
        passage: fixture.key, sourceLanguage: fixture.language,
        standard, expanded,
        measurements: {
          paneWidthDeltaPx: +(expanded.pane.width - standard.pane.width).toFixed(1),
          cardColumns: [standard.columnCountFirstEight, expanded.columnCountFirstEight],
          visibleCardHeightRangesPx: [heights(standard), heights(expanded)].map(
            (vals) => vals.length ? +(Math.max(...vals) - Math.min(...vals)).toFixed(1) : null,
          ),
          standardOverflow: standard.documentOverflowPx > 1 || standard.studyOverflowPx > 1,
          expandedOverflow: expanded.documentOverflowPx > 1 || expanded.studyOverflowPx > 1,
        },
        capture: "PASS",
      });
    } catch (error) {
      report.failurePhase = phase;
      report.failurePassage = fixture.key;
      // Capture only diagnostic identities/counts. Never export personal or
      // individual verse/word text into the machine-readable report.
      report.readiness = await page.evaluate(({ selector }) => ({
        hash: location.hash,
        chapterTitle: document.querySelector("#chapterTitle")?.textContent?.trim() || "",
        status: document.querySelector("#statusText")?.textContent?.trim().slice(0, 90) || "",
        studyTitle: document.querySelector("#detailTitle")?.textContent?.trim() || "",
        verseButtons: document.querySelectorAll('.verse-row[data-verse="1"] .verse-study-button').length,
        visibleTabs: [...document.querySelectorAll("#detailContext .verse-context-tab")].filter((node) => node.getBoundingClientRect().height > 0).length,
        wordCardCount: document.querySelectorAll(selector).length,
        sourceCardCount: document.querySelectorAll(".original-language-source-card").length,
        widthMode: document.documentElement.dataset.studyWorkspaceWidth || "",
      }), { selector: CARD }).catch(() => ({ evaluation: "unavailable" }));
      const failureShot = fixture.key + "-readiness-failure.png";
      try {
        await page.screenshot({ path: path.join(out, failureShot), fullPage: false, timeout: 10_000 });
        report.failureScreenshot = failureShot;
      } catch { /* A closed/failed page can make a screenshot unavailable. */ }
      throw error;
    } finally { await context.close(); }
  }
  // Generate a local-only, immediately reviewable side-by-side comparison.
  // No browser extensions, external scripts, image processing or manual editing.
  const safePairs = passages.map((item) => {
    const pair = (label, suffix) => [
      "<h3>" + label + "</h3>",
      '<div class="comparison">',
      '<figure><figcaption>Standard</figcaption><img src="' + item.key + '-standard-' + suffix + '.png" alt="Standard ' + label + '"></figure>',
      '<figure><figcaption>Expanded</figcaption><img src="' + item.key + '-expanded-' + suffix + '.png" alt="Expanded ' + label + '"></figure>',
      "</div>",
    ].join("\n");
    return "<section><h2>" + item.title + "</h2>" + pair("Source overview", "source-overview") + pair("Word cards", "word-cards") + "</section>";
  }).join("\n");
  const reviewHtml = [
    "<!doctype html><html lang=\"en\"><meta charset=\"utf-8\"><title>Language Study width comparison</title>",
    '<style>body{font:16px system-ui;margin:2rem;background:#14171a;color:#f3f4f5}section{margin:2rem 0 4rem}h2{border-bottom:1px solid #666;padding-bottom:.5rem}.comparison{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:1rem}figure{margin:0;min-width:0}figcaption{padding:.5rem;font-weight:bold}img{display:block;width:100%;height:auto;border:1px solid #777;background:white}@media(max-width:850px){.comparison{grid-template-columns:1fr}}</style>',
    "<h1>Language Study: Standard versus Expanded</h1>",
    "<p>Fixed 1600×900 Edge viewport, fresh local contexts, identical passage and source identities. Qualitative decision requires human visual review; measurements are in language-layout-comparison.json.</p>",
    safePairs, "</html>",
  ].join("\n");
  await fs.writeFile(path.join(out, "comparison-review.html"), reviewHtml, { flag: "wx" });
  report.reviewPage = "comparison-review.html";
  report.edge_language_study_capture = "PASS";
} catch (error) {
  report.edge_language_study_capture = "FAIL";
  report.error_code = error.code || error.name || "UNKNOWN";
  report.error_message = String(error.message || error).slice(0,350);
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((done) => server.close(done));
  await fs.writeFile(path.join(out, "language-layout-comparison.json"),
    JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
}
console.log(JSON.stringify({
  edge_language_study_capture: report.edge_language_study_capture,
  qualitative_layout_verdict: report.qualitative_layout_verdict,
  inspectedPassages: report.cases.map((c) => c.passage),
  evidence: out,
  error_code: report.error_code || null,
  failure_phase: report.failurePhase || null,
}, null, 2));
if (report.edge_language_study_capture !== "PASS") process.exitCode = 1;
