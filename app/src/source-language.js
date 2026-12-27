// Semantic language is not a Strong's namespace, script, or source-witness ID.
// Shared by runtime consumers and deterministic source transformations.
export const SOURCE_LANGUAGE_IDS = Object.freeze(["hebrew", "aramaic", "greek"]);

const presentation = Object.freeze({
  hebrew: Object.freeze({ language: "hebrew", label: "Hebrew", lang: "he", dir: "rtl", script: "Hebr" }),
  aramaic: Object.freeze({ language: "aramaic", label: "Aramaic", lang: "arc", dir: "rtl", script: "Hebr" }),
  greek: Object.freeze({ language: "greek", label: "Greek", lang: "grc", dir: "ltr", script: "Grek" }),
});
const unknownPresentation = Object.freeze({ language: null, label: "Unknown", lang: "und", dir: "auto", script: null });
const aliases = new Map([
  ["hebrew", "hebrew"], ["he", "hebrew"], ["heb", "hebrew"],
  ["aramaic", "aramaic"], ["arc", "aramaic"],
  ["greek", "greek"], ["grc", "greek"],
]);

export function normalizeSourceLanguage(value) {
  return typeof value === "string" ? aliases.get(value.trim().toLowerCase()) || null : null;
}

export function sourceLanguageInfo(value) {
  const language = normalizeSourceLanguage(value);
  return language ? presentation[language] : unknownPresentation;
}

// The existing on-disk "hebrew" lexicon contains H-numbered entries, including
// Aramaic. This return value is a lookup bucket, NEVER a semantic-language result.
export function strongLexiconNamespace(value) {
  if (typeof value !== "string") return null;
  const match = /^([HG])0*([1-9]\d*)$/u.exec(value.trim().toUpperCase());
  return match ? (match[1] === "H" ? "hebrew" : "greek") : null;
}

function ownValue(record, key) {
  return record && typeof record === "object" && !Array.isArray(record) && Object.hasOwn(record, key)
    ? record[key] : undefined;
}

/**
 * Resolve only explicit, exact token/lexicon/source metadata supplied by callers.
 * Container labels, Strong's prefixes, testament, script, and etymological prose
 * are not language evidence. In particular, a WLC registration is not a claim
 * that every contained token is Hebrew. Whole-witness catalogs are not consumed.
 *
 * Contradictory recognized values stay unresolved with evidence for reconciliation.
 * Unknown placeholders do not hide recognized evidence. The result is derived;
 * this function never edits input records, saved targets, or corpus data.
 */
export function resolveSourceLanguage({ token = null, strongMetadata = null, sourceMetadata = null } = {}) {
  const evidence = [];
  const add = (source, value) => {
    const language = normalizeSourceLanguage(value);
    if (language) evidence.push({ source, language });
  };
  add("token.language", ownValue(token, "language"));
  add("token.source_language", ownValue(token, "source_language"));
  add("token.sourceLanguage", ownValue(token, "sourceLanguage"));
  add("strongMetadata.language", ownValue(strongMetadata, "language"));
  for (const key of ["strong_metadata", "strongMetadata", "source", "source_metadata", "sourceMetadata"]) {
    add(`token.${key}.language`, ownValue(ownValue(token, key), "language"));
  }
  add("sourceMetadata.language", ownValue(sourceMetadata, "language"));
  const languages = SOURCE_LANGUAGE_IDS.filter((id) => evidence.some((item) => item.language === id));
  return {
    language: languages.length === 1 ? languages[0] : null,
    status: languages.length === 1 ? "resolved" : languages.length ? "conflict" : "unknown",
    languages,
    evidence,
  };
}
