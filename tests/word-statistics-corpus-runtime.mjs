#!/usr/bin/env node
import test from "node:test";
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash, webcrypto } from "node:crypto";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { REVIEWED_CORPUS, reviewedCorpusEdition } from
  "../app/src/word-statistics-corpus-catalog.js";
import { selectStudyWordSources } from "../app/src/word-statistics-study.js";
import {
  loadReviewedCorpusFrequency, reconcileCorpusBookOccurrences,
  trustedCorpusSource, verifyReviewedCorpusJson,
} from "../app/src/word-statistics-corpus-runtime.js";

const appRoot = resolve(fileURLToPath(new URL("../app/", import.meta.url)));
const dataRoot = join(appRoot, "data");
const read = async (path) => JSON.parse(await readFile(join(dataRoot, path), "utf8"));
const sha = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const [manifest, inventory, provenance] = await Promise.all([
  read("manifest.json"), read("package-manifest.json"), read("source-manifest.json"),
]);
const data = {
  bsb: { bookId: "john", translationId: "bsb", word: "Word" },
  nestle: { bookId: "john", translationId: "bsb", word: "Λόγος" },
  wlc: { bookId: "genesis", translationId: "bsb", word: "בְּרֵאשִׁ֖ית" },
};
function sourceFor(id, overrides = {}) {
  const item = data[id];
  const original = selectStudyWordSources({
    manifest, inventory, provenance,
    translationId: item.translationId, bookId: item.bookId,
  }).find((source) => source.id === id);
  assert.ok(original, "Missing " + id + " source fixture");
  return { ...original, ...overrides };
}
const fetchJson = (path) => read(path.replace(/^(?:\.\/)?data\//, ""));
const load = (id, overrides = {}) => loadReviewedCorpusFrequency({
  source: sourceFor(id), manifest, inventory,
  fetchJson, cryptoObject: webcrypto, dataRoot: "data", ...overrides,
});

test("review catalog and real manifest are revision-bound and per-edition", () => {
  assert.deepEqual(REVIEWED_CORPUS.editions.map((item) => item.id),
    ["bsb", "nestle", "wlc"]);
  assert.equal(reviewedCorpusEdition("kjv"), null);
  const pack = inventory.feature_packs.find((item) =>
    item.id === REVIEWED_CORPUS.feature_pack_id);
  assert.equal(pack.sha256, REVIEWED_CORPUS.aggregate_sha256);
  assert.equal(pack.files, 5);
  assert.equal(pack.bytes, REVIEWED_CORPUS.bytes);
  assert.equal(sourceFor("wlc").witness_id, "openbible:wlc");
  assert.equal(sourceFor("nestle").witness_id, "openbible:nestle-1904");
  assert.equal(sourceFor("bsb").witness_id, null);
});

test("canonical JSON digest validates reviewed raw file identities", async () => {
  for (const id of ["bsb", "nestle", "wlc"]) {
    const pin = reviewedCorpusEdition(id);
    const rawBytes = await readFile(join(dataRoot, "word-frequency/v1", pin.file));
    const parsed = JSON.parse(rawBytes.toString("utf8"));
    assert.equal(rawBytes.length, pin.bytes);
    assert.equal(sha(rawBytes), pin.sha256);
    assert.strictEqual(await verifyReviewedCorpusJson(parsed, pin, webcrypto), parsed);
    assert.equal(Buffer.from(JSON.stringify(parsed) + "\n").equals(rawBytes), true);
  }
});

test("loads accepted Bible/Greek NT and partial WLC OT without fallback", async () => {
  for (const [id, expectedWords, wordsStatus, bookCount] of [
    ["bsb", 726400, "complete", 66],
    ["nestle", 137637, "complete", 27],
    ["wlc", 305421, "partial", 39],
  ]) {
    const result = await load(id);
    assert.equal(result.pack.source.edition_id, id);
    assert.equal(result.expectedBooks.length, bookCount);
    assert.equal(result.pack.counted_word_occurrences, expectedWords);
    assert.equal(result.pack.status, wordsStatus);
    assert.equal(result.pack.word_occurrences, id === "wlc" ? null : expectedWords);
    assert.equal(result.pack.input_identity, REVIEWED_CORPUS.input_identity);
    assert.equal(result.sourceBooks.length, bookCount);
  }
  const wlc = await load("wlc");
  assert.equal(wlc.pack.unavailable_records, 3);
  assert.equal(wlc.pack.unique_surface_forms, null);
  assert.equal(wlc.rank({ limit: 5 }).status, "partial");
});

test("ranked exact forms and book postings reconcile to source verse occurrences", async () => {
  for (const id of ["bsb", "nestle", "wlc"]) {
    const result = await load(id);
    const word = data[id].word;
    const form = result.find({ surface: word });
    assert.equal(form.edition_id, id);
    assert.equal(form.source_revision, reviewedCorpusEdition(id).source_revision);
    assert.equal(form.status, id === "wlc" ? "partial" : "complete");
    const bookId = data[id].bookId;
    assert.equal(result.pack.forms.find((entry) => entry[0] === word)?.[2]
      .some((entry) => entry[0] === bookId), true);
    const sourceBook = await read("verses/" + id + "/" + bookId + ".json");
    const rows = reconcileCorpusBookOccurrences(result, {
      bookId, book: sourceBook, surface: word,
    });
    assert.ok(rows.counted_matching_occurrences > 0);
    assert.equal(rows.returned_occurrences.every((row) =>
      sourceBook.chapters[row.chapter][row.verse].slice(row.start, row.end) === row.surface),
    true);
  }
});

test("missing and foreign pack/source authority fail before any fetch", async () => {
  for (const corrupt of [
    { ...sourceFor("bsb"), source_revision: "sha256:" + "1".repeat(64) },
    { ...sourceFor("bsb"), counting_profile: "unknown" },
    { ...sourceFor("bsb"), witness_id: "fake:original" },
  ]) {
    let called = false;
    await assert.rejects(loadReviewedCorpusFrequency({
      source: corrupt, manifest, inventory,
      fetchJson: async () => { called = true; return null; },
    }));
    assert.equal(called, false);
  }
  await assert.rejects(load("bsb", {
    inventory: { ...inventory, feature_packs: inventory.feature_packs.filter(
      (pack) => pack.id !== REVIEWED_CORPUS.feature_pack_id) },
  }), /corpus_distribution_identity_unavailable/);
  await assert.rejects(loadReviewedCorpusFrequency({
    source: { id: "kjv", status: "available" }, manifest, inventory, fetchJson,
  }), /corpus_edition_not_reviewed/);
});

test("missing WebCrypto or altered input/edition bytes is unavailable, not a fallback", async () => {
  await assert.rejects(load("bsb", { cryptoObject: null }),
    /corpus_hash_verification_unavailable/);
  const wrongManifest = async (path) => {
    const value = await fetchJson(path);
    if (path.endsWith("/manifest.json")) return { ...value,
      input_identity: "sha256:" + "a".repeat(64) };
    return value;
  };
  await assert.rejects(load("bsb", { fetchJson: wrongManifest }),
    /corpus_canonical_digest_mismatch/);
  // Preserve canonical byte length so the altered edition reaches SHA verification.
  const corrupted = async (path) => {
    const value = await fetchJson(path);
    if (path.endsWith("/bsb.json")) return { ...value,
      counted_word_occurrences: value.counted_word_occurrences + 1 };
    return value;
  };
  await assert.rejects(load("bsb", { fetchJson: corrupted }),
    /corpus_canonical_digest_mismatch/);
  // A shortened edition must fail at the earlier canonical byte-length check.
  const shortened = async (path) => {
    const value = await fetchJson(path);
    if (path.endsWith("/bsb.json")) return { ...value, counted_word_occurrences: 2 };
    return value;
  };
  await assert.rejects(load("bsb", { fetchJson: shortened }),
    /corpus_canonical_byte_length_mismatch/);
  const missingIndex = async (path) => {
    const value = await fetchJson(path);
    if (path.endsWith("/source-books.json")) return { ...value, editions: {} };
    return value;
  };
  await assert.rejects(load("bsb", { fetchJson: missingIndex }),
    /corpus_canonical_byte_length_mismatch/);
});

test("book drift or wrong edition refuses corpus drilldown rather than fabricating a verse", async () => {
  const result = await load("bsb");
  const john = await read("verses/bsb/john.json");
  const changed = structuredClone(john);
  changed.chapters["1"]["1"] += " Word";
  assert.throws(() => reconcileCorpusBookOccurrences(result, {
    bookId: "john", book: changed, surface: "Word",
  }), /source_book_word_count_drift|source_book_form_occurrence_drift/);
  assert.throws(() => reconcileCorpusBookOccurrences(result, {
    bookId: "genesis", book: john, surface: "Word",
  }), /source_book_word_count_drift/);
  assert.throws(() => reconcileCorpusBookOccurrences(result, {
    bookId: "foreign", book: john, surface: "Word",
  }), /unavailable_corpus_source_book/);
});

test("Study scope is opt-in, source-qualified, and never installs a new Reader route", async () => {
  const [view, disclosure, style] = await Promise.all([
    readFile(new URL("../app/src/views/word-statistics-study-view.js", import.meta.url), "utf8"),
    readFile(new URL("../app/src/views/word-statistics-corpus-view.js", import.meta.url), "utf8"),
    readFile(new URL("../app/styles-study.css", import.meta.url), "utf8"),
  ]);
  assert.match(view, /createStudyCorpusFrequencyDisclosure/);
  assert.match(disclosure, /details.addEventListener\("toggle"/);
  assert.match(disclosure, /loadReviewedCorpusFrequency/);
  assert.match(disclosure, /reconcileCorpusBookOccurrences/);
  assert.match(disclosure, /stillCurrent\(\)/);
  assert.match(disclosure, /source-native/);
  assert.match(style, /\.word-corpus-disclosure/);
  assert.doesNotMatch(disclosure, /innerHTML|localStorage|indexedDB|setVerseDraft/);
});
