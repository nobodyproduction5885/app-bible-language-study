#!/usr/bin/env node
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, stat, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { compileWordFrequency, summarizeWordFrequencyBook } from "../app/src/word-statistics-frequency.js";
import { COUNTING_PROFILES } from "../app/src/word-statistics.js";
import { assembleCorpusFrequency, acceptCorpusFrequency,
  findCorpusForm, rankCorpusForms, CORPUS_FREQUENCY_SCHEMA } from
  "../app/src/word-statistics-corpus-frequency.js";
import { generateCorpusFrequency, parseCorpusFrequencyArgs } from
  "../app/tools/generate-corpus-word-frequency.mjs";

const H = "sha256:" + "b".repeat(64);
const I = "sha256:" + "a".repeat(64);
const SCRIPT = fileURLToPath(new URL("../app/tools/generate-corpus-word-frequency.mjs", import.meta.url));
const hash = (bytes) => "sha256:" + createHash("sha256").update(bytes).digest("hex");
const ids = Array.from({ length: 66 }, (_, i) => i === 0 ? "genesis" :
  i === 39 ? "matthew" : i === 65 ? "revelation" : "book_" + i);
const source = {
  edition_id: "bsb", source_revision: H,
  counting_profile: COUNTING_PROFILES.english,
  reading_policy: null, witness_id: null,
  reference_system: "packaged:bsb:verse-keys",
  representation: "packaged-translation-text",
  name: "BSB", source_id: "translation:bsb",
  language_scope: "English translation", rights_reference: "NOTICE.md",
};
function summary(bookId, chapters, src = source) {
  const index = compileWordFrequency({
    source: {
      id: src.edition_id, book_id: bookId, status: "available",
      source_revision: src.source_revision, counting_profile: src.counting_profile,
      reading_policy: src.reading_policy, witness_id: src.witness_id,
      reference_system: src.reference_system, representation: src.representation,
    },
    book: { book: { id: bookId }, translation: { id: src.edition_id }, chapters },
    bookId,
  });
  return summarizeWordFrequencyBook(index);
}
function assemble(bookSummaries, books = ["genesis", "matthew"]) {
  return assembleCorpusFrequency({
    source, bookSummaries, expectedBooks: books, inputIdentity: I,
  });
}
function accept(raw, books = ["genesis", "matthew"], src = source) {
  return acceptCorpusFrequency(raw, { source: src, expectedBooks: books, inputIdentity: I });
}

test("two books aggregate exact repeat counts and retain book order without verse text", () => {
  const pack = assemble([
    summary("matthew", { "1": { "1": "Word Word." } }),
    summary("genesis", { "1": { "1": "Word word." } }),
  ]);
  const accepted = accept(pack);
  assert.equal(pack.schema, CORPUS_FREQUENCY_SCHEMA);
  assert.equal(accepted.word_occurrences, 4);
  assert.equal(accepted.unique_surface_forms, 2);
  const rank = rankCorpusForms(accepted);
  assert.deepEqual(rank.forms.map(({ surface, known_occurrences }) => [surface, known_occurrences]),
    [["Word", 3], ["word", 1]]);
  const match = findCorpusForm(accepted, { surface: "Word" });
  assert.equal(match.matched_occurrences, 3);
  assert.deepEqual(match.books.map(({ book_id, counted_matching_occurrences }) =>
    [book_id, counted_matching_occurrences]), [["genesis", 1], ["matthew", 2]]);
  assert.equal(findCorpusForm(accepted, { surface: "WORD" }).matched_occurrences, 0);
  assert(!JSON.stringify(pack).includes("Word word."));
  assert.throws(() => { accepted.source.source_revision = "changed"; }, TypeError);
});

test("partial corpus withholds complete word, unique, and form counts", () => {
  const raw = assemble([
    summary("genesis", { "1": { "1": "Word.", "2": "go1d" } }),
    summary("matthew", { "1": { "1": "Word." } }),
  ]);
  const accepted = accept(raw);
  assert.equal(accepted.status, "partial");
  assert.equal(accepted.word_occurrences, null);
  assert.equal(accepted.counted_word_occurrences, 2);
  assert.equal(accepted.unique_surface_forms, null);
  assert.equal(accepted.unavailable_records, 1);
  const match = findCorpusForm(accepted, { surface: "Word" });
  assert.equal(match.status, "partial");
  assert.equal(match.matched_occurrences, null);
  assert.equal(match.counted_matching_occurrences, 2);
});

