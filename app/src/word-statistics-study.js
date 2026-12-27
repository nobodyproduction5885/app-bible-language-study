// On-demand, read-only book statistics for the existing Study surface.
// Never treats a loaded book as complete edition/corpus authority.
import { COUNTING_PROFILES, segmentWordText } from "./word-statistics.js";

const BOOK_ID = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const SOURCE_REF = /^(?:0|[1-9][0-9]*)$/;
const PACK_SHA = /^sha256:[a-f0-9]{64}$/;
const SOURCE_TYPES = Object.freeze({
  wlc: Object.freeze({ testament: "old", profile: COUNTING_PROFILES.hebrew, readingPolicy: "qere-v1" }),
  wlco: Object.freeze({ testament: "old", profile: COUNTING_PROFILES.hebrew, readingPolicy: "qere-v1" }),
  nestle: Object.freeze({ testament: "new", profile: COUNTING_PROFILES.greek, readingPolicy: null }),
  tr94: Object.freeze({ testament: "new", profile: COUNTING_PROFILES.greek, readingPolicy: null }),
});

function unavailable(reason) {
  return Object.freeze({ status: "unavailable", word_occurrences: null,
    counted_word_occurrences: 0, requested_records: 0, unavailable_records: 0, reason });
}

function summarizeRecords(records) {
  if (!records?.length) return unavailable("no_source_records");
  const covered = records.filter((row) => row.status === "complete");
  const count = covered.reduce((sum, row) => sum + row.word_occurrences, 0);
  return Object.freeze({
    status: covered.length === records.length ? "complete" : covered.length ? "partial" : "unavailable",
    word_occurrences: covered.length === records.length ? count : null,
    counted_word_occurrences: count,
    requested_records: records.length,
    unavailable_records: records.length - covered.length,
  });
}

function sourceUnavailable(id, name, reason) {
  return Object.freeze({
    id, name, status: "unavailable", reason, source_revision: null,
    counting_profile: null, witness_id: null, reading_policy: null,
  });
}

/**
 * Resolve exact edition/representation identity from the existing authorities.
 * A manifest digest is a declared package inventory identity, not a runtime
 * attestation that loaded JSON bytes were independently rehashed.
 */
export function selectStudyWordSources({ manifest, inventory, provenance, translationId, bookId }) {
  const books = manifest?.books;
  const bookIndex = Array.isArray(books) ? books.findIndex((book) => book?.id === bookId) : -1;
  if (books?.length !== 66 || bookIndex < 0 || !BOOK_ID.test(bookId || "") ||
      !BOOK_ID.test(translationId || "")) return [];
  const testament = bookIndex < 39 ? "old" : "new";
  const translation = manifest?.translations?.find((item) => item.id === translationId);
  if (!translation) return [];
  const sourceIds = testament === "old" ? ["wlc", "wlco"] : ["nestle", "tr94"];
  const ids = [translationId, ...sourceIds];
  const resolve = (id) => {
    const original = SOURCE_TYPES[id] || null;
    const registered = original
      ? manifest.original_language_sources?.find((item) => item?.id === id)
      : translation;
    const name = registered?.name || id.toUpperCase();
    if (!registered || (original && (original.testament !== testament || registered.testament_scope !== testament))) {
      return sourceUnavailable(id, name, "edition_not_registered");
    }
    const packId = original
      ? ({ wlc: "source-wlc", wlco: "source-wlco", nestle: "source-nestle-1904", tr94: "source-tr94" })[id]
      : `translation-${id}`;
    const candidates = inventory?.feature_packs?.filter((pack) => pack?.id === packId) || [];
    const pack = candidates.length === 1 ? candidates[0] : null;
    const expectedPackFiles = original ? (testament === "old" ? 39 : 27) : 66;
    if (!pack || pack.files !== expectedPackFiles || !PACK_SHA.test(pack.sha256 || "") ||
        pack.paths?.length !== 1 || pack.paths[0] !== `data/verses/${id}`) {
      return sourceUnavailable(id, name, "pack_identity_unavailable");
    }
    const authority = original
      ? provenance?.original_language_sources?.find((item) => item?.id === id)
      : null;
    if (original && (!authority || authority.authority !== "text" ||
        authority.output_path !== pack.paths[0] ||
        typeof authority.witness_id !== "string" ||
        typeof authority.versification !== "string" ||
        ((id === "wlc" || id === "wlco") && (
          authority.witness_id !== "openbible:wlc" || authority.representation?.id !== registered.variant)))) {
      return sourceUnavailable(id, name, "source_provenance_unavailable");
    }
    const sourceScope = original
      ? `${registered.language || "Original language"} source text; source-native reference`
      : "English translation; packaged Reader reference";
    return Object.freeze({
      id, name, book_id: bookId, status: "available", source_revision: pack.sha256,
      pack_id: packId, source_scope: sourceScope,
      witness_id: original ? authority.witness_id : null,
      reference_system: original ? authority.versification : `packaged:${id}:verse-keys`,
      counting_profile: original?.profile || COUNTING_PROFILES.english,
      reading_policy: original?.readingPolicy || null,
      representation: original ? (authority.representation?.id || "original-script") : "translation",
      testament,
    });
  };
  return ids.map(resolve);
}

