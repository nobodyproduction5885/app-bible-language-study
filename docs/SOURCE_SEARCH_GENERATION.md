# Search index preparation

The public checkout contains tooling only. Keep the licensed corpus, source manifest, indexes and notices together in a separate offline copy with no remote.

1. Match the source revisions and schema to the [data provenance notice](../NOTICE.md).
2. Review the importer in `app/tools/import-original-language-sources.mjs` and index generator in `app/tools/generate-search-indexes.mjs`. Inspect their arguments and output directories before writing data.
3. In the isolated copy compare generated counts and digests against the licensed source manifest. Keep attribution attached. Discard generated output if the inputs or schema differ.

A code check cannot establish corpus coverage, translation correctness or redistribution rights.
