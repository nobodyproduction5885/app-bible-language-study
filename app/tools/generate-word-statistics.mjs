#!/usr/bin/env node
// Derive review-only statistics from packaged data. Never writes source/app data.
import { createHash } from "node:crypto";
import { readFile, readdir, lstat, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve, relative, isAbsolute } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { compileWordStatistics, COUNTING_PROFILES } from "../src/word-statistics.js";

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = dirname(APP_ROOT);
const DEFAULT_EDITIONS = ["bsb", "wlc", "nestle"];
const SOURCE_PACKS = { wlc: "source-wlc", wlco: "source-wlco", nestle: "source-nestle-1904", tr94: "source-tr94" };
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const digest = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const plain = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}

/** JSON.parse validates syntax; a separate string-aware scan rejects duplicate keys. */
export function parseSourceJson(bytes, label) {
  let text;
  let result;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
    requireValue(!text.startsWith("\uFEFF"), "BOM is not part of JSON");
    result = JSON.parse(text);
  } catch {
    throw new Error(`${label}: invalid UTF-8/JSON`);
  }
  const stack = [];
  for (let i = 0; i < text.length; i += 1) {
    const char = text[i];
    if (char === '"') {
      const start = i;
      for (i += 1; i < text.length; i += 1) {
        if (text[i] === "\\") i += 1;
        else if (text[i] === '"') break;
      }
      let next = i + 1;
      while (/\s/.test(text[next] || "") && next < text.length) next += 1;
      if (text[next] === ":") {
        const key = JSON.parse(text.slice(start, i + 1));
        const keys = stack.at(-1);
        requireValue(keys instanceof Set && !keys.has(key), `${label}: duplicate JSON key`);
        keys.add(key);
      }
    } else if (char === "{") stack.push(new Set());
    else if (char === "[") stack.push(null);
    else if (char === "}" || char === "]") stack.pop();
    requireValue(stack.length <= 64, `${label}: excessive JSON nesting`);
  }
  return result;
}

function uniqueMap(items, label) {
  requireValue(Array.isArray(items), `${label}: missing array`);
  const map = new Map();
  for (const item of items) {
    requireValue(plain(item) && /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(item.id || "") && !map.has(item.id), `${label}: invalid/duplicate id`);
    map.set(item.id, item);
  }
  return map;
}

export function resolveCountingSources(manifest, provenance, editions, packages, requested = DEFAULT_EDITIONS) {
  const books = [...uniqueMap(manifest.books, "books").keys()];
  // This is the same catalog boundary used by refresh-package-inventory.mjs.
  requireValue(books.length === 66 && books[0] === "genesis" && books[39] === "matthew" && books[65] === "revelation", "Unrecognized book catalog boundary");
  const translations = uniqueMap(manifest.translations, "translations");
  const sources = uniqueMap(manifest.original_language_sources, "original sources");
  const sourceMetadata = uniqueMap(provenance.original_language_sources, "source provenance");
  const textEditions = uniqueMap(editions.editions, "text editions");
  const packs = uniqueMap(packages.feature_packs, "feature packs");
  requireValue(Array.isArray(requested) && requested.length && new Set(requested).size === requested.length, "Empty/duplicate edition selection");
  const ids = requested.length === 1 && requested[0] === "all" ? [...translations.keys(), ...sources.keys()] : requested;
  return [...ids].sort(compare).map((id) => {
    const original = sources.get(id);
    const translation = translations.get(id);
    requireValue(Boolean(original) !== Boolean(translation), `Unknown/ambiguous edition: ${id}`);
    const metadata = original ? sourceMetadata.get(id) : textEditions.get(id);
    requireValue(metadata, `Missing edition metadata: ${id}`);
    const packId = original ? SOURCE_PACKS[id] : `translation-${id}`;
    const pack = packs.get(packId);
    requireValue(pack && Array.isArray(pack.paths) && pack.paths.length === 1 && pack.paths[0] === `data/verses/${id}` && /^sha256:[a-f0-9]{64}$/.test(pack.sha256 || ""), `Invalid source pack identity: ${id}`);
    if (original) {
      requireValue(["old", "new"].includes(original.testament_scope) && metadata.authority === "text" && metadata.witness_id && metadata.versification && metadata.output_path === pack.paths[0], `Incomplete original-source authority: ${id}`);
      requireValue(["wlc", "wlco", "nestle", "tr94"].includes(id), `Unsupported original source: ${id}`);
      if (id === "wlc" || id === "wlco") {
        requireValue(metadata.witness_id === "openbible:wlc" && metadata.representation?.id === original.variant, `Conflicting WLC representation: ${id}`);
      }
    } else {
      requireValue(metadata.language === "en" && metadata.edition_kind === "translation", `Unsupported translation language: ${id}`);
    }
    const expectedBooks = original ? (original.testament_scope === "old" ? books.slice(0, 39) : books.slice(39)) : books;
    requireValue(pack.files === expectedBooks.length && (!original || original.book_count === expectedBooks.length), `Source book coverage mismatch: ${id}`);
    const hebrew = id === "wlc" || id === "wlco";
    return {
      source: {
        edition_id: id, source_id: original ? metadata.witness_id : `translation:${id}`,
        name: metadata.name, source_revision: pack.sha256, feature_pack_id: packId,
        witness_id: original ? metadata.witness_id : null,
        representation: original ? metadata.representation?.id || "packaged-source-text" : "packaged-translation-text",
        reference_system: original ? metadata.versification : `packaged:${id}:verse-keys`,
        language_scope: hebrew ? "Hebrew-script OT (includes Aramaic passages)" : original ? "Greek NT" : "English translation",
        counting_profile: hebrew ? COUNTING_PROFILES.hebrew : original ? COUNTING_PROFILES.greek : COUNTING_PROFILES.english,
        reading_policy: hebrew ? "qere-v1" : null,
        editorial_text_policy: original && !hebrew ? "count-printed-including-bracketed-v1" : null,
        inline_verse_label_policy: id === "drb" ? "exact-source-reference-only-v1" : null,
        rights_reference: "data/source-manifest.json; data/text-editions.json; NOTICE.md",
      },
      expectedBooks,
      expectedVerseRecords: original ? original.verse_count : manifest.counts?.verses_by_translation?.[id],
      expectedChapterRecords: original ? original.chapter_count : null,
      oldTestamentBooks: books.slice(0, 39),
    };
  });
}

