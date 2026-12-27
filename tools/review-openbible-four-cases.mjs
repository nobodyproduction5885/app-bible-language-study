#!/usr/bin/env node
// #186 four-case review. No corpus writes, import, label inference or rights claim.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { createReadStream, readFileSync, statSync } from "node:fs";
import { createInterface } from "node:readline";
import { dirname, isAbsolute, join } from "node:path";
import { pathToFileURL } from "node:url";

export const CASES = Object.freeze([
  { book: "genesis", reference: "1:8", page: "1-8.htm", expected: "compound_only", target: ["genesis", 1, 9] },
  { book: "genesis", reference: "2:16", page: "2-16.htm", expected: "compound_only", target: ["genesis", 3, 3] },
  { book: "judges", reference: "4:8", page: "4-8.htm", expected: "unsupported_only", target: ["judges", 4, 9] },
  { book: "1_kings", reference: "1:3", page: "1-3.htm", expected: "unsupported_only", target: ["1_kings", 2, 21] },
]);

const positive = n => Number.isSafeInteger(n) && n > 0;
const namespace = x => typeof x === "string" && /^[a-z0-9]+(?:_[a-z0-9]+)*$/u.test(x);
export function supportedExistingRange(item) {
  const end = item?.verse_end ?? item?.verse_start;
  return namespace(item?.book_id) && positive(item.chapter) && positive(item.verse_start)
    && positive(end) && end >= item.verse_start && (item.chapter_end == null || item.chapter_end === item.chapter);
}
export function inspectExistingReferenceBlockers(record, target) {
  assert.ok(record && Array.isArray(record.cross_references) && Array.isArray(record.treasury),
    "Existing source arrays are required");
  assert.ok(namespace(target?.book_id) && positive(target.chapter) && positive(target.verse_start)
    && target.verse_start === target.verse_end, "Exact single-verse target required");
  const items = [
    ...record.cross_references.map((item, index) => ({ item, collection: "cross_references", index })),
    ...record.treasury.map((item, index) => ({ item, collection: "treasury", index })),
  ];
  const covering = items.filter(({ item }) => supportedExistingRange(item)
    && item.book_id === target.book_id && item.chapter === target.chapter
    && item.verse_start <= target.verse_start && (item.verse_end ?? item.verse_start) >= target.verse_end);
  const blockers = items.flatMap(({ item, collection, index }) => {
    const unsupported = !supportedExistingRange(item);
    const compound = item?.book_id === target.book_id && item.chapter === target.chapter
      && /[,;]/u.test(item.label || "");
    if (!unsupported && !compound) return [];
    return [{
      collection, index, label: typeof item?.label === "string" ? item.label.slice(0, 150) : null,
      book_id: item?.book_id ?? null, chapter: item?.chapter ?? null,
      verse_start: item?.verse_start ?? null, verse_end: item?.verse_end ?? null,
      chapter_end: item?.chapter_end ?? null, unsupported, compound,
    }];
  });
  const unsupported = blockers.some(item => item.unsupported);
  const compound = blockers.some(item => item.compound);
  return {
    classification: unsupported && compound ? "both"
      : unsupported ? "unsupported_only" : compound ? "compound_only" : "neither",
    covering_count: covering.length, blockers,
  };
}

