#!/usr/bin/env node
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { lexiconScriptureSegments } from "../app/src/lexicon-scripture-popover.js";

const books = [
  { id: "1_corinthians", name: "1 Corinthians", osis: "1Cor" },
  { id: "hebrews", name: "Hebrews", osis: "Heb" },
  { id: "john", name: "John", osis: "John" },
];
const cases = [
  ["milk; 1 Corinthians 9:7; 1 Corinthians 3:2; Hebrews 5:12f",
    ["1 Corinthians 9:7", "1 Corinthians 3:2"]],
  ["John 3:16-17,19. Hebrews 5:12f", []],
  ["John 3:16; John 3:17", ["John 3:16", "John 3:17"]],
  ["John 3:16,17; John 3:16. John 3:16.", ["John 3:16", "John 3:16"]],
  ["John 3:18–16; John 0:4; John 3:0", []],
  ["Lexicon wording without a chapter and verse", []],
];
for (const [original, expected] of cases) {
  const segments = lexiconScriptureSegments(original, books);
  assert.equal(segments.map(item => item.text).join(""), original,
    "Inline lookup must preserve the original displayed lexicon characters");
  assert.deepEqual(segments.filter(item => item.reference).map(item => item.text), expected,
    "Only completely explicit, unambiguous Scripture references are clickable");
  for (const item of segments.filter(item => item.reference)) {
    assert(Number.isSafeInteger(item.reference.chapter) && Number.isSafeInteger(item.reference.verse_start));
  }
}
assert.equal(lexiconScriptureSegments("John 3:16", [])
  .filter(item => item.reference).length, 0,
  "A missing canonical book manifest never enables a guessed citation");

const thayer = JSON.parse(readFileSync(new URL("../app/data/lexicon/greek/2000.json", import.meta.url))).entries.G2147.sections["Thayer's Greek Lexicon"];
const complete = lexiconScriptureSegments(thayer, [...books, { id: "acts", name: "Acts" }]);
assert.equal(complete.filter(item => item.reference?.book_id === "acts" && item.text === "Acts 7:46").length, 2,
  "Both native G2147 references to Acts 7:46 remain actionable in their original positions");
assert.equal(complete.map(item => item.text).join(""), thayer);

const strongs = readFileSync(new URL("../app/src/views/strongs-view.js", import.meta.url), "utf8");
const popover = readFileSync(new URL("../app/src/lexicon-scripture-popover.js", import.meta.url), "utf8");
const css = readFileSync(new URL("../app/styles.css", import.meta.url), "utf8");
const width = readFileSync(new URL("../app/styles-workspace.css", import.meta.url), "utf8");
assert.match(strongs, /resolveStrongSeeSegments\(paragraph, refs, \{ originText \}\)/,
  "Existing Strong's/word-origin links must remain separate from Scripture citations");
assert.match(strongs, /appendLexiconScriptureText\(line, segment\.text, lookups\)/);
assert.match(popover, /resolvePassage\(translationId, segment\.reference\)/,
  "Popover must request exact current-edition Scripture instead of using lexicon paraphrases");
assert.match(popover, /result\.translation_id === translationId/);
assert.match(popover, /popover\.showPopover\(\)/);
assert.match(popover, /trigger\.addEventListener\("pointerenter", event =>/);
assert.match(popover, /trigger\.addEventListener\("focus", event =>/);
assert.match(popover, /onOpenReader\(segment\.reference\)/,
  "Reader navigation is an explicit separate popover action.");
assert.match(strongs, /onOpenReader: typeof languageContext\.readerCtx\?\.goToLocation === "function"/,
  "Navigation must use the existing Reader location authority.");
assert.match(css, /\.lexicon-scripture-trigger\s*\{[^}]*display:\s*inline;/s,
  "Mouse/keyboard citations must not use tall inline button boxes inside source text.");
assert.match(css, /\.lexicon-scripture-open-reader\s*\{/,
  "Only the clearly labeled popover command navigates the Reader.");

assert.match(popover, /trigger\.focus\(\{ preventScroll: true \}\)/,
  "An explicit Close restores focus to its source citation.");
assert.match(popover, /const dismissPreview = \(\{ restoreFocus = false \} = \{\}\) => \{\s*suppressFocusPreview = true;\s*try \{\s*popover\.hidePopover\(\)/,
  "Every intentional dismissal must suppress native focus reopening before hidePopover.");
assert.match(popover, /navigate\.addEventListener\("click", \(\) => \{[\s\S]*?dismissPreview\(\);/,
  "Read in Reader must use the same guarded dismissal as Close.");
assert.match(popover, /close\.addEventListener\("click", \(\) => \{\s*dismissPreview\(\{ restoreFocus: true \}\);/,
  "Close must restore the citation focus through the guarded dismissal.");
assert.match(popover, /if \(!isCurrent\(\)\) \{ popover\.hidePopover\(\); return; \}/,
  "Stale asynchronous results must dismiss rather than remain loading.");
assert.match(strongs, /getDisplayedDetailView\(\) === DETAIL_VIEW_IDS\.strongs/,
  "A stale or hidden Strong's view must not retain active popover authority.");
assert.match(popover, /!isCurrent\(\)/, "Expired Strong's views cannot show stale Scripture");
assert.match(css, /\.lexicon-line\s*\{[^}]*overflow-wrap:\s*anywhere/s,
  "Long source strings must wrap in both Strong's and Thayer's lexicon");
assert.match(css, /\.concordance-text\s*\{[^}]*min-width:\s*0/s);
assert.match(css, /@media \(pointer: coarse\)[\s\S]*?\.lexicon-scripture-trigger\s*\{[^}]*min-height:\s*44px;/,
  "Scripture preview controls retain 44px hit targets for touch users.");
assert.match(width, /\.study-workspace-width-controls\s*\{[^}]*position:\s*absolute;[^}]*inset-block-start:\s*8px;[^}]*inset-inline-end:\s*8px/s,
  "Width must use a fixed pane-relative position");
assert.doesNotMatch(width, /@container study-workspace \(min-width: 560px\)/,
  "The rejected layout breakpoint must not shift Width between header rows");
console.log("Lexicon Scripture parsing, source preservation, and fixed header contracts PASS");
