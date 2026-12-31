#!/usr/bin/env node

import { parseArgs } from "node:util";
import { editionBooks, readJson, validGraph, validId, validWordMap, writeAnalysis } from "./analysis-contract.mjs";

function source(name, bookId, field) {
  const data = readJson(name);
  const rows = data?.[field];
  if ((data?.book?.id != null && data.book.id !== bookId) || !rows ||
      typeof rows !== "object" || Array.isArray(rows) || !Object.keys(rows).length) {
    throw new Error("Invalid or empty analysis source: " + name);
  }
  return data;
}

function mapTokenSpans(verseText, rawTokens) {
  const spans = [];
  let cursor = 0;
  const text = String(verseText || "");
  (rawTokens || []).forEach((raw) => {
    const strongTokenIndex = raw?.[0] ?? null;
    const english = String(raw?.[1] || "").trim();
    if (!english) return;
    let start = text.indexOf(english, cursor);
    if (start < 0) start = text.indexOf(english);
    if (start < 0) return;
    const end = start + english.length;
    if (spans.some((span) => start < span[3] && end > span[2])) return;
    spans.push([strongTokenIndex, strongTokenIndex, start, end, raw?.[3] || null, raw?.[2] || null]);
    cursor = end;
  });
  return spans;
}

function generateWordMapBook({ translationId, bookId, generatedAt }) {
  const verseBook = source(`verses/${translationId}/${bookId}.json`, bookId, "chapters");
  const strongsBook = source(`strongs/${translationId}/books/${bookId}.json`, bookId, "chapters");
  const chapters = {};

  Object.keys(verseBook?.chapters || {})
    .sort((a, b) => Number(a) - Number(b))
    .forEach((chapter) => {
      const verseRows = {};
      const verses = verseBook.chapters?.[chapter] || {};
      Object.keys(verses)
        .sort((a, b) => Number(a) - Number(b))
        .forEach((verse) => {
          const spans = mapTokenSpans(verses[verse], strongsBook?.chapters?.[chapter]?.[verse] || []);
          if (spans.length) verseRows[verse] = spans;
        });
      if (Object.keys(verseRows).length) chapters[chapter] = verseRows;
    });

  return {
    schema_version: 1,
    generated_at: generatedAt,
    source: {
      verse_path: `data/verses/${translationId}/${bookId}.json`,
      strongs_path: `data/strongs/${translationId}/books/${bookId}.json`,
    },
    span_schema: ["strong_token_index", "source_token_index", "start_offset", "end_offset", "strong_code", "language"],
    book: verseBook.book || { id: bookId },
    chapters,
  };
}

function generateGraphBook({ bookId, generatedAt, bookMeta }) {
  const crossrefs = source(`crossrefs/${bookId}.json`, bookId, "verses");
  const edgeCounts = new Map();

  Object.values(crossrefs?.verses || {}).forEach((entry) => {
    [...(entry?.cross_references || []), ...(entry?.treasury || [])].forEach((target) => {
      const targetBookId = target?.book_id;
      if (!targetBookId) return;
      edgeCounts.set(targetBookId, (edgeCounts.get(targetBookId) || 0) + 1);
    });
  });

  return {
    schema_version: 1,
    generated_at: generatedAt,
    source: { crossrefs_path: `data/crossrefs/${bookId}.json` },
    book: {
      id: bookMeta?.id || bookId,
      name: bookMeta?.name || bookId,
      osis: bookMeta?.osis || null,
    },
    verse_count: Object.keys(crossrefs?.verses || {}).length,
    edge_count: [...edgeCounts.values()].reduce((sum, count) => sum + count, 0),
    outbound_edges: [...edgeCounts.entries()]
      .map(([target_book_id, count]) => ({ target_book_id, count }))
      .sort((a, b) => b.count - a.count || a.target_book_id.localeCompare(b.target_book_id)),
  };
}

