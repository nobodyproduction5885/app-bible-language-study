import { normalizeTarget, createVerseTarget } from "./semantic-targets.js";
import { contextTargetContains, CONTEXT_ROLES, CONTEXT_BASES, CONTEXT_REVIEW_STATUSES } from "./biblical-context.js";

export function requireSnapshot(condition, message) {
  if (!condition) throw new TypeError("Theory persistence: " + message);
}
export const snapshotIdentity = (value) => typeof value === "string" && /^[a-z][a-z0-9._:-]+$/.test(value);
const nonempty = (value) => typeof value === "string" && value.trim().length > 0;
export function freezeSnapshot(value) {
  if (value && typeof value === "object" && !Object.isFrozen(value)) {
    Object.values(value).forEach(freezeSnapshot);
    Object.freeze(value);
  }
  return value;
}
// Validate descriptors before reading values. JSON adapters normally supply this
// shape; direct callers must not introduce accessors, holes, symbols or cycles.
export function copySnapshotData(value, seen = new Set()) {
  if (value === null || typeof value === "string" || typeof value === "boolean") return value;
  if (typeof value === "number") {
    requireSnapshot(Number.isFinite(value), "finite JSON number required");
    return value;
  }
  requireSnapshot(value && typeof value === "object" && !seen.has(value), "acyclic plain JSON data required");
  seen.add(value);
  const keys = Reflect.ownKeys(value);
  let result;
  if (Array.isArray(value)) {
    requireSnapshot(Object.getPrototypeOf(value) === Array.prototype && keys.length === value.length + 1 &&
      keys.every((key) => key === "length" || (typeof key === "string" && String(Number(key)) === key &&
        Number.isSafeInteger(Number(key)) && Number(key) >= 0 && Number(key) < value.length &&
        Object.getOwnPropertyDescriptor(value, key).enumerable &&
        Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), "value"))), "dense plain array required");
    result = value.map((entry) => copySnapshotData(entry, seen));
  } else {
    requireSnapshot(Object.getPrototypeOf(value) === Object.prototype && keys.every((key) =>
      typeof key === "string" && Object.getOwnPropertyDescriptor(value, key).enumerable &&
      Object.hasOwn(Object.getOwnPropertyDescriptor(value, key), "value")), "plain enumerable object data required");
    result = Object.fromEntries(keys.sort().map((key) => [key, copySnapshotData(value[key], seen)]));
  }
  seen.delete(value);
  return result;
}
export function exactSnapshotFields(value, required, optional = []) {
  requireSnapshot(value && Object.getPrototypeOf(value) === Object.prototype &&
    required.every((key) => Object.hasOwn(value, key)) &&
    Object.keys(value).every((key) => required.includes(key) || optional.includes(key)), "unknown or missing snapshot field");
}
export const snapshotKey = (value) => JSON.stringify(copySnapshotData(value));
export const sameSnapshot = (a, b) => snapshotKey(a) === snapshotKey(b);
function array(value, label) { requireSnapshot(Array.isArray(value), label + " array required"); }
function uniqueStrings(value, predicate, label, nonemptyArray = false) {
  array(value, label);
  requireSnapshot((!nonemptyArray || value.length > 0) && value.every(predicate) && new Set(value).size === value.length,
    "invalid " + label);
}
// Compact context stores target IDs, not full source text. Reconstruct only the
// coordinates needed to validate canonical IDs and containment, never scripture
// or a live context resolver. Metadata absent from an ID is deliberately empty.
function targetFromId(id) {
  requireSnapshot(typeof id === "string", "context target ID required");
  const parts = id.split(":");
  const type = parts[1];
  const counts = { book: 0, chapter: 1, verse: 2, verse_range: 3, text_span: 4, source_token: 3, source_token_span: 4 };
  requireSnapshot(parts[0] === "target" && Object.hasOwn(counts, type), "unsupported context target ID");
  const count = counts[type];
  const bookIndex = parts.length - count - 1;
  requireSnapshot(bookIndex >= 4, "malformed context target ID");
  const numbers = parts.slice(bookIndex + 1).map(Number);
  requireSnapshot(numbers.every(Number.isSafeInteger), "unsafe context target coordinates");
  const input = { target_type: type, translation_id: parts.slice(2, bookIndex - 1).join(":"),
    reference: { book_id: parts[bookIndex], chapter: numbers[0], verse_start: numbers[1],
      verse_end: type === "verse_range" ? numbers[2] : numbers[1] } };
  if (type === "text_span") input.anchor = { char_start: numbers[2], char_end: numbers[3], text_snapshot: "" };
  if (type === "source_token") input.token = { token_index: numbers[2] };
  if (type === "source_token_span") input.token_span = { token_start: numbers[2], token_end: numbers[3] };
  const target = normalizeTarget(input);
  requireSnapshot(target && target.target_id === id, "noncanonical context target ID");
  return target;
}
// Derived proof consumers can inspect retained scene bounds through the same
// canonical historical-target parser used to validate captured context.
export { targetFromId as historicalContextTarget };
function contextReferenceKey(target) {
  const parts = [target.translation_id, target.testament, target.reference.book_id];
  if (target.target_type !== "book") parts.push(target.reference.chapter);
  if (!["book", "chapter"].includes(target.target_type)) parts.push(target.reference.verse_start);
  return parts.join(":");
}

