"""Check Git objects, never the potentially different working-tree copies."""
import argparse
import fnmatch
import json
from pathlib import Path
import re
import subprocess
import sys
import tempfile

PRIVATE_DIRS = set("""
.private .local .data .secrets .local-state .personal .private-corpus
.local-workspace .local-data .user-data user-data private-data exports backups captures
screenshots recordings .desktop-resources .desktop-dist node_modules target dist
""".split())
PRIVATE_DIRS.update({"bible language study backups", "before restores", "leveldb"})
BACKUP_FILES = {
    "reader_backup.py", "reader_cloud.py", "reader_cloud.json",
    "backup status.txt", "onedrive status.txt", "restore result.json",
    "manual backup status.json", "reader operation.lock",
}
PRIVATE_FILES = """
.env .env.* .npmrc .netrc .pypirc id_rsa id_ed25519 *.pem *.key *.p12 *.pfx
*.ppk *.sqlite* *.db *.db-* *.log *.bak *.dump *.zip *.rar *.7z *.tar *.gz
*.ldb *.sst *.har *.trace *.session *.user *.local.* *.exe *.msi *.xlsx *.jsonl
""".split()
# Reject copied downloads and generated files even in a renamed external folder.
EDITION_INPUTS = {
    "bsb.txt", "bsb_tables.tsv", "strongs-greek-dictionary.js", "strongs-hebrew-dictionary.js",
    "eng-kjv2006_usfx.xml", "desktop-inventory.json", "dictionary-forms.json",
}
EDITION_DATA = re.compile(r"(?:^|/)data/(?:(?:verses|kjv|lexicon|interlinear|search)/|[^/]*manifest\.json$|text-editions\.json$)")
OFFLINE = ("app/data/", "docs/source-review/", "docs/study-sets/", "src-tauri/gen/")
HASH = re.compile(r"[0-9a-f]{40}(?:[0-9a-f]{24})?")


def stop(reason):
    # Never echo filenames, commit messages, or secret values into CI logs.
    raise SystemExit("Public source check stopped. " + reason)


def git(*args):
    return subprocess.check_output(["git", *args], stderr=subprocess.DEVNULL)


def edition_resource(obj):
    if ({"translation", "chapters", "word_links"} <= obj.keys()
            or obj.get("format") == "berean-v1"
            or obj.get("dictionary_format") == "strongs-berean-v1"
            or obj.get("contract") == "berean-verse-terms-v1"
            or {"book_id", "translation_id", "terms"} <= obj.keys()):
        return True
    # Identify renamed dictionary chunks and the KJV dictionary-form lookup.
    entries = obj.get("entries")
    if isinstance(entries, dict) and any(
            isinstance(entry, dict) and {"strong_code", "uses", "kjv_uses"} <= entry.keys()
            for entry in entries.values()):
        return True
    return any(re.fullmatch(r"[HG][1-9][0-9]*", key) and isinstance(form, list)
               and len(form) == 3 and form[2] in ("hebrew", "greek") for key, form in obj.items())


def check_path(name):
    name = name.replace("\\", "/").casefold()
    *parents, leaf = name.split("/")
    if (name.startswith(OFFLINE) or PRIVATE_DIRS.intersection(parents)
            or leaf in BACKUP_FILES or leaf in EDITION_INPUTS or EDITION_DATA.search(name)
            or any(p.startswith((".edge-cdp-profile", ".berean-build-")) for p in parents)):
        stop("A private or generated directory is tracked.")
    if leaf != ".env.example" and any(fnmatch.fnmatchcase(leaf, p) for p in PRIVATE_FILES):
        stop("A credential, archive, database or local file is tracked.")


