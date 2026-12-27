// Exact-offset, source-aware counting projection. The Scripture input is never mutated.
// This is NOT an interlinear mapping, linguistic reconstruction or textual-witness vote.
export const SOURCE_WORD_POLICY_VERSION = "source-word-notation-v2";
const HEBREW_VARIANT = /\[([^\[\]()]*?)\s+כ\]|\(([^\[\]()]*?)\s+ק\)/gu;
const HEBREW_LETTER = /[\u05d0-\u05ea]/u;
const HEBREW_VARIANT_BODY = /^[\u05d0-\u05ea\u0591-\u05bd\u05bf\u05c1-\u05c2\u05c4-\u05c5\u05c7\u05be\u05c0\u05c3\u05f3\u05f4\u200d\s]+$/u;
const DRB_INITIAL_LETTER = /^[A-Za-z]/u;

/**
 * Build a same-UTF-16-length projection for counting printed words once.
 * For the WLC readable/qere reading, explicit [ketiv כ] is excluded and
 * (qere ק) text retained, including one-sided/many-to-one annotations.
 * Any unknown markup is LEFT untouched to fail the segmenter's diagnostics.
 */
export function prepareSourceCountingText(text, profile, options = {}) {
  const chars = text.split("");
  const mask = (from, to) => chars.fill(" ", from, to);
  let excludedKetiv = 0;
  let includedQere = 0;
  let embeddedVerseLabels = 0;
  if (profile === "orthographic-hebrew-script-v3" && options.readingPolicy === "qere-v1") {
    for (const match of text.matchAll(HEBREW_VARIANT)) {
      const body = match[1] === undefined ? match[2] : match[1];
      // Never turn an empty/foreign-script annotation into a valid omission.
      if (!HEBREW_LETTER.test(body) || !HEBREW_VARIANT_BODY.test(body)) continue;
      const start = match.index;
      const end = start + match[0].length;
      if (match[1] !== undefined) {
        mask(start, end);
        excludedKetiv += 1;
      } else {
        const suffix = /\s+ק\)$/u.exec(match[0]);
        if (!suffix) continue;
        mask(start, start + 1);
        mask(start + suffix.index, end);
        includedQere += 1;
      }
    }
  }
  if (profile === "orthographic-english-v2" && options.editionId === "drb") {
    const verse = String(options.sourceVerse ?? "");
    if (/^(?:0|[1-9][0-9]*)$/u.test(verse) &&
        text.startsWith(verse) && DRB_INITIAL_LETTER.test(text.slice(verse.length))) {
      mask(0, verse.length);
      embeddedVerseLabels += 1;
    }
  }
  return {
    countingText: chars.join(""),
    excluded_ketiv_annotations: excludedKetiv,
    included_qere_annotations: includedQere,
    excluded_inline_verse_labels: embeddedVerseLabels,
  };
}
