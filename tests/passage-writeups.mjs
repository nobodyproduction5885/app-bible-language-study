#!/usr/bin/env node
// Synthetic, pure domain tests; no user data, browser/native profile or storage.
import assert from "node:assert/strict";
import {
  createPassageWriteup, findPassageWriteups, formatPassageWriteup,
  normalizePassageWriteup, PASSAGE_WRITEUP_SCHEMA, revisePassageWriteup,
} from "../app/src/passage-writeups.js";
import { createVerseTarget, createVerseRangeTarget, createTextSpanTarget } from "../app/src/semantic-targets.js";

const first = "2026-10-20T12:00:00.000Z";
const later = "2026-10-20T13:00:00.000Z";
const latest = "2026-10-20T14:00:00.000Z";
const john = createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: 1 });
const romans = createVerseRangeTarget({
  translation_id: "bsb", book_id: "romans", chapter: 8, verse_start: 28, verse_end: 30,
});
const kjvJohn = createVerseTarget({ translation_id: "kjv", book_id: "john", chapter: 1, verse_start: 1 });
const entry = target => ({ target: JSON.parse(JSON.stringify(target)) });
const input = () => ({
  id: "writeup:example_001",
  title: "Two passages",
  body: "A personal study observation, not an app verdict.\nGreek: λόγος.",
  references: [entry(john), entry(romans)],
  tag_ids: ["favorite", "tag:favorite", "inquiry"],
  created_at: first,
});
let count = 0;
function check(name, run) {
  try {
    run();
    count++;
  } catch (error) {
    error.message = name + ": " + error.message;
    throw error;
  }
}
const make = () => createPassageWriteup(input());

