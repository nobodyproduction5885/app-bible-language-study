import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const generate = "app/tools/generate-analysis-packs.mjs";
const aggregate = "app/tools/aggregate-analysis-manifest.mjs";
const verify = "tests/analysis.mjs";
const manifest = "analysis/manifest.json";
const graphs = "analysis/graph/books";
const maps = "analysis/word-map/bsb";

function fixture(t, ids = ["alpha", "beta"]) {
  const cwd = mkdtempSync(join(tmpdir(), "analysis-source-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  for (const file of [generate, aggregate, verify, "app/tools/analysis-contract.mjs"]) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    copyFileSync(new URL("../" + file, import.meta.url), join(cwd, file));
  }
  const path = name => join(cwd, "app/data", name);
  function put(name, value) {
    mkdirSync(dirname(path(name)), { recursive: true });
    writeFileSync(path(name), typeof value === "string" ? value : JSON.stringify(value));
  }
  function source(id) {
    put("verses/bsb/" + id + ".json", { book: { id }, chapters: { 1: { 1: "Fictional sample" } } });
    put("strongs/bsb/books/" + id + ".json", { chapters: { 1: { 1: [[1, "sample", "greek", "G1"]] } } });
    put("crossrefs/" + id + ".json", { verses: { "1:1": { cross_references: [{ book_id: ids[0] }] } } });
  }
  function run(file, expected = 0, ...args) {
    const { status, stdout, stderr } = spawnSync(process.execPath, [file, ...args], { cwd, encoding: "utf8" });
    assert.equal(status, expected, stderr || stdout);
    return stdout + stderr;
  }
  function snapshot() {
    const dir = path("analysis");
    return readdirSync(dir, { recursive: true, withFileTypes: true })
      .filter(entry => entry.isFile())
      .map(entry => [entry.parentPath, entry.name, readFileSync(join(entry.parentPath, entry.name), "utf8")])
      .sort();
  }
  put("manifest.json", { books: ids.map(id => ({ id })) });
  return { ids, path, put, source, run, snapshot };
}

test("a late missing or malformed source preserves every prior analysis file", t => {
  const f = fixture(t, Array.from({ length: 24 }, (_, i) => "demo" + i));
  f.ids.slice(0, -1).forEach(f.source);
  f.put(manifest, "previous manifest");
  f.put("analysis/graph/summary.json", "previous summary");
  f.put(maps + "/demo0.json", "previous map");
  f.put(graphs + "/demo0.json", "previous graph");
  const before = f.snapshot();
  assert.match(f.run(generate, 1), /verses\/bsb\/demo23\.json/);
  assert.deepEqual(f.snapshot(), before);
  f.source("demo23");
  f.put("crossrefs/demo23.json", "{invalid");
  assert.match(f.run(generate, 1), /crossrefs\/demo23\.json/);
  assert.deepEqual(f.snapshot(), before);
  f.put("crossrefs/demo23.json", { verses: {} });
  assert.match(f.run(generate, 1), /empty analysis source/);
  assert.deepEqual(f.snapshot(), before);
});

test("empty directories fail validation and cannot replace a previous manifest", t => {
  const f = fixture(t);
  f.put(manifest, "previous manifest");
  for (const dir of [maps, graphs]) mkdirSync(f.path(dir), { recursive: true });
  const before = f.snapshot();
  const result = JSON.parse(f.run(verify, 1));
  assert.equal(result.summary.books_with_data, 0);
  assert.equal(result.issues.length, 4);
  assert.match(f.run(aggregate, 1), /Missing analysis/);
  assert.deepEqual(f.snapshot(), before);
});

test("partial output is reported by book and cannot replace edition totals", t => {
  const f = fixture(t);
  f.source("alpha");
  f.put(manifest, "previous manifest");
  f.run(generate, 0, "--chunk-size", "1", "--chunk-index", "0");
  assert.equal(readFileSync(f.path(manifest), "utf8"), "previous manifest");
  const before = f.snapshot();
  const result = JSON.parse(f.run(verify, 1));
  assert.equal(result.summary.books_with_data, 1);
  for (const dir of [maps, graphs]) assert.ok(result.issues.includes("Missing " + dir + "/beta.json"));
  f.run(aggregate, 1);
  assert.deepEqual(f.snapshot(), before);
});

test("a complete fictional edition generates, validates and aggregates", t => {
  const f = fixture(t);
  f.ids.forEach(f.source);
  assert.equal(JSON.parse(f.run(generate)).selected_books, 2);
  const result = JSON.parse(f.run(verify));
  assert.equal(result.summary.books_with_data, 2);
  assert.deepEqual(result.issues, []);
  assert.deepEqual(JSON.parse(f.run(aggregate)), { word_map_books: 2, graph_books: 2, total_edges: 2 });
  const saved = JSON.parse(readFileSync(f.path(manifest), "utf8"));
  assert.equal(saved.top_edges.length, 2);
});

test("invalid and unrelated output files cannot satisfy coverage", t => {
  const f = fixture(t);
  f.ids.forEach(f.source);
  f.run(generate);
  f.put(maps + "/alpha.json", { book: { id: "alpha" }, chapters: {} });
  f.put(graphs + "/beta.json", { book: { id: "beta" }, verse_count: 1, edge_count: 1, outbound_edges: [] });
  f.put(graphs + "/unrelated.json", {});
  const before = f.snapshot();
  const result = JSON.parse(f.run(verify, 1));
  assert.equal(result.summary.books_with_data, 0);
  assert.equal(result.summary.word_maps_invalid, 1);
  assert.equal(result.summary.graphs_invalid, 2);
  f.run(aggregate, 1);
  assert.deepEqual(f.snapshot(), before);
});

test("empty, duplicate and unsafe book IDs fail before writing", t => {
  const f = fixture(t);
  f.put(manifest, "previous manifest");
  const before = f.snapshot();
  for (const ids of [[], ["alpha", "alpha"], ["../elsewhere"]]) {
    f.put("manifest.json", { books: ids.map(id => ({ id })) });
    for (const file of [generate, verify, aggregate]) assert.match(f.run(file, 1), /manifest\.json/);
  }
  assert.deepEqual(f.snapshot(), before);
});
