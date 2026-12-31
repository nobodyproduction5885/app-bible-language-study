import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { entryPoints, groups, guarded, prerequisites, present, root, scripts } from "../scripts/npm-scripts.mjs";

const guard = "node scripts/check-inputs.mjs && ";

// Only these callers can reference the tools absent from the public tree.
// The full edition's integrity test still requires every entry point.
const unavailable = new Map([
  ["app/tools/import-original-language-sources.mjs", ["sources:import", "sources:check"]],
  ["app/tools/run-desktop-e2e.mjs", ["test:passage-writeups:native", "desktop:test"]],
  ["app/scripts/reader-study-qualification.mjs", ["test:reader-study:contract"]],
  ["app/scripts/study-sets-qualification.mjs", ["test:study-sets:qualification-contract"]],
  ["app/tools/build-physical-pack-fixtures.mjs", ["physical-packs:build", "physical-packs:check"]],
  ["tools/capture-owner-ui-review.mjs", ["review:ui"]],
]);

test("every script is classified once and every Node entry point is accounted for", () => {
  const names = groups.flatMap(([, tasks]) => tasks);
  assert.deepEqual(names.sort(), Object.keys(scripts).sort());
  for (const [name, command] of Object.entries(scripts)) {
    prerequisites(name); // Also checks nested npm references and cycles.
    for (const file of entryPoints(command).files) {
      if (present(file)) continue;
      assert.ok(unavailable.get(file)?.includes(name), name + " needs " + file);
      assert.ok(command.startsWith(guard), name);
    }
  }
  for (const [, tasks] of guarded) {
    for (const name of tasks) assert.ok(scripts[name].startsWith(guard), name);
  }
});

test("Node options, test files and nested npm scripts are distinguished", () => {
  const commands = {
    verify: "npm test && node ./last.mjs --check",
    test: "node --check ./generator.mjs && npm run unit",
    unit: "node --test first.mjs second.mjs",
  };
  assert.deepEqual([...prerequisites("verify", commands)].sort(),
    ["first.mjs", "generator.mjs", "last.mjs", "second.mjs"]);
  assert.throws(() => prerequisites("test", { test: "npm run absent" }), /Unknown npm script/);
  assert.throws(() => prerequisites("test", { test: "npm test" }), /Circular npm script/);
});

test("the source suite stays independent of offline inputs and missing tools", () => {
  for (const file of prerequisites("test:source")) {
    assert.ok(!file.startsWith("app/data/") && !unavailable.has(file) && present(file), file);
  }
  assert.ok(prerequisites("test").has("app/tools/import-original-language-sources.mjs"));
  for (const file of unavailable.keys()) assert.ok(prerequisites("test:integrity").has(file), file);
  for (const name of ["desktop:check", "test:source"]) {
    assert.ok(prerequisites(name).has("tests/desktop-staging.mjs"), name);
  }
});

function guardFixture(t, tasks) {
  const cwd = mkdtempSync(join(tmpdir(), "reader-scripts-"));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  mkdirSync(join(cwd, "scripts"));
  for (const file of ["check-inputs.mjs", "npm-scripts.mjs", "edition-inputs.mjs", "desktop-edition.mjs"]) {
    copyFileSync(join(root, "scripts", file), join(cwd, "scripts", file));
  }
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ scripts: tasks }));
  const run = (name = "fixture") => spawnSync(process.execPath, ["scripts/check-inputs.mjs"], {
    cwd, encoding: "utf8", env: { ...process.env, npm_lifecycle_event: name },
  });
  function put(file, text = "{}") {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }
  return { put, run };
}

test("the guard reports missing inputs before a task and accepts complete inputs", t => {
  const { put, run } = guardFixture(t, { fixture: guard + "node ./tool.mjs" });
  const missing = run();
  assert.equal(missing.status, 1);
  assert.match(missing.stderr, /tool\.mjs/);
  assert.match(missing.stderr, /npm run test:source/);
  put("tool.mjs", 'throw new Error("The guard must never run its target")');
  const ready = run();
  assert.equal(ready.status, 0, ready.stderr);
});

for (const [name, file] of [
  ["test:character-profiles", "docs/source-review/character-profile-coverage.json"],
  ["test:study-sets", "docs/study-sets/parables-of-jesus.study-set.json"],
  ["test:source-generators", "app/data/source-manifest.json"],
  ["test:search-contract", "app/data/manifest.json"],
]) {
  test(name + " stops when only " + file + " is absent", t => {
    const { put, run } = guardFixture(t, scripts);
    for (const path of prerequisites(name)) {
      if (path !== file && !path.startsWith("scripts/")) put(path.replace("*.json", "fixture.json"));
    }
    const missing = run(name);
    assert.equal(missing.status, 1);
    assert.ok(missing.stderr.includes(file), missing.stderr);
    put(file);
    const ready = run(name);
    assert.equal(ready.status, 0, ready.stderr);
  });
}

test("Node version guidance matches the package and lockfile", () => {
  const read = name => readFileSync(join(root, name), "utf8");
  const { engines } = JSON.parse(read("package.json"));
  assert.deepEqual(JSON.parse(read("package-lock.json")).packages[""].engines, engines);
  assert.equal(engines.node, ">=24.18.0 <25");
  assert.match(read("README.md"), /Node 24\.18.*24\.x/);
});
