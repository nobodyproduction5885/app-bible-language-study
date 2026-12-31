# Bible Language Study · Current scope

Inspect a Bible study interface for comparing texts and commentary. The licensed study corpus is supplied separately.

This repository contains the code only. The study corpus and generated indexes are external inputs with separate rights and attribution requirements.

## Validation boundaries

Start with the [source instructions](../README.md) and the [example or implementation](../app/tools/generate-search-indexes.mjs). Compare the observed result with the expected behavior before relying on it.

Keep the licensed corpus and generated files in a separate offline copy with no remote. Corpus-dependent runs are outside this code-only edition.

Run `python scripts/check-public-source.py` with Python 3.10 or later for an offline link and inventory check. It does not install dependencies, start a service or validate application behavior.

## Roadmap and limits

The status labels below come from source or project notes. A TODO records an idea without a delivery date or commitment.

- **External input** · The separately licensed corpus is intentionally omitted. [Source](../app/tools/generate-search-indexes.mjs)

## Public and offline checks

The required `reader-smoke` job runs `npm run test:source` against public code and synthetic data. This covers invalid relationships, ambiguous text matches, pack recovery and shared module URLs. The [Edge regression test](../tests/interlinear-source-browser.mjs) separately checks editing and reopening a token in the interlinear view. The full `npm test` command retains its static, browser and mobile stages.

The offline edition also needs the licensed catalog, relations, shards, verse data, original-language importer, review records, study set and screenshot inventory. The [prerequisite check](../tests/edition-inputs.mjs) lists representative required files without reading their contents. See the [offline procedure](SOURCE_SEARCH_GENERATION.md). Full-edition validation remains open.

## Command inventory

Run `npm run scripts:list` to find public checks, local servers, offline tasks and native tools. The servers can serve the public shell, but a reading session needs the separate edition. Browser tests require the locked development packages and a compatible browser. Windows desktop builds also need the native toolchain and staged edition assets.

The following six entry points are absent from the public checkout. Their intended distribution is still under review.

| Missing file | Direct npm commands |
| --- | --- |
| `app/tools/import-original-language-sources.mjs` | `sources:import`, `sources:check` |
| `app/tools/run-desktop-e2e.mjs` | `desktop:test`, `test:passage-writeups:native` |
| `app/scripts/reader-study-qualification.mjs` | `test:reader-study:contract` |
| `app/scripts/study-sets-qualification.mjs` | `test:study-sets:qualification-contract` |
| `app/tools/build-physical-pack-fixtures.mjs` | `physical-packs:build`, `physical-packs:check` |
| `tools/capture-owner-ui-review.mjs` | `review:ui` |

The [prerequisite check](../scripts/check-inputs.mjs) runs before the affected npm commands. It checks entry points, nested tasks and selected inputs without opening study files. Each tool still validates its own content and platform requirements. The public tests flag new missing entry points. The full integrity audit requires every entry point, including the six above.

## Offline analysis

Use an authorized offline copy for these commands. The edition manifest defines the expected books.

- `npm run analysis:generate` checks the verse, Strong’s and cross-reference sources for every selected book. It prepares the results in memory before writing. A missing source or invalid result stops the run without replacing earlier files. Explicit `--books` or `--chunk-size` and `--chunk-index` selections that cover only part of the edition update book files and leave edition totals alone.
- `npm run test:analysis` requires a valid BSB word map and graph for every expected book. It reports missing, invalid and unexpected outputs.
- `npm run analysis:aggregate` runs the same coverage checks before replacing the analysis manifest.

The [public regressions](../tests/analysis-source.test.mjs) use temporary fictional editions. They check incomplete inputs and preservation of previous results. They do not establish coverage of a licensed edition.

## Desktop staging and recovery

Use an authorized offline copy with no Git remote for a full edition. Keep the application closed while replacing staged output. Allow space for both the current build and the new one.

`npm run desktop:prepare` claims `.local-state/desktop-staging` before reading the files to stage. A second preparation stops while the first holds that workspace. If inputs change during preparation, wait for the current run to finish and run preparation again.

The tool writes and verifies both new directories in the workspace before replacing the current build. A write failure leaves the existing build in place. If replacement or final verification fails, the tool tries to reverse the directory moves.

If staging and cleanup both fail, the error report includes both causes. If only cleanup fails, the new build is installed and verified. In both cases the command exits unsuccessfully so automated builds stop for recovery.

The two directories move separately. An abrupt shutdown or a blocked rollback can leave staging incomplete. If the workspace remains, preparation and `npm run desktop:prepare:check` stop to protect it.

1. Confirm no staging process is running. Keep the workspace, `.desktop-dist` and `.desktop-resources` private. Any of them may contain licensed material.
2. Preserve the entire workspace in a separate secure offline location before retrying. It may contain `previous-frontend` and `previous-resource` backups. Leave other files in `.local-state` alone.
3. Once the staging workspace has been moved aside, rebuild from the same authorized inputs and run `npm run desktop:prepare:check`. Keep the recovery copy until verification succeeds.

## Test references

- [Desktop staging](../tests/desktop-staging.mjs) uses fictional edition files in temporary Git repositories. It checks file placement, inventory hashes, notices, unsafe paths, failed writes, replacement and rollback. The full `desktop:check` command still needs a staged offline edition. Keep study files out of the public checkout.
- [Native command permissions](../tests/native-app-command-acl.mjs) compare the eight reviewed commands across the Rust build, handler and permission files. Git ignores only the generated permissions for those commands. Review any new generated file before updating the list.
- [Window access checks](../tests/native-acl-denial-contracts.mjs) and [WebDriver input tests](../tests/desktop-webdriver-input.mjs) use local fixtures. The public suite does not launch the installed desktop application or verify live IPC.
- [`tests/desktop-uninstall-preservation.test.mjs`](../tests/desktop-uninstall-preservation.test.mjs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
