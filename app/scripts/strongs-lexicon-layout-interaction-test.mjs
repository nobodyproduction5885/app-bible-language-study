#!/usr/bin/env node
// #181: isolated real Edge, synthetic browser profile, no user data or zoom.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { execFileSync } from "node:child_process";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";

const edge = [
  "C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe",
  "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
].find(existsSync);
assert(edge, "Microsoft Edge not installed on the authorized host.");
const root = process.cwd();
const evidence = process.env.BIBLE_LEXICON_EVIDENCE_DIR ||
  await mkdtemp(path.join(tmpdir(), "bible-strongs-lexicon-"));
await mkdir(evidence, { recursive: true });
assert(path.relative(root, evidence).startsWith("..") ||
  path.isAbsolute(path.relative(root, evidence)), "Evidence belongs outside the repository");
const sha = execFileSync("git", ["rev-parse", "HEAD"], {encoding:"utf8", windowsHide:true}).trim();
const report = { kind:"strongs-lexicon-owner-observation", sha, status:"RUNNING", evidence, checks:[], pageErrors:[] };
let phase = "startup";
const check = (ok, message) => { assert(ok, message); report.checks.push(message); };
const { server, url } = await startStaticAppServer({port:0});
let browser;
try {
  browser = await chromium.launch({executablePath:edge, headless:true});
  report.edgeVersion = browser.version();
  const context = await browser.newContext({
    viewport:{width:1440,height:900}, colorScheme:"dark", reducedMotion:"reduce",
  });
  const page = await context.newPage();
  page.on("pageerror", error => {
    report.pageErrors.push({
      phase,
      message: error?.message || String(error),
      stack: error?.stack || String(error),
      route: page.url(),
    });
  });
  await page.goto(url + "/#/read/bsb/hebrews/5/13");
  await page.waitForFunction(() => document.querySelector("#statusText")?.textContent.includes("data loaded"));
  const target = page.locator('.verse-row[data-verse="13"] .strong-token[data-strong-code="G1051"]').first();
  await target.waitFor({state:"visible"});
  phase = "open-strongs";
  await target.click();
  await page.waitForFunction(() =>
    document.querySelector("#detailTitle")?.textContent === "Strong's" &&
    document.querySelector(".lexicon-section"));
  const section = page.locator(".lexicon-section").filter({has:page.locator("summary").filter({hasText:"Thayer"})}).first();
  await section.locator("summary").click();
  await section.locator(".lexicon-line").first().waitFor();
  phase = "width-layout";
  const names = ["standard","expanded","compact","standard"];
  const widthCenters = [];
  for (const expected of names) {
    for (let i=0;i<3;i++) {
      const current = await page.locator("html").getAttribute("data-study-workspace-width");
      if (current === expected) break;
      await page.locator("#studyWorkspaceWidthCycle").click();
    }
    await page.waitForFunction(mode => document.documentElement.dataset.studyWorkspaceWidth === mode,expected);
    await page.evaluate(() => document.fonts.ready);
    const result = await page.evaluate(() => {
      const button = document.querySelector("#studyWorkspaceWidthCycle");
      const header = document.querySelector(".detail-header");
      const pane = document.querySelector(".detail-pane");
      const rect = button.getBoundingClientRect(), base = pane.getBoundingClientRect();
      const lines = [...document.querySelectorAll(".concordance-text .lexicon-line")].map(line => {
        const b = line.getBoundingClientRect();
        return {clientWidth:line.clientWidth, scrollWidth:line.scrollWidth,
          width:b.width, overflow:getComputedStyle(line).overflowWrap};
      });
      return {rightOffset:base.right-rect.right, topOffset:rect.top-header.getBoundingClientRect().top,
        lines, pageHorizontalOverflow:document.documentElement.scrollWidth-innerWidth,
        headerWidth:header.getBoundingClientRect().width};
    });
    widthCenters.push({mode:expected,rightOffset:result.rightOffset,topOffset:result.topOffset});
    check(result.lines.length>0 && result.lines.every(line => line.overflow==="anywhere" &&
      line.scrollWidth<=line.clientWidth+1), expected+": bundled lexicon lines wrap without horizontal clipping");
    check(Math.abs(result.rightOffset-8)<=1 && Math.abs(result.topOffset-8)<=1,
      expected+": Width stays at the fixed top-right inset");
    await page.screenshot({path:path.join(evidence,"strongs-"+expected+".png")});
  }
  const first=widthCenters[0];
  check(widthCenters.every(row => Math.abs(row.rightOffset-first.rightOffset)<=0.5 &&
    Math.abs(row.topOffset-first.topOffset)<=0.5), "Width never moves horizontally or vertically relative to the panel");
  const link = section.locator(".lexicon-scripture-trigger")
    .filter({hasText:"1 Corinthians 3:2"}).first();
  await link.waitFor({state:"visible"});
  const beforeRoute=page.url();
  // Native buttons can compute inline source styling as inline-block.
  // Test the visual contract (compact inline text versus a tall button), not
  // one browser-specific computed display keyword. Coarse pointers deliberately
  // receive a larger 44px target.
  const citationStyle = await link.evaluate(node => {
    const style = getComputedStyle(node);
    return {
      display: style.display, verticalAlign: style.verticalAlign,
      minHeight: parseFloat(style.minHeight), fontSize: parseFloat(style.fontSize),
      paddingTop: parseFloat(style.paddingTop), paddingBottom: parseFloat(style.paddingBottom),
      borderTop: parseFloat(style.borderTopWidth), borderLeft: parseFloat(style.borderLeftWidth),
      height: node.getBoundingClientRect().height,
      coarsePointer: matchMedia("(pointer: coarse)").matches,
    };
  });
  report.citationStyle = citationStyle;
  const compactInline = ["inline", "inline-block"].includes(citationStyle.display) &&
    citationStyle.minHeight === 0 &&
    citationStyle.paddingTop === 0 && citationStyle.paddingBottom === 0 &&
    citationStyle.borderTop === 0 && citationStyle.borderLeft === 0 &&
    citationStyle.height <= Math.max(28, citationStyle.fontSize * 2);
  const accessibleCoarse = citationStyle.display === "inline-flex" &&
    citationStyle.minHeight >= 44 && citationStyle.height >= 44;
  check(citationStyle.verticalAlign === "baseline" &&
    (citationStyle.coarsePointer ? accessibleCoarse : compactInline),
    "Lexicon citation retains compact inline styling or the intentional coarse-pointer target");
  phase = "citation-hover";
  await link.hover();
  const popup=page.locator('.lexicon-scripture-popover[popover]:visible');
  await popup.waitFor();
  await popup.locator(".lexicon-scripture-popover-verse").first().waitFor();
  const resolved=await page.evaluate(async () => {
    const { resolveScripturePassage } = await import("/src/data-service.js");
    return resolveScripturePassage("bsb",{book_id:"1_corinthians",chapter:3,verse_start:2,verse_end:2});
  });
  check(resolved.status==="available", "Reference resolves from the selected bundled edition");
  check((await popup.innerText()).includes(resolved.verses[0].text),
    "Hover shows exact edition text, not a lexicon paraphrase");
  const contained = await popup.evaluate(node => {
    const pane = document.querySelector(".detail-pane").getBoundingClientRect();
    const rect = node.getBoundingClientRect();
    return rect.left >= pane.left - 1 && rect.right <= pane.right + 1 &&
      rect.top >= 7 && rect.bottom <= innerHeight - 7;
  });
  check(contained, "Scripture preview stays inside Study pane and viewport");
  check(await link.getAttribute("aria-expanded")==="true", "Popover trigger announces its open state");
  check(page.url()===beforeRoute, "Preview does not change Reader location");
  await page.screenshot({path:path.join(evidence,"lexicon-popover.png")});
  phase = "escape-dismissal";
  await page.keyboard.press("Escape");
  await page.waitForFunction(() => !document.querySelector(".lexicon-scripture-popover"));
  const afterEscape = await page.evaluate(() => ({
    title: document.querySelector("#detailTitle")?.textContent?.trim(),
    matchingTriggers: [...document.querySelectorAll(".lexicon-scripture-trigger")]
      .filter(node => node.textContent?.includes("1 Corinthians 3:2")).length,
    remainingPreviews: document.querySelectorAll(".lexicon-scripture-popover").length,
  }));
  report.afterEscape = afterEscape;
  check(afterEscape.title === "Strong's" && afterEscape.matchingTriggers > 0 &&
    afterEscape.remainingPreviews === 0,
    "Escape dismisses only the preview; the Strong's Study view stays mounted");
  check(await link.getAttribute("aria-expanded")==="false",
    "Escape dismisses the native source preview without Reader navigation");
  check(page.url()===beforeRoute, "Escape leaves Reader location unchanged");
  phase = "keyboard-focus-preview";
  await link.focus();
  await popup.waitFor({state:"visible"});
  check(await link.getAttribute("aria-expanded")==="true",
    "Keyboard focus alone opens the same exact-edition preview");
  phase = "close-preview";
  await popup.getByRole("button",{name:"Close Scripture preview"}).click();
  try {
    await page.waitForFunction(() => !document.querySelector(".lexicon-scripture-popover"),
      null, {timeout:4000});
  } catch (error) {
    report.closeFailure = await page.evaluate(() => ({
      title: document.querySelector("#detailTitle")?.textContent?.trim(),
      previewCount: document.querySelectorAll(".lexicon-scripture-popover").length,
      previewsOpen: document.querySelectorAll(".lexicon-scripture-popover:popover-open").length,
      triggerExpanded: [...document.querySelectorAll(".lexicon-scripture-trigger")]
        .find(node => node.textContent?.includes("1 Corinthians 3:2"))?.getAttribute("aria-expanded"),
      activeElement: document.activeElement?.outerHTML?.slice(0, 180),
    }));
    throw new Error("Close reopened or retained Scripture preview: " +
      JSON.stringify(report.closeFailure), {cause:error});
  }
  check(await link.getAttribute("aria-expanded")==="false", "Closing popover restores collapsed state");
  check(await link.evaluate(node => node === document.activeElement),
    "Closing an in-text verse preview restores focus to its lexicon invoker");
  check((await section.innerText()).includes("Hebrews 5:12f"),
    "Abbreviated historical references remain in the original lexicon prose");
  // Unlike hover/focus preview, this separate, labeled action deliberately
  // changes Reader location. Do not infer navigation from an unlabeled citation.
  phase = "explicit-reader-navigation";
  await link.click();
  await popup.waitFor({state:"visible"});
  await popup.getByRole("button", {name:"Go to 1 Corinthians 3:2 in Reader"}).click();
  try {
    await page.waitForFunction(() => location.hash.includes("1_corinthians/3"),
      null, {timeout:6000});
  } catch (error) {
    // Record actionable state rather than timing out without a navigation trace.
    report.readerActionFailure = await page.evaluate(() => ({
      hash: location.hash,
      studyTitle: document.querySelector("#detailTitle")?.textContent?.trim(),
      previewOpen: Boolean(document.querySelector(".lexicon-scripture-popover:popover-open")),
      previewStatus: document.querySelector(".lexicon-scripture-popover-status")?.textContent?.trim(),
      navigateDisabled: document.querySelector(".lexicon-scripture-open-reader")?.disabled,
      readerStatus: document.querySelector("#statusText")?.textContent?.trim(),
    }));
    throw new Error("Explicit Reader navigation failed: " +
      JSON.stringify(report.readerActionFailure), {cause:error});
  }
  check(page.url()!==beforeRoute, "Only the explicit Read in Reader command navigates");
  // The Read command also closes a native popover. Check its dismissal at the
  // point of use, rather than discovering a stray showPopover error at the end.
  await page.waitForFunction(() =>
    !document.querySelector(".lexicon-scripture-popover"), null, {timeout:4000});
  report.afterReaderNavigation = {
    hash: await page.evaluate(() => location.hash),
    openPreviews: await page.locator(".lexicon-scripture-popover:popover-open").count(),
    pageErrorCount: report.pageErrors.length,
  };
  check(report.afterReaderNavigation.openPreviews === 0 &&
    report.afterReaderNavigation.pageErrorCount === 0,
    "Read in Reader closes the preview without reopening or throwing");
  phase = "reader-route-settled";

  // The exact same popover must be usable by touch within the mobile Study
  // drawer, without overflowing the narrow panel or reducing the hit target.
  phase = "touch-context";
  const touchContext = await browser.newContext({
    viewport: {width:390,height:844}, isMobile:true, hasTouch:true,
    colorScheme:"dark", reducedMotion:"reduce",
  });
  try {
    const touchPage = await touchContext.newPage();
    await touchPage.goto(url + "/#/read/bsb/hebrews/5/13");
    await touchPage.waitForFunction(() =>
      document.querySelector("#statusText")?.textContent.includes("data loaded"));
    await touchPage.locator('.verse-row[data-verse="13"] .strong-token[data-strong-code="G1051"]')
      .first().tap();
    const touchSection = touchPage.locator(".lexicon-section").filter({
      has:touchPage.locator("summary").filter({hasText:"Thayer"}),
    }).first();
    await touchSection.locator("summary").tap();
    const touchLink = touchSection.locator(".lexicon-scripture-trigger")
      .filter({hasText:"1 Corinthians 3:2"}).first();
    await touchLink.waitFor({state:"visible"});
    check(await touchLink.evaluate(node => node.getBoundingClientRect().height >= 44),
      "Coarse-pointer citation preview retains a 44px accessible touch target");
    await touchLink.tap();
    const touchPopup = touchPage.locator(".lexicon-scripture-popover:visible");
    await touchPopup.locator(".lexicon-scripture-popover-verse").first().waitFor();
    check(await touchPopup.evaluate(node => {
      const box = node.getBoundingClientRect(), pane = document.querySelector(".detail-pane")
        .getBoundingClientRect();
      return box.left >= pane.left - 1 && box.right <= pane.right + 1 &&
        box.top >= 7 && box.bottom <= innerHeight - 7;
    }), "Touch preview fits inside mobile Study pane and viewport");
    check((await touchPopup.innerText()).includes(resolved.verses[0].text),
      "Touch and desktop popovers use the same actual Reader-edition text");
    await touchPage.screenshot({path:path.join(evidence,"lexicon-touch-preview.png")});

    phase = "repeated-and-unavailable-touch-references";
    await touchPage.route("**/data/verses/bsb/mark.json*", async route => {
      const response = await route.fetch();
      const book = await response.json();
      delete book.chapters[14][55];
      await route.fulfill({ response, json: book });
    });
    const sourceRoute = "#/read/bsb/matthew/13/44";
    await touchPage.goto(url + "/?profile=lab" + sourceRoute);
    await touchPage.locator('.verse-row[data-verse="44"] .strong-token[data-strong-code="G2147"]').first().tap();
    const thayer = touchPage.locator(".lexicon-section").filter({
      has: touchPage.locator("summary").filter({ hasText: "Thayer" }),
    }).first();
    await thayer.locator("summary").tap();
    const repeated = thayer.locator(".lexicon-scripture-trigger").filter({ hasText: /^Acts 7:46$/ });
    check(await repeated.count() === 2, "Both G2147 occurrences of Acts 7:46 have a preview");
    const unavailable = thayer.locator(".lexicon-scripture-trigger").filter({ hasText: /^Mark 14:55$/ }).first();
    await unavailable.tap();
    const unavailablePopup = touchPage.locator(".lexicon-scripture-popover:popover-open");
    await unavailablePopup.getByRole("status").filter({ hasText: "not available" }).waitFor();
    check(await unavailablePopup.getByRole("button", { name: "Go to Mark 14:55 in Reader" }).isDisabled(),
      "An incomplete selected-edition passage cannot navigate the Reader");
    check(await touchPage.evaluate(() => location.hash) === sourceRoute,
      "A touch preview of an unavailable citation preserves the Reader location");
  } finally {
    await touchContext.close();
  }
  phase = "final-browser-health";
  check(report.pageErrors.length===0,
    "No unhandled application errors: " +
    report.pageErrors.map(item => "[" + item.phase + "] " + item.message).join("; ").slice(0, 800));
  report.status="PASS";
  await context.close();
} catch(error) {
  report.status="FAIL";report.firstFailure=error.stack||String(error);process.exitCode=1;
} finally {
  await browser?.close();
  await new Promise(resolve=>server.close(resolve));
  await writeFile(path.join(evidence,"result.json"),JSON.stringify(report,null,2));
  console.log(JSON.stringify(report,null,2));
}
