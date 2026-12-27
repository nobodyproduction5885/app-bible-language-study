#!/usr/bin/env node
import assert from "node:assert/strict";
import {
  SOURCE_LANGUAGE_IDS, normalizeSourceLanguage, resolveSourceLanguage,
  sourceLanguageInfo, strongLexiconNamespace,
} from "../app/src/source-language.js";
import {
  analyzeOriginalWord, languageUnitDisplayGlyph, summarizeHebrewGematriaTokens,
  wordHasLanguageScript,
} from "../app/src/language.js";

const passed = [];
function check(name, run) { run(); passed.push(name); }
check("canonical identities remain distinct", () => {
  assert.deepEqual(SOURCE_LANGUAGE_IDS, ["hebrew", "aramaic", "greek"]);
  for (const id of SOURCE_LANGUAGE_IDS) assert.equal(normalizeSourceLanguage(` ${id.toUpperCase()} `), id);
  assert.equal(normalizeSourceLanguage("arc"), "aramaic");
  assert.equal(normalizeSourceLanguage("heb"), "hebrew");
  assert.equal(normalizeSourceLanguage("he"), "hebrew");
  assert.equal(normalizeSourceLanguage("grc"), "greek");
});
check("unknown values never silently become Greek or Hebrew", () => {
  for (const value of [null, undefined, "", "unknown", "H426", "G3056", "wlc", "el", "ar", "__proto__", "constructor", [], {}, 0, false]) {
    assert.equal(normalizeSourceLanguage(value), null);
    assert.equal(sourceLanguageInfo(value).language, null);
  }
});
check("presentation separates Aramaic language from Hebrew script", () => {
  assert.deepEqual(sourceLanguageInfo("aramaic"), { language: "aramaic", label: "Aramaic", lang: "arc", dir: "rtl", script: "Hebr" });
  assert.equal(sourceLanguageInfo("hebrew").lang, "he");
  assert.equal(sourceLanguageInfo("greek").lang, "grc");
  assert.equal(sourceLanguageInfo("greek").dir, "ltr");
  assert.equal(sourceLanguageInfo("unknown").dir, "auto");
  assert.equal(sourceLanguageInfo("unknown").lang, "und");
  assert(Object.isFrozen(sourceLanguageInfo("aramaic")));
  assert(Object.isFrozen(SOURCE_LANGUAGE_IDS));
});
check("Strong namespace is lookup-only", () => {
  for (const code of ["H426", "h0426", "H430"]) assert.equal(strongLexiconNamespace(code), "hebrew");
  assert.equal(strongLexiconNamespace("G3056"), "greek");
  for (const code of ["H0", "G000", "H426junk", "H-426", "H426 G3056", "H", "426", {}, null]) assert.equal(strongLexiconNamespace(code), null);
  for (const code of ["H426", "G3056"]) assert.equal(resolveSourceLanguage({ token: { strong_code: code } }).language, null);
});
check("synthetic H426 exact Aramaic metadata outranks namespace", () => {
  const result = resolveSourceLanguage({ token: { strong_code: "H426" }, strongMetadata: { language: "aramaic" } });
  assert.equal(result.language, "aramaic");
  assert.equal(result.status, "resolved");
  assert.deepEqual(result.evidence, [{ source: "strongMetadata.language", language: "aramaic" }]);
});
check("ordinary exact Hebrew and Greek remain supported", () => {
  assert.equal(resolveSourceLanguage({ token: { language: "hebrew", strong_code: "H430" } }).language, "hebrew");
  assert.equal(resolveSourceLanguage({ token: { language: "greek", strong_code: "G3056" } }).language, "greek");
});
check("explicit Aramaic is not replaced by a code or testament", () => {
  for (const code of ["H426", "G3056", "invalid"]) {
    assert.equal(resolveSourceLanguage({ token: { language: "aramaic", strong_code: code }, testament: "old", bookId: "ezra" }).language, "aramaic");
  }
});
check("unknown placeholder yields to explicit exact metadata", () => {
  const result = resolveSourceLanguage({ token: { language: "unknown", strong_code: "H426" }, strongMetadata: { language: "aramaic" } });
  assert.equal(result.status, "resolved");
  assert.equal(result.language, "aramaic");
});
check("all existing exact metadata entry points preserve Aramaic", () => {
  for (const key of ["language", "source_language", "sourceLanguage"]) {
    assert.equal(resolveSourceLanguage({ token: { [key]: "aramaic" } }).language, "aramaic");
  }
  for (const key of ["strong_metadata", "strongMetadata", "source", "source_metadata", "sourceMetadata"]) {
    assert.equal(resolveSourceLanguage({ token: { [key]: { language: "aramaic" } } }).language, "aramaic");
  }
  assert.equal(resolveSourceLanguage({ sourceMetadata: { language: "aramaic" } }).language, "aramaic");
});
check("conflicts remain visible rather than choosing the first or last value", () => {
  for (const [left, right] of [["hebrew", "aramaic"], ["aramaic", "hebrew"], ["greek", "aramaic"]]) {
    const result = resolveSourceLanguage({ token: { language: left }, strongMetadata: { language: right } });
    assert.equal(result.language, null);
    assert.equal(result.status, "conflict");
    assert.equal(result.languages.length, 2);
    assert.equal(result.evidence.length, 2);
  }
});
check("aliases agreeing on the same language are not conflicts", () => {
  const result = resolveSourceLanguage({ token: { language: "arc" }, strongMetadata: { language: "Aramaic" }, sourceMetadata: { language: "aramaic" } });
  assert.equal(result.language, "aramaic");
  assert.deepEqual(result.languages, ["aramaic"]);
  assert.equal(result.evidence.length, 3);
});
check("a WLC container does not classify every contained token as Hebrew", () => {
  const result = resolveSourceLanguage({ token: { source_id: "wlc" }, sources: [{ id: "wlc", language: "hebrew" }], bookId: "ezra", testament: "old" });
  assert.equal(result.status, "unknown");
  assert.equal(result.language, null);
});
check("absent metadata does not become a testament guess", () => {
  assert.equal(resolveSourceLanguage({ token: {}, bookId: "john", testament: "new" }).language, null);
  assert.deepEqual(resolveSourceLanguage(), { language: null, status: "unknown", languages: [], evidence: [] });
});
check("prototype properties and coercible objects are not metadata", () => {
  assert.equal(resolveSourceLanguage({ token: Object.create({ language: "aramaic" }) }).language, null);
  assert.equal(resolveSourceLanguage({ token: { language: { toString: () => "aramaic" } } }).language, null);
  assert.equal(resolveSourceLanguage({ token: { strongMetadata: Object.create({ language: "aramaic" }) } }).language, null);
});
check("source records and saved-target identity are never mutated", () => {
  const token = Object.freeze({ target_id: "fixture:exact-token", language: "aramaic", strong_code: "H426", extra: Object.freeze({ keep: 1 }) });
  const before = JSON.stringify(token);
  const result = resolveSourceLanguage({ token });
  result.evidence[0].language = "greek";
  assert.equal(JSON.stringify(token), before);
  assert.equal(resolveSourceLanguage({ token }).language, "aramaic");
  assert.equal(token.target_id, "fixture:exact-token");
});
check("Hebrew-script Aramaic is recognized without Greek fallback", () => {
  assert(wordHasLanguageScript("אֱלָהּ", "aramaic"));
  assert(wordHasLanguageScript("אֱלָהּ", "hebrew"));
  assert.equal(wordHasLanguageScript("λόγος", "aramaic"), false);
  assert.equal(wordHasLanguageScript("אֱלָהּ", "greek"), false);
  assert(wordHasLanguageScript("λόγος", "greek"));
  assert.equal(wordHasLanguageScript("λόγος", "unknown"), false);
  assert.equal(wordHasLanguageScript("אֱלָהּ", "unknown"), false);
});
const metadata = {
  alphabet: { letters: [{ letter: "א", name: "fixture aleph", gematria: 1 }, { letter: "ל", name: "fixture lamed", gematria: 30 }, { letter: "ה", name: "fixture he", gematria: 5 }] },
  marks: { marks: [{ code_point: "U+05B1" }, { code_point: "U+05B8" }, { code_point: "U+05BC" }] },
};
check("Aramaic letter and mark analysis retains identity and graphemes", () => {
  const analysis = analyzeOriginalWord("אֱלָהּ", "aramaic", metadata);
  assert.equal(analysis.language, "aramaic");
  assert.equal(analysis.units.length, 3);
  assert.deepEqual(analysis.unknown_marks, []);
  assert.equal(analysis.units.map(languageUnitDisplayGlyph).join(""), "אֱלָהּ".normalize("NFC"));
  assert.equal(analysis.gematria_total, null);
});
check("shared script never grants Hebrew-only gematria to Aramaic", () => {
  assert.equal(analyzeOriginalWord("אלה", "hebrew", metadata).gematria_total, 36);
  assert.equal(analyzeOriginalWord("אלה", "aramaic", metadata).gematria_total, null);
  assert.equal(summarizeHebrewGematriaTokens([{ language: "aramaic", original: "אלה" }], metadata), null);
  const tokens = [{ language: "hebrew", original: "אלה" }, { language: "aramaic", original: "אלה" }];
  const result = summarizeHebrewGematriaTokens(tokens, metadata);
  assert.equal(result.total, 36);
  assert.equal(result.tokens.length, 1);
});
check("unknown language analyzes neither Greek letters nor marks", () => {
  const result = analyzeOriginalWord("λόγος", "unknown", {});
  assert.deepEqual(result.units, []);
  assert.deepEqual(result.unknown_marks, []);
  assert.equal(result.gematria_total, null);
});
console.log(JSON.stringify({ status: "ok", source_language_cases: passed.length, cases: passed, fixtures: "synthetic metadata and script checks; not packaged-corpus or browser acceptance" }, null, 2));
