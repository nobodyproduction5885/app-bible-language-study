import { lstatSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const app = fileURLToPath(new URL("../", import.meta.url));

export function validId(id) {
  return typeof id === "string" && /^[a-z0-9]+(?:[_-][a-z0-9]+)*$/.test(id);
}

function directory(name) {
  let path = app;
  for (const part of ["data", ...name.split("/").filter(Boolean)]) {
    path = join(path, part);
    const info = lstatSync(path, { throwIfNoEntry: false });
    if (info && !info.isDirectory()) throw new Error("Linked or invalid analysis directory: " + name);
  }
  return path;
}

function filePath(name) {
  const parts = name.split("/");
  const leaf = parts.pop();
  const path = join(directory(parts.join("/")), leaf);
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (info && (!info.isFile() || info.nlink > 1)) throw new Error("Linked or invalid file: " + name);
  return path;
}

export function readJson(name) {
  const path = filePath(name);
  try {
    return JSON.parse(readFileSync(path, "utf8"));
  } catch {
    // Syntax errors can include excerpts from offline data.
    throw new Error("Missing, unreadable or invalid JSON: " + name);
  }
}

export function editionBooks() {
  const books = readJson("manifest.json")?.books;
  if (!Array.isArray(books) || !books.length || books.some(book => !validId(book?.id))
      || new Set(books.map(book => book.id)).size !== books.length) {
    throw new Error("manifest.json must contain a nonempty list of unique, valid book IDs.");
  }
  return new Map(books.map(book => [book.id, book]));
}

// Resolve every destination before creating directories or replacing earlier results.
export function writeAnalysis(outputs) {
  const files = [...outputs].map(([name, text]) => [filePath("analysis/" + name), text]);
  for (const [path, text] of files) {
    mkdirSync(dirname(path), { recursive: true });
    writeFileSync(path, text + "\n");
  }
}

function record(value) {
  return value && typeof value === "object" && !Array.isArray(value);
}

export function validWordMap(data, id) {
  if (data?.book?.id !== id || !record(data.chapters)) return false;
  let count = 0;
  for (const chapter of Object.values(data.chapters)) {
    if (!record(chapter)) return false;
    for (const spans of Object.values(chapter)) {
      if (!Array.isArray(spans)) return false;
      for (const span of spans) {
        if (!Array.isArray(span) || span.length < 6 ||
            !Number.isInteger(span[2]) || !Number.isInteger(span[3]) ||
            span[2] < 0 || span[3] <= span[2] || !["hebrew", "greek"].includes(span[5])) return false;
        count++;
      }
    }
  }
  return count > 0;
}

export function validGraph(data, id, books) {
  if (data?.book?.id !== id || !Number.isInteger(data.verse_count) || data.verse_count <= 0 ||
      !Number.isInteger(data.edge_count) || data.edge_count < 0 || !Array.isArray(data.outbound_edges)) return false;
  let count = 0;
  for (const edge of data.outbound_edges) {
    if (!books.has(edge?.target_book_id) || !Number.isInteger(edge.count) || edge.count < 0) return false;
    count += edge.count;
  }
  return count === data.edge_count;
}

export function inspectAnalysis() {
  const books = editionBooks();
  const summary = { books_expected: books.size, books_with_data: 0, word_maps_valid: 0, word_maps_invalid: 0, graphs_valid: 0, graphs_invalid: 0 };
  const issues = [];
  const topEdges = new Map();
  const complete = new Set(books.keys());
  for (const [folder, key, validate] of [
    ["analysis/word-map/bsb", "word_maps", validWordMap],
    ["analysis/graph/books", "graphs", validGraph],
  ]) {
    const dir = directory(folder);
    const files = lstatSync(dir, { throwIfNoEntry: false }) ? readdirSync(dir) : [];
    const names = new Set(files.filter(name => name.endsWith(".json")));
    for (const id of books.keys()) {
      const filename = id + ".json";
      const path = folder + "/" + filename;
      try {
        if (!names.delete(filename)) throw new Error("Missing " + path);
        const data = readJson(path);
        if (!validate(data, id, books)) throw new Error("Invalid " + path);
        summary[key + "_valid"]++;
        if (key === "graphs") {
          for (const edge of data.outbound_edges) {
            const pair = id + "->" + edge.target_book_id;
            topEdges.set(pair, (topEdges.get(pair) || 0) + edge.count);
          }
        }
      } catch (error) {
        issues.push(error.message);
        summary[key + "_invalid"]++;
        complete.delete(id);
      }
    }
    if (names.size) {
      summary[key + "_invalid"] += names.size;
      issues.push(folder + " contains " + names.size + " unexpected JSON file(s).");
    }
  }
  summary.books_with_data = complete.size;
  return { summary, issues, topEdges };
}
