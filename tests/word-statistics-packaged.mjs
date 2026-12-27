#!/usr/bin/env node
// Source-specific golden fixtures. Full-corpus review is a separate offline command.
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { COUNTING_PROFILES as P, segmentWordText } from "../app/src/word-statistics.js";
import { parseSourceJson, resolveCountingSources } from "../app/tools/generate-word-statistics.mjs";

const read = async (path) => parseSourceJson(await readFile(new URL(`../app/data/${path}`, import.meta.url)), `data/${path}`);
const [manifest, provenance, editions, packages] = await Promise.all(
  ["manifest.json", "source-manifest.json", "text-editions.json", "package-manifest.json"].map(read),
);
const all = resolveCountingSources(manifest, provenance, editions, packages, ["all"]);
assert.equal(all.length, 14, "Review the counting inventory when packaged editions change.");
assert.equal(all.filter((item) => item.source.counting_profile === P.english).length, 10);
assert.equal(new Set(all.filter((item) => item.source.counting_profile === P.hebrew).map((item) => item.source.witness_id)).size, 1);

const fixtures = [
  ["bsb", "john", "1", "1", P.english, 17, "In the beginning was the Word, and the Word was with God, and the Word was God."],
  ["nestle", "john", "1", "1", P.greek, 17, "Ἐν ἀρχῇ ἦν ὁ Λόγος, καὶ ὁ Λόγος ἦν πρὸς τὸν Θεόν, καὶ Θεὸς ἦν ὁ Λόγος."],
  ["wlc", "genesis", "1", "1", P.hebrew, 7, "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃"],
  ["wlc", "psalms", "23", "1", P.hebrew, 6, "מִזְמֹ֥ור לְדָוִ֑ד יְהוָ֥ה רֹ֝עִ֗י לֹ֣א אֶחְסָֽר׃"],
  ["wlco", "psalms", "23", "1", P.hebrew, 6, "מזמור לדוד יהוה רעי לא אחסר׃"],
];
for (const [edition, book, chapter, verse, profile, expected, exact] of fixtures) {
  const data = await read(`verses/${edition}/${book}.json`);
  const text = data.chapters[chapter][verse];
  assert.equal(text, exact, `${edition} ${book} ${chapter}:${verse}: source text changed; review, do not update counts blindly`);
  const result = segmentWordText(text, profile);
  assert.equal(result.status, "complete");
  assert.equal(result.word_occurrences, expected);
}

const sourceConventionFixtures = [
  ["wlc", "genesis", "8", "17", "complete", "qere", 1],
  ["wlc", "genesis", "30", "11", "complete", "qere", 2],
  ["wlc", "numbers", "10", "34", "complete", "markers", 2],
  ["wlc", "deuteronomy", "5", "21", "complete", "markers", 2],
  ["wlc", "leviticus", "21", "10", "complete", null, null],
  ["wlc", "job", "7", "11", "complete", "joined", 1],
  ["wlc", "job", "31", "15", "complete", "joined", 1],
  ["wlc", "job", "39", "26", "complete", "joined", 1],
  ["wlc", "job", "41", "18", "complete", "joined", 1],
  ["wlc", "psalms", "115", "4", "complete", "joined", 1],
  ["wlco", "job", "7", "11", "complete", "joined", 1],
  ["wlco", "job", "31", "15", "complete", "joined", 1],
  ["wlco", "job", "39", "26", "complete", "joined", 1],
  ["wlco", "job", "41", "18", "complete", "joined", 1],
  ["nestle", "john", "1", "38", "complete", null, null],
  ["nestle", "mark", "16", "9", "complete", "brackets", 2],
  ["tr94", "revelation", "7", "5", "complete", "numerals", 3],
  ["drb", "genesis", "44", "30", "complete", "inline", 1],
  ["erv", "2_chronicles", "25", "24", "unavailable", null, null],
  ["kjv", "exodus", "32", "32", "unavailable", null, null],
  ["wlc", "1_samuel", "21", "15", "unavailable", null, null],
];
for (const [edition, book, chapter, verse, expectedStatus, mode, expectedCount] of sourceConventionFixtures) {
  const data = await read(`verses/${edition}/${book}.json`);
  const definition = all.find((entry) => entry.source.edition_id === edition);
  const text = data.chapters[chapter][verse];
  assert.equal(typeof text, "string", `${edition} ${book} ${chapter}:${verse} source missing`);
  const result = segmentWordText(text, definition.source.counting_profile, {
    readingPolicy: definition.source.reading_policy,
    editionId: edition,
    sourceVerse: verse,
  });
  assert.equal(result.status, expectedStatus, `${edition} ${book} ${chapter}:${verse}: reviewed convention`);
  const annotations = result.source_annotations || {};
  if (mode === "qere") assert.equal(annotations.included_qere, expectedCount);
  if (mode === "markers") assert.equal(result.excluded_markers, expectedCount);
  if (mode === "brackets") assert.equal(annotations.editorial_bracket_signs, expectedCount);
  if (mode === "numerals") assert.equal(annotations.excluded_numeric_groups, expectedCount);
  if (mode === "inline") assert.equal(annotations.excluded_verse_labels, expectedCount);
  if (mode === "joined") {
    assert.equal((text.match(/\u200d/gu) || []).length, expectedCount);
    assert(result.tokens.some((token) => token.surface.includes("\u200d")),
      "Joined form must be part of the exact source token, not dropped by a surrogate tokenizer.");
  }
}
console.log(JSON.stringify({ status: "PASS", editions: all.length, source_fixtures: fixtures.length + sourceConventionFixtures.length,
  full_corpus: "NOT_RUN", source_token_alignment: "NOT_ESTABLISHED" }, null, 2));
