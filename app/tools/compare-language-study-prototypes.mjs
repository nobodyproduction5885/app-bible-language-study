#!/usr/bin/env node
// Test-only #153 comparison; screenshots contain packaged scripture and remain
// in the explicitly selected owner-local evidence directory (never Git).
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { promises as fs } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "./serve-app.mjs";
import { FIXTURES, VIEWPORTS, SCENARIOS, PROTOTYPE_CSS } from
  "./language-study-layout-prototypes.mjs";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const index = process.argv.indexOf("--out");
const selectedRoot = index < 0 ? "" : process.argv[index + 1];
assert.ok(selectedRoot && path.isAbsolute(selectedRoot), "Provide an absolute --out directory");
const OUT = path.resolve(selectedRoot);
assert.ok(!OUT.toLowerCase().startsWith((REPO + path.sep).toLowerCase()),
  "Owner-local evidence must not be written inside the repository");
const evidenceStat = await fs.lstat(OUT);
assert.ok(evidenceStat.isDirectory() && !evidenceStat.isSymbolicLink(), "Expected an ordinary evidence directory");
assert.deepEqual(await fs.readdir(OUT), [], "Evidence destination must start empty");

const edgeCandidates = [
  "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
  "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
];
const EDGE = edgeCandidates.find((item) => existsSync(item));
assert.ok(EDGE, "Microsoft Edge executable is required; Chrome fallback is not permitted");
const CARD = '.interlinear-verse-section[data-verse="1"]:not(.interlinear-superscription-section) .original-language-word-card';
const SOURCE = '.interlinear-verse-section[data-verse="1"]:not(.interlinear-superscription-section) .source-text-row[data-source-id]';
const CONTENT = "#detailContent";
const NOW = () => new Date().toISOString();
const report = {
  prototype_comparison: "NOT RUN",
  visual_decision: "REVIEW_REQUIRED",
  scope: "CSS-only test mocks; no Reader route or data-model modification",
  passages: FIXTURES.map((item) => item.key),
  cases: [],
  images: [],
  scenarioCount: SCENARIOS.length,
  expectedImages: FIXTURES.length * SCENARIOS.length * 2,
};
let server, browser, phase = "preflight", pageForFailure = null;

