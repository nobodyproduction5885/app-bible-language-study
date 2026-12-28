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

Use Node 24.18 or a compatible later 24.x release and npm. See [package scripts](package.json) for the available checks. Start in a clean checkout at the repository root.

```sh
npm ci --ignore-scripts
npm run test:source
```

The source suite checks the index generator syntax, reader settings, feature registry, platform adapters, annotations and backup round trips. The full `npm run test:static` suite also needs the study data, including the character catalog.

Keep the licensed corpus and generated files in a separate offline copy with no remote. Corpus-dependent runs are outside this code-only edition.

These checks cover selected components. See [validation boundaries](docs/STATUS.md) before using the results to assess a release.

## License

[MIT](LICENSE) applies to the original project material. Third-party components retain their own terms.
