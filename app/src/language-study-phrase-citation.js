import { getTextSpanDriftStatus, normalizeTarget } from "./semantic-targets.js";

function sameCanonicalInput(left, right) {
  return left === right || (left && right && typeof left === "object" && typeof right === "object" &&
    Object.keys(left).length === Object.keys(right).length && Object.keys(left).every(key =>
      Object.hasOwn(right, key) && sameCanonicalInput(left[key], right[key])));
}
function packIdentity(manifest, translationId) {
  const packs = manifest?.feature_packs;
  return JSON.stringify(Array.isArray(packs) ? packs.filter(pack => pack?.id === "translation-" + translationId)
    .map(pack => ({ id: pack.id, sha256: pack.sha256, paths: pack.paths })) : null);
}

// A source snapshot for this one English-phrase entry point. Presentation may
// normalize or relocate old selections; citation must retain the original input
// so the shared verifier can reject malformed identities without repairing them.
export function captureLanguageStudyPhraseSource(state, target, verse) {
  return Object.freeze({
    target: target == null ? null : structuredClone(target), verse: Number(verse),
    navigationGeneration: state.navigationGeneration,
    translationId: state.translationId, bookId: state.bookId, chapter: String(state.chapter),
    verseBook: state.verseBook, packageManifest: state.packageManifest,
    verseText: state.verseBook?.chapters?.[state.chapter]?.[verse],
    loadedBookId: state.verseBook?.book?.id, loadedTranslationId: state.verseBook?.translation?.id,
    packIdentity: packIdentity(state.packageManifest, state.translationId),
  });
}

export function isLanguageStudyPhraseSourceCurrent(source, state) {
  return source.navigationGeneration === state.navigationGeneration &&
    source.translationId === state.translationId && source.bookId === state.bookId &&
    source.chapter === String(state.chapter) && source.verseBook === state.verseBook &&
    source.packageManifest === state.packageManifest &&
    source.verseText === state.verseBook?.chapters?.[source.chapter]?.[source.verse] &&
    source.loadedBookId === state.verseBook?.book?.id && source.loadedTranslationId === state.verseBook?.translation?.id &&
    source.packIdentity === packIdentity(state.packageManifest, state.translationId);
}

export function prepareLanguageStudyPhraseCitation(source) {
  const unavailable = reason => Object.freeze({ status: "unavailable", reason });
  const target = source.target, ref = target?.reference;
  if (!sameCanonicalInput(target, normalizeTarget(target)) || target?.target_type !== "text_span" || target.translation_id !== source.translationId ||
      ref?.book_id !== source.bookId || String(ref?.chapter) !== source.chapter ||
      ref?.verse_start !== source.verse || ref?.verse_end !== source.verse) {
    return unavailable("Only the selected English phrase in the current Reader translation and verse can be cited here.");
  }
  if (getTextSpanDriftStatus(target, source.verseText) !== "current") {
    return unavailable("The selected phrase no longer matches its exact saved offsets. Select it again in the Reader to cite it.");
  }
  // This is eligibility, not a verified citation. Only the existing Lab action
  // checks packaged quotation, edition and revision through its shared verifier.
  return Object.freeze({ status: "available", target, quote: target.anchor.text_snapshot });
}
