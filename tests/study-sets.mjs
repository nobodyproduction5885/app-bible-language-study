import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { STUDY_SETS } from "../app/src/study-set-fixtures.js";
import { applyReviewedParablesRelationships } from "../app/src/parables-parallel-reviews.js";
import { RECOVERED_PARABLES_SET } from "../app/src/parables-study-set.generated.js";
import { adaptProposedParablesIndex, ORIGINAL_PARABLES_SHA256 } from "../app/src/parables-study-set-adapter.js";
import { validateStudySet, reviewedParallelPairs, resolveStudyMember, passageWordDifferences, groupDifferenceRuns, formatResolvedStudyPassages } from "../app/src/study-sets.js";
import { configureDataAdapter, resolveScripturePassage } from "../app/src/data-service.js";

let passed = 0;
const test = async (name, fn) => { await fn(); passed += 1; console.log("PASS " + name); };
const fixture = () => structuredClone(STUDY_SETS[0]);
const manifest = JSON.parse(await readFile(new URL("../app/data/manifest.json", import.meta.url), "utf8"));
const group = STUDY_SETS[0].groups[0];
configureDataAdapter({ fetchResponse: async path => {
  const url = new URL("../app/" + path.replace(/^\.\//, "").split("?")[0], import.meta.url);
  try { return new Response(await readFile(url), { status: 200 }); }
  catch { return new Response("missing", { status: 404 }); }
} });

await test("fixture is valid, deterministic and input preserving", () => {
  const input = fixture(), before = JSON.stringify(input);
  assert.deepEqual(validateStudySet(input), { valid: true, errors: [] });
  assert.deepEqual(validateStudySet(input), validateStudySet(input)); assert.equal(JSON.stringify(input), before);
});
const negatives = [
  ["format", s => s.format = "other"], ["version", s => s.schema_version = 2],
  ["unknown field", s => s.groups[0].verse_text = "invented"], ["duplicate group", s => s.groups.push(structuredClone(s.groups[0]))],
  ["unknown source", s => s.groups[0].review.source_id = "absent"], ["unknown rights", s => s.sources[0].rights_status = "assumed"],
  ["unknown relation", s => s.groups[0].members[1].relation = "similar"], ["duplicate member ID", s => s.groups[0].members[1].member_id = s.groups[0].members[0].member_id],
  ["duplicate passage", s => s.groups[0].members.push({ ...structuredClone(s.groups[0].members[0]), member_id: "duplicate", relation: "related" })],
  ["duplicate coverage with split segments", s => { s.groups[0].members[1].book_id = "matthew"; s.groups[0].members[1].segments = [{ chapter: 13, verse_start: 31, verse_end: 31 }, { chapter: 13, verse_start: 32, verse_end: 32 }]; }],
  ["coerced hash array", s => s.sources[0].sha256 = ["a".repeat(64)]],
  ["missing anchor", s => s.groups[0].members[0].relation = "related"], ["unknown book", s => s.groups[0].members[0].book_id = "fakebook"],
  ["noncanonical book casing", s => s.groups[0].members[0].book_id = "Matthew"], ["book whitespace", s => s.groups[0].members[0].book_id = " matthew "],
  ["zero verse", s => s.groups[0].members[0].segments[0].verse_start = 0], ["reversed range", s => s.groups[0].members[0].segments[0].verse_end = 1],
  ["numeric string", s => s.groups[0].members[0].segments[0].chapter = "13"], ["overlapping segments", s => s.groups[0].members[0].segments.push({ chapter: 13, verse_start: 32, verse_end: 35 })],
  ["unbounded range", s => s.groups[0].members[0].segments[0].verse_end = 500], ["null member", s => s.groups[0].members.push(null)],
];
for (const [name, mutate] of negatives) await test("reject " + name, () => {
  const input = fixture(); mutate(input); const before = JSON.stringify(input);
  const result = validateStudySet(input); assert.equal(result.valid, false); assert(result.errors.length);
  assert.deepEqual(result, validateStudySet(input)); assert.equal(JSON.stringify(input), before);
});
await test("source-specific editorial metadata is optional", () => {
  const input = fixture(); input.groups[0].editorial = { source_id: "project-review", label: "Optional source label", position: "left panel, row 2" };
  assert(validateStudySet(input).valid);
});
await test("related and unreviewed members never qualify as parallels", () => {
  assert.deepEqual(reviewedParallelPairs(group).map(pair => pair.map(m => m.member_id)), [["matthew-kingdom", "mark-kingdom"]]);
  assert.deepEqual(reviewedParallelPairs({ ...group, review: { ...group.review, status: "needs_review" } }), []);
  assert.deepEqual(reviewedParallelPairs(STUDY_SETS[0].groups[1]), []);
});
await test("actual BSB and KJV fixtures resolve exact verses and canonical identities", async () => {
  for (const edition of ["bsb", "kjv"]) for (const member of group.members) {
    const result = await resolveStudyMember(member, edition, manifest, resolveScripturePassage);
    assert.equal(result.status, "available");
    const book = JSON.parse(await readFile(new URL(`../app/data/verses/${edition}/${member.book_id}.json`, import.meta.url), "utf8"));
    for (const segment of result.segments) {
      assert.equal(segment.target.translation_id, edition); assert.equal(segment.target.edition_id, edition);
      assert.equal(segment.target.reference.book_id, member.book_id);
      for (const verse of segment.verses) assert.equal(verse.text, book.chapters[verse.chapter][verse.verse]);
    }
  }
});
await test("unavailable edition/book never invokes fallback or resolver", async () => {
  const never = () => { throw new Error("must not load"); };
  assert.equal((await resolveStudyMember(group.members[0], "missing", manifest, never)).status, "unavailable");
  assert.equal((await resolveStudyMember({ ...group.members[0], book_id: "missing" }, "bsb", manifest, never)).status, "unavailable");
});
await test("unregistered original-language edition and invalid verse fail closed", async () => {
  assert.notEqual((await resolveStudyMember(group.members[0], "wlc", manifest, resolveScripturePassage)).status, "available");
  const member = { ...group.members[0], segments: [{ chapter: 13, verse_start: 999, verse_end: 999 }] };
  assert.notEqual((await resolveStudyMember(member, "bsb", manifest, resolveScripturePassage)).status, "available");
});
await test("mismatched edition, incomplete verses and shifted verse identities are unavailable", async () => {
  const member = group.members[0];
  for (const result of [
    { status: "available", translation_id: "kjv", verses: [] },
    { status: "available", translation_id: "bsb", verses: [{ chapter: 13, verse: 31, text: "x" }] },
    { status: "available", translation_id: "bsb", verses: [{ chapter: 13, verse: 32, text: "x" }, { chapter: 13, verse: 33, text: "y" }] },
  ]) assert.equal((await resolveStudyMember(member, "bsb", manifest, async () => result)).status, "unavailable");
});
await test("multi-segment passage is all-or-unavailable, never partial", async () => {
  const member = { ...group.members[0], segments: [{ chapter: 13, verse_start: 31, verse_end: 32 }, { chapter: 17, verse_start: 999, verse_end: 999 }] };
  const result = await resolveStudyMember(member, "bsb", manifest, resolveScripturePassage);
  assert.notEqual(result.status, "available"); assert.equal(result.segments, undefined);
});
await test("word differences preserve exact whitespace, repeated words, Hebrew and Greek", () => {
  for (const [a, b] of [["one one two\nthree", "one two four"], ["בְּרֵאשִׁית  λόγος", "בְּרֵאשִׁית\nθεός"], ["", ""], ["a", "b"]]) {
    const result = passageWordDifferences(a, b); assert(result.available);
    assert.equal(result.left.map(t => t.text).join(""), a); assert.equal(result.right.map(t => t.text).join(""), b);
    assert.deepEqual(result, passageWordDifferences(a, b));
  }
  const exact = passageWordDifferences("same words", "same words"); assert(exact.left.every(t => !t.different));
  assert.equal(passageWordDifferences("word ".repeat(601), "word").available, false);
});
await test("recovered original SHA-256 and static projection match exactly", async () => {
  const raw = await readFile(new URL("../docs/study-sets/parables-of-jesus.study-set.json", import.meta.url));
  assert.equal(createHash("sha256").update(raw).digest("hex"), ORIGINAL_PARABLES_SHA256);
  const source = JSON.parse(raw.toString("utf8"));
  assert.deepEqual(adaptProposedParablesIndex(source), RECOVERED_PARABLES_SET);
  assert.deepEqual(validateStudySet(RECOVERED_PARABLES_SET), { valid: true, errors: [] });
  const projected = STUDY_SETS.find(item => item.set_id === RECOVERED_PARABLES_SET.set_id);
  assert(projected);
  assert.equal(projected.groups.length, RECOVERED_PARABLES_SET.groups.length);
  assert.notEqual(projected, RECOVERED_PARABLES_SET);
});
await test("25 recovered groups retain category, split passages and cautious source relations", () => {
  const set = RECOVERED_PARABLES_SET;
  assert.equal(set.status, "needs_review");
  assert.equal(set.sources[0].rights_status, "unknown");
  assert.equal(set.groups.length, 25);
  assert.equal(set.groups.reduce((n, g) => n + g.members.length, 0), 38);
  assert.equal(set.groups.reduce((n, g) => n + g.members.reduce((v, m) => v + m.segments.length, 0), 0), 42);
  assert.equal(set.groups.find(g => g.group_id === "purpose-of-parables").category, "teaching_context");
  const sower = set.groups.find(g => g.group_id === "sower");
  assert.deepEqual(sower.members[0].segments.map(s => s.part), ["parable", "explanation"]);
  assert(set.groups.every(g => g.review.status === "needs_review" && reviewedParallelPairs(g).length === 0));
  for (const name of ["weeds", "wedding-banquet", "talents"]) {
    const g = set.groups.find(g => g.group_id === name);
    assert(g.members.some(m => m.relation === "related"));
    assert.match(g.review.note, /Review flag:/);
  }
});
await test("recovered source rejects invented category and unsupported passage part", () => {
  const category = structuredClone(RECOVERED_PARABLES_SET);
  category.groups[0].category = "invented";
  assert.equal(validateStudySet(category).valid, false);
  const part = structuredClone(RECOVERED_PARABLES_SET);
  part.groups.find(g => g.group_id === "sower").members[0].segments[0].part = "unsupported";
  assert.equal(validateStudySet(part).valid, false);
});
await test("BSB Lost Sheep 18:10–14 remains unavailable with verse 11 absent", async () => {
  const group = RECOVERED_PARABLES_SET.groups.find(g => g.group_id === "lost-sheep");
  const member = group.members.find(m => m.book_id === "matthew");
  const result = await resolveStudyMember(member, "bsb", manifest, resolveScripturePassage);
  assert.notEqual(result.status, "available");
  assert.equal(result.segments, undefined);
});

await test("four reviewed BSB groups offer seven exact passage-level parallels", () => {
  const source = RECOVERED_PARABLES_SET;
  const reviewed = STUDY_SETS.find(set => set.set_id === "parables-of-jesus");
  assert.equal(reviewed.status, "needs_review");
  assert.equal(reviewed.sources[0].rights_status, "unknown");
  assert.equal(reviewed.sources.find(s => s.source_id === "bsb-passage-review").rights_status, "project_authored");
  assert.deepEqual(validateStudySet(reviewed), { valid: true, errors: [] });
  assert.deepEqual(
    reviewed.groups.filter(g => reviewedParallelPairs(g, "bsb").length).map(g => [g.group_id, reviewedParallelPairs(g, "bsb").length]),
    [["sower", 2], ["mustard-seed", 2], ["leaven", 1], ["tenants", 2]],
  );
  for (const id of ["purpose-of-parables", "weeds", "wedding-banquet", "talents"]) {
    const group = reviewed.groups.find(g => g.group_id === id);
    assert.equal(group.review.status, id === "purpose-of-parables" ? "needs_review" : "reviewed", id);
    assert.equal(reviewedParallelPairs(group).length, 0, id);
  }
  assert.equal(source.groups.filter(g => g.review.status === "reviewed").length, 0);
});

await test("treasure and pearl notes apply to their complete individual readings in each edition", async () => {
  const set = STUDY_SETS.find(s => s.set_id === "parables-of-jesus");
  for (const id of ["hidden-treasure", "pearl-of-great-value"]) {
    const group = set.groups.find(g => g.group_id === id);
    assert.equal(group.review.source_id, "treasure-and-pearl-readings");
    for (const edition of manifest.translations) {
      assert.deepEqual(reviewedParallelPairs(group, edition.id), []);
      const reading = await resolveStudyMember(group.members[0], edition.id, manifest, resolveScripturePassage);
      assert.equal(reading.status, "available");
    }
    const copy = structuredClone(RECOVERED_PARABLES_SET);
    copy.groups.find(g => g.group_id === id).members[0].segments[0].verse_end++;
    assert.equal(applyReviewedParablesRelationships(copy).groups.find(g => g.group_id === id).review.source_id, "photographed-table");
  }
});

await test("the teaching-context note requires all three complete ranges and never offers a comparison", async () => {
  const set = STUDY_SETS.find(s => s.set_id === "parables-of-jesus");
  const group = set.groups.find(g => g.group_id === "purpose-of-parables");
  assert.equal(group.category, "teaching_context");
  assert.equal(group.review.source_id, "purpose-teaching-context");
  assert.equal(group.review.status, "needs_review");
  for (const { id } of manifest.translations) {
    assert.deepEqual(reviewedParallelPairs(group, id), []);
    for (const member of group.members) {
      assert.equal((await resolveStudyMember(member, id, manifest, resolveScripturePassage)).status, "available");
    }
  }
  const copy = structuredClone(RECOVERED_PARABLES_SET);
  copy.groups.find(g => g.group_id === group.group_id).members[0].segments[0].verse_end--;
  assert.equal(applyReviewedParablesRelationships(copy).groups.find(g => g.group_id === group.group_id).review.source_id, "photographed-table");
});

await test("reviewed related stories open individually in each complete edition", async () => {
  const set = STUDY_SETS.find(s => s.set_id === "parables-of-jesus");
  for (const id of ["weeds", "wedding-banquet", "talents"]) {
    const group = set.groups.find(g => g.group_id === id);
    assert.equal(group.review.source_id, "related-parables-passage-review");
    for (const edition of manifest.translations) {
      assert.deepEqual(reviewedParallelPairs(group, edition.id), []);
      for (const member of group.members) {
        const result = await resolveStudyMember(member, edition.id, manifest, resolveScripturePassage);
        assert.equal(result.status, "available", id + " " + edition.id);
      }
    }
  }
});

await test("a changed range, segment part or relation cannot inherit an editorial review", () => {
  for (const group of RECOVERED_PARABLES_SET.groups.filter(g => g.category === "parable" && g.members.length > 1)) {
    for (const change of [
      member => { member.segments[0].verse_end++; },
      member => { member.segments[0].part = "context"; },
      member => { member.relation = "anchor"; },
    ]) {
      const copy = structuredClone(RECOVERED_PARABLES_SET);
      change(copy.groups.find(g => g.group_id === group.group_id).members[1]);
      const changed = applyReviewedParablesRelationships(copy).groups.find(g => g.group_id === group.group_id);
      assert.equal(changed.review.status, "needs_review", group.group_id);
    }
  }
});

await test("Lost Sheep compares both entire source ranges only in the reviewed complete editions", async () => {
  const set = STUDY_SETS.find(set => set.set_id === "parables-of-jesus");
  const group = set.groups.find(group => group.group_id === "lost-sheep");
  assert.equal(reviewedParallelPairs(group, "unknown").length, 0);
  assert.equal(reviewedParallelPairs(group).length, 0);
  for (const { id } of manifest.translations) {
    const complete = !["bsb", "erv"].includes(id);
    assert.equal(reviewedParallelPairs(group, id).length, complete ? 1 : 0, id);
    for (const member of group.members) {
      const result = await resolveStudyMember(member, id, manifest, resolveScripturePassage);
      if (!complete && member.book_id === "matthew") {
        assert.equal(result.status, "unavailable", id);
        assert.equal(result.segments, undefined);
        continue;
      }
      assert.equal(result.translation_id, id);
      const [{ verses }] = result.segments;
      const book = JSON.parse(await readFile(new URL("../app/data/verses/" + id + "/" + member.book_id + ".json", import.meta.url)));
      const [chapter, first] = member.book_id === "matthew" ? [18, 10] : [15, 3];
      assert.deepEqual(verses, Array.from({ length: 5 }, (_, offset) => ({
        chapter, verse: first + offset, text: book.chapters[chapter][first + offset],
      })));
    }
  }
  const changed = structuredClone(RECOVERED_PARABLES_SET);
  changed.groups.find(g => g.group_id === "lost-sheep").members[0].segments[0].verse_start = 12;
  assert.equal(applyReviewedParablesRelationships(changed).groups.find(g => g.group_id === "lost-sheep").review.status, "needs_review");
});

await test("display runs group adjacent changed words but retain edge whitespace", () => {
  const tokens = passageWordDifferences("  alpha\t beta gamma  ", "other").left;
  const before = structuredClone(tokens);
  Object.freeze(tokens); tokens.forEach(Object.freeze);
  assert.deepEqual(groupDifferenceRuns(tokens), [
    { text: "  ", different: false }, { text: "alpha\t beta gamma", different: true }, { text: "  ", different: false },
  ]);
  assert.deepEqual(tokens, before);
  assert.deepEqual(groupDifferenceRuns([]), []);
});
await test("display runs never bridge shared words or line and verse separators", () => {
  const shared = passageWordDifferences("left shared right", "shared").left;
  assert.deepEqual(groupDifferenceRuns(shared).filter(run => run.different).map(run => run.text), ["left", "right"]);
  for (const separator of ["\n", "\r\n", " \n ", "\u2028", "\u2029"]) {
    const tokens = passageWordDifferences(`left${separator}right`, "other").left;
    assert.deepEqual(groupDifferenceRuns(tokens), [
      { text: "left", different: true }, { text: separator, different: false }, { text: "right", different: true },
    ]);
  }
});
await test("display runs preserve Unicode, repeated words and every word classification", () => {
  const classifiedWords = tokens => tokens.flatMap(token => token.text.split(/(\s+)/u)
    .filter(text => text && !/^\s+$/u.test(text)).map(text => ({ text, different: token.different })));
  for (const [left, right] of [["one one two\nthree", "one two four"], ["בְּרֵאשִׁית\u00a0 λόγος e\u0301", "בְּרֵאשִׁית\nθεός é"], ["same", "same"], ["", ""], ["a", "b"]]) {
    const difference = passageWordDifferences(left, right);
    for (const side of ["left", "right"]) {
      const tokens = difference[side], runs = groupDifferenceRuns(tokens);
      assert.equal(runs.map(run => run.text).join(""), tokens.map(token => token.text).join(""));
      assert.deepEqual(classifiedWords(runs), classifiedWords(tokens));
      assert.deepEqual(groupDifferenceRuns(runs), runs);
    }
  }
});
await test("all seven packaged comparisons retain exact words with fewer long-passage marks", async () => {
  const set = STUDY_SETS.find(item => item.set_id === "parables-of-jesus");
  let comparisons = 0;
  for (const group of set.groups) for (const pair of reviewedParallelPairs(group)) {
    const resolved = await Promise.all(pair.map(member => resolveStudyMember(member, "bsb", manifest, resolveScripturePassage)));
    assert(resolved.every(result => result.status === "available"));
    const texts = resolved.map(result => result.segments.flatMap(segment => segment.verses).map(verse => verse.text).join("\n"));
    const differences = passageWordDifferences(...texts);
    assert(differences.available);
    let beforeMarks = 0, afterMarks = 0;
    for (const [index, side] of ["left", "right"].entries()) {
      const tokens = differences[side], runs = groupDifferenceRuns(tokens);
      assert.equal(runs.map(run => run.text).join(""), texts[index]);
      const words = values => values.flatMap(value => value.text.split(/(\s+)/u).filter(text => text && !/^\s+$/u.test(text)).map(text => ({ text, different: value.different })));
      assert.deepEqual(words(runs), words(tokens));
      assert(runs.filter(run => run.different).every(run => !/[\r\n\u2028\u2029]/u.test(run.text)));
      beforeMarks += tokens.filter(token => token.different).length;
      afterMarks += runs.filter(run => run.different).length;
    }
    if (["sower", "tenants"].includes(group.group_id)) assert(afterMarks < beforeMarks, group.group_id);
    comparisons += 1;
  }
  assert.equal(comparisons, 7);
});
await test("clipboard formatting contains exact local verses, edition identity and rights notice", async () => {
  const members = group.members.slice(0, 2);
  const results = await Promise.all(members.map(member => resolveStudyMember(member, "bsb", manifest, resolveScripturePassage)));
  const args = { members, results, editionId: "bsb", editionLabel: "BSB · Berean Study Bible",
    referenceLabels: ["Matthew 13:31–32", "Mark 4:30–32"], licenseNote: "Public domain test notice." };
  const copied = formatResolvedStudyPassages(args);
  assert(copied?.startsWith("Study Sets passages · BSB · Berean Study Bible (edition: bsb)\n\nMatthew 13:31–32\n"));
  for (const result of results) for (const segment of result.segments) for (const verse of segment.verses) {
    assert(copied.includes(verse.chapter + ":" + verse.verse + " " + verse.text + "\n"));
  }
  assert(copied.includes("\n\nMark 4:30–32\n"));
  assert(copied.endsWith("\n\nEdition notice: Public domain test notice.\n"));
  assert.equal(formatResolvedStudyPassages(args), copied);
});
await test("copy formatting refuses missing, shifted, partial or wrong-edition Scripture", async () => {
  const members = group.members.slice(0, 2);
  const results = await Promise.all(members.map(member => resolveStudyMember(member, "bsb", manifest, resolveScripturePassage)));
  const args = { members, results, editionId: "bsb", editionLabel: "BSB", referenceLabels: ["Matthew", "Mark"] };
  assert.equal(formatResolvedStudyPassages({ ...args, results: [results[0], { status: "unavailable" }] }), null);
  assert.equal(formatResolvedStudyPassages({ ...args, results: [results[0]] }), null);
  assert.equal(formatResolvedStudyPassages({ ...args, editionId: "kjv" }), null);
  const shifted = structuredClone(results);
  shifted[0].segments[0].verses[0].verse += 1;
  assert.equal(formatResolvedStudyPassages({ ...args, results: shifted }), null);
  const wrongBook = structuredClone(results);
  wrongBook[1].segments[0].target.reference.book_id = "luke";
  assert.equal(formatResolvedStudyPassages({ ...args, results: wrongBook }), null);
  const missingTarget = structuredClone(results);
  delete missingTarget[0].segments[0].target;
  assert.equal(formatResolvedStudyPassages({ ...args, results: missingTarget }), null);
});
await test("single-passage copy does not invent a parallel or switch the selected edition", async () => {
  const member = group.members[0];
  const result = await resolveStudyMember(member, "kjv", manifest, resolveScripturePassage);
  const copied = formatResolvedStudyPassages({ members: [member], results: [result],
    editionId: "kjv", editionLabel: "KJV", referenceLabels: ["Matthew 13:31–32"] });
  assert(copied?.includes("(edition: kjv)"));
  assert(copied.endsWith("\n"));
  assert(!copied.includes("Mark 4:"));
  assert(!copied.includes("Reviewed parallel"));
});
console.log(`Study Sets: ${passed} passed, 0 failed`);
