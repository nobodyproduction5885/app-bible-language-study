// Debug acceptance only. This module is not compiled into release binaries.
// Validate before Builder/run: Tauri otherwise checks the owner default WebView
// directory before the WebView2 environment override takes effect.
use crate::storage::ProfileId;
use serde_json::json;
use std::fs;
use std::path::{Component, Path};

fn ordinary_directory(path: &Path) -> Result<(), String> {
    if !path.is_absolute()
        || path
            .components()
            .any(|part| matches!(part, Component::ParentDir | Component::CurDir))
    {
        return Err("E2E isolation requires a normalized absolute directory".into());
    }
    for ancestor in path.ancestors() {
        let metadata =
            fs::symlink_metadata(ancestor).map_err(|_| "E2E isolation directory is unavailable")?;
        if !metadata.is_dir() || metadata.file_type().is_symlink() {
            return Err("E2E isolation refuses redirected directory ancestry".into());
        }
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            if metadata.file_attributes() & 0x400 != 0 {
                return Err("E2E isolation refuses reparse directory ancestry".into());
            }
        }
    }
    Ok(())
}

fn validate(
    root: &Path,
    inherited: &Path,
    windows: &[Option<&Path>],
    profile: &str,
) -> Result<(), String> {
    ordinary_directory(root)?;
    if !root
        .file_name()
        .and_then(|part| part.to_str())
        .is_some_and(|name| name.starts_with("bibleapp-e2e-"))
    {
        return Err("E2E isolation requires a task-owned test root".into());
    }
    if !matches!(profile, "stable" | "lab") {
        return Err("E2E isolation profile is invalid".into());
    }
    let expected = root.join("webview").join(profile);
    ordinary_directory(&expected)?;
    ordinary_directory(inherited)?;
    if windows.len() != 1 {
        return Err("E2E isolation requires exactly one configured window".into());
    }
    let configured = windows[0].ok_or("E2E Tauri dataDirectory is missing")?;
    ordinary_directory(configured)?;
    let canonical = fs::canonicalize(expected).map_err(|_| "E2E profile cannot be resolved")?;
    if fs::canonicalize(inherited).map_err(|_| "E2E inherited profile cannot be resolved")?
        != canonical
        || fs::canonicalize(configured).map_err(|_| "E2E configured profile cannot be resolved")?
            != canonical
    {
        return Err("E2E inherited/compiled WebView2 profile mismatch".into());
    }
    Ok(())
}

pub fn preflight(windows: &[Option<&Path>]) -> Result<bool, String> {
    let inspect = std::env::args().any(|arg| arg == "--bibleapp-e2e-inspect");
    let automation = std::env::var_os("TAURI_WEBVIEW_AUTOMATION").is_some();
    let Some(root) = std::env::var_os("BIBLEAPP_E2E_ROOT") else {
        return if inspect || automation {
            Err("E2E application root is required".into())
        } else {
            Ok(false)
        };
    };
    let inherited = std::env::var_os("WEBVIEW2_USER_DATA_FOLDER")
        .ok_or("E2E WebView2 profile override is required")?;
    let profile = ProfileId::for_build().as_str();
    let root = Path::new(&root);
    let inherited = Path::new(&inherited);
    validate(root, inherited, windows, profile)?;
    if inspect {
        println!(
            "{}",
            json!({
                "status": "PASS", "profile": profile, "root": root,
                "configured_udf": windows[0], "inherited_udf": inherited,
                "application_started": false, "pid": std::process::id()
            })
        );
    }
    Ok(inspect)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicU64, Ordering};
    static NEXT: AtomicU64 = AtomicU64::new(0);

    #[test]
    fn early_gate_requires_the_same_existing_root_and_compiled_profile() {
        let root = std::env::temp_dir().join(format!(
            "bibleapp-e2e-guard-{}-{}",
            std::process::id(),
            NEXT.fetch_add(1, Ordering::Relaxed)
        ));
        let stable = root.join("webview/stable");
        let lab = root.join("webview/lab");
        fs::create_dir_all(&stable).unwrap();
        fs::create_dir_all(&lab).unwrap();
        assert!(validate(&root, &stable, &[Some(&stable)], "stable").is_ok());
        assert!(validate(&root, &lab, &[Some(&lab)], "lab").is_ok());
        assert!(validate(&root, &stable, &[None], "stable").is_err());
        assert!(validate(&root, &lab, &[Some(&stable)], "stable").is_err());
        assert!(validate(&root, &stable, &[Some(&lab)], "stable").is_err());
        assert!(validate(&root, &stable, &[], "stable").is_err());
        assert!(validate(&root, &stable, &[Some(&stable), Some(&stable)], "stable").is_err());
        assert!(validate(&root, &stable, &[Some(&stable)], "unknown").is_err());
        assert!(validate(Path::new("relative"), &stable, &[Some(&stable)], "stable").is_err());
        assert!(validate(&root.join("missing"), &stable, &[Some(&stable)], "stable").is_err());
        assert!(validate(&root.join(".."), &stable, &[Some(&stable)], "stable").is_err());
        assert!(
            !root.join("missing").exists(),
            "Refused paths must not be created"
        );
        // Synthetic test evidence is intentionally retained.
    }
}
