// #181 — Persistent, bounded relationship order for Write-ups cross references.
// These links are not quotations, source verification, or new Scripture records.
// The existing unique reference targets remain the one attachment authority.
import { projectWriteupQueues } from "./passage-writeup-queues.js";
const MAX_LINKS = 128;
function requireValue(test, message) { if (!test) throw new Error(message); }
const targetId = row => row?.target?.target_id;

export function normalizeWriteupCrossReferenceLinks(value, references, blocks = []) {
  requireValue(Array.isArray(value) && value.length <= MAX_LINKS,
    "Write-up cross-reference links must be a bounded array.");
  requireValue(Array.isArray(references) && Array.isArray(blocks),
    "Cross-reference links require attached passages and quotation placements.");
  const byId = new Map(references.map(row => [targetId(row), row]));
  const quoted = new Set(blocks.map(block => block.target_id));
  const seen = new Set(), childIds = new Set();
  const result = value.map(link => {
    requireValue(link && typeof link === "object" && !Array.isArray(link) &&
      Object.keys(link).length === 2 &&
      Object.hasOwn(link, "anchor_target_id") && Object.hasOwn(link, "child_target_id"),
      "A cross-reference link requires only an anchor and a child target.");
    const { anchor_target_id: anchor, child_target_id: child } = link;
    requireValue(typeof anchor === "string" && typeof child === "string" &&
      anchor !== child && byId.has(anchor) && byId.has(child),
      "Cross-reference links must connect distinct attached passages.");
    requireValue(byId.get(anchor)?.target?.target_type === "verse",
      "Cross-reference anchors must be exact individual verses.");
    requireValue(!quoted.has(child), "A quoted passage cannot also be a nested cross reference.");
    const key = JSON.stringify([anchor, child]);
    requireValue(!seen.has(key), "Duplicate cross-reference link for one anchor.");
    seen.add(key); childIds.add(child);
    return Object.freeze({ anchor_target_id: anchor, child_target_id: child });
  });
  requireValue(result.every(link => !childIds.has(link.anchor_target_id)),
    "Nested cross references must remain one level deep without cycles.");
  return Object.freeze(result);
}

export function crossReferenceChildren(links, anchorId) {
  return links.filter(link => link.anchor_target_id === anchorId)
    .map(link => link.child_target_id);
}

export function linkedCrossReferenceTargets(links) {
  return new Set(links.map(link => link.child_target_id));
}

export function linkWriteupCrossReference(references, links, anchorId, childId, blocks = []) {
  const current = normalizeWriteupCrossReferenceLinks(links, references, blocks);
  if (current.some(link => link.anchor_target_id === anchorId && link.child_target_id === childId)) {
    return [...current];
  }
  return [...normalizeWriteupCrossReferenceLinks([
    ...current, { anchor_target_id: anchorId, child_target_id: childId },
  ], references, blocks)];
}

export function unlinkWriteupCrossReference(links, anchorId, childId) {
  return links.filter(link => link.anchor_target_id !== anchorId || link.child_target_id !== childId);
}

export function dropWriteupCrossReferenceTarget(links, targetId) {
  return links.filter(link => link.anchor_target_id !== targetId && link.child_target_id !== targetId);
}

// Reorder only siblings of the same anchor. The array's serialized order is
// the durable child order; no transient rank or duplicate target is created.
export function stepWriteupCrossReference(links, anchorId, childId, direction) {
  requireValue(direction === -1 || direction === 1, "Move direction must be -1 or 1.");
  const siblings = links.map((link, index) => ({ link, index }))
    .filter(item => item.link.anchor_target_id === anchorId);
  const pos = siblings.findIndex(item => item.link.child_target_id === childId);
  if (pos < 0 || pos + direction < 0 || pos + direction >= siblings.length) return [...links];
  const result = [...links], first = siblings[pos].index, second = siblings[pos + direction].index;
  [result[first], result[second]] = [result[second], result[first]];
  return result;
}

export function stepRootSupportingReference(references, blocks, links, targetId, direction) {
  requireValue(direction === -1 || direction === 1, "Move direction must be -1 or 1.");
  const nested = linkedCrossReferenceTargets(links);
  const parents = projectWriteupQueues(references, blocks).supporting
    .filter(row => !nested.has(targetIdOf(row)));
  const pos = parents.findIndex(row => targetIdOf(row) === targetId);
  if (pos < 0 || pos + direction < 0 || pos + direction >= parents.length) {
    return [...references];
  }
  const otherId = targetIdOf(parents[pos + direction]);
  const output = [...references];
  const a = output.findIndex(row => targetIdOf(row) === targetId);
  const b = output.findIndex(row => targetIdOf(row) === otherId);
  [output[a], output[b]] = [output[b], output[a]];
  return output;
}
function targetIdOf(row) { return row?.target?.target_id; }
