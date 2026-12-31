import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import test from "node:test";
import { STYLE_LOAD_ORDER } from "../app/tools/stylesheet-ownership.mjs";
import { createGitFixture } from "./helpers/git-fixture.mjs";

const tool = "app/tools/prepare-desktop-frontend.mjs";
const frontend = ".desktop-dist/";
const resources = ".desktop-resources/";
const inventory = frontend + "desktop-inventory.json";
const packagePath = "app/data/package-manifest.json";
const csp = "connect-src 'self' ipc: http://ipc.localhost";

async function stagingFixture(t) {
  const { cwd, env, git } = await createGitFixture(t);
  const read = file => readFileSync(join(cwd, file), "utf8");
  function put(file, text) {
    mkdirSync(dirname(join(cwd, file)), { recursive: true });
    writeFileSync(join(cwd, file), text);
  }

  // Only copy named public files. Create fictional edition inputs in the temporary repository.
  const files = [
    "LICENSE", "NOTICE.md", "app/index.html", "app/app.js", ...STYLE_LOAD_ORDER.map(name => "app/" + name),
    "app/src/platform/application-platform.js", "app/src/platform/tauri-bridge.js",
    "app/src/platform/tauri-platform.js", "app/schemas/distribution-manifest.schema.json",
  ];
  for (const file of [tool, ...files]) put(file, readFileSync(new URL("../" + file, import.meta.url)));
  put(packagePath, JSON.stringify({ feature_packs: [{ paths: ["data/fiction"] }] }));
  files.push(packagePath);
  for (const name of ["manifest", "distribution-manifest", "source-manifest", "text-editions", "fiction/sample"]) {
    const file = "app/data/" + name + ".json";
    put(file, JSON.stringify({ fixture: name }));
    files.push(file);
  }
  put("app/data/physical-pack-fixtures/sample.json", "{}");
  put("app/data/physical-pack-scenarios.json", "{}");
  git("add", "--", "app", "LICENSE", "NOTICE.md");
  put("app/data/untracked.json", "{}");
  put("app/src/untracked.js", "");

  function run(args = [], expectedError) {
    const result = spawnSync(process.execPath, [tool, ...args], { cwd, env, encoding: "utf8", windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, expectedError ? 1 : 0, result.stderr);
    if (expectedError) assert.match(result.stderr, expectedError);
  }
  return { cwd, files, read, put, run };
}

test("desktop staging separates resources, preserves notices and inventories only runtime files", async t => {
  const { cwd, files, read, run } = await stagingFixture(t);
  run();
  const original = read(inventory);
  const manifest = JSON.parse(original);
  assert.equal(manifest.csp, csp);
  assert.equal(manifest.fileCount, files.length);
  for (const excluded of [
    frontend + "data", frontend + "tools", frontend + "src/untracked.js",
    resources + "data/untracked.json", resources + "data/physical-pack-fixtures",
    resources + "data/physical-pack-scenarios.json",
  ]) assert.equal(existsSync(join(cwd, excluded)), false, excluded);
  const expected = files.map(file => {
    const path = file.replace(/^app\//, "");
    const placement = path.startsWith("data/") ? "resource" : "frontend";
    const source = read(file);
    const content = path === "index.html" ? source.replace("connect-src 'self'", csp) : source;
    const staged = read((placement === "resource" ? resources : frontend) + path);
    assert.equal(staged, content, path);
    return { path, placement, bytes: Buffer.byteLength(content), sha256: createHash("sha256").update(content).digest("hex") };
  });
  const byPath = (a, b) => a.path.localeCompare(b.path);
  assert.deepEqual(manifest.files.sort(byPath), expected.sort(byPath));
  assert.equal(manifest.logicalBytes, expected.reduce((total, entry) => total + entry.bytes, 0));
  run(["--check"]);
  run();
  assert.equal(read(inventory), original);
});

test("check mode reports modified and unexpected files without repairing them", async t => {
  const { read, put, run } = await stagingFixture(t);
  run(["--check"], /staged desktop destination is absent/);
  run();
  const sample = resources + "data/fiction/sample.json";
  put(sample, "changed");
  run(["--check"], /resource staged asset differs/);
  assert.equal(read(sample), "changed");
  put(sample, read("app/data/fiction/sample.json"));
  put(frontend + "unexpected.txt", "extra");
  run(["--check"], /unauthorized: unexpected\.txt/);
  assert.equal(read(frontend + "unexpected.txt"), "extra");
});

test("unavailable or unsafe package paths fail before replacing existing output", async t => {
  const { read, put, run } = await stagingFixture(t);
  put(inventory, "previous");
  for (const [path, error] of [
    ["data/untracked.json", /omitted asset path/],
    ["data/physical-pack-fixtures", /omitted asset path/],
    ["data/../outside", /unsafe segment/],
  ]) {
    put(packagePath, JSON.stringify({ feature_packs: [{ paths: [path] }] }));
    run([], error);
    assert.equal(read(inventory), "previous");
  }
});

test("an unsafe resource destination leaves the previous frontend and link target intact", async t => {
  const { cwd, read, put, run } = await stagingFixture(t);
  put(inventory, "previous");
  put("other/marker", "untouched");
  symlinkSync(join(cwd, "other"), join(cwd, ".desktop-resources"), process.platform === "win32" ? "junction" : "dir");
  run(["--check"], /desktop destination is a symbolic link or junction/);
  run([], /desktop destination is a symbolic link or junction/);
  assert.equal(read("other/marker"), "untouched");
  assert.equal(read(inventory), "previous");
});

test("a file in place of the resource directory leaves both destinations intact", async t => {
  const { read, put, run } = await stagingFixture(t);
  put(inventory, "previous");
  put(".desktop-resources", "keep");
  run([], /desktop destination exists but is not a directory/);
  assert.equal(read(".desktop-resources"), "keep");
  assert.equal(read(inventory), "previous");
});