test("reject forged totals, form postings, duplicate/unsorted books, and revision mismatch", () => {
  const good = assemble([
    summary("genesis", { "1": { "1": "Word word." } }),
    summary("matthew", { "1": { "1": "Word." } }),
  ]);
  const bad = [
    (x) => { x.counted_word_occurrences += 1; },
    (x) => { x.forms[0][1] += 1; },
    (x) => { x.forms[0][2][0][1] += 1; },
    (x) => { x.books[0][3] += 1; },
    (x) => { x.books.reverse(); },
    (x) => { x.forms.push(x.forms[0]); },
    (x) => { x.source.source_revision = "sha256:" + "f".repeat(64); },
    (x) => { x.input_identity = "sha256:" + "b".repeat(64); },
  ];
  for (const mutate of bad) {
    const altered = structuredClone(good);
    mutate(altered);
    assert.throws(() => accept(altered));
  }
  // Digest cannot be accepted solely because the untrusted pack says so.
  assert.throws(() => acceptCorpusFrequency(good, {
    source, expectedBooks: ["genesis", "matthew"],
  }));
  assert.throws(() => acceptCorpusFrequency(good, {
    source, expectedBooks: ["genesis", "matthew"], inputIdentity: null,
  }));
  assert.throws(() => acceptCorpusFrequency(good, {
    source, expectedBooks: ["genesis", "matthew"], inputIdentity: good.source.source_revision,
  }));
  assert.equal(findCorpusForm({}, { surface: "Word" }).status, "unavailable");
  assert.equal(rankCorpusForms({}, {}).status, "unavailable");
});

test("bounded per-book pages, exact form input and defensive filters", () => {
  const pack = accept(assemble([
    summary("genesis", { "1": { "1": "Word." } }),
    summary("matthew", { "1": { "1": "Word Word." } }),
  ]));
  assert.equal(findCorpusForm(pack, { surface: "Word", limit: 1 }).more_results, true);
  assert.equal(findCorpusForm(pack, { surface: "Word", limit: 1, offset: 1 }).books[0].book_id,
    "matthew");
  assert.equal(findCorpusForm(pack, { surface: "Word", offset: 2 }).more_results, false);
  for (const invalid of ["", " Word", "Word ", "x".repeat(129)]) {
    assert.equal(findCorpusForm(pack, { surface: invalid }).status, "unavailable");
  }
  assert.equal(findCorpusForm(pack, { surface: "Word", limit: 51 }).status, "unavailable");
  assert.equal(rankCorpusForms(pack, { limit: -1 }).status, "unavailable");
  assert.equal(findCorpusForm(pack, { surface: "Word", offset: -1 }).status, "unavailable");
});

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "bible-corpus-frequency-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataRoot = join(root, "data"), outputDir = join(root, "results");
  await mkdir(join(dataRoot, "verses", "bsb"), { recursive: true });
  await mkdir(outputDir);
  for (const id of ids) {
    await writeFile(join(dataRoot, "verses", "bsb", id + ".json"),
      JSON.stringify({ book: { id }, translation: { id: "bsb" },
        chapters: { "1": { "1": "One word." } } }));
  }
  const manifest = { books: ids.map((id) => ({ id })), translations: [{ id: "bsb" }],
    original_language_sources: [], counts: { verses_by_translation: { bsb: 66 } } };
  const editions = { editions: [{
    id: "bsb", name: "Synthetic translation fixture", language: "en",
    edition_kind: "translation",
  }] };
  const provenance = { original_language_sources: [] };
  for (const [name, value] of [
    ["manifest.json", manifest],
    ["text-editions.json", editions],
    ["source-manifest.json", provenance],
  ]) await writeFile(join(dataRoot, name), JSON.stringify(value));
  const refresh = async () => {
    const digest = createHash("sha256");
    for (const id of [...ids].sort()) {
      digest.update("data/verses/bsb/" + id + ".json").update("\0");
      digest.update(await readFile(join(dataRoot, "verses", "bsb", id + ".json")));
    }
    await writeFile(join(dataRoot, "package-manifest.json"),
      JSON.stringify({ feature_packs: [{
        id: "translation-bsb", paths: ["data/verses/bsb"], files: 66,
        sha256: "sha256:" + digest.digest("hex"),
      }] }));
  };
  await refresh();
  return { root, dataRoot, outputDir, refresh };
}

