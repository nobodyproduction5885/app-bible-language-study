// #147: pure, read-only passage write-up domain. There is deliberately no
// storage, Reader integration, Scripture quotation authority, or backup change.
import { normalizeTarget, tagDefinitionId, TARGET_SCHEMA_VERSION } from "./semantic-targets.js";
import { normalizeWriteupCrossReferenceLinks, linkedCrossReferenceTargets, crossReferenceChildren } from "./passage-writeup-crossrefs.js";

export const PASSAGE_WRITEUP_SCHEMA = "bibleapp:passage-writeup:v1";
export const PASSAGE_WRITEUP_V2_SCHEMA = "bibleapp:passage-writeup:v2";
export const isSavedPassageWriteup = value => value?.schema === PASSAGE_WRITEUP_SCHEMA ||
  value?.schema === PASSAGE_WRITEUP_V2_SCHEMA;
const MAX_REFERENCES = 64;
const MAX_TAGS = 32;
const FIELDS = ["schema", "version", "revision", "id", "title", "body",
  "tag_ids", "references", "created_at", "updated_at"];
const SOURCE_FIELDS = ["target", "source_pack_id", "source_revision"];
const TARGET_FIELDS = ["schema_version", "target_type", "target_id",
  "translation_id", "edition_id", "testament", "reference"];
const REF_FIELDS = ["book_id", "chapter", "verse_start", "verse_end"];
const EDIT_FIELDS = ["title", "body", "tag_ids", "references"];
const SHA256 = /^sha256:[a-f0-9]{64}$/;
const ID = /^writeup:[a-z0-9][a-z0-9_-]{0,95}$/;
const PACK = /^[a-z][a-z0-9]*(?:[-_][a-z0-9]+)*$/;
const TAG = /^tag:[a-z0-9]+(?:[-_][a-z0-9]+)*$/;
const UTC = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;
const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);

function requireValue(ok, message) {
  if (!ok) throw new Error(message);
}

function exactFields(value, allowed, name) {
  requireValue(isRecord(value), name + " must be a plain record.");
  const unknown = Object.keys(value).filter(key => !allowed.includes(key));
  requireValue(!unknown.length, name + " contains unsupported fields: " + unknown.join(", "));
}

function timestamp(value, label) {
  requireValue(typeof value === "string" && UTC.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
  label + " must be an exact UTC timestamp.");
  return value;
}

export function normalizeScriptureReference(entry) {
  exactFields(entry, SOURCE_FIELDS, "Scripture reference");
  requireValue(isRecord(entry.target) &&
    entry.target.schema_version === TARGET_SCHEMA_VERSION &&
    (entry.target.target_type === "verse" || entry.target.target_type === "verse_range"),
  "Write-ups require canonical verse or verse_range targets.");
  exactFields(entry.target, TARGET_FIELDS, "Scripture target");
  exactFields(entry.target.reference, REF_FIELDS, "Scripture coordinates");
  const original = entry.target;
  const target = normalizeTarget(original);
  requireValue(target && original.target_id === target.target_id &&
    original.translation_id === target.translation_id &&
    original.edition_id === target.edition_id &&
    original.testament === target.testament &&
    original.reference.book_id === target.reference.book_id &&
    original.reference.chapter === target.reference.chapter &&
    original.reference.verse_start === target.reference.verse_start &&
    original.reference.verse_end === target.reference.verse_end,
  "Scripture target identity/edition is missing, stale or inconsistent.");
  const source_pack_id = entry.source_pack_id ?? null;
  const source_revision = entry.source_revision ?? null;
  requireValue((source_pack_id === null && source_revision === null) ||
    (typeof source_pack_id === "string" && PACK.test(source_pack_id) &&
      source_pack_id.length <= 80 && typeof source_revision === "string" &&
      SHA256.test(source_revision)),
  "Source pack and revision must be supplied together or both unavailable.");
  return Object.freeze({
    target: Object.freeze({ ...target, reference: Object.freeze({ ...target.reference }) }),
    source_pack_id,
    source_revision,
  });
}

export function normalizeTagIds(tags) {
  requireValue(Array.isArray(tags) && tags.length <= MAX_TAGS,
    "Write-up tags must be a bounded array.");
  const ids = tags.map(tag => {
    requireValue(typeof tag === "string", "Tag identity must be a string.");
    const canonical = tagDefinitionId(tag);
    requireValue(TAG.test(canonical) && canonical.length <= 88,
      "Invalid tag identity.");
    return canonical;
  });
  return Object.freeze([...new Set(ids)]);
}

