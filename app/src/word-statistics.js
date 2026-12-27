import { prepareSourceCountingText, SOURCE_WORD_POLICY_VERSION } from "./word-statistics-source-text.js";

// Read-only orthographic statistics. No Scripture, interlinear, storage or DOM mutation.
export const WORD_STATISTICS_SCHEMA = "bibleapp:word-statistics:v2";
export const COUNTING_PROFILES = Object.freeze({
  english: "orthographic-english-v2",
  hebrew: "orthographic-hebrew-script-v3",
  greek: "orthographic-greek-v2",
});

// Fixed character tables, not locale/ICU word breaking. Exact source strings survive.
const LATIN = String.raw`A-Za-z\u00c0-\u00d6\u00d8-\u00f6\u00f8-\u024f\u1e00-\u1eff`;
const GREEK = String.raw`\u0370-\u0373\u0376-\u0377\u037b-\u037d\u037f\u0386\u0388-\u038a\u038c\u038e-\u03a1\u03a3-\u03e1\u03f0-\u03f5\u03f7-\u03ff\u1f00-\u1f15\u1f18-\u1f1d\u1f20-\u1f45\u1f48-\u1f4d\u1f50-\u1f57\u1f59\u1f5b\u1f5d\u1f5f-\u1f7d\u1f80-\u1fb4\u1fb6-\u1fbc\u1fc2-\u1fc4\u1fc6-\u1fcc\u1fd0-\u1fd3\u1fd6-\u1fdb\u1fe0-\u1fec\u1ff2-\u1ff4\u1ff6-\u1ffc`;
const HEBREW = String.raw`\u05d0-\u05ea`;
const MARKS = String.raw`\u0300-\u036f`;
const HEBREW_MARKS = String.raw`\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c5\u05c7`;
const word = (letters, marks) => `(?:[${letters}][${marks}]*)+`;
const ENGLISH_WORD = word(LATIN, MARKS);
const PATTERNS = new Map([
  [COUNTING_PROFILES.english, `${ENGLISH_WORD}(?:['’]${ENGLISH_WORD})*`],
  // Joined Hebrew letters: pointed WLC has ZWJ+meteg+optional accent;
  // consonantal WLCO retains ZWJ alone. No join across spaces/nonletters.
  [COUNTING_PROFILES.hebrew, `(?:[${HEBREW}][${HEBREW_MARKS}]*(?:\\u200d(?:\\u05bd)?[${HEBREW_MARKS}]*(?=[${HEBREW}]))?)+`],
  [COUNTING_PROFILES.greek, `${word(GREEK, MARKS)}['’ʼ᾽᾿]?`],
]);
const WHITE = /^[\t\n\r\u0020\u00a0\u1680\u2000-\u200a\u2028\u2029\u202f\u205f\u3000]$/u;
const PUNCTUATION = /^[!"#$%'()*+,\-./:;=?@[\]\\^_`{|}~¡«·»¿;·־׀׃׳״\u2010-\u2027\u2030-\u205e]$/u;
const HASH = /^sha256:[a-f0-9]{64}$/;
const ID = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const REF = /^(?:0|[1-9][0-9]*)$/;
const compiled = new WeakSet();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const freeze = (value) => {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freeze);
    Object.freeze(value);
  }
  return value;
};
function requireValue(condition, message) {
  if (!condition) throw new TypeError(message);
}
function referenceKeys(value, label) {
  requireValue(isObject(value), `${label}: expected an object`);
  const keys = Object.keys(value);
  requireValue(keys.every((key) => REF.test(key) && Number.isSafeInteger(Number(key))), `${label}: invalid source reference`);
  return keys.sort((a, b) => Number(a) - Number(b));
}

