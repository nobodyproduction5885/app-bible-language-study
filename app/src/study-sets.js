// App-owned, static reference metadata. No Scripture text or personal storage.
import { testamentForBook } from "./reference-context.js";
import { createVerseRangeTarget, createVerseTarget } from "./semantic-targets.js";

const ID = /^[a-z][a-z0-9-]{0,79}$/;
const object = value => Boolean(value && typeof value === "object" && !Array.isArray(value));
const text = value => typeof value === "string" && value.trim().length > 0 && value.length <= 2000;

// Stable path/code diagnostics, in input order. Never normalizes or repairs input.
export function validateStudySet(set) {
  const errors = [];
  const fail = (path, code) => errors.push({ path, code });
  function shape(value, path, required, optional = []) {
    if (!object(value)) { fail(path, "object_required"); return false; }
    for (const key of required) if (!Object.hasOwn(value, key)) fail(`${path}.${key}`, "required");
    for (const key of Object.keys(value).sort()) if (![...required, ...optional].includes(key)) fail(`${path}.${key}`, "unknown_field");
    return true;
  }
  function list(value, path, max) {
    if (!Array.isArray(value) || !value.length || value.length > max) { fail(path, "bounded_nonempty_array_required"); return []; }
    return value;
  }
  function identity(value, path, seen) {
    if (typeof value !== "string" || !ID.test(value)) fail(path, "invalid_id");
    else if (seen?.has(value)) fail(path, "duplicate_id");
    seen?.add(value);
  }
  const string = (value, path) => { if (!text(value)) fail(path, "nonempty_text_required"); };
  if (!shape(set, "$", ["format", "schema_version", "set_id", "title", "status", "sources", "groups"], ["description"])) return { valid: false, errors };
  if (set.format !== "bibleapp:study-set") fail("$.format", "unsupported_format");
  if (set.schema_version !== 1) fail("$.schema_version", "unsupported_version");
  identity(set.set_id, "$.set_id"); string(set.title, "$.title");
  if (set.description !== undefined) string(set.description, "$.description");
  if (!["provisional_fixture", "needs_review", "reviewed"].includes(set.status)) fail("$.status", "unknown_status");
  const sources = new Set();
  list(set.sources, "$.sources", 20).forEach((source, i) => {
    const p = `$.sources[${i}]`;
    if (!shape(source, p, ["source_id", "title", "kind", "rights_status"], ["sha256", "note"])) return;
    identity(source.source_id, p + ".source_id", sources); string(source.title, p + ".title");
    if (!["project_review", "transcription", "reference"].includes(source.kind)) fail(p + ".kind", "unknown_source_kind");
    if (!["project_authored", "verified", "unknown"].includes(source.rights_status)) fail(p + ".rights_status", "unknown_rights_status");
    if (source.sha256 !== undefined && (typeof source.sha256 !== "string" || !/^[a-f0-9]{64}$/.test(source.sha256))) fail(p + ".sha256", "invalid_sha256");
    if (source.note !== undefined) string(source.note, p + ".note");
  });
  const groups = new Set();
  list(set.groups, "$.groups", 100).forEach((group, i) => {
    const p = `$.groups[${i}]`;
    if (!shape(group, p, ["group_id", "title", "review", "members"], ["editorial", "category"])) return;
    identity(group.group_id, p + ".group_id", groups); string(group.title, p + ".title");
    if (group.category !== undefined && !["parable", "teaching_context", "passage_theme", "other"].includes(group.category)) fail(p + ".category", "unknown_group_category");
    if (shape(group.review, p + ".review", ["status", "source_id", "note"], ["comparison_editions"])) {
      if (!["reviewed", "needs_review"].includes(group.review.status)) fail(p + ".review.status", "unknown_review_status");
      if (!sources.has(group.review.source_id)) fail(p + ".review.source_id", "unknown_source");
      string(group.review.note, p + ".review.note");
      if (Object.hasOwn(group.review, "comparison_editions")) {
        const path = p + ".review.comparison_editions";
        const seen = new Set();
        list(group.review.comparison_editions, path, 100).forEach((id, index) => identity(id, path + "[" + index + "]", seen));
      }
    }
    // Source-specific labels/coordinates belong here, and are never universal.
    if (group.editorial !== undefined && shape(group.editorial, p + ".editorial", ["source_id"], ["label", "position", "note"])) {
      if (!sources.has(group.editorial.source_id)) fail(p + ".editorial.source_id", "unknown_source");
      for (const field of ["label", "position", "note"]) if (group.editorial[field] !== undefined) string(group.editorial[field], p + ".editorial." + field);
    }
    const ids = new Set(), passages = new Set();
    const members = list(group.members, p + ".members", 12);
    let anchors = 0;
    members.forEach((member, j) => {
      const m = `${p}.members[${j}]`;
      if (!shape(member, m, ["member_id", "book_id", "segments", "relation"])) return;
      identity(member.member_id, m + ".member_id", ids);
      if (typeof member.book_id !== "string" || !/^[a-z0-9_]+$/.test(member.book_id) || !testamentForBook(member.book_id)) fail(m + ".book_id", "unknown_book");
      if (!["anchor", "parallel", "related"].includes(member.relation)) fail(m + ".relation", "unknown_relation");
      if (member.relation === "anchor") anchors += 1;
      let previous = null;
      list(member.segments, m + ".segments", 8).forEach((segment, k) => {
        const s = `${m}.segments[${k}]`;
        if (!shape(segment, s, ["chapter", "verse_start", "verse_end"], ["part"])) return;
        if (segment.part !== undefined && !["parable", "explanation", "context", "unknown"].includes(segment.part)) fail(s + ".part", "unknown_segment_part");
        if (![segment.chapter, segment.verse_start, segment.verse_end].every(n => Number.isSafeInteger(n) && n > 0) || segment.verse_end < segment.verse_start || segment.verse_end - segment.verse_start >= 100) fail(s, "invalid_range");
        if (previous && (segment.chapter < previous.chapter || (segment.chapter === previous.chapter && segment.verse_start <= previous.verse_end))) fail(s, "unordered_or_overlapping_segments");
        previous = segment;
      });
      if (Array.isArray(member.segments)) {
        const coverage = member.segments.flatMap(s => s && [s.chapter, s.verse_start, s.verse_end].every(n => Number.isSafeInteger(n) && n > 0) && s.verse_end >= s.verse_start && s.verse_end - s.verse_start < 100
          ? Array.from({ length: s.verse_end - s.verse_start + 1 }, (_, i) => `${s.chapter}:${s.verse_start + i}`) : []);
        const key = JSON.stringify([member.book_id, coverage]);
        if (passages.has(key)) fail(m, "duplicate_passage");
        passages.add(key);
      }
    });
    if (anchors !== 1) fail(p + ".members", "one_anchor_required");
  });
  return { valid: errors.length === 0, errors };
}

