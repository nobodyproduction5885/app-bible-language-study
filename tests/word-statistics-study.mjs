#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { selectStudyWordSources, countStudyWordBook } from "../app/src/word-statistics-study.js";
import { COUNTING_PROFILES } from "../app/src/word-statistics.js";

const REV = `sha256:${"a".repeat(64)}`;
const books = Array.from({ length: 66 }, (_, index) => ({
  id: index === 0 ? "genesis" : index === 42 ? "john" : `fixture_${index}`,
}));
const original = ["wlc", "wlco", "nestle", "tr94"];
const originalScope = { wlc: "old", wlco: "old", nestle: "new", tr94: "new" };
const packageIds = { wlc: "source-wlc", wlco: "source-wlco",
  nestle: "source-nestle-1904", tr94: "source-tr94" };
const manifest = {
  books,
  translations: [{ id: "bsb", name: "Berean Study Bible", code: "BSB" },
    { id: "kjv", name: "King James Version", code: "KJV" }],
  original_language_sources: original.map((id) => ({
    id, name: id.toUpperCase(), testament_scope: originalScope[id],
    language: originalScope[id] === "old" ? "Hebrew" : "Greek",
    variant: id === "wlc" ? "pointed" : id === "wlco" ? "consonants-only" : undefined,
  })),
};
const inventory = {
  feature_packs: ["bsb", "kjv", ...original].map((id) => ({
    id: packageIds[id] || `translation-${id}`,
    sha256: REV,
    files: ["wlc", "wlco"].includes(id) ? 39 : ["nestle", "tr94"].includes(id) ? 27 : 66,
    paths: [`data/verses/${id}`],
  })),
};
const provenance = {
  original_language_sources: original.map((id) => ({
    id, name: id.toUpperCase(), authority: "text",
    witness_id: ["wlc", "wlco"].includes(id) ? "openbible:wlc" : `witness:${id}`,
    versification: `source:${id}:references`,
    representation: { id: id === "wlc" ? "pointed" : id === "wlco" ? "consonants-only" : "source-text" },
    output_path: `data/verses/${id}`,
  })),
};
const sources = (bookId, translationId = "bsb", options = {}) =>
  selectStudyWordSources({ manifest, inventory, provenance, translationId, bookId, ...options });
const book = (bookId, chapters, editionId = null) => ({
  book: { id: bookId }, ...(editionId ? { translation: { id: editionId } } : {}), chapters,
});
const count = (source, data, chapter, verse) =>
  countStudyWordBook({ source, book: data, bookId: data.book.id, chapter, verse });

test("selects selected English translation and only applicable original editions", () => {
  const old = sources("genesis");
  assert.deepEqual(old.map((source) => source.id), ["bsb", "wlc", "wlco"]);
  assert.deepEqual(old.map((source) => source.status), ["available", "available", "available"]);
  assert.equal(old[0].counting_profile, COUNTING_PROFILES.english);
  assert.equal(old[0].source_revision, REV);
  assert.equal(old[1].counting_profile, COUNTING_PROFILES.hebrew);
  assert.equal(old[1].reading_policy, "qere-v1");
  assert.equal(old[1].witness_id, old[2].witness_id);
  assert.notEqual(old[1].representation, old[2].representation);
  const newTestament = sources("john", "kjv");
  assert.deepEqual(newTestament.map((source) => source.id), ["kjv", "nestle", "tr94"]);
  assert.equal(newTestament[1].counting_profile, COUNTING_PROFILES.greek);
  assert.equal(newTestament[1].reading_policy, null);
});

test("missing or mismatched registration prevents source attribution", () => {
  assert.deepEqual(sources("not_a_book"), []);
  assert.deepEqual(sources("john", "foreign"), []);
  assert.deepEqual(sources("genesis", "bsb", { manifest: { ...manifest, books: [] } }), []);
  const missingPack = { ...inventory, feature_packs: inventory.feature_packs.filter((pack) => pack.id !== "source-wlc") };
  assert.equal(sources("genesis", "bsb", { inventory: missingPack })[1].status, "unavailable");
  const wrongPack = structuredClone(inventory);
  wrongPack.feature_packs.find((pack) => pack.id === "translation-bsb").paths = ["data/verses/kjv"];
  assert.equal(sources("genesis", "bsb", { inventory: wrongPack })[0].status, "unavailable");
  const duplicate = structuredClone(inventory);
  duplicate.feature_packs.push(duplicate.feature_packs[0]);
  assert.equal(sources("genesis", "bsb", { inventory: duplicate })[0].status, "unavailable");
  const wrongWitness = structuredClone(provenance);
  wrongWitness.original_language_sources.find((item) => item.id === "wlc").witness_id = "invented:extra";
  assert.equal(sources("genesis", "bsb", { provenance: wrongWitness })[1].status, "unavailable");
});

test("word counts reconcile selected stored verse, chapter and book independently", () => {
  const source = sources("john")[0];
  const data = book("john", { 1: { 1: "In the beginning was the Word.", 2: "The Word was God." },
    2: { 1: "Jesus wept." } }, "bsb");
  const counts = count(source, data, "1", "1");
  assert.equal(counts.verse.word_occurrences, 6);
  assert.equal(counts.chapter.word_occurrences, 10);
  assert.equal(counts.book.word_occurrences, 12);
  assert.equal(counts.book.requested_records, 3);
  assert.equal(counts.book.unavailable_records, 0);
  assert.equal(counts.verse.status, "complete");
  assert.equal(count(source, data, "2").verse, null);
});