// A v1 historical compact projection is a closed format. This checks structural
// authority lanes and captured provenance; it does not claim today’s corpus or
// project metadata agrees with the historical snapshot.
export function validateHistoricalCitationContext(context, selectedTarget) {
  exactSnapshotFields(context, ["status", "bundle_ids", "queries", "frames", "roles", "relations", "interpretations", "overridden_roles"]);
  uniqueStrings(context.bundle_ids, snapshotIdentity, "context bundle IDs");
  requireSnapshot(context.bundle_ids.length <= 1, "one captured context bundle supported");
  for (const key of ["queries", "frames", "roles", "relations", "interpretations", "overridden_roles"]) array(context[key], key);
  const queries = new Map();
  let available = 0;
  for (const query of context.queries) {
    exactSnapshotFields(query, ["target_id", "lane", "status", "reason", "reference_key"]);
    const target = targetFromId(query.target_id);
    requireSnapshot(!queries.has(query.target_id) && ["selection", "surrounding"].includes(query.lane), "invalid context query");
    if (query.status === "available") {
      available += 1;
      requireSnapshot(query.reason === null && query.reference_key === contextReferenceKey(target), "invalid available context query");
    } else {
      requireSnapshot(query.status === "unavailable" && ["not_supplied", "outside_supplied_references"].includes(query.reason) &&
        query.reference_key === null, "invalid unavailable context query");
    }
    queries.set(query.target_id, { query, target });
  }
  requireSnapshot(context.status === (available === context.queries.length ? "available" : "incomplete") &&
    context.bundle_ids.length === (available ? 1 : 0), "context completeness disagrees with queries");
  if (context.queries.some((query) => query.reason === "not_supplied")) {
    requireSnapshot(context.queries.every((query) => query.reason === "not_supplied"), "mixed absent and supplied context");
  }
  const recordIds = new Set();
  const sourceVersions = new Map();
  const common = ["record_id", "scope_target_id", "basis", "review_status", "uncertainty", "provenance", "queried_target_ids"];
  const extra = { frames: ["frame_kind"], roles: ["role", "entity_id", "label"],
    relations: ["predicate", "subject_id", "subject", "object_id", "object", "statement_kind"],
    interpretations: ["statement", "attributed_to_source_id"] };
  const targets = new Map();
  for (const [collection, additional] of Object.entries(extra)) {
    for (const entry of context[collection]) {
      exactSnapshotFields(entry, [...common, ...additional], collection === "relations" ? ["attributed_to_id"] : []);
      requireSnapshot(snapshotIdentity(entry.record_id) && !recordIds.has(entry.record_id), "duplicate or invalid context record ID");
      recordIds.add(entry.record_id);
      const scope = targetFromId(entry.scope_target_id);
      targets.set(entry.record_id, scope);
      requireSnapshot(CONTEXT_BASES.includes(entry.basis) && (entry.basis === "interpretive") === (collection === "interpretations") &&
        CONTEXT_REVIEW_STATUSES.includes(entry.review_status) && entry.review_status !== "superseded", "invalid context authority lane");
      if (entry.uncertainty !== null) {
        exactSnapshotFields(entry.uncertainty, ["reason", "competing_group"]);
        requireSnapshot(nonempty(entry.uncertainty.reason) &&
          (entry.uncertainty.competing_group === null || nonempty(entry.uncertainty.competing_group)), "invalid context uncertainty");
      }
      array(entry.provenance, "provenance");
      requireSnapshot(entry.provenance.length > 0, "context provenance required");
      for (const proof of entry.provenance) {
        exactSnapshotFields(proof, ["source_id", "source_version", "target_id", "note"]);
        requireSnapshot(snapshotIdentity(proof.source_id) && nonempty(proof.source_version) && nonempty(proof.note), "invalid historical provenance");
        requireSnapshot(!sourceVersions.has(proof.source_id) || sourceVersions.get(proof.source_id) === proof.source_version,
          "conflicting historical source versions");
        sourceVersions.set(proof.source_id, proof.source_version);
        if (proof.target_id !== null) targetFromId(proof.target_id);
      }
      uniqueStrings(entry.queried_target_ids, (id) => {
        const item = queries.get(id);
        return item?.query.status === "available" && contextTargetContains(scope, item.target);
      }, "context record query IDs", true);
      if (collection === "frames") requireSnapshot(["book", "chapter", "scene", "speech", "verse", "selection"].includes(entry.frame_kind), "invalid frame kind");
      if (collection === "roles") requireSnapshot(CONTEXT_ROLES.includes(entry.role) && snapshotIdentity(entry.entity_id) &&
        (entry.label === null || nonempty(entry.label)), "invalid context role");
      if (collection === "relations") requireSnapshot(typeof entry.predicate === "string" && /^[a-z][a-z_]+$/.test(entry.predicate) &&
        snapshotIdentity(entry.subject_id) && snapshotIdentity(entry.object_id) &&
        (entry.subject === null || nonempty(entry.subject)) && (entry.object === null || nonempty(entry.object)) &&
        ["narrative", "reported_speech", "question"].includes(entry.statement_kind) &&
        (entry.statement_kind === "narrative" ? entry.attributed_to_id == null || snapshotIdentity(entry.attributed_to_id) : snapshotIdentity(entry.attributed_to_id)),
      "invalid or unattributed context relation");
      if (collection === "interpretations") requireSnapshot(nonempty(entry.statement) && snapshotIdentity(entry.attributed_to_source_id) &&
        entry.provenance.some((proof) => proof.source_id === entry.attributed_to_source_id), "invalid interpretation attribution");
    }
  }
  const selected = [{ target_id: selectedTarget.target_id, lane: "selection" }];
  if (selectedTarget.target_type === "verse_range") {
    const ref = selectedTarget.reference;
    requireSnapshot(ref.verse_end - ref.verse_start < 1000, "selection too broad");
    for (let verse = ref.verse_start; verse <= ref.verse_end; verse += 1) selected.push({
      target_id: createVerseTarget({ translation_id: selectedTarget.translation_id, book_id: ref.book_id, chapter: ref.chapter, verse }).target_id,
      lane: "selection",
    });
  }
  const expected = [...selected];
  const included = new Set(expected.map((query) => query.target_id));
  for (const scene of context.frames.filter((frame) => frame.frame_kind === "scene" &&
    frame.queried_target_ids.some((id) => selected.some((query) => query.target_id === id)))) {
    const scope = targets.get(scene.record_id);
    const ref = scope.reference;
    if (!Number.isSafeInteger(ref.verse_end) || ref.verse_end - ref.verse_start >= 1000) continue;
    for (let verse = ref.verse_start; verse <= ref.verse_end; verse += 1) {
      const id = createVerseTarget({ translation_id: scope.translation_id, book_id: ref.book_id, chapter: ref.chapter, verse }).target_id;
      if (included.has(id)) continue;
      included.add(id);
      expected.push({ target_id: id, lane: "surrounding" });
    }
  }
  requireSnapshot(sameSnapshot(expected, context.queries.map(({ target_id, lane }) => ({ target_id, lane }))), "context query coverage mismatch");
  const overridden = new Set();
  for (const entry of context.overridden_roles) {
    exactSnapshotFields(entry, ["target_id", "record_id", "overridden_by"]);
    const key = JSON.stringify([entry.target_id, entry.record_id]);
    requireSnapshot(queries.get(entry.target_id)?.query.status === "available" && snapshotIdentity(entry.record_id) && !overridden.has(key), "invalid overridden role");
    uniqueStrings(entry.overridden_by, (id) => snapshotIdentity(id) && id !== entry.record_id, "role override IDs", true);
    overridden.add(key);
  }
  return true;
}