export function segmentWordText(text, countingProfile, options = {}) {
  requireValue(PATTERNS.has(countingProfile), "Unsupported counting profile");
  if (typeof text !== "string" || !text.trim()) {
    return freeze({ status: "unavailable", word_occurrences: null, tokens: [], excluded_markers: 0,
      diagnostics: [{ code: "missing_or_empty_text" }] });
  }
  const projection = prepareSourceCountingText(text, countingProfile, options);
  const countingText = projection.countingText;
  const diagnostics = [];
  const tokens = [];
  const consumed = new Uint8Array(countingText.length);
  let excludedMarkers = 0;
  let excludedNumeralGroups = 0;
  const hebrew = countingProfile === COUNTING_PROFILES.hebrew;
  const greek = countingProfile === COUNTING_PROFILES.greek;
  for (const match of countingText.matchAll(new RegExp(PATTERNS.get(countingProfile), "gu"))) {
    const surface = text.slice(match.index, match.index + match[0].length);
    const start = match.index;
    const end = start + surface.length;
    consumed.fill(1, start, end);
    if (greek && countingText[end] === "ʹ") {
      // Greek numeral keraia is a source-written number marker, not a lemma.
      consumed[end] = 1;
      excludedNumeralGroups += 1;
      continue;
    }
    if (hebrew && (surface === "פ" || surface === "ס")) {
      const before = countingText[start - 1] || "";
      const after = countingText[end] || "";
      const leftBoundary = !before || WHITE.test(before) || "׃׀".includes(before);
      const rightBoundary = !after || WHITE.test(after) || "׃׀".includes(after);
      if (leftBoundary && rightBoundary) {
        excludedMarkers += 1;
        continue;
      }
      diagnostics.push({ code: "ambiguous_hebrew_section_marker", offset: start });
    }
    if (/[0-9]/.test(countingText[start - 1] || "") || /[0-9]/.test(countingText[end] || "")) {
      diagnostics.push({ code: "mixed_alphanumeric_unit", offset: start });
    }
    tokens.push({ surface, start, end });
  }
  for (let offset = 0; offset < countingText.length;) {
    const char = String.fromCodePoint(countingText.codePointAt(offset));
    if (!consumed[offset]) {
      if ("<>&".includes(char)) {
        diagnostics.push({ code: "markup_or_entity", offset });
      } else if (hebrew && char === "" &&
          (!countingText[offset - 1] || WHITE.test(countingText[offset - 1])) &&
          (!countingText[offset + 1] || WHITE.test(countingText[offset + 1]))) {
        // Source's old Ezra SIL U+F300 represents inverted nun, not a word.
        excludedMarkers += 1;
      } else if ((hebrew && /[\[\]{}()]/u.test(char)) || (greek && /[{}]/u.test(char))) {
        diagnostics.push({ code: "unreviewed_editorial_delimiter", offset });
      } else if (!WHITE.test(char) && !PUNCTUATION.test(char) && !/^[0-9]$/.test(char)) {
        diagnostics.push({ code: "unsupported_character", offset, code_point: `U+${char.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")}` });
      }
    }
    offset += char.length;
  }
  diagnostics.sort((a, b) => (a.offset ?? -1) - (b.offset ?? -1) || compare(a.code, b.code));
  const sourceAnnotations = {
    excluded_ketiv: projection.excluded_ketiv_annotations,
    included_qere: projection.included_qere_annotations,
    excluded_verse_labels: projection.excluded_inline_verse_labels,
    excluded_numeric_groups: excludedNumeralGroups,
    editorial_bracket_signs: greek ? (text.match(/[\[\]]/gu) || []).length : 0,
  };
  return freeze({ status: diagnostics.length ? "unavailable" : "complete",
    word_occurrences: diagnostics.length ? null : tokens.length, tokens,
    excluded_markers: excludedMarkers, source_annotations: sourceAnnotations, diagnostics });
}

function summarize(rows, additionalIssues = []) {
  const covered = rows.filter((row) => row.status === "complete");
  const count = covered.reduce((sum, row) => sum + row.word_occurrences, 0);
  const all = rows.length > 0 && covered.length === rows.length && additionalIssues.length === 0;
  return {
    status: all ? "complete" : covered.length ? "partial" : "unavailable",
    word_occurrences: all ? count : null,
    counted_word_occurrences: count,
    requested_records: rows.length,
    counted_records: covered.length,
    unavailable_records: rows.length - covered.length,
    annotated_records: rows.filter((row) => Object.values(row.source_annotations || {}).some((n) => n > 0)).length,
    coverage_issues: additionalIssues,
  };
}