function main() {
  const { values } = parseArgs({
    options: {
      books: { type: "string" },
      "chunk-size": { type: "string" },
      "chunk-index": { type: "string" },
      translation: { type: "string", default: "bsb" },
    },
  });

  const books = editionBooks();
  if (!validId(values.translation)) throw new Error("Invalid translation ID.");
  const chunkSize = values["chunk-size"] === undefined ? null : Number(values["chunk-size"]);
  const chunkIndex = Number(values["chunk-index"] ?? 0);
  if ((chunkSize !== null && (!Number.isSafeInteger(chunkSize) || chunkSize <= 0)) ||
      !Number.isSafeInteger(chunkIndex) || chunkIndex < 0 || (!chunkSize && chunkIndex)) {
    throw new Error("Invalid chunk selection.");
  }
  const requested = values.books === undefined ? [...books.keys()] :
    [...new Set(values.books.split(",").map(id => id.trim()))];
  if (requested.some(id => !books.has(id))) throw new Error("Unknown book selection.");
  const start = chunkSize ? chunkIndex * chunkSize : 0;
  const selectedBooks = chunkSize ? requested.slice(start, start + chunkSize) : requested;
  if (!selectedBooks.length) throw new Error("No books selected.");

  // Keep serialized results in memory so a bad late book cannot replace earlier files.
  const generatedAt = new Date().toISOString();
  const outputs = new Map();
  const graphTotals = new Map();
  for (const bookId of selectedBooks) {
    const wordMap = generateWordMapBook({ translationId: values.translation, bookId, generatedAt });
    const graph = generateGraphBook({ bookId, generatedAt, bookMeta: books.get(bookId) });
    if (!validWordMap(wordMap, bookId)) throw new Error("Invalid or empty word map for " + bookId);
    if (!validGraph(graph, bookId, books)) throw new Error("Invalid graph for " + bookId);
    outputs.set(`word-map/${values.translation}/${bookId}.json`, JSON.stringify(wordMap));
    outputs.set(`graph/books/${bookId}.json`, JSON.stringify(graph));
    for (const edge of graph.outbound_edges) {
      const key = `${bookId}->${edge.target_book_id}`;
      graphTotals.set(key, (graphTotals.get(key) || 0) + edge.count);
    }
  }

  const graphSummary = {
    schema_version: 1,
    generated_at: generatedAt,
    books_processed: selectedBooks.length,
    top_edges: [...graphTotals.entries()]
      .map(([key, count]) => {
        const [source_book_id, target_book_id] = key.split("->");
        return { source_book_id, target_book_id, count };
      })
      .sort((a, b) => b.count - a.count || a.source_book_id.localeCompare(b.source_book_id))
      .slice(0, 200),
  };

  const analysisManifest = {
    schema_version: 1,
    generated_at: generatedAt,
    generator: "tools/generate-analysis-packs.mjs",
    parameters: {
      translation: values.translation,
      books: selectedBooks,
      chunk_size: chunkSize,
      chunk_index: chunkIndex,
    },
    outputs: {
      word_map_books: selectedBooks.length,
      graph_books: selectedBooks.length,
      word_map_root: `data/analysis/word-map/${values.translation}`,
      graph_root: "data/analysis/graph/books",
      graph_summary: "data/analysis/graph/summary.json",
    },
  };

  // Explicit subsets can refresh book files but cannot replace edition-wide totals.
  if (selectedBooks.length === books.size) {
    outputs.set("graph/summary.json", JSON.stringify(graphSummary));
    outputs.set("manifest.json", JSON.stringify(analysisManifest));
  }
  writeAnalysis(outputs);
  console.log(JSON.stringify({
    status: "ok",
    selected_books: selectedBooks.length,
    word_map_books: selectedBooks.length,
    graph_books: selectedBooks.length,
    chunk_size: chunkSize,
    chunk_index: chunkIndex,
  }, null, 2));
}

try {
  main();
} catch (error) {
  console.error("Analysis generation stopped. " + error.message);
  process.exitCode = 1;
}
