#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { readFile } from "node:fs/promises";
import { COUNTING_PROFILES } from "../app/src/word-statistics.js";
import { countStudyWordBook } from "../app/src/word-statistics-study.js";
import {
  WORD_FREQUENCY_SCHEMA, WORD_FREQUENCY_PROFILE,
  compileWordFrequency, rankWordForms, findWordOccurrences,
} from "../app/src/word-statistics-frequency.js";

const H = "sha256:" + "a".repeat(64);
function source(id = "bsb", bookId = "john") {
  const hebrew = id === "wlc" || id === "wlco";
  const greek = id === "nestle" || id === "tr94";
  return {
    id, book_id: bookId, status: "available", source_revision: H,
    counting_profile: hebrew ? COUNTING_PROFILES.hebrew
      : greek ? COUNTING_PROFILES.greek : COUNTING_PROFILES.english,
    reading_policy: hebrew ? "qere-v1" : null,
    witness_id: hebrew ? "openbible:wlc" : greek ? "source:" + id : null,
    reference_system: greek || hebrew ? "source:" + id + ":keys"
      : "packaged:" + id + ":verse-keys",
    representation: hebrew ? "pointed" : greek ? "source-text" : "translation",
  };
}
function book(id, chapters, edition = "bsb") {
  return { book: { id }, translation: { id: edition }, chapters };
}
const text = book("john", {
  "1": { "1": "Word word Word. Word.", "2": "Word is Word." },
  "2": { "1": "word word." },
});
const compile = (src = source(), data = text) =>
  compileWordFrequency({ source: src, book: data, bookId: src.book_id });

test("frequency profile and book metadata are immutable, tied to exact edition", () => {
  const index = compile();
  assert.equal(index.schema, WORD_FREQUENCY_SCHEMA);
  assert.equal(index.normalization_profile, WORD_FREQUENCY_PROFILE);
  assert.equal(index.source.edition_id, "bsb");
  assert.equal(index.source.source_revision, H);
  assert.equal(index.source.reference_system, "packaged:bsb:verse-keys");
  assert.equal(index.word_occurrences, 9);
  assert.equal(index.status, "complete");
  assert.equal(index.requested_records, 3);
  assert.throws(() => { index.source.source_revision = "changed"; }, TypeError);
});

test("surface-form frequencies are repeated token counts, not unique or casefolded", () => {
  const index = compile();
  const ranking = rankWordForms(index, { limit: 50 });
  assert.deepEqual(ranking.forms.map(({ surface, known_occurrences }) => [surface, known_occurrences]),
    [["Word", 5], ["word", 3], ["is", 1]]);
  assert.equal(ranking.unique_surface_forms, 3);
  assert.equal(ranking.word_occurrences, 9);
  assert.equal(ranking.forms.reduce((sum, entry) => sum + entry.known_occurrences, 0), 9);
  assert.equal(findWordOccurrences(index, { surface: "WORD" }).matched_occurrences, 0);
  assert.equal(findWordOccurrences(index, { surface: "Word" }).matched_occurrences, 5);
  assert.equal(findWordOccurrences(index, { surface: "word" }).matched_occurrences, 3);
});

test("verse/chapter/book filters retain exact source reference and UTF-16 offsets", () => {
  const index = compile();
  const inVerse = findWordOccurrences(index, {
    surface: "Word", scope: { type: "verse", chapter: "1", verse: "1" },
  });
  assert.equal(inVerse.matched_occurrences, 3);
  assert.equal(inVerse.word_occurrences, 4);
  assert.equal(inVerse.requested_records, 1);
  for (const match of inVerse.returned_occurrences) {
    assert.equal(match.book_id, "john");
    assert.equal(match.chapter, "1");
    assert.equal(match.verse, "1");
    assert.equal(text.chapters[match.chapter][match.verse].slice(match.start, match.end), match.surface);
  }
  const chapter = findWordOccurrences(index, {
    surface: "Word", scope: { type: "chapter", chapter: "1" },
  });
  assert.equal(chapter.matched_occurrences, 5);
  assert.equal(chapter.word_occurrences, 7);
  const next = findWordOccurrences(index, {
    surface: "Word", scope: { type: "chapter", chapter: "2" },
  });
  assert.equal(next.matched_occurrences, 0);
  assert.equal(next.word_occurrences, 2);
});

