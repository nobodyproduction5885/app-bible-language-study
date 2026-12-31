# Working on Bible Language Study

Read the [project terms](LICENSE) before sharing changes. For restricted material, ask the maintainer whether contributions are accepted before distributing modified code. Report security concerns through [the private reporting process](SECURITY.md).

1. Start from an isolated copy and record the source commit.
2. Reproduce the issue with synthetic data, starting from [this example](app/tools/generate-search-indexes.mjs) where applicable.
3. Keep changes focused. Add a regression check and update [current scope](docs/STATUS.md) if behavior changes.
4. Follow the [source checks](README.md). Run `python scripts/check-public-source.py` with Python 3.10 or later. Include the commands, observed results and anything still unverified.

Keep credentials, personal exports, local profiles, licensed datasets and generated builds out of contributions. For dependency changes, update the matching lockfile with the declared toolchain and review the resolved packages.

## Before the first commit

Use a topic branch and a pull request. Review your Git author email and use a GitHub noreply address if you want to keep it private. Keep the offline edition outside the clone. A branch on a public remote is public before its pull request is reviewed.

Install [Gitleaks 8.30.1](https://github.com/gitleaks/gitleaks/releases/tag/v8.30.1) and use Python 3.10 or later. Review the scripts before installing the optional hooks. Run these commands from the repository root. Append `--gitleaks PATH` to each command if the executable is outside PATH.

```sh
python -I tests/public-boundary.py
python -I scripts/check-public-boundary.py history
python -I scripts/install-public-hooks.py
```

The installer places a reviewed copy in the clone's Git hooks directory. It leaves unrelated hooks alone and stops for a custom hooks path or conflicting hook. Reinstall after reviewing updates to these scripts. The pre-commit hook checks the index, including force-added files. The pre-push hook refuses updates to main and checks the history of each pushed tip, including deleted files in earlier commits.

CI checks the tested commit and its ancestors with the `head` command. Use `history` for a separate audit across all local refs, including unrelated branches.

The checks reject known private paths, desktop profile records, study backups, databases, ZIP files, links, submodules, files over 2 MiB and potential secrets. Review unexpected rejections locally. If a secret was shared, revoke or rotate it first and follow [SECURITY.md](SECURITY.md). Do not paste scanner output into a public discussion.

Inspect `git diff --cached` and the full outgoing commit range yourself. These checks cannot determine redistribution rights or recognize every kind of personal information. Local hooks can be bypassed. GitHub Actions checks content only after it has reached GitHub.
