"""Exercise actual Git hooks against disposable, local-only Git repositories."""
import argparse
import json
import os
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

ROOT = Path(__file__).resolve().parents[1]


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--gitleaks", default="gitleaks")
    scanner = shutil.which(parser.parse_args().gitleaks)
    if not scanner:
        sys.exit("Gitleaks required")
    with tempfile.TemporaryDirectory() as folder:
        work = Path(folder, "source")
        work.mkdir()
        env = {k: v for k, v in os.environ.items() if not k.startswith("GIT_")}
        env.update(GIT_CONFIG_GLOBAL=os.devnull, GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="file")

        def git(*args, rejected=None):
            result = subprocess.run(["git", *args], cwd=work, env=env, text=True,
                                    stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            if rejected:
                if not result.returncode or rejected not in result.stdout:
                    raise AssertionError(f"Expected rejection from {args[0]} for {rejected}")
            elif result.returncode:
                raise AssertionError(f"Unexpected failure from {args[0]}")

        def stage(name, content):
            file = work / name
            file.parent.mkdir(parents=True, exist_ok=True)
            file.write_bytes(content)
            git("add", "-f", "--", name)

        git("init", "-b", "main")
        git("config", "user.email", "test@example.invalid")
        git("config", "user.name", "Fixture")
        git("init", "--bare", "../destination.git")
        git("remote", "add", "origin", "../destination.git")
        stage(".gitignore", b"app/data/\n")
        git("commit", "-m", "Clean")
        # Prepare a branch containing a synthetic secret that disappears at its tip.
        git("switch", "-c", "unsafe")
        dummy = b"gh" + b"p_" + b"AbcDef123456" * 3 + b"\n"
        stage("example.txt", dummy)
        git("commit", "-m", "Synthetic test")
        git("rm", "example.txt")
        git("commit", "-m", "Remove fixture")
        git("switch", "main")
        subprocess.run([sys.executable, "-I", str(ROOT / "scripts/install-public-hooks.py"),
                        "--gitleaks", scanner], cwd=work, env=env, check=True)
        git("push", "origin", "main", rejected="topic branch")
        git("push", "origin", "unsafe", rejected="possible secret")
        git("switch", "-c", "safe")
        # The unrelated unsafe branch must not fail the candidate check.
        def check_head(should_pass):
            result = subprocess.run([sys.executable, "-I", str(ROOT / "scripts/check-public-boundary.py"),
                                     "head", "--gitleaks", scanner], cwd=work, env=env,
                                    text=True, stdout=subprocess.PIPE, stderr=subprocess.STDOUT)
            if should_pass and result.returncode:
                raise AssertionError("A different branch blocked the clean candidate")
            if not should_pass and (not result.returncode or "possible secret" not in result.stdout):
                raise AssertionError("Deleted fixture in candidate history went undetected")

        check_head(True)
        git("switch", "unsafe")
        check_head(False)
        git("switch", "safe")
        def native(profile, store):
            return json.dumps({"schema_version": 1, "profile_id": profile, "store_id": store,
                               "updated_unix_ms": 1, "value": {"example": "fiction"}}).encode()

        for name, content, reason in [
            ("user-data/stable/workspace.json", b"{}", "private or generated"),
            ("copy/user-data/lab/importBackups.json", b"{}", "private or generated"),
            ("copied.txt", native("stable", "workspace"), "native study profile"),
            ("copy.json", native("lab", "importBackups"), "native study profile"),
            ("Bible Language Study Backups/Tools/example.py", b"fixture", "private or generated"),
            ("Before restores/selected/extra", b"fixture", "private or generated"),
            ("external/reader_cloud.json", b"{}", "private or generated"),
            ("moved/reader_backup.py", b"fixture", "private or generated"),
            ("moved/OneDrive status.txt", b"fixture", "private or generated"),
            ("moved/Manual backup status.json", b"{}", "private or generated"),
            ("moved/Reader operation.lock", b"", "private or generated"),
            ("copy.txt", b'{"started":1,"locations":{"primary":{},"secondary":{},"cloud":{}}}',
             "desktop backup report"),
            ("leveldb/CURRENT", b"fixture", "private or generated"),
            ("loose/000001.ldb", b"fixture", "credential, archive"),
            ("copied-result.txt", b'{"kind":"Notes","source":"example","version":1,"time":0,"outcome":"test"}',
             "desktop restore report"),
            ("app/data/a.json", b"{}", "private or generated"),
            ("downloads/bsb_tables.tsv", b"fiction", "private or generated"),
            ("sources/strongs-greek-dictionary.js", b"fiction", "private or generated"),
            ("copy/data/verses/example/garden.json", b"{}", "private or generated"),
            ("copy/data/lexicon/example/0000.json", b"{}", "private or generated"),
            ("example.json", b'{"translation":{},"chapters":{},"word_links":{}}', "generated Bible"),
            ("forms.txt", b'{"G1":["example","sample","greek"]}', "generated Bible"),
            ("search.json", b'{"book_id":"garden","translation_id":"sample","terms":{}}', "generated Bible"),
            ("renamed.json", b'{"entries":{"X":{"strong_code":"X","uses":[],"kjv_uses":[]}}}', "generated Bible"),
            (".local-state/desktop-staging/previous-resource/data/sample.json", b"{}", "private or generated"),
            ("Exports/entry.txt", b"fiction", "private or generated"),
            (".env.production", b"fixture", "credential, archive"),
            ("renamed.txt", b'{"kind":"bibleapp:user-data"}', "exported study backup"),
            ("not-a-db.txt", b"SQLite format 3\0", "database or ZIP"),
            ("fixture.txt", dummy, "possible secret"),
        ]:
            stage(name, content)
            (work / name).write_bytes(b"clean working tree copy")
            git("commit", "-m", "Should fail", rejected=reason)
            git("restore", "--staged", "--", name)
        stage("sample.md", b"Fictional example\n")
        git("commit", "-m", "Public source")
        git("push", "origin", "safe")
        print("Local public boundary tests passed.")


if __name__ == "__main__":
    main()