test("bounded windows preserve deterministic order and distinguish missing ranges", () => {
  const index = compile();
  const first = findWordOccurrences(index, { surface: "Word", limit: 2 });
  const next = findWordOccurrences(index, { surface: "Word", limit: 2, offset: 2 });
  const last = findWordOccurrences(index, { surface: "Word", limit: 2, offset: 4 });
  assert.equal(first.more_results, true);
  assert.equal(next.more_results, true);
  assert.equal(last.more_results, false);
  assert.deepEqual([...first.returned_occurrences, ...next.returned_occurrences,
    ...last.returned_occurrences].map((x) => x.start), [0, 10, 16, 0, 8]);
  assert.equal(findWordOccurrences(index, {
    surface: "Word", scope: { type: "chapter", chapter: "5" },
  }).reason, "missing_source_chapter");
  assert.equal(findWordOccurrences(index, {
    surface: "Word", scope: { type: "verse", chapter: "1", verse: "3" },
  }).reason, "missing_source_verse");
  assert.equal(findWordOccurrences(index, {
    surface: "Word", scope: { type: "passage", chapter: "1", verse: "1" },
  }).reason, "unsupported_source_scope");
});

test("invalid windows, unsafe forms and forged index never produce count claims", () => {
  const index = compile();
  assert.equal(rankWordForms({}, {}).status, "unavailable");
  assert.equal(findWordOccurrences(index, { surface: " Word" }).status, "unavailable");
  assert.equal(findWordOccurrences(index, { surface: "" }).status, "unavailable");
  assert.equal(findWordOccurrences(index, { surface: "Word", offset: -1 }).reason,
    "invalid_result_window");
  assert.equal(findWordOccurrences(index, { surface: "Word", limit: 51 }).status,
    "unavailable");
  assert.equal(rankWordForms(index, { limit: 51 }).status, "unavailable");
  assert.equal(findWordOccurrences(index, { surface: "Word",
    scope: { type: "verse", chapter: "01", verse: "1" } }).status, "unavailable");
});

test("malformed source, wrong edition, unreviewed Hebrew policy fail closed", () => {
  assert.equal(compile({ ...source(), source_revision: "missing" }).status, "unavailable");
  assert.equal(compile(source("kjv")).status, "unavailable");
  assert.equal(compile(source("bsb", "genesis")).status, "unavailable");
  assert.equal(compile(source(), book("john", { "01": { "1": "Word." } })).reason,
    "invalid_chapter_records");
  assert.equal(compile(source(), book("john", { "1": { "01": "Word." } })).reason,
    "invalid_verse_references");
  assert.equal(compile(source(), book("john", { "1": { "1": 7 } })).reason,
    "nontext_source_record");
  assert.equal(compile(source("wlc", "genesis")).status, "unavailable");
  const h = source("wlc", "genesis");
  assert.equal(compile({ ...h, reading_policy: null }, book("genesis", { "1": { "1": "אֵת׃" } }, "wlc")).status,
    "unavailable");
});

test("partial coverage withholds complete book/ranked/matched figures", () => {
  const src = source();
  const invalid = book("john", { "1": { "1": "Word Word.", "2": "go1d" } });
  const index = compile(src, invalid);
  assert.equal(index.status, "partial");
  assert.equal(index.unavailable_records, 1);
  assert.equal(index.word_occurrences, null);
  const rank = rankWordForms(index);
  assert.equal(rank.status, "partial");
  assert.equal(rank.unique_surface_forms, null);
  assert.equal(rank.counted_unique_surface_forms, 1);
  assert.equal(rank.forms[0].known_occurrences, 2);
  const freq = findWordOccurrences(index, { surface: "Word" });
  assert.equal(freq.matched_occurrences, null);
  assert.equal(freq.counted_matching_occurrences, 2);
  assert.equal(freq.unavailable_records, 1);
  assert.equal(freq.returned_occurrences.length, 2);
  assert.equal(findWordOccurrences(index, {
    surface: "Word", scope: { type: "verse", chapter: "1", verse: "1" },
  }).matched_occurrences, 2);
  assert.equal(findWordOccurrences(index, {
    surface: "Word", scope: { type: "verse", chapter: "1", verse: "2" },
  }).status, "unavailable");
});