async function settle(page) {
  await page.evaluate(() => new Promise((done) =>
    requestAnimationFrame(() => requestAnimationFrame(done))));
}
async function openStudy(page, url, fixture) {
  phase = fixture.key + ":reader-load";
  await page.goto(url + "/#/read/bsb/" + fixture.book + "/" +
    fixture.chapter + "/1", { waitUntil: "load" });
  await page.waitForFunction((expected) =>
    document.readyState === "complete" &&
    document.querySelector("#chapterTitle")?.textContent?.includes(expected) &&
    !document.body.textContent.includes("Loading data") &&
    Boolean(document.querySelector('.verse-row[data-verse="1"] .verse-study-button:not([disabled])')),
    fixture.title, { timeout: 45_000 });
  phase = fixture.key + ":open-verse-study";
  await page.locator('.verse-row[data-verse="1"] .verse-study-button').first()
    .evaluate((node) => node.click());
  const tab = page.locator(
    "#detailContext [data-panel-scope='verse'] .verse-context-tab[data-visible-label='Language Study']");
  phase = fixture.key + ":activate-language-study";
  await tab.waitFor({ state: "visible", timeout: 30_000 });
  await tab.click();
  phase = fixture.key + ":word-card-hydration";
  await page.waitForFunction((cardSelector) =>
    document.querySelector("#detailTitle")?.textContent?.trim() === "Language Study" &&
    document.querySelector(".original-language-source-card")?.isConnected &&
    document.querySelectorAll(cardSelector).length >= 3,
    CARD, { timeout: 45_000 });
}
async function widthTo(page, target) {
  phase = "width-" + target;
  const cycle = page.locator("[data-study-workspace-width-cycle]");
  for (let attempt = 0; attempt < 4; attempt++) {
    const mode = await page.evaluate(() => document.documentElement.dataset.studyWorkspaceWidth);
    if (mode === target) return;
    await cycle.click();
    await page.waitForFunction((old) =>
      document.documentElement.dataset.studyWorkspaceWidth !== old,
      mode, { timeout: 12_000 });
  }
  throw new Error("Could not reach Study width: " + target);
}
async function snapshot(page) {
  return page.evaluate(({ cardSelector, sourceSelector }) => {
    const rounded = (n) => Math.round(n * 10) / 10;
    const box = (element) => {
      const r = element?.getBoundingClientRect();
      return r ? { x: rounded(r.x), y: rounded(r.y), width: rounded(r.width),
        height: rounded(r.height) } : null;
    };
    const content = document.querySelector("#detailContent");
    const pane = document.querySelector("#detailPane");
    const grid = document.querySelector('.interlinear-verse-section[data-verse="1"] .original-language-word-grid');
    const section = document.querySelector('.interlinear-verse-section[data-verse="1"]:not(.interlinear-superscription-section)');
    const sourceCard = section?.querySelector(".original-language-source-card");
    const cards = [...document.querySelectorAll(cardSelector)];
    const firstEight = cards.slice(0, 8);
    const cardRects = firstEight.map((element) => element.getBoundingClientRect());
    const xColumns = [];
    for (const rect of cardRects) {
      if (!xColumns.some((x) => Math.abs(x - rect.left) < 2)) xColumns.push(rect.left);
    }
    const contentRect = content?.getBoundingClientRect();
    const fullyVisible = contentRect ? cards.filter((element) => {
      const r = element.getBoundingClientRect();
      return r.top >= contentRect.top - 1 && r.bottom <= contentRect.bottom + 1;
    }).length : 0;
    return {
      route: location.hash,
      widthMode: document.documentElement.dataset.studyWorkspaceWidth,
      prototype: document.documentElement.dataset.qaLanguagePrototype,
      passageTitle: document.querySelector("#chapterTitle")?.textContent?.trim(),
      studyTitle: document.querySelector("#detailTitle")?.textContent?.trim(),
      sourceEditions: [...document.querySelectorAll(sourceSelector)].map((node) =>
        node.dataset.sourceId).filter(Boolean),
      identities: cards.map((card) => ({
        verse: card.closest(".interlinear-verse-section")?.dataset.verse || "",
        tokenIndex: card.dataset.tokenIndex || "",
      })),
      cardCount: cards.length,
      pane: box(pane), content: box(content), grid: box(grid), section: box(section),
      sourceCard: box(sourceCard),
      columnsInFirstEight: xColumns.length,
      firstEightHeights: firstEight.map((card) => rounded(card.getBoundingClientRect().height)),
      maxCardHeight: cards.length ? rounded(Math.max(...cards.map((card) => card.getBoundingClientRect().height))) : 0,
      visibleWholeCards: fullyVisible,
      documentOverflow: Math.max(0, document.documentElement.scrollWidth - document.documentElement.clientWidth),
      contentOverflow: content ? Math.max(0, content.scrollWidth - content.clientWidth) : null,
      focusId: document.activeElement?.id || "",
    };
  }, { cardSelector: CARD, sourceSelector: SOURCE });
}

