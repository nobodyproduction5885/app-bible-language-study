// Group commands by their minimum inputs. Individual tools still validate content.
import { lstatSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

export const root = fileURLToPath(new URL("../", import.meta.url));
export const { scripts } = JSON.parse(readFileSync(join(root, "package.json"), "utf8"));

const manifest = "app/data/manifest.json";
const packages = "app/data/package-manifest.json";
const sources = "app/data/source-manifest.json";
const distribution = "app/data/distribution-manifest.json";
const importer = "app/tools/import-original-language-sources.mjs";
const desktop = [manifest, packages, sources, distribution, "app/data/text-editions.json"];

const standalone = [
  ["Public", [
    "scripts:list", "test:source", "test:search-generator", "test:user-annotations",
    "test:reader-settings", "ui:hygiene", "test:reliability", "test:feature-registry",
    "test:feature-profiles", "test:platform-contracts", "test:tags", "test:public-preview",
    "test:word-meaning", "test:ui",
  ]],
  ["Public server (reader content supplied separately)", ["serve", "serve:publish"]],
  ["Offline inventory (reports missing inputs)", ["test:edition-inputs"]],
  ["Native tooling", ["desktop:webdriver:prepare"]],
];

export const guarded = [
  ["Public browser test (Edge and Playwright)", ["test:interlinear:edge"], [], ["playwright-core"]],
  ["Offline edition", [
    "test", "verify", "test:static", "test:domain", "test:integrity", "test:capabilities",
    "audit", "audit:health", "inventory:refresh", "inventory:check", "sources:import", "sources:check",
    "search:generate", "search:check", "test:source-generators", "test:swete-generator",
    "test:search-contract", "test:lexical-discovery", "test:character-profiles", "test:study-sets",
    "test:language-study-phrase", "physical-packs:scenarios:check", "analysis:generate",
    "analysis:aggregate", "test:analysis", "test:interlinear", "test:physical-packs",
    "test:reader-study:contract", "test:study-sets:qualification-contract",
    "physical-packs:build", "physical-packs:check", "review:ui",
  ]],
  ["Offline browser", [
    "test:lexical-discovery:edge", "test:annotation-browser", "test:passage-writeups",
    "test:pronunciation-guide", "test:reader-settings:edge", "test:study-navigation",
    "test:character-profiles:edge", "test:study-sets:edge", "test:language-study-phrase:edge",
    "test:cleanup", "test:study-followup", "test:browser", "test:search-highlight",
    "test:browser:mobile", "test:feature-profile-browser", "test:word-meaning-focus",
    "test:study-workspace", "test:study-header-artwork", "test:reader-data-loading",
    "test:physical-packs:edge", "screenshots:public", "test:passage-writeup-drafts",
    "test:writeup-reader-selection",
  ], [manifest], ["playwright-core"]],
  ["Native desktop", [
    "test:passage-writeups:native", "desktop:prepare", "desktop:prepare:check", "desktop:dev",
    "desktop:dev:lab", "desktop:check", "desktop:test", "desktop:build",
  ], desktop],
  ["Native icons", ["desktop:icons"], ["src-tauri/icons/icon.svg"]],
];
export const groups = [...standalone, ...guarded];

const inputs = [
  [["audit"], [manifest, packages, sources]],
  [["search:check", "search:generate"], [manifest, sources, "app/data/text-editions.json", "app/data/commentaries/metadata.json"]],
  [["audit:health", "test:integrity"], [sources]],
  [["inventory:check", "inventory:refresh"], [manifest, packages, distribution]],
  [["test:source-generators", "test:swete-generator"], [importer]],
  [["test:search-contract", "test:lexical-discovery"], ["app/data/search/manifest.json"]],
  [["test:study-sets", "test:analysis", "analysis:generate"], [manifest]],
  [["analysis:aggregate"], ["app/data/analysis/word-map/bsb/", "app/data/analysis/graph/books/"]],
  [["test:interlinear"], ["app/data/language/hebrew/alphabet.json", "app/data/language/hebrew/marks.json"]],
  [["test:language-study-phrase"], [packages, "app/data/verses/bsb/john.json"]],
  [["test:character-profiles"], ["app/data/character-profiles/catalog.json", "app/data/character-profiles/relations.json"]],
  [["test:domain", "test:physical-packs"], [distribution, packages]],
  [["test:capabilities", "physical-packs:scenarios:check", "physical-packs:check", "physical-packs:build"], [packages]],
  [["test:static"], [sources, "docs/SHOWCASE_SCREENSHOTS.md", "docs/images/SCREENSHOTS.md"]],
];

// Parse only the simple commands used here. Never execute package scripts during an audit.
export function entryPoints(command) {
  const files = new Set();
  const tasks = new Set();
  for (const part of command.split("&&")) {
    const [tool, ...args] = part.trim().split(/\s+/);
    if (tool === "node") {
      const paths = args[0] === "--test" ? args.slice(1) : [args[0] === "--check" ? args[1] : args[0]];
      if (!paths.length || paths.some(path => !/^(?:\.\/)?(?:[\w-]+\/)*[\w.-]+\.[cm]?js$/.test(path))) {
        throw new Error("Unsupported Node invocation in package.json");
      }
      for (const path of paths) files.add(path.replace(/^\.\//, ""));
    } else if (tool === "npm" && (args[0] === "run" || args[0] === "test")) {
      tasks.add(args[0] === "test" ? "test" : args[1]);
    } else if (tool !== "cargo" && tool !== "tauri") {
      throw new Error("Unrecognized command in package.json");
    }
  }
  return { files, tasks };
}

export function prerequisites(name, commands = scripts, active = new Set()) {
  if (!Object.hasOwn(commands, name)) throw new Error("Unknown npm script " + name);
  if (active.has(name)) throw new Error("Circular npm script " + name);
  active.add(name);
  const { files, tasks } = entryPoints(commands[name]);
  // The full integrity audit checks every command, including native entry points.
  if (files.has("tests/integrity.mjs")) {
    for (const command of Object.values(commands)) {
      for (const file of entryPoints(command).files) files.add(file);
    }
  }
  for (const [, names, paths = []] of groups) {
    if (names.includes(name)) for (const path of paths) files.add(path);
  }
  for (const [names, paths] of inputs) {
    if (names.includes(name)) for (const path of paths) files.add(path);
  }
  for (const task of tasks) {
    for (const path of prerequisites(task, commands, active)) files.add(path);
  }
  active.delete(name);
  return files;
}

export function present(path) {
  const parts = path.split("/");
  const leaf = parts.pop();
  let current = root;
  for (const part of parts) {
    current = join(current, part);
    if (!lstatSync(current, { throwIfNoEntry: false })?.isDirectory()) return false;
  }
  if (!leaf) return true;
  const info = lstatSync(join(current, leaf), { throwIfNoEntry: false });
  return info?.isFile() && info.size > 0;
}