/** Counts only the exact stored book/verses; it never projects another edition's references. */
export function countStudyWordBook({ source, book, bookId, chapter, verse = null }) {
  if (source?.status !== "available" || !PACK_SHA.test(source?.source_revision || "")) {
    return Object.freeze({ book: unavailable("source_identity_unavailable"),
      chapter: unavailable("source_identity_unavailable"), verse: verse == null ? null : unavailable("source_identity_unavailable") });
  }
  if (!book || source.book_id !== bookId || book.book?.id !== bookId || !BOOK_ID.test(bookId || "") ||
      book.translation?.id && book.translation.id !== source.id ||
      !book.chapters || typeof book.chapters !== "object" || Array.isArray(book.chapters)) {
    return Object.freeze({ book: unavailable("book_identity_unavailable"),
      chapter: unavailable("book_identity_unavailable"), verse: verse == null ? null : unavailable("book_identity_unavailable") });
  }
  const chapterKey = String(chapter);
  const verseKey = verse == null ? null : String(verse);
  if (!SOURCE_REF.test(chapterKey) || (verseKey !== null && !SOURCE_REF.test(verseKey))) {
    return Object.freeze({ book: unavailable("invalid_source_reference"),
      chapter: unavailable("invalid_source_reference"), verse: verseKey === null ? null : unavailable("invalid_source_reference") });
  }
  const allRows = [];
  const chapterRows = [];
  let selected = null;
  for (const [key, verses] of Object.entries(book.chapters)) {
    if (!SOURCE_REF.test(key) || !verses || typeof verses !== "object" || Array.isArray(verses)) {
      return Object.freeze({ book: unavailable("malformed_source_book"),
        chapter: unavailable("malformed_source_book"), verse: verseKey === null ? null : unavailable("malformed_source_book") });
    }
    for (const [ref, text] of Object.entries(verses)) {
      if (!SOURCE_REF.test(ref) || typeof text !== "string") {
        return Object.freeze({ book: unavailable("malformed_source_verse"),
          chapter: unavailable("malformed_source_verse"), verse: verseKey === null ? null : unavailable("malformed_source_verse") });
      }
      const segmented = segmentWordText(text, source.counting_profile, {
        editionId: source.id, sourceVerse: ref, readingPolicy: source.reading_policy,
      });
      const row = Object.freeze({ status: segmented.status,
        word_occurrences: segmented.word_occurrences });
      allRows.push(row);
      if (key === chapterKey) chapterRows.push(row);
      if (key === chapterKey && ref === verseKey) selected = row;
    }
  }
  return Object.freeze({
    book: summarizeRecords(allRows),
    chapter: summarizeRecords(chapterRows),
    verse: verseKey === null ? null : selected ? summarizeRecords([selected]) : unavailable("source_reference_absent"),
  });
}
