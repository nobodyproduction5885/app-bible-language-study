#!/usr/bin/env node

import { inspectAnalysis, writeAnalysis } from "./analysis-contract.mjs";

function main() {
  const { summary, issues, topEdges } = inspectAnalysis();
  if (issues.length) throw new Error(issues.join("\n"));
  const { word_maps_valid: wordMapBooks, graphs_valid: graphBooks } = summary;
  const aggregateManifest = {
    schema_version: 1,
    generated_at: new Date().toISOString(),
    generator: "tools/aggregate-analysis-manifest.mjs",
    note: "Aggregated metadata from all chunked analysis runs.",
    summary: {
      word_map_books: wordMapBooks,
      graph_books: graphBooks,
      total_edges: [...topEdges.values()].reduce((sum, count) => sum + count, 0),
    },
    top_edges: [...topEdges.entries()]
      .map(([key, count]) => {
        const [source_book_id, target_book_id] = key.split("->");
        return { source_book_id, target_book_id, count };
      })
      .sort((a, b) => b.count - a.count || a.source_book_id.localeCompare(b.source_book_id))
      .slice(0, 500),
    outputs: {
      word_map_root: `data/analysis/word-map/bsb`,
      graph_root: `data/analysis/graph/books`,
      word_map_books: wordMapBooks,
      graph_books: graphBooks,
    },
  };
  writeAnalysis(new Map([["manifest.json", JSON.stringify(aggregateManifest)]]));
  console.log(JSON.stringify(aggregateManifest.summary, null, 2));
}

try {
  main();
} catch (error) {
  console.error("Analysis aggregation stopped. " + error.message);
  process.exitCode = 1;
}
