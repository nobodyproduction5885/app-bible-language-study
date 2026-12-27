import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { cacheEdgeDriverArchive } from "../app/tools/desktop-webdriver-tooling.mjs";

const exec = promisify(execFile);

test("partial or unsigned EdgeDriver extractions cannot populate the verified cache", { skip: process.platform !== "win32" }, async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), "bible-driver-cache-"));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const cache = path.join(root, "cache");
  const archive = path.join(root, "fixture.zip");
  const marker = "inert checksum test payload";
  await fs.writeFile(path.join(root, "msedgedriver.exe"), "Unsigned text fixture");
  await fs.writeFile(path.join(root, "last.txt"), marker);
  const ps = ["-NoProfile", "-NonInteractive", "-Command"];
  const { stdout } = await exec("pwsh.exe", [...ps,
    "$ErrorActionPreference='Stop'; Compress-Archive -LiteralPath 'msedgedriver.exe','last.txt' -CompressionLevel NoCompression -DestinationPath 'fixture.zip'; $PSVersionTable.PSVersion.ToString()",
  ], { cwd: root, windowsHide: true });
  const bytes = await fs.readFile(archive);
  const corrupt = Buffer.from(bytes);
  const offset = corrupt.indexOf(marker);
  assert(offset >= 0, "Uncompressed inert payload is present in the test ZIP");
  corrupt[offset] ^= 1;
  const [major, minor] = stdout.trim().split(".").map(Number);
  const validatesCrc = major > 7 || (major === 7 && minor >= 7);
  await assert.rejects(cacheEdgeDriverArchive(cache, "1.2.3.4", corrupt),
    validatesCrc ? /Expand-Archive/ : /Expand-Archive|valid Microsoft signature/);
  assert.deepEqual(await fs.readdir(cache), [], "No partial driver is visible to the next run");
  await assert.rejects(cacheEdgeDriverArchive(cache, "1.2.3.4", bytes), /valid Microsoft signature/);
  assert.deepEqual(await fs.readdir(cache), [], "Unsigned complete extraction is also withheld");
});
