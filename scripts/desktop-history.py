"""Windows adapter to the installed reader_backup and reader_cloud scheduled jobs.

Executed by the desktop build in isolated Python. Only metadata reaches the UI.
No reader-supplied paths, shell, dynamic imports from the archive or extractall.
"""
from contextlib import contextmanager
import ctypes
from ctypes import wintypes
from datetime import datetime, timezone
import hashlib
import io
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile
import time
import zipfile

VAULT = Path(os.environ["LOCALAPPDATA"]) / "Bible Language Study Backups"
TOOLS = VAULT / "Tools"
sys.path.append(str(TOOLS))
import reader_backup as local

RESULT = VAULT / "Restore result.json"
SOURCES = ("primary", "secondary", "cloud")
KINDS = ("Notes", "Settings")
MAX_BYTES = 256 * 1024 * 1024
STORES = {"workspace", "tags", "assertions", "polls", "packages", "importBackups", "theoryWorkingSet"}


class Problem(Exception):
    pass


def require(test, message="This archive did not pass verification. Choose another copy."):
    if not test:
        raise Problem(message)


def destination(source):
    if source == "cloud":
        import reader_cloud as cloud
        return cloud.destination()
    require(source in ("primary", "secondary"))
    root = local.PRIMARY if source == "primary" else local.SECONDARY
    local.checked_dest(root)
    return root, None


def timestamp(name):
    match = local.ARCHIVE.fullmatch(name)
    require(match)
    date = datetime.strptime(name.split(" - ")[1], "%Y%m%d-%H%M%S-%f UTC")
    return date.replace(tzinfo=timezone.utc).isoformat()


def status(source, folder):
    path = (local.PRIMARY / "OneDrive status.txt" if source == "cloud"
            else folder / local.STATUS)
    try:
        local.regular(path)
        lines = path.read_text(encoding="utf-8").splitlines()
        checked = datetime.fromisoformat(lines[1])
        age = (datetime.now(timezone.utc) - checked).total_seconds()
        expected = "SYNCED" if source == "cloud" else "OK"
        state = "synced" if source == "cloud" else "ready"
        if age > 360 or age < -60:
            state = "stale"
        elif lines[2] != expected:
            state = "pending" if lines[2] == "PENDING" else "attention"
        return {"checked": checked.isoformat(), "state": state}
    except (OSError, ValueError, TypeError, IndexError):
        return {"checked": None, "state": "unknown"}


def accessible(path, source, root_id):
    if source == "cloud":
        import reader_cloud as cloud
        return cloud.confirmed(path, root_id)
    local.regular(path)
    return True


def folder_for(root, kind, source):
    require(kind in KINDS)
    folder = root / kind
    if source == "cloud":
        require(folder.is_dir() and not folder.is_junction() and not folder.is_symlink())
    else:
        local.safe_dir(folder)
    return folder


def location(source):
    result = {"source": source, "state": "unavailable", "checked": None,
              "versions": {kind: [] for kind in KINDS}}
    try:
        root, root_id = destination(source)
    except Exception:
        return result
    result.update(status(source, root))
    for kind in KINDS:
        try:
            folder = folder_for(root, kind, source)
            for path in sorted(folder.iterdir(), reverse=True):
                match = local.ARCHIVE.fullmatch(path.name)
                if not match or match[1] != kind:
                    continue
                if accessible(path, source, root_id):
                    result["versions"][kind].append({"name": path.name, "time": timestamp(path.name)})
                elif result["state"] == "synced":
                    result["state"] = "pending"
            if not result["versions"][kind] and result["state"] in ("ready", "synced"):
                result["state"] = "attention"
        except Exception:
            result["state"] = "attention"
    return result


def overview():
    result = None
    try:
        local.regular(RESULT)
        result = json.loads(RESULT.read_bytes())
    except (OSError, ValueError):
        pass
    return {"locations": [location(s) for s in SOURCES], "lastRestore": result, "manual": manual_status()}


