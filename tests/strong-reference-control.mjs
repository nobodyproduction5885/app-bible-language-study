#!/usr/bin/env node

import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { resolveStrongSeeSegments, strongReferenceDisplayLabel } from "../app/src/strong-reference-control.js";

const refs = [
  { label: "philos", language: "greek", strong_code: "G5384" },
  { label: "thumos", language: "greek", strong_code: "G2372" },
  { label: "agapao", language: "greek", strong_code: "G25" },
  { label: "ethelo", language: "greek", strong_code: "G2309" },
  { label: "boulomai", language: "greek", strong_code: "G1014" },
  { label: "nous", language: "greek", strong_code: "G3563" },
  { label: "tsbiyah", language: "hebrew", strong_code: "H6646" },
  { label: "psuchē", transliteration: "psuchē", language: "greek", strong_code: "G5590" },
  { label: "louo", language: "greek", strong_code: "G3068" },
  { label: "niptō", language: "greek", strong_code: "G3538" },
  { label: "a", language: "greek", strong_code: "G1" },
];
let assertions = 0;
function checkSegments(text, expectedCodes, references = refs) {
  const segments = resolveStrongSeeSegments(text, references);
  assert.deepEqual(segments.filter((segment) => segment.ref).map((segment) => segment.ref.strong_code), expectedCodes, text);
  assert.equal(segments.map((segment) => segment.text + (segment.label || "")).join(""), text, "Source wording, punctuation and whitespace must survive segmentation");
  assertions += 2;
  return segments;
}

checkSegments(
  "love.\nsee GREEK philos\nsee GREEK thumos\nsee GREEK agapao\nsee GREEK ethelo\nsee GREEK boulomai\nsee GREEK nous",
  ["G5384", "G2372", "G25", "G2309", "G1014", "G3563"],
);
const crossLanguage = checkSegments("see HEBREW tsbiyah", ["H6646"]);
assert.equal(crossLanguage.find((segment) => segment.ref)?.language, "hebrew");
assertions += 1;
checkSegments("see GREEK agapao", ["G25"]);
const unresolved = checkSegments("before\nsee GREEK unknown\nafter", []);
assert.equal(unresolved.find((segment) => segment.label === "unknown")?.ref, null);
assertions += 1;
checkSegments("see HEBREW philos", []);
checkSegments("see GREEK   philos.  \nafter", ["G5384"]);

checkSegments("mind. Compare psuche.", ["G5590"]);
checkSegments("Compare louo, nipto.", ["G3068", "G3538"]);
checkSegments("Compare louo, unknown, nipto.", ["G3068", "G3538"]);
checkSegments("Compare with louo and nipto.", ["G3068", "G3538"]);
checkSegments("Compare louo, psuche, and nipto.", ["G3068", "G5590", "G3538"]);
checkSegments("COMPARE PSUCHĒ, NIPTŌ.", ["G5590", "G3538"]);
checkSegments("Compare G5590, H6646.", ["G5590", "H6646"]);
checkSegments("Compare psuche. Compare nipto.\nsee GREEK louo", ["G5590", "G3538", "G3068"]);
checkSegments("Compare unknown. A psuche label in ordinary prose stays plain.", []);
checkSegments("Compare louo; nipto is mentioned outside the comparison list.", ["G3068"]);
checkSegments("Compare louo.\nnipto is mentioned on the next line.", ["G3068"]);
checkSegments("Compare louo but not nipto.", ["G3068"]);
checkSegments("Compare psuchex, xnipto.", []);
checkSegments("From a (as a negative particle) and lanthano; a true statement.", []);
checkSegments("a psuche and a nipto are plain prose, not explicit references.", []);
checkSegments("Compare psuche.", [], []);
checkSegments("Compare psuche.", [], null);
checkSegments("Compare psuche.", [], [{ label: "psuche", strong_code: "not-a-code" }]);
checkSegments("Compare psuche.", [], [
  { label: "psuchē", language: "greek", strong_code: "G5590" },
  { label: "psuche", language: "greek", strong_code: "G5591" },
]);
checkSegments("Compare psuche.", ["G5590"], [
  { label: "psuchē", language: "greek", strong_code: "G5590" },
  { label: "psuche", language: "greek", strong_code: "G5590" },
]);
checkSegments("Compare Beth-’Eden.", ["H1040"], [{ label: "Beth-'Eden", language: "hebrew", strong_code: "H1040" }]);
checkSegments("", []);
checkSegments("Compare ", []);
// Repeated calls must not inherit sticky/global regular-expression state.
checkSegments("Compare louo, nipto.", ["G3068", "G3538"]);