/** Caller supplies exact book bytes' hashes; this pure function does not authenticate them. */
export function compileWordStatistics({ source, books, expectedBooks, expectedVerseRecords, expectedChapterRecords = null }) {
  requireValue(isObject(source) && ID.test(source.edition_id || ""), "Invalid edition identity");
  for (const field of ["source_id", "name", "reference_system", "language_scope", "rights_reference"]) {
    requireValue(typeof source[field] === "string" && source[field].trim(), `Missing source ${field}`);
  }
  requireValue(HASH.test(source.source_revision || ""), "Invalid source revision");
  requireValue(PATTERNS.has(source.counting_profile), "Unsupported source profile");
  requireValue(source.counting_profile !== COUNTING_PROFILES.hebrew || source.reading_policy === "qere-v1",
    "A Hebrew-script edition requires explicit qere reading policy");
  requireValue(Array.isArray(expectedBooks) && expectedBooks.length > 0 && new Set(expectedBooks).size === expectedBooks.length && expectedBooks.every((id) => ID.test(id)), "Invalid expected books");
  requireValue(Number.isSafeInteger(expectedVerseRecords) && expectedVerseRecords > 0, "Invalid expected verse coverage");
  requireValue(expectedChapterRecords === null || (Number.isSafeInteger(expectedChapterRecords) && expectedChapterRecords > 0), "Invalid expected chapter coverage");
  requireValue(Array.isArray(books), "Invalid books");
  const byId = new Map();
  for (const input of books) {
    const id = input?.data?.book?.id;
    requireValue(expectedBooks.includes(id) && !byId.has(id), "Unexpected or duplicate book");
    requireValue(HASH.test(input.sha256 || ""), "Missing exact book digest");
    requireValue(["old", "new"].includes(input.testament), "Invalid book testament");
    const chapters = [];
    for (const chapter of referenceKeys(input.data.chapters, `book ${id}`)) {
      const verses = [];
      for (const verse of referenceKeys(input.data.chapters[chapter], `${id}:${chapter}`)) {
        const text = input.data.chapters[chapter][verse];
        requireValue(typeof text === "string", `${id}:${chapter}:${verse}: non-text verse`);
        const segmented = segmentWordText(text, source.counting_profile, {
          readingPolicy: source.reading_policy,
          editionId: source.edition_id,
          sourceVerse: verse,
        });
        verses.push({ verse, status: segmented.status, word_occurrences: segmented.word_occurrences,
          excluded_markers: segmented.excluded_markers, source_annotations: segmented.source_annotations,
          diagnostics: segmented.diagnostics });
      }
      chapters.push({ chapter, ...summarize(verses), verses });
    }
    const verses = chapters.flatMap((chapter) => chapter.verses);
    byId.set(id, { book_id: id, testament: input.testament, sha256: input.sha256,
      ...summarize(verses, chapters.some((chapter) => !chapter.verses.length) ? ["empty_chapter"] : []), chapters });
  }
  const orderedBooks = expectedBooks.filter((id) => byId.has(id)).map((id) => byId.get(id));
  const rows = orderedBooks.flatMap((book) => book.chapters.flatMap((chapter) => chapter.verses));
  const chapterCount = orderedBooks.reduce((sum, book) => sum + book.chapters.length, 0);
  const issues = [];
  if (orderedBooks.length !== expectedBooks.length) issues.push("missing_books");
  if (rows.length !== expectedVerseRecords) issues.push("verse_inventory_mismatch");
  if (expectedChapterRecords !== null && chapterCount !== expectedChapterRecords) issues.push("chapter_inventory_mismatch");
  if (orderedBooks.some((book) => !book.chapters.length || book.coverage_issues.length)) issues.push("empty_source_scope");
  const result = freeze({ schema: WORD_STATISTICS_SCHEMA, source: structuredClone(source),
    metric: "orthographic_word_occurrences", normalization_profile: "exact-source-string-v1",
    text_policy_version: SOURCE_WORD_POLICY_VERSION,
    coverage_basis: "packaged_source_native_records", ...summarize(rows, issues),
    expected_books: [...expectedBooks], expected_verse_records: expectedVerseRecords,
    actual_chapter_records: chapterCount, books: orderedBooks });
  compiled.add(result);
  return result;
}

/** No canonical/source reference joins. A range means explicit integer source keys. */
export function getWordStatistics(statistics, { editionId, sourceRevision, scope } = {}) {
  const unavailable = (reason) => freeze({ status: "unavailable", word_occurrences: null,
    counted_word_occurrences: 0, reason });
  if (!compiled.has(statistics)) return unavailable("uncompiled_statistics");
  if (editionId !== statistics.source.edition_id) return unavailable("edition_mismatch");
  if (sourceRevision !== statistics.source.source_revision) return unavailable("source_revision_mismatch");
  const source = statistics.source;
  const respond = (summary, extra = {}) => freeze({ schema: statistics.schema, source,
    metric: statistics.metric, normalization_profile: statistics.normalization_profile,
    coverage_basis: statistics.coverage_basis, text_policy_version: statistics.text_policy_version,
    scope: structuredClone(scope), ...summary, ...extra });
  if (scope?.type === "corpus") {
    const { books, source: ignoredSource, ...summary } = statistics;
    return respond(summary);
  }
  if (scope?.type === "testament" && ["old", "new"].includes(scope.testament)) {
    const selected = statistics.books.filter((book) => book.testament === scope.testament);
    const rows = selected.flatMap((book) => book.chapters.flatMap((chapter) => chapter.verses));
    // The whole edition inventory must match before subset completeness is asserted.
    return respond(summarize(rows, [...statistics.coverage_issues]));
  }
  const book = statistics.books.find((candidate) => candidate.book_id === scope?.bookId);
  if (!book) return unavailable("book_unavailable");
  if (scope.type === "book") {
    return respond(summarize(book.chapters.flatMap((chapter) => chapter.verses), book.coverage_issues));
  }
  if (!["chapter", "verse", "range"].includes(scope.type)) return unavailable("unsupported_scope");
  const chapter = book.chapters.find((candidate) => candidate.chapter === String(scope.chapter));
  if (!chapter) return unavailable("chapter_unavailable");
  if (scope.type === "chapter") return respond(summarize(chapter.verses));
  const first = scope.type === "verse" ? scope.verse : scope.firstVerse;
  const last = scope.type === "verse" ? scope.verse : scope.lastVerse;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first < 0 || last < first || last - first > 1000) return unavailable("invalid_source_range");
  const byVerse = new Map(chapter.verses.map((row) => [row.verse, row]));
  const rows = [];
  const missing = [];
  for (let verse = first; verse <= last; verse += 1) {
    const row = byVerse.get(String(verse));
    if (row) rows.push(row);
    else {
      missing.push(String(verse));
      rows.push({ status: "unavailable", word_occurrences: null });
    }
  }
  return respond(summarize(rows), { missing_source_references: missing });
}
