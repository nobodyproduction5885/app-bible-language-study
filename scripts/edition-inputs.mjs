// Inventory only. Never copy, parse or print private edition content.
import { lstatSync, readdirSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { extname, join } from "node:path";

const root = fileURLToPath(new URL("../", import.meta.url));
export const requirements = {
  "Study data": [
    "app/data/manifest.json", "app/data/package-manifest.json", "app/data/source-manifest.json",
    "app/data/text-editions.json", "app/data/verses/bsb/john.json", "app/data/verses/kjv/john.json",
    "app/data/search/manifest.json", "app/data/commentaries/metadata.json",
  ],
  "Character profiles": [
    "app/data/character-profiles/catalog.json", "app/data/character-profiles/relations.json",
    "app/data/character-profiles/mentions/john.json", "app/data/character-profiles/profiles/*.json",
    "docs/source-review/character-profile-coverage.json",
  ],
  "Edition tooling and supporting material": [
    "app/tools/import-original-language-sources.mjs", "docs/study-sets/parables-of-jesus.study-set.json",
    "docs/SHOWCASE_SCREENSHOTS.md", "docs/images/SCREENSHOTS.md", "docs/images/reader.png",
  ],
};
function nonemptyFile(path) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  return info?.isFile() && info.size > 0;
}

export function present(name, base = root) {
  const parts = name.split("/");
  const leaf = parts.pop();
  let path = base;
  for (const part of parts) {
    path = join(path, part);
    // lstat rejects linked parents before we list or inspect their children.
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  if (!leaf) return true;
  if (leaf === "*.json") {
    return readdirSync(path).some(file => extname(file) === ".json" && nonemptyFile(join(path, file)));
  }
  return nonemptyFile(join(path, leaf));
}
