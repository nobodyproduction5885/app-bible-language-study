// Private, incomplete writing belongs to the existing workspace authority.
// Drafts never update Saved records without a separate explicit commit.
import {
  normalizePassageWriteup, normalizeScriptureReference, normalizeScriptureBlocks,
  normalizeTagIds, createPassageWriteup, revisePassageWriteup,
} from "./passage-writeups.js";
import { normalizeWriteupCrossReferenceLinks } from "./passage-writeup-crossrefs.js";

export const PASSAGE_WRITEUP_DRAFT_SCHEMA = "bibleapp:passage-writeup-draft:v1";
export const PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA = "bibleapp:passage-writeup-draft-tombstone:v1";
const ID = /^writeup:[a-z0-9][a-z0-9_-]{0,95}$/;
const FIELDS = ["schema", "version", "id", "revision", "title", "body", "tag_ids",
  "references", "scripture_blocks", "cross_reference_links", "base_saved", "selection", "created_at", "updated_at"];
const EDIT_FIELDS = ["title", "body", "tag_ids", "references", "scripture_blocks", "cross_reference_links", "selection"];
const object = value => value !== null && typeof value === "object" && !Array.isArray(value);
function requireValue(ok, message) { if (!ok) throw new Error(message); }
function fields(value, allowed, label) {
  requireValue(object(value), label + " must be a record.");
  requireValue(Object.keys(value).every(key => allowed.includes(key)), label + " contains unsupported fields.");
}
function time(value) {
  requireValue(typeof value === "string" && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value,
  "Draft timestamp must be exact UTC.");
  return value;
}
function identity(value) {
  requireValue(value.version === 1 && typeof value.id === "string" && ID.test(value.id) &&
    Number.isSafeInteger(value.revision) && value.revision >= 1, "Invalid draft identity or revision.");
  time(value.created_at);
}
export function normalizePassageWriteupDraft(value) {
  fields(value, FIELDS, "Write-up draft");
  requireValue(value.schema === PASSAGE_WRITEUP_DRAFT_SCHEMA, "Unsupported write-up draft schema.");
  identity(value);
  requireValue(typeof value.title === "string" && value.title.length <= 160 &&
    !/[\r\n\u0000]/.test(value.title), "Invalid draft title.");
  requireValue(typeof value.body === "string" && value.body.length <= 40000 &&
    !value.body.includes("\u0000"), "Invalid draft body (maximum 40,000 code units).");
  requireValue(Array.isArray(value.references) && value.references.length <= 64,
    "Draft references must contain at most 64 passages.");
  const references = value.references.map(normalizeScriptureReference);
  requireValue(new Set(references.map(row => row.target.target_id)).size === references.length,
    "Duplicate draft Scripture reference.");
  const scripture_blocks = normalizeScriptureBlocks(value.scripture_blocks, references);
  const cross_reference_links = Object.hasOwn(value, "cross_reference_links")
    ? normalizeWriteupCrossReferenceLinks(value.cross_reference_links, references, scripture_blocks) : null;
  const base_saved = value.base_saved === null ? null : normalizePassageWriteup(value.base_saved);
  requireValue(base_saved === null || base_saved.id === value.id, "Draft and base Saved identity disagree.");
  fields(value.selection, ["start", "end", "direction"], "Draft selection");
  const { start, end, direction } = value.selection;
  requireValue(Number.isSafeInteger(start) && Number.isSafeInteger(end) && start >= 0 &&
    start <= end && end <= value.body.length && ["forward", "backward", "none"].includes(direction),
  "Invalid draft selection.");
  const updated_at = time(value.updated_at);
  requireValue(updated_at >= value.created_at, "Draft update predates creation.");
  return Object.freeze({ schema: PASSAGE_WRITEUP_DRAFT_SCHEMA, version: 1,
    id: value.id, revision: value.revision, title: value.title, body: value.body,
    tag_ids: normalizeTagIds(value.tag_ids), references: Object.freeze(references),
    scripture_blocks, ...(cross_reference_links !== null ? { cross_reference_links } : {}), base_saved,
    selection: Object.freeze({ start, end, direction }), created_at: value.created_at, updated_at });
}
export function normalizePassageWriteupDraftEntry(value) {
  if (value?.schema !== PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA) return normalizePassageWriteupDraft(value);
  fields(value, ["schema", "version", "id", "revision", "created_at", "deleted_at", "reason"], "Draft tombstone");
  identity(value);
  requireValue(value.revision >= 2 && ["discarded", "saved"].includes(value.reason), "Invalid draft tombstone.");
  const deleted_at = time(value.deleted_at);
  requireValue(deleted_at > value.created_at, "Draft completion must follow creation.");
  return Object.freeze({ schema: PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA, version: 1,
    id: value.id, revision: value.revision, created_at: value.created_at, deleted_at, reason: value.reason });
}
export function normalizePassageWriteupDraftCollection(value = {}) {
  requireValue(object(value) && Object.keys(value).length <= 10000, "Draft collection must be a bounded record.");
  const result = {};
  for (const [id, raw] of Object.entries(value)) {
    const entry = normalizePassageWriteupDraftEntry(raw);
    requireValue(ID.test(id) && entry.id === id, "Draft key and identity disagree.");
    Object.defineProperty(result, id, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return result;
}
export function mergePassageWriteupDraftCollections(current, incoming) {
  const result = { ...normalizePassageWriteupDraftCollection(current) };
  for (const [id, entry] of Object.entries(normalizePassageWriteupDraftCollection(incoming))) {
    requireValue(!Object.hasOwn(result, id) || JSON.stringify(result[id]) === JSON.stringify(entry),
      "Conflicting write-up draft identity " + id + "; no records were changed.");
    Object.defineProperty(result, id, { value: entry, enumerable: true, configurable: true, writable: true });
  }
  return normalizePassageWriteupDraftCollection(result);
}
export function createPassageWriteupDraft(input, { previous = null } = {}) {
  fields(input, ["id", "title", "body", "tag_ids", "references", "scripture_blocks", "cross_reference_links",
    "base_saved", "selection", "created_at", "updated_at"], "New write-up draft");
  const base = input.base_saved == null ? null : normalizePassageWriteup(input.base_saved);
  const old = previous === null ? null : normalizePassageWriteupDraftEntry(previous);
  requireValue(old === null || (old.schema === PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA && old.id === input.id),
    "Resume an active draft instead of replacing it.");
  requireValue(old === null || old.revision < Number.MAX_SAFE_INTEGER, "Draft revision overflow.");
  const body = input.body ?? base?.body ?? "";
  const created_at = old?.created_at ?? input.created_at;
  const updated_at = input.updated_at ?? input.created_at;
  requireValue(!old || time(updated_at) > old.deleted_at, "New draft session must follow completion.");
  return normalizePassageWriteupDraft({ schema: PASSAGE_WRITEUP_DRAFT_SCHEMA, version: 1,
    id: input.id, revision: old ? old.revision + 1 : 1,
    title: input.title ?? base?.title ?? "", body,
    tag_ids: input.tag_ids ?? base?.tag_ids ?? [], references: input.references ?? base?.references ?? [],
    scripture_blocks: input.scripture_blocks ?? base?.scripture_blocks ?? [],
    ...((Object.hasOwn(input, "cross_reference_links") || Object.hasOwn(base || {}, "cross_reference_links"))
      ? { cross_reference_links: input.cross_reference_links ?? base?.cross_reference_links ?? [] } : {}), base_saved: base,
    selection: input.selection ?? { start: body.length, end: body.length, direction: "none" },
    created_at, updated_at });
}
export function revisePassageWriteupDraft(previous, changes, { expected_revision, updated_at } = {}) {
  const old = normalizePassageWriteupDraft(previous);
  fields(changes, EDIT_FIELDS, "Draft edit");
  requireValue(Object.keys(changes).length && expected_revision === old.revision, "Stale or empty draft edit.");
  requireValue(old.revision < Number.MAX_SAFE_INTEGER, "Draft revision overflow.");
  requireValue(time(updated_at) > old.updated_at, "Draft edit timestamp must advance.");
  return normalizePassageWriteupDraft({ ...old, ...changes, revision: old.revision + 1, updated_at });
}
export function createPassageWriteupDraftTombstone(previous, { expected_revision, deleted_at, reason } = {}) {
  const old = normalizePassageWriteupDraft(previous);
  requireValue(expected_revision === old.revision, "Stale draft revision.");
  requireValue(old.revision < Number.MAX_SAFE_INTEGER, "Draft revision overflow.");
  requireValue(time(deleted_at) > old.updated_at, "Draft completion timestamp must advance.");
  return normalizePassageWriteupDraftEntry({ schema: PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA, version: 1,
    id: old.id, revision: old.revision + 1, created_at: old.created_at, deleted_at, reason });
}
// The caller verifies the exact base against workspace authority before saving.
export function savedPassageWriteupFromDraft(input, updated_at) {
  const draft = normalizePassageWriteupDraft(input);
  const changes = { title: draft.title, body: draft.body, tag_ids: draft.tag_ids,
    references: draft.references,
    ...((draft.scripture_blocks.length || draft.base_saved?.version === 2 ||
      Object.hasOwn(draft, "cross_reference_links"))
      ? { scripture_blocks: draft.scripture_blocks } : {}),
    ...(Object.hasOwn(draft, "cross_reference_links")
      ? { cross_reference_links: draft.cross_reference_links } : {}) };
  return draft.base_saved ? revisePassageWriteup(draft.base_saved, changes, {
    expected_revision: draft.base_saved.revision, updated_at,
  }) : createPassageWriteup({ id: draft.id, ...changes, created_at: draft.created_at, updated_at });
}
