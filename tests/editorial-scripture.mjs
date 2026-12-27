import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import { configureDataAdapter, resolveScripturePassage } from "../app/src/data-service.js";
import { createVerseTarget, createTextSpanTarget, resolveTextSpanAnchor } from "../app/src/semantic-targets.js";
import { createReaderCitationSession, prepareReaderCitation, READER_THEORY_FIXTURE } from "../app/src/reader-citation-session.js";
import { serializeTheoryWorkingSet, rehydrateTheoryWorkingSet } from "../app/src/theory-persistence.js";
import { resolveStudyMember, formatResolvedStudyPassages } from "../app/src/study-sets.js";
import { segmentWordText, COUNTING_PROFILES } from "../app/src/word-statistics.js";
import { resolveWriteupScripture } from "../app/src/passage-writeup-scripture.js";
import { createPassageWriteup } from "../app/src/passage-writeups.js";
import { createMemoryUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import {
  applySpeechAttributionRange, configureUserStorageAdapter, createUserDataExport,
  getPassageWriteup, getSpeechAttributionRanges, importUserData, savePassageWriteup,
} from "../app/src/stores.js";

const app = new URL("../app/", import.meta.url);
const read = async path => JSON.parse(await readFile(new URL(path, app), "utf8"));
const manifest = await read("data/manifest.json");
const packageManifest = await read("data/package-manifest.json");
configureDataAdapter({ fetchResponse: async path => new Response(await readFile(new URL(path, app))) });

// Retained prefixes independently verified against each archived Matthew 18 page.
const prefixes = {
  asv: "6e72316a47168d9f5b9b69168953ef1182e56a2f4a36abbdbc00dee8d1613381",
  dbt: "116041752ecb568b6f12157a07c412fd77734c878d21452f74799a4ae95983b4",
  drb: "e0b00ae119e15563206bf4bd67b3b6b5d31c05cd76aec002ea99d87702020807",
  erv: "96025aebadd4dcc479b9848e00f742f13f8dc2f6336900692a21d0ad3511a463",
  kjv: "96025aebadd4dcc479b9848e00f742f13f8dc2f6336900692a21d0ad3511a463",
  ylt: "232d013b5124bfbe6f0fa0429d6b3c9be41edd18267c60689709624800f7bb7a",
};
const member = { book_id: "matthew", segments: [{ chapter: 18, verse_start: 14, verse_end: 14 }] };
for (const [edition, digest] of Object.entries(prefixes)) {
  const book = await read("data/verses/" + edition + "/matthew.json");
  const result = await resolveStudyMember(member, edition, manifest, resolveScripturePassage);
  assert.equal(result.status, "available", edition);
  const { target, verses: [verse] } = result.segments[0];
  assert.equal(createHash("sha256").update(verse.text).digest("hex"), digest, edition);
  const copy = formatResolvedStudyPassages({ members: [member], results: [result],
    editionId: edition, editionLabel: edition.toUpperCase(), referenceLabels: ["Matthew 18:14"] });
  assert.equal(copy, "Study Sets passages · " + edition.toUpperCase() + " (edition: " + edition +
    ")\n\nMatthew 18:14\n18:14 " + verse.text + "\n");
  const capture = quote => prepareReaderCitation({ target, quote, verseBook: book, packageManifest });
  const current = capture(verse.text);
  assert.equal(current.status, "available");
  assert.equal(current.input.source_edition.version, packageManifest.feature_packs.find(p => p.id === "translation-" + edition).sha256);
  assert.equal(capture(verse.text + " (Deuteronomy 19:15-21)").status, "unavailable");
  const shard = await read("data/search/verses/" + edition + "/matthew.json");
  const atVerse = ([chapter, number]) => chapter === "18" && number === "14";
  assert.equal(shard.terms.deuteronomy?.some(atVerse) ?? false, false);
  assert.equal(shard.terms.perish.some(atVerse), true);
}
console.log("PASS Matthew 18:14 exact-edition text, copy, citation and Search in six editions");

const missing = [["matthew", 17, 21], ["mark", 11, 26], ["romans", 16, 24]];
for (const [book, chapter, verse] of missing) {
  for (const [start, end, status] of [
    [verse, verse, "unavailable"], [verse - 1, verse + 1, "unavailable"],
    [verse - 1, verse - 1, "available"], [verse + 1, verse + 1, "available"],
  ]) {
    const ref = { book_id: book, chapter, verse_start: start, verse_end: end };
    assert.equal((await resolveScripturePassage("erv", ref)).status, status);
    assert.equal((await resolveScripturePassage("kjv", ref)).status, "available");
  }
}
for (const edition of ["erv", "bsb"]) {
  assert.equal((await resolveScripturePassage(edition, { book_id: "matthew", chapter: 18, verse_start: 11 })).status, "unavailable");
}
console.log("PASS ERV empty markers, neighboring verses, same-coordinate KJV and existing omissions");

const book = await read("data/verses/kjv/ephesians.json");
const text = book.chapters[5][21];
const label = "(Song of Solomon 1:1-3; 1 Peter 3:1-7)";
const original = text + " " + label;
const target = createVerseTarget("ephesians:5:21", "kjv");
const anchor = (start, snapshot) => createTextSpanTarget(target, {
  char_start: start, char_end: start + snapshot.length, text_snapshot: snapshot,
});
const valid = anchor(text.indexOf("of"), "of");
const stale = anchor(original.indexOf("of", text.length), "of");
assert.equal(resolveTextSpanAnchor(valid, text).status, "current");
assert.equal(resolveTextSpanAnchor(stale, original).status, "current");
assert.deepEqual(resolveTextSpanAnchor(stale, text), { status: "out_of_bounds", text_snapshot: "of" });
assert.equal(prepareReaderCitation({ target: stale, quote: "of", verseBook: book, packageManifest }).status, "unavailable");
assert.equal(segmentWordText(text, COUNTING_PROFILES.english).word_occurrences, 10);
console.log("PASS retained word count and exact offsets when removed wording also occurs in Scripture");

configureUserStorageAdapter(createMemoryUserStorageAdapter());
const state = { translationId: "kjv" };
const reference = { target: createVerseTarget("matthew:17:21", "erv") };
const historical = { target, source_pack_id: "translation-kjv",
  source_revision: "sha256:d2e2ee02d1e70478894fcb249aa1e5aaa0702477ca1d3c20bac77d24dd1c8f4a" };
const previousCapture = prepareReaderCitation({ target, quote: original,
  verseBook: { ...book, chapters: { 5: { 21: original } } },
  packageManifest: { feature_packs: [{ id: historical.source_pack_id, paths: ["data/verses/kjv"], sha256: historical.source_revision }] } });
const session = createReaderCitationSession("lab");
session.add(previousCapture, READER_THEORY_FIXTURE.theories[0].id);
const savedWorkingSet = session.getSnapshot().working;
const profile = { profile: "lab" };
const reopened = rehydrateTheoryWorkingSet(serializeTheoryWorkingSet(savedWorkingSet, profile), profile);
assert.deepEqual(reopened.citations, savedWorkingSet.citations);
assert.equal(reopened.citations[0].quoted_snapshot, original);
assert.equal(reopened.citations[0].source_edition.version, historical.source_revision);
assert.notEqual(packageManifest.feature_packs.find(pack => pack.id === historical.source_pack_id).sha256,
  historical.source_revision);
const note = createPassageWriteup({ id: "writeup:editorial-reference", body: "Synthetic saved observation",
  references: [reference, historical], created_at: "2026-01-01T00:00:00.000Z" });
await savePassageWriteup(state, note, { expected_revision: 0 });
const key = "ephesians:5:21";
for (const { anchor: span } of [valid, stale]) {
  assert.ok(applySpeechAttributionRange(state, key, { start: span.char_start, end: span.char_end, text: span.text_snapshot }, "red"));
}
const saved = createUserDataExport(state);
configureUserStorageAdapter(createMemoryUserStorageAdapter());
const restored = { translationId: "kjv" };
importUserData(restored, saved, "replace");
assert.deepEqual(getPassageWriteup(restored, note.id), note);
for (const row of note.references) assert.equal((await resolveWriteupScripture(row, resolveScripturePassage)).status, "unavailable");
assert.equal(getSpeechAttributionRanges(restored, key, "kjv").length, 2);
const visible = getSpeechAttributionRanges(restored, key, "kjv", text);
assert.deepEqual(visible.map(range => range.start), [valid.anchor.char_start]);
assert.deepEqual(createUserDataExport(restored).stores, saved.stores);
console.log("PASS saved references, historical revision and out-of-bounds annotations survive backup and restore");
