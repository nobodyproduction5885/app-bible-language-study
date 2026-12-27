#!/usr/bin/env node
// Synthetic domain/adapter/portable contract checks; never accesses personal storage.
import assert from "node:assert/strict";
import {
  createPassageWriteup, normalizePassageWriteup, revisePassageWriteup,
  PASSAGE_WRITEUP_SCHEMA, PASSAGE_WRITEUP_V2_SCHEMA,
} from "../app/src/passage-writeups.js";
import {
  createPassageWriteupDraft, revisePassageWriteupDraft, normalizePassageWriteupDraft,
  normalizePassageWriteupDraftCollection, mergePassageWriteupDraftCollections,
  createPassageWriteupDraftTombstone, PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA,
} from "../app/src/passage-writeup-drafts.js";
import {
  initStores, createUserDataExport, importUserData, getUserDataSummary,
  savePassageWriteup, getPassageWriteup, findSavedPassageWriteups,
  getPassageWriteupDraft, getPassageWriteupDraftEntry, findPassageWriteupDrafts,
  savePassageWriteupDraft, discardPassageWriteupDraft, commitPassageWriteupDraft,
} from "../app/src/stores.js";
import { createMemoryUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { createVerseTarget } from "../app/src/semantic-targets.js";
import { compactUserDataBackup } from "../app/src/portable-backup.js";
const clone = value => JSON.parse(JSON.stringify(value));
const same = (a, b) => assert.deepEqual(clone(a), clone(b));
const id = "writeup:draft_fixture";
const t = n => `2026-11-06T12:00:${String(n).padStart(2, "0")}.000Z`;
const ref = verse => ({ target: createVerseTarget({ translation_id: "bsb", book_id: "john", chapter: 1, verse_start: verse }) });
const reference = ref(1);
const saved = () => createPassageWriteup({ id, body: "Saved personal words", references: [reference], created_at: t(0) });
const draft = (options = {}) => createPassageWriteupDraft({ id, created_at: t(1), ...options });
async function memory(initial = {}) {
  const adapter = createMemoryUserStorageAdapter(initial), state = {};
  await initStores(state, adapter);
  return { state, adapter };
}
let cases = 0;
async function check(name, run) {
  try { await run(); cases++; }
  catch (error) { error.message = name + ": " + error.message; throw error; }
}
await check("incomplete draft accepts empty body/references without weakening Saved v1", () => {
  const entry = draft();
  assert.equal(entry.body, ""); same(entry.references, []);
  assert.throws(() => createPassageWriteup({ id, body: "", references: [], created_at: t(1) }), /required/);
  assert.equal(saved().schema, PASSAGE_WRITEUP_SCHEMA);
  assert.equal(Object.hasOwn(saved(), "scripture_blocks"), false);
});
await check("draft exact base and selection survive normalization without mutation", () => {
  const base = saved();
  const entry = draft({ base_saved: base, selection: { start: 2, end: 6, direction: "backward" } });
  same(entry.base_saved, base); same(entry.selection, { start: 2, end: 6, direction: "backward" });
  const next = revisePassageWriteupDraft(entry, { title: "Working" }, { expected_revision: 1, updated_at: t(2) });
  assert.equal(next.revision, 2); assert.equal(entry.title, ""); same(next.base_saved, base);
  assert.throws(() => revisePassageWriteupDraft(entry, { base_saved: null }, { expected_revision: 1, updated_at: t(2) }), /unsupported/);
});
await check("invalid/future draft data and stale edits fail closed", () => {
  const entry = draft();
  for (const changes of [{ version: 2 }, { schema: "future" }, { extra: true },
    { id: "writeup:__proto__" }, { references: [reference, reference] },
    { body: "x".repeat(40001) }, { selection: { start: 0, end: 1, direction: "none" } },
    { base_saved: { ...saved(), id: "writeup:other" } }]) {
    assert.throws(() => normalizePassageWriteupDraft({ ...entry, ...changes }));
  }
  assert.throws(() => revisePassageWriteupDraft(entry, { body: "text" }, { expected_revision: 0, updated_at: t(2) }), /Stale/);
  assert.throws(() => normalizePassageWriteupDraftCollection(null), /bounded/);
});
await check("zero/64-reference draft bounds and explicit ordered placements", () => {
  const references = Array.from({ length: 64 }, (_, i) => ref(i + 1));
  const blocks = [{ target_id: references[1].target.target_id, placement: "above" },
    { target_id: references[0].target.target_id, placement: "below" }];
  const entry = draft({ references, scripture_blocks: blocks });
  same(entry.scripture_blocks, blocks);
  assert.throws(() => draft({ references: [...references, ref(65)] }), /64/);
  assert.throws(() => draft({ references: [reference], scripture_blocks: [{ target_id: ref(2).target.target_id, placement: "above" }] }), /attached/);
  assert.throws(() => draft({ references: [reference], scripture_blocks: [{ target_id: reference.target.target_id, placement: "inside" }] }), /placement/);
  assert.throws(() => draft({ references: [reference], scripture_blocks: Array(2).fill({ target_id: reference.target.target_id, placement: "above" }) }), /unique/);
});
await check("Saved v2 requires explicit blocks and preserves v1 until explicit edit", () => {
  const original = saved();
  const record = revisePassageWriteup(original, { scripture_blocks: [{ target_id: reference.target.target_id, placement: "above" }] },
    { expected_revision: 1, updated_at: t(2) });
  assert.equal(record.schema, PASSAGE_WRITEUP_V2_SCHEMA); assert.equal(record.version, 2);
  assert.equal(original.schema, PASSAGE_WRITEUP_SCHEMA);
  same(normalizePassageWriteup(record), record);
  assert.throws(() => normalizePassageWriteup({ ...original, scripture_blocks: [] }), /unsupported/);
  assert.throws(() => normalizePassageWriteup({ ...record, scripture_blocks: [{ ...record.scripture_blocks[0], quote: "fabricated" }] }), /unsupported/);
});
await check("draft reload and portable roundtrip use existing workspace only", async () => {
  const { state, adapter } = await memory();
  const entry = draft({ body: "Unfinished private prose", selection: { start: 3, end: 3, direction: "none" } });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  assert.equal(getPassageWriteup(state, id), null);
  assert.equal(getUserDataSummary(state).passage_writeup_drafts, 1);
  assert.equal(adapter.current.has("passageWriteupDrafts"), false);
  const restarted = {}; await initStores(restarted, adapter); same(getPassageWriteupDraft(restarted, id), entry);
  const backup = compactUserDataBackup(createUserDataExport(restarted));
  assert.equal(backup.version, 3);
  const target = await memory(); importUserData(target.state, backup, "merge");
  same(getPassageWriteupDraft(target.state, id), entry);
});
await check("explicit commit atomically saves and completes draft with one workspace write", async () => {
  const { state, adapter } = await memory();
  const entry = draft({ body: "My interpretation", references: [reference], scripture_blocks: [{ target_id: reference.target.target_id, placement: "below" }] });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  let writes = 0; const persist = adapter.save.bind(adapter);
  adapter.save = (name, value) => { if (name === "workspace") writes++; return persist(name, value); };
  const result = await commitPassageWriteupDraft(state, id, { expected_revision: 1, updated_at: t(2) });
  assert.equal(writes, 1); assert.equal(result.schema, PASSAGE_WRITEUP_V2_SCHEMA);
  same(getPassageWriteup(state, id), result); assert.equal(getPassageWriteupDraft(state, id), null);
  assert.equal(findSavedPassageWriteups(state).records.length, 1);
  assert.equal(getPassageWriteupDraftEntry(state, id).reason, "saved");
  assert.equal(Object.hasOwn(getPassageWriteupDraftEntry(state, id), "body"), false);
});
await check("incomplete explicit commit leaves draft and Saved unchanged", async () => {
  const { state } = await memory(); const entry = draft({ body: "Still selecting Scripture" });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  await assert.rejects(commitPassageWriteupDraft(state, id, { expected_revision: 1, updated_at: t(2) }), /references/);
  same(getPassageWriteupDraft(state, id), entry); assert.equal(getPassageWriteup(state, id), null);
});
await check("Saved edits remain drafts until explicit commit, using exact base", async () => {
  const { state } = await memory(); const base = saved();
  await savePassageWriteup(state, base, { expected_revision: 0 });
  const entry = draft({ base_saved: base, body: "Unconfirmed edit" });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  same(getPassageWriteup(state, id), base);
  const result = await commitPassageWriteupDraft(state, id, { expected_revision: 1, updated_at: t(2) });
  assert.equal(result.body, "Unconfirmed edit"); assert.equal(result.revision, 2); assert.equal(result.schema, PASSAGE_WRITEUP_SCHEMA);
});
await check("same-revision imported divergence preserves further draft edits and refuses commit", async () => {
  const { state } = await memory(); const base = saved();
  await savePassageWriteup(state, base, { expected_revision: 0 });
  let entry = draft({ base_saved: base, body: "Local unfinished edit" });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  const replacement = createUserDataExport(state);
  replacement.stores.workspace.passage_writeups[id].body = "Another same-revision replacement";
  importUserData(state, replacement, "replace");
  entry = revisePassageWriteupDraft(entry, { title: "Retained conflict" }, { expected_revision: 1, updated_at: t(2) });
  await savePassageWriteupDraft(state, entry, { expected_revision: 1 });
  await assert.rejects(commitPassageWriteupDraft(state, id, { expected_revision: 2, updated_at: t(3) }), /Saved write-up changed/);
  same(getPassageWriteupDraft(state, id), entry);
  assert.equal(getPassageWriteup(state, id).body, "Another same-revision replacement");
});
await check("discard is content-free and stale backup cannot resurrect discarded prose", async () => {
  const { state } = await memory(); const entry = draft({ body: "Discardable private words" });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  const backup = createUserDataExport(state);
  const tombstone = await discardPassageWriteupDraft(state, id, { expected_revision: 1, deleted_at: t(2) });
  assert.equal(tombstone.schema, PASSAGE_WRITEUP_DRAFT_TOMBSTONE_SCHEMA);
  assert.equal(Object.hasOwn(tombstone, "body"), false);
  assert.throws(() => importUserData(state, backup, "merge"), /Conflicting/);
  assert.equal(findPassageWriteupDrafts(state).length, 0);
});
await check("new edit after completed draft requires explicit session and advances revision", async () => {
  const { state } = await memory(); const entry = draft({ body: "Saved", references: [reference] });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  const base = await commitPassageWriteupDraft(state, id, { expected_revision: 1, updated_at: t(2) });
  const previous = getPassageWriteupDraftEntry(state, id);
  const next = createPassageWriteupDraft({ id, base_saved: base, created_at: t(3) }, { previous });
  assert.equal(next.revision, 3); assert.equal(next.created_at, entry.created_at);
  await assert.rejects(savePassageWriteupDraft(state, next, { expected_revision: 2 }), /explicit/);
  await savePassageWriteupDraft(state, next, { expected_revision: 2, begin_session: true });
  same(getPassageWriteupDraft(state, id), next);
});
await check("old v3 merge and replace preserve draft inventory; current empty replace has recovery", async () => {
  const { state, adapter } = await memory(); const entry = draft({ body: "Keep through old import" });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  const old = createUserDataExport(state); delete old.stores.workspace.passage_writeup_drafts;
  importUserData(state, old, "merge"); same(getPassageWriteupDraft(state, id), entry);
  importUserData(state, old, "replace"); same(getPassageWriteupDraft(state, id), entry);
  const current = createUserDataExport(state); current.stores.workspace.passage_writeup_drafts = {};
  same(compactUserDataBackup(current).stores.workspace.passage_writeup_drafts, {});
  importUserData(state, current, "replace"); assert.equal(findPassageWriteupDrafts(state).length, 0);
  const backups = adapter.current.get("importBackups").backups;
  assert(backups.some(row => row.exported_user_data.stores.workspace.passage_writeup_drafts[id]?.body === entry.body));
});
await check("future/corrupt draft startup preserves raw bytes and unknown workspace fields", async () => {
  const corrupt = { [id]: { ...draft({ body: "Preserve me" }), version: 99 } };
  const { state, adapter } = await memory({ workspace: { version: 3, passage_writeup_drafts: corrupt, unknown_history: { retained: true } } });
  assert.equal(getUserDataSummary(state).passage_writeup_drafts_unavailable, true);
  const exported = createUserDataExport(state); same(exported.stores.workspace.passage_writeup_drafts, corrupt);
  same(exported.stores.workspace.unknown_history, { retained: true });
  await assert.rejects(savePassageWriteupDraft(state, draft(), { expected_revision: 0 }));
  same(adapter.current.get("workspace").passage_writeup_drafts, corrupt);
  assert.throws(() => importUserData(state, exported, "replace"), /invalid/i);
});
await check("nested cross-reference relationships survive draft, v3 export/import, Save, reopen and unlink", async () => {
  const { state } = await memory();
  const source = ref(1), child = ref(2), next = ref(3);
  const references = [source, child, next].map(reference => ({
    ...reference, source_pack_id: null, source_revision: null,
  }));
  const links = [
    { anchor_target_id: source.target.target_id, child_target_id: child.target.target_id },
    { anchor_target_id: source.target.target_id, child_target_id: next.target.target_id },
  ];
  const entry = draft({ body: "Owner-authored linked study",
    references, scripture_blocks: [], cross_reference_links: links });
  await savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  const backup = compactUserDataBackup(createUserDataExport(state));
  const destination = await memory();
  importUserData(destination.state, backup, "merge");
  same(getPassageWriteupDraft(destination.state, id).cross_reference_links, links);
  const committed = await commitPassageWriteupDraft(destination.state, id, {
    expected_revision: 1, updated_at: t(2),
  });
  same(committed.cross_reference_links, links);
  same(committed.references, references);
  const copied = compactUserDataBackup(createUserDataExport(destination.state));
  const restored = await memory();
  importUserData(restored.state, copied, "merge");
  const restoredSaved = getPassageWriteup(restored.state, id);
  same(restoredSaved, committed);
  const tombstone = getPassageWriteupDraftEntry(restored.state, id);
  const started = createPassageWriteupDraft({ id, base_saved: restoredSaved, created_at: t(3) },
    { previous: tombstone });
  await savePassageWriteupDraft(restored.state, started, {
    expected_revision: tombstone.revision, begin_session: true,
  });
  const unlinked = revisePassageWriteupDraft(started, { cross_reference_links: [] }, {
    expected_revision: started.revision, updated_at: t(4),
  });
  await savePassageWriteupDraft(restored.state, unlinked, {
    expected_revision: started.revision,
  });
  const revised = await commitPassageWriteupDraft(restored.state, id, {
    expected_revision: unlinked.revision, updated_at: t(5),
  });
  same(revised.cross_reference_links, []);
  same(revised.references, references);
  const finalBackup = compactUserDataBackup(createUserDataExport(restored.state));
  const finalStore = await memory();
  importUserData(finalStore.state, finalBackup, "merge");
  same(getPassageWriteup(finalStore.state, id).cross_reference_links, []);
});

await check("pending/failed persistence never exposes a draft as confirmed", async () => {
  const { state, adapter } = await memory(); const entry = draft({ body: "Retain in editor" });
  let rejectWrite; adapter.save = () => new Promise((_resolve, reject) => { rejectWrite = reject; });
  const saving = savePassageWriteupDraft(state, entry, { expected_revision: 0 });
  for (let i = 0; !rejectWrite && i < 20; i++) await Promise.resolve();
  assert.equal(getPassageWriteupDraft(state, id), null);
  rejectWrite(new Error("Synthetic disk failure"));
  await assert.rejects(saving, /Synthetic/); assert.equal(getPassageWriteupDraft(state, id), null);
});
await check("stale workspace and wrong profile cannot overwrite current draft", async () => {
  const { state, adapter } = await memory(); const stale = {}; await initStores(stale, adapter);
  await savePassageWriteupDraft(state, draft({ body: "First writer" }), { expected_revision: 0 });
  await assert.rejects(savePassageWriteupDraft(stale, draft({ body: "Stale writer" }), { expected_revision: 0 }), /Stale workspace/);
  await memory();
  await assert.rejects(savePassageWriteupDraft(state, draft(), { expected_revision: 0 }), /different storage adapter/);
});
await check("merge collision and draft tombstone revision guards are strict", () => {
  const entry = draft({ body: "one" });
  assert.throws(() => mergePassageWriteupDraftCollections({ [id]: entry }, { [id]: draft({ body: "two" }) }), /Conflicting/);
  assert.throws(() => createPassageWriteupDraftTombstone(entry, { expected_revision: 0, deleted_at: t(2), reason: "discarded" }), /Stale/);
  assert.throws(() => createPassageWriteupDraft({ id, created_at: t(2) }, { previous: entry }), /Resume/);
});
console.log(JSON.stringify({ kind: "passage-writeup-drafts", status: "PASS", cases }));