async function capture(page, fixture, scenario, originalHash, baseline) {
  const v = VIEWPORTS[scenario.viewport];
  phase = fixture.key + ":" + scenario.key + ":viewport";
  await page.setViewportSize(v);
  // Restore to ordinary layout before cycling the real Study width control.
  await page.evaluate(() => { document.documentElement.dataset.qaLanguagePrototype = "baseline"; });
  await widthTo(page, scenario.width);
  await page.evaluate((name) => { document.documentElement.dataset.qaLanguagePrototype = name; },
    scenario.prototype);
  await settle(page);

  phase = fixture.key + ":" + scenario.key + ":source-overview";
  await page.locator(CONTENT).evaluate((node) => { node.scrollTop = 0; });
  await settle(page);
  const metrics = await snapshot(page);
  assert.equal(metrics.route, originalHash, "Reader route changed in a visual prototype");
  assert.equal(metrics.widthMode, scenario.width, "Study width drifted");
  assert.equal(metrics.prototype, scenario.prototype, "Prototype class mismatch");
  assert.equal(metrics.studyTitle, "Language Study", "Study view changed");
  assert.equal(metrics.passageTitle, fixture.title, "Passage changed");
  assert.deepEqual(metrics.sourceEditions, fixture.editions, "Source witnesses changed");
  assert.ok(metrics.cardCount >= 3 && metrics.pane?.width > 0 && metrics.section?.height > 0);
  assert.ok(metrics.documentOverflow <= 1 && metrics.contentOverflow <= 1,
    "Visual mock introduced horizontal overflow");
  if (baseline) {
    assert.deepEqual(metrics.identities, baseline.identities, "Source-token identity changed");
    assert.equal(metrics.cardCount, baseline.cardCount);
  }

  const prefix = fixture.key + "-" + scenario.key;
  const overviewFile = prefix + "-source.png";
  await page.screenshot({ path: path.join(OUT, overviewFile), fullPage: false, timeout: 15_000 });
  report.images.push(overviewFile);

  phase = fixture.key + ":" + scenario.key + ":word-cards";
  await page.locator(CARD).first().evaluate((element) =>
    element.scrollIntoView({ behavior: "instant", block: "start", inline: "nearest" }));
  await settle(page);
  const scrolled = await snapshot(page);
  const cardFile = prefix + "-cards.png";
  await page.locator("#detailPane").screenshot({ path: path.join(OUT, cardFile), timeout: 15_000 });
  report.images.push(cardFile);
  assert.deepEqual(scrolled.identities, metrics.identities);
  assert.ok(scrolled.documentOverflow <= 1 && scrolled.contentOverflow <= 1);
  return {
    passage: fixture.key, scenario: scenario.key, viewport: scenario.viewport,
    requestedWidth: scenario.width, prototype: scenario.prototype,
    metrics: { ...metrics, visibleWholeCardsAtGridStart: scrolled.visibleWholeCards },
    images: [overviewFile, cardFile], capture: "PASS",
  };
}

function reviewHtml(cases) {
  const escape = (s) => String(s).replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");
  const sections = FIXTURES.map((fixture) => {
    const items = cases.filter((item) => item.passage === fixture.key);
    const gallery = items.map((item) => {
      const m = item.metrics;
      return '<article><h3>' + escape(item.scenario) + '</h3>' +
        '<p>Study ' + m.pane.width + 'px · card ' + m.grid.width + 'px grid · ' +
        m.columnsInFirstEight + ' columns · section ' + m.section.height +
        'px · whole cards visible ' + m.visibleWholeCardsAtGridStart + '</p>' +
        '<img alt="Source overview" src="' + escape(item.images[0]) + '">' +
        '<img alt="Word-card view" src="' + escape(item.images[1]) + '"></article>';
    }).join("\n");
    return "<section><h2>" + escape(fixture.title) + "</h2><div class=\"gallery\">" +
      gallery + "</div></section>";
  }).join("\n");
  return [
    '<!doctype html><html lang="en"><meta charset="utf-8">',
    "<title>Language Study #153 test-only prototypes</title>",
    '<style>body{margin:2rem;background:#13171c;color:#e9eef2;font:15px system-ui}h1,h2{margin:1rem 0}section{margin:3rem 0}article{background:#222932;border:1px solid #4d5864;padding:10px;border-radius:8px;min-width:0}article h3{margin:5px}article p{line-height:1.4}img{display:block;width:100%;height:auto;margin:.6rem 0;border:1px solid #697581;background:#fff}.gallery{display:grid;grid-template-columns:repeat(auto-fit,minmax(min(100%,350px),1fr));gap:14px}</style>',
    "<h1>Study layout A/B/C — Edge, same source and token identities</h1>",
    "<p>Baseline, compact in-panel mock and full-page visual mock. The page mock is NOT a functional route. Rendered images contain packaged Scripture; keep this HTML and PNG evidence private.</p>",
    sections, "</html>",
  ].join("\n");
}

