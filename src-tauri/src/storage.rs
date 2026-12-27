use crate::error::NativeError;
use crate::state::AppPaths;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::fs::{self, File, OpenOptions};
use std::io::{Read, Write};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{SystemTime, UNIX_EPOCH};

pub const INTERNAL_SCHEMA_VERSION: u32 = 1;
pub const MAX_STORE_BYTES: u64 = 16 * 1024 * 1024;
pub const MAX_BACKUP_BYTES: u64 = 32 * 1024 * 1024;
static TEMP_COUNTER: AtomicU64 = AtomicU64::new(0);

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum ProfileId {
    Stable,
    Lab,
}

impl ProfileId {
    pub const fn for_build() -> Self {
        if cfg!(feature = "lab-profile") {
            Self::Lab
        } else {
            Self::Stable
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Stable => "stable",
            Self::Lab => "lab",
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum StoreId {
    Tags,
    Workspace,
    Assertions,
    Polls,
    Packages,
    ImportBackups,
    TheoryWorkingSet,
}

impl StoreId {
    pub fn parse(value: &str) -> Result<Self, NativeError> {
        match value {
            "tags" => Ok(Self::Tags),
            "workspace" => Ok(Self::Workspace),
            "assertions" => Ok(Self::Assertions),
            "polls" => Ok(Self::Polls),
            "packages" => Ok(Self::Packages),
            "importBackups" => Ok(Self::ImportBackups),
            "theoryWorkingSet" => Ok(Self::TheoryWorkingSet),
            _ => Err(NativeError::new(
                "invalid_store",
                "The requested logical user-data store is not supported.",
            )),
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Tags => "tags",
            Self::Workspace => "workspace",
            Self::Assertions => "assertions",
            Self::Polls => "polls",
            Self::Packages => "packages",
            Self::ImportBackups => "importBackups",
            Self::TheoryWorkingSet => "theoryWorkingSet",
        }
    }

    fn require_profile(self, profile: ProfileId) -> Result<(), NativeError> {
        if self == Self::TheoryWorkingSet && profile != ProfileId::Lab {
            return Err(NativeError::new(
                "store_profile_unavailable",
                "The theory working set is available only in Lab.",
            ));
        }
        Ok(())
    }
}

#[derive(Debug, Serialize, Deserialize)]
struct StoreEnvelope {
    schema_version: u32,
    profile_id: String,
    store_id: String,
    updated_unix_ms: u64,
    value: Value,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreReadResult {
    pub status: &'static str,
    pub value: Option<Value>,
    pub temporary_files: usize,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(tag = "status", rename_all = "snake_case", deny_unknown_fields)]
pub enum StoreExpectation {
    Missing {},
    Ok { value: Value },
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoreWriteResult {
    pub status: &'static str,
    pub recovered_corrupt: bool,
}

fn now_millis() -> u64 {
    SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis().try_into().unwrap_or(u64::MAX))
        .unwrap_or_default()
}

pub fn store_path(paths: &AppPaths, profile: ProfileId, store: StoreId) -> PathBuf {
    paths
        .profile_data(profile)
        .join(format!("{}.json", store.as_str()))
}

fn temporary_prefix(store: StoreId) -> String {
    format!(".{}.tmp-", store.as_str())
}

fn interrupted_temporary_count(directory: &Path, store: StoreId) -> usize {
    let prefix = temporary_prefix(store);
    fs::read_dir(directory)
        .ok()
        .into_iter()
        .flatten()
        .filter_map(Result::ok)
        .filter(|entry| {
            entry
                .file_name()
                .to_str()
                .map(|name| name.starts_with(&prefix))
                .unwrap_or(false)
        })
        .count()
}

fn parse_envelope(bytes: &[u8], profile: ProfileId, store: StoreId) -> Option<Value> {
    let envelope: StoreEnvelope = serde_json::from_slice(bytes).ok()?;
    if envelope.schema_version != INTERNAL_SCHEMA_VERSION
        || envelope.profile_id != profile.as_str()
        || envelope.store_id != store.as_str()
    {
        return None;
    }
    Some(envelope.value)
}

fn read_bounded(path: &Path, maximum: u64) -> Result<Vec<u8>, NativeError> {
    let metadata = fs::metadata(path)
        .map_err(|_| NativeError::io("read_metadata_failed", "inspect the selected data file"))?;
    if !metadata.is_file() {
        return Err(NativeError::new(
            "not_a_file",
            "The selected item is not a regular file.",
        ));
    }
    if metadata.len() > maximum {
        return Err(NativeError::new(
            "file_too_large",
            "The selected data file exceeds the supported size limit.",
        ));
    }
    let file = File::open(path)
        .map_err(|_| NativeError::io("read_open_failed", "open the selected data file"))?;
    let mut bytes = Vec::with_capacity(metadata.len() as usize);
    file.take(maximum + 1)
        .read_to_end(&mut bytes)
        .map_err(|_| NativeError::io("read_failed", "read the selected data file"))?;
    if bytes.len() as u64 > maximum {
        return Err(NativeError::new(
            "file_too_large",
            "The selected data file exceeds the supported size limit.",
        ));
    }
    Ok(bytes)
}

pub fn read_store(
    paths: &AppPaths,
    profile: ProfileId,
    store: StoreId,
) -> Result<StoreReadResult, NativeError> {
    store.require_profile(profile)?;
    let directory = paths.profile_data(profile);
    fs::create_dir_all(&directory).map_err(|_| {
        NativeError::io("store_directory_failed", "prepare its user-data directory")
    })?;
    let temporary_files = interrupted_temporary_count(&directory, store);
    let path = store_path(paths, profile, store);
    if !path.exists() {
        return Ok(StoreReadResult {
            status: "missing",
            value: None,
            temporary_files,
        });
    }
    let bytes = match read_bounded(&path, MAX_STORE_BYTES) {
        Ok(bytes) => bytes,
        Err(error) if error.code == "file_too_large" || error.code == "not_a_file" => {
            return Ok(StoreReadResult {
                status: "corrupt",
                value: None,
                temporary_files,
            })
        }
        Err(error) => return Err(error),
    };
    let Some(value) = parse_envelope(&bytes, profile, store) else {
        return Ok(StoreReadResult {
            status: "corrupt",
            value: None,
            temporary_files,
        });
    };
    Ok(StoreReadResult {
        status: "ok",
        value: Some(value),
        temporary_files,
    })
}

fn unique_temporary_path(target: &Path, prefix: &str) -> Result<PathBuf, NativeError> {
    let parent = target.parent().ok_or_else(|| {
        NativeError::new("invalid_target", "The native output location is invalid.")
    })?;
    for _ in 0..100 {
        let counter = TEMP_COUNTER.fetch_add(1, Ordering::Relaxed);
        let candidate = parent.join(format!("{prefix}{}-{counter}", std::process::id()));
        if !candidate.exists() {
            return Ok(candidate);
        }
    }
    Err(NativeError::new(
        "temporary_name_failed",
        "The native application could not allocate a temporary file.",
    ))
}

#[cfg(windows)]
fn atomic_replace(temp: &Path, target: &Path) -> Result<(), NativeError> {
    use std::os::windows::ffi::OsStrExt;
    use windows_sys::Win32::Storage::FileSystem::{
        MoveFileExW, MOVEFILE_REPLACE_EXISTING, MOVEFILE_WRITE_THROUGH,
    };
    let temp_wide: Vec<u16> = temp.as_os_str().encode_wide().chain(Some(0)).collect();
    let target_wide: Vec<u16> = target.as_os_str().encode_wide().chain(Some(0)).collect();
    let result = unsafe {
        MoveFileExW(
            temp_wide.as_ptr(),
            target_wide.as_ptr(),
            MOVEFILE_REPLACE_EXISTING | MOVEFILE_WRITE_THROUGH,
        )
    };
    if result == 0 {
        return Err(NativeError::io(
            "atomic_replace_failed",
            "replace the destination atomically",
        ));
    }
    Ok(())
}

#[cfg(not(windows))]
fn atomic_replace(temp: &Path, target: &Path) -> Result<(), NativeError> {
    fs::rename(temp, target).map_err(|_| {
        NativeError::io(
            "atomic_replace_failed",
            "replace the destination atomically",
        )
    })
}

pub fn atomic_write_bytes(
    target: &Path,
    bytes: &[u8],
    maximum: u64,
    temp_prefix: &str,
) -> Result<(), NativeError> {
    if bytes.len() as u64 > maximum {
        return Err(NativeError::new(
            "file_too_large",
            "The data exceeds the supported size limit.",
        ));
    }
    let parent = target.parent().ok_or_else(|| {
        NativeError::new("invalid_target", "The native output location is invalid.")
    })?;
    fs::create_dir_all(parent)
        .map_err(|_| NativeError::io("output_directory_failed", "prepare the output directory"))?;
    let temporary = unique_temporary_path(target, temp_prefix)?;
    let mut file = OpenOptions::new()
        .create_new(true)
        .write(true)
        .open(&temporary)
        .map_err(|_| {
            NativeError::io(
                "temporary_create_failed",
                "create its temporary output file",
            )
        })?;
    file.write_all(bytes)
        .and_then(|_| file.flush())
        .and_then(|_| file.sync_all())
        .map_err(|_| {
            NativeError::io("temporary_write_failed", "write its temporary output file")
        })?;
    drop(file);
    atomic_replace(&temporary, target)
}

// Keep the coordination handle separate from workspace.json, which is replaced
// atomically. Retaining this empty file avoids lock-file unlink/recreate races;
// Windows releases exclusivity when the handle closes, including process exit.
#[cfg(windows)]
fn lock_workspace(paths: &AppPaths, profile: ProfileId) -> Result<File, NativeError> {
    use std::os::windows::fs::OpenOptionsExt;
    let directory = paths.profile_data(profile);
    fs::create_dir_all(&directory).map_err(|_| {
        NativeError::io("store_directory_failed", "prepare its user-data directory")
    })?;
    OpenOptions::new()
        .write(true)
        .create(true)
        .truncate(false)
        .share_mode(0)
        .open(directory.join(".workspace.write.lock"))
        .map_err(|_| {
            NativeError::new(
                "store_busy",
                "Another workspace write is in progress. Reload before saving.",
            )
        })
}

// Windows is the supported native platform. This keeps non-Windows unit tests
// serialized in process without claiming a cross-process native platform gate.
#[cfg(not(windows))]
fn lock_workspace(
    _paths: &AppPaths,
    _profile: ProfileId,
) -> Result<std::sync::MutexGuard<'static, ()>, NativeError> {
    static LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());
    LOCK.lock()
        .map_err(|_| NativeError::new("store_lock_failed", "Workspace writing is unavailable."))
}

pub fn write_store(
    paths: &AppPaths,
    profile: ProfileId,
    store: StoreId,
    value: Value,
    recover_corrupt: bool,
) -> Result<StoreWriteResult, NativeError> {
    write_store_with_expected(paths, profile, store, value, recover_corrupt, None)
}

pub fn write_store_with_expected(
    paths: &AppPaths,
    profile: ProfileId,
    store: StoreId,
    value: Value,
    recover_corrupt: bool,
    expected: Option<&StoreExpectation>,
) -> Result<StoreWriteResult, NativeError> {
    store.require_profile(profile)?;
    if expected.is_some() && store != StoreId::Workspace {
        return Err(NativeError::new(
            "invalid_store_expectation",
            "Only the workspace accepts a write expectation.",
        ));
    }
    // Ordinary workspace writes and guarded writes use the same critical
    // section. Comparison, recovery and atomic replacement cannot interleave.
    let _workspace_lock = if store == StoreId::Workspace {
        Some(lock_workspace(paths, profile)?)
    } else {
        None
    };
    if store == StoreId::Workspace && recover_corrupt && expected.is_none() {
        // Recovery permission came from an earlier read. A different process
        // may have repaired the file since then; never overwrite its valid work.
        if read_store(paths, profile, store)?.status != "corrupt" {
            return Err(NativeError::new(
                "store_conflict",
                "Workspace recovery is stale. Reload before recovering saved data.",
            ));
        }
    }
    if let Some(expected) = expected {
        let current = read_store(paths, profile, store)?;
        let matches = match expected {
            StoreExpectation::Missing {} => current.status == "missing",
            StoreExpectation::Ok { value } => {
                current.status == "ok" && current.value.as_ref() == Some(value)
            }
        };
        if !matches {
            return Err(NativeError::new(
                "store_conflict",
                "Workspace changed in another window. Reload before saving.",
            ));
        }
    }
    let target = store_path(paths, profile, store);
    let mut recovered_corrupt = false;
    if target.exists() {
        let existing = read_bounded(&target, MAX_STORE_BYTES).ok();
        let valid = existing
            .as_deref()
            .and_then(|bytes| parse_envelope(bytes, profile, store))
            .is_some();
        if !valid && !recover_corrupt {
            return Err(NativeError::new(
                "corrupt_store_preserved",
                if store == StoreId::TheoryWorkingSet {
                    "Existing malformed Lab theory data was preserved. Use explicit theory-state recovery to replace this store."
                } else {
                    "Existing malformed native data was preserved. Import a valid backup to recover this store."
                },
            ));
        }
        // The domain rehydrator can reject an otherwise valid native envelope.
        // Explicit theory recovery must preserve that historical value as well.
        if !valid || (store == StoreId::TheoryWorkingSet && recover_corrupt) {
            let backup =
                target.with_file_name(format!("{}.corrupt-{}.json", store.as_str(), now_millis()));
            fs::copy(&target, &backup).map_err(|_| {
                NativeError::io("corrupt_backup_failed", "preserve malformed user data")
            })?;
            OpenOptions::new()
                .read(true)
                .write(true)
                .open(&backup)
                .and_then(|file| file.sync_all())
                .map_err(|_| {
                    NativeError::io("corrupt_backup_sync_failed", "preserve malformed user data")
                })?;
            recovered_corrupt = true;
        }
    }
    let envelope = StoreEnvelope {
        schema_version: INTERNAL_SCHEMA_VERSION,
        profile_id: profile.as_str().to_string(),
        store_id: store.as_str().to_string(),
        updated_unix_ms: now_millis(),
        value,
    };
    let bytes = serde_json::to_vec_pretty(&envelope).map_err(|_| {
        NativeError::new(
            "serialize_failed",
            "The native user-data value could not be serialized.",
        )
    })?;
    atomic_write_bytes(&target, &bytes, MAX_STORE_BYTES, &temporary_prefix(store))?;
    Ok(StoreWriteResult {
        status: "saved",
        recovered_corrupt,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn test_root(label: &str) -> PathBuf {
        let root = std::env::temp_dir().join(format!(
            "bible-app-reader-{label}-{}-{}",
            std::process::id(),
            TEMP_COUNTER.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&root).unwrap();
        root
    }

    #[test]
    fn workspace_expected_authority_refuses_stale_missing_and_corrupt_writes() {
        let root = test_root("workspace-cas");
        let paths = AppPaths::for_test(&root);
        let first = serde_json::json!({"version": 3, "passage_writeups": {"writeup:one": {"body": "Synthetic"}}});
        write_store_with_expected(
            &paths,
            ProfileId::Stable,
            StoreId::Workspace,
            first.clone(),
            false,
            Some(&StoreExpectation::Missing {}),
        )
        .unwrap();
        let target = store_path(&paths, ProfileId::Stable, StoreId::Workspace);
        let bytes = fs::read(&target).unwrap();
        let second = serde_json::json!({"version": 3, "passage_writeups": {}});
        assert_eq!(
            write_store_with_expected(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                second.clone(),
                false,
                Some(&StoreExpectation::Missing {})
            )
            .unwrap_err()
            .code,
            "store_conflict"
        );
        assert_eq!(
            write_store_with_expected(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                second.clone(),
                false,
                Some(&StoreExpectation::Ok { value: Value::Null })
            )
            .unwrap_err()
            .code,
            "store_conflict"
        );
        assert_eq!(fs::read(&target).unwrap(), bytes);
        write_store_with_expected(
            &paths,
            ProfileId::Stable,
            StoreId::Workspace,
            second.clone(),
            false,
            Some(&StoreExpectation::Ok {
                value: first.clone(),
            }),
        )
        .unwrap();
        assert_eq!(
            write_store_with_expected(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                first.clone(),
                false,
                Some(&StoreExpectation::Ok { value: first })
            )
            .unwrap_err()
            .code,
            "store_conflict"
        );
        assert_eq!(
            read_store(&paths, ProfileId::Stable, StoreId::Workspace)
                .unwrap()
                .value,
            Some(second)
        );
        assert_eq!(
            read_store(&paths, ProfileId::Lab, StoreId::Workspace)
                .unwrap()
                .status,
            "missing"
        );
        fs::write(&target, b"malformed native envelope").unwrap();
        assert_eq!(
            write_store_with_expected(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                Value::Null,
                true,
                Some(&StoreExpectation::Missing {})
            )
            .unwrap_err()
            .code,
            "store_conflict"
        );
        assert_eq!(fs::read(&target).unwrap(), b"malformed native envelope");
        assert!(!fs::read_dir(paths.profile_data(ProfileId::Stable))
            .unwrap()
            .filter_map(Result::ok)
            .any(|entry| entry.file_name().to_string_lossy().contains(".corrupt-")));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stale_workspace_recovery_preserves_another_writers_repair_and_backups() {
        let root = test_root("workspace-recovery-cas");
        let paths = AppPaths::for_test(&root);
        let directory = paths.profile_data(ProfileId::Stable);
        fs::create_dir_all(&directory).unwrap();
        let target = store_path(&paths, ProfileId::Stable, StoreId::Workspace);
        fs::write(&target, b"synthetic malformed envelope").unwrap();
        assert_eq!(
            read_store(&paths, ProfileId::Stable, StoreId::Workspace)
                .unwrap()
                .status,
            "corrupt"
        );
        let repaired = serde_json::json!({"version": 3, "passage_writeups": {"other": {"body": "Keep repaired note"}}});
        assert!(
            write_store(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                repaired,
                true
            )
            .unwrap()
            .recovered_corrupt
        );
        let before = fs::read(&target).unwrap();
        let roster = || {
            let mut entries = fs::read_dir(&directory)
                .unwrap()
                .map(|entry| entry.unwrap().file_name())
                .collect::<Vec<_>>();
            entries.sort();
            entries
        };
        let backups = roster();
        assert_eq!(
            write_store(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                Value::Null,
                true
            )
            .unwrap_err()
            .code,
            "store_conflict"
        );
        assert_eq!(fs::read(&target).unwrap(), before);
        assert_eq!(roster(), backups);
        assert_eq!(
            write_store(
                &paths,
                ProfileId::Lab,
                StoreId::Workspace,
                Value::Null,
                true
            )
            .unwrap_err()
            .code,
            "store_conflict"
        );
        assert!(!store_path(&paths, ProfileId::Lab, StoreId::Workspace).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn workspace_raw_null_and_expectation_shape_are_distinct_from_missing() {
        let root = test_root("workspace-null");
        let paths = AppPaths::for_test(&root);
        write_store(
            &paths,
            ProfileId::Stable,
            StoreId::Workspace,
            Value::Null,
            false,
        )
        .unwrap();
        let expected: StoreExpectation =
            serde_json::from_value(serde_json::json!({"status": "ok", "value": null})).unwrap();
        write_store_with_expected(
            &paths,
            ProfileId::Stable,
            StoreId::Workspace,
            serde_json::json!({"version": 3}),
            false,
            Some(&expected),
        )
        .unwrap();
        assert!(
            serde_json::from_value::<StoreExpectation>(serde_json::json!({"status": "ok"}))
                .is_err()
        );
        assert!(serde_json::from_value::<StoreExpectation>(
            serde_json::json!({"status": "missing", "value": 1})
        )
        .is_err());
        assert!(serde_json::from_value::<StoreExpectation>(
            serde_json::json!({"status": "corrupt"})
        )
        .is_err());
        assert_eq!(
            write_store_with_expected(
                &paths,
                ProfileId::Stable,
                StoreId::Tags,
                Value::Null,
                false,
                Some(&StoreExpectation::Missing {})
            )
            .unwrap_err()
            .code,
            "invalid_store_expectation"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    fn workspace_lock_refuses_another_process_and_releases_on_close() {
        let root = test_root("workspace-lock");
        let paths = AppPaths::for_test(&root);
        let guard = lock_workspace(&paths, ProfileId::Stable).unwrap();
        let output = std::process::Command::new(std::env::current_exe().unwrap())
            .args([
                "--exact",
                "storage::tests::workspace_lock_child",
                "--ignored",
                "--nocapture",
            ])
            .env("BIBLEAPP_WORKSPACE_LOCK_TEST_ROOT", &root)
            .output()
            .unwrap();
        assert!(
            output.status.success(),
            "Child lock check failed: {}",
            String::from_utf8_lossy(&output.stderr)
        );
        drop(guard);
        write_store_with_expected(
            &paths,
            ProfileId::Stable,
            StoreId::Workspace,
            Value::Null,
            false,
            Some(&StoreExpectation::Missing {}),
        )
        .unwrap();
        fs::remove_dir_all(root).unwrap();
    }

    #[cfg(windows)]
    #[test]
    #[ignore = "Invoked by the parent process lock test with a unique synthetic root"]
    fn workspace_lock_child() {
        let root = PathBuf::from(
            std::env::var_os("BIBLEAPP_WORKSPACE_LOCK_TEST_ROOT")
                .expect("test parent supplies root"),
        );
        assert!(root
            .file_name()
            .unwrap()
            .to_string_lossy()
            .starts_with("bible-app-reader-workspace-lock-"));
        let paths = AppPaths::for_test(&root);
        assert_eq!(
            write_store(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                Value::Null,
                false
            )
            .unwrap_err()
            .code,
            "store_busy"
        );
        assert_eq!(
            write_store_with_expected(
                &paths,
                ProfileId::Stable,
                StoreId::Workspace,
                Value::Null,
                false,
                Some(&StoreExpectation::Missing {})
            )
            .unwrap_err()
            .code,
            "store_busy"
        );
        assert!(!store_path(&paths, ProfileId::Stable, StoreId::Workspace).exists());
    }

    #[test]
    fn build_profile_is_fixed_and_only_known_stores_are_accepted() {
        #[cfg(feature = "lab-profile")]
        assert_eq!(ProfileId::for_build(), ProfileId::Lab);
        #[cfg(not(feature = "lab-profile"))]
        assert_eq!(ProfileId::for_build(), ProfileId::Stable);
        for store in [
            "tags",
            "workspace",
            "assertions",
            "polls",
            "packages",
            "importBackups",
            "theoryWorkingSet",
        ] {
            assert!(StoreId::parse(store).is_ok());
        }
        assert!(StoreId::parse("../tags").is_err());
        assert!(StoreId::parse("unknown").is_err());
    }

    #[test]
    fn store_paths_are_contained_by_profile_directories() {
        let root = test_root("containment");
        let paths = AppPaths::for_test(&root);
        let stable = paths.profile_data(ProfileId::Stable);
        let store = store_path(&paths, ProfileId::Stable, StoreId::Workspace);
        assert!(store.starts_with(&stable));
        assert_eq!(store.file_name().unwrap(), "workspace.json");
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn atomic_writes_replace_complete_envelopes_and_profiles_are_isolated() {
        let root = test_root("atomic");
        let paths = AppPaths::for_test(&root);
        let first = serde_json::json!({"revision": 1});
        let second = serde_json::json!({"revision": 2});
        write_store(&paths, ProfileId::Stable, StoreId::Tags, first, false).unwrap();
        write_store(
            &paths,
            ProfileId::Stable,
            StoreId::Tags,
            second.clone(),
            false,
        )
        .unwrap();
        assert_eq!(
            read_store(&paths, ProfileId::Stable, StoreId::Tags)
                .unwrap()
                .value,
            Some(second)
        );
        assert_eq!(
            read_store(&paths, ProfileId::Lab, StoreId::Tags)
                .unwrap()
                .status,
            "missing"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn workspace_annotations_round_trip_on_disk_without_crossing_profiles() {
        let root = test_root("annotations");
        let paths = AppPaths::for_test(&root);
        let workspace = serde_json::json!({
            "version": 3,
            "red_letter_ranges": {"john:1:1": [
                {"start": 0, "end": 2, "text": "In", "legacy": {"keep": true}},
                {"translation_id": "bsb", "reference_key": "john:1:1", "start": 0, "end": 2, "text": "In", "classification": "red"},
                {"translation_id": "kjv", "reference_key": "john:1:1", "start": 0, "end": 2, "text": "In", "classification": "pink"},
                {"translation_id": "bsb", "reference_key": "john:1:1", "start": 17, "end": 20, "text": "was", "classification": "gray"},
                {"translation_id": "kjv", "reference_key": "john:1:1", "start": 17, "end": 20, "text": "was", "classification": "black"}
            ]},
            "token_renderings": {"john:1:1": {
                "target:source_token:bsb:new:john:1:1:2": {
                    "rendering": "my BSB beginning", "original": "ἀρχῇ", "strong_code": "G746",
                    "translation_id": "bsb", "reference_key": "john:1:1", "token_index": 2,
                    "target_id": "target:source_token:bsb:new:john:1:1:2"
                },
                "target:source_token:kjv:new:john:1:1:2": {
                    "rendering": "my KJV beginning", "original": "ἀρχῇ", "strong_code": "G746",
                    "translation_id": "kjv", "reference_key": "john:1:1", "token_index": 2,
                    "target_id": "target:source_token:kjv:new:john:1:1:2"
                },
                "@preserved:2": {"rendering": "unknown origin", "future": {"keep": true}}
            }, "ezra:5:1": {
                "target:source_token:bsb:old:ezra:5:1:12": {
                    "target_id": "target:source_token:bsb:old:ezra:5:1:12",
                    "translation_id": "bsb", "reference_key": "ezra:5:1", "token_index": 12,
                    "rendering": "legacy wording", "original": "אֱלָהּ", "strong_code": "H426", "language": "hebrew",
                    "history": [{"language": "hebrew", "rendering": "earlier wording"}], "future": {"keep": [1, 2]}
                },
                "target:source_token:kjv:old:ezra:5:1:12": {
                    "target_id": "target:source_token:kjv:old:ezra:5:1:12",
                    "translation_id": "kjv", "reference_key": "ezra:5:1", "token_index": 12,
                    "rendering": "explicit Aramaic", "original": "אֱלָהּ", "strong_code": "H426", "language": "aramaic"
                },
                "@preserved:opaque": {"language": "future", "rendering": "unscoped", "unknown": [1]}
            }},
            "unknown": {"keep": [1, 2, 3]}
        });
        write_store(
            &paths,
            ProfileId::Stable,
            StoreId::Workspace,
            workspace.clone(),
            false,
        )
        .unwrap();
        let reopened_paths = AppPaths::for_test(&root);
        assert_eq!(
            read_store(&reopened_paths, ProfileId::Stable, StoreId::Workspace)
                .unwrap()
                .value,
            Some(workspace.clone())
        );
        assert_eq!(
            read_store(&reopened_paths, ProfileId::Lab, StoreId::Workspace)
                .unwrap()
                .status,
            "missing"
        );
        let mut corrected = workspace.clone();
        corrected["token_renderings"]["ezra:5:1"]["target:source_token:bsb:old:ezra:5:1:12"]
            ["language"] = serde_json::json!("aramaic");
        write_store(
            &reopened_paths,
            ProfileId::Stable,
            StoreId::Workspace,
            corrected.clone(),
            false,
        )
        .unwrap();
        assert_eq!(
            read_store(
                &AppPaths::for_test(&root),
                ProfileId::Stable,
                StoreId::Workspace
            )
            .unwrap()
            .value,
            Some(corrected.clone())
        );
        let lab =
            serde_json::json!({"version": 3, "red_letter_ranges": {}, "token_renderings": {}});
        write_store(
            &reopened_paths,
            ProfileId::Lab,
            StoreId::Workspace,
            lab.clone(),
            false,
        )
        .unwrap();
        assert_eq!(
            read_store(&paths, ProfileId::Stable, StoreId::Workspace)
                .unwrap()
                .value,
            Some(corrected)
        );
        assert_eq!(
            read_store(&paths, ProfileId::Lab, StoreId::Workspace)
                .unwrap()
                .value,
            Some(lab)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn malformed_data_and_interrupted_temp_files_are_preserved() {
        let root = test_root("corrupt");
        let paths = AppPaths::for_test(&root);
        let directory = paths.profile_data(ProfileId::Stable);
        fs::create_dir_all(&directory).unwrap();
        let target = store_path(&paths, ProfileId::Stable, StoreId::Tags);
        fs::write(&target, b"{not-json").unwrap();
        fs::write(directory.join(".tags.tmp-interrupted"), b"partial").unwrap();
        let read = read_store(&paths, ProfileId::Stable, StoreId::Tags).unwrap();
        assert_eq!(read.status, "corrupt");
        assert_eq!(read.temporary_files, 1);
        assert!(write_store(
            &paths,
            ProfileId::Stable,
            StoreId::Tags,
            serde_json::json!({}),
            false
        )
        .is_err());
        let recovered = write_store(
            &paths,
            ProfileId::Stable,
            StoreId::Tags,
            serde_json::json!({"recovered": true}),
            true,
        )
        .unwrap();
        assert!(recovered.recovered_corrupt);
        assert!(fs::read_dir(&directory).unwrap().flatten().any(|entry| {
            entry
                .file_name()
                .to_string_lossy()
                .starts_with("tags.corrupt-")
        }));
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn theory_store_name_and_lab_path_are_canonical() {
        assert_eq!(
            StoreId::parse("theoryWorkingSet").unwrap(),
            StoreId::TheoryWorkingSet
        );
        for invalid in [
            "../theoryWorkingSet",
            "lab/theoryWorkingSet",
            "theoryWorkingSet.json",
            "theoryworkingSet",
        ] {
            assert!(StoreId::parse(invalid).is_err());
        }
        let root = test_root("theory-containment");
        let paths = AppPaths::for_test(&root);
        let target = store_path(&paths, ProfileId::Lab, StoreId::TheoryWorkingSet);
        assert!(target.starts_with(paths.profile_data(ProfileId::Lab)));
        assert!(!target.starts_with(paths.profile_data(ProfileId::Stable)));
        assert_eq!(target.file_name().unwrap(), "theoryWorkingSet.json");
        assert!(!paths.profile_data(ProfileId::Lab).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn stable_rejects_theory_store_before_read_write_or_recovery_io() {
        let root = test_root("theory-stable-rejection");
        let paths = AppPaths::for_test(&root);
        // AppPaths::for_test does not create any profile directories. Rejection
        // must precede read_store's mkdir and write_store's existence/read path.
        assert_eq!(
            read_store(&paths, ProfileId::Stable, StoreId::TheoryWorkingSet)
                .unwrap_err()
                .code,
            "store_profile_unavailable"
        );
        for recover in [false, true] {
            assert_eq!(
                write_store(
                    &paths,
                    ProfileId::Stable,
                    StoreId::TheoryWorkingSet,
                    serde_json::json!({"kind": "bibleapp:lab-theory-state"}),
                    recover,
                )
                .unwrap_err()
                .code,
                "store_profile_unavailable"
            );
        }
        assert_eq!(fs::read_dir(&root).unwrap().count(), 0);
        #[cfg(not(feature = "lab-profile"))]
        assert_eq!(
            read_store(&paths, ProfileId::for_build(), StoreId::TheoryWorkingSet)
                .unwrap_err()
                .code,
            "store_profile_unavailable"
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lab_theory_value_round_trips_and_replaces_one_complete_atomic_store() {
        let root = test_root("theory-roundtrip");
        let paths = AppPaths::for_test(&root);
        let store = StoreId::TheoryWorkingSet;
        assert_eq!(
            read_store(&paths, ProfileId::Lab, store).unwrap().status,
            "missing"
        );
        // Native storage keeps the domain value opaque. JavaScript owns strict
        // factory rehydration; these bytes exercise complete-value preservation.
        let first = serde_json::json!({
            "kind": "bibleapp:lab-theory-state", "version": 1, "profile": "lab",
            "working_set": {
                "revision": 1, "quote": "  My sheep — exact snapshot  ",
                "history": [{"before": null, "after": {"role": "supports"}}]
            }
        });
        write_store(&paths, ProfileId::Lab, store, first.clone(), false).unwrap();
        let mut second = first;
        second["working_set"]["revision"] = serde_json::json!(2);
        second["working_set"]["history"][0]["after"]["role"] = serde_json::json!("challenges");
        assert_eq!(
            write_store(&paths, ProfileId::Lab, store, second.clone(), false)
                .unwrap()
                .status,
            "saved"
        );
        let reopened = AppPaths::for_test(&root);
        assert_eq!(
            read_store(&reopened, ProfileId::Lab, store).unwrap().value,
            Some(second.clone())
        );
        let bytes = fs::read(store_path(&paths, ProfileId::Lab, store)).unwrap();
        let native: Value = serde_json::from_slice(&bytes).unwrap();
        assert_eq!(native["schema_version"], INTERNAL_SCHEMA_VERSION);
        assert_eq!(native["profile_id"], "lab");
        assert_eq!(native["store_id"], "theoryWorkingSet");
        assert_eq!(native["value"], second);
        assert_eq!(
            fs::read_dir(paths.profile_data(ProfileId::Lab))
                .unwrap()
                .count(),
            1,
            "Successful replacement leaves one complete logical-store file"
        );
        assert!(!paths.profile_data(ProfileId::Stable).exists());
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn lab_theory_corruption_and_interrupted_writes_require_explicit_recovery() {
        let root = test_root("theory-corruption");
        let paths = AppPaths::for_test(&root);
        let store = StoreId::TheoryWorkingSet;
        let directory = paths.profile_data(ProfileId::Lab);
        fs::create_dir_all(&directory).unwrap();
        let target = store_path(&paths, ProfileId::Lab, store);
        let original = b"{malformed-theory-store";
        fs::write(&target, original).unwrap();
        let interrupted = directory.join(".theoryWorkingSet.tmp-interrupted");
        fs::write(&interrupted, b"partial").unwrap();
        let read = read_store(&paths, ProfileId::Lab, store).unwrap();
        assert_eq!(read.status, "corrupt");
        assert_eq!(read.value, None);
        assert_eq!(read.temporary_files, 1);
        let replacement = serde_json::json!({
            "kind": "bibleapp:lab-theory-state", "version": 1,
            "profile": "lab", "working_set": {}
        });
        assert_eq!(
            write_store(&paths, ProfileId::Lab, store, replacement.clone(), false)
                .unwrap_err()
                .code,
            "corrupt_store_preserved"
        );
        assert_eq!(fs::read(&target).unwrap(), original);
        let recovered =
            write_store(&paths, ProfileId::Lab, store, replacement.clone(), true).unwrap();
        assert!(recovered.recovered_corrupt);
        let backups: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("theoryWorkingSet.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path()).unwrap(), original);
        assert_eq!(fs::read(&interrupted).unwrap(), b"partial");
        assert_eq!(
            read_store(&paths, ProfileId::Lab, store).unwrap().value,
            Some(replacement)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn explicit_theory_recovery_preserves_domain_invalid_outer_valid_bytes() {
        let root = test_root("theory-domain-recovery");
        let paths = AppPaths::for_test(&root);
        let store = StoreId::TheoryWorkingSet;
        // The native envelope is valid, but the domain rehydrator rejects the
        // future version. Its explicit recovery flag must still retain bytes.
        let future = serde_json::json!({
            "kind": "bibleapp:lab-theory-state", "version": 99,
            "profile": "lab", "working_set": {"historical": ["retain", "exactly"]}
        });
        write_store(&paths, ProfileId::Lab, store, future.clone(), false).unwrap();
        assert_eq!(
            read_store(&paths, ProfileId::Lab, store).unwrap().value,
            Some(future)
        );
        let target = store_path(&paths, ProfileId::Lab, store);
        let original = fs::read(&target).unwrap();
        let replacement = serde_json::json!({
            "kind": "bibleapp:lab-theory-state", "version": 1,
            "profile": "lab", "working_set": {}
        });
        assert!(
            write_store(&paths, ProfileId::Lab, store, replacement.clone(), true)
                .unwrap()
                .recovered_corrupt
        );
        let directory = paths.profile_data(ProfileId::Lab);
        let backups: Vec<_> = fs::read_dir(&directory)
            .unwrap()
            .flatten()
            .filter(|entry| {
                entry
                    .file_name()
                    .to_string_lossy()
                    .starts_with("theoryWorkingSet.corrupt-")
            })
            .collect();
        assert_eq!(backups.len(), 1);
        assert_eq!(fs::read(backups[0].path()).unwrap(), original);
        assert_eq!(
            read_store(&paths, ProfileId::Lab, store).unwrap().value,
            Some(replacement)
        );
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn maximum_size_is_enforced_before_writing() {
        let root = test_root("maximum");
        let target = root.join("oversized.json");
        let bytes = vec![b'x'; 33 * 1024 * 1024];
        let error =
            atomic_write_bytes(&target, &bytes, MAX_BACKUP_BYTES, ".oversized.tmp-").unwrap_err();
        assert_eq!(error.code, "file_too_large");
        assert!(!target.exists());
        fs::remove_dir_all(root).unwrap();
    }
}
