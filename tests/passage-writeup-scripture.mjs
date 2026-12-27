import assert from "node:assert/strict";
import { createVerseTarget, createVerseRangeTarget } from "../app/src/semantic-targets.js";
import { createPassageWriteup, formatPassageWriteup } from "../app/src/passage-writeups.js";
import { resolveWriteupScripture, formatWriteupWithScripture } from "../app/src/passage-writeup-scripture.js";
const first = { target: createVerseRangeTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: 1, verse_end: 2 }) };
const second = { target: createVerseTarget({ translation_id: "kjv", book_id: "john", chapter: 1, verse_start: 3 }) };
const result = (translation_id, from, to) => ({ status: "available", translation_id,
  verses: Array.from({ length: to - from + 1 }, (_, index) => ({ chapter: 1, verse: from + index,
    text: "Synthetic exact source " + translation_id + " " + (from + index) + "  \u05e9\u05dc\u05d5\u05dd" })) });
const loaded = result("bsb", 1, 2);
const good = await resolveWriteupScripture(first, async () => loaded);
assert.equal(good.status, "available");
assert.equal(good.verses[0].text, loaded.verses[0].text);
for (const invalid of [null, { status: "error" }, result("kjv", 1, 2), result("bsb", 1, 1),
  result("bsb", 2, 3), { ...loaded, verses: [{ ...loaded.verses[0], text: " " }, loaded.verses[1]] }]) {
  assert.equal((await resolveWriteupScripture(first, async () => invalid)).status, "unavailable");
}
assert.equal((await resolveWriteupScripture(first, async () => { throw new Error("offline"); })).status, "unavailable");
let calls = 0;
assert.equal((await resolveWriteupScripture({ ...first, source_pack_id: "historic", source_revision: "sha256:" + "a".repeat(64) },
  async () => { calls++; return loaded; })).status, "unavailable");
assert.equal(calls, 0, "Unverified pinned provenance never silently becomes current text");
const personal = "Authored words stay separate. <img> **literal**";
const base = { id: "writeup:quoted", body: personal, references: [first, second], created_at: "2026-11-06T12:00:00.000Z" };
const old = createPassageWriteup(base);
assert.equal(formatWriteupWithScripture(old, new Map()), formatPassageWriteup(old));
const note = createPassageWriteup({ ...base, scripture_blocks: [
  { target_id: first.target.target_id, placement: "above" },
  { target_id: second.target.target_id, placement: "below" },
] });
const resolved = new Map([[first.target.target_id, good], [second.target.target_id,
  await resolveWriteupScripture(second, async () => result("kjv", 3, 3))]]);
const options = { labelForReference: row => row.target.edition_id.toUpperCase(), noticeForEdition: id => "Synthetic rights " + id };
for (const format of ["plain", "markdown"]) {
  const text = formatWriteupWithScripture(note, resolved, { ...options, format });
  assert(text.indexOf(loaded.verses[0].text) < text.indexOf(personal));
  assert(text.indexOf(result("kjv", 3, 3).verses[0].text) > text.indexOf(personal));
  assert(text.includes("Scripture quotation") && text.includes("Personal interpretation (user-authored)"));
  assert(text.includes("Synthetic rights bsb") && text.includes("Synthetic rights kjv"));
}
assert.throws(() => formatWriteupWithScripture(note, new Map(), options), /could not be verified/);
const swapped = new Map(resolved);
swapped.set(first.target.target_id, { ...good, edition_id: "kjv" });
assert.throws(() => formatWriteupWithScripture(note, swapped, options), /could not be verified/);
const third = { target: createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: 5 }) };
const mixed = createPassageWriteup({ ...base, references: [first, second, third],
  scripture_blocks: [{ target_id: second.target.target_id, placement: "below" },
    { target_id: first.target.target_id, placement: "above" }] });
const labels = { labelForReference: row => row.target.target_id, noticeForEdition: () => "" };
for (const format of ["plain", "markdown"]) {
  const output = formatWriteupWithScripture(mixed, resolved, { ...labels, format });
  const before = "Scripture quotation — " + first.target.target_id;
  const after = "Scripture quotation — " + second.target.target_id;
  assert(output.indexOf(before) < output.indexOf("Personal interpretation (user-authored)"));
  assert(output.indexOf(after) > output.indexOf("Personal interpretation (user-authored)"));
  assert(output.includes("Supporting references (edition-scoped; no quotation):"));
  assert(output.includes("- " + third.target.target_id));
  assert(!output.includes("- " + first.target.target_id), "An already quoted passage must not duplicate in the supporting footer");
  assert(!output.includes("- " + second.target.target_id), "An already quoted passage must not duplicate in the supporting footer");
}
const quotedOnly = createPassageWriteup({ ...base, scripture_blocks: [
  { target_id: first.target.target_id, placement: "above" },
  { target_id: second.target.target_id, placement: "above" }] });
const quotedText = formatWriteupWithScripture(quotedOnly, resolved, labels);
assert(quotedText.indexOf(first.target.target_id) < quotedText.indexOf(second.target.target_id));
assert(!quotedText.includes("Supporting references (edition-scoped; no quotation):"));
assert.equal(note.body, personal);
console.log("PASS: exact edition/coverage, unavailable and pinned-source refusal, inline ordering, rights, legacy and safe copy");
