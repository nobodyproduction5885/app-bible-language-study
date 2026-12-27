import { explicitAnnotationTranslation, interpretationRecordsAt, speechRangeIdentity } from "./annotation-records.js";
import { normalizeTarget, tagAssertionId } from "./semantic-targets.js";
import { normalizeSpeechAttributionRange } from "./user-annotation-contracts.js";

// Derive a view, never a second store. Historical/opaque recovery records and
// mirrored assertion indexes are deliberately not counted as active study.
export function homeStudySnapshot(state) {
  const marks = new Set();
  const favorites = new Set();
  for (const assertion of Object.values(state.tagStore?.tag_assertions || {})) {
    if (!assertion?.active || assertion.assertion_type !== "tag_application") continue;
    const target = normalizeTarget(assertion.target);
    if (!target || !explicitAnnotationTranslation(assertion.target) || assertion.target_id !== target.target_id) continue;
    const id = tagAssertionId(target, assertion.tag_id);
    if (!id || assertion.id !== id) continue;
    marks.add(id);
    if (assertion.tag_id === "tag:favorite") favorites.add(target.target_id);
  }
  const workspace = state.workspaceStore || {};
  const interpretations = new Set();
  for (const reference of Object.keys(workspace.token_renderings || {})) {
    for (const record of interpretationRecordsAt(workspace.token_renderings, reference)) {
      if (typeof record.rendering === "string" && record.rendering.trim()) interpretations.add(record.target_id);
    }
  }
  const speech = new Set();
  for (const [reference, ranges] of Object.entries(workspace.red_letter_ranges || {})) {
    for (const range of Array.isArray(ranges) ? ranges : []) {
      const id = speechRangeIdentity(range, reference);
      if (id && normalizeSpeechAttributionRange(range)) speech.add(id);
    }
  }
  return { marks: marks.size, favorites: favorites.size, interpretations: interpretations.size, speech: speech.size };
}

export function homeReadingContext(manifest, route, loaded = {}) {
  const book = manifest?.books?.find(item => item.id === route?.bookId);
  const translation = manifest?.translations?.find(item => item.id === route?.translationId);
  if (!book || !translation || !/^[1-9]\d*$/.test(String(route.chapter))) return null;
  const sameBook = loaded.translationId === translation.id && loaded.bookId === book.id;
  const chapter = sameBook ? loaded.verseBook?.chapters?.[route.chapter] : null;
  const requestedVerse = route.readerContext?.verse || route.verse;
  // A preview only uses the exact loaded translation/book/chapter. No network
  // reads, cross-translation fallback, or invented verse text on a cold Home.
  const verse = /^[1-9]\d*$/.test(String(requestedVerse)) && (!chapter || typeof chapter[requestedVerse] === "string")
    ? String(requestedVerse) : null;
  const text = verse && typeof chapter?.[verse] === "string" ? chapter[verse].replace(/\s+/g, " ").trim() : "";
  return {
    translation: translation.name,
    reference: `${book.name} ${route.chapter}${verse ? `:${verse}` : ""}`,
    excerpt: text.length > 220 ? `${text.slice(0, 217).trimEnd()}…` : text,
  };
}

// Only reference coordinates into bundled BSB data. Choose once per session;
// opening the card goes through the Reader's normal lazy loading path.
const EXPLORE_PASSAGES = Object.freeze([
  { bookId: "psalms", chapter: "23", verse: "1" },
  { bookId: "matthew", chapter: "5", verse: "3" },
  { bookId: "john", chapter: "1", verse: "1" },
]);
export function homeExploreRoute(manifest, day = Math.floor(Date.now() / 86400000)) {
  if (!manifest?.translations?.some(item => item.id === "bsb")) return null;
  const available = EXPLORE_PASSAGES.filter(route => manifest.books?.some(book => book.id === route.bookId));
  if (!available.length) return null;
  const index = ((Math.trunc(day) % available.length) + available.length) % available.length;
  return { translationId: "bsb", ...available[index] };
}