async function readInput(root, logicalPath, inputs) {
  requireValue(/^[a-zA-Z0-9_./-]+$/.test(logicalPath) && !logicalPath.split("/").some((part) => !part || part === "." || part === ".."), "Unsafe logical input path");
  const path = join(root, logicalPath);
  let info;
  try {
    info = await lstat(path);
    requireValue(info.isFile() && !info.isSymbolicLink() && await realpath(dirname(path)) === dirname(path), "Nonregular or linked input");
    requireValue(info.size <= 32 * 1024 * 1024, "Input exceeds limit");
  } catch {
    throw new Error(`${logicalPath}: missing, linked or invalid input`);
  }
  const bytes = await readFile(path);
  const record = { path: `data/${logicalPath}`, bytes: bytes.length, sha256: digest(bytes) };
  inputs.push(record);
  return { bytes, data: parseSourceJson(bytes, record.path), sha256: record.sha256 };
}

function compactEdition(statistics) {
  return { ...statistics, books: statistics.books.map((book) => ({ ...book,
    chapters: book.chapters.map((chapter) => ({ ...chapter,
      // [source verse, count/null, excluded markers, optional diagnostics, optional annotation summary]
      verses: chapter.verses.map((verse) => {
        const row = [verse.verse, verse.word_occurrences, verse.excluded_markers];
        const annotations = Object.fromEntries(
          Object.entries(verse.source_annotations || {}).filter(([, count]) => count > 0),
        );
        if (verse.diagnostics.length || Object.keys(annotations).length) {
          row.push(verse.diagnostics);
        }
        if (Object.keys(annotations).length) row.push(annotations);
        return row;
      }),
    })),
  })) };
}