// Portable placement metadata references canonical passages; it never stores
// Scripture wording or establishes source verification.
export function normalizeScriptureBlocks(value, references) {
  requireValue(Array.isArray(value) && value.length <= MAX_REFERENCES,
    "Scripture blocks must be a bounded array.");
  const targets = new Set(references.map(row => row.target.target_id));
  const seen = new Set();
  return Object.freeze(value.map(block => {
    exactFields(block, ["target_id", "placement"], "Scripture block");
    requireValue(typeof block.target_id === "string" && targets.has(block.target_id) &&
      !seen.has(block.target_id), "Scripture block requires one unique attached passage.");
    requireValue(["above", "below"].includes(block.placement), "Invalid Scripture placement.");
    seen.add(block.target_id);
    return Object.freeze({ target_id: block.target_id, placement: block.placement });
  }));
}

export function normalizePassageWriteup(value) {
  const v2 = value?.schema === PASSAGE_WRITEUP_V2_SCHEMA;
  exactFields(value, v2 ? [...FIELDS, "scripture_blocks", "cross_reference_links"] : FIELDS, "Passage write-up");
  requireValue((value.schema === PASSAGE_WRITEUP_SCHEMA && value.version === 1) ||
    (v2 && value.version === 2),
    "Unsupported passage write-up schema/version.");
  requireValue(typeof value.id === "string" && ID.test(value.id),
    "Invalid stable write-up ID.");
  requireValue(Number.isSafeInteger(value.revision) && value.revision >= 1,
    "Invalid write-up revision.");
  const title = value.title ?? "";
  requireValue(typeof title === "string" && title.length <= 160 &&
    !/[\r\n\u0000]/.test(title), "Invalid write-up title.");
  requireValue(typeof value.body === "string" && value.body.trim() &&
    value.body.length <= 40000 && !value.body.includes("\u0000"),
  "Personal write-up text is required (maximum 40,000 code units).");
  requireValue(Array.isArray(value.references) &&
    value.references.length >= 1 && value.references.length <= MAX_REFERENCES,
  "At least one and no more than 64 Scripture references are required.");
  const references = value.references.map(normalizeScriptureReference);
  requireValue(new Set(references.map(row => row.target.target_id)).size === references.length,
    "Duplicate canonical Scripture reference in one write-up.");
  const tag_ids = normalizeTagIds(value.tag_ids);
  const scripture_blocks = v2 ? normalizeScriptureBlocks(value.scripture_blocks, references) : [];
  const cross_reference_links = Object.hasOwn(value, "cross_reference_links")
    ? normalizeWriteupCrossReferenceLinks(value.cross_reference_links, references, scripture_blocks) : null;
  const created_at = timestamp(value.created_at, "created_at");
  const updated_at = timestamp(value.updated_at, "updated_at");
  requireValue(updated_at >= created_at, "updated_at cannot predate created_at.");
  return Object.freeze({
    schema: v2 ? PASSAGE_WRITEUP_V2_SCHEMA : PASSAGE_WRITEUP_SCHEMA,
    version: v2 ? 2 : 1,
    revision: value.revision,
    id: value.id,
    title,
    body: value.body,
    tag_ids,
    references: Object.freeze(references),
    ...(v2 ? { scripture_blocks } : {}),
    ...(cross_reference_links !== null ? { cross_reference_links } : {}),
    created_at,
    updated_at,
  });
}

// The caller supplies the unique ID and timestamp; no implicit local clock,
// machine ID, profile, user store, or random generator participates in identity.
export function createPassageWriteup(input) {
  exactFields(input, ["id", "title", "body", "tag_ids", "references",
    "created_at", "updated_at", "scripture_blocks", "cross_reference_links"], "New passage write-up");
  const v2 = Object.hasOwn(input, "scripture_blocks") || Object.hasOwn(input, "cross_reference_links");
  return normalizePassageWriteup({
    schema: v2 ? PASSAGE_WRITEUP_V2_SCHEMA : PASSAGE_WRITEUP_SCHEMA,
    version: v2 ? 2 : 1,
    revision: 1,
    id: input.id,
    title: input.title ?? "",
    body: input.body,
    tag_ids: input.tag_ids ?? [],
    references: input.references,
    ...(v2 ? { scripture_blocks: input.scripture_blocks ?? [] } : {}),
    ...(Object.hasOwn(input, "cross_reference_links") ? { cross_reference_links: input.cross_reference_links } : {}),
    created_at: input.created_at,
    updated_at: input.updated_at ?? input.created_at,
  });
}

