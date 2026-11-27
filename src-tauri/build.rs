fn main() {
    let manifest = tauri_build::AppManifest::new().commands(&[
        "save_export",
        "about",
        "open_external",
        "updates_enabled",
        "fetch_public_market_data",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(manifest))
        .expect("failed to build Heartchart application metadata");
}
