#!/usr/bin/env node

import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../tools/serve-app.mjs";

const WIDTH_SEQUENCE = Object.freeze(["compact", "standard", "expanded"]);

function findEdgePath() {
  const candidates = [
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files (x86)\\Microsoft\\Copilot\\Application\\msedge.exe",
  ];
  const found = candidates.find((candidate) => existsSync(candidate));
  if (!found) throw new Error("Could not find Microsoft Edge executable.");
  return found;
}

function attachHealthChecks(page, baseUrl) {
  const consoleErrors = [];
  const pageErrors = [];
  const requestFailures = [];
  const responseFailures = [];
  const origin = new URL(baseUrl).origin;
  const inApp = (url) => {
    try {
      const parsed = new URL(url);
      return parsed.origin === origin && parsed.pathname !== "/favicon.ico";
    } catch {
      return false;
    }
  };
  page.on("console", (message) => {
    if (message.type() === "error") consoleErrors.push(message.text());
  });
  page.on("pageerror", (error) => pageErrors.push(error.message));
  page.on("requestfailed", (request) => {
    if (inApp(request.url())) requestFailures.push(`${request.method()} ${request.url()}`);
  });
  page.on("response", (response) => {
    if (inApp(response.url()) && response.status() >= 400) responseFailures.push(`${response.status()} ${response.url()}`);
  });
  return () => {
    assert.deepEqual(consoleErrors, [], "Frozen-highlight test reported console errors");
    assert.deepEqual(pageErrors, [], "Frozen-highlight test reported page errors");
    assert.deepEqual(requestFailures, [], "Frozen-highlight test reported request failures");
    assert.deepEqual(responseFailures, [], "Frozen-highlight test reported HTTP failures");
  };
}

async function waitForReader(page) {
  await page.waitForFunction(() =>
    document.querySelector("#chapterTitle")?.textContent.includes("Psalms 23") &&
    !document.body.textContent.includes("Loading data") &&
    document.querySelectorAll(".strong-token").length > 0 &&
    document.querySelectorAll("[data-study-workspace-width-cycle]").length === 1,
  );
  await page.waitForLoadState("networkidle");
}

async function selectExactPhrase(page, phrase) {
  return page.evaluate((selectedPhrase) => {
    const body = document.querySelector('.verse-row[data-verse="1"] .verse-body');
    if (!body) throw new Error("Psalm 23:1 body is unavailable");
    const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT);
    const nodes = [];
    let text = "";
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (node.parentElement?.closest("button")) continue;
      nodes.push({ node, start: text.length, end: text.length + node.data.length });
      text += node.data;
    }
    const start = text.indexOf(selectedPhrase);
    const end = start + selectedPhrase.length;
    const first = nodes.find((entry) => entry.start <= start && entry.end > start);
    const last = nodes.find((entry) => entry.start < end && entry.end >= end);
    if (start < 0 || !first || !last) throw new Error(`Could not map exact phrase in: ${text}`);
    const range = document.createRange();
    range.setStart(first.node, start - first.start);
    range.setEnd(last.node, end - last.start);
    const selection = window.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
    body.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
    return { start, end, nativeText: String(selection), route: location.hash };
  }, phrase);
}

async function wordState(page) {
  return page.evaluate(() => {
    const word = document.querySelector(".reader-context-word");
    const verse = document.querySelector(".reader-context-verse");
    return {
      route: location.hash,
      detailTitle: document.querySelector("#detailTitle")?.textContent || "",
      wordCount: document.querySelectorAll(".reader-context-word").length,
      verseCount: document.querySelectorAll(".reader-context-verse").length,
      wordKey: word?.dataset.interlinearKey || "",
      strongCode: word?.dataset.strongCode || "",
      wordText: word?.textContent.trim() || "",
      verse: verse?.dataset.verse || word?.closest(".verse-row, .source-bearing-segment")?.dataset.verse || "",
      widthMode: document.documentElement.dataset.studyWorkspaceWidth || "",
    };
  });
}

