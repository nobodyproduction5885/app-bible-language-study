#!/usr/bin/env node
import assert from "node:assert/strict";
import test from "node:test";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readFile, writeFile, rm, stat, symlink } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { generateWordStatistics, parseSourceJson, parseArguments, resolveCountingSources } from "../app/tools/generate-word-statistics.mjs";

const SCRIPT = fileURLToPath(new URL("../app/tools/generate-word-statistics.mjs", import.meta.url));
const hash = (bytes) => `sha256:${createHash("sha256").update(bytes).digest("hex")}`;
const H = `sha256:${"1".repeat(64)}`;
const bookIds = Array.from({ length: 66 }, (_, index) => index === 0 ? "genesis" : index === 39 ? "matthew" : index === 65 ? "revelation" : `book_${index}`);
const manifest = { books: bookIds.map((id) => ({ id })), translations: [{ id: "bsb" }], original_language_sources: [], counts: { verses_by_translation: { bsb: 66 } } };
const editions = { editions: [{ id: "bsb", name: "Synthetic translation fixture", language: "en", edition_kind: "translation" }] };
const provenance = { original_language_sources: [] };
const packages = { feature_packs: [{ id: "translation-bsb", paths: ["data/verses/bsb"], files: 66, sha256: H }] };

async function fixture(t) {
  const root = await mkdtemp(join(tmpdir(), "bible-word-statistics-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const dataRoot = join(root, "data");
  await mkdir(join(dataRoot, "verses", "bsb"), { recursive: true });
  for (const id of bookIds) {
    await writeFile(join(dataRoot, "verses", "bsb", `${id}.json`), JSON.stringify({ book: { id }, chapters: { 1: { 1: "One word." } } }));
  }
  for (const [name, value] of [["manifest.json", manifest], ["source-manifest.json", provenance], ["text-editions.json", editions]]) await writeFile(join(dataRoot, name), JSON.stringify(value));
  const updatePackHash = async () => {
    const digest = createHash("sha256");
    for (const id of [...bookIds].sort()) digest.update(`data/verses/bsb/${id}.json`).update("\0").update(await readFile(join(dataRoot, "verses", "bsb", `${id}.json`)));
    const copy = structuredClone(packages);
    copy.feature_packs[0].sha256 = `sha256:${digest.digest("hex")}`;
    await writeFile(join(dataRoot, "package-manifest.json"), JSON.stringify(copy));
  };
  await updatePackHash();
  return { root, dataRoot, updatePackHash, args: ["--data-root", dataRoot, "--editions", "bsb"] };
}
const run = (args) => spawnSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8", timeout: 30000 });

test("strict JSON rejects duplicate escaped keys, invalid UTF-8, BOM and nesting", () => {
  assert.deepEqual(parseSourceJson(Buffer.from('{"a":{"x":1},"b":{"x":2}}'), "fixture"), { a: { x: 1 }, b: { x: 2 } });
  for (const bytes of [Buffer.from('{"1":1,"\\u0031":2}'), Buffer.from([0xff]), Buffer.from('\uFEFF{}'), Buffer.from("[".repeat(65) + "0" + "]".repeat(65))]) assert.throws(() => parseSourceJson(bytes, "fixture"));
  assert.deepEqual(parseSourceJson(Buffer.from('{"a":"escaped \\\"key\\\": {", "b":2}'), "fixture").b, 2);
});

test("edition selection validates language, source identity and duplicate requests", () => {
  assert.equal(resolveCountingSources(manifest, provenance, editions, packages, ["bsb"])[0].expectedVerseRecords, 66);
  for (const selection of [[], ["bsb", "bsb"], ["missing"]]) assert.throws(() => resolveCountingSources(manifest, provenance, editions, packages, selection));
  assert.throws(() => resolveCountingSources(manifest, provenance, { editions: [{ ...editions.editions[0], language: "el" }] }, packages, ["bsb"]));
});

test("WLC representations share one witness but retain separate counting identities", () => {
  const m = structuredClone(manifest);
  m.original_language_sources = ["wlc", "wlco"].map((id) => ({ id, testament_scope: "old", book_count: 39, verse_count: 23144, chapter_count: 929, variant: id === "wlc" ? "pointed" : "consonants-only" }));
  const p = { original_language_sources: m.original_language_sources.map((item) => ({ id: item.id, name: item.id, authority: "text", witness_id: "openbible:wlc", versification: "openbible:wlc:source-references", output_path: `data/verses/${item.id}`, representation: { id: item.variant } })) };
  const packs = structuredClone(packages);
  for (const id of ["wlc", "wlco"]) packs.feature_packs.push({ id: `source-${id}`, paths: [`data/verses/${id}`], files: 39, sha256: H });
  const sources = resolveCountingSources(m, p, editions, packs, ["wlc", "wlco"]);
  assert.equal(sources[0].source.witness_id, sources[1].source.witness_id);
  assert.notEqual(sources[0].source.edition_id, sources[1].source.edition_id);
  assert.match(sources[0].source.language_scope, /includes Aramaic/);
  p.original_language_sources[1].witness_id = "false:independent-witness";
  assert.throws(() => resolveCountingSources(m, p, editions, packs, ["wlco"]));
});

test("offline generation is deterministic and reconciles all hierarchy levels", async (t) => {
  const f = await fixture(t);
  const before = await stat(join(f.dataRoot, "verses", "bsb", "genesis.json"));
  const first = await generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] });
  const second = await generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] });
  assert.deepEqual(first, second);
  assert.equal(first.editions[0].word_occurrences, 132);
  assert.equal(first.editions[0].books.reduce((sum, book) => sum + book.word_occurrences, 0), 132);
  assert.deepEqual(first.editions[0].books[0].chapters[0].verses[0], ["1", 2, 0]);
  assert.equal(first.inputs.length, 70);
  assert.equal(first.publication_readiness, "review_required");
  assert.equal(first.input_identity, hash(JSON.stringify(first.inputs)));
  assert.equal((await stat(join(f.dataRoot, "verses", "bsb", "genesis.json"))).mtimeMs, before.mtimeMs);
  assert(!JSON.stringify(first).includes(f.root));
  assert(!JSON.stringify(first).includes("One word."));
});