assert.equal(strongReferenceDisplayLabel({ strong_code: "G1", label: "a" }), "a");
assert.equal(strongReferenceDisplayLabel({ strong_code: "G25", label: "agapao" }), "agapao");
assert.equal(strongReferenceDisplayLabel({ strong_code: "G25", label: "a" }), "a");
assert.equal(strongReferenceDisplayLabel({ strong_code: "G1", label: "Alpha" }), "Alpha");
assertions += 4;

// Resolution is supplied explicitly by origin controls; raw reference metadata
// and default Compare/See labels retain their original wording.
const greek0 = JSON.parse(readFileSync(new URL("../app/data/lexicon/greek/0000.json", import.meta.url), "utf8")).entries;
const greek2 = JSON.parse(readFileSync(new URL("../app/data/lexicon/greek/2000.json", import.meta.url), "utf8")).entries;
const greek1 = JSON.parse(readFileSync(new URL("../app/data/lexicon/greek/1000.json", import.meta.url), "utf8")).entries;
const origin = greek0.G227;
const originalSource = JSON.stringify(origin);
for (const ref of origin.word_origin_refs) {
  const entry = (ref.strong_code === "G1" ? greek0 : greek2)[ref.strong_code];
  assert.equal(strongReferenceDisplayLabel(ref, ref.label, entry), entry.transliteration);
  assert.equal(strongReferenceDisplayLabel(ref), ref.label, "Default reference labels must stay source-focused");
  assertions += 2;
}
assert.equal(JSON.stringify(origin), originalSource, "Label resolution must not rewrite source text or reference metadata");
assertions += 1;
for (const entry of [null, {}, {transliteration:null}, {transliteration:12}, {transliteration:"  "}, {transliteration:"—"}, {original_word:"α", xlit:"alpha"}]) {
  assert.equal(strongReferenceDisplayLabel({strong_code:"G1",label:"a"}, "a", entry), "a", "Missing/unusable bundled transliteration must retain the original label");
  assertions += 1;
}
assert.equal(strongReferenceDisplayLabel({strong_code:"G25",label:"source"}, "source", {transliteration:"  differentō  "}), "differentō", "Resolve destination metadata, never a special code-to-label map");
assertions += 1;


// Exact bundled G1728 is the motivating source case. G1722 "en" and G756
// "archomai" are source-listed origin components; G757 is a separate "see" ref.
const entry1728 = greek1.G1728;
const originBytes = JSON.stringify(entry1728);
assert.equal(entry1728.word_origin, "From en and archomai");
const originOptions = { originText: entry1728.word_origin };
const segments1728 = resolveStrongSeeSegments(
  entry1728.strongs_concordance, entry1728.word_origin_refs, originOptions,
);
assert.deepEqual(
  segments1728.filter(segment => segment.sourceOrigin).map(segment => [segment.label, segment.ref.strong_code]),
  [["en", "G1722"], ["archomai", "G756"]],
  "Only the two exact, source-backed origin components are highlighted",
);
assert.deepEqual(
  segments1728.filter(segment => segment.ref && !segment.sourceOrigin)
    .map(segment => segment.ref.strong_code),
  ["G1722", "G756", "G757"],
  "The separate See reference targets remain available",
);
assert.equal(segments1728.map(s => s.text + (s.label || "")).join(""), entry1728.strongs_concordance,
  "Source word order, punctuation, spacing and content are unchanged");
assert.equal(JSON.stringify(entry1728), originBytes, "No mutation to packaged lexicon");
assert.equal(
  resolveStrongSeeSegments(entry1728.strongs_concordance, entry1728.word_origin_refs)
    .filter(s => s.sourceOrigin).length, 0,
  "Ordinary Compare/See calls cannot highlight origin prose without its exact origin field",
);
assert.deepEqual(
  resolveStrongSeeSegments("From en and archomai", entry1728.word_origin_refs,
    { originText: "From other words" }).filter(s => s.sourceOrigin), [],
  "Mismatched origin context must not match",
);
assert.deepEqual(
  resolveStrongSeeSegments(entry1728.word_origin, entry1728.word_origin_refs.concat({
    label: "en", language: "greek", strong_code: "G9999",
  }), originOptions).filter(s => s.sourceOrigin).map(s => s.ref.strong_code),
  ["G756"], "Ambiguous destinations are not chosen arbitrarily",
);
assert.deepEqual(
  resolveStrongSeeSegments("From enarchomai and archomai", entry1728.word_origin_refs,
    { originText: "From enarchomai and archomai" })
    .filter(s => s.sourceOrigin).map(s => s.label),
  ["archomai"], "Never match 'en' inside enarchomai",
);
assertions += 9;

console.log(JSON.stringify({ status: "ok", assertions }, null, 2));
