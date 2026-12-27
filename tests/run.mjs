#!/usr/bin/env node

import { readFileSync, existsSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { runTextualComparisonContractTests } from "./textual-comparison-contracts.mjs";
import { runBiblicalContextTests } from "./biblical-context.mjs";
import { runTheoryCitationTests } from "./theory-citations.mjs";
import { runTheoryWorkingSetTests } from "./theory-working-set.mjs";
import { runReaderCitationTests } from "./reader-citations.mjs";
import { runTheoryPersistenceTests } from "./theory-persistence.mjs";
import { runTheoryGeneratedProofTests } from "./theory-generated-proof.mjs";
import { runTheoryVerificationReviewTests } from "./theory-verification-reviews.mjs";

const repoRoot = resolve(fileURLToPath(new URL(".", import.meta.url)), "..");
const appRoot = join(repoRoot, "app");
const dataRoot = join(appRoot, "data");

function readJson(path) {
  if (!existsSync(path)) return null;
  return JSON.parse(readFileSync(path, "utf8"));
}

async function runTests() {
  const results = { passed: 0, failed: 0, tests: [] };
  function test(name, fn) {
    try {
      fn();
      results.passed += 1;
      results.tests.push({ name, status: "pass" });
    } catch (error) {
      results.failed += 1;
      results.tests.push({ name, status: "fail", error: error.message });
    }
  }
  async function testModule(name, modulePath, entryPoint = null) {
    try {
      const module = await import(modulePath);
      if (entryPoint) await module[entryPoint]();
      results.passed += 1;
      results.tests.push({ name, status: "pass" });
    } catch (error) {
      results.failed += 1;
      results.tests.push({ name, status: "fail", error: error.message });
    }
  }

  test("manifest.json exists", () => {
    if (!existsSync(join(dataRoot, "manifest.json"))) throw new Error("Missing");
  });
  test("package-manifest.json exists and is valid", () => {
    const pm = readJson(join(dataRoot, "package-manifest.json"));
    if (!pm) throw new Error("Missing or invalid");
    if (!Array.isArray(pm.packages)) throw new Error("Missing packages array");
    if (!Array.isArray(pm.feature_packs)) throw new Error("Missing feature_packs array");
  });
  test("source-manifest.json exists and is valid", () => {
    const sourceManifest = readJson(join(dataRoot, "source-manifest.json"));
    if (!sourceManifest) throw new Error("Missing or invalid");
    if (sourceManifest.schema_version !== 1) throw new Error("Invalid schema version");
    if (sourceManifest.source_package?.classification !== "OPENBIBLE_CONFIRMED") throw new Error("Unexpected source classification");
    if (!Array.isArray(sourceManifest.exceptions)) throw new Error("Missing exceptions array");
    if (!Array.isArray(sourceManifest.transformations)) throw new Error("Missing transformations array");
  });
  test("textual comparison contracts preserve witness, mapping, and evidence boundaries", () => {
    const summary = runTextualComparisonContractTests();
    if (summary.alignmentFixtures !== 9) throw new Error("Expected all nine alignment-state fixtures.");
    if (summary.phase1Boundary?.wordAlignment !== "unsupported") throw new Error("Phase 1 must not claim Hebrew↔Greek word-level alignment availability.");
  });

  const manifest = readJson(join(dataRoot, "manifest.json"));
  test("biblical context contracts and the John 10 fixture", () => {
    runBiblicalContextTests();
  });
  test("theory citation Slice A contracts and the John 10 scenario", () => {
    runTheoryCitationTests();
  });
  test("Lab theory working-set Slice B commands and deterministic replay", () => {
    runTheoryWorkingSetTests();
  });
  test("Lab Reader citation Slice C session and capture contracts", () => {
    runReaderCitationTests();
  });
  test("Lab theory Slice D strict persistence and historical reconstruction", () => {
    runTheoryPersistenceTests();
  });
  test("Lab theory Slice E generated proof and verification gates", () => {
    runTheoryGeneratedProofTests();
  });
  test("Lab theory Slice E durable review authority and V1 migration", () => {
    runTheoryVerificationReviewTests();
  });
  const books = (manifest?.books || []).map((book) => book.id);
  test(`all ${books.length} books have crossrefs`, () => {
    const missing = books.filter((book) => !existsSync(join(dataRoot, "crossrefs", `${book}.json`)));
    if (missing.length) throw new Error(`${missing.length} books missing crossrefs`);
  });
  test(`all ${books.length} books have outlines`, () => {
    const missing = books.filter((book) => !existsSync(join(dataRoot, "outlines", "books", `${book}.json`)));
    if (missing.length) throw new Error(`${missing.length} books missing outlines`);
  });
  test(`all ${books.length} books have interlinear data`, () => {
    const missing = books.filter((book) => !existsSync(join(dataRoot, "interlinear", "books", `${book}.json`)));
    if (missing.length) throw new Error(`${missing.length} books missing interlinear`);
  });
  test(`all ${books.length} books have analysis word-map`, () => {
    const missing = books.filter((book) => !existsSync(join(dataRoot, "analysis", "word-map", "bsb", `${book}.json`)));
    if (missing.length) throw new Error(`${missing.length} books missing word-map`);
  });
  test(`all ${books.length} books have analysis graph`, () => {
    const missing = books.filter((book) => !existsSync(join(dataRoot, "analysis", "graph", "books", `${book}.json`)));
    if (missing.length) throw new Error(`${missing.length} books missing graph`);
  });
  test("search manifest exists and has shards", () => {
    const sm = readJson(join(dataRoot, "search", "manifest.json"));
    if (!sm) throw new Error("Missing search manifest");
    if (!(sm.generated?.verses || []).length) throw new Error("No verse shards");
    if (!(sm.generated?.lexicon || []).length) throw new Error("No lexicon shards");
    if (!(sm.generated?.outlines || []).length) throw new Error("No outline shards");
    if (!(sm.generated?.commentaries || []).length) throw new Error("No commentary shards");
  });
  test("commentary sources exist (ellicott, gill, pulpit, mhc)", () => {
    for (const source of ["ellicott", "gill", "pulpit", "mhc"]) {
      if (!existsSync(join(dataRoot, "commentaries", "source", source))) throw new Error(`Missing ${source}`);
    }
  });

  await testModule("Pure personal passage write-up, source identity and copy/search contracts", "./passage-writeups.mjs");
  await testModule("Passage write-up v3 workspace persistence, recovery and profile boundaries", "./passage-writeup-persistence.mjs");
  await testModule("Reader Write-ups action and canonical passage UX source contracts", "./passage-writeups-ui.mjs");
  await testModule("Write-ups draft transition ordering and confirmed backup snapshots", "./passage-writeup-draft-lifecycle.mjs");
  await testModule("Write-ups draft schema, atomic Saved commits and portable recovery", "./passage-writeup-drafts.mjs");
  await testModule("Write-ups verified inline Scripture presentation and copy", "./passage-writeup-scripture.mjs");
  await testModule("Write-ups ordered quotation queues and supporting-only placement", "./passage-writeup-queues.mjs");
  await testModule("portable backup serialization preserves populated and unknown data", "./portable-backup-format.mjs");
  await testModule("portable backup version-3 round-trip and rejection safety", "./portable-backup-roundtrip.mjs");
  await testModule("isolated Lab theory storage, recovery and portable-v3 exclusion", "./reader-citation-persistence.mjs");
  await testModule("durable Lab review migration, restart and portable-v3 exclusion", "./theory-verification-persistence.mjs", "runTheoryVerificationPersistenceTests");
  await testModule("current-feature copy, labels and stylesheet hygiene", "./current-feature-cleanup.mjs");
  await testModule("rendered Lab proof/review adapter and exact bounded plans", "./theory-review-presentation.mjs", "runTheoryReviewPresentationTests");
  await testModule("semantic theory bundle, conflicts and internal V3 import reconstruction", "./theory-portability.mjs", "runTheoryPortabilityTests");
  await testModule("My Data v4 preparation, recovery and profile boundaries", "./user-data-portability.mjs", "runUserDataPortabilityTests");
  await testModule("portable recovery and ordinary write durability", "./portable-recovery-durability.mjs", "runPortableRecoveryStorageTests");
  await testModule("Lab theory authoring, ordered search and immutable portable revisions", "./theory-authoring.mjs", "runTheoryAuthoringTests");
  await testModule("Verified non-Reader Scripture citation sources", "./study-scripture-citations.mjs", "runStudyScriptureCitationTests");
  test("Archived English section references and saved-target compatibility", () => {
    execFileSync(process.execPath, [join(repoRoot, "tests/editorial-scripture.mjs")], { cwd: repoRoot, stdio: "inherit" });
  });
  await testModule("Language Study exact English phrase citation eligibility", "./language-study-phrase-citations.mjs", "runLanguageStudyPhraseCitationTests");
  await testModule("Derived illustration preview transport never self-authorizes Reader display", "./derived-illustration-preview.mjs", "runDerivedIllustrationPreviewTests");
  await testModule("Language Study source citation provenance boundary and read-only audit", "./language-study-citation-sources.mjs", "runLanguageStudyCitationSourceTests");

  test("edition-aware word statistics, offline generation and packaged fixtures", () => {
    for (const filename of ["word-statistics.mjs", "word-statistics-generator.mjs", "word-statistics-packaged.mjs", "word-statistics-study.mjs", "word-statistics-frequency.mjs", "word-statistics-corpus-frequency.mjs", "word-statistics-corpus-delivery.mjs", "word-statistics-corpus-runtime.mjs"]) {
      execFileSync(process.execPath, [join(repoRoot, "tests", filename)], {
        cwd: repoRoot, stdio: "inherit", timeout: 120000,
      });
    }
  });

  console.log(JSON.stringify({
    summary: { total: results.passed + results.failed, passed: results.passed, failed: results.failed },
    details: results.tests.filter((result) => result.status === "fail"),
  }, null, 2));
  process.exit(results.failed > 0 ? 1 : 0);
}

runTests().catch((error) => {
  console.error("Test runner error:", error);
  process.exit(1);
});
