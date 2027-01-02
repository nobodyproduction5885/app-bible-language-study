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
from unittest.mock import Mock, patch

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

    def manual_fixture(self):
        second = self.primary.parent / "second"
        cloud = self.primary.parent / "cloud"
        second.mkdir()
        for kind in h.KINDS:
            (cloud / kind).mkdir(parents=True)
        roots = {"primary": self.primary, "secondary": second, "cloud": cloud}

        def resolve(source):
            job.safe_dir(roots[source])
            return roots[source], None

        def send_one(source, target, kind, root_id, previous):
            self.assertIsNone(previous)
            with target.open("xb") as handle:
                handle.write(source.read_bytes())
            return True

        self.start(patch.object(h, "destination", side_effect=resolve))
        self.start(patch.object(h, "reply"))
        self.start(patch.object(h, "CLOUD_WAIT", 0))
        if not hasattr(Path, "is_junction"):
            self.start(patch.object(Path, "is_junction", return_value=False, create=True))
        fake = Mock(send_one=send_one, confirmed=lambda path, root_id: path.is_file())
        self.start(patch.dict(sys.modules, reader_cloud=fake))
        return roots, fake

    def manual_run(self):
        with patch.object(sys, "argv", ["test", '{"action":"backup"}']):
            h.run()
        return h.overview()["manual"]

    def test_manual_backup_creates_verified_pair_at_every_location(self):
        roots, _ = self.manual_fixture()
        with patch.object(job, "publish", wraps=job.publish) as publish:
            first = self.manual_run()
        self.assertEqual(set(first), {"started", "locations"})
        for row in first["locations"].values():
            self.assertEqual(row["state"], "done")
            self.assertGreaterEqual(row["finished"], first["started"])
        transitions = [json.loads(call.args[1])["locations"] for call in publish.call_args_list
                       if call.args[0].name == h.MANUAL]
        self.assertTrue(any(step["primary"]["state"] == "done" and
                            step["secondary"]["state"] == "waiting" for step in transitions))
        self.assertTrue(any(step["secondary"]["state"] == "done" and
                            step["cloud"]["state"] == "syncing" for step in transitions))
        self.assertNotIn("targets", first)
        time.sleep(.01)
        second = self.manual_run()
        self.assertNotEqual(first["started"], second["started"])
        for kind in h.KINDS:
            latest = sorted((self.primary / kind).glob("*.zip"))[-1]
            self.assertEqual(len(list((self.primary / kind).glob("*.zip"))), 3)
            for source, root in roots.items():
                path = root / kind / latest.name
                self.assertEqual(path.read_bytes(), latest.read_bytes())
                files, _ = h.inspect({"kind": kind, "source": source, "name": latest.name})
                self.assertEqual(files, h.current_files(kind))

    def test_manual_backup_secondary_offline(self):
        roots, _ = self.manual_fixture()
        roots["secondary"].rmdir()
        result = self.manual_run()["locations"]
        self.assertEqual([result[k]["state"] for k in h.SOURCES], ["done", "failed", "done"])
        self.assertIsNone(result["secondary"]["finished"])

    def test_manual_backup_uses_second_drive_when_primary_write_fails(self):
        roots, _ = self.manual_fixture()
        write = h.save_drive

        def fail_primary(source, copies):
            if source == "primary":
                raise OSError("Unavailable")
            return write(source, copies)

        with patch.object(h, "save_drive", side_effect=fail_primary):
            result = self.manual_run()["locations"]
        self.assertEqual([result[k]["state"] for k in h.SOURCES], ["failed", "done", "done"])
        for kind in h.KINDS:
            backup, = (roots["secondary"] / kind).glob("*.zip")
            self.assertEqual((roots["cloud"] / kind / backup.name).read_bytes(), backup.read_bytes())

    def test_interrupted_run_keeps_completed_locations_and_allows_retry(self):
        self.manual_fixture()
        with patch.object(h, "sync_cloud", side_effect=KeyboardInterrupt), self.assertRaises(KeyboardInterrupt):
            self.manual_run()
        result = h.manual_status()["locations"]
        self.assertEqual([result[k]["state"] for k in h.SOURCES], ["done", "done", "failed"])
        self.assertIsNone(result["cloud"]["finished"])
        retried = self.manual_run()["locations"]
        self.assertTrue(all(row["state"] == "done" for row in retried.values()))

    def test_manual_backup_pending_then_confirmed(self):
        roots, cloud = self.manual_fixture()
        cloud.confirmed = lambda path, root_id: False
        cloud.send_one = lambda *args: None
        result = self.manual_run()["locations"]
        self.assertEqual(result["cloud"], {"state": "pending", "finished": None})
        cloud.confirmed = lambda path, root_id: True
        for kind in h.KINDS:
            latest = sorted((self.primary / kind).glob("*.zip"))[-1]
            (roots["cloud"] / kind / latest.name).write_bytes(latest.read_bytes())
            status = h.manual_status()["locations"]["cloud"]
            self.assertEqual(status["state"], "done" if kind == "Settings" else "pending")
        self.assertIsNotNone(status["finished"])

    def test_manual_backup_rejects_bad_cloud_copy(self):
        roots, cloud = self.manual_fixture()

        def invalid(source, dest, *args):
            dest.write_bytes(b"damaged")
            return True
        cloud.send_one = invalid
        result = self.manual_run()["locations"]
        self.assertEqual([result[k]["state"] for k in h.SOURCES], ["done", "done", "failed"])
        self.assertEqual(self.log.read_bytes(), b"current")

    def test_manual_backup_refuses_concurrent_runs_and_incomplete_sources(self):
        roots, _ = self.manual_fixture()
        with h.exclusive_operation(), self.assertRaises(h.Problem):
            self.manual_run()
        with patch.object(h, "current_files", side_effect=OSError("unavailable")):
            result = self.manual_run()
        self.assertTrue(all(row["state"] == "failed" for row in result["locations"].values()))
        self.assertEqual(len(list(roots["primary"].rglob("*.zip"))), 2)
        self.assertEqual(len(list(roots["cloud"].rglob("*.zip"))), 0)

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
