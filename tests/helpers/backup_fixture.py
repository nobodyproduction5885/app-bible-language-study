"""Synthetic job interface for tests. Never load installed backup tools or settings."""
from datetime import datetime, timezone, timedelta
from hashlib import sha256
from io import BytesIO
import itertools
import json
import re
import zipfile

PRIMARY = SECONDARY = INPUTS = None  # Bound to a fresh temporary directory by each test.
STATUS = "Backup status.txt"
ARCHIVE = re.compile(r"(Notes|Settings) - \d{8}-\d{6}-\d{6} UTC - [0-9a-f]{12}\.zip")
DBFILE = re.compile(r"CURRENT|MANIFEST-\d+|\d+\.(?:log|ldb|sst)")
sequence = itertools.count()


def regular(path):
    if not path.is_file() or path.is_symlink():
        raise OSError("Expected a file")


def safe_dir(path):
    if not path.is_dir() or path.is_symlink():
        raise OSError("Expected a directory")


checked_dest = safe_dir


def snapshot(kind, folder):
    if kind == "Notes":
        return {"user-data/" + f.relative_to(folder).as_posix(): f.read_bytes()
                for f in folder.rglob("*.json")}
    return {"leveldb/" + f.name: f.read_bytes() for f in folder.iterdir() if DBFILE.fullmatch(f.name)}


def inventory(kind, files):
    return {"format": 1, "application": "fixture", "category": kind,
            "sha256": {k: sha256(v).hexdigest() for k, v in files.items()}}


def identify(meta):
    return sha256(json.dumps(meta, sort_keys=True).encode()).hexdigest()[:12]


def pack(files, meta):
    buf = BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        for name, data in files.items():
            archive.writestr(name, data)
        archive.writestr("inventory.json", json.dumps(meta))
    return buf.getvalue()


def capture(root, kind, files, meta):
    folder = root / kind
    folder.mkdir(exist_ok=True)
    date = datetime(2025, 1, 1, tzinfo=timezone.utc) + timedelta(minutes=next(sequence))
    name = f"{kind} - {date:%Y%m%d-%H%M%S-%f} UTC - {identify(meta)}.zip"
    with (folder / name).open("xb") as output:
        output.write(pack(files, meta))
    return folder / name


def verify(path, kind):
    with zipfile.ZipFile(path) as archive:
        return inventory(kind, {k: archive.read(k) for k in archive.namelist() if k != "inventory.json"})


def publish(path, data, kind=None, expected=None):
    if kind:
        with path.open("xb") as output:
            output.write(data)
        if verify(path, kind) != expected:
            raise ValueError("Fixture integrity mismatch")
    else:
        path.write_bytes(data)