async function phraseState(page) {
  return page.evaluate(() => ({
    route: location.hash,
    detailTitle: document.querySelector("#detailTitle")?.textContent || "",
    phraseText: [...document.querySelectorAll(".reader-context-phrase")].map((node) => node.textContent || "").join(""),
    phraseVerseCount: document.querySelectorAll(".reader-context-phrase-verse").length,
    selectedSummary: document.querySelector(".language-study-selection-summary blockquote")?.textContent || "",
    selectedPairs: document.querySelectorAll(".translation-token-pair.selected-range").length,
    widthMode: document.documentElement.dataset.studyWorkspaceWidth || "",
  }));
}

async function cycleTo(page, targetMode) {
  const cycle = page.locator("[data-study-workspace-width-cycle]");
  for (let attempt = 0; attempt < WIDTH_SEQUENCE.length; attempt += 1) {
    const current = await cycle.getAttribute("data-study-workspace-width-current");
    if (current === targetMode) return;
    await cycle.click();
    await page.waitForFunction(
      (previous) => document.querySelector("[data-study-workspace-width-cycle]")?.dataset.studyWorkspaceWidthCurrent !== previous,
      current,
    );
  }
  throw new Error(`Could not cycle Study workspace to ${targetMode}`);
}

async function assertWordFrozenAcrossWidths(page, baseline) {
  for (const mode of WIDTH_SEQUENCE) {
    await cycleTo(page, mode);
    const state = await wordState(page);
    assert.equal(state.widthMode, mode, `${mode}: width cycle did not apply`);
    assert.equal(state.wordCount, 1, `${mode}: frozen word highlight disappeared`);
    assert.equal(state.verseCount, 1, `${mode}: frozen verse highlight disappeared`);
    assert.equal(state.wordKey, baseline.wordKey, `${mode}: frozen word identity changed`);
    assert.equal(state.strongCode, baseline.strongCode, `${mode}: frozen Strong's identity changed`);
    assert.equal(state.wordText, baseline.wordText, `${mode}: frozen word text changed`);
    assert.equal(state.route, baseline.route, `${mode}: width cycle changed the Reader route`);
  }
}

async function assertPhraseFrozenAcrossWidths(page, phrase) {
  for (const mode of WIDTH_SEQUENCE) {
    await cycleTo(page, mode);
    const state = await phraseState(page);
    assert.equal(state.widthMode, mode, `${mode}: width cycle did not apply to phrase state`);
    assert.equal(state.phraseText, phrase, `${mode}: exact phrase highlight changed`);
    assert.equal(state.phraseVerseCount, 1, `${mode}: phrase highlight escaped its verse`);
    assert.equal(state.selectedSummary, phrase, `${mode}: Language Study summary changed the selected phrase`);
    assert(state.selectedPairs > 1, `${mode}: Language Study lost multi-token alignment for the selected phrase`);
  }
}

