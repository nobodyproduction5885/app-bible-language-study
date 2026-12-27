// #162 Phase B: exact orthographic surface forms, bound to ONE packaged book.
// Pure DOM-free index; source-native references are never mapped to Reader
// or interlinear/Strong's identity by number, spelling or transliteration.
import { COUNTING_PROFILES, segmentWordText } from "./word-statistics.js";

export const WORD_FREQUENCY_SCHEMA = "bibleapp:word-frequency-book:v1";
export const WORD_FREQUENCY_PROFILE = "surface-exact-v1";
const PACK_SHA = /^sha256:[a-f0-9]{64}$/;
const BOOK_ID = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const REF = /^(?:0|[1-9][0-9]*)$/;
const acceptedProfiles = new Set(Object.values(COUNTING_PROFILES));
const internals = new WeakMap();
const byReference = (a, b) => Number(a) - Number(b);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;

function validReference(ref) {
  return REF.test(ref) && Number.isSafeInteger(Number(ref));
}

function unavailable(reason) {
  return Object.freeze({
    status: "unavailable", reason, word_occurrences: null,
    counted_word_occurrences: 0, unavailable_records: 0, requested_records: 0,
  });
}

function validSource(source, book, bookId) {
  return source?.status === "available" &&
    source.book_id === bookId && BOOK_ID.test(bookId || "") &&
    typeof source.id === "string" && BOOK_ID.test(source.id) &&
    PACK_SHA.test(source.source_revision || "") &&
    acceptedProfiles.has(source.counting_profile) &&
    (source.counting_profile !== COUNTING_PROFILES.hebrew || source.reading_policy === "qere-v1") &&
    book?.book?.id === bookId &&
    (!book.translation || book.translation.id === source.id) &&
    book.chapters && typeof book.chapters === "object" && !Array.isArray(book.chapters);
}

/** No writes, network access, Unicode folding, verse inference or source copying. */
export function compileWordFrequency({ source, book, bookId } = {}) {
  if (!validSource(source, book, bookId)) return unavailable("invalid_source_or_book_identity");
  const rows = [];
  const chapters = Object.keys(book.chapters);
  if (!chapters.length || !chapters.every(validReference)) return unavailable("invalid_chapter_records");
  for (const chapter of chapters.sort(byReference)) {
    const verses = book.chapters[chapter];
    if (!verses || typeof verses !== "object" || Array.isArray(verses)) {
      return unavailable("invalid_verse_records");
    }
    const refs = Object.keys(verses);
    if (!refs.length || !refs.every(validReference)) return unavailable("invalid_verse_references");
    for (const verse of refs.sort(byReference)) {
      const text = verses[verse];
      if (typeof text !== "string") return unavailable("nontext_source_record");
      const segmented = segmentWordText(text, source.counting_profile, {
        editionId: source.id, sourceVerse: verse, readingPolicy: source.reading_policy,
      });
      rows.push({
        chapter, verse, status: segmented.status,
        tokens: segmented.status === "complete" ? segmented.tokens : [],
      });
    }
  }
  const known = rows.filter((row) => row.status === "complete");
  const total = known.reduce((sum, row) => sum + row.tokens.length, 0);
  const unavailableRecords = rows.length - known.length;
  const index = Object.freeze({
    schema: WORD_FREQUENCY_SCHEMA,
    normalization_profile: WORD_FREQUENCY_PROFILE,
    metric: "orthographic_word_occurrences",
    source: Object.freeze({
      edition_id: source.id, source_revision: source.source_revision,
      counting_profile: source.counting_profile, reading_policy: source.reading_policy,
      witness_id: source.witness_id || null,
      reference_system: source.reference_system || null,
      representation: source.representation || null,
    }),
    book_id: bookId,
    status: unavailableRecords ? "partial" : "complete",
    word_occurrences: unavailableRecords ? null : total,
    counted_word_occurrences: total,
    requested_records: rows.length,
    unavailable_records: unavailableRecords,
  });
  internals.set(index, rows);
  return index;
}

function scopedRows(index, scope = { type: "book" }) {
  const rows = internals.get(index);
  if (!rows) return { error: "uncompiled_frequency_index" };
  if (scope?.type === "book") return { rows };
  if (scope?.type !== "chapter" && scope?.type !== "verse") {
    return { error: "unsupported_source_scope" };
  }
  const chapter = String(scope.chapter ?? "");
  if (!validReference(chapter)) return { error: "invalid_source_chapter" };
  const chapters = rows.filter((row) => row.chapter === chapter);
  if (!chapters.length) return { error: "missing_source_chapter" };
  if (scope.type === "chapter") return { rows: chapters };
  const verse = String(scope.verse ?? "");
  if (!validReference(verse)) return { error: "invalid_source_verse" };
  const one = chapters.filter((row) => row.verse === verse);
  return one.length ? { rows: one } : { error: "missing_source_verse" };
}

