#!/usr/bin/env node
import test from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, writeFile, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { REVIEWED_CORPUS as REVIEW, reviewedCorpusEdition } from "../app/src/word-statistics-corpus-catalog.js";
import { planCorpusRegistration, verifyReviewedBytes, parseDeliveryArgs, readRegularFile }
  from "../tools/stage-reviewed-corpus-frequency.mjs";

function inventory() {
  return {
    schema_version: 1,
    owner_extension: { preserve: [false, 0, "unknown"] },
    packages: [{ id: "reader-texts", feature_pack_ids: REVIEW.editions.map((x) => x.source_pack_id) }],
    feature_packs: REVIEW.editions.map((pin) => ({
      id: pin.source_pack_id, sha256: pin.source_revision,
      files: pin.books, paths: ["data/verses/" + pin.id],
      preserve_source_fields: { state: "historical", zero: 0 },
    })),
  };
}

test("review pins retain three editions and do not promote Hebrew partial totals", () => {
  assert.deepEqual(REVIEW.editions.map((x) => x.id), ["bsb", "nestle", "wlc"]);
  assert.equal(reviewedCorpusEdition("kjv"), null);
  assert.equal(reviewedCorpusEdition("bsb").word_occurrences, 726400);
  assert.equal(reviewedCorpusEdition("nestle").word_occurrences, 137637);
  assert.equal(reviewedCorpusEdition("wlc").word_occurrences, null);
  assert.equal(reviewedCorpusEdition("wlc").unavailable_records, 3);
  assert.equal(REVIEW.editions.reduce((sum, pin) => sum + pin.bytes, 0) +
    REVIEW.manifest.bytes + REVIEW.source_books.bytes, REVIEW.bytes);
  assert.throws(() => { REVIEW.editions[0].sha256 = "changed"; }, TypeError);
});

test("registration adds one application feature and preserves every source and unknown field", () => {
  const original = inventory();
  const before = structuredClone(original);
  const next = planCorpusRegistration(original);
  assert.deepEqual(original, before);
  assert.equal(next.feature_packs.length, original.feature_packs.length + 1);
  assert.deepEqual(next.feature_packs.slice(0, -1), original.feature_packs);
  assert.deepEqual(next.owner_extension, original.owner_extension);
  assert.deepEqual(next.packages[0].feature_pack_ids,
    [...original.packages[0].feature_pack_ids, REVIEW.feature_pack_id]);
  const pack = next.feature_packs.at(-1);
  assert.deepEqual(pack.paths, [REVIEW.directory]);
  assert.equal(pack.sha256, REVIEW.aggregate_sha256);
  assert.equal(pack.files, 5);
});

test("registration is idempotent and refuses a conflicting pre-existing corpus", () => {
  const first = planCorpusRegistration(inventory());
  first.feature_packs.at(-1).gzip_bytes = 1;
  assert.deepEqual(planCorpusRegistration(first), first);
  const altered = structuredClone(first);
  altered.feature_packs.at(-1).paths = ["data/verses/bsb"];
  assert.throws(() => planCorpusRegistration(altered), /conflicts/);
  const stale = structuredClone(first);
  stale.feature_packs.at(-1).sha256 = "sha256:" + "0".repeat(64);
  assert.throws(() => planCorpusRegistration(stale), /conflicts/);
});

test("source revision, path or file coverage cannot be refreshed away", () => {
  for (const mutate of [
    (x) => { x.feature_packs[0].sha256 = "sha256:" + "0".repeat(64); },
    (x) => { x.feature_packs[1].files = 26; },
    (x) => { x.feature_packs[2].paths = ["data/verses/wlco"]; },
    (x) => { x.feature_packs.splice(0, 1); },
  ]) {
    const data = inventory(); mutate(data);
    const before = structuredClone(data);
    assert.throws(() => planCorpusRegistration(data), /source_pack_revision_mismatch/);
    assert.deepEqual(data, before);
  }
});

test("ambiguous inventory and duplicate package references fail without coercion", () => {
  const cases = [
    (x) => { x.feature_packs.push(x.feature_packs[0]); },
    (x) => { x.packages.push(x.packages[0]); },
    (x) => { x.packages = []; },
    (x) => { x.packages[0].feature_pack_ids.push(x.packages[0].feature_pack_ids[0]); },
    (x) => { x.schema_version = 2; },
  ];
  for (const mutate of cases) {
    const data = inventory(); mutate(data);
    assert.throws(() => planCorpusRegistration(data));
  }
});

test("exact byte verification rejects corruption, wrong lengths and duplicate JSON keys", () => {
  const data = Buffer.from('{"count":0}\n');
  const pin = { file: "synthetic.json", bytes: data.length,
    sha256: "sha256:" + createHash("sha256").update(data).digest("hex") };
  assert.deepEqual(verifyReviewedBytes(data, pin), { count: 0 });
  assert.throws(() => verifyReviewedBytes(Buffer.from('{"count":1}\n'), pin));
  assert.throws(() => verifyReviewedBytes(data, { ...pin, bytes: data.length + 1 }));
  const duplicate = Buffer.from('{"a":1,"a":2}');
  assert.throws(() => verifyReviewedBytes(duplicate, {
    file: "duplicate.json", bytes: duplicate.length,
    sha256: "sha256:" + createHash("sha256").update(duplicate).digest("hex"),
  }), /duplicate JSON key/);
});

test("delivery defaults to review and exposes only explicit apply or no-write check", () => {
  const path = "synthetic-review-directory";
  assert.deepEqual(parseDeliveryArgs(["--review-dir", path]),
    { reviewDir: path, apply: false, check: false });
  assert.equal(parseDeliveryArgs(["--review-dir", path, "--apply"]).apply, true);
  assert.equal(parseDeliveryArgs(["--review-dir", path, "--check"]).check, true);
  for (const args of [[], ["--apply"], ["--review-dir"], ["--review-dir", path, "--apply", "--check"],
    ["--review-dir", path, "--review-dir", path], ["--output", path]]) {
    assert.throws(() => parseDeliveryArgs(args));
  }
});

test("regular file reading is bounded and rejects a directory", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bible-corpus-delivery-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "small.json");
  await writeFile(file, "{}\n");
  assert.equal((await readRegularFile(file)).toString(), "{}\n");
  await assert.rejects(readRegularFile(file, 2));
  await assert.rejects(readRegularFile(root));
});

test("linked source inputs are rejected, not dereferenced as review authority", async (t) => {
  const root = await mkdtemp(join(tmpdir(), "bible-corpus-link-"));
  t.after(() => rm(root, { recursive: true, force: true }));
  const file = join(root, "small.json"), link = join(root, "linked.json");
  await writeFile(file, "{}\n");
  try { await symlink(file, link, "file"); }
  catch (error) {
    if (["EPERM", "EACCES", "ENOSYS"].includes(error.code)) {
      t.skip("Symlink fixture unavailable: " + error.code); return;
    }
    throw error;
  }
  await assert.rejects(readRegularFile(link), /nonregular_or_linked_input/);
});
