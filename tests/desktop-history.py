"""Test backup history without any edition, local tools, account, or real profile."""
import importlib.util
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import time
import unittest
from unittest.mock import patch

here = Path(__file__).resolve()


def module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    result = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(result)
    return result


job = module("reader_backup", here.parent / "helpers" / "backup_fixture.py")
with patch.dict(sys.modules, reader_backup=job), patch.object(sys, "path", sys.path.copy()), \
        patch.dict(os.environ, LOCALAPPDATA=tempfile.gettempdir()):
    h = module("history", here.parents[1] / "scripts" / "desktop-history.py")


class History(unittest.TestCase):
    def setUp(self):
        folder = tempfile.TemporaryDirectory()
        self.addCleanup(folder.cleanup)
        base = Path(folder.name)
        self.primary = base / "Automatic"
        self.primary.mkdir()
        self.inputs = {"Notes": base / "user-data", "Settings": base / "leveldb"}
        self.start(patch.multiple(job, PRIMARY=self.primary, SECONDARY=base / "Unavailable",
                                  INPUTS=self.inputs))
        self.start(patch.multiple(h, VAULT=base, RESULT=base / "result.json"))
        self.start(patch.object(h, "destination", side_effect=self.destination))
        self.notes = self.inputs["Notes"] / "stable" / "workspace.json"
        self.notes.parent.mkdir(parents=True)
        self.db = self.inputs["Settings"]
        self.db.mkdir()
        self.log = self.db / "000003.log"
        (self.db / "CURRENT").write_bytes(b"MANIFEST-000002\n")
        (self.db / "MANIFEST-000002").write_bytes(b"fixture")
        self.write("previous")
        self.saved = {}
        for kind in h.KINDS:
            files = h.current_files(kind)
            archive = job.capture(self.primary, kind, files, job.inventory(kind, files))
            self.saved[kind] = dict(name=archive.name, source="primary", kind=kind)
        self.write("current")

    def start(self, mock):
        mock.start()
        self.addCleanup(mock.stop)

    def destination(self, source):
        if source == "primary":
            return self.primary, None
        raise OSError("offline")

    def write(self, value):
        self.notes.write_text(json.dumps(dict(profile_id="stable", store_id="workspace",
            schema_version=1, updated_unix_ms=1, value=dict(version=3, passage_writeups={
                "test": {"body": value}}))), encoding="utf8")
        self.log.write_bytes(value.encode())

    def test_independent_history_and_undo(self):
        (self.primary / job.STATUS).write_text("Check\n2020-01-01T00:00:00+00:00\nOK\n")
        self.assertEqual([s["state"] for s in h.overview()["locations"]],
                         ["stale", "unavailable", "unavailable"])
        for kind in h.KINDS:
            other = "Settings" if kind == "Notes" else "Notes"
            unchanged = h.current_files(other)
            original = h.current_files(kind)
            files, info = h.inspect(self.saved[kind])
            if kind == "Notes":
                self.assertEqual(info["stats"]["passage_writeups"], 1)
            self.assertEqual(h.replace_profile(kind, files), "restored")
            self.assertEqual(h.current_files(kind), files)
            self.assertEqual(h.current_files(other), unchanged)
            self.assertEqual(h.replace_profile(kind, files), "unchanged")
            copies = h.location("primary")["versions"][kind]
            self.assertEqual(len(copies), 2)
            undo, _ = h.inspect(dict(self.saved[kind], name=copies[0]["name"]))
            self.assertEqual(undo, original)
            self.assertEqual(h.replace_profile(kind, undo), "restored")
            self.assertEqual(h.current_files(kind), original)
            self.assertEqual(h.current_files(other), unchanged)

    def test_preview_reports_metadata_only(self):
        request = dict(self.saved["Notes"], action="preview")
        with patch.object(sys, "argv", ["test", json.dumps(request)]), patch.object(h, "reply") as reply:
            h.run()
        preview, = reply.call_args.args
        self.assertEqual(set(preview), {"digest", "stats", "size", "time", "same"})
        self.assertFalse(preview["same"])
        self.assertEqual(preview["stats"]["passage_writeups"], 1)
        self.assertNotIn("previous", json.dumps(preview))
        self.assertEqual(self.log.read_bytes(), b"current")

    def test_unconfirmed_copy_cannot_be_previewed(self):
        with patch.object(h, "accessible", return_value=False), self.assertRaises(h.Problem):
            h.inspect(self.saved["Settings"])
        self.assertEqual(self.log.read_bytes(), b"current")

    def test_reject_another_profile_or_incomplete_database(self):
        files, _ = h.inspect(self.saved["Notes"])
        key = "user-data/stable/workspace.json"
        envelope = json.loads(files[key])
        envelope["profile_id"] = "lab"
        with self.assertRaises(h.Problem):
            h.details("Notes", {key: json.dumps(envelope).encode()})
        files, _ = h.inspect(self.saved["Settings"])
        files["leveldb/CURRENT"] = b"../other"
        with self.assertRaises(h.Problem):
            h.details("Settings", files)

    def test_rollback_on_post_swap_failure(self):
        original = self.notes.read_bytes()
        files, _ = h.inspect(self.saved["Notes"])
        original_read = h.current_files

        def fail_on_new(kind):
            if self.notes.read_bytes() != original:
                raise OSError("verification failed")
            return original_read(kind)
        with patch.object(h, "current_files", side_effect=fail_on_new), self.assertRaises(OSError):
            h.replace_profile("Notes", files)
        self.assertEqual(self.notes.read_bytes(), original)

    def test_reject_tampering(self):
        request = self.saved["Notes"]
        for change in ({"name": "../" + request["name"]}, {"kind": "Settings"}, {"source": "other"}):
            with self.assertRaises(h.Problem):
                h.inspect(dict(request, **change))
        with patch.object(sys, "argv", ["test", json.dumps(dict(request, action="restore", digest="bad"))]), \
                patch.object(h, "finish") as finish, self.assertRaises(h.Problem):
            h.run()
        finish.assert_not_called()
        files, _ = h.inspect(request)
        bad = dict(files)
        bad["user-data/stable/../../escape.json"] = b"{}"
        for contents, inventory in [(bad, job.inventory("Notes", bad)),
                                    (files, job.inventory("Notes", {}))]:
            with self.assertRaises(h.Problem):
                h.read_archive(job.pack(contents, inventory), "Notes", job.identify(inventory) + ".zip")
        self.assertEqual(self.log.read_bytes(), b"current")

    @unittest.skipUnless(sys.platform == "win32", "Windows process handles")
    def test_worker_waits_for_parent_then_reopens(self):
        # Exercise real process handles. Substitute the desktop launcher only.
        worker = """
import os, runpy, sys
from pathlib import Path
script, folder, payload = sys.argv[1:]
base = Path(folder)
h = runpy.run_path(script)["h"]
h.VAULT = base
h.RESULT = base / "result.json"
h.local.PRIMARY = base / "Automatic"
h.local.INPUTS = {"Notes": base / "user-data", "Settings": base / "leveldb"}
def reopen(args, **options):
    assert args == [str(base / "fake-reader.exe")]
    assert options["env"]["BIBLEAPP_RESTORE_RETURN"] == "1"
    (base / "reopened").touch()
h.subprocess.Popen = reopen
sys.argv = ["test", payload, str(base / "fake-reader.exe"), str(os.getppid())]
h.run()
"""
        parent = """
from pathlib import Path
import subprocess, sys, json
process = subprocess.Popen([sys.executable, "-I", "-S", "-B", "-c", *sys.argv[1:]],
    stdin=subprocess.DEVNULL, stdout=subprocess.PIPE)
assert json.loads(process.stdout.readline()) == {"ready": True}
base = Path(sys.argv[3])
assert not (base / "reopened").exists()
assert (base / "leveldb" / "000003.log").read_bytes() == b"current"
"""
        files, preview = h.inspect(self.saved["Settings"])
        payload = dict(self.saved["Settings"], action="restore", digest=preview["digest"])
        subprocess.run([sys.executable, "-I", "-S", "-B", "-c", parent, worker, str(here),
                        str(self.primary.parent), json.dumps(payload)], timeout=15, check=True)
        for _ in range(100):
            if (self.primary.parent / "reopened").exists():
                break
            time.sleep(.1)
        else:
            self.fail("The restore worker did not finish")
        self.assertEqual(h.overview()["lastRestore"]["outcome"], "restored")
        self.assertEqual(h.current_files("Settings"), files)
        self.assertIn(b"current", self.notes.read_bytes())

    def test_safety_copy_failure(self):
        original = self.log.read_bytes()
        files, _ = h.inspect(self.saved["Settings"])
        with patch.object(job, "capture", side_effect=OSError("no space")), self.assertRaises(OSError):
            h.replace_profile("Settings", files)
        self.assertEqual(self.log.read_bytes(), original)


if __name__ == "__main__":
    unittest.main()
