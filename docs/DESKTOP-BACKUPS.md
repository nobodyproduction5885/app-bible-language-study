# Desktop backup history

Open **My Data → Backups** in the stable Windows Berean reader.
The dates in each row are the creation times of the newest available archives,
in local time. Expand **Last checks** for the most recent reports from each
backup job. A job can check successfully without creating a version. Use
**Refresh** to reload the table while it is open. OneDrive versions appear
when the sync client confirms them. Pending can persist until the next report.

## Back up now

Choose **Back Up Now** to save the latest edits and create a new dated
version of both notes and settings, even if they have not changed. The
reader checks both archives on each drive and shows that drive's finish
time. The OneDrive row shows **Synced** after the sync client confirms
both files and the reader verifies their contents. All times are local.

You can leave My Data and return to see the last manual run. The reader
blocks a second manual run or a restore while that backup is active.

If OneDrive takes longer than 90 seconds, the reader shows **Pending**.
The scheduled job can retry using the local archives. Choose **Refresh**
to check for confirmation. If one destination fails, the other verified
copies remain available.

The finish time records when the reader verified both files. The dates
under **Latest versions** show when archives were created. **Last checks**
shows when the scheduled jobs last ran.

## Restore a version

1. Finish editing and close any other reader windows.
2. Choose **View backup history**, then **Notes** or **Settings**.
3. Choose a location and a saved version. The reader verifies the archive
   and disables restore if the saved files already match the active files.
4. Select **Review restore**. Verify the category, location and time.
   **Back** returns to the picker. **Restore and restart** applies the change.

Notes replace the stable study workspace, including drafts, tags and reading
position. Settings replace the reader's local preferences database. The
database can change internally even when visible preferences stay the same.
Each restore leaves the other category alone. This is a replacement of one
category, so use the manual import tools for merging study data.

The reader flushes edits before shutdown. The helper waits for the reader
to exit, checks that the preferences database is free, saves and verifies
the outgoing version on the primary drive, then swaps in the selected files.
After restart, My Data shows the outcome. To undo, choose the outgoing
version from the primary drive's history. A separate copy of the previous
directory stays under `%LOCALAPPDATA%\Bible Language Study Backups\Before restores`.
These local safety copies contain private data. Follow the existing off-device
recovery guide if the original PC or installed backup tools are unavailable.

## Local integration and tests

This build integrates with the existing Windows scheduled jobs. Manual
runs use the same archive format and configured destinations. The jobs
continue running on their existing schedules. The native command uses per-user
Python 3.13 and the installed `reader_backup.py` and `reader_cloud.py`
modules under the local backup folder's `Tools` directory. The account
binding, backup configuration, archives and external tools stay outside
this repository. Building the app alone does not install the jobs.
The adapter only targets the release Berean stable profile. Manual export
and import remain available independently.

The jobs supply the archive layout, inventory, snapshot and recovery-copy
operations. The second drive is checked by the installed local job. The
cloud job checks the configured sync root and individual file sync status.
The reader neither schedules jobs nor connects to a cloud account.
If the tools are missing, use **Manual backup and restore** for JSON files.
Keep the backup folder and its executable tools private to the Windows user.

## Reproduce with fictional data

- Run `npm run test:source` for the native permission checks and shutdown
  sequence, including refusal to restart after a failed save.
- Run `python -I -S -B tests/desktop-history.py -v` with Python 3.10 or newer.
  The [synthetic job interface](../tests/helpers/backup_fixture.py) builds
  archives in a temporary folder. The tests cover manual runs, offline
  destinations, delayed sync, independent restores, undo and rollback.
  The process handoff test runs on Windows and substitutes a fake relaunch
  target.
- With the locked development packages and Edge installed, run
  `node tests/backup-history-browser.mjs` for progress updates, the version
  picker, stale preview handling and confirmation controls.

These tests need no local backup jobs, real profiles or Bible datasets.
They do not verify a particular computer's scheduled jobs, OneDrive account
or a live restore.
