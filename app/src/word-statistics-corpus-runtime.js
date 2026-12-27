// #162 source-qualified read-only corpus frequency adapter.
// Uses the existing shared browser/Tauri data service, not a new importer.
// Digest checks attest canonical JSON serialization against independently
// reviewed bytes. They are not author signatures or unobserved raw source rehashes.
import { REVIEWED_CORPUS, reviewedCorpusEdition } from "./word-statistics-corpus-catalog.js";
import { acceptCorpusFrequency, findCorpusForm, rankCorpusForms } from "./word-statistics-corpus-frequency.js";
import { compileWordFrequency, findWordOccurrences } from "./word-statistics-frequency.js";

const SHA = /^sha256:[0-9a-f]{64}$/;
const byRef = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const safeId = (id) => /^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(id || "");
function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

export async function verifyReviewedCorpusJson(value, pin, cryptoObject = globalThis.crypto) {
  requireValue(value !== null && typeof value === "object" && !Array.isArray(value) &&
    typeof pin?.bytes === "number" && SHA.test(pin.sha256 || "") &&
    cryptoObject?.subtle?.digest, "corpus_hash_verification_unavailable");
  const bytes = new TextEncoder().encode(JSON.stringify(value) + "\n");
  requireValue(bytes.length === pin.bytes, "corpus_canonical_byte_length_mismatch");
  const digest = new Uint8Array(await cryptoObject.subtle.digest("SHA-256", bytes));
  const sha = "sha256:" + [...digest].map((n) => n.toString(16).padStart(2, "0")).join("");
  requireValue(sha === pin.sha256, "corpus_canonical_digest_mismatch");
  return value;
}

function eligibleBooks(editionId, manifest) {
  const books = manifest?.books;
  requireValue(Array.isArray(books) && books.length === 66 &&
    books[0]?.id === "genesis" && books[39]?.id === "matthew" &&
    books[65]?.id === "revelation" &&
    books.every((row) => safeId(row?.id)) &&
    new Set(books.map((row) => row.id)).size === 66, "corpus_book_catalog_unavailable");
  return (editionId === "wlc" ? books.slice(0, 39)
    : editionId === "nestle" ? books.slice(39) : books).map((row) => row.id);
}

export function trustedCorpusSource(source, pin) {
  requireValue(source?.status === "available" && source.id === pin?.id &&
    source.source_revision === pin.source_revision &&
    source.pack_id === pin.source_pack_id &&
    source.counting_profile === pin.counting_profile &&
    SHA.test(source.source_revision || ""), "corpus_source_revision_unavailable");
  const original = pin.id !== "bsb";
  requireValue(original === Boolean(source.witness_id) &&
    (!original || source.reference_system?.startsWith("openbible:")) &&
    (!original || (pin.id !== "wlc" || source.witness_id === "openbible:wlc")) &&
    (!original || (pin.id !== "nestle" || source.witness_id === "openbible:nestle-1904")),
  "corpus_source_witness_mismatch");
  return Object.freeze({
    edition_id: pin.id,
    source_id: original ? source.witness_id : "translation:bsb",
    name: source.name,
    source_revision: pin.source_revision,
    feature_pack_id: pin.source_pack_id,
    witness_id: original ? source.witness_id : null,
    representation: original
      ? (pin.id === "wlc" ? "pointed" : "packaged-source-text")
      : "packaged-translation-text",
    reference_system: source.reference_system,
    language_scope: pin.id === "wlc" ? "Hebrew-script OT (includes Aramaic passages)"
      : pin.id === "nestle" ? "Greek NT" : "English translation",
    counting_profile: pin.counting_profile,
    reading_policy: pin.id === "wlc" ? "qere-v1" : null,
    editorial_text_policy: pin.id === "nestle" ? "count-printed-including-bracketed-v1" : null,
    inline_verse_label_policy: null,
    rights_reference: "data/source-manifest.json; data/text-editions.json; NOTICE.md",
  });
}

/**
 * Only reviewed editions already represented in the current Study's source
 * selectors are eligible. A KJV Reader is never silently switched to BSB.
 * No requests occur until the caller explicitly opens the corpus disclosure.
 */