export function reviewedParallelPairs(group, edition) {
  if (group?.review?.status !== "reviewed") return [];
  if (group.review.comparison_editions && !group.review.comparison_editions.includes(edition)) return [];
  const anchor = group.members.find(member => member.relation === "anchor");
  return anchor ? group.members.filter(member => member.relation === "parallel").map(member => [anchor, member]) : [];
}

// The caller supplies the existing strict data service; no fallback is allowed.
export async function resolveStudyMember(member, translationId, manifest, resolvePassage) {
  const unavailable = { status: "unavailable", message: "This complete passage is unavailable in the selected edition. No translation was substituted." };
  if (!manifest?.translations?.some(item => item.id === translationId) || !manifest?.books?.some(item => item.id === member.book_id)) return unavailable;
  const segments = [];
  for (const segment of member.segments) {
    const reference = { book_id: member.book_id, chapter: segment.chapter, verse_start: segment.verse_start, verse_end: segment.verse_end };
    const resolved = await resolvePassage(translationId, reference);
    if (resolved.status !== "available") return resolved;
    if (resolved.translation_id !== translationId || resolved.verses?.length !== segment.verse_end - segment.verse_start + 1 || !resolved.verses.every((verse, index) => verse.chapter === segment.chapter && verse.verse === segment.verse_start + index && text(verse.text))) return unavailable;
    const target = (segment.verse_start === segment.verse_end ? createVerseTarget : createVerseRangeTarget)({ translation_id: translationId, ...reference });
    if (!target) return unavailable;
    segments.push({ target, verses: resolved.verses, ...(segment.part ? { part: segment.part } : {}) });
  }
  return { status: "available", translation_id: translationId, edition_id: translationId, segments };
}

