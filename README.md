# Bible Language Study

Study biblical passages alongside language references and commentary.

## Source overview

The workspace includes `app/`, `src-tauri/`, `tests/`.

See `src-tauri/Cargo.toml` for dependencies and toolchain settings.

This source snapshot is under review. Some assets, datasets and local configuration may be absent. The checks below cover selected components. Full runtime behavior remains unverified.

## Local data

Keep personal workspaces, browser profiles, credentials, backups and exports outside this checkout. Use fictional test inputs. Review changes in a separate copy before sharing. Ignore rules cannot protect tracked files.


## Source checks

- The desktop check used a separate study corpus. This code-only edition needs the matching licensed app/data directory and its notices. Use a separate offline copy without a remote for desktop builds. Keep the corpus, generated resources, private Git index and installers outside any public checkout. The public edition omits every file in app/data.
- Check Rust with cargo check --locked --manifest-path src-tauri/Cargo.toml after preparing any desktop resources. This does not produce an installer.

## License

MIT. See the root license file for the applicable terms. Third-party material retains its own terms.
