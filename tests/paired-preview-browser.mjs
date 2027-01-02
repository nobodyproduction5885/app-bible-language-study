// Original, invented Garden text and tags. No Biblical source or external edition is read.
import assert from "node:assert/strict";
import { chromium } from "playwright-core";
import { startStaticAppServer } from "../app/tools/serve-app.mjs";
import { documents } from "./helpers/preview-edition.mjs";

// The note validator requires a canonical book ID even for this made-up passage.
const book = { id: "john", name: "Garden", number: 1, testament: "new", chapters: 1 };
const translations = ["bsb", "kjv"].map(id => ({ id, code: id.toUpperCase(), name: "Sample " + id }));
const editionFiles = new Map();
function add(path, data) {
  editionFiles.set("/data/" + path + ".json", Buffer.from(JSON.stringify(data)));
}
for (const key of ["package-manifest", "distribution-manifest"]) add(key, documents["./data/" + key + ".json"]);
add("manifest", {
  books: [book], translations, comparison: ["bsb", "kjv"], original_language_sources: [],
  interlinear_format: "berean-v1", dictionary_format: "strongs-berean-v1", blank_references: [],
  optional_datasets: {
    strongs: false, footnotes: false, presentation: false, outlines: false, crossrefs: false,
    interlinear: true, lexicon: true, language_metadata: false, word_map: false,
    commentaries: false, character_profiles: false, study_sets: false,
  },
});
for (const translation of translations) {
  const phrase = translation.id === "bsb" ? "dawn" : "first light";
  add("verses/" + translation.id + "/john", {
    book, translation, chapters: { 1: { 1: "At " + phrase + "." } },
    word_links: { 1: { 1: [[3, 3 + phrase.length, "G1", 1]] } },
  });
}
const sample = [1, "Α", "a", "N", "G1", 1, "dawn", "sample", "Greek", "Sample noun"];
add("interlinear/books/john", { book, format: "berean-v1", chapters: { 1: { 1: [sample] } } });
add("kjv/dictionary-forms", { G1: ["Α", "a", "Greek"] });
add("lexicon/greek/0000", { entries: {
  G1: {
    strong_code: "G1", language: "greek", original_word: "Α", transliteration: "a",
    pronunciation: "", derivation: "Fictional origin", short_definition: "Fictional garden entry", kjv: "first light",
    occurrences: 1, uses: [[1, 1, 1, ["Α"]]], kjv_occurrences: 1, kjv_uses: [[1, 1, 1, 1]],
  },
  G2: { strong_code: "G2", original_word: "Β" },
} });

const { server, url } = await startStaticAppServer({ port: 0, editionFiles });
let browser;
try {
  browser = await chromium.launch({ channel: "msedge" });
  const page = await browser.newPage({ serviceWorkers: "block", viewport: { width: 1280, height: 820 } });
  const errors = [];
  page.on("pageerror", error => errors.push(error.message));
  page.on("response", response => {
    if (!response.ok()) errors.push([response.status(), response.url()]);
  });
  await page.route("**/*", route => {
    if (route.request().url().startsWith(url + "/")) return route.continue();
    errors.push("Unexpected external request");
    return route.abort();
  });
  page.setDefaultTimeout(6000);
  const el = selector => page.locator(selector);
  const word = tid => el('.verse-row .sc-word[data-translation="' + tid + '"]');
  try {
    await page.goto(url + "/#/read/bsb/john/1");
    await word("bsb").hover();
    await el(".ws-definition").filter({ hasText: "Fictional garden entry" }).waitFor();
    assert.match(await el("#detailModeStatus").innerText(), /Following/);
    await word("bsb").click();
    assert.equal(await el(".sc-comparison .sc-match").innerText(), "first light");
    await el(".sc-close").click();
    assert.match(await el("#detailModeStatus").innerText(), /Locked/);
    assert.equal(await el(".verse-row .sc-match").innerText(), "first light");
    await word("kjv").click();
    assert.equal(await el(".sc-comparison .sc-match").innerText(), "dawn");
    assert.equal(await el(".sc-version[aria-pressed=true]").innerText(), "KJV");
    await el(".sc-close").click();
    await el(".ws-summary").filter({ hasText: "Sample noun" }).waitFor();
    assert.match(await el(".ws-summary").innerText(), /Fictional origin/);
    await el(".ws-cite").click();
    await el(".passage-writeup-status").filter({ hasText: "verified in KJV" }).waitFor();
    assert.match(await el('.passage-writeup-form textarea[name="body"]').inputValue(), /first light.*KJV Garden 1:1.*G1/);
  } finally {
    assert.deepEqual(errors, []);
  }
  console.log("Fictional paired reading, word summary, highlights and citation passed.");
} finally {
  await browser?.close();
  server.close();
}
