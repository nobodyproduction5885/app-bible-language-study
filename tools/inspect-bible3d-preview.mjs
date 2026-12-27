#!/usr/bin/env node
/** Explicit-path, read-only producer-preview inspection; never a Reader import. */
import { readFileSync, lstatSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createVerseRangeTarget } from '../app/src/semantic-targets.js';
import { inspectBible3DPreview } from '../app/src/derived-illustration-preview.js';

const repoRoot = resolve(fileURLToPath(new URL('..', import.meta.url)));
function boundedFile(path, max) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.isSymbolicLink() || stat.size < 1 || stat.size > max) throw new Error('Input must be a bounded regular file');
  const data = readFileSync(path);
  if (data.length !== stat.size) throw new Error('Input changed during inspection');
  return data;
}
async function main(args) {
  if (args.length !== 2 || !args.every((p) => typeof p === 'string' && resolve(p) === p)) {
    console.error('Usage: node tools/inspect-bible3d-preview.mjs <absolute-manifest.json> <absolute-preview.png>');
    return 2;
  }
  const [manifestFile, imageFile] = args;
  let manifest, image, readerBook;
  try {
    manifest = JSON.parse(boundedFile(manifestFile, 128_000).toString('utf8'));
    image = boundedFile(imageFile, 8_000_000);
    readerBook = JSON.parse(boundedFile(resolve(repoRoot, 'app/data/verses/bsb/exodus.json'), 2_000_000).toString('utf8'));
  } catch (error) {
    console.error(JSON.stringify({status:'unavailable', reason:'input_read_failed', message:String(error.message).slice(0,160)}));
    return 2;
  }
  const target = createVerseRangeTarget({translation_id:'bsb',book_id:'exodus',chapter:27,verse_start:1,verse_end:8});
  const result = await inspectBible3DPreview(manifest, image, {target,translation_id:'bsb',verseBook:readerBook});
  console.log(JSON.stringify(result, null, 2));
  // A successful byte check still NEVER signals Reader display authorization.
  return result.status === 'transport_valid' && result.source_context === 'READABLE_PASSAGE_PRESENT_NOT_SOURCE_AUTHENTICATED' ? 0 : 1;
}
process.exitCode = await main(process.argv.slice(2));
