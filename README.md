# Bible Language Study

**Application** · Source under review

Inspect a Bible study interface for comparing texts and commentary. The licensed study corpus is supplied separately.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Notices](NOTICE.md)

## Compare the Berean Standard Bible and King James Version

The [offline edition guide](docs/BEREAN.md) explains how to build both 66-book translations, the Strong’s dictionaries and separate concordances from the Berean, eBible.org and Open Scriptures downloads in a separate copy. With the edition prepared, run `node scripts/serve-berean.mjs` or open the portable Windows app.

## Try the fictional demo

With Node 24.18 or a later 24.x release, run `npm run serve` from the repository root and open the local address printed in the terminal. No package installation or study edition is needed.

1. On **No study edition found**, choose **Try the fictional demo**.
2. In *The Garden*, hover or focus **first light** for a preview, then select it to lock the definition and its match in Edition A. Escape, Clear or the passage background resumes Following. Try **quiet** for an unmatched word.
3. Find `Garden 1:1`, then search for `water`, `ὕδωρ` or `מים`. Use Tab and Enter to explore by keyboard.
4. Choose **Cite in a note**, add a practice observation and save it. Reload the page and select the citation to return to the word in its edition.
5. Choose **Export**. Open the demo in a fresh tab and use **Restore** to add the practice notes from the downloaded file.
6. Choose **Back to reader** to leave. Stop the server with Ctrl+C.

**Practice notes** use browser session storage for the current tab and profile. Export before closing the tab. Keep practice text fictional and downloaded files outside the repository. The demo accepts up to 32 notes of 600 characters each. Restoring a practice backup adds missing notes and skips duplicates.

The demo never opens the study database. **Back to reader** keeps your Stable or Lab profile and passage link. When study files are unavailable, **Open My Data** gives you the regular backup and recovery tools for the displayed profile. Choose **Back to welcome** to retry loading the edition.

## Scope and data

This repository contains the code only. The study corpus and generated indexes are external inputs with separate rights and attribution requirements.

Use fictional inputs for [search index experiments](app/tools/generate-search-indexes.mjs) in a separate workspace. Read the [source notices](NOTICE.md) and [offline preparation guide](docs/SOURCE_SEARCH_GENERATION.md) before using separately licensed data. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a later 24.x release with npm. Start in a clean checkout at the repository root. The first command groups the [package scripts](package.json) by what they need.

```sh
npm run scripts:list
npm run test:source
```

The public suite needs no package installation. The desktop permission tests require Git on your PATH to check ignore rules in a temporary repository. The suite also checks search generation, character links, settings, pack installation and rollback in memory, annotations and backup round trips. Search and character tests use fictional examples.

For optional browser checks with Microsoft Edge installed, run `npm ci --ignore-scripts`, then `npm run test:public-preview:edge` for the demo and `npm run test:interlinear:edge` to save and reopen a fictional word meaning. Run `node tests/paired-preview-browser.mjs` to check cross-translation highlights, the word summary and a citation with an invented Garden passage. All three use temporary browser profiles.

For the separate OpenBible edition, start with `npm run test:edition-inputs`. This read-only check lists missing files and exits unsuccessfully when the study data or supporting inputs are absent. See the [offline guide](docs/SOURCE_SEARCH_GENERATION.md) before running `npm test`. Some tools are absent from this checkout. The [command inventory](docs/STATUS.md#command-inventory) lists the gaps and explains when commands stop early.

Keep the licensed corpus and generated files in a separate offline copy with no remote. Corpus-dependent runs are outside this code-only edition.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[MIT](LICENSE) applies to the original project material. Third-party components retain their own terms.
