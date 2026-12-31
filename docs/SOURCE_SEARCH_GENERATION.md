# Search index preparation

The public checkout provides the [index generator](../app/tools/generate-search-indexes.mjs) and [synthetic generator tests](../tests/search-generator.mjs). Run `npm run test:search-generator` to test deterministic output, input identity and path handling without the study corpus.

For full-edition verification, use a separate offline checkout without a Git remote.

1. Match the source revisions and schema to the [data provenance notice](../NOTICE.md). Keep the licensed corpus, source manifest, indexes and notices together.
2. Run `npm run test:edition-inputs` for a list of missing prerequisites. The check looks for at least one nonempty, regular `.json` file in `app/data/character-profiles/profiles/`. It also requires the screenshot showcase (`docs/SHOWCASE_SCREENSHOTS.md`), inventory and sample image. Restore these inputs, the original-language importer, edition review records and study set only in the authorized offline copy.
3. Review the importer and generator before writing any data. Compare generated counts and digests with the offline manifest. Keep attribution attached.
4. Run `npm test` to exercise the edition checks. A successful path inventory alone establishes neither coverage nor translation correctness.

Keep all generated files and licensed material out of public commits.
