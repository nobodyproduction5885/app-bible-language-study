#!/usr/bin/env node

import { createHash } from "node:crypto";
import { readFileSync, readdirSync, realpathSync } from "node:fs";
import { resolve, relative, isAbsolute, sep } from "node:path";
import { fileURLToPath } from "node:url";

// Diagnostic only. This tool does not generate tokens, align witnesses, alter
// reference data, or grant citation authority to an existing display mapping.
export const INTERLINEAR_FIELDS = Object.freeze([
  "token_index", "original", "transliteration", "morphology", "strong_code",
  "strong_number", "english", "gloss", "language",
]);
const idPattern = /^[a-z0-9]+(?:_[a-z0-9]+)*$/;
const positiveKey = value => /^[1-9]\d*$/.test(value) && Number.isSafeInteger(Number(value));
const hash = bytes => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const record = value => value !== null && typeof value === "object" && !Array.isArray(value);
function requireValue(condition, message) {
  if (!condition) throw new TypeError("Language Study source audit: " + message);
}
function counters() {
  return { chapters: 0, groups: 0, rows: 0, nine_field_rows: 0,
    unrecognized_rows: 0, invalid_token_indexes: 0, duplicate_token_indexes: 0,
    empty_original_fields: 0, nonstring_original_fields: 0,
    original_with_hebrew_letters: 0, original_with_greek_letters: 0,
    original_with_neither_script: 0, original_equals_transliteration: 0 };
}

export function inspectInterlinearBook(book, expectedBookId) {
  requireValue(typeof expectedBookId === "string" && idPattern.test(expectedBookId) && book?.book?.id === expectedBookId,
    "book identity mismatch");
  requireValue(record(book.chapters), "missing chapters for " + expectedBookId);
  const result = { book_id: expectedBookId, counts: counters(), declared_languages: {} };
  for (const [chapter, groups] of Object.entries(book.chapters)) {
    requireValue(positiveKey(chapter) && record(groups), "unsupported chapter in " + expectedBookId);
    result.counts.chapters += 1;
    for (const [anchor, rows] of Object.entries(groups)) {
      requireValue(positiveKey(anchor) && Array.isArray(rows), "unsupported group in " + expectedBookId);
      result.counts.groups += 1;
      const indexes = new Set();
      for (const row of rows) {
        result.counts.rows += 1;
        if (!Array.isArray(row) || row.length !== INTERLINEAR_FIELDS.length) {
          result.counts.unrecognized_rows += 1;
          continue; // Never interpret an unknown layout as a verified token.
        }
        result.counts.nine_field_rows += 1;
        const [index, original, transliteration, , , , , , language] = row;
        if (!Number.isSafeInteger(index) || index < 1) result.counts.invalid_token_indexes += 1;
        else {
          if (indexes.has(index)) result.counts.duplicate_token_indexes += 1;
          indexes.add(index); // Same index in a different group is a distinct occurrence.
        }
        const languageKey = ["hebrew", "greek", "aramaic"].includes(language) ? language : "other_or_missing";
        result.declared_languages[languageKey] = (result.declared_languages[languageKey] || 0) + 1;
        if (typeof original !== "string") { result.counts.nonstring_original_fields += 1; continue; }
        if (!original.length) { result.counts.empty_original_fields += 1; continue; }
        // Character observations only: script is not a language or witness classifier.
        const hebrew = /\p{Script=Hebrew}/u.test(original), greek = /\p{Script=Greek}/u.test(original);
        if (hebrew) result.counts.original_with_hebrew_letters += 1;
        if (greek) result.counts.original_with_greek_letters += 1;
        if (!hebrew && !greek) result.counts.original_with_neither_script += 1;
        if (original === transliteration) result.counts.original_equals_transliteration += 1;
      }
    }
  }
  return result;
}

