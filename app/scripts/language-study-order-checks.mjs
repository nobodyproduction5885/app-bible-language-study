import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { resolveInterlinearVerseTokens } from "../src/strongs.js";
import { createSourceTokenTarget } from "../src/semantic-targets.js";
import { interlinearTokenIdentity } from "../src/ui-contracts.js";

const readJson = async (path) => JSON.parse(await readFile(new URL(`../data/${path}`, import.meta.url), "utf8"));
const cases = [
  { book: "ezra", name: "Ezra", chapter: "5", verse: "1", sources: ["wlc", "wlco"] },
  { book: "genesis", name: "Genesis", chapter: "1", verse: "1", sources: ["wlc", "wlco"] },
  { book: "john", name: "John", chapter: "1", verse: "1", sources: ["nestle", "tr94"] },
];

async function loadFixture(item) {
  const { book, chapter, verse, sources } = item;
  const [interlinear, strongs, english, wordMap, ...witnesses] = await Promise.all([
    readJson(`interlinear/books/${book}.json`), readJson(`strongs/bsb/books/${book}.json`),
    readJson(`verses/bsb/${book}.json`), readJson(`analysis/word-map/bsb/${book}.json`),
    ...sources.map((source) => readJson(`verses/${source}/${book}.json`)),
  ]);
  const tokens = resolveInterlinearVerseTokens({
    rawInterlinearByVerse: interlinear.chapters[chapter], rawStrongByVerse: strongs.chapters[chapter],
    chapterVerses: english.chapters[chapter], targetVerse: verse, reference: { bookId: book, chapter },
  });
  return { ...item, tokens, english: english.chapters[chapter][verse], wordMap: wordMap.chapters[chapter][verse],
    sourceTexts: Object.fromEntries(sources.map((id, index) => [id, witnesses[index].chapters[chapter][verse]])) };
}

async function openLanguage(page, url, fixture) {
  await page.goto(`${url}/#/read/bsb/${fixture.book}/${fixture.chapter}/${fixture.verse}`, { waitUntil: "load" });
  await page.waitForFunction((title) => document.querySelector("#chapterTitle")?.textContent.includes(title) &&
    document.querySelector("#statusText")?.textContent.includes("data loaded") &&
    document.querySelectorAll("#chapterContent .strong-token").length > 0, `${fixture.name} ${fixture.chapter}`);
  await page.locator("#chapterContent .strong-token").first().click();
  await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "Strong's");
  await page.locator(".detail-pane button").filter({ hasText: /^Language$/ }).first().click();
  await page.waitForFunction((verse) => Boolean(document.querySelector(
    `.interlinear-verse-section[data-verse='${verse}']:not(.interlinear-superscription-section)[data-original-language-study='true'] .original-language-order-note`,
  )), fixture.verse);
  await page.evaluate(() => document.fonts.ready.then(() => new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)))));
}

async function sampleOrder(page, verse) {
  return page.locator(`.interlinear-verse-section[data-verse='${verse}']:not(.interlinear-superscription-section)`).first().evaluate((section) => {
    const source = section.querySelector(":scope > .source-text-list");
    const list = section.querySelector(":scope > .interlinear-token-list");
    const row = section.querySelector(":scope > .original-language-transliteration-row");
    const note = section.querySelector(":scope > .original-language-order-note");
    return {
      sources: Object.fromEntries([...source.querySelectorAll(".source-text-row")].map((item) => [item.dataset.sourceId, item.querySelector(".source-text").textContent.trim()])),
      sourceOrder: source.dataset.sequenceOrder || "",
      sourceHasSummary: Boolean(source.querySelector(".original-language-transliteration-row")),
      sourceUnavailable: Boolean(source.querySelector(".original-language-source-unavailable")),
      heading: section.querySelector(":scope > .original-language-section-heading")?.textContent,
      note: note?.textContent,
      noteFits: Boolean(note && note.scrollWidth <= note.clientWidth + 1),
      listOrder: list.dataset.sequenceOrder,
      listName: list.getAttribute("aria-label"),
      label: row?.querySelector(".reference-label")?.textContent,
      text: row?.querySelector(".original-language-transliteration")?.textContent,
      description: row?.querySelector(".original-language-transliteration")?.getAttribute("aria-description"),
      rowOrder: row?.dataset.sequenceOrder,
      rowBeforeCards: row?.nextElementSibling === list,
      noteCount: section.querySelectorAll(":scope > .original-language-order-note").length,
      rowCount: section.querySelectorAll(":scope > .original-language-transliteration-row").length,
      overflow: Math.max(document.documentElement.scrollWidth, document.body.scrollWidth) - innerWidth,
      cards: [...list.children].map((card) => ({
        index: card.dataset.tokenIndex, strong: card.dataset.strongCode, key: card.dataset.interlinearKey,
        original: card.querySelector(".token-original")?.textContent,
        english: card.querySelector(".token-english")?.textContent,
        gloss: card.querySelector(".token-gloss")?.textContent,
        target: card.querySelector("[data-word-meaning-target-id]")?.dataset.wordMeaningTargetId || "",
      })),
    };
  });
}

