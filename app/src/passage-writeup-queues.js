// Pure, app-local composition order for existing Write-ups v1/v2 references.
// Scripture text is never persisted by these projections or move operations.
const QUOTE_PLACEMENTS = new Set(["above", "below"]);
const DIRECTIONS = new Set([-1, 1]);
function requireValue(condition, message) {
  if (!condition) throw new Error(message);
}
function idOf(row) { return row?.target?.target_id; }

export function projectWriteupQueues(references, blocks) {
  requireValue(Array.isArray(references) && Array.isArray(blocks), "References and placements must be arrays.");
  const byId = new Map(references.map(row => [idOf(row), row]));
  const used = new Set();
  const above = [], below = [];
  for (const block of blocks) {
    requireValue(QUOTE_PLACEMENTS.has(block?.placement) && byId.has(block.target_id) &&
      !used.has(block.target_id), "Invalid or duplicate quotation placement.");
    used.add(block.target_id);
    (block.placement === "above" ? above : below).push(byId.get(block.target_id));
  }
  const supporting = references.filter(row => !used.has(idOf(row)));
  return { above, below, supporting };
}

// beforeId is an optional existing quotation in the destination group.
// Omission appends to that group. "reference" removes only the placement.
export function placeWriteupBlock(blocks, targetId, placement, beforeId = null) {
  requireValue(Array.isArray(blocks) && typeof targetId === "string" && targetId,
    "Placement needs a canonical target.");
  requireValue(placement === "reference" || QUOTE_PLACEMENTS.has(placement),
    "Unsupported Scripture placement.");
  const source = blocks.find(block => block.target_id === targetId);
  if (placement === "reference") {
    requireValue(beforeId === null, "Reference-only placement cannot have a quotation position.");
    return blocks.filter(block => block.target_id !== targetId);
  }
  if (beforeId === targetId && source?.placement === placement) return [...blocks];
  const rest = blocks.filter(block => block.target_id !== targetId);
  const next = { target_id: targetId, placement };
  let index;
  if (beforeId !== null) {
    index = rest.findIndex(block => block.target_id === beforeId && block.placement === placement);
    requireValue(index >= 0, "Drop destination must be in the selected Scripture group.");
  } else {
    index = rest.reduce((last, block, i) => block.placement === placement ? i + 1 : last, rest.length);
  }
  const output = [...rest];
  output.splice(index, 0, next);
  return output;
}

export function stepWriteupBlock(blocks, targetId, direction) {
  requireValue(DIRECTIONS.has(direction), "Reorder direction must be -1 or 1.");
  const index = blocks.findIndex(block => block.target_id === targetId);
  if (index < 0) return [...blocks];
  const position = blocks.slice(0, index).filter(block => block.placement === blocks[index].placement).length;
  const inGroup = blocks.map((block, i) => ({ block, i }))
    .filter(row => row.block.placement === blocks[index].placement);
  const nextPosition = position + direction;
  if (nextPosition < 0 || nextPosition >= inGroup.length) return [...blocks];
  const otherIndex = inGroup[nextPosition].i;
  const output = [...blocks];
  [output[index], output[otherIndex]] = [output[otherIndex], output[index]];
  return output;
}

export function stepSupportingReference(references, blocks, targetId, direction) {
  requireValue(DIRECTIONS.has(direction), "Reorder direction must be -1 or 1.");
  const supporting = projectWriteupQueues(references, blocks).supporting;
  const index = supporting.findIndex(row => idOf(row) === targetId);
  const neighbor = supporting[index + direction];
  if (index < 0 || !neighbor) return [...references];
  const currentIndex = references.findIndex(row => idOf(row) === targetId);
  const otherIndex = references.findIndex(row => idOf(row) === idOf(neighbor));
  const output = [...references];
  [output[currentIndex], output[otherIndex]] = [output[otherIndex], output[currentIndex]];
  return output;
}

// Insert one reference within the supporting queue without changing quotation
// order. A caller moving a quotation here removes its placement first.
export function placeSupportingReference(references, blocks, targetId, beforeId = null) {
  const supporting = projectWriteupQueues(references, blocks).supporting;
  requireValue(supporting.some(row => idOf(row) === targetId), "Only a supporting reference can be ordered here.");
  if (beforeId === targetId) return [...references];
  requireValue(beforeId === null || supporting.some(row => idOf(row) === beforeId),
    "Drop destination must be a supporting reference.");
  const source = references.find(row => idOf(row) === targetId);
  const rest = references.filter(row => idOf(row) !== targetId);
  const supportingIds = new Set(supporting.map(idOf));
  const index = beforeId === null
    ? rest.reduce((last, row, i) => supportingIds.has(idOf(row)) ? i + 1 : last, rest.length)
    : rest.findIndex(row => idOf(row) === beforeId);
  const output = [...rest];
  output.splice(index, 0, source);
  return output;
}