test("offline corpus generation matches existing accepted totals and stable source identities", async (t) => {
  const f = await fixture(t);
  const before = (await stat(join(f.dataRoot, "verses", "bsb", "genesis.json"))).mtimeMs;
  const first = await generateCorpusFrequency({ dataRoot: f.dataRoot, editionIds: ["bsb"] });
  const again = await generateCorpusFrequency({ dataRoot: f.dataRoot, editionIds: ["bsb"] });
  assert.deepEqual(first, again);
  assert.equal(first.manifest.editions.length, 1);
  assert.equal(first.manifest.editions[0].status, "complete");
  assert.equal(first.manifest.editions[0].counted_unique_surface_forms, 2);
  assert.equal(first.packs[0].pack.word_occurrences, 132);
  assert.equal(first.packs[0].pack.books.length, 66);
  assert.equal(findCorpusForm(acceptCorpusFrequency(first.packs[0].pack, {
    source: first.packs[0].pack.source, expectedBooks: ids,
    inputIdentity: first.manifest.input_identity,
  }), { surface: "One" }).matched_occurrences, 66);
  assert.equal((await stat(join(f.dataRoot, "verses", "bsb", "genesis.json"))).mtimeMs, before);
  assert(!JSON.stringify(first).includes(f.root));
  assert(!first.packs[0].body.includes("One word."));
});

test("read-only source changes fail before corpus frequency can be emitted", async (t) => {
  const f = await fixture(t);
  const path = join(f.dataRoot, "verses", "bsb", "genesis.json");
  await writeFile(path, '{"book":{"id":"genesis"},"chapters":{"1":{"1":"Replaced word."}}}');
  await assert.rejects(generateCorpusFrequency({
    dataRoot: f.dataRoot, editionIds: ["bsb"],
  }), /digest mismatch/);
});

test("exclusive output and exact --check preserve file bytes and timestamps", async (t) => {
  const f = await fixture(t);
  const args = ["--data-root", f.dataRoot, "--editions", "bsb",
    "--output-dir", f.outputDir];
  const run = (...extra) => spawnSync(process.execPath, [SCRIPT, ...args, ...extra],
    { encoding: "utf8", timeout: 30000 });
  assert.equal(run().status, 0);
  const path = join(f.outputDir, "bsb.json");
  const before = await readFile(path), time = (await stat(path)).mtimeMs;
  assert.equal(run("--check").status, 0);
  assert.deepEqual(await readFile(path), before);
  assert.equal((await stat(path)).mtimeMs, time);
  assert.notEqual(run().status, 0);
  await writeFile(path, "tampered");
  assert.notEqual(run("--check").status, 0);
  assert.equal(await readFile(path, "utf8"), "tampered");
  assert.notEqual(spawnSync(process.execPath, [SCRIPT, "--data-root", f.dataRoot,
    "--editions", "bsb", "--output-dir", f.dataRoot], { encoding: "utf8" }).status, 0);
});

test("CLI rejects unknown flags and missing external output", () => {
  for (const args of [[], ["--check"], ["--editions", "bsb"],
    ["--output-dir"], ["--output-dir", "x", "--output-dir", "x"], ["--wrong", "x"]]) {
    assert.throws(() => parseCorpusFrequencyArgs(args));
  }
  assert.deepEqual(parseCorpusFrequencyArgs([
    "--editions", "bsb,nestle", "--output-dir", "X",
  ]).editionIds, ["bsb", "nestle"]);
  assert.equal(resolve(SCRIPT), SCRIPT);
});
