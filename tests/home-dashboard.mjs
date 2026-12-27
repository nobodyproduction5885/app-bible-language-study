import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { homeExploreRoute, homeReadingContext, homeStudySnapshot } from "../app/src/home-model.js";
import { createSourceTokenTarget, createVerseTarget } from "../app/src/semantic-targets.js";
import { createMemoryUserStorageAdapter } from "../app/src/platform/browser-user-storage.js";
import { initStores, setTagAssertion, setTokenRendering, applySpeechAttributionRange, createUserDataExport, importUserData } from "../app/src/stores.js";
import { cssRules, loadedStyles } from "../app/tools/stylesheet-ownership.mjs";
import { styleHygiene } from "../app/tools/ui-hygiene.mjs";

const manifest = JSON.parse(await readFile(new URL("../app/data/manifest.json", import.meta.url)));
const state = { translationId: "bsb" };
await initStores(state, createMemoryUserStorageAdapter());
assert.deepEqual(homeStudySnapshot(state), { marks: 0, favorites: 0, interpretations: 0, speech: 0 });
const verse = createVerseTarget("john:1:1", "bsb");
const token = createSourceTokenTarget("john:1:1", { token_index: 2, original: "λόγος", strong_code: "G3056" }, "bsb");
setTagAssertion(state, verse, "favorite", true);
setTagAssertion(state, verse, "inquiry", true);
setTagAssertion(state, createVerseTarget("john:1:1", "kjv"), "favorite", true);
setTokenRendering(state, token, "my saved wording");
setTokenRendering(state, createSourceTokenTarget("john:1:1", { token_index: 2 }, "kjv"), "my other wording");
applySpeechAttributionRange(state, "john:1:1", { start: 0, end: 5, text: "In th" }, "pink");
// Opaque recovery and mirrored/legacy indexes must neither count nor change.
state.workspaceStore.token_renderings["john:1:1"]["@preserved:unknown"] = { rendering: "Unidentified", unknown: [1, 2] };
state.workspaceStore.red_letter_ranges["john:1:1"].push({ start: 0, end: 9, text: "Unmapped" }, { translation_id: "bsb", start: 1, end: 5, text: "test", classification: "future" });
const before = JSON.stringify(state);
assert.deepEqual(homeStudySnapshot(state), { marks: 3, favorites: 2, interpretations: 2, speech: 1 });
assert.equal(JSON.stringify(state), before, "Summarizing must never normalize or mutate stored records");
setTagAssertion(state, verse, "favorite", false);
assert.equal(homeStudySnapshot(state).favorites, 1, "Cleared marks stop counting without erasing history");
const backup = createUserDataExport(state);
importUserData(state, backup, "merge");
assert.deepEqual(homeStudySnapshot(state), { marks: 2, favorites: 1, interpretations: 2, speech: 1 }, "Merge does not double count mirrored assertions or exact targets");
importUserData(state, { ...backup, stores: { ...backup.stores, tags: {}, workspace: {}, assertions: {} } }, "replace");
assert.deepEqual(homeStudySnapshot(state), { marks: 0, favorites: 0, interpretations: 0, speech: 0 }, "Replacement is reflected without a cached counter store");
importUserData(state, backup, "replace");
assert.equal(homeStudySnapshot(state).interpretations, 2, "Recovery is reflected from restored canonical records");

const route = { translationId: "bsb", bookId: "john", chapter: "1", verse: "1" };
const loaded = { ...route, verseBook: { chapters: { "1": { "1": "In the beginning", "2": "Second verse" } } } };
assert.deepEqual(homeReadingContext(manifest, route, loaded), { translation: "Berean Study Bible", reference: "John 1:1", excerpt: "In the beginning" });
assert.equal(homeReadingContext(manifest, { ...route, readerContext: { verse: "2" } }, loaded).reference, "John 1:2");
assert.equal(homeReadingContext(manifest, { ...route, verse: "999" }, loaded).reference, "John 1");
assert.equal(homeReadingContext(manifest, { ...route, translationId: "kjv" }, loaded).excerpt, "", "Never borrow an excerpt from a different translation");
assert.equal(homeReadingContext(manifest, { ...route, bookId: "psalms" }, loaded).excerpt, "", "Never borrow an excerpt from another book");
assert.equal(homeReadingContext(manifest, route).excerpt, "", "Cold Home needs no corpus read");
assert.equal(homeReadingContext(manifest, { ...route, translationId: "unknown" }), null);
for (let day = 0; day < 3; day++) {
  const explore = homeExploreRoute(manifest, day);
  assert.deepEqual(homeExploreRoute(manifest, day), explore);
  const book = JSON.parse(await readFile(new URL(`../app/data/verses/${explore.translationId}/${explore.bookId}.json`, import.meta.url)));
  assert.equal(typeof book.chapters[explore.chapter][explore.verse], "string", "Every seed resolves to actual bundled Scripture");
}
assert.equal(homeExploreRoute({ books: [], translations: [] }), null);
const styles = (await loadedStyles()).find(sheet => sheet.name === "styles.css");
const homeCss = cssRules(styles.source).filter(rule => rule.selectors.some(selector => selector.startsWith(".home-")))
  .map(rule => `${rule.selector} {${rule.body}}`).join("\n");
assert.deepEqual(styleHygiene([{ name: "styles.css:Home", source: homeCss }]), [], "Home owning styles pass hygiene");
console.log("PASS Home canonical counts, edit/import/recovery, exact reading context, bundled seeds and owning CSS hygiene");
