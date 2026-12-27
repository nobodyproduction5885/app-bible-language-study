#!/usr/bin/env node
// Deliberate, byte-pinned adoption of the owner's reviewed corpus derivative.
// No downloads, source corrections, releases, user data, Git writes or cleanup.
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { lstat, mkdir, readFile, readdir, realpath, writeFile } from "node:fs/promises";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { REVIEWED_CORPUS as REVIEW } from "../app/src/word-statistics-corpus-catalog.js";
import { acceptCorpusFrequency } from "../app/src/word-statistics-corpus-frequency.js";
import { generateWordStatistics, parseSourceJson } from "../app/tools/generate-word-statistics.mjs";

const REPO = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const APP = join(REPO, "app");
const DATA = join(APP, "data");
const hash = (value) => "sha256:" + createHash("sha256").update(value).digest("hex");
const serialize = (value) => JSON.stringify(value) + "\n";
function requireValue(ok, message) { if (!ok) throw new Error(message); }

export function verifyReviewedBytes(bytes, pin) {
  requireValue(Buffer.isBuffer(bytes) && bytes.length === pin.bytes && hash(bytes) === pin.sha256,
    "reviewed_bytes_mismatch");
  return parseSourceJson(bytes, pin.file);
}

export async function readRegularFile(path, maxBytes = 8 * 1024 * 1024) {
  const full = resolve(path);
  const info = await lstat(full);
  requireValue(info.isFile() && !info.isSymbolicLink() && info.size <= maxBytes &&
    await realpath(dirname(full)) === dirname(full), "nonregular_or_linked_input");
  const bytes = await readFile(full);
  requireValue(bytes.length <= maxBytes, "input_grew_past_limit");
  return bytes;
}

export function planCorpusRegistration(current) {
  requireValue(current?.schema_version === 1 && Array.isArray(current.feature_packs) &&
    Array.isArray(current.packages), "invalid_package_inventory");
  const ids = current.feature_packs.map((pack) => pack.id);
  requireValue(new Set(ids).size === ids.length, "duplicate_feature_pack");
  for (const pin of REVIEW.editions) {
    const source = current.feature_packs.find((pack) => pack.id === pin.source_pack_id);
    requireValue(source?.sha256 === pin.source_revision && source.files === pin.books &&
      JSON.stringify(source.paths) === JSON.stringify(["data/verses/" + pin.id]),
    "source_pack_revision_mismatch");
  }
  const packages = current.packages.filter((pack) => pack.id === "reader-texts");
  requireValue(packages.length === 1 && Array.isArray(packages[0].feature_pack_ids),
    "missing_or_ambiguous_reader_package");
  const definition = {
    id: REVIEW.feature_pack_id,
    label: "Reviewed whole-edition word frequencies",
    description: "Lazy BSB, WLC and Nestle exact-form corpus counts and source-book digest index; partial coverage remains explicit.",
    dependencies: REVIEW.editions.map((pin) => pin.source_pack_id),
    paths: [REVIEW.directory],
    license_note: "Application-derived statistics from the existing source texts. Preserve data/source-manifest.json and NOTICE.md; no source-text redistribution rights are inferred.",
    files: 5,
    bytes: REVIEW.bytes,
    sha256: REVIEW.aggregate_sha256,
  };
  const prior = current.feature_packs.find((pack) => pack.id === definition.id);
  if (prior) {
    for (const [key, value] of Object.entries(definition)) {
      requireValue(JSON.stringify(prior[key]) === JSON.stringify(value),
        "existing_corpus_registration_conflicts");
    }
  }
  const proposed = structuredClone(current);
  if (!prior) proposed.feature_packs.push(definition);
  const target = proposed.packages.find((pack) => pack.id === "reader-texts");
  requireValue(new Set(target.feature_pack_ids).size === target.feature_pack_ids.length,
    "duplicate_reader_feature_reference");
  if (!target.feature_pack_ids.includes(definition.id)) target.feature_pack_ids.push(definition.id);
  return proposed;
}

