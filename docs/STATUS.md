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

## Test references

- [`tests/desktop-uninstall-preservation.test.mjs`](../tests/desktop-uninstall-preservation.test.mjs)

## Reporting results

Record the commit, operating system, tool versions, exact command and observed output. Distinguish source checks from interactive use, installation and release qualification. Mark checks that require unavailable inputs as unverified.
