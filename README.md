# Bible Language Study

**Application** · Source under review

Inspect a Bible study interface for comparing texts and commentary. The licensed study corpus is supplied separately.

[Current scope](docs/STATUS.md) · [Security](SECURITY.md) · [Contributing](CONTRIBUTING.md) · [Notices](NOTICE.md)

## Try a small example

Start with [`app/tools/generate-search-indexes.mjs`](app/tools/generate-search-indexes.mjs).

Inspect the index inputs without attaching a live corpus. Read the [source notices](NOTICE.md) and [offline preparation guide](docs/SOURCE_SEARCH_GENERATION.md) before using separately licensed data.

## Scope and data

This repository contains the code only. The study corpus and generated indexes are external inputs with separate rights and attribution requirements.

Use fictional inputs in a separate workspace. Keep credentials, personal data, exports and backups outside the checkout.

## Check the source

Use Node 24.18 or a later 24.x release with npm. Start in a clean checkout at the repository root. The first command groups the [package scripts](package.json) by what they need.

```sh
npm run scripts:list
npm run test:source
```

The public suite needs no package installation. The desktop permission tests require Git on your PATH to check ignore rules in a temporary repository. The suite also checks search generation, character links, settings, pack installation and rollback in memory, annotations and backup round trips. Search and character tests use fictional examples.

For an optional browser check with Microsoft Edge installed, run `npm ci --ignore-scripts` followed by `npm run test:interlinear:edge`. It saves a fictional word meaning and reopens the passage in a temporary browser profile.

For the full edition, start with `npm run test:edition-inputs`. This read-only check lists missing files and exits unsuccessfully when the study data or supporting inputs are absent. See the [offline guide](docs/SOURCE_SEARCH_GENERATION.md) before running `npm test`. Some tools are absent from this checkout. The [command inventory](docs/STATUS.md#command-inventory) lists the gaps and explains when commands stop early.

Keep the licensed corpus and generated files in a separate offline copy with no remote. Corpus-dependent runs are outside this code-only edition.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[MIT](LICENSE) applies to the original project material. Third-party components retain their own terms.