test("missing and malformed references never shift words to a neighboring verse", () => {
  const source = sources("john")[0];
  const data = book("john", { "1": { "1": "A verse.", "3": "Another verse." } });
  assert.equal(count(source, data, 1, 2).verse.status, "unavailable");
  assert.equal(count(source, data, 1, 2).verse.reason, "source_reference_absent");
  assert.equal(count(source, data, 2, 1).chapter.status, "unavailable");
  assert.equal(count(source, data, "01", 1).chapter.status, "unavailable");
  assert.equal(count(source, data, "1", "01").verse.status, "unavailable");
  assert.equal(count(source, book("genesis", data.chapters), 1, 1).book.status, "unavailable");
  assert.equal(countStudyWordBook({ source, book: data, bookId: "genesis", chapter: "1" }).book.reason,
    "book_identity_unavailable");
});

test("a partial book or chapter never reports a misleading complete total", () => {
  const source = sources("john")[0];
  const data = book("john", { "1": { "1": "The first.", "2": "go1d" },
    "2": { "1": "Another verse." } });
  const result = count(source, data, 1, 1);
  assert.equal(result.chapter.status, "partial");
  assert.equal(result.chapter.word_occurrences, null);
  assert.equal(result.chapter.counted_word_occurrences, 2);
  assert.equal(result.chapter.unavailable_records, 1);
  assert.equal(result.book.word_occurrences, null);
  assert.equal(result.book.status, "partial");
  assert.equal(result.verse.word_occurrences, 2);
});

test("zero is distinguishable from source-missing and malformed text", () => {
  const source = sources("john")[0];
  const zero = count(source, book("john", { 1: { 1: "..." } }), 1, 1).verse;
  assert.equal(zero.status, "complete");
  assert.equal(zero.word_occurrences, 0);
  const empty = count(source, book("john", { 1: { 1: "" } }), 1, 1).verse;
  assert.equal(empty.status, "unavailable");
  const absent = count(source, book("john", { 1: {} }), 1, 1).verse;
  assert.equal(absent.status, "unavailable");
  const wrong = count(source, book("john", { "01": { 1: "text" } }), 1, 1);
  assert.equal(wrong.book.reason, "malformed_source_book");
});

test("unavailable metadata and incorrect translation source never count", () => {
  const source = sources("john")[0];
  const wrongTranslation = book("john", { 1: { 1: "Text." } }, "kjv");
  assert.equal(count(source, wrongTranslation, 1, 1).book.status, "unavailable");
  const invalid = count({ ...source, source_revision: "unverified" },
    book("john", { 1: { 1: "Text." } }), 1, 1);
  assert.equal(invalid.book.reason, "source_identity_unavailable");
  const missingSource = count(sources("genesis", "bsb", { inventory: { feature_packs: [] } })[0],
    book("genesis", { 1: { 1: "Text." } }), 1, 1);
  assert.equal(missingSource.book.status, "unavailable");
});

test("Hebrew source-native keys preserve qere policy without English alignment", () => {
  const source = sources("genesis")[1];
  const data = book("genesis", { 1: { 1: "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃",
    2: "[הֹוצֵא כ] (הַיְצֵ֣א ק)", 3: "וַיֹּאמֶר (19) וְיֹ֥אמֶר׃" } });
  const c1 = count(source, data, 1, 1);
  assert.equal(c1.verse.word_occurrences, 7);
  assert.equal(c1.chapter.status, "partial");
  assert.equal(c1.chapter.unavailable_records, 1);
  assert.equal(count(source, data, 1, 2).verse.word_occurrences, 1);
  assert.equal(count(source, data, 1, 3).verse.word_occurrences, null);
});

test("actual packaged BSB, Nestle, WLC verses count without interlinear sources", async () => {
  const read = async (id, bookId) => JSON.parse(await readFile(
    new URL(`../app/data/verses/${id}/${bookId}.json`, import.meta.url), "utf8"));
  const [bsb, greek, hebrew] = await Promise.all([
    read("bsb", "john"), read("nestle", "john"), read("wlc", "genesis"),
  ]);
  assert.equal(count(sources("john")[0], bsb, 1, 1).verse.word_occurrences, 17);
  assert.equal(count(sources("john")[1], greek, 1, 1).verse.word_occurrences, 17);
  assert.equal(count(sources("genesis")[1], hebrew, 1, 1).verse.word_occurrences, 7);
  assert.equal(count(sources("genesis")[1], hebrew, 8, 17).verse.status, "complete");
});

test("integration stays a disclosure inside existing Study rather than another reader", async () => {
  const [view, disclosure, styles] = await Promise.all([
    readFile(new URL("../app/src/views/interlinear-translation-view.js", import.meta.url), "utf8"),
    readFile(new URL("../app/src/views/word-statistics-study-view.js", import.meta.url), "utf8"),
    readFile(new URL("../app/styles-study.css", import.meta.url), "utf8"),
  ]);
  assert.match(view, /createStudyWordCountDisclosure\(ctx, \{ verse \}\)/);
  assert.match(view, /createStudyWordCountDisclosure\(ctx\)/);
  assert.match(disclosure, /stillCurrent\(\)/);
  assert.match(disclosure, /details\.isConnected/);
  assert.match(disclosure, /source_revision/);
  assert.match(styles, /\.word-statistics-disclosure/);
  assert.doesNotMatch(view + disclosure, /localStorage\.|indexedDB\.|setVerseDraft\(/);
});
