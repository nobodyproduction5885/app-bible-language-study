import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import test from "node:test";
import { STYLE_LOAD_ORDER } from "../app/tools/stylesheet-ownership.mjs";
import { createGitFixture } from "./helpers/git-fixture.mjs";

const tool = "app/tools/prepare-desktop-frontend.mjs";
const frontend = ".desktop-dist/";
const resources = ".desktop-resources/";
const workspace = ".local-state/desktop-staging";
const inventory = frontend + "desktop-inventory.json";
const packagePath = "app/data/package-manifest.json";
const csp = "connect-src 'self' ipc: http://ipc.localhost";

async function stagingFixture(t, edition) {
  const { cwd, env, git } = await createGitFixture(t);
  delete env.BIBLEAPP_DESKTOP_EDITION;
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
  for (const file of [tool, "scripts/desktop-edition.mjs", ...files]) {
    put(file, readFileSync(new URL("../" + file, import.meta.url)));
  }
  if (edition) {
    env.BIBLEAPP_DESKTOP_EDITION = edition;
    for (const file of ["package.json", "scripts/check-inputs.mjs", "scripts/npm-scripts.mjs", "scripts/edition-inputs.mjs"]) {
      put(file, readFileSync(new URL("../" + file, import.meta.url)));
    }
  } else {
    put(packagePath, JSON.stringify({ feature_packs: [{ paths: ["data/fiction"] }] }));
    files.push(packagePath);
    for (const name of ["manifest", "distribution-manifest", "source-manifest", "text-editions", "fiction/sample"]) {
      const file = "app/data/" + name + ".json";
      put(file, JSON.stringify({ fixture: name }));
      files.push(file);
    }
    put("app/data/physical-pack-fixtures/sample.json", "{}");
    put("app/data/physical-pack-scenarios.json", "{}");
  }
  git("add", "--", "app", "LICENSE", "NOTICE.md");
  if (!edition) {
    put("app/data/untracked.json", "{}");
    put("app/src/untracked.js", "");
  }

  function run(args = [], expectedError, preload) {
    // Simulate I/O failures in the disposable child process only.
    if (preload) put("failure.mjs", preload);
    const options = preload ? ["--import", "./failure.mjs"] : [];
    const result = spawnSync(process.execPath, [...options, tool, ...args], { cwd, env, encoding: "utf8", windowsHide: true });
    if (result.error) throw result.error;
    assert.equal(result.status, expectedError ? 1 : 0, result.stderr);
    if (expectedError) assert.match(result.stderr, expectedError);
    return result;
  }
  return { cwd, env, files, git, read, put, run };
}

async function externalFixture(t) {
  const source = await stagingFixture(t);
  source.run();
  const edition = mkdtempSync(join(tmpdir(), "fictional edition-"));
  t.after(() => rmSync(edition, { recursive: true, force: true }));
  const reviewed = source.read(inventory);
  cpSync(join(source.cwd, resources, "data"), join(edition, "data"), { recursive: true });
  const update = text => writeFileSync(join(edition, "desktop-inventory.json"), text);
  update(reviewed);
  // Match the new bytes in the inventory so these tests exercise decoding, not a hash mismatch.
  function replaceResource(path, bytes) {
    const manifest = JSON.parse(reviewed);
    const item = manifest.files.find(entry => entry.path === path);
    manifest.logicalBytes += bytes.length - item.bytes;
    manifest.resourceBytes += bytes.length - item.bytes;
    item.bytes = bytes.length;
    item.sha256 = createHash("sha256").update(bytes).digest("hex");
    writeFileSync(join(edition, path), bytes);
    update(JSON.stringify(manifest));
  }
  const target = await stagingFixture(t, edition);
  function guard(name) {
    return spawnSync(process.execPath, ["scripts/check-inputs.mjs"], {
      cwd: target.cwd, env: { ...target.env, npm_lifecycle_event: name }, windowsHide: true, encoding: "utf8",
    });
  }
  return { ...target, edition, guard, reviewed, update, replaceResource };
}

function assertPrivateFailure(fixture, path, error) {
  const original = fixture.read(inventory);
  const staged = fixture.read(resources + path);
  for (const args of [[], ["--check"]]) {
    const { stdout, stderr } = fixture.run(args, error);
    const output = stdout + stderr;
    assert.doesNotMatch(output, /SAMPLE42/);
    if (fixture.edition) assert.ok(!output.includes(basename(fixture.edition)));
    assert.equal(fixture.read(inventory), original);
    assert.equal(fixture.read(resources + path), staged);
    assert.equal(existsSync(join(fixture.cwd, workspace)), false);
  }
}