check("Stable identity, schema, versions and exact noncontiguous targets", () => {
  const note = make();
  assert.equal(note.schema, PASSAGE_WRITEUP_SCHEMA);
  assert.equal(note.version, 1);
  assert.equal(note.revision, 1);
  assert.equal(note.id, "writeup:example_001");
  assert.deepEqual(note.references.map(r => r.target.target_id), [john.target_id, romans.target_id]);
  assert.deepEqual(note.tag_ids, ["tag:favorite", "tag:inquiry"]);
  assert.equal(note.updated_at, first);
});
check("Original user input and deeply nested references cannot mutate normalized result", () => {
  const raw = input();
  const note = createPassageWriteup(raw);
  raw.references[0].target.reference.chapter = 5;
  raw.tag_ids.push("added");
  assert.equal(note.references[0].target.reference.chapter, 1);
  assert.equal(note.tag_ids.length, 2);
  assert(Object.isFrozen(note));
  assert(Object.isFrozen(note.references));
  assert(Object.isFrozen(note.references[0].target.reference));
  assert.throws(() => { note.references[0].target.reference.chapter = 5; }, TypeError);
});
check("Edition and canonical target cannot be synthesized from incomplete or forged input", () => {
  const bad = { ...john };
  delete bad.edition_id;
  assert.throws(() => createPassageWriteup({ ...input(), references: [entry(bad)] }), /identity\/edition/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [entry({ ...john, target_id: kjvJohn.target_id })] }), /identity\/edition/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [entry({ ...john, translation_id: "kjv" })] }), /identity\/edition/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [entry({ ...john, testament: "old" })] }), /identity\/edition/);
});
check("Verse range cannot silently coerce or repair malformed coordinates", () => {
  assert.throws(() => createPassageWriteup({ ...input(), references: [
    entry({ ...romans, reference: { ...romans.reference, verse_end: 1 } }),
  ] }), /identity\/edition/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [
    entry({ ...romans, reference: { ...romans.reference, chapter: "8" } }),
  ] }), /identity\/edition/);
});
check("First slice rejects source-token, text-span and book targets", () => {
  const span = createTextSpanTarget("john:1:1", { char_start: 0, char_end: 2, text_snapshot: "In" });
  assert.throws(() => createPassageWriteup({ ...input(), references: [entry(span)] }), /canonical verse or verse_range/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [entry({ ...john, target_type: "book" })] }), /canonical verse or verse_range/);
});
check("Strict schema and extra-field rejection preserve future migration boundaries", () => {
  const valid = make();
  assert.throws(() => normalizePassageWriteup({ ...valid, version: 2 }), /Unsupported/);
  assert.throws(() => normalizePassageWriteup({ ...valid, quotations: ["unverified"] }), /unsupported fields/);
  assert.throws(() => createPassageWriteup({ ...input(), unrelated: "hidden" }), /unsupported fields/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [
    { target: john, quotation: "unverified" },
  ] }), /unsupported fields/);
});
check("Source identity must be explicitly paired and version-pinned", () => {
  const sha = "sha256:" + "a".repeat(64);
  const record = createPassageWriteup({
    ...input(), references: [{ target: john, source_pack_id: "translation-bsb", source_revision: sha }],
  });
  assert.equal(record.references[0].source_revision, sha);
  assert.throws(() => createPassageWriteup({ ...input(), references: [
    { target: john, source_pack_id: "translation-bsb" },
  ] }), /supplied together/);
  assert.throws(() => createPassageWriteup({ ...input(), references: [
    { target: john, source_pack_id: "translation-bsb", source_revision: "unreviewed" },
  ] }), /supplied together/);
});
check("A write-up can distinguish BSB and KJV without text/edition substitution", () => {
  const record = createPassageWriteup({
    ...input(), references: [entry(john), entry(kjvJohn)],
  });
  assert.notEqual(record.references[0].target.target_id, record.references[1].target.target_id);
  assert.match(formatPassageWriteup(record), /John 1:1 \[KJV\]/);
  assert.match(formatPassageWriteup(record), /John 1:1 \[BSB\]/);
});
check("Duplicate canonical target is refused, not merged silently", () => {
  assert.throws(() => createPassageWriteup({
    ...input(), references: [entry(john), entry({ ...john })],
  }), /Duplicate canonical/);
});
check("Missing/invalid body, identifiers and timestamps fail closed", () => {
  assert.throws(() => createPassageWriteup({ ...input(), body: "   " }), /required/);
  assert.throws(() => createPassageWriteup({ ...input(), id: "writeup:__proto__" }), /stable write-up ID/);
  assert.throws(() => createPassageWriteup({ ...input(), id: "" }), /stable write-up ID/);
  assert.throws(() => createPassageWriteup({ ...input(), created_at: "yesterday" }), /UTC/);
  assert.throws(() => createPassageWriteup({ ...input(), updated_at: "2026-10-19T00:00:00.000Z" }), /predate/);
});
check("Tag aliases normalize but invalid identities are refused", () => {
  assert.deepEqual(make().tag_ids, ["tag:favorite", "tag:inquiry"]);
  assert.throws(() => createPassageWriteup({ ...input(), tag_ids: ["tag:__proto__"] }), /Invalid tag/);
  assert.throws(() => createPassageWriteup({ ...input(), tag_ids: Array(33).fill("favorite") }), /bounded array/);
});
check("Record bounds and timestamp precision prevent silent truncation", () => {
  assert.throws(() => createPassageWriteup({ ...input(), title: "x".repeat(161) }), /title/);
  assert.throws(() => createPassageWriteup({ ...input(), body: "x".repeat(40001) }), /40,000/);
  assert.throws(() => createPassageWriteup({ ...input(), references: Array(65).fill(entry(john)) }), /64/);
  assert.throws(() => createPassageWriteup({ ...input(), created_at: "2026-02-30T12:00:00.000Z" }), /UTC/);
});
check("Optimistic revisions preserve ID, created timestamp and original", () => {
  const old = make();
  const next = revisePassageWriteup(old, {
    title: "Updated title", body: "Edited without Bible source substitution.",
  }, { expected_revision: 1, updated_at: later });
  assert.equal(next.revision, 2);
  assert.equal(next.id, old.id);
  assert.equal(next.created_at, old.created_at);
  assert.equal(next.updated_at, later);
  assert.equal(old.revision, 1);
  assert.equal(old.body, input().body);
});
check("Stale and no-op edits are rejected rather than overwriting newer state", () => {
  const old = make();
  assert.throws(() => revisePassageWriteup(old, { title: "different" },
    { expected_revision: 0, updated_at: later }), /Stale/);
  assert.throws(() => revisePassageWriteup(old, {},
    { expected_revision: 1, updated_at: later }), /empty/);
  assert.throws(() => revisePassageWriteup(old, { title: "different" },
    { expected_revision: 1, updated_at: first }), /must advance/);
  assert.throws(() => revisePassageWriteup(old, { id: "writeup:other" },
    { expected_revision: 1, updated_at: later }), /unsupported fields/);
});
check("Search by body, title and tags does not invent matched source words", () => {
  const note = make();
  assert.equal(findPassageWriteups([note], { query: "λόγος" }).total_matches, 1);
  assert.equal(findPassageWriteups([note], { query: "two passages" }).total_matches, 1);
  assert.equal(findPassageWriteups([note], { tag_id: "favorite" }).total_matches, 1);
  assert.equal(findPassageWriteups([note], { tag_id: "question" }).total_matches, 0);
  assert.equal(findPassageWriteups([note], { query: "unpackaged word" }).total_matches, 0);
});
check("Passage filtering overlaps stored ranges only for the matching edition", () => {
  const note = make();
  const verse29 = createVerseTarget({ translation_id: "bsb", book_id: "romans", chapter: 8, verse_start: 29 });
  const kjv29 = createVerseTarget({ translation_id: "kjv", book_id: "romans", chapter: 8, verse_start: 29 });
  assert.equal(findPassageWriteups([note], { reference: verse29 }).total_matches, 1);
  assert.equal(findPassageWriteups([note], { reference: kjv29 }).total_matches, 0);
  assert.equal(findPassageWriteups([note], { reference: kjvJohn }).total_matches, 0);
});
check("Search ordering and limits are deterministic; invalid records fail rather than disappear", () => {
  const a = make();
  const b = createPassageWriteup({ ...input(), id: "writeup:example_002", updated_at: latest });
  const c = createPassageWriteup({ ...input(), id: "writeup:example_000", updated_at: latest });
  const rows = findPassageWriteups([b, a, c], { limit: 2 });
  assert.equal(rows.total_matches, 3);
  assert.equal(rows.more_results, true);
  assert.deepEqual(rows.records.map(r => r.id), ["writeup:example_000", "writeup:example_002"]);
  assert.throws(() => findPassageWriteups([a, { wrong: true }]), /unsupported fields/);
  assert.throws(() => findPassageWriteups([a], { limit: 101 }), /limit/);
});
check("Plain and Markdown copy separate interpretation from source references", () => {
  const note = make();
  const plain = formatPassageWriteup(note);
  const markdown = formatPassageWriteup(note, { format: "markdown" });
  assert.match(plain, /Personal interpretation \(user-authored\):/);
  assert.match(plain, /John 1:1 \[BSB\]/);
  assert.match(plain, /Romans 8:28–30 \[BSB\]/);
  assert.match(plain, /source revision unavailable/);
  assert.match(markdown, /^# Personal Bible study: Two passages/m);
  assert.match(markdown, /\*\*Tags:\*\* tag:favorite, tag:inquiry/);
  assert(!plain.includes("In the beginning was the Word"));
  assert(!markdown.includes("In the beginning was the Word"));
  assert.throws(() => formatPassageWriteup(note, { format: "html" }), /Only plain and markdown/);
});
check("Copy records only explicitly referenced source revision", () => {
  const sha = "sha256:" + "b".repeat(64);
  const note = createPassageWriteup({ ...input(), references: [
    { target: john, source_pack_id: "translation-bsb", source_revision: sha },
  ] });
  const text = formatPassageWriteup(note);
  assert(text.includes("translation-bsb"));
  assert(text.includes(sha));
  assert(text.includes("caller-declared"));
  assert(text.includes("not independently verified"));
  assert(!text.includes("In the beginning was the Word"));
});
console.log(JSON.stringify({ kind: "passage-writeup-domain", status: "PASS", cases: count }));
