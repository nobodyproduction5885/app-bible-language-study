#!/usr/bin/env node
// Offline, read-only source audit -> compact exact surface corpus derivatives.
// Output is always external/review-only, never an automatic package publication.
import { createHash } from "node:crypto";
import { lstat, readFile, realpath, writeFile } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateWordStatistics, parseSourceJson } from "./generate-word-statistics.mjs";
import { compileWordFrequency, summarizeWordFrequencyBook } from "../src/word-statistics-frequency.js";
import { assembleCorpusFrequency, CORPUS_FREQUENCY_MANIFEST_SCHEMA } from "../src/word-statistics-corpus-frequency.js";

const APP_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const REPO_ROOT = dirname(APP_ROOT);
const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const digest = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
function ensure(ok, message) { if (!ok) throw new Error(message); }
const validId = (id) => /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(id || "");
function stringify(object) { return JSON.stringify(object) + "\n"; }

/** Uses the existing verified word-statistics audit as the authoritative input
 * inventory, and independently checks every byte on the second reading. */
export async function generateCorpusFrequency({
  dataRoot = join(APP_ROOT, "data"), editionIds = ["bsb", "wlc", "nestle"],
} = {}) {
  const sourceRoot = await realpath(resolve(dataRoot));
  const audit = await generateWordStatistics({ dataRoot: sourceRoot, editionIds });
  const byFile = new Map(audit.inputs.map((entry) => [entry.path, entry.sha256]));
  const packs = [];
  for (const edition of audit.editions) {
    const id = edition.source.edition_id;
    const summaries = [];
    for (const book of edition.books) {
      ensure(validId(id) && validId(book.book_id), "Invalid source book identity");
      const logical = `data/verses/${id}/${book.book_id}.json`;
      const path = join(sourceRoot, "verses", id, `${book.book_id}.json`);
      const info = await lstat(path);
      ensure(info.isFile() && !info.isSymbolicLink() && info.size <= 32 * 1024 * 1024 &&
        await realpath(dirname(path)) === dirname(path), "Changed/linked source file");
      const bytes = await readFile(path);
      ensure(digest(bytes) === book.sha256 && digest(bytes) === byFile.get(logical),
        "Source bytes changed after verified audit; refuse derived output");
      const data = parseSourceJson(bytes, logical);
      const index = compileWordFrequency({
        source: {
          id, status: "available", book_id: book.book_id,
          source_revision: edition.source.source_revision,
          counting_profile: edition.source.counting_profile,
          reading_policy: edition.source.reading_policy,
          witness_id: edition.source.witness_id,
          reference_system: edition.source.reference_system,
          representation: edition.source.representation,
        },
        book: data,
        bookId: book.book_id,
      });
      ensure(index?.schema === "bibleapp:word-frequency-book:v1", "Invalid compiled source book");
      const summary = summarizeWordFrequencyBook(index);
      ensure(summary?.schema === "bibleapp:word-frequency-book-summary:v1" &&
        summary.status === book.status &&
        summary.word_occurrences === book.word_occurrences &&
        summary.counted_word_occurrences === book.counted_word_occurrences &&
        summary.requested_records === book.requested_records &&
        summary.unavailable_records === book.unavailable_records,
      "Source count and exact form summary do not reconcile");
      summaries.push(summary);
    }
    const pack = assembleCorpusFrequency({
      source: edition.source, expectedBooks: edition.expected_books,
      bookSummaries: summaries, inputIdentity: audit.input_identity,
    });
    ensure(pack.status === edition.status &&
      pack.word_occurrences === edition.word_occurrences &&
      pack.counted_word_occurrences === edition.counted_word_occurrences &&
      pack.requested_records === edition.requested_records &&
      pack.unavailable_records === edition.unavailable_records,
    "Corpus word totals differ from qualified counting report");
    const body = stringify(pack);
    packs.push({ id, pack, body, sha256: digest(body), bytes: Buffer.byteLength(body) });
  }
  const generatorFiles = [
    "app/src/word-statistics-frequency.js",
    "app/src/word-statistics-corpus-frequency.js",
    "app/tools/generate-corpus-word-frequency.mjs",
  ];
  const implementations = await Promise.all(generatorFiles.map(async path => ({
    path, sha256: digest(await readFile(join(REPO_ROOT, path))),
  })));
  const manifest = {
    schema: CORPUS_FREQUENCY_MANIFEST_SCHEMA,
    generation_status: "complete",
    publication_readiness: packs.every(x => x.pack.status === "complete")
      ? "review_required" : "blocked",
    input_identity: audit.input_identity,
    source_audit_schema: audit.schema,
    counting_implementations: audit.implementations,
    frequency_implementations: implementations,
    normalization_profile: "surface-exact-v1",
    reference_policy: "edition-local book postings; exact verse locators require source book",
    editions: packs.map((x) => ({
      edition_id: x.id, file: x.id + ".json", sha256: x.sha256, bytes: x.bytes,
      source_revision: x.pack.source.source_revision,
      counting_profile: x.pack.source.counting_profile,
      status: x.pack.status, word_occurrences: x.pack.word_occurrences,
      counted_word_occurrences: x.pack.counted_word_occurrences,
      unavailable_records: x.pack.unavailable_records,
      counted_unique_surface_forms: x.pack.counted_unique_surface_forms,
    })),
  };
  return { manifest, packs };
}

