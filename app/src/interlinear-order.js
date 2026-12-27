// Display metadata only: tuple indexes are saved identities, not witness positions.
// No source alignment can be inferred from matching words, Strong's IDs or language.
export const INTERLINEAR_ORDER_COPY = Object.freeze({
  heading: "Word-by-word study (interlinear order)",
  note: "Cards keep the bundled interlinear order, which may follow the English translation instead of the source text. A card-order summary is not a verified transliteration of a source-text row.",
  label: "Transliteration (card order)",
  partialLabel: "Transliteration (partial card order)",
  sourceLabel: "Bundled interlinear transliteration in card order; not verified source-text order",
});

export function summarizeInterlinearTransliteration(tokens) {
  if (!Array.isArray(tokens)) throw new TypeError("Interlinear tokens must be an array");
  const parts = tokens.map((token) => {
    const transliteration = String(token?.transliteration || "").trim();
    const original = String(token?.original || "").trim();
    const text = transliteration || original;
    // A script-only word is not a supplied romanization. Preserve its position
    // as an explicit gap rather than inventing a transliteration or closing it up.
    return /[\u0590-\u05ff\u0370-\u03ff\u1f00-\u1fff]/u.test(text) ? "" : text;
  });
  const available = parts.filter(Boolean).length;
  const complete = available === parts.length;
  return {
    text: available ? parts.map((part) => part || "[…]").join(" ") : "",
    available,
    total: parts.length,
    complete,
    label: complete ? INTERLINEAR_ORDER_COPY.label : INTERLINEAR_ORDER_COPY.partialLabel,
    order: "bundled-interlinear",
  };
}
