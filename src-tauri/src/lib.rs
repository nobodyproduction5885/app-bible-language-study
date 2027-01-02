mod backup_history;
mod commands;
#[cfg(debug_assertions)]
mod e2e;
mod error;
mod logging;
mod security;
mod state;
mod storage;

use backup_history::backup_history;
use commands::{
    desktop_environment, native_flush_status, open_backup, open_external_url, read_packaged_data,
    read_user_store, save_backup, write_user_store,
};
use security::navigation_policy_plugin;
use state::AppState;
use tauri::Manager;

pub fn run() {
    let context = tauri::generate_context!();
    #[cfg(debug_assertions)]
    if e2e::preflight(
        &context
            .config()
            .app
            .windows
            .iter()
            .map(|window| window.data_directory.as_deref())
            .collect::<Vec<_>>(),
    )
    .expect("Native E2E isolation refused before application startup")
    {
        return;
    }
    tauri::Builder::default()
        .plugin(navigation_policy_plugin())
        .plugin(tauri_plugin_opener::init())
        .setup(|app| {
            let state = AppState::from_app(app)?;
            state.logger.event("application_started");
            app.manage(state);
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            backup_history,
            desktop_environment,
            read_user_store,
            write_user_store,
            native_flush_status,
            read_packaged_data,
            save_backup,
            open_backup,
            open_external_url,
        ])
        .run(context)
        .expect("Bible App Reader encountered a native runtime failure");
}
