// Compact, exact surface-form corpus frequency across one edition's books.
// No Scripture copy, source-to-English joins, lemma claims or user storage.
import { COUNTING_PROFILES } from "./word-statistics.js";
import { WORD_FREQUENCY_PROFILE } from "./word-statistics-frequency.js";

export const CORPUS_FREQUENCY_SCHEMA = "bibleapp:word-frequency-corpus:v1";
export const CORPUS_FREQUENCY_MANIFEST_SCHEMA = "bibleapp:word-frequency-corpus-manifest:v1";
const SHA = /^sha256:[0-9a-f]{64}$/;
const ID = /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/;
const PROFILES = new Set(Object.values(COUNTING_PROFILES));
const validated = new WeakMap();
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const countInt = (x) => Number.isSafeInteger(x) && x >= 0;
function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}
function invalid(reason) {
  return Object.freeze({ status: "unavailable", reason, word_occurrences: null });
}
function sourceMatches(a, b) {
  return a && b &&
    a.edition_id === b.edition_id &&
    a.source_revision === b.source_revision &&
    a.counting_profile === b.counting_profile &&
    (a.reading_policy ?? null) === (b.reading_policy ?? null) &&
    (a.witness_id ?? null) === (b.witness_id ?? null) &&
    a.reference_system === b.reference_system &&
    a.representation === b.representation;
}
function coverage(requested, unavailable, count) {
  const status = unavailable === 0 ? "complete" :
    unavailable === requested ? "unavailable" : "partial";
  return {
    status, word_occurrences: status === "complete" ? count : null,
    counted_word_occurrences: count, requested_records: requested,
    unavailable_records: unavailable,
  };
}

/**
 * Assemble a compact per-edition derivative from the accepted book segmenter.
 * Source definition and expected books come from the verified counting audit.
 * This is pure; caller performs input-byte verification before invoking it.
 */
export function assembleCorpusFrequency({ source, bookSummaries, expectedBooks, inputIdentity }) {
  requireValue(source && ID.test(source.edition_id || "") &&
    SHA.test(source.source_revision || "") &&
    PROFILES.has(source.counting_profile) &&
    typeof source.reference_system === "string" && source.reference_system &&
    typeof source.representation === "string" && source.representation &&
    (source.counting_profile !== COUNTING_PROFILES.hebrew || source.reading_policy === "qere-v1"),
  "Missing/invalid edition authority");
  requireValue(SHA.test(inputIdentity || ""), "Missing verified input digest");
  requireValue(Array.isArray(expectedBooks) && expectedBooks.length &&
    expectedBooks.every((id) => ID.test(id)) &&
    new Set(expectedBooks).size === expectedBooks.length, "Invalid expected book list");
  requireValue(Array.isArray(bookSummaries) && bookSummaries.length === expectedBooks.length,
    "Incomplete book summary inventory");
  const byBook = new Map();
  for (const row of bookSummaries) {
    requireValue(row?.schema === "bibleapp:word-frequency-book-summary:v1" &&
      row.normalization_profile === WORD_FREQUENCY_PROFILE &&
      expectedBooks.includes(row.book_id) && !byBook.has(row.book_id) &&
      sourceMatches(row.source, source), "Book summary identity mismatch");
    requireValue(Array.isArray(row.forms) && countInt(row.counted_word_occurrences) &&
      countInt(row.requested_records) && row.requested_records > 0 &&
      countInt(row.unavailable_records) && row.unavailable_records <= row.requested_records,
      "Invalid book summary coverage");
    const expected = coverage(row.requested_records, row.unavailable_records, row.counted_word_occurrences);
    requireValue(expected.status === row.status && expected.word_occurrences === row.word_occurrences,
      "Book status/counts do not reconcile");
    let total = 0;
    let previous = null;
    for (const form of row.forms) {
      requireValue(Array.isArray(form) && form.length === 2 &&
        typeof form[0] === "string" && form[0].length > 0 &&
        form[0].length <= 128 && form[0].trim() === form[0] &&
        (previous === null || compare(previous, form[0]) < 0) &&
        Number.isSafeInteger(form[1]) && form[1] > 0,
      "Invalid/unsorted exact forms");
      previous = form[0];
      total += form[1];
      requireValue(Number.isSafeInteger(total), "Book occurrence overflow");
    }
    requireValue(total === row.counted_word_occurrences, "Book frequency total mismatch");
    byBook.set(row.book_id, row);
  }
  const forms = new Map();
  const books = [];
  let total = 0, requested = 0, unavailable = 0;
  for (const id of expectedBooks) {
    const row = byBook.get(id);
    requireValue(row, "Missing expected book");
    books.push([id, row.status, row.word_occurrences, row.counted_word_occurrences,
      row.requested_records, row.unavailable_records]);
    total += row.counted_word_occurrences;
    requested += row.requested_records;
    unavailable += row.unavailable_records;
    requireValue([total, requested, unavailable].every(Number.isSafeInteger),
      "Corpus occurrence/coverage overflow");
    for (const [surface, count] of row.forms) {
      if (!forms.has(surface)) forms.set(surface, []);
      forms.get(surface).push([id, count]);
    }
  }
  const indexed = [...forms].sort((a, b) => compare(a[0], b[0]))
    .map(([surface, postings]) => [surface,
      postings.reduce((sum, [, n]) => sum + n, 0), postings]);
  requireValue(indexed.every((row) => Number.isSafeInteger(row[1])) &&
    indexed.reduce((sum, row) => sum + row[1], 0) === total,
  "Corpus form sum mismatch");
  const status = coverage(requested, unavailable, total);
  return {
    schema: CORPUS_FREQUENCY_SCHEMA,
    source: { ...source },
    normalization_profile: WORD_FREQUENCY_PROFILE,
    input_identity: inputIdentity,
    reference_policy: "source-native book counts; verse locators require separately verified source book",
    ...status,
    unique_surface_forms: status.status === "complete" ? indexed.length : null,
    counted_unique_surface_forms: indexed.length,
    books,
    forms: indexed,
  };
}

