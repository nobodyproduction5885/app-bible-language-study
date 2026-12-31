import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";

const profiles = "app/data/character-profiles/profiles";
const showcase = "docs/SHOWCASE_SCREENSHOTS.md";

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), "edition-inputs-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  // Run the real CLI in isolation, even when the checkout has offline inputs.
  const script = join(root, "tests/edition-inputs.mjs");
  mkdirSync(dirname(script));
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("../scripts/edition-inputs.mjs", import.meta.url), join(root, "scripts/edition-inputs.mjs"));
  copyFileSync(new URL("./edition-inputs.mjs", import.meta.url), script);
  function put(name, content = "{}") {
    const file = join(root, name);
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, content);
  }
  for (const name of [
    "app/data/manifest.json", "app/data/package-manifest.json", "app/data/source-manifest.json",
    "app/data/text-editions.json", "app/data/verses/bsb/john.json", "app/data/verses/kjv/john.json",
    "app/data/search/manifest.json", "app/data/commentaries/metadata.json",
    "app/data/character-profiles/catalog.json", "app/data/character-profiles/relations.json",
    "app/data/character-profiles/mentions/john.json", "docs/source-review/character-profile-coverage.json",
    "app/tools/import-original-language-sources.mjs", "docs/study-sets/parables-of-jesus.study-set.json",
    "docs/images/SCREENSHOTS.md", "docs/images/reader.png",
  ]) put(name);
  function check(missing) {
    const result = spawnSync(process.execPath, [script], { cwd: root, encoding: "utf8" });
    assert.equal(result.status, missing ? 1 : 0, result.stderr || result.stdout);
    if (missing) {
      assert.ok(result.stderr.includes(missing), result.stderr);
      assert.match(result.stderr, /Full-edition checks are blocked/);
    }
  }
  return { root, put, check };
}

test("an empty profile directory blocks the edition", t => {
  const { root, put, check } = fixture(t);
  put(showcase);
  mkdirSync(join(root, profiles));
  check(profiles);
});

test("empty files, unrelated files and directories cannot stand in for a profile shard", t => {
  const { root, put, check } = fixture(t);
  put(showcase);
  put(profiles + "/empty.json", "");
  put(profiles + "/notes.txt");
  mkdirSync(join(root, profiles, "folder.json"));
  // File symlinks require extra privileges on Windows. CI exercises this case on Linux.
  if (process.platform !== "win32") {
    symlinkSync("notes.txt", join(root, profiles, "linked.json"));
  }
  check(profiles);
});

test("a linked profile directory is rejected even when it contains a shard", t => {
  const { root, put, check } = fixture(t);
  put(showcase);
  put("elsewhere/example.json");
  symlinkSync(join(root, "elsewhere"), join(root, profiles), "junction");
  check(profiles);
});

test("the screenshot showcase must exist and be nonempty", t => {
  const { put, check } = fixture(t);
  put(profiles + "/example.json");
  check(showcase);
  put(showcase, "");
  check(showcase);
});

test("one nonempty profile shard and the showcase complete the inventory", t => {
  const { put, check } = fixture(t);
  put(profiles + "/empty.json", "");
  put(profiles + "/example.json");
  put(showcase, "# Fictional showcase");
  check();
});
