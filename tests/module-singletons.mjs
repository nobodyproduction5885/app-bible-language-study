#!/usr/bin/env node

import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

const appRoot = fileURLToPath(new URL("../app", import.meta.url));
const statefulModules = ["dom.js", "stores.js", "overlay-coordinator.js", "reader-help-button.js", "writeup-reader-selection.js"];
const versionedImports = [];

async function javascriptFiles(directory) {
  const files = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await javascriptFiles(path)));
    } else if (entry.name.endsWith(".js")) {
      files.push(path);
    }
  }
  return files;
}

const importsByModule = new Map(statefulModules.map((name) => [name, []]));
for (const file of await javascriptFiles(appRoot)) {
  const source = await readFile(file, "utf8");
  for (const [, specifier] of source.matchAll(/\b(?:from\s+|import\s*(?:\(\s*)?)["'](\.[^"']+)["']/g)) {
    const url = new URL(specifier, pathToFileURL(file));
    if (url.search || url.hash) versionedImports.push({ file, specifier });
    importsByModule.get(url.pathname.split("/").at(-1))?.push(url.href);
  }
}

for (const [moduleName, imports] of importsByModule) {
  assert(imports.length > 1, `Expected multiple runtime imports of ${moduleName}.`);
  assert.deepEqual(
    [...new Set(imports)],
    [pathToFileURL(join(appRoot, "src", moduleName)).href],
    `${moduleName} must resolve to the same canonical URL across the reader.`,
  );
}

assert.deepEqual(versionedImports, [], "Use canonical module URLs across the public runtime.");

console.log(
  JSON.stringify(
    {
      status: "ok",
      modules: Object.fromEntries(
        [...importsByModule].map(([name, imports]) => [name, imports.length]),
      ),
      versioned_imports: versionedImports.length,
      assertions: statefulModules.length + 1,
    },
    null,
    2,
  ),
);