export function parseCorpusFrequencyArgs(args = []) {
  const options = { editionIds: ["bsb", "wlc", "nestle"], check: false,
    dataRoot: undefined, outputDir: null };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const flag = args[i];
    ensure(["--editions", "--data-root", "--output-dir", "--check"].includes(flag) &&
      !seen.has(flag), "Unknown/duplicate option");
    seen.add(flag);
    if (flag === "--check") options.check = true;
    else {
      const value = args[++i];
      ensure(typeof value === "string" && value && !value.startsWith("--"),
        "Missing option value");
      if (flag === "--editions") options.editionIds = value.split(",");
      else if (flag === "--data-root") options.dataRoot = value;
      else options.outputDir = value;
    }
  }
  ensure(options.outputDir, "Explicit external --output-dir required");
  ensure(!options.check || options.outputDir, "Check requires output directory");
  return options;
}

async function externalDir(path, dataRoot) {
  const full = resolve(path);
  const actual = await realpath(full);
  ensure(actual === full, "Derived output must not be linked");
  for (const protectedRoot of [
    await realpath(REPO_ROOT), await realpath(resolve(dataRoot || join(APP_ROOT, "data"))),
  ]) {
    const child = relative(protectedRoot, full);
    ensure(child.startsWith(".." + (process.platform === "win32" ? "\\" : "/")) ||
      isAbsolute(child), "Output must be outside the repo and Scripture data");
  }
  return full;
}

export async function main(args = process.argv.slice(2)) {
  const options = parseCorpusFrequencyArgs(args);
  const outputDir = await externalDir(options.outputDir, options.dataRoot);
  const result = await generateCorpusFrequency(options);
  const outputs = [
    ...result.packs.map(({ id, body }) => ({ file: id + ".json", body })),
    { file: "manifest.json", body: stringify(result.manifest) },
  ];
  // All filenames and checks are decided before the first output write.
  const paths = outputs.map(row => join(outputDir, row.file));
  for (const path of paths) {
    let existing = null;
    try { existing = await lstat(path); } catch (error) {
      if (error.code !== "ENOENT") throw error;
    }
    if (options.check) {
      ensure(existing?.isFile() && !existing.isSymbolicLink(),
        "Missing/linked review output");
    } else {
      ensure(!existing, "Review output already exists; never overwrite");
    }
  }
  for (let i = 0; i < outputs.length; i += 1) {
    if (options.check) {
      ensure((await readFile(paths[i], "utf8")) === outputs[i].body,
        "Word frequency review output mismatch (no writes)");
    } else {
      await writeFile(paths[i], outputs[i].body, { flag: "wx", encoding: "utf8" });
    }
  }
  const report = {
    generation_status: result.manifest.generation_status,
    check: options.check ? "PASS" : "NOT_RUN",
    publication_readiness: result.manifest.publication_readiness,
    input_identity: result.manifest.input_identity,
    editions: result.manifest.editions.map(({ edition_id, status, word_occurrences,
      counted_word_occurrences, unavailable_records, counted_unique_surface_forms, bytes, sha256 }) =>
      ({ edition_id, status, word_occurrences, counted_word_occurrences,
        unavailable_records, counted_unique_surface_forms, bytes, sha256 })),
  };
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    // Never print private absolute filesystem paths or source-text excerpts.
    const reason = typeof error?.code === "string" && /^[A-Z_]+$/.test(error.code)
      ? error.code : "source_or_output_validation_failed";
    console.error(JSON.stringify({ generation_status: "failed", reason }));
    process.exitCode = 1;
  });
}