test("separate Greek accents and pointed Hebrew qere are exact surfaces, not lemmas", () => {
  const greek = compile(source("nestle"), book("john", {
    "1": { "1": "λόγος Λόγος λόγος" },
  }, "nestle"));
  assert.equal(findWordOccurrences(greek, { surface: "λόγος" }).matched_occurrences, 2);
  assert.equal(findWordOccurrences(greek, { surface: "Λόγος" }).matched_occurrences, 1);
  assert.equal(findWordOccurrences(greek, { surface: "λογος" }).matched_occurrences, 0);
  const hsrc = source("wlc", "genesis");
  const hebrew = compile(hsrc, book("genesis", {
    "1": { "1": "[בְּגָד כ] (בָּ֣א ק) וּבָ֔א׃" },
  }, "wlc"));
  assert.equal(hebrew.word_occurrences, 2);
  assert.equal(findWordOccurrences(hebrew, { surface: "בְּגָד" }).matched_occurrences, 0);
  assert.equal(findWordOccurrences(hebrew, { surface: "בָּ֣א" }).matched_occurrences, 1);
  assert.equal(rankWordForms(hebrew).unique_surface_forms, 2);
});

test("actual packaged fixtures reconcile frequency to accepted word-count provider", async () => {
  const read = async (id, bookId) => JSON.parse(await readFile(
    new URL("../app/data/verses/" + id + "/" + bookId + ".json", import.meta.url), "utf8"));
  for (const [id, bookId] of [["bsb", "john"], ["nestle", "john"], ["wlc", "genesis"]]) {
    const src = source(id, bookId);
    const file = await read(id, bookId);
    const index = compile(src, file);
    const counts = countStudyWordBook({
      source: src, book: file, bookId, chapter: "1", verse: "1",
    });
    assert.equal(index.status, counts.book.status, id + ": coverage differs");
    assert.equal(index.word_occurrences, counts.book.word_occurrences, id + ": count differs");
    assert.equal(index.unavailable_records, counts.book.unavailable_records,
      id + ": excluded source records differ");
    const first = findWordOccurrences(index, { surface:
      id === "bsb" ? "Word" : id === "nestle" ? "Λόγος" : "בְּרֵאשִׁ֖ית",
      scope: { type: "verse", chapter: "1", verse: "1" },
    });
    assert.equal(first.matched_occurrences, id === "wlc" ? 1 : 3);
    for (const ref of first.returned_occurrences) {
      assert.equal(file.chapters[ref.chapter][ref.verse].slice(ref.start, ref.end), ref.surface);
    }
  }
});

test("Study frequency explorer stays opt-in, source-native, and navigates only English", async () => {
  const [view, explorer, styles] = await Promise.all([
    readFile(new URL("../app/src/views/word-statistics-study-view.js", import.meta.url), "utf8"),
    readFile(new URL("../app/src/views/word-frequency-study-view.js", import.meta.url), "utf8"),
    readFile(new URL("../app/styles-study.css", import.meta.url), "utf8"),
  ]);
  assert.match(view, /createWordFrequencyExplorer/);
  assert.match(explorer, /details\.addEventListener\("toggle"/);
  assert.match(explorer, /source\.witness_id === null/);
  assert.match(explorer, /stillCurrent\(\)/);
  assert.match(explorer, /source-native/);
  assert.match(styles, /\.word-frequency-disclosure/);
  assert.doesNotMatch(explorer, /localStorage\.|indexedDB\.|innerHTML|setVerseDraft/);
});