// A pure optimistic-revision proposal, NOT a write. Persistence/import conflict
// handling will need its own reviewed integration slice and tests.
export function revisePassageWriteup(previous, changes, { expected_revision, updated_at } = {}) {
  const original = normalizePassageWriteup(previous);
  exactFields(changes, [...EDIT_FIELDS, "scripture_blocks", "cross_reference_links"], "Write-up edit");
  requireValue(Object.keys(changes).length > 0, "Write-up edit cannot be empty.");
  requireValue(expected_revision === original.revision, "Stale write-up revision.");
  requireValue(original.revision < Number.MAX_SAFE_INTEGER, "Write-up revision overflow.");
  timestamp(updated_at, "updated_at");
  requireValue(updated_at > original.updated_at, "Edit timestamp must advance.");
  return normalizePassageWriteup({
    ...original,
    ...changes,
    ...((original.version === 2 || Object.hasOwn(changes, "scripture_blocks") ||
      Object.hasOwn(changes, "cross_reference_links"))
      ? { schema: PASSAGE_WRITEUP_V2_SCHEMA, version: 2,
          scripture_blocks: changes.scripture_blocks ?? original.scripture_blocks ?? [] } : {}),
    revision: original.revision + 1,
    updated_at,
  });
}

function samePassage(left, right) {
  const a = left.target, b = right.target;
  return a.translation_id === b.translation_id &&
    a.reference.book_id === b.reference.book_id &&
    a.reference.chapter === b.reference.chapter &&
    a.reference.verse_start <= b.reference.verse_end &&
    b.reference.verse_start <= a.reference.verse_end;
}

function referenceLabel(ref) {
  const t = ref.target;
  const book = t.reference.book_id.split("_").map(
    part => part[0].toUpperCase() + part.slice(1)).join(" ");
  const coords = String(t.reference.chapter) + ":" + String(t.reference.verse_start);
  const range = t.target_type === "verse_range" && t.reference.verse_end !== t.reference.verse_start
    ? "–" + String(t.reference.verse_end) : "";
  return book + " " + coords + range + " [" + t.edition_id.toUpperCase() + "]";
}

export function findPassageWriteups(collection, {
  query = "", tag_id = null, reference = null, limit = 50,
} = {}) {
  requireValue(Array.isArray(collection) && collection.length <= 10000,
    "Write-up collection must be a bounded array.");
  requireValue(typeof query === "string" && query.length <= 160,
    "Invalid write-up search query.");
  requireValue(Number.isSafeInteger(limit) && limit >= 1 && limit <= 100,
    "Write-up search limit must be 1–100.");
  let requestedTag = null;
  if (tag_id !== null) {
    requireValue(typeof tag_id === "string", "Invalid tag search filter.");
    requestedTag = tagDefinitionId(tag_id);
    requireValue(TAG.test(requestedTag), "Invalid tag search filter.");
  }
  const requestedReference = reference === null ? null : normalizeScriptureReference({
    target: reference,
    source_pack_id: null,
    source_revision: null,
  });
  const needle = query.trim().toLowerCase();
  const matches = collection.map(normalizePassageWriteup).filter(record => {
    if (requestedTag && !record.tag_ids.includes(requestedTag)) return false;
    if (requestedReference && !record.references.some(ref => samePassage(ref, requestedReference))) return false;
    if (!needle) return true;
    const indexed = [record.title, record.body, ...record.tag_ids,
      ...record.references.map(ref => referenceLabel(ref))];
    return indexed.some(text => text.toLowerCase().includes(needle));
  }).sort((a, b) => b.updated_at.localeCompare(a.updated_at) || a.id.localeCompare(b.id));
  return Object.freeze({
    total_matches: matches.length,
    more_results: matches.length > limit,
    records: Object.freeze(matches.slice(0, limit)),
  });
}