test("desktop staging rejects a BOM on a distribution manifest even with a matching hash", async t => {
  const fixture = await externalFixture(t);
  fixture.run();
  const path = "data/distribution-manifest.json";
  fixture.replaceResource(path, Buffer.from('\uFEFF{"SAMPLE42":true}'));
  assertPrivateFailure(fixture, path, /byte-order mark/);
});

test("external package errors never print JSON excerpts or the edition directory", async t => {
  const fixture = await externalFixture(t);
  fixture.run();
  const path = "data/package-manifest.json";
  fixture.replaceResource(path, Buffer.from('\uFEFF{"SAMPLE42":true}'));
  assertPrivateFailure(fixture, path, /byte-order mark/);
  fixture.replaceResource(path, Buffer.from('{"SAMPLE42":'));
  assertPrivateFailure(fixture, path, /invalid UTF-8 JSON/);
  fixture.replaceResource(path, Buffer.concat([Buffer.from('{"SAMPLE42":"'), Buffer.from([0xff]), Buffer.from('"}')]));
  assertPrivateFailure(fixture, path, /invalid UTF-8 JSON/);
  fixture.replaceResource(path, Buffer.from('["SAMPLE42"]'));
  assertPrivateFailure(fixture, path, /expected a package manifest object/);
});

test("tracked JSON follows the same BOM and package privacy rules", async t => {
  const fixture = await stagingFixture(t);
  fixture.run();
  fixture.put(packagePath, '{"SAMPLE42":');
  assertPrivateFailure(fixture, "data/package-manifest.json", /invalid UTF-8 JSON/);
  fixture.put(packagePath, fixture.read(resources + "data/package-manifest.json"));
  fixture.put("app/data/fiction/sample.json", '\uFEFF{"SAMPLE42":true}');
  assertPrivateFailure(fixture, "data/fiction/sample.json", /byte-order mark/);
  const valid = '{"text":"a\uFEFFb"}';
  fixture.put("app/data/fiction/sample.json", valid);
  fixture.run();
  fixture.run(["--check"]);
  assert.equal(fixture.read(resources + "data/fiction/sample.json"), valid);
});

test("the external inventory requires BOM-free UTF-8 JSON", async t => {
  const fixture = await externalFixture(t);
  fixture.run();
  fixture.update("\uFEFF" + fixture.reviewed);
  assertPrivateFailure(fixture, "data/manifest.json", /byte-order mark/);
});

test("a reviewed external edition reproduces the staged build without tracking study files", async t => {
  const { cwd, git, read, run, reviewed, guard } = await externalFixture(t);
  for (const name of ["desktop:prepare", "desktop:prepare:check"]) {
    const result = guard(name);
    assert.equal(result.status, 0, result.stderr);
  }
  assert.equal(guard("analysis:generate").status, 1, "other offline tasks still need their own inputs");
  run();
  run(["--check"]);
  assert.equal(read(inventory), reviewed);
  assert.equal(git("ls-files", "--", "app/data"), "");
  assert.equal(existsSync(join(cwd, "app/data")), false);
  assert.equal(existsSync(join(cwd, frontend, "data")), false);
});

test("unreviewed files, missing inputs and byte changes cannot replace a verified build", async t => {
  const { run, read, edition, guard } = await externalFixture(t);
  run();
  const original = read(inventory);
  const sample = join(edition, "data/fiction/sample.json");
  const text = readFileSync(sample, "utf8");
  writeFileSync(sample, text.replace("fiction", "changed"));
  run([], /hash mismatch/);
  run(["--check"], /hash mismatch/);
  writeFileSync(sample, text);
  rmSync(join(edition, "data/manifest.json"));
  assert.equal(guard("desktop:prepare").status, 1);
  run([], /missing resource/);
  writeFileSync(join(edition, "data/extra.json"), "{}");
  run([], /unexpected resource/);
  assert.equal(read(inventory), original);
  assert.equal(read(resources + "data/fiction/sample.json"), text);
});

