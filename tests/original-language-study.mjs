#!/usr/bin/env node

import assert from "node:assert/strict";
import { readAppStyles } from "./helpers/app-styles.mjs";
import { readFile } from "node:fs/promises";
import { uiActionContract } from "../app/src/ui-contracts.js";
import { transliterationGuideSymbols, transliterationSymbolDescription } from "../app/src/language-tooltips.js";
import "./language-study-order.mjs";

const [index, styles, flow, strongReferenceControl, app, interlinearView, emptyState, dom, order] = await Promise.all([
  readFile(new URL("../app/index.html", import.meta.url), "utf8"),
  readAppStyles(),
  readFile(new URL("../app/src/original-language-study-flow.js", import.meta.url), "utf8"),
  readFile(new URL("../app/src/strong-reference-control.js", import.meta.url), "utf8"),
  readFile(new URL("../app/app.js", import.meta.url), "utf8"),
  readFile(new URL("../app/src/views/interlinear-translation-view.js", import.meta.url), "utf8"),
  readFile(new URL("../app/src/study-empty-state.js", import.meta.url), "utf8"),
  readFile(new URL("../app/src/dom.js", import.meta.url), "utf8"),
  readFile(new URL("../app/src/interlinear-order.js", import.meta.url), "utf8"),
]);


// #182: inline symbols and small tap targets use the same one-source definitions.
const symbolRows = transliterationGuideSymbols("šā·lōm ḥā’ ʿ š", "hebrew");
assert.deepEqual(symbolRows.map((item) => item.character), ["š", "ā", "·", "ō", "ḥ", "’", "ʿ"]);
assert.match(symbolRows.find((item) => item.character === "·").description, /do not pronounce/u);
assert.match(symbolRows.find((item) => item.character === "š").description, /ship/u);
assert.match(symbolRows.find((item) => item.character === "ʿ").description, /ayin/iu);
assert.deepEqual(transliterationGuideSymbols("simple", "greek"), []);
assert.match(transliterationGuideSymbols("šō", "greek")[0].description, /not verified for this Greek form/u);
assert.match(transliterationSymbolDescription("‘", "", "hebrew"), /ayin/iu);
assert.equal(transliterationSymbolDescription("?", "", "hebrew"), "");
assert.deepEqual(transliterationGuideSymbols("rō·‘î", "hebrew").map(row => row.character), ["ō", "·", "‘", "î"]);
assert.deepEqual(transliterationGuideSymbols("archē", "greek").map(row => row.character), ["ē"]);
assert.deepEqual(transliterationGuideSymbols("ra'ah", "hebrew"), [], "ASCII apostrophes are not silently treated as a verified Hebrew convention");