def read_archive(data, kind, name):
    require(kind in KINDS and len(data) <= MAX_BYTES)
    with zipfile.ZipFile(io.BytesIO(data)) as z:
        entries = z.infolist()
        require(1 < len(entries) <= 4096 and sum(e.file_size for e in entries) <= MAX_BYTES)
        require(len(set(z.namelist())) == len(entries) and "inventory.json" in z.namelist())
        files = {}
        for entry in entries:
            key = entry.filename
            require(entry.orig_filename == key and not entry.is_dir())
            if key == "inventory.json":
                continue
            if kind == "Notes":
                match = re.fullmatch(r"user-data/stable/([A-Za-z]+)(?:\.corrupt-\d+)?\.json", key)
                require(match and match[1] in STORES and entry.file_size <= 16 * 1024 * 1024)
            else:
                require(key.startswith("leveldb/") and local.DBFILE.fullmatch(key[8:]))
            files[key] = z.read(entry)
        meta = local.inventory(kind, files)
        require(json.loads(z.read("inventory.json")) == meta)
        require(name.endswith(local.identify(meta) + ".zip"))
    return files


def details(kind, files):
    if kind == "Notes":
        stores = {}
        for key, data in files.items():
            if ".corrupt-" in key:
                continue
            store = Path(key).stem
            envelope = json.loads(data)
            require(envelope["profile_id"] == "stable" and envelope["store_id"] == store
                    and envelope["schema_version"] == 1 and isinstance(envelope["updated_unix_ms"], int))
            stores[store] = envelope["value"]
        ws = stores["workspace"]
        require(isinstance(ws, dict) and ws.get("version") == 3)
        counts = {}
        for field in ("passage_writeups", "passage_writeup_drafts", "token_renderings", "verse_drafts"):
            entries = ws.get(field, {})
            require(isinstance(entries, dict))
            counts[field] = sum(1 for item in entries.values()
                                if not isinstance(item, dict) or not item.get("deleted_at"))
        return counts
    manifest = files["leveldb/CURRENT"].decode("ascii").strip()
    require(re.fullmatch(r"MANIFEST-\d+", manifest) and files["leveldb/" + manifest])
    require(any(k.endswith((".ldb", ".log", ".sst")) for k in files))
    return {"files": len(files)}


def inspect(request):
    kind, name, source = request["kind"], request["name"], request["source"]
    match = local.ARCHIVE.fullmatch(name)
    require(source in SOURCES and match and match[1] == kind)
    root, root_id = destination(source)
    path = folder_for(root, kind, source) / name
    require(accessible(path, source, root_id), "This copy is not synced. Try a local copy.")
    require(path.stat().st_size <= MAX_BYTES)
    data = path.read_bytes()
    digest = hashlib.sha256(data).hexdigest()
    files = read_archive(data, kind, name)
    stats = details(kind, files)
    return files, {"digest": digest, "stats": stats, "size": len(data), "time": timestamp(name)}


def current_files(kind):
    files = local.snapshot(kind, local.INPUTS[kind])
    require(kind == "Settings" or all(k.startswith("user-data/stable/") for k in files),
            "Another profile is present. Use a manual backup instead.")
    return files


def replace_profile(kind, files):
    # Stage off to the side. Capture the live version after the old app closes,
    # then swap just one directory. Never merge LevelDB files across versions.
    root = local.INPUTS[kind]
    live = root / "stable" if kind == "Notes" else root
    local.safe_dir(live)
    previous = current_files(kind)
    if previous == files:
        return "unchanged"
    local.checked_dest(local.PRIMARY)
    saved = local.capture(local.PRIMARY, kind, previous, local.inventory(kind, previous))
    require(local.verify(saved, kind) == local.inventory(kind, previous))
    prefix = "user-data/stable/" if kind == "Notes" else "leveldb/"
    # The safety copy must also be usable from the version picker.
    require(read_archive(saved.read_bytes(), kind, saved.name) == previous)
    details(kind, previous)
    # The old folder stays available for manual rollback even after a successful swap.
    hold = VAULT / "Before restores"
    hold.mkdir(exist_ok=True)
    local.safe_dir(hold)
    require(live.drive.lower() == hold.drive.lower(), "Restore requires a same-drive safety copy.")
    work = Path(tempfile.mkdtemp(prefix=kind + "-", dir=hold))
    staged, old = work / "selected", work / "previous"
    staged.mkdir()
    for key, data in files.items():
        leaf = key.removeprefix(prefix)
        require(key.startswith(prefix) and leaf == Path(leaf).name)
        with (staged / leaf).open("xb") as out:
            out.write(data)
            out.flush()
            os.fsync(out.fileno())
        require((staged / leaf).read_bytes() == data)
    require(current_files(kind) == previous, "The app data changed. Try again after closing other windows.")
    live.rename(old)
    try:
        staged.rename(live)
        require(current_files(kind) == files)
    except Exception:
        if live.exists():
            live.rename(work / "failed")
        old.rename(live)
        raise
    return "restored"


