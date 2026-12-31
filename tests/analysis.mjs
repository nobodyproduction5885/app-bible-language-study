#!/usr/bin/env node

import { inspectAnalysis } from "../app/tools/analysis-contract.mjs";

try {
  const { summary, issues } = inspectAnalysis();
  console.log(JSON.stringify({ summary, issues }, null, 2));
  if (issues.length || !summary.books_with_data || summary.books_with_data !== summary.books_expected) {
    process.exitCode = 1;
  }
} catch (error) {
  console.error("Analysis check stopped. " + error.message);
  process.exitCode = 1;
}
