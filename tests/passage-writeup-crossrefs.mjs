#!/usr/bin/env node
import assert from "node:assert/strict";
import { createVerseTarget } from "../app/src/semantic-targets.js";
import {
  normalizeWriteupCrossReferenceLinks, crossReferenceChildren,
  linkWriteupCrossReference, unlinkWriteupCrossReference,
  dropWriteupCrossReferenceTarget, stepWriteupCrossReference,
  stepRootSupportingReference,
} from "../app/src/passage-writeup-crossrefs.js";
import { createPassageWriteup, normalizePassageWriteup, formatPassageWriteup } from "../app/src/passage-writeups.js";
import { createPassageWriteupDraft, revisePassageWriteupDraft, savedPassageWriteupFromDraft } from "../app/src/passage-writeup-drafts.js";

const attach = (book, chapter, verse) => ({
  target: createVerseTarget({ translation_id: "bsb", book_id: book, chapter, verse_start: verse }),
  source_pack_id: null, source_revision: null,
});
const refs = [attach("john", 1, 1), attach("john", 1, 3),
  attach("genesis", 1, 1), attach("1_corinthians", 3, 2)];
const [parent, otherParent, first, second] = refs.map(row => row.target.target_id);
let links = linkWriteupCrossReference(refs, [], parent, first);
links = linkWriteupCrossReference(refs, links, parent, second);
assert.deepEqual(crossReferenceChildren(links, parent), [first, second]);
assert.deepEqual(crossReferenceChildren(stepWriteupCrossReference(links, parent, second, -1), parent),
  [second, first], "Only siblings of a source verse are reorderable");
assert.deepEqual(crossReferenceChildren(stepWriteupCrossReference(links, parent, first, -1), parent),
  [first, second], "Cannot move the first child beyond its group");
assert.deepEqual(linkWriteupCrossReference(refs, links, parent, first), links,
  "A repeated click never duplicates an existing link");
links = linkWriteupCrossReference(refs, links, otherParent, second);
assert.deepEqual(crossReferenceChildren(links, otherParent), [second],
  "A source-qualified child may be shared by two deliberately attached parent verses");
assert.deepEqual(crossReferenceChildren(unlinkWriteupCrossReference(links, parent, second), parent), [first]);
assert.deepEqual(crossReferenceChildren(dropWriteupCrossReferenceTarget(links, parent), otherParent), [second],
  "Removing one parent does not mutate other parents");
assert.deepEqual(stepRootSupportingReference(refs, [], links, otherParent, -1)
  .map(row => row.target.target_id).filter(id => id === parent || id === otherParent),
  [otherParent, parent], "Parent moves do not mix with nested cross references");

assert.throws(() => normalizeWriteupCrossReferenceLinks(
  [{ anchor_target_id: parent, child_target_id: parent }], refs), /distinct/);
assert.throws(() => normalizeWriteupCrossReferenceLinks([
  { anchor_target_id: parent, child_target_id: first },
  { anchor_target_id: first, child_target_id: second },
], refs), /one level|nested/i);
assert.throws(() => normalizeWriteupCrossReferenceLinks(
  [{ anchor_target_id: parent, child_target_id: first }], refs,
  [{ target_id: first, placement: "above" }]), /quoted/);
assert.throws(() => normalizeWriteupCrossReferenceLinks(
  [{ anchor_target_id: parent, child_target_id: first }, { anchor_target_id: parent, child_target_id: first }], refs), /Duplicate/);
assert.throws(() => normalizeWriteupCrossReferenceLinks(
  [{ anchor_target_id: parent, child_target_id: "missing" }], refs), /attached/);

const activeLinks = [
  { anchor_target_id: parent, child_target_id: first },
  { anchor_target_id: parent, child_target_id: second },
];
const created = "2026-11-09T19:00:00.000Z";
const saved = createPassageWriteup({
  id: "writeup:nested-crossrefs", body: "Owner-authored study body",
  references: refs, scripture_blocks: [], cross_reference_links: activeLinks,
  created_at: created,
});
assert.equal(saved.schema, "bibleapp:passage-writeup:v2");
assert.deepEqual(normalizePassageWriteup(saved).cross_reference_links, activeLinks);
assert.match(formatPassageWriteup(saved), /  - Cross reference: Genesis 1:1/,
  "Portable text explains the nested relationship without storing verse wording");

const draft = createPassageWriteupDraft({
  id: saved.id, body: saved.body, title: "", tag_ids: [],
  references: refs, scripture_blocks: [], cross_reference_links: activeLinks,
  base_saved: saved, created_at: "2026-11-09T19:00:01.000Z",
  updated_at: "2026-11-09T19:00:01.000Z",
});
assert.deepEqual(draft.cross_reference_links, activeLinks);
const erased = revisePassageWriteupDraft(draft, { cross_reference_links: [] }, {
  expected_revision: draft.revision,
  updated_at: "2026-11-09T19:00:02.000Z",
});
assert.deepEqual(erased.cross_reference_links, [],
  "The last link removal is persisted as an explicit empty relation array");
const committed = savedPassageWriteupFromDraft(erased, "2026-11-09T19:00:03.000Z");
assert.deepEqual(committed.cross_reference_links, [], "Explicit Save must retain removal of the last link");
assert.deepEqual(committed.references, refs, "Unlinking alone cannot silently delete canonical references");
console.log("Write-ups cross-reference hierarchy and draft/Save round-trip PASS");