# The manual run owns an isolated local report. Scheduled jobs keep their own
# reports and can retry these same immutable archives even after the app exits.
MANUAL = "Manual backup status.json"
ACTIVE = {"waiting", "saving", "syncing"}
CLOUD_WAIT = 90


def now():
    return datetime.now(timezone.utc).isoformat()


@contextmanager
def exclusive_operation():
    # Keep the handle until the background worker finishes. An OS lock is
    # released even after an interrupted run; no stale lockfile cleanup.
    local.safe_dir(VAULT)
    with (VAULT / "Reader operation.lock").open("a+b") as handle:
        try:
            if os.name == "nt":
                import msvcrt
                handle.seek(0)
                msvcrt.locking(handle.fileno(), msvcrt.LK_NBLCK, 1)
            else:
                import fcntl
                fcntl.flock(handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            raise Problem("A backup or restore is already running. Refresh to see its progress.")
        yield


def save_progress(report):
    local.publish(VAULT / MANUAL, json.dumps(report).encode("utf-8"))


def progress(report, source, state):
    report["locations"][source] = {"state": state, "finished": now() if state == "done" else None}
    save_progress(report)


def manual_status():
    try:
        path = VAULT / MANUAL
        local.regular(path)
        with path.open("rb") as stream:
            report = json.loads(stream.read(4096))
        started = datetime.fromisoformat(report["started"])
        rows = {}
        for source in SOURCES:
            entry = report["locations"][source]
            state = entry["state"]
            require(state in ACTIVE | {"done", "failed", "pending"})
            finished = datetime.fromisoformat(entry["finished"]).isoformat() if state == "done" else None
            rows[source] = {"state": state, "finished": finished}
        if any(row["state"] in ACTIVE for row in rows.values()):
            try:
                with exclusive_operation():
                    # The worker exited without writing a final report.
                    if json.loads(path.read_bytes()) != report:
                        # Retry from a fresh atomic snapshot after releasing the lock.
                        return {"started": started.isoformat(), "locations": rows}
                    for row in rows.values():
                        if row["state"] in ACTIVE:
                            row["state"] = "failed"
            except Problem:
                pass
        elif rows["cloud"]["state"] == "pending":
            # A scheduled retry can finish while My Data is closed. Verify
            # this exact pair again before reporting the later confirmation.
            try:
                with exclusive_operation():
                    if json.loads(path.read_bytes()) == report and cloud_matches(report["targets"]):
                        progress(report, "cloud", "done")
                        rows["cloud"] = report["locations"]["cloud"]
            except Exception:
                pass
        return {"started": started.isoformat(), "locations": rows}
    except (OSError, Problem, KeyError, TypeError, ValueError):
        return None


def cloud_matches(targets):
    for kind in KINDS:
        item = targets[kind]
        _, verified = inspect({"source": "cloud", "kind": kind, "name": item["name"]})
        if verified["digest"] != item["digest"]:
            return False
    return True


def prepare_copies(started):
    copies = {}
    for kind in KINDS:
        files = current_files(kind)
        meta = local.inventory(kind, files)
        stamp = started.strftime("%Y%m%d-%H%M%S-%f UTC")
        name = f"{kind} - {stamp} - {local.identify(meta)}.zip"
        data = local.pack(files, meta)
        require(read_archive(data, kind, name) == files)
        details(kind, files)
        copies[kind] = (name, data, meta)
    return copies


def save_drive(source, copies):
    root, _ = destination(source)
    saved = {}
    for kind, (name, data, meta) in copies.items():
        folder = root / kind
        folder.mkdir(exist_ok=True)
        target = folder_for(root, kind, source) / name
        # The scheduled catch-up job may already have made an identical copy.
        if not target.exists():
            try:
                local.publish(target, data, kind, meta)
            except FileExistsError:
                pass
        local.regular(target)
        require(target.stat().st_size == len(data) and target.read_bytes() == data)
        saved[kind] = target
    return saved


def sync_cloud(saved, targets):
    import reader_cloud as cloud
    deadline = time.monotonic() + CLOUD_WAIT
    while True:
        root, root_id = destination("cloud")
        synced = True
        for kind, source in saved.items():
            target = folder_for(root, kind, "cloud") / source.name
            try:
                # The installed job checks the account, allowlisted contents,
                # sync flag and file hashes. A queued upload is not success.
                if cloud.send_one(source, target, kind, root_id, None) is None:
                    synced = False
            except FileExistsError:
                synced = False
        if synced:
            require(cloud_matches(targets))
            return "done"
        if time.monotonic() >= deadline:
            return "pending"
        time.sleep(2)


def back_up_now():
    started = datetime.now(timezone.utc)
    report = {"started": started.isoformat(),
              "locations": {key: {"state": "waiting", "finished": None} for key in SOURCES}}
    save_progress(report)
    reply({"ready": True, "manual": report})
    try:
        copies = prepare_copies(started)
        report["targets"] = {kind: {"name": name, "digest": hashlib.sha256(data).hexdigest()}
                             for kind, (name, data, _) in copies.items()}
        saved = None
        for source in ("primary", "secondary"):
            progress(report, source, "saving")
            try:
                result = save_drive(source, copies)
                saved = saved or result
                progress(report, source, "done")
            except Exception:
                progress(report, source, "failed")
        require(saved)
        progress(report, "cloud", "syncing")
        progress(report, "cloud", sync_cloud(saved, report["targets"]))
    except Exception:
        for row in report["locations"].values():
            if row["state"] in ACTIVE:
                row["state"] = "failed"
        save_progress(report)


def wait_for_webview():
    # Chromium may hold its database after the window vanishes. Refuse an
    # active second instance as well. Do not write or remove the LOCK file.
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    handle = kernel.CreateFileW
    handle.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, wintypes.LPVOID,
                       wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
    handle.restype = wintypes.HANDLE
    lock = local.INPUTS["Settings"] / "LOCK"
    for _ in range(100):
        fd = handle(str(lock), 0x80000000, 0, None, 3, 0, None)
        if fd != wintypes.HANDLE(-1).value:
            kernel.CloseHandle(wintypes.HANDLE(fd))
            return
        if ctypes.get_last_error() == 2:
            return
        time.sleep(.15)
    raise Problem("Another reader is open. Close its windows and try again.")


def reply(value):
    print(json.dumps(value, ensure_ascii=True, separators=(",", ":")), flush=True)


def finish(request, files, exe, parent_id):
    kernel = ctypes.WinDLL("kernel32", use_last_error=True)
    kernel.OpenProcess.restype = wintypes.HANDLE
    parent = kernel.OpenProcess(0x00100000, False, parent_id)  # SYNCHRONIZE
    require(parent and os.getppid() == parent_id, "The reader could not arrange a safe restart.")
    reply({"ready": True})
    try:
        # The client destroys its own window only after the draft flush and
        # this handshake. Fail closed if shutdown was interrupted.
        if kernel.WaitForSingleObject(wintypes.HANDLE(parent), 30000) != 0:
            return
    finally:
        kernel.CloseHandle(wintypes.HANDLE(parent))
    result = {"kind": request["kind"], "source": request["source"],
              "version": timestamp(request["name"]), "outcome": "failed"}
    try:
        wait_for_webview()
        result["outcome"] = replace_profile(request["kind"], files)
    except Exception:
        pass
    finally:
        result["time"] = datetime.now(timezone.utc).isoformat()
        try:
            local.publish(RESULT, json.dumps(result).encode("utf-8"))
        finally:
            subprocess.Popen([exe], cwd=Path(exe).parent, close_fds=True,
                             stdin=subprocess.DEVNULL, stdout=subprocess.DEVNULL,
                             stderr=subprocess.DEVNULL,
                             env=dict(os.environ, BIBLEAPP_RESTORE_RETURN="1"))


def run():
    request = json.loads(sys.argv[1])
    if request["action"] == "list":
        reply(overview())
        return
    if request["action"] == "backup":
        with exclusive_operation():
            back_up_now()
        return
    files, preview = inspect(request)
    if request["action"] == "preview":
        preview["same"] = current_files(request["kind"]) == files
        reply(preview)
        return
    require(request["action"] == "restore" and request["digest"] == preview["digest"],
            "This version changed after preview. Refresh the list and try again.")
    require(current_files(request["kind"]) != files, "This version is already in use.")
    local.checked_dest(local.PRIMARY)
    with exclusive_operation():
        finish(request, files, sys.argv[2], int(sys.argv[3]))


if __name__ == "__main__":
    try:
        run()
    except Problem as problem:
        reply({"error": str(problem)})
    except Exception:
        reply({"error": "Could not verify the backup or current profile. Refresh and try another copy."})