function exactPath(book, page) { return "crossref/" + book + "/" + page; }
async function ledgerSha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}
export async function reviewFourCases(ledgerPath, recoveryRoot, appRoot) {
  assert.ok([ledgerPath, recoveryRoot, appRoot].every(p => typeof p === "string" && isAbsolute(p)),
    "Three absolute input paths required");
  const manifest = JSON.parse(readFileSync(join(dirname(ledgerPath), "manifest.json"), "utf8"));
  assert.equal(manifest.contract, "openbible-reference-preparation-v1");
  assert.equal(manifest.status, "review_required");
  assert.equal(manifest.runtime_approved, false);
  assert.equal(manifest.unresolved, 883);
  assert.equal(manifest.app_inputs_compared, 1469);
  assert.equal(manifest.app_inputs_different, 0);
  const declared = (manifest.outputs || []).filter(x => x.path === "dispositions.jsonl");
  assert.equal(declared.length, 1, "Exact ledger output identity required");
  assert.equal(statSync(ledgerPath).size, declared[0].bytes, "Ledger byte count changed");
  assert.equal(await ledgerSha256(ledgerPath), declared[0].sha256, "Ledger hash changed");
  const found = new Map();
  let rows = 0;
  for await (const line of createInterface({ input: createReadStream(ledgerPath), crlfDelay: Infinity })) {
    if (!line) continue;
    rows++;
    if (!line.includes('"disposition":"unresolved"')) continue;
    const entry = JSON.parse(line);
    const which = CASES.find(c => exactPath(c.book, c.page) === entry.source_path
      && c.reference === entry.reference && entry.source_item === 1);
    if (!which) continue;
    assert.ok(!found.has(entry.source_path), "Duplicate case in ledger");
    found.set(entry.source_path, entry);
  }
  assert.equal(rows, 88127, "Unexpected ledger cardinality");
  const results = [];
  for (const c of CASES) {
    const path = exactPath(c.book, c.page);
    const entry = found.get(path);
    assert.ok(entry && entry.family === "cross_references"
      && entry.reason === "existing_reference_requires_review"
      && entry.disposition === "unresolved", "Preserved unresolved row missing: " + path);
    assert.deepEqual(
      [entry.target.book_id, entry.target.chapter, entry.target.verse_start],
      c.target, "Candidate target differs: " + path
    );
    assert.equal(entry.target.verse_end, entry.target.verse_start);
    const lines = readFileSync(join(recoveryRoot, "missing-crossrefs", c.book + ".jsonl"), "utf8")
      .trimEnd().split(/\r?\n/u).filter(Boolean).map(JSON.parse);
    const matches = lines.filter(x => x.source_path === path && x.reference === c.reference);
    assert.equal(matches.length, 1, "Recovered page identity changed: " + path);
    const raw = matches[0].cross_references?.[0];
    assert.ok(raw?.new_target, "Recovered target missing: " + path);
    assert.deepEqual([raw.new_target.book, raw.new_target.chapter, ...raw.new_target.verses], c.target,
      "Recovered source target differs: " + path);
    const current = JSON.parse(readFileSync(join(appRoot, "app/data/crossrefs", c.book + ".json"), "utf8"));
    assert.equal(current.book?.id, c.book, "Wrong packaged book: " + path);
    const record = current.verses?.[c.reference];
    const evaluated = inspectExistingReferenceBlockers(record, entry.target);
    assert.equal(evaluated.covering_count, 0, "Previously covered target is unresolved: " + path);
    assert.equal(evaluated.classification, c.expected, "Guard classification changed: " + path);
    assert.ok(evaluated.blockers.length > 0, "Guard expected but no existing blockers");
    results.push({
      source_path: path, source_reference: c.reference, candidate_target: entry.target,
      classification: evaluated.classification, existing_blocker_count: evaluated.blockers.length,
      existing_blockers: evaluated.blockers.slice(0, 8), original_html_verified: false,
      editorially_approved: false, runtime_approved: false,
    });
  }
  return {
    status: "PASS", scope: "read-only retained JSONL and packaged metadata",
    cases_verified: results.length, ledger_rows: rows, unresolved_unchanged: manifest.unresolved,
    files_written: 0, original_html_verified: false, results,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    assert.equal(process.argv.length, 5, "Usage: node tools/review-openbible-four-cases.mjs <ledger> <recovery-root> <app-root>");
    console.log(JSON.stringify(await reviewFourCases(...process.argv.slice(2)), null, 2));
  } catch (error) {
    console.error("FOUR_CASE_REVIEW_FAILED: " + error.message);
    process.exitCode = 1;
  }
}