def check_tree(commit, seen, reader):
    records = (git("ls-files", "--stage", "-z") if commit is None
               else git("ls-tree", "-r", "-z", commit))
    for entry in records.split(b"\0"):
        if not entry:
            continue
        metadata, raw = entry.split(b"\t", 1)
        mode, kind, ref = metadata.decode("ascii").split()
        name = raw.decode("utf-8", errors="replace")
        check_path(name)
        if mode not in ("100644", "100755"):
            stop("Links and submodules need explicit review.")
        oid = kind if commit is None else ref
        if oid in seen:
            continue
        seen.add(oid)
        reader.stdin.write(oid.encode("ascii") + b"\n")
        reader.stdin.flush()
        actual, object_type, size = reader.stdout.readline().split()
        if actual.decode("ascii") != oid or object_type != b"blob":
            stop("Unexpected Git object.")
        if int(size) > 2 * 1024 * 1024:
            stop("A file exceeds the 2 MiB source limit.")
        data = reader.stdout.read(int(size))
        if len(data) != int(size) or reader.stdout.read(1) != b"\n":
            stop("Incomplete Git object.")
        if data.startswith((b"SQLite format 3\0", b"PK\x03\x04")):
            stop("A database or ZIP archive was found.")
        if data.lstrip(b"\xef\xbb\xbf \t\r\n").startswith(b"{"):
            try:
                obj = json.loads(data)
            except (ValueError, UnicodeError):
                continue
            if not isinstance(obj, dict):
                continue
            if (obj.get("kind") in ("Notes", "Settings")
                    and {"source", "version", "time", "outcome"} <= obj.keys()):
                stop("A desktop restore report was found.")
            if ({"started", "locations"} <= obj.keys() and isinstance(obj["locations"], dict)
                    and {"primary", "secondary", "cloud"} <= obj["locations"].keys()):
                stop("A desktop backup report was found.")
            if edition_resource(obj):
                stop("A generated Bible edition resource is tracked.")
            # Tauri StoreEnvelope files can contain notes or nested import backups.
            if (obj.get("profile_id") in ("stable", "lab")
                    and {"schema_version", "store_id", "updated_unix_ms", "value"} <= obj.keys()):
                stop("A native study profile was found.")
            if obj.get("kind") == "bibleapp:user-data":
                stop("An exported study backup was found.")


def scan(exe, revision=None):
    with tempfile.TemporaryDirectory() as directory:
        # Do not let an unreviewed branch change the developer's scanner rules.
        config = Path(directory, "rules.toml")
        config.write_text("[extend]\nuseDefault = true\n", encoding="ascii")
        opts = (["--pre-commit", "--staged"] if revision is None else
                ["--log-opts=--diff-merges=first-parent " + revision])
        result = subprocess.run([
            exe, "git", "--no-banner", "--redact=100", "--ignore-gitleaks-allow",
            "--gitleaks-ignore-path", directory, "--config", str(config), *opts, "."
        ], stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)
        if result.returncode == 1:
            stop("Gitleaks detected a possible secret. Review locally with redaction.")
        if result.returncode:
            stop("Gitleaks could not complete its scan.")


def push_tips():
    for line in sys.stdin:
        _, oid, target, _ = line.split()
        if target == "refs/heads/main":
            stop("Push a topic branch and open a pull request for main.")
        if not HASH.fullmatch(oid):
            stop("Unexpected ref.")
        if oid.strip("0"):
            yield oid


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("mode", choices=["index", "push", "head", "history"])
    parser.add_argument("--gitleaks", default="gitleaks")
    args = parser.parse_args()
    seen = set()
    tips = {"history": ["--all"], "head": ["HEAD"], "index": [None]}.get(args.mode)
    if tips is None:
        tips = list(push_tips())
    for tip in set(tips):
        # Include intermediate commits, even on the first push of a branch.
        commits = [None] if tip is None else git("rev-list", tip).decode("ascii").splitlines()
        with subprocess.Popen(["git", "cat-file", "--batch"], stdin=subprocess.PIPE,
                              stdout=subprocess.PIPE, stderr=subprocess.DEVNULL) as reader:
            for commit in commits:
                check_tree(commit, seen, reader)
            reader.stdin.close()
            if reader.wait():
                stop("Git could not finish reading the files.")
        scan(args.gitleaks, tip)
    print("Public file and secret checks passed.")


if __name__ == "__main__":
    try:
        main()
    except (OSError, subprocess.CalledProcessError, ValueError):
        stop("Check Git, Python, and Gitleaks availability and repository state.")