async function main() {
  const { server, url } = await startStaticAppServer({ port: 0 });
  const browser = await chromium.launch({
    executablePath: findEdgePath(),
    headless: true,
    args: ["--disable-gpu", "--disable-dev-shm-usage", "--disable-background-networking", "--disable-extensions", "--no-first-run", "--no-default-browser-check"],
  });

  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 } });
    const assertHealthy = attachHealthChecks(page, url);
    await page.goto(`${url}/#/read/bsb/psalms/23/1`, { waitUntil: "load" });
    await waitForReader(page);

    const readerToken = page.locator(".strong-token").filter({ hasText: /LORD/i }).first();
    const token = await readerToken.count() ? readerToken : page.locator(".strong-token").first();
    await token.scrollIntoViewIfNeeded();
    await token.click();
    await page.waitForFunction(() => Boolean(document.querySelector(".reader-context-word") && document.querySelector(".reader-context-verse")));
    const wordBaseline = await wordState(page);
    assert.equal(wordBaseline.wordCount, 1);
    assert.equal(wordBaseline.verseCount, 1);

    // Switch between distinct source tokens without navigation or a re-render.
    // Verify the old marker disappears in the same click turn, not eventually.
    const switchResult = await page.evaluate(() => {
      const old = document.querySelector("#chapterContent .strong-token.reader-context-word");
      const next = [...document.querySelectorAll("#chapterContent .strong-token")].find(
        (node) => node !== old && node.dataset.strongCode &&
          node.dataset.strongCode !== old?.dataset.strongCode,
      );
      if (!old || !next) return null;
      next.click();
      return {
        previousStrong: old.dataset.strongCode,
        selectedStrong: next.dataset.strongCode,
        staleMarker: old.classList.contains("reader-context-word"),
      };
    });
    assert(switchResult?.selectedStrong, "A second distinct Strong's token was not available");
    assert.equal(switchResult.staleMarker, false, "A previously frozen Strong's token retained its highlight");
    // Accepted activation is synchronous. Fail with exact identity diagnostics,
    // rather than hiding a stale controller behind a 30-second generic timeout.
    const syntheticSelected = await page.evaluate(() =>
      [...document.querySelectorAll("#chapterContent .strong-token.reader-context-word")].map(
        (node) => ({
          strongCode: node.dataset.strongCode,
          tokenIndex: node.dataset.tokenIndex,
          verse: node.closest(".verse-row, .source-bearing-segment")?.dataset.verse || "",
        }),
      ),
    );
    assert.deepEqual(
      syntheticSelected.map((item) => item.strongCode),
      [switchResult.selectedStrong],
      `Synthetic committed activation must leave exactly one selected Strong's: ${JSON.stringify({
        expected: switchResult.selectedStrong,
        actual: syntheticSelected,
      })}`,
    );
    const switchedBaseline = await wordState(page);
    assert.equal(switchedBaseline.wordCount, 1);
    assert.equal(switchedBaseline.verseCount, 1);
    assert.notEqual(switchedBaseline.strongCode, wordBaseline.strongCode,
      "Switching the frozen Reader token did not update the selected Strong's identity");

    // Keyboard Enter commits the original distinct token without pointerdown
    // or an ordinary bubbling click. It must update frozen source identity too.
    const keyboardTarget = await page.evaluate((previousStrong) =>
      [...document.querySelectorAll("#chapterContent .strong-token")].findIndex(
        (node) => node.dataset.strongCode === previousStrong,
      ), wordBaseline.strongCode);
    assert(keyboardTarget >= 0, "The earlier Strong's source token is unavailable for keyboard activation");
    await page.locator("#chapterContent .strong-token").nth(keyboardTarget).press("Enter");
    const keyboardSelected = await page.evaluate(() =>
      [...document.querySelectorAll("#chapterContent .strong-token.reader-context-word")].map(
        (node) => ({
          strongCode: node.dataset.strongCode,
          tokenIndex: node.dataset.tokenIndex,
          verse: node.closest(".verse-row, .source-bearing-segment")?.dataset.verse || "",
        }),
      ),
    );
    assert.deepEqual(
      keyboardSelected.map((item) => item.strongCode),
      [wordBaseline.strongCode],
      `Keyboard Enter must commit exactly one Strong's token: ${JSON.stringify({
        expected: wordBaseline.strongCode,
        actual: keyboardSelected,
      })}`,
    );
    const keyboardBaseline = await wordState(page);
    assert.equal(keyboardBaseline.wordCount, 1);
    assert.equal(keyboardBaseline.verseCount, 1);
    assert.equal(keyboardBaseline.strongCode, wordBaseline.strongCode,
      "Keyboard activation did not replace the committed frozen Strong's selection");

    await page.locator("#showInterlinear").click();
    await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "Language Study");
    const languageStudyWord = await wordState(page);
    assert.equal(languageStudyWord.wordKey, keyboardBaseline.wordKey, "Opening Language Study changed the frozen word identity");
    await assertWordFrozenAcrossWidths(page, keyboardBaseline);

    // A deliberate verse-only Study action is not another hover or word
    // reactivation. It must synchronously revoke the frozen source token,
    // including when the click is scripted and generates no pointerdown.
    const verseOnly = await page.evaluate(() => {
      const oldWord = document.querySelector("#chapterContent .strong-token.reader-context-word");
      const button = document.querySelector(".verse-row[data-verse='1'] .verse-study-button");
      if (!button || !oldWord) return null;
      button.click();
      return {
        selectedWords: document.querySelectorAll("#chapterContent .strong-token.reader-context-word").length,
        selectedVerses: document.querySelectorAll("#chapterContent .reader-context-verse").length,
        formerWordHighlighted: oldWord.classList.contains("reader-context-word"),
      };
    });
    assert(verseOnly, "Verse-only source-context reset fixture unavailable");
    assert.deepEqual(verseOnly, {
      selectedWords: 0,
      selectedVerses: 1,
      formerWordHighlighted: false,
    }, "A committed verse-only action must synchronously release the previous frozen word");
    await page.evaluate(() => new Promise((resolveFrame) =>
      requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(resolveFrame))),
    ));
    const afterVerseOnly = await wordState(page);
    assert.equal(afterVerseOnly.wordCount, 0,
      "The former frozen word reappeared after committed verse-only Study activation");
    assert.equal(afterVerseOnly.verseCount, 1,
      "Verse-only selection did not preserve its canonical Reader verse marker");

    await page.locator("#nextChapter").click();
    await page.waitForFunction(() => document.querySelector("#chapterTitle")?.textContent.includes("Psalms 24"));
    const navigationState = await wordState(page);
    assert.equal(navigationState.wordCount, 0, "Chapter navigation did not release the frozen word highlight");
    assert.equal(navigationState.verseCount, 0, "Chapter navigation did not release the frozen verse highlight");

    // The compact selected-text menu intentionally has no Language shortcut.
    // Commit an exact phrase through the supported Lab Cite action, cancel the
    // picker without saving, then use the existing verse Study context route.
    await page.addInitScript(() => document.addEventListener("reader-citations-changed", (event) => {
      window.__frozenCitationState = event.detail;
    }));
    await page.goto(`${url}/?profile=lab&case=phrase#/read/bsb/psalms/23/1`, { waitUntil: "load" });
    await waitForReader(page);
    await page.waitForFunction(() => window.__frozenCitationState?.persistence.status === "saved");
    const citationBaseline = await page.evaluate(() => window.__frozenCitationState.working);
    const phrase = "The LORD is my shepherd;";
    const selection = await selectExactPhrase(page, phrase);
    assert.equal(selection.nativeText, phrase, "Native selection did not contain the exact phrase");
    assert.equal(selection.start, 0);
    assert.equal(selection.end, phrase.length);
    const selectedMenu = page.locator(".selection-action-menu:not([hidden])");
    await selectedMenu.waitFor();
    assert.equal(await selectedMenu.locator('[data-ui-action="language-study"]').count(), 0,
      "Text selection must not reintroduce a duplicate Language Study route");
    await selectedMenu.locator("[data-reader-citation-action]").click();
    const citationPicker = page.locator(".reader-citation-picker[open]");
    await citationPicker.getByRole("button", { name: "Cancel", exact: true }).click();
    await citationPicker.waitFor({ state: "hidden" });
    assert.deepEqual(await page.evaluate(() => window.__frozenCitationState.working), citationBaseline,
      "Cancelling Cite must not save a citation merely to preserve the phrase highlight");
    assert.equal((await phraseState(page)).phraseText, phrase,
      "Cite and Cancel must retain the exact committed phrase before Study navigation");
    await page.locator('.verse-row[data-verse="1"] .verse-study-button').click();
    await page.locator('#detailContext [data-ui-action="language-study"]').click();
    await page.waitForFunction(() =>
      document.querySelector("#detailTitle")?.textContent === "Language Study" &&
      Boolean(document.querySelector(".language-study-selection-summary")) &&
      Boolean(document.querySelector(".reader-context-phrase")),
    );
    const selected = await phraseState(page);
    assert.equal(selected.phraseText, phrase, "Persistent Reader highlight did not match the selected phrase");
    assert.equal(selected.selectedSummary, phrase, "Language Study summary shortened the selected phrase");
    assert(selected.selectedPairs > 1, "Selected phrase did not preserve multi-token alignment");
    await assertPhraseFrozenAcrossWidths(page, phrase);

    assertHealthy();
    console.log(JSON.stringify({
      status: "ok",
      wordHighlightAcrossWidths: WIDTH_SEQUENCE,
      phraseHighlightAcrossWidths: WIDTH_SEQUENCE,
      navigationRelease: true,
      phrase,
    }, null, 2));
  } finally {
    await browser.close();
    await new Promise((resolveClose) => server.close(resolveClose));
  }
}

await main();