// Presentation-only, never source verification. In particular this formatter
// never inserts a Bible verse or a saved quotation by guessing its wording.
export function formatPassageWriteup(input, { format = "plain" } = {}) {
  requireValue(format === "plain" || format === "markdown",
    "Only plain and markdown write-up copy formats are supported.");
  const record = normalizePassageWriteup(input);
  const annotated = new Map(record.references.map(ref => {
    const source = ref.source_pack_id
      ? "; source pack (caller-declared) " + ref.source_pack_id +
        "; revision (caller-declared) " + ref.source_revision
      : "; source revision unavailable";
    return [ref.target.target_id, referenceLabel(ref) + source];
  }));
  const links = record.cross_reference_links || [];
  const children = linkedCrossReferenceTargets(links);
  const refs = [];
  for (const ref of record.references) {
    const id = ref.target.target_id;
    if (children.has(id)) continue;
    refs.push("- " + annotated.get(id));
    for (const child of crossReferenceChildren(links, id)) {
      refs.push("  - Cross reference: " + annotated.get(child));
    }
  }
  if (format === "plain") {
    return [
      "Personal Bible study" + (record.title ? ": " + record.title : ""),
      "",
      "Personal interpretation (user-authored):",
      record.body,
      "",
      "Scripture references (edition-scoped; no automatically inserted quotation):",
      ...refs,
      "",
      "Source metadata is caller-declared, not independently verified.",
      "Tags: " + (record.tag_ids.join(", ") || "None"),
    ].join("\n");
  }
  const heading = record.title
    ? record.title.replace(/([\\*_\x60\[\]#])/g, "\\$1") : "Untitled write-up";
  return [
    "# Personal Bible study: " + heading,
    "",
    "**Personal interpretation (user-authored)**",
    "",
    record.body,
    "",
    "**Scripture references (edition-scoped; no automatically inserted quotation)**",
    "",
    ...refs,
    "",
    "*Source metadata is caller-declared, not independently verified.*",
    "",
    "**Tags:** " + (record.tag_ids.join(", ") || "None"),
  ].join("\n");
}


// Write-ups share the existing version-3 workspace store, not a new authority.
// A tombstone removes the live body while retaining deletion intent across
// imports. Explicit replace and recovery backups are handled by My Data.
export const PASSAGE_WRITEUP_TOMBSTONE_SCHEMA = "bibleapp:passage-writeup-tombstone:v1";
const TOMBSTONE_FIELDS = ["schema", "version", "id", "revision", "created_at", "deleted_at"];

export function normalizePassageWriteupEntry(value) {
  if (value?.schema !== PASSAGE_WRITEUP_TOMBSTONE_SCHEMA) return normalizePassageWriteup(value);
  exactFields(value, TOMBSTONE_FIELDS, "Write-up tombstone");
  requireValue(value.version === 1 && typeof value.id === "string" && ID.test(value.id) &&
    Number.isSafeInteger(value.revision) && value.revision >= 2,
  "Invalid write-up tombstone identity or revision.");
  const created_at = timestamp(value.created_at, "created_at");
  const deleted_at = timestamp(value.deleted_at, "deleted_at");
  requireValue(deleted_at > created_at, "Deletion must follow creation.");
  return Object.freeze({
    schema: PASSAGE_WRITEUP_TOMBSTONE_SCHEMA, version: 1,
    id: value.id, revision: value.revision, created_at, deleted_at,
  });
}

export function createPassageWriteupTombstone(previous, { expected_revision, deleted_at } = {}) {
  const record = normalizePassageWriteup(previous);
  requireValue(expected_revision === record.revision, "Stale write-up revision.");
  requireValue(record.revision < Number.MAX_SAFE_INTEGER, "Write-up revision overflow.");
  timestamp(deleted_at, "deleted_at");
  requireValue(deleted_at > record.updated_at, "Deletion timestamp must advance.");
  return normalizePassageWriteupEntry({
    schema: PASSAGE_WRITEUP_TOMBSTONE_SCHEMA, version: 1,
    id: record.id, revision: record.revision + 1,
    created_at: record.created_at, deleted_at,
  });
}

export function normalizePassageWriteupCollection(value = {}) {
  requireValue(isRecord(value) && Object.keys(value).length <= 10000,
    "Write-up collection must be a bounded record.");
  const normalized = {};
  for (const [id, raw] of Object.entries(value)) {
    requireValue(ID.test(id), "Invalid write-up collection key.");
    const record = normalizePassageWriteupEntry(raw);
    requireValue(record.id === id, "Write-up collection key and record ID disagree.");
    Object.defineProperty(normalized, id, {
      value: record, configurable: true, writable: true, enumerable: true,
    });
  }
  return normalized;
}

// Collisions never silently choose a date/revision winner: a newer backup can
// represent a different edit history. The owner must deliberately review and
// choose replace. A matching tombstone remains a tombstone on repeated merge.
export function mergePassageWriteupCollections(current, incoming) {
  const left = normalizePassageWriteupCollection(current);
  const right = normalizePassageWriteupCollection(incoming);
  requireValue(Object.keys(left).length + Object.keys(right).length <= 20000,
    "Combined write-up inventory is too large.");
  const result = { ...left };
  for (const [id, record] of Object.entries(right)) {
    requireValue(!Object.hasOwn(result, id) ||
      JSON.stringify(result[id]) === JSON.stringify(record),
    "Conflicting write-up identity " + id + "; no records were changed.");
    Object.defineProperty(result, id, {
      value: record, configurable: true, writable: true, enumerable: true,
    });
  }
  return normalizePassageWriteupCollection(result);
}
