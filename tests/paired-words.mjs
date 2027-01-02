// Original fictional Garden sentences for exercising the paired reader without Bible data.
import assert from "node:assert/strict";
import test from "node:test";
import { phrases, studySource } from "../app/src/paired-words.js";

function version(id, text, links) {
  return {
    translation: { id }, book: { name: "Garden" },
    chapters: { 1: { 1: text, 2: "Sun" } },
    word_links: { 1: { 1: links, 2: [[0, 3, "G1", 7]] } },
  };
}
function garden() {
  return {
    bookId: "garden", chapter: "1",
    verseBook: version("bsb", "Sun and sun", [[0, 3, "G1", 7], [8, 11, "G1", 12]]),
    companion: version("kjv", "Light, light", [[0, 5, "G1", 1], [7, 12, "G1", 7]]),
  };
}
const selection = { verse: 1, translationId: "bsb", code: "G1", index: 7 };

test("repeated tags follow reading order in both directions, independent of local indexes", () => {
  const state = garden();
  const first = studySource(state, selection);
  assert.deepEqual(phrases(first.lines[1], "sc-match"), ["Light"]);
  assert.deepEqual(phrases(first.lines[1], "sc-alternative"), ["light"]);
  const second = studySource(state, { ...selection, translationId: "kjv", start: 7 });
  assert.deepEqual(phrases(second.lines[0], "sc-match"), ["sun"]);
  assert.match(second.explanation, /Match 2 of 2/);
  state.chapter = 2;
  assert.equal(second.ref, "Garden 1:1");
  assert.equal(second.word, "light");
  assert.equal(second.start, 7);
  assert.equal(second.end, 12);
});

test("split ranges select the clicked part, count once and keep ambiguous matches visible", () => {
  const state = garden();
  state.verseBook = version("bsb", "Rise in time", [[0, 4, "G1", 7], [8, 12, "G1", 7]]);
  const result = studySource(state, { ...selection, start: 8 });
  assert.equal(result.word, "time");
  assert.deepEqual(phrases(result.lines[0], "sc-selected"), ["Rise … time"]);
  assert.deepEqual(phrases(result.lines[1], "sc-match"), ["Light", "light"]);
  assert.match(result.explanation, /one-to-one/);
});

test("the same spelling, token index or a different verse cannot substitute for a shared tag", () => {
  const state = garden();
  state.companion = version("kjv", "Sun", [[0, 3, "G2", 7]]);
  const result = studySource(state, selection);
  assert.deepEqual(result.lines[1].links, []);
  assert.match(result.explanation, /No KJV wording/);
  state.companion = null;
  assert.equal(studySource(state, selection).lines.length, 1);
});
