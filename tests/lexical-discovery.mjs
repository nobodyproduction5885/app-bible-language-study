#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { explicitOriginReferences, lexiconIdentity, lexiconInputDescriptors, orthographicCandidates } from "../app/src/lexical-discovery.js";
import { configureDataAdapter, configurePhysicalPackResolver, fetchLexiconDiscovery, fetchLexiconEntry, invalidatePhysicalPackData } from "../app/src/data-service.js";
import { lexicalDiscoveryMappedVerses } from "../app/src/concept-search.js";

const entry = (code, word = "ἄρχω", refs = []) => {
  const number = Number(code.slice(1)), language = code[0] === "H" ? "hebrew" : "greek";
  return { strong_code: code, strong_number: number, language, original_word: word, word_origin: "Synthetic origin wording", word_origin_refs: refs, source_path: `strongs/${language}/${number}.htm` };
};
const reference = code => ({ ...lexiconIdentity(entry(code)), label: "synthetic reference" });
const input = (language, chunk) => ({ path: `lexicon/${language}/${chunk}.json`, bytes: 100, sha256: "a".repeat(64) });
const manifest = (language = "greek", chunks = ["0000", "1000"]) => ({ generated: { lexicon: [{ language, path: `search/lexicon/${language}.json`, records: 4, inputs: chunks.map(chunk => input(language, chunk)) }] } });
const source = () => new Map([
  ["search/manifest.json", manifest()],
  ["lexicon/greek/0000.json", { schema_version: 1, language: "greek", entries: {
    G26: entry("G26", "ἄρχω", [reference("G25")]), G25: entry("G25", "ἄρχων", [reference("G24")]), G24: entry("G24", "ἄρχος"),
  } }],
  ["lexicon/greek/1000.json", { schema_version: 1, language: "greek", entries: { G1001: entry("G1001", "ἄρχων") } }],
]);
const relativePath = value => new URL(value, "http://fixture.invalid").pathname.replace(/^\/data\//, "");
function configure(records, mode = "static") {
  const requests = [];
  invalidatePhysicalPackData();
  configurePhysicalPackResolver(null);
  const response = path => {
    requests.push(path);
    const value = records.get(relativePath(path));
    return value ? new Response(JSON.stringify(value)) : new Response("missing", { status: 404 });
  };
  configureDataAdapter({ fetchResponse: async path => {
    assert.equal(mode, "static", "Managed reads must not fall back to static data.");
    return response(path);
  } });
  if (mode === "managed") configurePhysicalPackResolver(async path => ({
    source_key: "fixture-pack@revision-a", runtime_source: "managed_fixture", pack_id: "fixture-pack", version: "1", content_identity: "fixture-content-a", response: response(path),
  }));
  return requests;
}

test("strict lexicon identity rejects malformed code, number, language and source path", () => {
  assert.equal(lexiconIdentity(entry("H7462", "רָעָה")).chunk_path, "lexicon/hebrew/7000.json");
  const original = entry("G26");
  for (const changes of [
    { strong_code: "g26" }, { strong_code: "G026" }, { strong_code: "G26suffix" }, { strong_code: "G0" },
    { strong_code: "G10000" }, { strong_number: "26" }, { strong_number: 26.5 }, { strong_number: 25 },
    { language: "hebrew" }, { source_path: "../strongs/greek/26.htm" }, { source_path: "strongs/greek/026.htm" },
    { source_path: "https://example.invalid/strongs/greek/26.htm" }, { source_path: "strongs/greek/26.htm?x=1" },
  ]) assert.equal(lexiconIdentity({ ...original, ...changes }), null, JSON.stringify(changes));
  assert.equal(lexiconIdentity(original, "hebrew"), null);
});

test("manifest inputs are exact same-language chunk paths, unique, bounded and hashed", () => {
  assert.deepEqual(lexiconInputDescriptors(manifest(), "greek").map(item => item.path), ["lexicon/greek/0000.json", "lexicon/greek/1000.json"]);
  for (const changes of [
    { path: "lexicon/hebrew/0000.json" }, { path: "lexicon/greek/../0000.json" }, { path: "lexicon\\greek\\0000.json" },
    { path: "lexicon/greek/0001.json" }, { path: "/lexicon/greek/0000.json" }, { path: "lexicon/greek/0000.json?v=x" },
    { path: "https://example.invalid/0000.json" }, { sha256: "bad" }, { bytes: 0 }, { bytes: "100" },
  ]) {
    const value = manifest(); Object.assign(value.generated.lexicon[0].inputs[0], changes);
    assert.equal(lexiconInputDescriptors(value, "greek"), null, JSON.stringify(changes));
  }
  for (const mutate of [
    value => value.generated.lexicon.push(value.generated.lexicon[0]),
    value => value.generated.lexicon[0].inputs.push(value.generated.lexicon[0].inputs[0]),
    value => value.generated.lexicon[0].inputs.splice(0),
  ]) { const value = manifest(); mutate(value); assert.equal(lexiconInputDescriptors(value, "greek"), null); }
});

test("only explicit valid one-hop origin references are retained; prose never creates a link", () => {
  const seed = entry("G26", "ἀγάπη", [reference("G25"), reference("G25"), reference("G26"), reference("H158"), { ...reference("G24"), source_path: "../../bad" }]);
  const frozen = JSON.stringify(seed);
  const result = explicitOriginReferences(seed);
  assert.deepEqual(result.references.map(item => item.strong_code), ["G25"]);
  assert.equal(result.invalid_count, 3);
  assert.equal(JSON.stringify(seed), frozen);
  assert.deepEqual(explicitOriginReferences({ ...seed, word_origin: "From G25 and G24", word_origin_refs: [] }).references, []);
  assert.equal(explicitOriginReferences({ ...seed, word_origin_refs: "G25" }), null);
});

test("spelling uses same-language NFC script with no accent, case or final-letter folding", () => {
  const seed = entry("G757", "ἄρχω");
  const result = orthographicCandidates(seed, [seed, entry("G758", "ἄρχων"), entry("G2", "ἄρχω".normalize("NFD")),
    entry("G3", "Ἄρχω"), entry("G4", "αρχω"), entry("G5", "archo"), entry("G6", "ἄρχωa"), entry("H7", "ἄρχω")]);
  assert.deepEqual(result.items.map(item => [item.entry.strong_code, item.distance]), [["G2", 0], ["G3", 1], ["G4", 1], ["G758", 1]]);
  assert.equal(result.invalid_count, 1);
  assert.equal(result.unsupported_count, 2);
  assert.equal(result.items[0].entry.original_word, "ἄρχω".normalize("NFD"), "Display bytes remain unchanged.");
  assert.equal(orthographicCandidates(entry("G1", "ος"), [entry("G2", "οσ")]).items[0].distance, 1);
  assert.equal(orthographicCandidates(entry("H1", "כך"), [entry("H2", "ככ")]).items[0].distance, 1);
  assert.equal(orthographicCandidates(entry("H1", "רָעָה"), [entry("H2", "רעה")]).total, 0);
  assert.equal(orthographicCandidates(entry("G1", "romanized"), []), null);
  assert.equal(orthographicCandidates(entry("G1", "\u0301"), []), null);
  assert.equal(orthographicCandidates(entry("H1", "אָב־"), []), null, "Maqaf is not a word letter or combining mark.");
  assert.equal(orthographicCandidates(entry("G1", "α;"), []), null, "Greek punctuation is not a word letter.");
});

test("one-edit insertion, deletion, substitution and same spelling stay distinct from two edits", () => {
  const result = orthographicCandidates(entry("G10", "αβγ"), [entry("G1", "αβγ"), entry("G2", "αβ"), entry("G3", "αβγδ"), entry("G4", "αδγ"), entry("G5", "αδε")]);
  assert.deepEqual(result.items.map(item => [item.entry.strong_code, item.distance]), [["G1", 0], ["G2", 1], ["G3", 1], ["G4", 1]]);
});

test("counts precede cap12, ordering is deterministic, and duplicate identities are excluded", () => {
  const seed = entry("G999", "ἄρχω"), entries = Array.from({ length: 20 }, (_, index) => entry(`G${20 - index}`, "ἄρχων"));
  const result = orthographicCandidates(seed, entries);
  assert.equal(result.total, 20); assert.equal(result.truncated, true);
  assert.deepEqual(result.items.map(item => item.entry.strong_number), Array.from({ length: 12 }, (_, index) => index + 1));
  assert.deepEqual(result, orthographicCandidates(seed, [...entries].reverse()));
  assert.equal(orthographicCandidates(seed, entries, { limit: 0 }).total, 20);
  assert.equal(orthographicCandidates(seed, entries, { limit: 0 }).items.length, 0);
  for (const limit of [-1, 1.5, 13, "12", Infinity]) assert.throws(() => orthographicCandidates(seed, entries, { limit }), RangeError);
  const duplicated = orthographicCandidates(seed, [entry("G1", "ἄρχων"), entry("G1", "ἄρχω"), entry("G2", "ἄρχων")]);
  assert.deepEqual(duplicated.items.map(item => item.entry.strong_code), ["G2"]);
  assert.equal(duplicated.invalid_count, 1);
});

for (const mode of ["static", "managed"]) {
  test(`${mode}: explicit links reuse versioned lexicon bytes and keep runtime provenance separate`, async () => {
    const requests = configure(source(), mode);
    await fetchLexiconEntry("G26");
    const result = await fetchLexiconDiscovery("G26", "origins");
    assert.equal(result.status, "available");
    assert.deepEqual(result.origins.items.map(item => item.entry.strong_code), ["G25"], "Do not follow G25's reference to G24.");
    assert.equal(result.origins.items[0].relationship, "Lexicon origin reference");
    const lexiconRequests = requests.filter(path => path.includes("/lexicon/"));
    assert.equal(lexiconRequests.length, mode === "static" ? 1 : 2, "Managed resolver can be queried again, but the canonical cache URL remains the same.");
    assert.ok(lexiconRequests.every(path => path.endsWith("/lexicon/greek/0000.json?v=clean-app-v1-strongs-restore1")));
    assert.equal(result.sources[0].recorded_sha256, "a".repeat(64));
    assert.equal(result.sources[0].runtime.content_identity, mode === "managed" ? "fixture-content-a" : "bundled_static_data");
    assert.ok(!requests.some(path => path.includes("1000.json")), "Origins do not load the spelling corpus.");
  });
}

test("spelling scans only manifest-declared chunks and reports missing data as partial", async () => {
  const records = source(); records.delete("lexicon/greek/1000.json");
  const requests = configure(records);
  const result = await fetchLexiconDiscovery("G26", "spelling");
  assert.equal(result.status, "partial");
  assert.deepEqual(result.unavailable_chunks, ["lexicon/greek/1000.json"]);
  assert.ok(result.spelling.total > 0);
  assert.ok(requests.every(path => !path.includes("/hebrew/")));
});

test("malformed source metadata and references never become requests or supported results", async () => {
  const records = source();
  records.get("search/manifest.json").generated.lexicon[0].inputs[1].path = "../../private.json";
  let requests = configure(records);
  assert.equal((await fetchLexiconDiscovery("G26")).status, "unavailable");
  assert.equal(requests.length, 1);
  requests = configure(source());
  assert.equal((await fetchLexiconDiscovery("G26suffix")).status, "unavailable");
  assert.equal(requests.length, 0);
  const malformed = source();
  malformed.get("lexicon/greek/0000.json").entries.G25.source_path = "strongs/greek/24.htm";
  configure(malformed);
  const result = await fetchLexiconDiscovery("G26");
  assert.equal(result.status, "partial"); assert.equal(result.origins.items.length, 0);
  assert.equal(result.origins.missing_count, 1); assert.equal(result.invalid_entries, 1);
});

test("omitted manifest chunks cannot produce a complete spelling count", async () => {
  const records = source();
  records.get("search/manifest.json").generated.lexicon[0].inputs.pop();
  configure(records);
  const result = await fetchLexiconDiscovery("G26", "spelling");
  assert.equal(result.status, "partial");
  assert.equal(result.expected_entries, 4); assert.equal(result.loaded_entries, 3);
  assert.deepEqual(result.unavailable_chunks, []);
});

test("managed refusal propagates without a static fallback", async () => {
  const requests = configure(source(), "managed");
  const refusal = Object.assign(new Error("synthetic refusal"), { detail: { managed_fallback_forbidden: true } });
  configurePhysicalPackResolver(async () => { throw refusal; });
  await assert.rejects(() => fetchLexiconDiscovery("G26"), error => error === refusal);
  assert.equal(requests.length, 0);
});

test("changed resolver epoch rejects pending work and invalidates completed source lifetime", async () => {
  configure(source());
  const completed = await fetchLexiconDiscovery("G26");
  assert.equal(completed.isCurrent(), true);
  invalidatePhysicalPackData();
  assert.equal(completed.isCurrent(), false);
  let started, release;
  const begun = new Promise(resolve => { started = resolve; });
  const gate = new Promise(resolve => { release = resolve; });
  configureDataAdapter({ fetchResponse: async () => { started(); await gate; return new Response(JSON.stringify(manifest())); } });
  const pending = fetchLexiconDiscovery("G26");
  await begun;
  configurePhysicalPackResolver(null);
  release();
  assert.equal((await pending).status, "stale");
});

test("tracked origin and spelling fixtures retain separate evidence, counts and cap", async () => {
  invalidatePhysicalPackData(); configurePhysicalPackResolver(null);
  configureDataAdapter({ fetchResponse: async path => new Response(await readFile(new URL(`../app/data/${relativePath(path)}`, import.meta.url), "utf8")) });
  for (const [seed, expected] of [["G26", "G25"], ["H160", "H158"], ["G746", "G756"]]) {
    const result = await fetchLexiconDiscovery(seed);
    assert.equal(result.status, "available", seed);
    assert.deepEqual(result.origins.items.map(item => item.entry.strong_code), [expected]);
  }
  for (const seed of ["H7462", "G757"]) assert.equal((await fetchLexiconDiscovery(seed)).origins.items.length, 0);
  const greek = await fetchLexiconDiscovery("G757", "spelling");
  assert.equal(greek.status, "available"); assert.equal(greek.spelling.total, 1);
  assert.deepEqual(greek.spelling.items.map(item => [item.entry.strong_code, item.distance]), [["G758", 1]]);
  const hebrew = await fetchLexiconDiscovery("H7462", "spelling");
  assert.equal(hebrew.status, "available"); assert.equal(hebrew.spelling.total, 22); assert.equal(hebrew.spelling.truncated, true);
  assert.deepEqual(hebrew.spelling.items.map(item => item.entry.strong_code), ["H2673", "H2937", "H3261", "H5584", "H6463", "H6808", "H7200", "H7201", "H7235", "H7287", "H7297", "H7301"]);
  assert.ok(!hebrew.spelling.items.some(item => item.entry.strong_code === "H7464"), "Rank19 is outside the deterministic cap12.");
});

test("discovered entry verse navigation requires matching current-book translation and word-map records", () => {
  const book = { book: { id: "john", name: "John" }, translation: { id: "bsb" }, chapters: { 1: { 1: "Synthetic ruler wording." }, 2: { 3: "Another ruler." } } };
  const map = { book: { id: "john" }, source: { verse_path: "data/verses/bsb/john.json", strongs_path: "data/strongs/bsb/books/john.json" }, chapters: {
    2: { 3: [[1, 1, 8, 13, "G758", "greek"]] }, 1: { 1: [[1, 1, 10, 15, "G758", "greek"], [2, 2, 10, 15, "G758", "greek"]] },
  } };
  const result = lexicalDiscoveryMappedVerses(map, book, "G758", "bsb", "john");
  assert.deepEqual(result.map(item => item.reference), ["John 1:1", "John 2:3"], "Unique verses sort canonically, not by input insertion.");
  assert.deepEqual(lexicalDiscoveryMappedVerses(map, book, "G757", "bsb", "john"), []);
  assert.equal(lexicalDiscoveryMappedVerses(map, book, "G758", "kjv", "john"), null);
  assert.equal(lexicalDiscoveryMappedVerses(map, book, "G758", "bsb", "mark"), null);
  assert.equal(lexicalDiscoveryMappedVerses({ ...map, source: {} }, book, "G758", "bsb", "john"), null);
  for (const changes of [
    value => { value.chapters[1][1][0][3] = 1000; },
    value => { value.chapters[1][1][0][5] = "hebrew"; },
    value => { value.chapters[1][1][0][1] = 0; },
    value => { value.chapters[1][1][0][4] = " g758 "; value.chapters[1][1][0][3] = 1000; },
    value => { value.chapters[1][1] = null; },
    value => { value.chapters = []; },
  ]) { const value = structuredClone(map); changes(value); assert.equal(lexicalDiscoveryMappedVerses(value, book, "G758", "bsb", "john"), null); }
});

test("tracked G758 mapping provides concrete John verse navigation without a new quotation authority", async () => {
  const read = relative => readFile(new URL(`../app/data/${relative}`, import.meta.url), "utf8").then(JSON.parse);
  const [map, book] = await Promise.all([read("analysis/word-map/bsb/john.json"), read("verses/bsb/john.json")]);
  const result = lexicalDiscoveryMappedVerses(map, book, "G758", "bsb", "john");
  assert.ok(result?.some(item => item.reference === "John 3:1"));
  assert.ok(result.every(item => item.location.book_id === "john" && item.provenance.authority === "bundled_translation_word_map"));
});
