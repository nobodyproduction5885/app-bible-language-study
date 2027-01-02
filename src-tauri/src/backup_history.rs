use crate::error::NativeError;
use crate::state::AppState;
use crate::storage::ProfileId;
use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::io::{BufRead, BufReader, Write};
use std::path::PathBuf;
use std::process::{Command, Stdio};
use tauri::State;

// One scoped command. The webview cannot select an executable, a directory,
// the destination profile, or an arbitrary ZIP. Serialize the request as data.
#[derive(Serialize, Deserialize)]
#[serde(tag = "action", rename_all = "lowercase", deny_unknown_fields)]
pub enum HistoryRequest {
    List,
    Backup {},
    Preview {
        source: String,
        kind: String,
        name: String,
    },
    Restore {
        source: String,
        kind: String,
        name: String,
        digest: String,
    },
}

fn unavailable() -> NativeError {
    NativeError::new(
        "backup_service",
        "Automatic backups need the installed Windows backup tools and Python 3.13.",
    )
}

fn call_helper(request: HistoryRequest) -> Result<Value, NativeError> {
    let json = serde_json::to_string(&request).map_err(|_| unavailable())?;
    if json.len() > 512 || !json.is_ascii() {
        return Err(unavailable());
    }
    let home = PathBuf::from(std::env::var_os("LOCALAPPDATA").ok_or_else(unavailable)?);
    let python = home.join("Programs/Python/Python313/python.exe");
    if !python.is_absolute() || !python.is_file() {
        return Err(unavailable());
    }
    let exe = std::env::current_exe().map_err(|_| unavailable())?;
    let mut command = Command::new(python);
    #[cfg(windows)]
    {
        use std::os::windows::process::CommandExt;
        command.creation_flags(0x08000000); // CREATE_NO_WINDOW
    }
    let mut child = command
        .args(["-I", "-S", "-B", "-X", "utf8", "-"])
        .arg(json)
        .arg(exe)
        .arg(std::process::id().to_string())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .map_err(|_| unavailable())?;
    let mut input = child.stdin.take().ok_or_else(unavailable)?;
    input
        .write_all(include_bytes!("../../scripts/desktop-history.py"))
        .map_err(|_| unavailable())?;
    drop(input);
    let mut line = String::new();
    BufReader::new(child.stdout.take().ok_or_else(unavailable)?)
        .read_line(&mut line)
        .map_err(|_| unavailable())?;
    let response: Value = serde_json::from_str(&line).map_err(|_| unavailable())?;
    // Acknowledged workers retain their lock after the first response. The
    // backup writes progress locally and the restore waits for reader exit.
    let worker = matches!(
        request,
        HistoryRequest::Restore { .. } | HistoryRequest::Backup {}
    );
    if !worker || response["ready"] != true {
        child.wait().map_err(|_| unavailable())?;
    }
    Ok(response)
}

#[tauri::command]
pub async fn backup_history(
    request: HistoryRequest,
    state: State<'_, AppState>,
) -> Result<Value, NativeError> {
    if state.application_id != "com.nobodyworld.bibleappreader.berean"
        || state.startup_profile != ProfileId::Stable
        || cfg!(debug_assertions)
    {
        return Err(unavailable());
    }
    tauri::async_runtime::spawn_blocking(move || call_helper(request))
        .await
        .map_err(|_| unavailable())?
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn history_rejects_unknown_actions_and_path_overrides() {
        assert!(serde_json::from_str::<HistoryRequest>(r#"{"action":"backup"}"#).is_ok());
        for json in [
            r#"{"action":"delete"}"#,
            r#"{"action":"backup","path":"other"}"#,
            r#"{"action":"restore","name":"a","kind":"Notes","source":"primary"}"#,
            r#"{"action":"preview","name":"a","kind":"Notes","source":"primary","path":"other"}"#,
        ] {
            assert!(serde_json::from_str::<HistoryRequest>(json).is_err());
        }
    }
}