const languageAction = uiActionContract("language-study");
const languageControl = index.match(/<button id="showInterlinear"[\s\S]*?<\/button>/)?.[0] || "";
assert(
  languageControl.includes(`data-ui-action="${languageAction.id}"`) &&
    languageControl.includes(`title="${languageAction.tip}"`) &&
    languageControl.includes(`>${languageAction.label}<`),
  "The Language Study control must use its canonical action, visible name, and quick tip.",
);
assert(
  /original-language-study-flow\.js/.test(index),
  "The original-language study enhancement module must load after the app modules.",
);
assert(
  /INTERLINEAR_DETAIL_TITLE = "Language Study"/.test(flow) &&
    !/setDetail(?:Message)?\(\s*"Interlinear"/.test(interlinearView) &&
    /setDetail(?:Message)?\(\s*"Language Study"/.test(interlinearView) &&
    !/No interlinear data found/.test(interlinearView) &&
    /No Language Study data found/.test(interlinearView) &&
    !/Interlinear (?:words|data is not available)/.test(app) &&
    /"Language Study"/.test(app) &&
    /"Language Study data is not available for this chapter\."/u.test(app) &&
    /interlinear:\s*{[\s\S]*?title:\s*"Language Study"[\s\S]*?heading:\s*"Language Study data is not included/.test(emptyState) &&
    /currentDetailViewId === "language-study"/.test(dom) &&
    !/detailTitle\?\.textContent === "Language Study"/.test(dom),
  "Visible detail, picker, and unavailable text must use Language Study while pressed state follows the explicit displayed-view ID.",
);
assert(
  /createRelatedEntryControl/.test(flow) &&
    /language-study:open-strong/.test(flow) &&
    /createStrongReferenceControl/.test(flow) &&
    /pointerenter/.test(strongReferenceControl) && /focus/.test(strongReferenceControl) && /pointerdown/.test(strongReferenceControl) &&
    /\^\[HG\]/.test(strongReferenceControl),
  "Source-backed Hebrew and Greek Strong's relations must preview and navigate through app-controlled controls.",
);
assert(
  /\.interlinear-lazy-reader > \.verse-context-tabs\s*{[\s\S]*?position:\s*sticky;/.test(styles) &&
    /\.original-language-verse-reference\s*{[\s\S]*?position:\s*sticky;[\s\S]*?background:\s*var\(--panel-alt\);/.test(styles),
  "Context tabs and full verse references must remain sticky with opaque themed backgrounds.",
);
assert(
  /\.interlinear-token\.original-language-word-card\s*{[\s\S]*?width:\s*100%;/.test(styles) &&
    /\.original-language-word-summary,[\s\S]*?\.original-language-word-source\s*{[\s\S]*?width:\s*100%;/.test(styles) &&
    /\.original-language-word-origin\s*{[\s\S]*?width:\s*100%;/.test(styles),
  "Cards and their direct visual sections must fill the available grid track width.",
);
assert(
  /data-service\.js/.test(flow),
  "The study flow must version the original-language source data contract.",
);
assert(
  /function enhanceVerseSection\(section\)/.test(flow) &&
    /function decorateSourceList\(sourceList, tokenList\)/.test(flow) &&
    /Original Hebrew/.test(flow) &&
    /Original Greek/.test(flow) &&
    /Original.*source text unavailable/.test(flow) &&
    /Transliteration/.test(flow) &&
    !/Full source verse/.test(flow) &&
    /Word-by-word study/.test(order) &&
    /original-language-word-card/.test(flow),
  "The study flow must distinguish source script, unavailable states, transliteration, and word-level cards.",
);
assert(
  /function enhanceWordCard\(card\)/.test(flow) &&
    /original-language-word-summary/.test(flow) &&
    /original-language-word-source/.test(flow) &&
    /Word origin/.test(flow) &&
    /Related Hebrew entries/.test(flow) &&
    /Related Greek entries/.test(flow) &&
    /summary[\s\S]*source/.test(flow),
  "Word cards must place meaning before accurately labeled source/transliteration and lexical context.",
);
assert(
  /setTransliterationTextWithTooltips/.test(flow) &&
    /sourceLabel:\s*"Bundled interlinear transliteration"/.test(flow) &&
    /sourceLabel:\s*INTERLINEAR_ORDER_COPY.sourceLabel/.test(flow),
  "Card-order and per-word transliterations must retain accessible bundled-source annotation treatment.",
);
assert(
  /const originText = String\(entry\.word_origin/.test(flow) &&
    /Array\.isArray\(entry\.word_origin_refs\)/.test(flow) &&
    /if \(!originText && !related\.length\) return;/.test(flow),
  "Origin and related-entry sections must be omitted unless explicit lexicon fields supply them.",
);
assert(
  /MutationObserver\(queueStudyEnhancement\)/.test(flow) &&
    /\.interlinear-verse-section/.test(flow),
  "Lazy-loaded and restored interlinear verses must receive the study-card enhancement.",
);
assert(
  /\.original-language-verse-card\s*{[\s\S]*?display:\s*grid;/.test(styles) &&
    /\.original-language-word-grid\s*{[\s\S]*?grid-template-columns:\s*repeat\(auto-fit, minmax\(min\(100%, 280px\), 1fr\)\);/.test(styles),
  "Original-language verse and word cards must use responsive grid layouts.",
);
assert(
  /@media\s*\(max-width:\s*768px\)[\s\S]*?\.original-language-word-grid\s*{[\s\S]*?grid-template-columns:\s*1fr;/.test(styles),
  "Original-language word cards must collapse to one column on narrow screens.",
);
assert(
  !/function verseTransliteration/.test(flow) &&
    !/sourceList\.append\(row\)/.test(flow) &&
    /tokenList\.before\(row\)/.test(flow) &&
    /original-language-order-note/.test(flow) &&
    /sequenceOrder = "source-witness"/.test(flow) &&
    /word-by-word study in bundled interlinear order/.test(flow) &&
    /Transliteration \(card order\)/.test(order),
  "Unaligned transliteration must be labeled as card order outside the source-text card, with visible and accessible ordering guidance.",
);


assert(
  /createTransliterationSymbolHints/.test(flow) && !/createTransliterationGuide/.test(flow),
  "Language Study must use short inline symbol hints, not the retired guide dialog.",
);

/* #153 selected review candidate; do not overwrite subsequent #182 tests. */
const wideCss = await readFile(new URL("../app/styles-study.css", import.meta.url), "utf8");
const cardMarker = "/* #153: keep Reader beside Language Study.";
const cardRules = wideCss.split(cardMarker)[1]?.split(".original-language-study-picker {")[0] || "";
assert(
  wideCss.split(cardMarker).length === 2 &&
    cardRules.includes("@media (min-width: 769px)") &&
    cardRules.includes("@container study-workspace (min-width: 600px)") &&
    cardRules.includes("grid-template-columns: minmax(0, 1.08fr) minmax(0, 0.92fr)") &&
    cardRules.includes(".original-language-word-card > :not(.original-language-word-summary):not(.original-language-word-source)") &&
    cardRules.includes("grid-column: 1 / -1;") &&
    !cardRules.includes(".original-language-source-card") &&
    !cardRules.includes("display: none") &&
    !cardRules.includes("!important"),
  "Wide-only compact word cards preserve source witnesses and narrow Studio layout.",
);

console.log(JSON.stringify({ status: "ok", assertions: 28 }, null, 2));