export async function generateWordStatistics({ dataRoot = join(APP_ROOT, "data"), editionIds = DEFAULT_EDITIONS } = {}) {
  const root = await realpath(resolve(dataRoot));
  const inputs = [];
  const [manifest, provenance, textEditions, packages] = await Promise.all(
    ["manifest.json", "source-manifest.json", "text-editions.json", "package-manifest.json"].map(async (path) => (await readInput(root, path, inputs)).data),
  );
  const definitions = resolveCountingSources(manifest, provenance, textEditions, packages, editionIds);
  const results = [];
  for (const definition of definitions) {
    const id = definition.source.edition_id;
    const sourceDirectory = join(root, "verses", id);
    const expectedFiles = definition.expectedBooks.map((book) => `${book}.json`).sort(compare);
    let entries;
    try {
      requireValue(await realpath(sourceDirectory) === sourceDirectory, "Linked source directory");
      entries = await readdir(sourceDirectory, { withFileTypes: true });
    } catch {
      throw new Error(`data/verses/${id}: unavailable source directory`);
    }
    requireValue(entries.every((entry) => entry.isFile() && !entry.isSymbolicLink()) && JSON.stringify(entries.map((entry) => entry.name).sort(compare)) === JSON.stringify(expectedFiles), `data/verses/${id}: missing/extra/nonregular source files`);
    const packHash = createHash("sha256");
    const books = [];
    for (const filename of expectedFiles) {
      const logicalPath = `verses/${id}/${filename}`;
      const input = await readInput(root, logicalPath, inputs);
      requireValue(input.data?.book?.id === filename.slice(0, -5), `data/${logicalPath}: book identity mismatch`);
      // Same sorted path + NUL + exact bytes identity as existing package inventory.
      packHash.update(`data/${logicalPath}`).update("\0").update(input.bytes);
      books.push({ data: input.data, sha256: input.sha256,
        testament: definition.oldTestamentBooks.includes(input.data.book.id) ? "old" : "new" });
    }
    requireValue(`sha256:${packHash.digest("hex")}` === definition.source.source_revision, `data/verses/${id}: source pack digest mismatch; do not refresh away this failure`);
    results.push(compactEdition(compileWordStatistics({ ...definition, books })));
  }
  inputs.sort((a, b) => compare(a.path, b.path));
  const implementations = [];
  for (const path of ["app/src/word-statistics.js", "app/src/word-statistics-source-text.js",
    "app/tools/generate-word-statistics.mjs"]) {
    const bytes = await readFile(join(REPO_ROOT, path));
    implementations.push({ path, sha256: digest(bytes) });
  }
  return {
    schema: "bibleapp:word-statistics-review:v2",
    generation_status: "complete",
    publication_readiness: results.every((edition) => edition.status === "complete") ? "review_required" : "blocked",
    reference_policy: "source-native only; no canonical/interlinear correspondence inferred",
    verse_tuple: ["source_verse", "word_occurrences_or_null", "excluded_markers",
      "optional_diagnostics", "optional_source_annotations"],
    input_identity: digest(JSON.stringify(inputs)), inputs, implementations, editions: results,
  };
}

export function parseArguments(args) {
  const options = { editionIds: DEFAULT_EDITIONS, check: false, output: null };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const key = args[i];
    requireValue(["--editions", "--data-root", "--output", "--check"].includes(key) && !seen.has(key), "Unknown/duplicate option");
    seen.add(key);
    if (key === "--check") options.check = true;
    else {
      const value = args[++i];
      requireValue(value && !value.startsWith("--"), `Missing ${key} value`);
      if (key === "--editions") options.editionIds = value.split(",");
      else if (key === "--data-root") options.dataRoot = value;
      else options.output = value;
    }
  }
  requireValue(!options.check || options.output, "--check requires --output");
  return options;
}

async function externalOutputPath(output, dataRoot) {
  const path = resolve(output);
  const parent = await realpath(dirname(path));
  requireValue(parent === dirname(path), "Output parent must not be a symbolic link");
  for (const root of [await realpath(REPO_ROOT), await realpath(resolve(dataRoot || join(APP_ROOT, "data")))]) {
    const child = relative(root, path);
    requireValue(child.startsWith(`..${process.platform === "win32" ? "\\" : "/"}`) || isAbsolute(child), "Output must remain outside repository and source data");
  }
  return path;
}

export async function main(args = process.argv.slice(2)) {
  const options = parseArguments(args);
  const output = options.output ? await externalOutputPath(options.output, options.dataRoot) : null;
  const report = await generateWordStatistics(options);
  const serialized = `${JSON.stringify(report)}\n`;
  if (output && options.check) {
    const info = await lstat(output);
    requireValue(info.isFile() && !info.isSymbolicLink(), "Check target must be a regular file");
    requireValue(await readFile(output, "utf8") === serialized, "Word statistics differ; check made no writes");
  } else if (output) {
    await writeFile(output, serialized, { encoding: "utf8", flag: "wx" });
  } else {
    process.stdout.write(serialized);
    return;
  }
  process.stdout.write(`${JSON.stringify({ generation_status: report.generation_status,
    check: options.check ? "PASS" : "NOT_RUN", publication_readiness: report.publication_readiness,
    input_identity: report.input_identity,
    editions: report.editions.map(({ source, status, word_occurrences, counted_word_occurrences, unavailable_records, coverage_issues }) => ({ edition_id: source.edition_id, status, word_occurrences, counted_word_occurrences, unavailable_records, coverage_issues })) }, null, 2)}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Do not expose source text, private filesystem paths or a stack trace.
    console.error(JSON.stringify({ generation_status: "failed", error: error.code || error.message }));
    process.exitCode = 1;
  });
}
