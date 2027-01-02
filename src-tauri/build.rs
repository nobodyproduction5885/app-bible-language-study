// Tauri's default invoke_handler commands are visible to every app WebView.
// Enroll the intended native entrypoints into the explicit capability ACL.
// Keep this list synchronized with src/lib.rs and permissions/desktop.toml.
fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(
        tauri_build::AppManifest::new().commands(&[
            "backup_history",
            "desktop_environment",
            "read_user_store",
            "write_user_store",
            "native_flush_status",
            "read_packaged_data",
            "save_backup",
            "open_backup",
            "open_external_url",
        ]),
    ))
    .expect("Failed to generate the Bible App Reader native application ACL");
}