export function parseDeliveryArgs(args) {
  const options = { reviewDir: null, apply: false, check: false };
  const seen = new Set();
  for (let i = 0; i < args.length; i += 1) {
    const arg = args[i];
    requireValue(["--review-dir", "--apply", "--check"].includes(arg) && !seen.has(arg),
      "unknown_or_duplicate_option");
    seen.add(arg);
    if (arg === "--review-dir") {
      const value = args[++i];
      requireValue(value && !value.startsWith("--"), "missing_review_directory");
      options.reviewDir = value;
    } else if (arg === "--apply") options.apply = true;
    else options.check = true;
  }
  requireValue(options.reviewDir && !(options.apply && options.check), "invalid_delivery_mode");
  return options;
}

async function verifySourceAndOutputs(reviewDir) {
  const directory = resolve(reviewDir);
  requireValue(await realpath(directory) === directory, "linked_review_directory");
  const output = new Map();
  const manifestBytes = await readRegularFile(join(directory, REVIEW.manifest.file));
  const manifest = verifyReviewedBytes(manifestBytes, REVIEW.manifest);
  requireValue(manifest.input_identity === REVIEW.input_identity &&
    manifest.schema === "bibleapp:word-frequency-corpus-manifest:v1" &&
    manifest.editions.length === REVIEW.editions.length, "review_manifest_identity_mismatch");
  output.set(REVIEW.manifest.file, manifestBytes);
  // A new inventory changes the whole audit ID, but not reviewed source bytes.
  // The historical input ID below is retained, never relabeled as a new run.
  const audit = await generateWordStatistics({ dataRoot: DATA,
    editionIds: REVIEW.editions.map((pin) => pin.id) });
  const sourceInputs = new Map(audit.inputs.map((input) => [input.path, input]));
  const sourceIndex = { schema: "bibleapp:corpus-source-books:v1",
    input_identity: REVIEW.input_identity, editions: {} };
  for (const pin of REVIEW.editions) {
    const authority = audit.editions.find((edition) => edition.source.edition_id === pin.id);
    requireValue(authority?.source.source_revision === pin.source_revision &&
      authority.source.counting_profile === pin.counting_profile &&
      authority.status === pin.status && authority.word_occurrences === pin.word_occurrences &&
      authority.counted_word_occurrences === pin.counted_word_occurrences &&
      authority.unavailable_records === pin.unavailable_records,
    "current_source_no_longer_matches_review");
    const bytes = await readRegularFile(join(directory, pin.file));
    const raw = verifyReviewedBytes(bytes, pin);
    const accepted = acceptCorpusFrequency(raw, { source: authority.source,
      expectedBooks: authority.expected_books, inputIdentity: REVIEW.input_identity });
    requireValue(accepted.counted_unique_surface_forms === pin.unique_forms &&
      accepted.books.length === pin.books, "corpus_coverage_mismatch");
    sourceIndex.editions[pin.id] = authority.books.map((book) => {
      const path = "data/verses/" + pin.id + "/" + book.book_id + ".json";
      const input = sourceInputs.get(path);
      requireValue(input?.sha256 === book.sha256, "source_book_hash_disagreement");
      return [book.book_id, input.bytes, input.sha256];
    });
    output.set(pin.file, bytes);
  }
  const indexBytes = Buffer.from(serialize(sourceIndex), "utf8");
  verifyReviewedBytes(indexBytes, REVIEW.source_books);
  output.set(REVIEW.source_books.file, indexBytes);
  const aggregate = createHash("sha256");
  let bytes = 0;
  for (const [name, content] of [...output].sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0)) {
    aggregate.update(REVIEW.directory + "/" + name).update("\0").update(content);
    bytes += content.length;
  }
  requireValue("sha256:" + aggregate.digest("hex") === REVIEW.aggregate_sha256 &&
    bytes === REVIEW.bytes, "derived_pack_aggregate_mismatch");
  return output;
}