/**
 * The loader must supply a current, authoritative edition definition and
 * exact book inventory. Declared hashes are provenance, not signatures.
 * Only a validated, frozen object can be queried.
 */
export function acceptCorpusFrequency(raw, { source, expectedBooks, inputIdentity } = {}) {
  // The caller must pin the audit input identity independently of this pack.
  // A self-declared hash cannot authenticate the book/posting payload.
  requireValue(raw && typeof raw === "object" &&
    raw.schema === CORPUS_FREQUENCY_SCHEMA &&
    raw.normalization_profile === WORD_FREQUENCY_PROFILE &&
    SHA.test(inputIdentity || "") &&
    raw.input_identity === inputIdentity &&
    sourceMatches(raw.source, source),
  "Corpus edition/source identity mismatch");
  // The external caller supplies the currently selected, trusted source
  // definition. Reject a pack that alters names, rights or pack ownership.
  for (const field of ["source_id", "name", "language_scope",
    "feature_pack_id", "rights_reference"]) {
    requireValue(raw.source[field] === source[field],
      "Corpus source attribution mismatch");
  }
  requireValue(Array.isArray(expectedBooks) && expectedBooks.length &&
    expectedBooks.every((id) => ID.test(id)) &&
    new Set(expectedBooks).size === expectedBooks.length &&
    Array.isArray(raw.books) && raw.books.length === expectedBooks.length,
  "Corpus inventory mismatch");
  const summaries = [];
  for (let i = 0; i < expectedBooks.length; i += 1) {
    const row = raw.books[i];
    requireValue(Array.isArray(row) && row.length === 6 &&
      row[0] === expectedBooks[i] && countInt(row[3]) &&
      countInt(row[4]) && row[4] > 0 &&
      countInt(row[5]) && row[5] <= row[4],
    "Invalid corpus book row");
    const cov = coverage(row[4], row[5], row[3]);
    requireValue(row[1] === cov.status && row[2] === cov.word_occurrences,
      "Inconsistent corpus book coverage");
    summaries.push({
      schema: "bibleapp:word-frequency-book-summary:v1",
      book_id: row[0], source: raw.source,
      normalization_profile: WORD_FREQUENCY_PROFILE,
      status: row[1], word_occurrences: row[2],
      counted_word_occurrences: row[3], requested_records: row[4],
      unavailable_records: row[5], forms: [],
    });
  }
  requireValue(Array.isArray(raw.forms) && countInt(raw.counted_word_occurrences) &&
    countInt(raw.requested_records) && countInt(raw.unavailable_records) &&
    countInt(raw.counted_unique_surface_forms) && raw.counted_unique_surface_forms === raw.forms.length,
  "Invalid corpus form/coverage metadata");
  const perBook = new Map(summaries.map((x) => [x.book_id, x]));
  const orderedBookIndex = new Map(expectedBooks.map((id, i) => [id, i]));
  let previous = null;
  for (const form of raw.forms) {
    requireValue(Array.isArray(form) && form.length === 3 &&
      typeof form[0] === "string" && form[0].length > 0 &&
      form[0].length <= 128 && form[0].trim() === form[0] &&
      (previous === null || compare(previous, form[0]) < 0) &&
      Number.isSafeInteger(form[1]) && form[1] > 0 &&
      Array.isArray(form[2]) && form[2].length,
    "Invalid/unsorted corpus surface form");
    previous = form[0];
    let lastIndex = -1, total = 0;
    for (const tuple of form[2]) {
      requireValue(Array.isArray(tuple) && tuple.length === 2 &&
        orderedBookIndex.has(tuple[0]) && Number.isSafeInteger(tuple[1]) && tuple[1] > 0,
      "Invalid source book posting");
      const idx = orderedBookIndex.get(tuple[0]);
      requireValue(idx > lastIndex, "Duplicate/unsorted source book posting");
      lastIndex = idx;
      total += tuple[1];
      perBook.get(tuple[0]).forms.push([form[0], tuple[1]]);
    }
    requireValue(Number.isSafeInteger(total) && total === form[1],
      "Corpus surface posting sum mismatch");
  }
  // Rebuild through the same invariant-checking assembler; this catches every
  // changed subtotal, status, duplicate, orphan or book-order discrepancy.
  const rebuilt = assembleCorpusFrequency({
    source: raw.source, expectedBooks, bookSummaries: summaries,
    inputIdentity: raw.input_identity,
  });
  requireValue(JSON.stringify(rebuilt) === JSON.stringify(raw),
    "Corpus data does not reconcile with its source-book postings");
  const accepted = JSON.parse(JSON.stringify(rebuilt));
  Object.freeze(accepted.source);
  accepted.books.forEach((row) => Object.freeze(row));
  accepted.forms.forEach((row) => {
    row[2].forEach((tuple) => Object.freeze(tuple));
    Object.freeze(row[2]); Object.freeze(row);
  });
  Object.freeze(accepted.books); Object.freeze(accepted.forms);
  Object.freeze(accepted);
  validated.set(accepted, {
    forms: new Map(accepted.forms.map((row) => [row[0], row])),
    ranked: [...accepted.forms].sort((a, b) => b[1] - a[1] || compare(a[0], b[0])),
  });
  return accepted;
}

