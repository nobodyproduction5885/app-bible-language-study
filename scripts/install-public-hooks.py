"""Install a reviewed snapshot of the public checks for this Git clone."""
import argparse
from pathlib import Path
import shlex
import shutil
import subprocess
import sys

MARKER = "# Bible Language Study public checks v1"


def git(*args):
    return subprocess.check_output(["git", *args], text=True).strip()


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--gitleaks", default="gitleaks")
    args = parser.parse_args()
    scanner = shutil.which(args.gitleaks)
    if not scanner:
        sys.exit("Install Gitleaks 8.30.1 or provide --gitleaks PATH.")
    if subprocess.run(["git", "config", "--get", "core.hooksPath"],
                      stdout=subprocess.DEVNULL).returncode != 1:
        sys.exit("Custom hooksPath detected. Integrate the checks manually.")
    hooks = Path(git("rev-parse", "--git-common-dir")).resolve() / "hooks"
    hooks.mkdir(exist_ok=True)
    source = Path(__file__).with_name("check-public-boundary.py")
    snapshot = hooks / "bible-public-boundary.py"
    scripts = {"pre-commit": "index", "pre-push": "push"}
    for hook in scripts:
        path = hooks / hook
        if path.is_symlink() or (path.exists() and
                not path.read_bytes().startswith(("#!/bin/sh\n" + MARKER + "\n").encode())):
            sys.exit(f"Refusing to replace an existing {hook} hook.")
    if snapshot.is_symlink() or (snapshot.exists() and not snapshot.read_bytes().startswith(
            ("# " + MARKER + "\n").encode())):
        sys.exit("Refusing to overwrite a different hook implementation.")
    snapshot.write_bytes(("# " + MARKER + "\n").encode() + source.read_bytes())
    for hook, mode in scripts.items():
        path = hooks / hook
        command = shlex.join([Path(sys.executable).as_posix(), "-I", snapshot.as_posix(),
                              mode, "--gitleaks", Path(scanner).resolve().as_posix()])
        path.write_text(f"#!/bin/sh\n{MARKER}\nexec {command}\n", encoding="utf-8", newline="\n")
        path.chmod(0o755)
    print("Installed pre-commit and pre-push checks for this clone.")


if __name__ == "__main__":
    main()
