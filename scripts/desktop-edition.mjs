// An offline edition supplies data only. Executable code and notices always come from Git.
import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { lstatSync, readdirSync, readFileSync, realpathSync } from "node:fs";
import path from "node:path";

const inventoryName = "desktop-inventory.json";
const maxBytes = 16 * 1024 * 1024; // MAX_PACKAGED_DATA_BYTES in src-tauri/src/commands.rs

function requireEdition(condition, message) {
  if (!condition) throw new Error("Offline desktop edition: " + message);
}

// Never include private source paths, contents or Git diagnostics in error messages.
function inspect(operation, message = "cannot read a required directory or file.") {
  try {
    return operation();
  } catch {
    throw new Error("Offline desktop edition: " + message);
  }
}

export function parseDesktopJson(bytes) {
  // Preserve a leading BOM during decoding. The desktop reader parses the original text.
  const text = inspect(() => new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes),
    "invalid UTF-8 JSON.");
  requireEdition(!text.startsWith("\uFEFF"), "JSON must not start with a byte-order mark.");
  return inspect(() => JSON.parse(text), "invalid UTF-8 JSON.");
}

function regularFile(stat) {
  requireEdition(stat.isFile() && stat.nlink === 1, "expected a regular file without links.");
  return stat;
}

function inside(root, candidate) {
  const relative = path.relative(root, candidate);
  return !path.isAbsolute(relative) && relative !== ".." && !relative.startsWith(".." + path.sep);
}

// The npm prerequisite check uses only metadata. Content is read under the staging lock.
export function editionRoot(repo, directory) {
  requireEdition(path.isAbsolute(directory) && !/^[\\/]{2}/.test(directory),
    "set BIBLEAPP_DESKTOP_EDITION to an absolute local directory.");
  const remotes = inspect(() => execFileSync("git", ["remote"], {
    cwd: repo, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], windowsHide: true,
  }));
  requireEdition(!remotes.trim(), "use a separate checkout without Git remotes.");
  const location = path.resolve(directory);
  const volume = path.parse(location).root;
  let current = volume;
  for (const part of location.slice(volume.length).split(path.sep)) {
    current = path.join(current, part);
    requireEdition(inspect(() => lstatSync(current)).isDirectory(), "directory links and junctions are not allowed.");
  }
  const root = inspect(() => realpathSync(location));
  const code = inspect(() => realpathSync(repo));
  requireEdition(!inside(code, root) && !inside(root, code), "keep the edition separate from the checkout.");
  requireEdition(!inspect(() => lstatSync(path.join(repo, "app/data"), { throwIfNoEntry: false })),
    "remove ambiguity by using a code-only checkout without app/data.");
  const names = inspect(() => readdirSync(root));
  requireEdition(names.length === 2 && names.includes(inventoryName) && names.includes("data"),
    "the edition directory must contain only desktop-inventory.json and data/.");
  regularFile(inspect(() => lstatSync(path.join(root, inventoryName))));
  requireEdition(inspect(() => lstatSync(path.join(root, "data"))).isDirectory(), "data must be a regular directory.");
  return root;
}

function resourcePath(name) {
  const parts = name.split("/");
  return name.length <= 512 && name.startsWith("data/") && name.endsWith(".json")
    && !/^data\/physical-pack-(?:fixtures\/|scenarios\.json$)/i.test(name)
    && parts.every(part => /^[a-z0-9_-][a-z0-9_.-]*$/i.test(part) && !part.endsWith(".")
      && !/^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

export function readEdition(root, frontend) {
  const inventory = parseDesktopJson(inspect(() => readFileSync(path.join(root, inventoryName))));
  requireEdition(inventory?.kind === "bibleapp:desktop-runtime-inventory" && inventory.schemaVersion === 1
    && Array.isArray(inventory.files) && inventory.files.length === inventory.fileCount, "invalid desktop inventory.");
  const expected = new Map();
  const seen = new Set();
  const notices = new Set(["LICENSE", "NOTICE.md"]);
  for (const item of inventory.files) {
    requireEdition(typeof item?.path === "string" && !seen.has(item.path.toLowerCase()),
      "duplicate or invalid inventory path.");
    seen.add(item.path.toLowerCase());
    if (item.placement === "frontend") {
      requireEdition(!/^data[\\/]/i.test(item.path), "resource listed as frontend.");
      if (notices.delete(item.path)) {
        const notice = frontend.find(entry => entry.path === item.path);
        requireEdition(notice && notice.sha256 === item.sha256 && notice.logicalBytes === item.bytes,
          "reviewed notices differ from the checkout.");
      }
      continue;
    }
    requireEdition(item.placement === "resource" && resourcePath(item.path), "invalid resource path or placement.");
    expected.set(item.path, item);
  }
  requireEdition(!notices.size, "inventory must include LICENSE and NOTICE.md.");

  // Walk the real tree. Never use a path supplied by the inventory to open a file.
  const entries = [];
  function visit(relative) {
    const names = inspect(() => readdirSync(path.join(root, relative)));
    requireEdition(names.length > 0, "empty resource directory.");
    for (const name of names) {
      const key = relative + "/" + name;
      const file = path.join(root, key);
      const stat = inspect(() => lstatSync(file));
      if (stat.isDirectory()) {
        visit(key);
        continue;
      }
      const item = expected.get(key);
      requireEdition(item, "unexpected resource file.");
      const size = regularFile(stat).size;
      requireEdition(size > 0 && size <= maxBytes && size === item.bytes, "resource size mismatch or unsupported size.");
      const bytes = inspect(() => readFileSync(file));
      const sha256 = createHash("sha256").update(bytes).digest("hex");
      requireEdition(bytes.length === size && sha256 === item.sha256, "resource hash mismatch.");
      entries.push({ path: key, placement: "resource", bytes, logicalBytes: size, sha256 });
      expected.delete(key);
    }
  }
  visit("data");
  requireEdition(!expected.size, "missing resource file.");
  requireEdition(entries.reduce((total, entry) => total + entry.logicalBytes, 0) === inventory.resourceBytes,
    "resource byte total differs from the inventory.");
  return entries;
}