test("external inventory rejects unreviewed notices, ambiguous names and unsafe paths", async t => {
  const { run, reviewed, update } = await externalFixture(t);
  for (const [change, error] of [
    [files => { files.find(f => f.path === "NOTICE.md").sha256 = "0".repeat(64); }, /notices differ/],
    [files => { files.find(f => f.path === "LICENSE").path = "different"; }, /include LICENSE/],
    [files => { files.find(f => f.placement === "resource").path = "data/../outside.json"; }, /invalid resource path/],
    [files => { files.find(f => f.path === "data/text-editions.json").path = "data/MANIFEST.json"; }, /duplicate or invalid/],
  ]) {
    const manifest = JSON.parse(reviewed);
    change(manifest.files);
    update(JSON.stringify(manifest));
    run([], error);
  }
});

test("external staging requires a separate offline checkout, no mixed sources and no links", async t => {
  const { cwd, edition, env, git, guard, put, run } = await externalFixture(t);
  git("remote", "add", "origin", "https://example.invalid/fiction.git");
  assert.equal(guard("desktop:prepare").status, 1);
  run([], /without Git remotes/);
  git("remote", "remove", "origin");
  env.BIBLEAPP_DESKTOP_EDITION = cwd;
  run([], /separate from the checkout/);
  env.BIBLEAPP_DESKTOP_EDITION = edition;
  symlinkSync(cwd, join(edition, "data/linked"), process.platform === "win32" ? "junction" : "dir");
  run([], /unexpected resource|links/);
  put("app/data/manifest.json", "{}");
  run([], /code-only checkout/);
});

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
  const { cwd, read, put, run } = await stagingFixture(t);
  put(inventory, "previous");
  for (const [path, error] of [
    ["data/untracked.json", /omitted asset path/],
    ["data/physical-pack-fixtures", /omitted asset path/],
    ["data/../outside", /unsafe segment/],
  ]) {
    put(packagePath, JSON.stringify({ feature_packs: [{ paths: [path] }] }));
    run([], error);
    assert.equal(read(inventory), "previous");
    assert.equal(existsSync(join(cwd, workspace)), false);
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

test("a second writer cannot stage a newer revision during the first input read", async t => {
  const { read, run } = await stagingFixture(t);
  // Start the competing process at a known point without relying on sleep or scheduling.
  run([], undefined, `
    import { spawnSync } from "node:child_process";
    import { promises as fs } from "node:fs";
    import { resolve } from "node:path";
    const read = fs.readFile;
    fs.readFile = async (file, ...args) => {
      const bytes = await read(file, ...args);
      if (file === resolve("app/app.js")) {
        fs.readFile = read;
        await fs.writeFile(file, "// newer revision");
        const other = spawnSync(process.execPath, [process.argv[1]], { encoding: "utf8", windowsHide: true });
        if (other.error) throw other.error;
        await fs.writeFile("competitor.json", JSON.stringify({ status: other.status, error: other.stderr }));
      }
      return bytes;
    };
  `);
  const other = JSON.parse(read("competitor.json"));
  assert.equal(other.status, 1, other.error);
  assert.match(other.error, /active or interrupted/);
  run();
  run(["--check"]);
  assert.equal(read(frontend + "app.js"), "// newer revision");
});

const blockCleanup = `
  import { promises as fs } from "node:fs";
  import { basename } from "node:path";
  const remove = fs.rm;
  fs.rm = async (path, ...args) => {
    if (basename(path) === "desktop-staging") throw new Error("simulated cleanup lock");
    return remove(path, ...args);
  };
`;

test("a cleanup failure preserves the staging error and explains recovery", async t => {
  const { read, run } = await stagingFixture(t);
  run();
  const original = read(inventory);
  const result = run([], /simulated disk full/, blockCleanup + `
    fs.writeFile = async () => { throw new Error("simulated disk full"); };
  `);
  assert.match(result.stderr, /simulated cleanup lock/);
  assert.match(result.stderr, /Preserve \.local-state\/desktop-staging for recovery/);
  assert.doesNotMatch(result.stderr, /installed and verified/);
  assert.equal(read(inventory), original);
  run([], /active or interrupted/);
});

test("cleanup failure after verification identifies the installed build and retained backup", async t => {
  const { put, read, run } = await stagingFixture(t);
  run();
  const original = read(inventory);
  put("app/app.js", "// updated build");
  const result = run([], /installed and verified/, blockCleanup);
  assert.match(result.stderr, /simulated cleanup lock/);
  assert.match(result.stderr, /Preserve \.local-state\/desktop-staging for recovery/);
  assert.doesNotMatch(result.stdout, /PREPARE=PASS/);
  assert.equal(read(frontend + "app.js"), "// updated build");
  assert.equal(read(workspace + "/previous-frontend/desktop-inventory.json"), original);
  run(["--check"], /active or interrupted/);
});

test("a failed write preserves the last verified build and allows a retry", async t => {
  const { cwd, read, run } = await stagingFixture(t);
  run();
  const original = read(inventory);
  run([], /simulated disk full/, `
    import { promises as fs } from "node:fs";
    const write = fs.writeFile;
    let count = 0;
    fs.writeFile = (...args) => {
      if (++count === 3) throw new Error("simulated disk full");
      return write(...args);
    };
  `);
  assert.equal(read(inventory), original);
  assert.equal(existsSync(join(cwd, workspace)), false);
  run(["--check"]);
  run();
  assert.equal(read(inventory), original);
});

const blockResources = (attempts = 1) => `
  import { promises as fs } from "node:fs";
  import { basename } from "node:path";
  const rename = fs.rename;
  let remaining = ${attempts};
  fs.rename = (from, to) => {
    if (remaining > 0 && basename(to) === ".desktop-resources") {
      remaining--;
      throw new Error("simulated resource lock");
    }
    return rename(from, to);
  };
`;

test("a resource lock rolls back both directories on first staging and on replacement", async t => {
  const { cwd, read, put, run } = await stagingFixture(t);
  run([], /simulated resource lock/, blockResources());
  for (const path of [frontend, resources, workspace]) assert.equal(existsSync(join(cwd, path)), false, path);
  run();
  const original = read(inventory);
  const oldApp = read(frontend + "app.js");
  const oldResource = read(resources + "data/fiction/sample.json");
  put("app/app.js", "// next version");
  put("app/data/fiction/sample.json", "{}");
  run([], /simulated resource lock/, blockResources());
  assert.equal(read(inventory), original);
  assert.equal(read(frontend + "app.js"), oldApp);
  assert.equal(read(resources + "data/fiction/sample.json"), oldResource);
  assert.equal(existsSync(join(cwd, workspace)), false);
  run();
  run(["--check"]);
  assert.equal(read(frontend + "app.js"), "// next version");
  assert.equal(read(resources + "data/fiction/sample.json"), "{}");
});

test("a failed final verification restores both previous directories", async t => {
  const { read, put, run } = await stagingFixture(t);
  run();
  const original = read(inventory);
  const oldResource = read(resources + "data/fiction/sample.json");
  put("app/app.js", "// next version");
  run([], /resource staged asset differs/, `
    import { promises as fs } from "node:fs";
    import { basename, join } from "node:path";
    const rename = fs.rename;
    fs.rename = async (from, to) => {
      await rename(from, to);
      if (basename(from) === "next-resource" && basename(to) === ".desktop-resources") {
        await fs.writeFile(join(to, "data/fiction/sample.json"), "damaged");
      }
    };
  `);
  assert.equal(read(inventory), original);
  assert.equal(read(resources + "data/fiction/sample.json"), oldResource);
});

test("a blocked rollback preserves the old resources and prevents another run", async t => {
  const { read, put, run } = await stagingFixture(t);
  run();
  const oldResource = read(resources + "data/fiction/sample.json");
  const original = read(inventory);
  put("app/data/fiction/sample.json", "{}");
  run([], /rollback incomplete/, blockResources(2));
  run([], /active or interrupted/);
  run(["--check"], /active or interrupted/);
  assert.equal(read(workspace + "/previous-resource/data/fiction/sample.json"), oldResource);
  assert.equal(read(inventory), original);
});

test("active or interrupted staging is left untouched by prepare and check", async t => {
  const { read, put, run } = await stagingFixture(t);
  run();
  const original = read(inventory);
  put(workspace + "/marker", "keep");
  put(packagePath, "invalid input must not be parsed while busy");
  for (const args of [[], ["--check"]]) {
    run(args, /active or interrupted/);
    assert.equal(read(workspace + "/marker"), "keep");
    assert.equal(read(inventory), original);
  }
});

test("a junction cannot redirect staging work outside the local state directory", async t => {
  const { cwd, put, read, run } = await stagingFixture(t);
  put("other/marker", "keep");
  symlinkSync(join(cwd, "other"), join(cwd, ".local-state"), process.platform === "win32" ? "junction" : "dir");
  run([], /symbolic link or junction/);
  assert.equal(read("other/marker"), "keep");
  assert.equal(existsSync(join(cwd, workspace)), false);
});
