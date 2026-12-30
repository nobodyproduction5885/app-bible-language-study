"""Exercise actual Git hooks against disposable, local-only Git repositories."""
import argparse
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
        for name, content, reason in [
            ("app/data/a.json", b"{}", "private or generated"),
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
