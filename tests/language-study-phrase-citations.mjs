import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { createTextSpanTarget, createVerseTarget, resolveTextSpanAnchor } from "../app/src/semantic-targets.js";
import { prepareReaderCitation } from "../app/src/reader-citation-session.js";
import { captureLanguageStudyPhraseSource, isLanguageStudyPhraseSourceCurrent, prepareLanguageStudyPhraseCitation } from "../app/src/language-study-phrase-citation.js";

const read = name => readFileSync(new URL("../" + name, import.meta.url), "utf8");
function fixture() {
  const verseBook = JSON.parse(read("app/data/verses/bsb/john.json"));
  const state = { navigationGeneration: 12, translationId: "bsb", bookId: "john", chapter: "10", verseBook,
    packageManifest: JSON.parse(read("app/data/package-manifest.json")) };
  const text = verseBook.chapters[10][27];
  const target = createTextSpanTarget(createVerseTarget("john:10:27", "bsb"), { char_start: 0, char_end: 8, text_snapshot: text.slice(0, 8) });
  return { state, target, text };
}
export function runLanguageStudyPhraseCitationTests() {
  const results = [];
  const check = (name, run) => { try { run(); results.push(name); } catch (error) { error.message = name + ": " + error.message; throw error; } };
  check("eligible English phrase remains identical to the existing verified Reader capture", () => {
    const { state, target } = fixture(), source = captureLanguageStudyPhraseSource(state, target, 27);
    const selection = prepareLanguageStudyPhraseCitation(source);
    assert.equal(selection.status, "available"); assert.deepEqual(selection.target, target);
    const capture = prepareReaderCitation({ ...selection, verseBook: state.verseBook, packageManifest: state.packageManifest });
    assert.equal(capture.status, "available"); assert.deepEqual(capture.input.target, target);
    assert.equal(capture.input.quoted_snapshot, target.anchor.text_snapshot);
    assert.equal(capture.input.source_edition.source_id, "translation-bsb");
    assert.equal(capture.input.source_edition.version, state.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256);
  });
  for (const [name, change] of [
    ["forged target ID", target => { target.target_id = "forged"; }],
    ["wrong raw edition", target => { target.edition_id = "kjv"; }],
    ["unknown field", target => { target.extraAuthority = "preserve rejection"; }],
    ["wrong translation", target => { target.translation_id = "kjv"; }],
    ["wrong verse", target => { target.reference.verse_start = target.reference.verse_end = 28; }],
    ["source token", target => { target.target_type = "source_token"; }],
    ["source span", target => { target.target_type = "source_token_span"; }],
  ]) check(name + " cannot be normalized into citation authority", () => {
    const { state, target } = fixture(); change(target);
    assert.equal(prepareLanguageStudyPhraseCitation(captureLanguageStudyPhraseSource(state, target, 27)).status, "unavailable");
  });
  check("a uniquely relocated display phrase is not a current exact citation", () => {
    const { state, target, text } = fixture(); state.verseBook.chapters[10][27] = "Prefix " + text;
    assert.equal(resolveTextSpanAnchor(target, state.verseBook.chapters[10][27]).status, "relocated");
    assert.equal(prepareLanguageStudyPhraseCitation(captureLanguageStudyPhraseSource(state, target, 27)).status, "unavailable");
  });
  check("pre-await target clone retains malformed identity and does not follow caller mutation", () => {
    const { state, target } = fixture(), source = captureLanguageStudyPhraseSource(state, target, 27);
    target.anchor.text_snapshot = "changed"; target.edition_id = "kjv";
    assert.equal(prepareLanguageStudyPhraseCitation(source).status, "available");
    assert.notEqual(source.target.anchor.text_snapshot, target.anchor.text_snapshot);
  });
  for (const [name, change] of [
    ["same-chapter or ABA navigation", state => { state.navigationGeneration += 2; }],
    ["translation", state => { state.translationId = "kjv"; }],
    ["book", state => { state.bookId = "psalms"; }],
    ["chapter", state => { state.chapter = "11"; }],
    ["replacement source object", state => { state.verseBook = structuredClone(state.verseBook); }],
    ["replacement manifest", state => { state.packageManifest = structuredClone(state.packageManifest); }],
    ["same-object verse bytes outside the quote", state => { state.verseBook.chapters[10][27] += " Changed."; }],
    ["same-object book identity", state => { state.verseBook.book.id = "psalms"; }],
    ["same-object translation identity", state => { state.verseBook.translation.id = "kjv"; }],
    ["same-object revision", state => { state.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256 = "sha256:" + "1".repeat(64); }],
    ["same-object paths", state => { state.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").paths.push("changed"); }],
    ["duplicate matching pack", state => { state.packageManifest.feature_packs.push(structuredClone(state.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb"))); }],
  ]) check(name + " invalidates the captured source", () => {
    const { state, target } = fixture(), source = captureLanguageStudyPhraseSource(state, target, 27);
    assert(isLanguageStudyPhraseSourceCurrent(source, state)); change(state);
    assert(!isLanguageStudyPhraseSourceCurrent(source, state));
  });
  check("completed Study history reuse is independent of pending detail intent", () => {
    const { state, target } = fixture(), source = captureLanguageStudyPhraseSource(state, target, 27);
    state.detailIntent = 999;
    assert(isLanguageStudyPhraseSourceCurrent(source, state));
  });
  check("missing pack authority remains unavailable through the shared verifier", () => {
    const { state, target } = fixture(); state.packageManifest = {};
    const selection = prepareLanguageStudyPhraseCitation(captureLanguageStudyPhraseSource(state, target, 27));
    assert.equal(selection.status, "available", "Source eligibility is not itself verified revision authority");
    assert.equal(prepareReaderCitation({ ...selection, verseBook: state.verseBook, packageManifest: state.packageManifest }).status, "unavailable");
  });
  check("source guard has no Lab session, storage, network or source-token verification dependency", () => {
    const source = read("app/src/language-study-phrase-citation.js");
    assert.doesNotMatch(source, /from ["'][^"']*(?:reader-citation|theory)|localStorage|indexedDB|fetch\(/);
  });
  return { status: "PASS", total: results.length, results };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(runLanguageStudyPhraseCitationTests(), null, 2));