function coverage(rows) {
  const unavailableRecords = rows.filter((row) => row.status !== "complete").length;
  const counted = rows.reduce((sum, row) => sum + row.tokens.length, 0);
  return {
    status: unavailableRecords ? (unavailableRecords < rows.length ? "partial" : "unavailable") : "complete",
    word_occurrences: unavailableRecords ? null : counted,
    counted_word_occurrences: counted,
    requested_records: rows.length,
    unavailable_records: unavailableRecords,
  };
}

function frequencyEntries(rows) {
  const counts = new Map();
  for (const row of rows) for (const token of row.tokens) {
    counts.set(token.surface, (counts.get(token.surface) || 0) + 1);
  }
  return counts;
}

function response(index, scope, rows) {
  return {
    schema: WORD_FREQUENCY_SCHEMA,
    edition_id: index.source.edition_id,
    source_revision: index.source.source_revision,
    reference_system: index.source.reference_system,
    counting_profile: index.source.counting_profile,
    normalization_profile: WORD_FREQUENCY_PROFILE,
    book_id: index.book_id,
    scope: Object.freeze({ ...scope }),
    ...coverage(rows),
  };
}

/** Rank observed EXACT source forms by repeated occurrences, never by lemma. */
export function rankWordForms(index, { scope = { type: "book" }, limit = 15 } = {}) {
  const selected = scopedRows(index, scope);
  if (selected.error) return unavailable(selected.error);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) {
    return unavailable("invalid_result_limit");
  }
  const counted = frequencyEntries(selected.rows);
  const ranked = [...counted].sort((a, b) => b[1] - a[1] || compare(a[0], b[0]))
    .slice(0, limit).map(([surface, known_occurrences]) =>
      Object.freeze({ surface, known_occurrences }));
  const status = coverage(selected.rows);
  return Object.freeze({
    ...response(index, scope, selected.rows),
    unique_surface_forms: status.status === "complete" ? counted.size : null,
    counted_unique_surface_forms: counted.size,
    forms: Object.freeze(ranked),
  });
}

/** Exact matches and bounded source-native locators for one stored book. */
export function findWordOccurrences(index, {
  surface, scope = { type: "book" }, limit = 30, offset = 0,
} = {}) {
  const selected = scopedRows(index, scope);
  if (selected.error) return unavailable(selected.error);
  if (typeof surface !== "string" || !surface || surface.length > 128 ||
      surface.trim() !== surface) return unavailable("invalid_surface_form");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isSafeInteger(offset) || offset < 0) return unavailable("invalid_result_window");
  const occurrences = [];
  for (const row of selected.rows) {
    for (const token of row.tokens) {
      if (token.surface !== surface) continue;
      occurrences.push(Object.freeze({
        book_id: index.book_id, chapter: row.chapter, verse: row.verse,
        start: token.start, end: token.end, surface: token.surface,
      }));
    }
  }
  const status = coverage(selected.rows);
  const known = occurrences.length;
  return Object.freeze({
    ...response(index, scope, selected.rows),
    queried_surface: surface,
    matched_occurrences: status.status === "complete" ? known : null,
    counted_matching_occurrences: known,
    occurrence_offset: offset,
    returned_occurrences: Object.freeze(occurrences.slice(offset, offset + limit)),
    more_results: offset + limit < known,
  });
}

/**
 * Exact-form ledger for ONE already-compiled book, intended for an offline
 * cross-book derivative. Includes no Scripture text or verse-level postings.
 * Callers must not treat a partial status as a complete book total.
 */
export function summarizeWordFrequencyBook(index) {
  const rows = internals.get(index);
  if (!rows) return unavailable("uncompiled_frequency_index");
  const count = coverage(rows);
  const forms = [...frequencyEntries(rows)].sort((a, b) => compare(a[0], b[0]))
    .map(([surface, occurrences]) => Object.freeze([surface, occurrences]));
  return Object.freeze({
    schema: "bibleapp:word-frequency-book-summary:v1",
    source: index.source,
    book_id: index.book_id,
    normalization_profile: WORD_FREQUENCY_PROFILE,
    ...count,
    forms: Object.freeze(forms),
  });
}
