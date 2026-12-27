import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { inspectInterlinearBook, auditLanguageStudyCitationSources } from "../tools/audit-language-study-citation-sources.mjs";
import { prepareReaderCitation, createReaderCitationSession } from "../app/src/reader-citation-session.js";
import { createSourceTokenTarget, createSourceTokenSpanTarget } from "../app/src/semantic-targets.js";
import { resolveInterlinearVerseTokens } from "../app/src/strongs.js";

// Invented metadata/text, not a biblical quotation or a reviewed alignment.
const row = (index = 1, original = "alpha", language = "greek") =>
  [index, original, original, "", "G1", 1, "First", "synthetic gloss", language];
const book = rows => ({ book: { id: "john" }, chapters: { 1: { 1: rows } } });

export function runLanguageStudyCitationSourceTests() {
  let passed = 0;
  function test(name, run) {
    try { run(); passed += 1; }
    catch (error) { throw new Error(name + ": " + error.message, { cause: error }); }
  }
  test("audit preserves inputs and distinguishes stored strings from source script", () => {
    const input = book([row(1), row(2, "α"), row(3, "א", "aramaic"), row(4, "αא")]);
    const before = JSON.stringify(input);
    const report = inspectInterlinearBook(input, "john");
    assert.equal(JSON.stringify(input), before);
    assert.equal(report.counts.rows, 4);
    assert.equal(report.counts.original_with_greek_letters, 2);
    assert.equal(report.counts.original_with_hebrew_letters, 2);
    assert.equal(report.counts.original_with_neither_script, 1);
    assert.equal(report.counts.original_equals_transliteration, 4);
    assert.equal(report.declared_languages.aramaic, 1); // No H/G or script-based reclassification.
  });
  test("duplicate indexes are measured within groups, never across groups", () => {
    const input = book([row(1), row(1)]);
    input.chapters[1][2] = [row(1)];
    const report = inspectInterlinearBook(input, "john");
    assert.equal(report.counts.groups, 2);
    assert.equal(report.counts.duplicate_token_indexes, 1);
  });
  test("unknown tuple layouts and unsafe indexes are not normalized away", () => {
    const report = inspectInterlinearBook(book([row("1"), row(Number.MAX_SAFE_INTEGER + 1), [...row(3), { witness_id: "invented" }], null]), "john");
    assert.equal(report.counts.rows, 4);
    assert.equal(report.counts.invalid_token_indexes, 2);
    assert.equal(report.counts.unrecognized_rows, 2);
  });
  test("empty, nonstring and unknown-language records remain visible diagnostics", () => {
    const report = inspectInterlinearBook(book([row(1, ""), row(2, null), row(3, "plain", "unknown")]), "john");
    assert.equal(report.counts.empty_original_fields, 1);
    assert.equal(report.counts.nonstring_original_fields, 1);
    assert.equal(report.declared_languages.other_or_missing, 1);
  });
  test("foreign book identity and unsupported group coordinates fail closed", () => {
    assert.throws(() => inspectInterlinearBook(book([]), "jude"), /identity mismatch/);
    assert.throws(() => inspectInterlinearBook({ book: { id: "john" }, chapters: { 0: {} } }, "john"), /unsupported chapter/);
    assert.throws(() => inspectInterlinearBook({ book: { id: "john" }, chapters: { 1: { 1: {} } } }, "john"), /unsupported group/);
  });
  test("display-only neighboring-token verse inference cannot authorize a citation", () => {
    const first = row(1), inferred = row(2, "unmapped"), last = row(3, "last");
    inferred[6] = ""; last[6] = "Second";
    const toStrong = token => [token[0], token[6], token[8], token[4], token[5], token[1], token[3], token[7]];
    const visible = resolveInterlinearVerseTokens({ rawInterlinearByVerse: { 1: [first, inferred, last] },
      rawStrongByVerse: { 1: [toStrong(first), toStrong(last)] }, chapterVerses: { 1: "First", 2: "Second" },
      targetVerse: 1, reference: { bookId: "john", chapter: 1 } });
    const token = visible.find(item => item.token_index === 2);
    assert.equal(token.verse, "1"); // Existing presentation behavior, not verified witness alignment.
    const capture = prepareReaderCitation({ target: createSourceTokenTarget("john:1:1", token, "bsb"), quote: token.original });
    assert.equal(capture.status, "unavailable");
    const session = createReaderCitationSession("lab"), before = session.getSnapshot().working;
    assert.throws(() => session.add(capture), /Citation source unavailable/);
    assert.equal(session.getSnapshot().working, before);
  });
  test("source-token and span shapes do not bypass the verified Scripture boundary", () => {
    for (const translation of ["bsb", "wlc", "nestle"]) {
      const token = createSourceTokenTarget("john:1:1", { token_index: 1, original: "α", language: "greek", strong_code: "G1" }, translation);
      const span = createSourceTokenSpanTarget("john:1:1", { token_start: 1, token_end: 2, source_snapshots: ["α", "β"], language: "greek", strong_codes: ["G1", "G2"] }, translation);
      for (const target of [token, span]) {
        const capture = prepareReaderCitation({ target, quote: target.token?.original || "α β",
          verseBook: { book: { id: "john" }, translation: { id: translation }, chapters: { 1: { 1: "α β" } } },
          packageManifest: { feature_packs: [{ id: "translation-" + translation, paths: ["data/verses/" + translation], sha256: "sha256:" + "a".repeat(64) }] } });
        assert.equal(capture.status, "unavailable");
      }
    }
  });

  const root = mkdtempSync(join(tmpdir(), "bible-language-citation-audit-"));
  const files = {
    "app/data/manifest.json": { books: [{ id: "john" }] },
    "app/data/source-manifest.json": { original_language_sources: [{ id: "nestle", witness_id: "fixture:synthetic", versification: "fixture:references", authority: "text" }] },
    "app/data/package-manifest.json": { feature_packs: [{ id: "greek-interlinear", sha256: "sha256:" + "a".repeat(64), paths: ["data/interlinear/books/john.json"] }] },
    "app/data/interlinear/books/john.json": book([row(1), row(2, "α")]),
  };
  try {
    for (const [path, value] of Object.entries(files)) {
      mkdirSync(join(root, path, ".."), { recursive: true });
      writeFileSync(join(root, path), JSON.stringify(value));
    }
    const snapshot = () => Object.fromEntries(Object.keys(files).map(path => [path, readFileSync(join(root, path), "utf8")]));
    test("complete file audit is deterministic, read-only and never establishes citation readiness", () => {
      const before = snapshot(), names = readdirSync(join(root, "app/data/interlinear/books"));
      const report = auditLanguageStudyCitationSources(root);
      assert.deepEqual(auditLanguageStudyCitationSources(root), report);
      assert.deepEqual(snapshot(), before);
      assert.deepEqual(readdirSync(join(root, "app/data/interlinear/books")), names);
      assert.equal(report.audit_status, "complete");
      assert.equal(report.citation_readiness, "not_established");
      assert.equal(report.summary.books, 1);
      assert.equal(report.inputs.length, 4);
      assert.match(report.input_digest, /^sha256:[a-f0-9]{64}$/);
      assert.equal(JSON.stringify(report).includes(root), false);
      assert.equal(JSON.stringify(report).includes("synthetic gloss"), false);
    });
    test("input byte changes change the audit identity without granting authority", () => {
      const before = auditLanguageStudyCitationSources(root);
      writeFileSync(join(root, "app/data/interlinear/books/john.json"), JSON.stringify(book([row(1, "changed")])));
      const after = auditLanguageStudyCitationSources(root);
      assert.notEqual(after.input_digest, before.input_digest);
      assert.equal(after.citation_readiness, "not_established");
    });
    test("schema drift is reported as review-required, not ordinary completion", () => {
      writeFileSync(join(root, "app/data/interlinear/books/john.json"), JSON.stringify(book([[...row(1), "new field"]])));
      const report = auditLanguageStudyCitationSources(root);
      assert.equal(report.audit_status, "input_review_required");
      assert.equal(report.summary.unrecognized_rows, 1);
      assert.equal(report.citation_readiness, "not_established");
    });
    test("duplicate and escaping catalog IDs fail before reading an invented path", () => {
      for (const books of [[{ id: "john" }, { id: "john" }], [{ id: "../private" }]]) {
        writeFileSync(join(root, "app/data/manifest.json"), JSON.stringify({ books }));
        assert.throws(() => auditLanguageStudyCitationSources(root), /unsafe or duplicate/);
      }
    });
  } finally {
    rmSync(root, { recursive: true, force: true }); // Only this test's newly created temporary fixture.
  }
  return { passed, failed: 0 };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try { console.log(JSON.stringify(runLanguageStudyCitationSourceTests(), null, 2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
