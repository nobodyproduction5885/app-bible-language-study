#!/usr/bin/env node
import assert from "node:assert/strict";
import { fileURLToPath } from "node:url";
import { inspectExistingReferenceBlockers as inspect, supportedExistingRange as supported } from "../tools/review-openbible-four-cases.mjs";
const target = { book_id: "genesis", chapter: 1, verse_start: 9, verse_end: 9 };
const book = (cross_references = [], treasury = []) => ({ cross_references, treasury });
const item = (overrides = {}) => ({ book_id: "exodus", chapter: 2, verse_start: 3, verse_end: 3, ...overrides });
const tests = [
  ["no blocker", book([item()]), "neither", 0],
  ["exact range coverage detected before adoption", book([item({ book_id: "genesis", chapter: 1, verse_start: 8, verse_end: 10 })]), "neither", 1],
  ["compound same book and chapter", book([], [item({ book_id: "genesis", chapter: 1, label: "Genesis 1:8,9" })]), "compound_only", 0],
  ["unrelated book compound is not relevant", book([item({ label: "Exodus 2:3,4" })]), "neither", 0],
  ["different chapter compound is not relevant", book([item({ book_id: "genesis", chapter: 2, label: "Genesis 2:3;4" })]), "neither", 0],
  ["unsupported existing cross-chapter", book([item({ chapter_end: 3 })]), "unsupported_only", 0],
  ["both existing guards", book([item({ chapter_end: 3 })],[item({ book_id: "genesis", chapter: 1, label: "Genesis 1:8;9" })]), "both", 0],
];
for (const [name, record, kind, covered] of tests) {
  const result = inspect(record, target);
  assert.equal(result.classification, kind, name);
  assert.equal(result.covering_count, covered, name);
}
for (const input of [null, {}, { book_id: "genesis", chapter: 1, verse_start: 0, verse_end: 0 }]) {
  assert.throws(() => inspect(book(), input), /target/i);
}
for (const record of [null, {}, { cross_references: [], treasury: null }]) {
  assert.throws(() => inspect(record, target), /arrays/i);
}
assert.equal(supported(item({ verse_start: 10, verse_end: 8 })), false);
assert.equal(supported(item({ chapter_end: 3 })), false);
assert.equal(supported(item({ book_id: "__proto__" })), false, "Prototype-like identities are not source namespaces.");
console.log(JSON.stringify({ status: "PASS", scope: "synthetic four-case classification only", cases: tests.length,
  invalid_target_cases: 3, invalid_record_cases: 3, no_corpus_access: true, no_writes: true }));
