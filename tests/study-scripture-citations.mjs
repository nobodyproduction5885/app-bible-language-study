import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { preparePassageCitation, prepareReaderCitation, createReaderCitationSession } from "../app/src/reader-citation-session.js";
import { createVerseTarget, createVerseRangeTarget } from "../app/src/semantic-targets.js";
import { extractScriptureReferences } from "../app/src/references.js";
import { mappedStrongOccurrenceVerse, occurrencesForStrongCodes } from "../app/src/concept-search.js";

const read = path => readFileSync(new URL("../" + path, import.meta.url), "utf8");
const john = JSON.parse(read("app/data/verses/bsb/john.json"));
const kjv = JSON.parse(read("app/data/verses/kjv/john.json"));
const manifest = JSON.parse(read("app/data/package-manifest.json"));
const input = (start = 27, end = start, book = john) => ({
  translationId: book.translation.id, reference: { book_id: "john", chapter: 10, verse_start: start, verse_end: end },
  verseBook: book, packageManifest: manifest,
  verses: Array.from({ length: end - start + 1 }, (_, index) => ({ verse: start + index, text: book.chapters[10][start + index] })),
});
export function runStudyScriptureCitationTests() {
  const results = [];
  const check = (name, fn) => { try { fn(); results.push(name); } catch (error) { error.message = name + ": " + error.message; throw error; } };
  check("whole verse is identical to accepted Reader capture", () => {
    const capture = preparePassageCitation(input());
    assert.equal(capture.status, "available");
    assert.deepEqual(capture, prepareReaderCitation({ target: createVerseTarget("john:10:27", "bsb"),
      quote: john.chapters[10][27], verseBook: john, packageManifest: manifest }));
  });
  check("same-chapter ranges retain every exact verse with newline separators", () => {
    const capture = preparePassageCitation(input(27, 29));
    assert.equal(capture.status, "available");
    assert.deepEqual(capture.input.target, createVerseRangeTarget("john:10:27", 29, "bsb"));
    assert.equal(capture.input.quoted_snapshot, [27, 28, 29].map(verse => john.chapters[10][verse]).join("\n"));
    assert.equal(capture.input.evidence_group_scope.reference.verse_start, 22);
    assert.equal(capture.input.evidence_group_scope.reference.verse_end, 30);
  });
  check("parallel row owns translation, edition and actual feature-pack revision", () => {
    const capture = preparePassageCitation(input(27, 27, kjv));
    assert.equal(capture.status, "available");
    assert.deepEqual(capture.input.source_edition, { translation_id: "kjv", edition_id: "kjv", source_id: "translation-kjv",
      version: manifest.feature_packs.find(pack => pack.id === "translation-kjv").sha256 });
    assert.equal(capture.input.quoted_snapshot, kjv.chapters[10][27]); assert.equal(capture.bundle, null);
  });
  for (const [name, change] of [
    ["cross-chapter", value => { value.reference.chapter_end = 11; }],
    ["reversed range", value => { value.reference.verse_end = 26; }],
    ["fractional verse", value => { value.reference.verse_start = 27.5; }],
    ["coerced boolean verse", value => { value.reference.verse_start = true; }],
    ["missing chapter", value => { delete value.reference.chapter; }],
    ["unknown book", value => { value.reference.book_id = "unknown"; }],
    ["missing translation", value => { delete value.translationId; }],
    ["wrong book identity", value => { value.verseBook.book.id = "matthew"; }],
    ["wrong translation identity", value => { value.translationId = "kjv"; }],
    ["preview quote", value => { value.verses[0].text = "A preview snippet"; }],
    ["changed punctuation", value => { value.verses[0].text += "."; }],
    ["partial range", value => { value.reference.verse_end = 29; }],
    ["missing packaged text", value => { delete value.verseBook.chapters[10][27]; }],
    ["wrong displayed verse", value => { value.verses[0].verse = 28; }],
    ["noncanonical displayed ordinal", value => { value.verses[0].verse = "27.0"; }],
    ["wrong displayed chapter", value => { value.verses[0].chapter = 11; }],
    ["no source revision", value => { value.packageManifest = {}; }],
    ["malformed source registry", value => { value.packageManifest.feature_packs = {}; }],
    ["malformed source paths", value => { value.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").paths = "data/verses/bsb"; }],
    ["edition revision substituted for source", value => { value.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").sha256 = "edition-v1"; }],
    ["wrong pack path", value => { value.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb").paths = ["data/verses/kjv"]; }],
    ["ambiguous source pack", value => { value.packageManifest.feature_packs.push(value.packageManifest.feature_packs.find(pack => pack.id === "translation-bsb")); }],
  ]) check(name + " fails without citation mutation", () => {
    const value = structuredClone(input()); change(value);
    const capture = preparePassageCitation(value); assert.equal(capture.status, "unavailable"); assert(capture.reason);
    const session = createReaderCitationSession("lab"), before = session.getSnapshot();
    assert.throws(() => session.add(capture, before.working.theories[0].id), /unavailable/); assert.deepEqual(session.getSnapshot(), before);
  });
  check("reviewed context is incomplete outside the whole accepted BSB boundary", () => {
    for (const value of [input(21), input(21, 27), input(29, 31), input(27, 29, kjv)]) {
      const capture = preparePassageCitation(value); assert.equal(capture.status, "available"); assert.equal(capture.bundle, null);
      const session = createReaderCitationSession("lab"); session.add(capture, session.getSnapshot().working.theories[0].id);
      assert.equal(session.getSnapshot().working.citations[0].context.status, "incomplete");
    }
    const value = structuredClone(input()); delete value.verseBook.chapters[10][22];
    assert.equal(preparePassageCitation(value).bundle, null);
  });
  check("one session preserves ordinary Supports, collector role, duplicate, Change and Undo", () => {
    const session = createReaderCitationSession("lab"), theory = session.getSnapshot().working.theories[1].id;
    session.collect(theory); session.role("challenges");
    const capture = preparePassageCitation(input(27, 29));
    const saved = session.add(capture); const first = session.getSnapshot().working.citations[0];
    assert.equal(first.theory_id, theory); assert.equal(first.role, "challenges");
    assert.equal(session.add(capture).outcome, "duplicate_citation");
    session.change(saved.result_id, "contextualizes"); session.undo();
    assert.deepEqual(session.getSnapshot().working.citations[0], first);
    assert.equal(session.getSnapshot().working.active_role, "challenges");
    session.done(); const ordinary = session.add(preparePassageCitation(input(27, 27, kjv)), theory);
    assert.equal(session.getSnapshot().working.citations.find(item => item.id === ordinary.result_id).role, "supports");
    session.undo(); assert.equal(session.getSnapshot().working.citations.length, 1);
  });
  check("mapped Strong's occurrence cites its full packaged verse, not lexical rendering", () => {
    const wordMap = JSON.parse(read("app/data/analysis/word-map/bsb/john.json"));
    const row = wordMap.chapters["10"]["22"][0];
    const strongCode = row[4];
    const item = occurrencesForStrongCodes(wordMap, john, [strongCode], "bsb")
      .find(value => Number(value.location.chapter) === 10 && Number(value.location.verse_start) === 22);
    assert(item, "Expected one source-mapped packaged John 10:22 occurrence");
    const mapped = mappedStrongOccurrenceVerse(item, strongCode, "bsb");
    assert(mapped);
    const capture = preparePassageCitation({ ...mapped, verseBook: john, packageManifest: manifest });
    assert.equal(capture.status, "available");
    assert.deepEqual(capture.input.target, createVerseTarget("john:10:22", "bsb"));
    assert.equal(capture.input.quoted_snapshot, john.chapters[10][22]);
    assert.equal(capture.input.source_edition.version, manifest.feature_packs.find(p => p.id === "translation-bsb").sha256);
    assert.notEqual(item.rendering, john.chapters[10][22]);
    assert.equal(preparePassageCitation({
      ...mapped, verses: [{ verse: 22, text: item.rendering }], verseBook: john, packageManifest: manifest,
    }).status, "unavailable", "A lexical rendering cannot become a Scripture quotation.");
    for (const changed of [
      { ...item, strong_code: "G99999" },
      { ...item, target: { ...item.target, translation_id: "kjv" } },
      { ...item, target: { ...item.target, token: { ...item.target.token, strong_code: "G99999" } } },
      { ...item, target: { ...item.target, reference: { ...item.target.reference, verse_start: 23 } } },
      { ...item, provenance: { authority: "lexical_snippet" } },
      { ...item, text: "" },
      { ...item, location: { ...item.location, verse_start: 27 } },
    ]) {
      assert.equal(mappedStrongOccurrenceVerse(changed, strongCode, "bsb"), null,
        "An altered lexical identity, locator, source, or absent Scripture cannot enable Cite.");
    }
  });
  check("Strong's occurrence List is Lab-only, async-cancelled, and reuses one citation surface", () => {
    const view = read("app/src/views/search-view.js");
    assert.match(view, /ctx.readerCitationUI && occurrenceRows.length/);
    assert.match(view, /mappedStrongOccurrenceVerse\(item, group.strong_code, translationId\)/);
    assert.match(view, /ctx.readerCitationUI.passageAction\(/);
    assert.match(view, /surface: "strong-occurrences", isCurrent:/);
    assert.match(view, /lifetime.isPendingCurrent\(\)/);
    assert.match(view, /details.addEventListener\("detail:restore", cancelPending\)/);
    assert.match(view, /if \(!isCurrent\(\)\)/);
    assert.doesNotMatch(view, /createReaderCitationSession|localStorage|indexedDB|quoted_snapshot:|source_edition:/);
  });
  check("mapped Strong's occurrence text and controls participate in the shared clipped geometry gate", () => {
    const geometry = read("app/tools/citation-feedback-geometry.mjs");
    assert.match(geometry, /\.search-result, \.concept-lemma-occurrence, \.reference-passage/);
    assert.match(geometry, /\.concept-lemma-occurrence button, \.concept-lemma-occurrences summary/);
    assert.match(geometry, /assert\(result\.visibleTextBoxes > 0/);
    assert.match(geometry, /assert\.deepEqual\(result\.overlaps, \[\]/);
    assert.match(geometry, /control\.width >= 44 && control\.height >= 44/);
  });
  check("entry points use one Lab UI and exclude unsupported lexical and commentary result lanes", () => {
    const ui = read("app/src/reader-citation-ui.js"), search = read("app/src/views/search-view.js");
    assert.equal((ui.match(/await createPersistentReaderCitationSession\(/g) || []).length, 1);
    assert.match(search, /collection === "verses" && result.kind === "verse" && ctx.readerCitationUI/);
    for (const file of ["app/src/views/reference-view.js", "app/src/views/search-view.js", "app/src/views/scripture-citation-surface.js"]) {
      assert.doesNotMatch(read(file), /theoryWorkingSet|createReaderCitationSession|localStorage|indexedDB/);
    }
    assert.match(ui, /if \(!pendingIsCurrent\(\)\) return;/);
  });
  const books = JSON.parse(read("app/data/manifest.json")).books;
  check("Commentary reference discovery is explicit, canonical and deduplicated", () => {
    const entries = extractScriptureReferences("An interpretive statement. See John 10:27–29; John 10:27–29; John 10:21.", books);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries[0].reference, { book_id: "john", chapter: 10, verse_start: 27, chapter_end: 10, verse_end: 29 });
    assert.equal(entries[0].unsupported, false);
    assert.deepEqual(extractScriptureReferences("Sheep hear the voice; verses 27–29; compare 10:27.", books), []);
    assert.deepEqual(extractScriptureReferences("See John 10:27.", []), []);
  });
  check("Commentary shorthand, malformed ranges and cross-chapter bounds are not shortened", () => {
    for (const text of ["John 10:27, 29", "John 10:27;29", "John 10:27; 29", "John 10:27-", "John 10:27:29"]) {
      const entries = extractScriptureReferences(text, books);
      assert.equal(entries.length, 1); assert.equal(entries[0].unsupported, true);
    }
    const [entry] = extractScriptureReferences("John 10:27–11:2", books);
    assert.equal(entry.reference.chapter_end, 11);
    assert.equal(preparePassageCitation({ ...input(), reference: entry.reference }).status, "unavailable");
  });
  check("Cross References preview requires a complete selected-edition passage", () => {
    const view = read("app/src/views/reference-view.js");
    assert.match(view, /resolveCrossReferencePassage\(translationId, item\)/);
    assert.match(view, /passage\?\.status !== "available"/);
    assert.doesNotMatch(view, /resolvePassageText\(translationId, item\)/);
    assert.doesNotMatch(view, /body\.textContent = item\.text/);
    assert.match(view, /Additional verse labels not yet mapped/);
  });
  check("Commentary locators resolve packaged Scripture, not an author's wording", () => {
    const [entry] = extractScriptureReferences("See John 10:27–29.", books);
    const value = { ...input(27, 29), reference: entry.reference };
    const capture = preparePassageCitation(value);
    assert.equal(capture.status, "available");
    assert.equal(capture.input.quoted_snapshot, [27, 28, 29].map(verse => john.chapters[10][verse]).join("\n"));
    value.verses[0].text = "Commentary's interpretation of the passage";
    assert.equal(preparePassageCitation(value).status, "unavailable");
  });
  check("Commentary remains a Lab-only consumer of existing source and citation authorities", () => {
    const view = read("app/src/views/commentary-scripture-view.js");
    assert.match(view, /if \(!ctx.readerCitationUI \|\| !article.isConnected\) return;/);
    assert.match(view, /extractScriptureReferences\(body.innerText \|\| body.textContent/);
    assert.match(view, /await resolveScripturePassage\(translationId, entry.reference\)/);
    assert.match(view, /ctx.readerCitationUI.passageAction\(/);
    assert.match(view, /verses: result.verses, verseBook: book, surface: "commentary"/);
    assert.doesNotMatch(view, /quoted_snapshot:|source_edition:|theoryWorkingSet|createReaderCitationSession|localStorage|indexedDB|\.innerHTML\s*=/);
  });
  check("Commentary loading latches Reader identity before source awaits", () => {
    const view = read("app/src/views/commentary-outline-view.js");
    assert.match(view, /const \{ navigationGeneration, translationId, bookId, chapter \} = ctx.state/);
    assert.match(view, /await loadCommentaryAggregate\(bookId\)/);
    assert.match(view, /aggregate\?\.chapters\?\.\[chapter\]/);
    assert.match(view, /await resolveCommentaryEntry\(entry, bookId, chapter\)/);
    assert((view.match(/if \(!current\(\)\) return;/g) || []).length >= 2);
    assert.match(view, /if \(bookId === ctx.state.bookId\) ctx.state.commentary = aggregate/);
    assert.match(view, /setSanitizedCommentaryHtml\(body, resolved.commentary_html/);
  });
  check("Commentary disclosures cancel pending work and retain the shared containment check", () => {
    const view = read("app/src/views/commentary-scripture-view.js");
    assert.match(view, /ticket === generation && details.open && surface.isCurrent\(\) && lifetime.isPendingCurrent\(\)/);
    assert.match(view, /details.addEventListener\("detail:restore"/);
    assert.match(view, /else cancelPending\(\)/);
    assert.match(view, /footnote-scripture-entry footnote-scripture-expanded/);
    assert.match(read("app/tools/citation-feedback-geometry.mjs"), /\.commentary-scripture \.footnote-scripture-passage/);
  });
  check("Commentary body loading has an explicit history-safe retry boundary", () => {
    const view = read("app/src/views/commentary-outline-view.js");
    assert.match(view, /loading.dataset.detailRestore = "commentary-loading"/);
    assert.match(view, /loading.addEventListener\("detail:restore"/);
    assert.match(view, /loading.dataset.status === "loading"/);
    assert.match(view, /!cancelled && isDetailIntentCurrent\(detailIntent\) && sameReader\(\)/);
    assert.match(view, /if \(!sameReader\(\)\) \{ stopLoading/);
    assert.match(view, /detailIntent: currentDetailIntent\(\)/);
    assert.match(view, /detailIntent, history: "replace", forceHistory: false/);
    assert.match(view, /loading.removeAttribute\("aria-busy"\)/);
    assert.doesNotMatch(view, /localStorage|indexedDB|session\.add\(|session\.undo\(/);
  });
  for (const [name, args, diagnostic] of [
    ["unknown", ["--scenario=not-a-citation-scenario"], /Unknown or empty --scenario/],
    ["empty", ["--scenario="], /Unknown or empty --scenario/],
    ["multiple", ["--scenario=desktop-light", "--scenario=narrow-dark"], /Choose only one --scenario/],
  ]) check("Study browser runner rejects " + name + " selection before launching Edge", () => {
    const result = spawnSync(process.execPath, [fileURLToPath(new URL("../app/scripts/study-scripture-citation-interaction-test.mjs", import.meta.url)), ...args], {
      cwd: fileURLToPath(new URL("../", import.meta.url)), encoding: "utf8", timeout: 10000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1);
    assert.match(result.stderr, diagnostic);
    assert.doesNotMatch(result.stdout, /"status":\s*"PASS"/);
  });
  return { passed: results.length, failed: 0 };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) console.log(JSON.stringify(runStudyScriptureCitationTests(), null, 2));
