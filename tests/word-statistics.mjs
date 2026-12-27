#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { COUNTING_PROFILES as P, segmentWordText, compileWordStatistics, getWordStatistics } from "../app/src/word-statistics.js";

const H = `sha256:${"1".repeat(64)}`;
const source = { edition_id: "bsb", source_id: "translation:bsb", name: "Synthetic BSB-shaped fixture",
  reference_system: "fixture:source-keys", language_scope: "English translation",
  rights_reference: "synthetic test data", source_revision: H, counting_profile: P.english };
const compile = (chapters, options = {}) => compileWordStatistics({ source, expectedBooks: ["john"],
  expectedVerseRecords: Object.values(chapters).reduce((sum, verses) => sum + Object.keys(verses).length, 0),
  books: [{ data: { book: { id: "john" }, chapters }, sha256: H, testament: "new" }], ...options });
const query = (statistics, scope, overrides = {}) => getWordStatistics(statistics, { editionId: "bsb", sourceRevision: H, scope, ...overrides });

// Small quotations match the packaged sources at 0e88064f; rights stay in NOTICE.md
// and data/source-manifest.json. These are segmentation fixtures, not alignments.
const bsb = "In the beginning was the Word, and the Word was with God, and the Word was God.";
const nestle = "Ἐν ἀρχῇ ἦν ὁ Λόγος, καὶ ὁ Λόγος ἦν πρὸς τὸν Θεόν, καὶ Θεὸς ἦν ὁ Λόγος.";
const wlc = "בְּרֵאשִׁ֖ית בָּרָ֣א אֱלֹהִ֑ים אֵ֥ת הַשָּׁמַ֖יִם וְאֵ֥ת הָאָֽרֶץ׃";

test("source-specific golden boundaries and exact offsets", () => {
  for (const [text, profile, expected] of [[bsb, P.english, 17], [nestle, P.greek, 17], [wlc, P.hebrew, 7]]) {
    const result = segmentWordText(text, profile);
    assert.equal(result.status, "complete");
    assert.equal(result.word_occurrences, expected);
    for (const token of result.tokens) assert.equal(text.slice(token.start, token.end), token.surface);
    assert(Object.isFrozen(result.tokens[0]));
  }
});

test("English contractions, possessives, hyphens, dashes, quotations and numbers", () => {
  const result = segmentWordText("‘Don't’ John's John’s well-being—word, 12 1,200.50", P.english);
  assert.equal(result.word_occurrences, 6);
  assert.deepEqual(result.tokens.map((token) => token.surface), ["Don't", "John's", "John’s", "well", "being", "word"]);
  assert.equal(segmentWordText("42", P.english).word_occurrences, 0);
  assert.equal(segmentWordText("12th", P.english).word_occurrences, null);
});

test("Greek accents are retained; elision is not lemma identity", () => {
  const text = "πάντα δι’ αὐτοῦ ἐγένετο";
  const result = segmentWordText(text, P.greek);
  assert.equal(result.word_occurrences, 4);
  assert.equal(result.tokens[1].surface, "δι’");
  const decomposed = nestle.normalize("NFD");
  const nfd = segmentWordText(decomposed, P.greek);
  assert.equal(nfd.word_occurrences, 17);
  assert.equal(nfd.tokens[1].surface, "ἀρχῇ".normalize("NFD"));
});

test("Hebrew maqaf splits units without detaching prefixes", () => {
  const result = segmentWordText("וַיֹּ֥אמֶר אֱלֹהִ֖ים יְהִ֣י אֹ֑ור וַֽיְהִי־אֹֽור׃", P.hebrew);
  assert.equal(result.word_occurrences, 6);
  assert.equal(result.tokens[4].surface, "וַֽיְהִי");
  assert.equal(segmentWordText(wlc.normalize("NFD"), P.hebrew).word_occurrences, 7);
});

test("WLC standalone parashah markers are presentation, even within a verse", () => {
  const result = segmentWordText("אֶחָֽד׃ פ", P.hebrew);
  assert.equal(result.word_occurrences, 1);
  assert.equal(result.excluded_markers, 1);
  assert.equal(segmentWordText("אחד׃ ס", P.hebrew).word_occurrences, 1);
  assert.equal(segmentWordText("פ אחד", P.hebrew).word_occurrences, 1);
  assert.equal(segmentWordText("אחד ס ומלה׃ ס", P.hebrew).word_occurrences, 2);
  assert.equal(segmentWordText("פּ אחד", P.hebrew).word_occurrences, 2);
});

