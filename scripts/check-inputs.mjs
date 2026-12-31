import { createRequire } from "node:module";
import { groups, prerequisites, present, root, scripts } from "./npm-scripts.mjs";
import { editionRoot } from "./desktop-edition.mjs";

const require = createRequire(import.meta.url);

function installed(name) {
  try {
    require.resolve(name + "/package.json");
    return true;
  } catch {
    return false;
  }
}

function check(name) {
  const edition = process.env.BIBLEAPP_DESKTOP_EDITION;
  const staging = ["desktop:prepare", "desktop:prepare:check", "desktop:check", "desktop:dev", "desktop:dev:lab", "desktop:build"];
  const external = edition !== undefined && staging.includes(name) ? editionRoot(root, edition) : null;
  const missing = [...prerequisites(name)].filter(path =>
    external && path.startsWith("app/data/") ? !present(path.slice(4), external) : !present(path));
  const packages = groups.flatMap(([, names, , dependencies = []]) => names.includes(name) ? dependencies : []);
  if (name === "test" || name === "verify") packages.push("playwright-core");
  if (/\btauri (?:icon|dev|build)\b/.test(scripts[name])) packages.push("@tauri-apps/cli");
  const dependencies = packages.filter(pkg => !installed(pkg));
  if (!missing.length && !dependencies.length) return;
  process.exitCode = 1;
  console.error(name + " stopped before running. Missing or invalid prerequisites");
  for (const path of missing) console.error("  " + path);
  if (dependencies.length) console.error("Install " + dependencies.join(", ") + " with npm ci --ignore-scripts.");
  if (missing.length) console.error("Keep edition inputs in a separate authorized offline copy without a Git remote.");
  console.error("For the public source checks, run npm run test:source.");
}

if (process.argv[2] === "--list") {
  for (const [label, names] of groups) {
    console.log(label);
    for (const name of names) console.log("  " + name);
  }
} else {
  check(process.env.npm_lifecycle_event);
}