test("source byte changes, unexpected files and duplicate keys fail before output", async (t) => {
  const f = await fixture(t);
  const path = join(f.dataRoot, "verses", "bsb", "genesis.json");
  const original = await readFile(path);
  await writeFile(path, `${original}\n`);
  await assert.rejects(generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] }), /digest mismatch/);
  await writeFile(path, original);
  await writeFile(join(f.dataRoot, "verses", "bsb", "extra.json"), "{}");
  await assert.rejects(generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] }), /source files/);
  await rm(join(f.dataRoot, "verses", "bsb", "extra.json"));
  await writeFile(path, '{"book":{"id":"genesis"},"chapters":{"1":{"1":"One","1":"Two"}}}');
  await assert.rejects(generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] }), /duplicate JSON key/);
});

test("partial source text exposes only a subtotal and blocks publication", async (t) => {
  const f = await fixture(t);
  await writeFile(join(f.dataRoot, "verses", "bsb", "genesis.json"), JSON.stringify({ book: { id: "genesis" }, chapters: { 1: { 1: "" } } }));
  await f.updatePackHash();
  const result = await generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] });
  assert.equal(result.publication_readiness, "blocked");
  assert.equal(result.editions[0].word_occurrences, null);
  assert.equal(result.editions[0].counted_word_occurrences, 130);
  assert.equal(result.editions[0].unavailable_records, 1);
});

test("CLI uses exclusive external output and a genuinely no-write check", async (t) => {
  const f = await fixture(t);
  const output = join(f.root, "statistics.json");
  const args = [...f.args, "--output", output];
  let child = run(args);
  assert.equal(child.status, 0, child.stderr);
  const original = await readFile(output);
  const before = await stat(output);
  child = run([...args, "--check"]);
  assert.equal(child.status, 0, child.stderr);
  assert.equal((await stat(output)).mtimeMs, before.mtimeMs);
  assert.notEqual(run(args).status, 0);
  assert.deepEqual(await readFile(output), original);
  await writeFile(output, "preserve mismatch");
  assert.notEqual(run([...args, "--check"]).status, 0);
  assert.equal(await readFile(output, "utf8"), "preserve mismatch");
  assert.notEqual(run([...f.args, "--output", join(f.dataRoot, "forbidden.json")]).status, 0);
});

test("linked source files are rejected without following their content", async (t) => {
  const f = await fixture(t);
  const path = join(f.dataRoot, "verses", "bsb", "genesis.json");
  await rm(path);
  try { await symlink(join(f.dataRoot, "verses", "bsb", "matthew.json"), path, "file"); }
  catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) { t.skip(`Symlink creation unavailable: ${error.code}`); return; }
    throw error;
  }
  await assert.rejects(generateWordStatistics({ dataRoot: f.dataRoot, editionIds: ["bsb"] }), /source files/);
});

test("argument parsing rejects typos rather than defaulting to another corpus", () => {
  for (const args of [["--check"], ["--edition", "bsb"], ["--editions"], ["--check", "--check"], ["--output", "--check"]]) assert.throws(() => parseArguments(args));
  assert.deepEqual(parseArguments(["--editions", "wlc,nestle"]).editionIds, ["wlc", "nestle"]);
  assert.equal(resolve(SCRIPT), SCRIPT);
});