test("missing, markup, foreign script, invisible controls and editorial ambiguity fail explicitly", () => {
  for (const text of [null, undefined, "", "   "]) assert.equal(segmentWordText(text, P.english).status, "unavailable");
  for (const [text, profile] of [["word <b>word</b>", P.english], ["word &amp; word", P.english],
    ["word\u200bword", P.english], ["\u0301word", P.english], ["λόγος word", P.greek],
    ["{λόγος}", P.greek], ["(אחד)", P.hebrew], ["😀", P.english]]) {
    assert.equal(segmentWordText(text, profile).word_occurrences, null);
  }
  assert.throws(() => segmentWordText("word", "unknown-v1"));
});

test("verse, chapter, book, testament and corpus totals reconcile", () => {
  const statistics = compile({ 1: { 1: "One two.", 2: "Three." }, 2: { 1: "Four five." } });
  assert.equal(statistics.word_occurrences, 5);
  for (const [scope, expected] of [[{ type: "verse", bookId: "john", chapter: 1, verse: 1 }, 2],
    [{ type: "chapter", bookId: "john", chapter: 1 }, 3], [{ type: "book", bookId: "john" }, 5],
    [{ type: "testament", testament: "new" }, 5], [{ type: "corpus" }, 5]]) {
    const result = query(statistics, scope);
    assert.equal(result.status, "complete");
    assert.equal(result.word_occurrences, expected);
    assert.equal(result.source.source_revision, H);
    assert.equal(result.coverage_basis, "packaged_source_native_records");
  }
  assert.equal(query(statistics, { type: "testament", testament: "old" }).status, "unavailable");
});

test("missing explicit range keys do not become zero or neighbor assignments", () => {
  const statistics = compile({ 1: { 1: "First.", 3: "Third." } });
  const result = query(statistics, { type: "range", bookId: "john", chapter: 1, firstVerse: 1, lastVerse: 3 });
  assert.equal(result.status, "partial");
  assert.equal(result.word_occurrences, null);
  assert.equal(result.counted_word_occurrences, 2);
  assert.deepEqual(result.missing_source_references, ["2"]);
  assert.equal(query(statistics, { type: "verse", bookId: "john", chapter: 1, verse: 2 }).status, "unavailable");
});

test("source verse zero stays local; empty records do not count as zero", () => {
  const statistics = compile({ 1: { 0: "Title.", 1: "First.", 2: "" } });
  assert.equal(query(statistics, { type: "verse", bookId: "john", chapter: 1, verse: 0 }).word_occurrences, 1);
  assert.equal(statistics.status, "partial");
  assert.equal(statistics.word_occurrences, null);
  assert.equal(statistics.counted_word_occurrences, 2);
  assert.equal(statistics.unavailable_records, 1);
});

test("unknown edition/revision, canonical joins and forged summaries cannot be queried", () => {
  const statistics = compile({ 1: { 1: "One." } });
  assert.equal(query(statistics, { type: "corpus" }, { editionId: "kjv" }).reason, "edition_mismatch");
  assert.equal(query(statistics, { type: "corpus" }, { sourceRevision: `sha256:${"2".repeat(64)}` }).reason, "source_revision_mismatch");
  assert.equal(query(JSON.parse(JSON.stringify(statistics)), { type: "corpus" }).reason, "uncompiled_statistics");
  assert.equal(query(statistics, { type: "canonical-range", bookId: "john" }).reason, "unsupported_scope");
  for (const [firstVerse, lastVerse] of [[2, 1], [-1, 1], [1, 1002], [1.5, 2]]) {
    assert.equal(query(statistics, { type: "range", bookId: "john", chapter: 1, firstVerse, lastVerse }).reason, "invalid_source_range");
  }
});

test("inventory discrepancies prevent complete corpus claims", () => {
  const chapters = { 1: { 1: "One." } };
  for (const options of [{ expectedVerseRecords: 2 }, { expectedBooks: ["john", "jude"] }, { expectedChapterRecords: 2 }]) {
    const statistics = compile(chapters, options);
    assert.equal(statistics.status, "partial");
    assert.equal(statistics.word_occurrences, null);
    assert(statistics.coverage_issues.length);
  }
  assert.equal(compile({ 1: {}, 2: { 1: "One." } }).status, "partial");
});

test("malformed identities, duplicate books and noncanonical source keys reject", () => {
  assert.throws(() => compile({ "01": { 1: "One." } }));
  assert.throws(() => compile({ 1: { "01": "One." } }));
  assert.throws(() => compile({ 1: { 1: 2 } }));
  assert.throws(() => compile({ 1: { 1: "One." } }, { source: { ...source, source_revision: "missing" } }));
  const input = { data: { book: { id: "john" }, chapters: { 1: { 1: "One." } } }, sha256: H, testament: "new" };
  assert.throws(() => compileWordStatistics({ source, books: [input, input], expectedBooks: ["john"], expectedVerseRecords: 1 }));
});