function checkOrder(state, fixture) {
  const key = `${fixture.book}:${fixture.chapter}:${fixture.verse}`;
  assert.deepEqual(state.sources, fixture.sourceTexts, `${key}: source text/readings must remain exact`);
  assert.equal(state.sourceOrder, "source-witness");
  assert.equal(state.sourceHasSummary, false, `${key}: unaligned summary must not be inside source text`);
  assert.equal(state.heading, "Word-by-word study (interlinear order)");
  assert.match(state.note, /not a verified transliteration of a source-text row/);
  assert.equal(state.listOrder, "bundled-interlinear");
  assert.match(state.listName, /in bundled interlinear order$/);
  assert.equal(state.label, "Transliteration (card order)");
  assert.equal(state.rowOrder, "bundled-interlinear");
  assert.equal(state.text, fixture.tokens.map((token) => token.transliteration || token.original).join(" "));
  assert.match(state.description, /not verified source-text order/);
  assert.match(state.description, /underlined symbols for short, approximate sound hints/);
  assert.match(state.description, /This is not audio/);
  assert.ok(state.rowBeforeCards && state.noteFits && state.overflow <= 1);
  assert.equal(state.noteCount, 1);
  assert.equal(state.rowCount, 1);
  assert.deepEqual(state.cards, fixture.tokens.map((token) => ({
    index: String(token.token_index), strong: token.strong_code || "",
    key: interlinearTokenIdentity({ verse: fixture.verse, segmentId: token.segment_id || "", tokenIndex: token.token_index, strongCode: token.strong_code || "" }),
    original: token.original || "", english: token.english || "", gloss: token.gloss || "",
    target: createSourceTokenTarget(key, token, "bsb")?.target_id || "",
  })), `${key}: rendered card order, identities and English pairings must match the unchanged resolver`);
}

export async function checkLanguageStudyOrder(browser, url) {
  const fixtures = await Promise.all(cases.map(loadFixture));
  for (const width of [1280, 390]) {
    const page = await browser.newPage({ viewport: { width, height: 900 }, hasTouch: width === 390 });
    const errors = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.on("console", (message) => { if (message.type() === "error") errors.push(message.text()); });
    try {
      for (const fixture of fixtures) {
        await openLanguage(page, url, fixture);
        checkOrder(await sampleOrder(page, fixture.verse), fixture);
        // Restore through real detail history; repeated enhancement must stay idempotent.
        const firstStrong = page.locator(".interlinear-token .token-meta button").first();
        await firstStrong.click();
        await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "Strong's");
        await page.locator("#detailBack").click();
        await page.waitForFunction(() => document.querySelector("#detailTitle")?.textContent === "Language Study");
        checkOrder(await sampleOrder(page, fixture.verse), fixture);
      }
      assert.deepEqual(errors, [], `Ordering checks at ${width}px must not introduce browser errors`);
    } finally { await page.close(); }
  }

  // Controlled source responses are synthetic reading alternatives, not new corpus data.
  for (const text of ["[כתיב] (קרי)", ""]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
    try {
      for (const id of ["wlc", "wlco"]) {
        await page.route(`**/data/verses/${id}/ezra.json*`, (route) => route.fulfill({
          status: 200, contentType: "application/json", body: JSON.stringify({ chapters: { "5": { "1": text } } }),
        }));
      }
      await openLanguage(page, url, fixtures[0]);
      const result = await sampleOrder(page, "1");
      assert.equal(result.sourceHasSummary, false);
      assert.equal(result.label, "Transliteration (card order)");
      if (text) assert.deepEqual(result.sources, { wlc: text, wlco: text }, "Reading brackets must survive without sorting/flattening");
      else assert.ok(result.sourceUnavailable && result.sourceOrder === "", "Unavailable source text cannot acquire witness-order authority");
    } finally { await page.close(); }
  }
  console.log(JSON.stringify({ status: "ok", suite: "language-study-order-browser", viewports: [1280, 390], realCases: cases.map(({ book, chapter, verse }) => `${book}:${chapter}:${verse}`), syntheticSources: ["reading-alternatives", "unavailable"] }));
}