async function inspectDestination(outputs, requirePresent) {
  const target = join(APP, REVIEW.directory);
  for (const path of [DATA, join(DATA, "word-frequency"), target]) {
    let info;
    try { info = await lstat(path); } catch (error) {
      if (error.code === "ENOENT") continue;
      throw error;
    }
    requireValue(info.isDirectory() && !info.isSymbolicLink() &&
      await realpath(path) === resolve(path), "linked_or_invalid_destination");
  }
  try {
    const entries = await readdir(target, { withFileTypes: true });
    requireValue(entries.every((entry) => entry.isFile() && !entry.isSymbolicLink() &&
      outputs.has(entry.name)), "unexpected_existing_corpus_files");
  } catch (error) { if (error.code !== "ENOENT") throw error; }
  const absent = [];
  for (const [name, expected] of outputs) {
    const path = join(target, name);
    try {
      const actual = await readRegularFile(path);
      requireValue(actual.equals(expected), "existing_corpus_bytes_conflict");
    } catch (error) {
      if (error.code !== "ENOENT") throw error;
      requireValue(!requirePresent, "missing_staged_corpus_file");
      absent.push([path, expected]);
    }
  }
  return absent;
}

export async function main(args = process.argv.slice(2)) {
  const options = parseDeliveryArgs(args);
  const inventoryPath = join(DATA, "package-manifest.json");
  const distributionPath = join(DATA, "distribution-manifest.json");
  const before = parseSourceJson(await readRegularFile(inventoryPath), "package inventory");
  const distributionBefore = parseSourceJson(await readRegularFile(distributionPath), "distribution");
  const proposed = planCorpusRegistration(before);
  const outputs = await verifySourceAndOutputs(options.reviewDir);
  const absent = await inspectDestination(outputs, options.check);
  if (options.apply) {
    // All source, destination and existing-file checks completed before writes.
    const destination = join(APP, REVIEW.directory);
    await mkdir(destination, { recursive: true });
    requireValue(await realpath(destination) === destination, "destination_changed");
    for (const [path, bytes] of absent) await writeFile(path, bytes, { flag: "wx" });
    if (JSON.stringify(proposed) !== JSON.stringify(before)) {
      await writeFile(inventoryPath, JSON.stringify(proposed, null, 2) + "\n", "utf8");
    }
  }
  if (options.apply || options.check) {
    execFileSync(process.execPath,
      [join(APP, "tools", "refresh-package-inventory.mjs"), ...(options.check ? ["--check"] : [])],
      { cwd: REPO, stdio: "pipe", timeout: 300000, maxBuffer: 2 * 1024 * 1024 });
    const after = parseSourceJson(await readRegularFile(inventoryPath), "updated package inventory");
    requireValue(JSON.stringify(planCorpusRegistration(after)) === JSON.stringify(after),
      "corpus_registration_not_applied");
    for (const source of before.feature_packs.filter((pack) => pack.id !== REVIEW.feature_pack_id)) {
      requireValue(JSON.stringify(after.feature_packs.find((pack) => pack.id === source.id)) ===
        JSON.stringify(source), "unrelated_feature_inventory_changed");
    }
    const distributionAfter = parseSourceJson(await readRegularFile(distributionPath), "updated distribution");
    distributionAfter.package_manifest.content_sha256 = distributionBefore.package_manifest.content_sha256;
    requireValue(JSON.stringify(distributionAfter) === JSON.stringify(distributionBefore),
      "unrelated_distribution_setting_changed");
    await inspectDestination(outputs, true);
  }
  console.log(JSON.stringify({ status: "PASS", mode: options.apply ? "staged" : options.check ? "checked" : "reviewed",
    producer_commit: REVIEW.producer_commit, input_identity: REVIEW.input_identity,
    files: [...outputs.keys()].sort().map((file) => REVIEW.directory + "/" + file),
    aggregate_sha256: REVIEW.aggregate_sha256, bytes: REVIEW.bytes,
    source_files: "UNCHANGED", search_indexes: "UNCHANGED", user_data: "NOT_ACCESSED",
    release: "NOT_PUBLISHED", ui_acceptance: "NOT_RUN",
  }, null, 2));
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch((error) => {
    const reason = error.code && /^[A-Z_]+$/.test(error.code) ? error.code
      : /^[a-z_]+$/.test(error.message || "") ? error.message : "corpus_delivery_validation_failed";
    console.error(JSON.stringify({ status: "FAIL", reason,
      preservation: "Existing source and review files are not cleaned or overwritten; inspect any incomplete staging." }));
    process.exitCode = 1;
  });
}