test("compile/query preserve caller inputs and immutable results", () => {
  const chapters = { 2: { 1: "Second." }, 1: { 1: "First." } };
  const before = JSON.stringify(chapters);
  const result = compile(chapters);
  assert.equal(JSON.stringify(chapters), before);
  assert.deepEqual(result.books[0].chapters.map((chapter) => chapter.chapter), ["1", "2"]);
  assert.throws(() => { result.source.name = "changed"; });
  chapters[1][1] = "changed original input";
  assert.equal(result.word_occurrences, 2);
});

test("Greek printed punctuation and disputed editorial brackets remain visible in the count", () => {
  const ordinary = "Ῥαββεί, (ὃ λέγεται μεθερμηνευόμενον Διδάσκαλε,) ποῦ μένεις;";
  assert.equal(segmentWordText(ordinary, P.greek).word_occurrences, 7);
  const disputed = "[[Ἀναστὰς δὲ πρωῒ πρώτῃ σαββάτου]]";
  const printed = segmentWordText(disputed, P.greek);
  assert.equal(printed.status, "complete");
  assert.equal(printed.word_occurrences, 5);
  assert.equal(printed.source_annotations.editorial_bracket_signs, 4);
  assert.equal(segmentWordText("{Ἀναστὰς}", P.greek).status, "unavailable");
});

test("TR94 Greek keraia notation excludes numerical groups, not the adjacent word", () => {
  const printed = "καὶ ἤκουσα ρμδʹ χιλιάδες, ιβʹ χιλιάδες.";
  const result = segmentWordText(printed, P.greek);
  assert.equal(result.status, "complete");
  assert.deepEqual(result.tokens.map(({ surface }) => surface), ["καὶ", "ἤκουσα", "χιλιάδες", "χιλιάδες"]);
  assert.equal(result.source_annotations.excluded_numeric_groups, 2);
  assert.equal(segmentWordText("ρμδʹ", P.greek).word_occurrences, 0);
  assert.equal(segmentWordText("ρμδʹ", P.greek).status, "complete");
});

test("WLC qere reading counts selected terms once and retains original source offsets", () => {
  const text = "כָּל [הֹוצֵא כ] (הַיְצֵ֣א ק) וּבָ֔א׃";
  const result = segmentWordText(text, P.hebrew, { readingPolicy: "qere-v1" });
  assert.equal(result.status, "complete");
  assert.equal(result.word_occurrences, 3);
  assert.deepEqual(result.tokens.map((x) => x.surface), ["כָּל", "הַיְצֵ֣א", "וּבָ֔א"]);
  assert.equal(result.source_annotations.excluded_ketiv, 1);
  assert.equal(result.source_annotations.included_qere, 1);
  for (const x of result.tokens) assert.equal(text.slice(x.start, x.end), x.surface);
  assert.equal(segmentWordText(text, P.hebrew).status, "unavailable");
});

test("one ketiv may have two qere forms; one-sided annotations never count tags", () => {
  const grouped = "וַתֹּ֥אמֶר [בְּגָד כ] (בָּ֣א ק) (גָ֑ד ק) אֲשֶׁר׃";
  const result = segmentWordText(grouped, P.hebrew, { readingPolicy: "qere-v1" });
  assert.equal(result.word_occurrences, 4);
  assert.equal(result.source_annotations.excluded_ketiv, 1);
  assert.equal(result.source_annotations.included_qere, 2);
  assert.equal(segmentWordText("וַיֹּאמֶר [אִם כ] לֹא׃", P.hebrew,
    { readingPolicy: "qere-v1" }).word_occurrences, 2);
  assert.equal(segmentWordText("וַיֹּאמֶר (אֵלַ֖י ק) לֹא׃", P.hebrew,
    { readingPolicy: "qere-v1" }).word_occurrences, 3);
  assert.equal(segmentWordText("וַיֹּאמֶר (16) לֹא׃", P.hebrew,
    { readingPolicy: "qere-v1" }).status, "unavailable");
  assert.equal(segmentWordText("וַיֹּאמֶר [אב] לֹא׃", P.hebrew,
    { readingPolicy: "qere-v1" }).status, "unavailable");
  assert.equal(segmentWordText("וַיֹּאמֶר [אב<בד כ] לֹא׃", P.hebrew,
    { readingPolicy: "qere-v1" }).status, "unavailable");
  assert.equal(segmentWordText("וַיֹּאמֶר (אב� ק) לֹא׃", P.hebrew,
    { readingPolicy: "qere-v1" }).status, "unavailable");
});

