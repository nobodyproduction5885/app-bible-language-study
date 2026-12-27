import assert from "node:assert/strict";
import { projectWriteupQueues, placeWriteupBlock, stepWriteupBlock, stepSupportingReference, placeSupportingReference } from
  "../app/src/passage-writeup-queues.js";

const row = (id) => ({ target: { target_id: id }, source_pack_id: null, source_revision: null });
const references = ["a", "b", "c", "d", "e"].map(row);
const blocks = [
  { target_id: "d", placement: "below" },
  { target_id: "a", placement: "above" },
  { target_id: "c", placement: "above" },
];
const ids = items => items.map(item => item.target.target_id);
let groups = projectWriteupQueues(references, blocks);
assert.deepEqual(ids(groups.above), ["a", "c"]);
assert.deepEqual(ids(groups.below), ["d"]);
assert.deepEqual(ids(groups.supporting), ["b", "e"]);
assert.deepEqual(ids(projectWriteupQueues(references, []).supporting), ["a", "b", "c", "d", "e"]);
assert.throws(() => projectWriteupQueues(references, [...blocks, blocks[0]]), /duplicate/);
assert.throws(() => projectWriteupQueues(references, [{ target_id: "missing", placement: "above" }]), /Invalid/);
assert.deepEqual(stepWriteupBlock(blocks, "a", -1), blocks);
assert.deepEqual(stepWriteupBlock(blocks, "d", 1), blocks);
let changed = stepWriteupBlock(blocks, "c", -1);
assert.deepEqual(ids(projectWriteupQueues(references, changed).above), ["c", "a"]);
changed = stepWriteupBlock(changed, "c", 1);
assert.deepEqual(ids(projectWriteupQueues(references, changed).above), ["a", "c"]);
changed = placeWriteupBlock(changed, "b", "below");
assert.deepEqual(ids(projectWriteupQueues(references, changed).below), ["d", "b"]);
changed = placeWriteupBlock(changed, "e", "above", "c");
assert.deepEqual(ids(projectWriteupQueues(references, changed).above), ["a", "e", "c"]);
changed = placeWriteupBlock(changed, "d", "above", "e");
assert.deepEqual(ids(projectWriteupQueues(references, changed).above), ["a", "d", "e", "c"]);
assert.deepEqual(ids(projectWriteupQueues(references, changed).below), ["b"]);
changed = placeWriteupBlock(changed, "d", "reference");
assert.deepEqual(ids(projectWriteupQueues(references, changed).supporting), ["d"]);
assert.throws(() => placeWriteupBlock(blocks, "b", "inside"), /Unsupported/);
assert.throws(() => placeWriteupBlock(blocks, "b", "above", "d"), /destination/);
assert.deepEqual(ids(projectWriteupQueues(references,
  placeWriteupBlock(blocks, "a", "above", "a")).above), ["a", "c"]);
let supportingOrder = stepSupportingReference(references, blocks, "e", -1);
assert.deepEqual(ids(projectWriteupQueues(supportingOrder, blocks).supporting), ["e", "b"]);
assert.deepEqual(ids(stepSupportingReference(references, blocks, "b", -1)), ids(references));
assert.deepEqual(ids(stepSupportingReference(references, blocks, "e", 1)), ids(references));
assert.deepEqual(ids(projectWriteupQueues(placeSupportingReference(references, blocks, "e", "b"), blocks).supporting), ["e", "b"]);
assert.deepEqual(ids(projectWriteupQueues(placeSupportingReference(references, blocks, "b"), blocks).supporting), ["e", "b"]);
assert.deepEqual(placeSupportingReference(references, blocks, "b", "b"), references);
assert.throws(() => placeSupportingReference(references, blocks, "a", "b"), /Only a supporting/);
assert.throws(() => placeSupportingReference(references, blocks, "b", "a"), /destination/);
assert.throws(() => placeSupportingReference(references, blocks, "missing"), /Only a supporting/);
const withoutQuote = placeWriteupBlock(blocks, "a", "reference");
const movedToSupport = placeSupportingReference(references, withoutQuote, "a", "e");
assert.deepEqual(ids(projectWriteupQueues(movedToSupport, withoutQuote).supporting), ["b", "a", "e"]);
assert.deepEqual(projectWriteupQueues(movedToSupport, withoutQuote).above, [references[2]]);
assert.deepEqual(ids(references), ["a", "b", "c", "d", "e"], "Reference moves leave input order intact.");
assert.deepEqual(blocks, [
  { target_id: "d", placement: "below" },
  { target_id: "a", placement: "above" },
  { target_id: "c", placement: "above" },
], "Pure projection and moves must never mutate the Saved source arrays.");
console.log("PASS: Write-ups ordered Above/Below/Supporting queues and bounded moves");