export function auditLanguageStudyCitationSources(repoRoot = fileURLToPath(new URL("../", import.meta.url))) {
  const root = realpathSync(repoRoot), inputs = [];
  function sourcePath(path) {
    const absolute = realpathSync(resolve(root, path));
    const within = relative(root, absolute);
    requireValue(within !== ".." && !within.startsWith(".." + sep) && !isAbsolute(within), "input escapes repository: " + path);
    return absolute;
  }
  function readJson(path) {
    const bytes = readFileSync(sourcePath(path));
    inputs.push({ path, bytes: bytes.length, sha256: hash(bytes) });
    try { return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes)); }
    catch { throw new TypeError("Language Study source audit: invalid UTF-8/JSON in " + path); }
  }
  const manifest = readJson("app/data/manifest.json");
  const sourceManifest = readJson("app/data/source-manifest.json");
  const packageManifest = readJson("app/data/package-manifest.json");
  requireValue(Array.isArray(manifest?.books) && manifest.books.length > 0, "missing book catalog");
  requireValue(Array.isArray(sourceManifest?.original_language_sources), "missing source registrations");
  requireValue(Array.isArray(packageManifest?.feature_packs), "missing package inventory");
  const ids = manifest.books.map(book => book?.id);
  requireValue(ids.every(id => typeof id === "string" && idPattern.test(id)) && new Set(ids).size === ids.length,
    "unsafe or duplicate book catalog identity");
  const expectedFiles = new Set(ids.map(id => id + ".json"));
  const unexpectedFiles = readdirSync(sourcePath("app/data/interlinear/books"))
    .filter(name => name.endsWith(".json") && !expectedFiles.has(name)).sort();
  const books = ids.slice().sort().map(id => inspectInterlinearBook(readJson("app/data/interlinear/books/" + id + ".json"), id));
  const total = counters();
  const languages = {};
  for (const book of books) {
    for (const key of Object.keys(total)) total[key] += book.counts[key];
    for (const [key, count] of Object.entries(book.declared_languages)) languages[key] = (languages[key] || 0) + count;
  }
  inputs.sort((a, b) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0);
  const registrations = sourceManifest.original_language_sources.map(source => {
    requireValue(record(source) && typeof source.id === "string", "invalid source registration");
    return { id: source.id, witness_id: source.witness_id ?? null,
      versification: source.versification ?? null, authority: source.authority ?? null,
      source_token_namespace: source.source_token_namespace ?? null };
  }).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const packs = packageManifest.feature_packs.filter(pack => ["hebrew-interlinear", "greek-interlinear"].includes(pack?.id))
    .map(pack => ({ id: pack.id, sha256: pack.sha256 ?? null, paths: pack.paths ?? null }))
    .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const schemaReview = total.unrecognized_rows + total.invalid_token_indexes + total.duplicate_token_indexes +
    total.nonstring_original_fields + unexpectedFiles.length > 0;
  return {
    schema_version: 1, audit_id: "language-study-citation-sources-v1",
    audit_status: schemaReview ? "input_review_required" : "complete",
    citation_readiness: "not_established",
    limitations: [
      "The nine-field interlinear tuple has no witness ID, witness revision, source-native reference, or reviewed occurrence alignment.",
      "Manifest witness/text registrations and pack hashes identify resources; they do not attach a displayed interlinear token to a witness occurrence.",
      "Script characters and original/transliteration equality are observations, not language correction, source authenticity, or citation eligibility.",
      "This audit does not validate word-map or inferred verse assignments and never authorizes source-token/span capture.",
    ],
    summary: { books: books.length, ...total, declared_languages: languages },
    interlinear_fields: INTERLINEAR_FIELDS, source_registrations: registrations,
    interlinear_packs: packs, unexpected_book_files: unexpectedFiles,
    input_digest: hash(JSON.stringify(inputs)), inputs, books,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    requireValue(process.argv.length === 2, "no arguments supported; audit the checkout containing this script");
    const result = auditLanguageStudyCitationSources();
    console.log(JSON.stringify(result, null, 2));
    process.exitCode = result.audit_status === "complete" ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