test("Hebrew meteg joiner, parashah and old inverted-nun glyph are nonlexical", () => {
  const joined = "אֲ‍ֽשֶׁר־יוּצַ֥ק";
  const result = segmentWordText(joined, P.hebrew, { readingPolicy: "qere-v1" });
  assert.equal(result.status, "complete");
  assert.equal(result.word_occurrences, 2);
  assert.equal(result.tokens[0].surface, "אֲ‍ֽשֶׁר");
  const marked = segmentWordText("בְּנָסְעָ֖ם׃  ס", P.hebrew, { readingPolicy: "qere-v1" });
  assert.equal(marked.word_occurrences, 1);
  assert.equal(marked.excluded_markers, 2);
  assert.equal(segmentWordText("אֲ‍חֶד", P.hebrew, { readingPolicy: "qere-v1" }).word_occurrences, 1);
  assert.equal(segmentWordText("אֲ‍ חֶד", P.hebrew, { readingPolicy: "qere-v1" }).status, "unavailable");
  assert.equal(segmentWordText("אֲ‍ֽ חֶד", P.hebrew, { readingPolicy: "qere-v1" }).status, "unavailable");
  assert.equal(segmentWordText("אֲחֶד", P.hebrew, { readingPolicy: "qere-v1" }).status, "unavailable");
});

test("DRB excludes only exact source-native verse labels attached at the start", () => {
  const text = "30Therefore if I shall go to thy servant our father";
  const result = segmentWordText(text, P.english, { editionId: "drb", sourceVerse: "30" });
  assert.equal(result.status, "complete");
  assert.equal(result.word_occurrences, 10);
  assert.equal(result.tokens[0].surface, "Therefore");
  assert.equal(result.tokens[0].start, 2);
  assert.equal(result.source_annotations.excluded_verse_labels, 1);
  assert.equal(segmentWordText(text, P.english, { editionId: "drb", sourceVerse: "31" }).status, "unavailable");
  assert.equal(segmentWordText(text, P.english, { editionId: "bsb", sourceVerse: "30" }).status, "unavailable");
  assert.equal(segmentWordText("And he took all the go1d and silver", P.english).status, "unavailable");
  assert.equal(segmentWordText("Yet now, forgive their sin�;", P.english).status, "unavailable");
});

test("Hebrew compiled statistics require an explicit reading policy", () => {
  const testSource = { ...source, edition_id: "wlc", source_id: "openbible:wlc",
    language_scope: "Hebrew-script OT", counting_profile: P.hebrew };
  const books = [{ data: { book: { id: "genesis" }, chapters: { "1": { "1": "[בְּגָד כ] (בָּ֣א ק)" } } },
    sha256: H, testament: "old" }];
  const params = { source: testSource, books, expectedBooks: ["genesis"], expectedVerseRecords: 1 };
  assert.throws(() => compileWordStatistics(params), /reading policy/);
  const compiled = compileWordStatistics({ ...params, source: { ...testSource, reading_policy: "qere-v1" } });
  assert.equal(compiled.status, "complete");
  assert.equal(compiled.word_occurrences, 1);
  assert.equal(compiled.annotated_records, 1);
});

test("WLC pointed and WLCO consonantal joiners retain one word in exact offsets", () => {
  const cases = [
    ["הֲ‍ֽ֝לֹא־בַ֭בֶּטֶן", ["הֲ‍ֽ֝לֹא", "בַ֭בֶּטֶן"]],
    ["עֲ‍ֽ֭טִישֹׁתָיו", ["עֲ‍ֽ֭טִישֹׁתָיו"]],
    ["ה‍לא־בבטן", ["ה‍לא", "בבטן"]],
    ["ע‍טישתיו", ["ע‍טישתיו"]],
  ];
  for (const [text, expected] of cases) {
    const result = segmentWordText(text, P.hebrew, { readingPolicy: "qere-v1" });
    assert.equal(result.status, "complete");
    assert.equal(result.word_occurrences, expected.length);
    assert.deepEqual(result.tokens.map((token) => token.surface), expected);
    for (const token of result.tokens) assert.equal(text.slice(token.start, token.end), token.surface);
  }
  for (const unsupported of ["ה‍ לא", "ה‍ֽ לא", "ה‍֝ לא", "ה‍ֽ֝ לא", "‍הלא", "הלא‍"]) {
    assert.equal(segmentWordText(unsupported, P.hebrew, { readingPolicy: "qere-v1" }).status,
      "unavailable", `Unattached joiner/mark must not be ignored: ${unsupported}`);
  }
});