try {
  phase = "server-and-browser";
  const running = await startStaticAppServer({ port: 0 });
  server = running.server;
  browser = await chromium.launch({
    executablePath: EDGE, headless: true,
    args: ["--disable-gpu", "--disable-dev-shm-usage", "--disable-background-networking",
      "--disable-extensions", "--no-first-run", "--no-default-browser-check"],
  });
  for (const fixture of FIXTURES) {
    const context = await browser.newContext({
      viewport: VIEWPORTS.desktop, deviceScaleFactor: 1,
    });
    const page = await context.newPage();
    pageForFailure = page;
    const errors = [];
    const origin = new URL(running.url).origin;
    page.on("pageerror", (error) => { errors.push("pageerror:" + error.name); });
    page.on("console", (message) => { if (message.type() === "error") errors.push("console:error"); });
    page.on("response", (response) => {
      if (response.status() >= 400 && response.url().startsWith(origin + "/") &&
          !response.url().endsWith("/favicon.ico")) errors.push("HTTP:" + response.status());
    });
    try {
      await openStudy(page, running.url, fixture);
      await page.addStyleTag({ content: PROTOTYPE_CSS });
      const originalHash = await page.evaluate(() => location.hash);
      let baseline = null;
      for (const scenario of SCENARIOS) {
        const result = await capture(page, fixture, scenario, originalHash, baseline);
        if (scenario.key === "baseline-standard") baseline = result.metrics;
        report.cases.push(result);
      }
      await page.evaluate(() => {
        document.documentElement.dataset.qaLanguagePrototype = "baseline";
      });
      await widthTo(page, "standard");
      assert.equal(await page.evaluate(() => location.hash), originalHash,
        "Returning from prototype changed Reader route");
      assert.deepEqual(errors, [], "Edge page/console/HTTP errors: " + JSON.stringify(errors));
    } finally {
      pageForFailure = null;
      await context.close();
    }
  }
  assert.equal(report.cases.length, FIXTURES.length * SCENARIOS.length);
  assert.equal(report.images.length, report.expectedImages);
  const html = reviewHtml(report.cases);
  await fs.writeFile(path.join(OUT, "prototype-review.html"), html, { flag: "wx" });
  report.prototype_comparison = "CAPTURED_REVIEW_REQUIRED";
  report.run_finished_at = NOW();
} catch (error) {
  report.prototype_comparison = "FAIL";
  report.failure_phase = phase;
  report.failure_kind = error.name || "Error";
  report.failure_message = String(error.message || error).slice(0, 420);
  if (pageForFailure && !pageForFailure.isClosed()) {
    const failureFile = "failure-readiness.png";
    try {
      await pageForFailure.screenshot({ path: path.join(OUT, failureFile), timeout: 10_000 });
      report.failure_image = failureFile;
    } catch { /* A disconnected page may not be screenshot-capable. */ }
  }
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((done) => server.close(done));
  await fs.writeFile(path.join(OUT, "prototype-comparison.json"),
    JSON.stringify(report, null, 2) + "\n", { flag: "wx" });
}
console.log(JSON.stringify({
  prototype_comparison: report.prototype_comparison,
  cases: report.cases.length,
  screenshots: report.images.length,
  expected_screenshots: report.expectedImages,
  failure_phase: report.failure_phase || null,
  failure_kind: report.failure_kind || null,
  evidence: OUT,
}, null, 2));
if (report.prototype_comparison !== "CAPTURED_REVIEW_REQUIRED") process.exitCode = 1;
