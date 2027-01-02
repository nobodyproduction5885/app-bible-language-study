# Bible Language Study · Current scope

Inspect a Bible study interface for comparing texts and commentary. The licensed study corpus is supplied separately.

This repository contains the code only. The study corpus and generated indexes are external inputs with separate rights and attribution requirements.

The [Berean edition guide](BEREAN.md) covers a separate 66-book BSB and KJV comparison reader with translation-specific verse search, Hebrew, Aramaic and Greek word cards, Strong’s dictionaries and a concordance. Its importer and tests read the five downloads outside the source tree.

The stable Windows Berean reader has optional [desktop backup history](DESKTOP-BACKUPS.md) for installations with local backup jobs. In My Data, **Back Up Now** saves a dated copy of notes and settings and shows when each destination finishes verification. Readers can browse earlier versions and restore notes or settings separately. The jobs, machine configuration and personal archives stay outside the repository.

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

Run `npm run scripts:list` to find public checks, local servers, offline tasks and native tools. The public server includes a [fictional browser demo](../README.md#try-the-fictional-demo). Reading Scripture requires the separate edition. Browser tests require the locked development packages and a compatible browser. Windows desktop builds also need the native toolchain and staged edition assets.

The browser offers the demo when a required startup manifest is missing (HTTP 404). It keeps parsing errors and server failures visible. During recovery, My Data can export and restore backups without starting reader navigation. The [Edge preview test](../tests/public-preview-browser.mjs) checks keyboard input, narrow layouts, profile and passage navigation, Stable and Lab backup round trips and retry behavior. The demo is separate from the Windows desktop build.

The Garden demo searches a single fictional passage and its study words. Hover and keyboard focus preview vocabulary in the Word Study side panel, which moves below the passage on narrow screens. Selecting a word locks its definition until the reader changes it or returns to Following. Each practice citation captures the passage, edition and deliberately selected wording when the editor opens. [Practice notes](../app/preview/practice.js) use a separate session storage key per profile and a demo-only backup format. The Edge test saves a note, reloads, exports, restores in a second tab and verifies that a malformed file and an interrupted save preserve the existing note.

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

Save the inventory and all JSON resources as UTF-8 without a leading byte-order mark (BOM). Both preparation and verification reject invalid JSON or encoding without printing file excerpts. Staging preserves the original resource bytes.

### Using a separate edition directory

To reuse an authorized, reviewed desktop build, place its `.desktop-dist/desktop-inventory.json` and a copy of its `.desktop-resources/data/` directory together in a dedicated folder outside the checkout. Include only those two entries. Keep the inventory and resources private. Verify their provenance independently. File hashes alone cannot establish permission to use an edition.

Use a separate Git checkout without remotes or an `app/data` directory. In a fresh PowerShell session, substitute the absolute local path to the edition folder.

```powershell
$env:BIBLEAPP_DESKTOP_EDITION = 'D:\Offline\ReviewedEdition'
npm run desktop:prepare
npm run desktop:prepare:check
Remove-Item Env:BIBLEAPP_DESKTOP_EDITION
```

With the variable set, desktop preparation, verification, development and build commands use the external resources. The tool compares the inventory with the checkout's `LICENSE` and `NOTICE.md` and checks each resource's path, byte count and SHA-256 hash. It accepts UTF-8 JSON files up to 16 MiB each. Missing or extra files, links, case collisions and mismatches stop staging. The code and notices come from the checkout. Other offline tools still require their usual inputs.

With the variable unset, preparation retains the existing tracked-file workflow in an offline copy. Never force-add edition files to the public repository.

### Recovery

`npm run desktop:prepare` claims `.local-state/desktop-staging` before reading the files to stage. A second preparation stops while the first holds that workspace. If inputs change during preparation, wait for the current run to finish and run preparation again.

The tool writes and verifies both new directories in the workspace before replacing the current build. A write failure leaves the existing build in place. If replacement or final verification fails, the tool tries to reverse the directory moves.

If staging and cleanup both fail, the error report includes both causes. If only cleanup fails, the new build is installed and verified. In both cases the command exits unsuccessfully so automated builds stop for recovery.

The two directories move separately. An abrupt shutdown or a blocked rollback can leave staging incomplete. If the workspace remains, preparation and `npm run desktop:prepare:check` stop to protect it.

1. Confirm no staging process is running. Keep the workspace, `.desktop-dist` and `.desktop-resources` private. Any of them may contain licensed material.
2. Preserve the entire workspace in a separate secure offline location before retrying. It may contain `previous-frontend` and `previous-resource` backups. Leave other files in `.local-state` alone.
3. Once the staging workspace has been moved aside, rebuild from the same authorized inputs and run `npm run desktop:prepare:check`. Keep the recovery copy until verification succeeds.

## Test references

- [Desktop staging](../tests/desktop-staging.mjs) uses fictional edition files in temporary Git repositories. It checks file placement, inventory hashes, notices, unsafe paths, failed writes, replacement and rollback. The full `desktop:check` command still needs a staged offline edition. Keep study files out of the public checkout.
- [Native command permissions](../tests/native-app-command-acl.mjs) compare the nine reviewed commands across the Rust build, handler and permission files. Git ignores only the generated permissions for those commands. Review any new generated file before updating the list.
- [Window access checks](../tests/native-acl-denial-contracts.mjs) and [WebDriver input tests](../tests/desktop-webdriver-input.mjs) use local fixtures. The public suite does not launch the installed desktop application or verify live IPC.
- [`tests/desktop-uninstall-preservation.test.mjs`](../tests/desktop-uninstall-preservation.test.mjs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
