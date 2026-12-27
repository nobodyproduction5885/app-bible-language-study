import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { INTERLINEAR_ORDER_COPY, summarizeInterlinearTransliteration } from "../app/src/interlinear-order.js";
import { normalizeInterlinearVerseTokens, resolveInterlinearVerseTokens } from "../app/src/strongs.js";
import { createSourceTokenTarget } from "../app/src/semantic-targets.js";
import { getTokenRendering, setTokenRendering } from "../app/src/stores.js";

const readJson = async (path) => JSON.parse(await readFile(new URL(`../app/data/${path}`, import.meta.url), "utf8"));
const freezeTokens = (tokens) => Object.freeze(tokens.map((token) => Object.freeze(token)));

// Non-numeric tuple order, repeated words, and reading brackets are intentional.
const synthetic = freezeTokens([
  { token_index: 7, original: "[b]", transliteration: "[b]", language: "aramaic" },
  { token_index: 2, original: "a", transliteration: "a", language: "hebrew" },
  { token_index: 8, original: "[b]", transliteration: "[b]", language: "greek" },
]);
const snapshot = structuredClone(synthetic);
assert.deepEqual(summarizeInterlinearTransliteration(synthetic), {
  text: "[b] a [b]", available: 3, total: 3, complete: true,
  label: "Transliteration (card order)", order: "bundled-interlinear",
});
assert.deepEqual(synthetic, snapshot, "Presentation must not reorder, deduplicate or rewrite input tokens");
assert.deepEqual(summarizeInterlinearTransliteration([{ original: "a" }, { original: "λόγος" }, { original: "b" }]), {
  text: "a […] b", available: 2, total: 3, complete: false,
  label: "Transliteration (partial card order)", order: "bundled-interlinear",
});
assert.equal(summarizeInterlinearTransliteration([{ original: "[כתיב] (קרי)" }]).text, "");
assert.equal(summarizeInterlinearTransliteration([{ original: "λόγος", transliteration: "logos" }]).text, "logos");
assert.equal(summarizeInterlinearTransliteration([{ original: "א", transliteration: "[ketiv] (qere)" }]).text, "[ketiv] (qere)");
assert.equal(summarizeInterlinearTransliteration([]).text, "");
assert.equal(summarizeInterlinearTransliteration([null, {}]).text, "");
assert.throws(() => summarizeInterlinearTransliteration(null), TypeError);
assert.match(INTERLINEAR_ORDER_COPY.note, /not a verified transliteration of a source-text row/);

for (const { book, chapter, verse, sources } of [
  { book: "ezra", chapter: "5", verse: "1", sources: ["wlc", "wlco"] },
  { book: "genesis", chapter: "1", verse: "1", sources: ["wlc", "wlco"] },
  { book: "john", chapter: "1", verse: "1", sources: ["nestle", "tr94"] },
]) {
  const [interlinear, strongs, english, wordMap, ...witnesses] = await Promise.all([
    readJson(`interlinear/books/${book}.json`), readJson(`strongs/bsb/books/${book}.json`),
    readJson(`verses/bsb/${book}.json`), readJson(`analysis/word-map/bsb/${book}.json`),
    ...sources.map((source) => readJson(`verses/${source}/${book}.json`)),
  ]);
  const tokens = freezeTokens(resolveInterlinearVerseTokens({
    rawInterlinearByVerse: interlinear.chapters[chapter], rawStrongByVerse: strongs.chapters[chapter],
    chapterVerses: english.chapters[chapter], targetVerse: verse, reference: { bookId: book, chapter },
  }));
  assert.ok(tokens.length, `${book}: expected real corpus tokens`);
  const key = `${book}:${chapter}:${verse}`;
  const before = structuredClone(tokens);
  const targets = tokens.map((token) => createSourceTokenTarget(key, token, "bsb"));
  const state = {};
  const savedTarget = targets.find(Boolean);
  assert.ok(savedTarget);
  assert.ok(setTokenRendering(state, savedTarget, "ordering regression"));
  const savedRecord = structuredClone(getTokenRendering(state, savedTarget));
  const sourceTexts = witnesses.map((source) => source.chapters[chapter][verse]);
  const mappedSpans = structuredClone(wordMap.chapters[chapter][verse]);
  const result = summarizeInterlinearTransliteration(tokens);
  assert.equal(result.order, "bundled-interlinear");
  assert.equal(result.text, tokens.map((token) => token.transliteration || token.original).join(" "), `${book}: current corpus romanization must retain tuple order`);
  assert.equal(result.label, "Transliteration (card order)");
  assert.deepEqual(tokens, before, `${book}: all indexes, language, Strong's, gloss and English fields must survive`);
  assert.deepEqual(tokens.map((token) => createSourceTokenTarget(key, token, "bsb")), targets);
  assert.deepEqual(getTokenRendering(state, savedTarget), savedRecord);
  assert.deepEqual(witnesses.map((source) => source.chapters[chapter][verse]), sourceTexts);
  assert.deepEqual(wordMap.chapters[chapter][verse], mappedSpans);

  if (book === "ezra") {
    assert.equal(tokens[0].strong_code, "H5029", "Ezra 5:1 must exercise the known translation-aligned first card");
    assert.ok(sourceTexts.every((text) => text.match(/[\u05d0-\u05ea]/gu).join("").startsWith("והתנבי")), "Both WLC representations must still begin in their source order");
    for (const code of ["H5029", "H2292", "H2148", "H1247"]) {
      const token = tokens.find((entry) => entry.strong_code === code);
      assert.ok(token && token.english && createSourceTokenTarget(key, token, "bsb"), `Missing preserved Ezra identity/English pairing: ${code}`);
    }
    // Synthetic explicit metadata exercises #133; this does not reclassify Ezra.
    const raw = interlinear.chapters[chapter][verse].map((tuple) => [...tuple.slice(0, 8), "aramaic", ...tuple.slice(9)]);
    const explicit = freezeTokens(normalizeInterlinearVerseTokens(raw, { bookId: book, chapter, verse }));
    assert.ok(explicit.every((token) => token.language === "aramaic"));
    const explicitBefore = structuredClone(explicit);
    const explicitTargets = explicit.map((token) => createSourceTokenTarget(key, token, "bsb"));
    assert.equal(summarizeInterlinearTransliteration(explicit).order, "bundled-interlinear");
    assert.deepEqual(explicit, explicitBefore);
    assert.deepEqual(explicit.map((token) => createSourceTokenTarget(key, token, "bsb")), explicitTargets);
    assert.deepEqual(explicitTargets.map((target) => target?.target_id),
      normalizeInterlinearVerseTokens(interlinear.chapters[chapter][verse], { bookId: book, chapter, verse })
        .map((token) => createSourceTokenTarget(key, token, "bsb")?.target_id),
      "Explicit Aramaic metadata must compose without creating new saved target IDs");
  }
}

console.log(JSON.stringify({ status: "ok", suite: "language-study-order", realCases: ["ezra:5:1", "genesis:1:1", "john:1:1"], corpusWrites: false }));