export async function loadReviewedCorpusFrequency({
  source, manifest, inventory, fetchJson, cryptoObject = globalThis.crypto,
  dataRoot = "./data",
}) {
  const pin = reviewedCorpusEdition(source?.id);
  requireValue(cryptoObject?.subtle?.digest, "corpus_hash_verification_unavailable");
  requireValue(pin && typeof fetchJson === "function" &&
    (pin.id !== "bsb" || manifest?.translations?.some((item) => item.id === "bsb")) &&
    (pin.id === "bsb" || manifest?.original_language_sources?.some((item) => item.id === pin.id)),
  "corpus_edition_not_reviewed");
  const authority = trustedCorpusSource(source, pin);
  const expectedBooks = eligibleBooks(pin.id, manifest);
  requireValue(expectedBooks.length === pin.books, "corpus_book_coverage_mismatch");
  const actualPack = inventory?.feature_packs?.filter(
    (entry) => entry.id === REVIEWED_CORPUS.feature_pack_id,
  ) || [];
  requireValue(actualPack.length === 1 && actualPack[0].sha256 === REVIEWED_CORPUS.aggregate_sha256 &&
    actualPack[0].files === 5 && actualPack[0].bytes === REVIEWED_CORPUS.bytes &&
    JSON.stringify(actualPack[0].paths) === JSON.stringify([REVIEWED_CORPUS.directory]),
  "corpus_distribution_identity_unavailable");

  const base = dataRoot.replace(/\/$/, "") + "/word-frequency/v1";
  const [corpusManifest, sourceBooks, raw] = await Promise.all([
    fetchJson(base + "/manifest.json"),
    fetchJson(base + "/source-books.json"),
    fetchJson(base + "/" + pin.file),
  ]);
  await Promise.all([
    verifyReviewedCorpusJson(corpusManifest, REVIEWED_CORPUS.manifest, cryptoObject),
    verifyReviewedCorpusJson(sourceBooks, REVIEWED_CORPUS.source_books, cryptoObject),
    verifyReviewedCorpusJson(raw, pin, cryptoObject),
  ]);
  requireValue(corpusManifest.schema === "bibleapp:word-frequency-corpus-manifest:v1" &&
    corpusManifest.input_identity === REVIEWED_CORPUS.input_identity &&
    sourceBooks.schema === "bibleapp:corpus-source-books:v1" &&
    sourceBooks.input_identity === REVIEWED_CORPUS.input_identity &&
    corpusManifest.editions?.length === REVIEWED_CORPUS.editions.length,
  "corpus_reviewed_input_identity_mismatch");
  for (const edition of REVIEWED_CORPUS.editions) {
    const entry = corpusManifest.editions.find((item) => item.edition_id === edition.id);
    requireValue(entry && entry.sha256 === edition.sha256 &&
      entry.source_revision === edition.source_revision &&
      entry.status === edition.status &&
      entry.word_occurrences === edition.word_occurrences &&
      entry.counted_word_occurrences === edition.counted_word_occurrences &&
      entry.unavailable_records === edition.unavailable_records &&
      entry.counted_unique_surface_forms === edition.unique_forms,
    "corpus_manifest_edition_conflicts_with_review");
  }
  const bookEntries = sourceBooks.editions?.[pin.id];
  requireValue(Array.isArray(bookEntries) && bookEntries.length === expectedBooks.length &&
    bookEntries.every((row, i) => Array.isArray(row) && row.length === 3 &&
      row[0] === expectedBooks[i] && Number.isSafeInteger(row[1]) && row[1] > 0 &&
      SHA.test(row[2])),
  "corpus_source_book_inventory_mismatch");
  const accepted = acceptCorpusFrequency(raw, {
    source: authority, expectedBooks, inputIdentity: REVIEWED_CORPUS.input_identity,
  });
  requireValue(accepted.status === pin.status && accepted.word_occurrences === pin.word_occurrences &&
    accepted.counted_word_occurrences === pin.counted_word_occurrences &&
    accepted.counted_unique_surface_forms === pin.unique_forms &&
    accepted.unavailable_records === pin.unavailable_records,
  "corpus_coverage_disagrees_with_review");
  return Object.freeze({
    source, pack: accepted,
    sourceBooks: Object.freeze(bookEntries.map((row) => Object.freeze([...row]))),
    expectedBooks: Object.freeze(expectedBooks),
    rank: (options) => rankCorpusForms(accepted, options),
    find: (options) => findCorpusForm(accepted, options),
  });
}

/**
 * Reconcile a selected packaged source book to a corpus-level form posting.
 * This is an explicit semantic cross-check; the stored source-books SHA
 * remains a declared offline inventory identity, not a runtime-byte hash.
 */
export function reconcileCorpusBookOccurrences(result, { bookId, book, surface, offset = 0, limit = 15 }) {
  const { pack, source, expectedBooks } = result || {};
  requireValue(pack && source && expectedBooks?.includes(bookId) &&
    safeId(bookId), "unavailable_corpus_source_book");
  const record = pack.books.find((row) => row[0] === bookId);
  requireValue(record, "missing_corpus_book_record");
  const posting = findCorpusForm(pack, { surface, limit: 50 });
  requireValue(!posting.reason && posting.status !== "unavailable", "invalid_corpus_form");
  const knownCount = pack.forms.find((row) => row[0] === surface)?.[2]
    ?.find((row) => row[0] === bookId)?.[1] || 0;
  const index = compileWordFrequency({
    source: { ...source, book_id: bookId },
    book, bookId,
  });
  requireValue(index.schema === "bibleapp:word-frequency-book:v1" &&
    index.status === record[1] &&
    index.word_occurrences === record[2] &&
    index.counted_word_occurrences === record[3] &&
    index.requested_records === record[4] &&
    index.unavailable_records === record[5],
  "source_book_word_count_drift");
  const occurrences = findWordOccurrences(index, { surface, offset, limit });
  requireValue(!occurrences.reason &&
    occurrences.counted_matching_occurrences === knownCount,
  "source_book_form_occurrence_drift");
  return occurrences;
}