export function rankCorpusForms(pack, { limit = 15 } = {}) {
  const data = validated.get(pack);
  if (!data) return invalid("unvalidated_corpus_pack");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50) return invalid("invalid_result_limit");
  return Object.freeze({
    status: pack.status, word_occurrences: pack.word_occurrences,
    counted_word_occurrences: pack.counted_word_occurrences,
    unavailable_records: pack.unavailable_records,
    unique_surface_forms: pack.unique_surface_forms,
    counted_unique_surface_forms: pack.counted_unique_surface_forms,
    normalization_profile: pack.normalization_profile,
    forms: data.ranked.slice(0, limit).map((row) =>
      Object.freeze({ surface: row[0], known_occurrences: row[1] })),
  });
}

export function findCorpusForm(pack, { surface, limit = 25, offset = 0 } = {}) {
  const data = validated.get(pack);
  if (!data) return invalid("unvalidated_corpus_pack");
  if (typeof surface !== "string" || !surface || surface.length > 128 ||
      surface !== surface.trim()) return invalid("invalid_surface");
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 50 ||
      !Number.isSafeInteger(offset) || offset < 0) return invalid("invalid_window");
  const entry = data.forms.get(surface);
  const postings = entry?.[2] || [];
  const total = entry?.[1] || 0;
  return Object.freeze({
    status: pack.status,
    edition_id: pack.source.edition_id,
    source_revision: pack.source.source_revision,
    counting_profile: pack.source.counting_profile,
    normalization_profile: pack.normalization_profile,
    reference_system: pack.source.reference_system,
    word_occurrences: pack.word_occurrences,
    counted_word_occurrences: pack.counted_word_occurrences,
    unavailable_records: pack.unavailable_records,
    surface,
    matched_occurrences: pack.status === "complete" ? total : null,
    counted_matching_occurrences: total,
    unique_source_books: postings.length,
    offset,
    books: postings.slice(offset, offset + limit).map(([book_id, count]) =>
      Object.freeze({ book_id, counted_matching_occurrences: count })),
    more_results: offset + limit < postings.length,
  });
}