// Presentation-only copy of verified, edition-bound local Scripture.
// Never copy partial loads, guessed verse text, source-photo relations or user data.
export function formatResolvedStudyPassages({ members, results, editionId, editionLabel, referenceLabels, licenseNote = "" }) {
  if (!Array.isArray(members) || ![1, 2].includes(members.length) || !Array.isArray(results)
    || results.length !== members.length || !Array.isArray(referenceLabels)
    || referenceLabels.length !== members.length || !ID.test(editionId)
    || !text(editionLabel) || typeof licenseNote !== "string") return null;
  const blocks = [];
  for (const [index, member] of members.entries()) {
    const result = results[index], label = referenceLabels[index];
    if (!text(label) || !member || !Array.isArray(member.segments) || !member.segments.length
      || result?.status !== "available" || result.translation_id !== editionId
      || result.edition_id !== editionId || !Array.isArray(result.segments)
      || result.segments.length !== member.segments.length) return null;
    const lines = [label];
    for (const [segmentIndex, segment] of member.segments.entries()) {
      const loaded = result.segments[segmentIndex];
      const ref = loaded?.target?.reference;
      if (!loaded || loaded.target?.translation_id !== editionId
        || loaded.target?.edition_id !== editionId || ref?.book_id !== member.book_id
        || ref.chapter !== segment.chapter || ref.verse_start !== segment.verse_start
        || ref.verse_end !== segment.verse_end || !Array.isArray(loaded.verses)
        || loaded.verses.length !== segment.verse_end - segment.verse_start + 1) return null;
      for (const [offset, verse] of loaded.verses.entries()) {
        if (verse?.chapter !== segment.chapter || verse.verse !== segment.verse_start + offset
          || !text(verse.text)) return null;
        lines.push(verse.chapter + ":" + verse.verse + " " + verse.text);
      }
    }
    blocks.push(lines.join("\n"));
  }
  const notice = licenseNote.trim() ? "\n\nEdition notice: " + licenseNote.trim() : "";
  return "Study Sets passages · " + editionLabel + " (edition: " + editionId + ")\n\n"
    + blocks.join("\n\n") + notice + "\n";
}

// Bounded passage-level LCS. Whitespace and exact code points survive unchanged.
// This is a reading aid, never a claim of witness/token/verse alignment.
export function passageWordDifferences(left, right) {
  const parts = value => value.split(/(\s+)/u).filter(Boolean);
  const a = parts(left), b = parts(right), words = tokens => tokens.filter(token => !/^\s+$/u.test(token));
  const aw = words(a), bw = words(b);
  if (aw.length > 600 || bw.length > 600) return { available: false, reason: "Word differences are limited to 600 words per passage. Plain text remains available." };
  const table = Array.from({ length: aw.length + 1 }, () => new Uint16Array(bw.length + 1));
  for (let i = aw.length - 1; i >= 0; i -= 1) for (let j = bw.length - 1; j >= 0; j -= 1) table[i][j] = aw[i] === bw[j] ? table[i + 1][j + 1] + 1 : Math.max(table[i + 1][j], table[i][j + 1]);
  const sharedA = new Set(), sharedB = new Set();
  for (let i = 0, j = 0; i < aw.length && j < bw.length;) {
    if (aw[i] === bw[j]) { sharedA.add(i++); sharedB.add(j++); }
    else if (table[i + 1][j] >= table[i][j + 1]) i += 1;
    else j += 1;
  }
  const mark = (tokens, shared) => { let index = 0; return tokens.map(text => ({ text, different: !/^\s+$/u.test(text) && !shared.has(index++) })); };
  return { available: true, left: mark(a, sharedA), right: mark(b, sharedB) };
}

// Presentation only: join adjacent differences across horizontal whitespace.
// Never change a word's LCS classification, bridge a line/verse break, mutate
// input tokens or normalize text. Callers still render each verse separately.
export function groupDifferenceRuns(tokens) {
  const runs = [];
  for (let index = 0; index < tokens.length; index += 1) {
    const token = tokens[index], previous = runs.at(-1);
    const bridge = !token.different && /^[^\S\r\n\u2028\u2029]+$/u.test(token.text)
      && previous?.different && tokens[index + 1]?.different;
    const different = token.different || Boolean(bridge);
    if (previous && previous.different === different) previous.text += token.text;
    else runs.push({ text: token.text, different });
  }
  return runs;
}
