use base64::{engine::general_purpose::STANDARD, Engine};
use tauri::async_runtime::Mutex;
#[cfg(desktop)]
use tauri::Manager;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::{FsExt, OpenOptions};
use tauri_plugin_opener::OpenerExt;

#[tauri::command]
async fn save_export(
    app: tauri::AppHandle,
    name: String,
    payload: String,
    picker: tauri::State<'_, Mutex<()>>,
) -> Result<bool, String> {
    const MAX_EXPORT_BYTES: usize = 64 * 1024 * 1024;
    let extension = name.rsplit_once('.').map(|(_, extension)| extension);
    let Some(extension @ ("json" | "csv" | "png" | "txt" | "hcs")) = extension else {
        return Err("Unsupported export type.".into());
    };
    if payload.len() > MAX_EXPORT_BYTES.div_ceil(3) * 4
        || name.len() > 180
        || name.starts_with('.')
        || !name
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || b" ._-".contains(&c))
    {
        return Err("The export name or size is invalid.".into());
    }
    let _open_picker = picker
        .try_lock()
        .map_err(|_| "Finish the current export first.")?;
    let bytes = STANDARD
        .decode(payload.as_bytes())
        .map_err(|_| "Invalid export data.")?;
    if bytes.len() > MAX_EXPORT_BYTES {
        return Err("The export exceeds the file size limit.".into());
    }
    let dialog = app.dialog().file().set_file_name(&name);
    #[cfg(desktop)]
    let dialog = dialog.add_filter("Heartchart export", &[extension]);
    #[cfg(desktop)]
    let dialog = match app.get_webview_window("main") {
        Some(window) => dialog.set_parent(&window),
        None => dialog,
    };
    #[cfg(mobile)]
    let _ = extension;
    let Some(path) = dialog.blocking_save_file() else {
        return Ok(false);
    };
    let mut options = OpenOptions::new();
    options.write(true).create(true).truncate(true);
    let result = app
        .fs()
        .open(path.clone(), options)
        .and_then(|mut file| std::io::Write::write_all(&mut file, &bytes));
    #[cfg(target_os = "ios")]
    let _ = app.fs().stop_accessing_security_scoped_resource(path);
    result.map_err(|error| error.to_string())?;
    Ok(true)
}

#[tauri::command]
fn about(app: tauri::AppHandle) {
    let info = app.package_info();
    app.dialog()
        .message(format!(
            "Version {}\nMulti-exchange market charting terminal",
            info.version
        ))
        .title(format!(
            "About {}",
            app.config().product_name.as_deref().unwrap_or("Heartchart")
        ))
        .show(|_| {});
}

#[tauri::command]
fn updates_enabled(app: tauri::AppHandle) -> bool {
    #[cfg(desktop)]
    {
        use tauri_plugin_updater::{Config, UpdaterExt};
        let Some(settings) = app.config().plugins.0.get("updater") else {
            return false;
        };
        let Ok(config) = serde_json::from_value::<Config>(settings.clone()) else {
            return false;
        };
        !config.pubkey.trim().is_empty()
            && !config.endpoints.is_empty()
            && config.endpoints.iter().all(|url| url.scheme() == "https")
            && app.updater().is_ok()
    }
    #[cfg(mobile)]
    {
        let _ = app;
        false
    }
}

fn is_app_origin(url: &Url, dev_url: Option<&Url>) -> bool {
    if !url.username().is_empty() || url.password().is_some() {
        return false;
    }
    matches!(
        (url.scheme(), url.host_str(), url.port()),
        ("tauri", Some("localhost"), None) | ("https", Some("tauri.localhost"), None)
    ) || cfg!(debug_assertions) && dev_url.is_some_and(|expected| url.origin() == expected.origin())
}

fn open_https(app: &tauri::AppHandle, url: &Url) {
    let _ = open_external(app.clone(), url.to_string());
}

#[tauri::command]
fn open_external(app: tauri::AppHandle, url: String) -> Result<(), String> {
    if url.len() > 4096 {
        return Err("The link is too long.".into());
    }
    let url = Url::parse(&url).map_err(|_| "Invalid link.")?;
    if url.scheme() != "https"
        || url.host_str().is_none()
        || !url.username().is_empty()
        || url.password().is_some()
    {
        return Err("Only HTTPS links without embedded credentials can be opened.".into());
    }
    app.opener()
        .open_url(url.as_str(), None::<&str>)
        .map_err(|error| error.to_string())
}

#[cfg(desktop)]
fn desktop_menu(app: &tauri::App) -> tauri::Result<()> {
    use tauri::menu::{Menu, MenuItem, PredefinedMenuItem, Submenu};
    use tauri::Emitter;
    let name = app.config().product_name.as_deref().unwrap_or("Heartchart");
    let about_item = MenuItem::with_id(app, "about", format!("About {name}"), true, None::<&str>)?;
    let updates = MenuItem::with_id(app, "updates", "Check for Updates…", true, None::<&str>)?;
    let backup = MenuItem::with_id(
        app,
        "backup",
        "Storage & Backups",
        true,
        "CmdOrCtrl+Shift+B".into(),
    )?;
    let fullscreen =
        MenuItem::with_id(app, "fullscreen", "Toggle Full Screen", true, "F11".into())?;
    let menu = Menu::with_items(
        app,
        &[
            &Submenu::with_items(
                app,
                name,
                true,
                &[&about_item, &updates, &PredefinedMenuItem::quit(app, None)?],
            )?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[&backup, &PredefinedMenuItem::close_window(app, None)?],
            )?,
            &Submenu::with_items(
                app,
                "Edit",
                true,
                &[
                    &PredefinedMenuItem::undo(app, None)?,
                    &PredefinedMenuItem::redo(app, None)?,
                    &PredefinedMenuItem::cut(app, None)?,
                    &PredefinedMenuItem::copy(app, None)?,
                    &PredefinedMenuItem::paste(app, None)?,
                    &PredefinedMenuItem::select_all(app, None)?,
                ],
            )?,
            &Submenu::with_items(
                app,
                "Window",
                true,
                &[
                    &PredefinedMenuItem::minimize(app, None)?,
                    &PredefinedMenuItem::maximize(app, None)?,
                    &fullscreen,
                ],
            )?,
        ],
    )?;
    app.set_menu(menu)?;
    app.on_menu_event(|app, event| match event.id().as_ref() {
        "about" => about(app.clone()),
        "backup" | "updates" | "fullscreen" => {
            let _ = app.emit("heartchart-menu", event.id().as_ref());
        }
        _ => {}
    });
    Ok(())
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    let builder = tauri::Builder::default()
        .plugin(tauri_plugin_clipboard_manager::init())
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_fs::init())
        .plugin(tauri_plugin_notification::init())
        .plugin(
            tauri_plugin_opener::Builder::default()
                .open_js_links_on_click(false)
                .build(),
        )
        .manage(Mutex::new(()));
    #[cfg(desktop)]
    let builder = {
        use tauri_plugin_window_state::{Builder, StateFlags};
        builder.plugin(
            Builder::default()
                .with_state_flags(StateFlags::all() & !StateFlags::FULLSCREEN)
                .build(),
        )
    };
    builder
        .invoke_handler(tauri::generate_handler![
            save_export,
            about,
            open_external,
            updates_enabled
        ])
        .setup(|app| {
            #[cfg(desktop)]
            {
                if app.config().plugins.0.contains_key("updater") {
                    app.handle()
                        .plugin(tauri_plugin_updater::Builder::new().build())?;
                }
                desktop_menu(app).map_err(|error| {
                    std::io::Error::other(format!("Creating the Heartchart menu: {error}"))
                })?;
            }
            let mut config = app.config().app.windows[0].clone();
            config.url = WebviewUrl::App("index.html".into());
            let navigation_app = app.handle().clone();
            let opener_app = navigation_app.clone();
            let dev_url = app.config().build.dev_url.clone();
            WebviewWindowBuilder::from_config(app, &config)?
                .on_navigation(move |url| {
                    if is_app_origin(url, dev_url.as_ref()) {
                        return true;
                    }
                    open_https(&navigation_app, url);
                    false
                })
                .on_new_window(move |url, _| {
                    open_https(&opener_app, &url);
                    tauri::webview::NewWindowResponse::Deny
                })
                .build()
                .map_err(|error| {
                    std::io::Error::other(format!("Creating the Heartchart window: {error}"))
                })?;
            Ok(())
        })
        .run(tauri::generate_context!())
        .expect("failed to run Heartchart");
}

#[cfg(test)]
mod tests {
    use super::{is_app_origin, Url};

    #[test]
    fn production_navigation_accepts_only_the_app_origins() {
        for local in [
            "tauri://localhost/index.html",
            "https://tauri.localhost/index.html",
        ] {
            assert!(is_app_origin(&Url::parse(local).unwrap(), None));
        }
        for remote in [
            "https://tauri.localhost.example/index.html",
            "https://tauri.localhost:8080/index.html",
            "https://user@tauri.localhost/index.html",
            "http://tauri.localhost/index.html",
            "file:///index.html",
        ] {
            assert!(!is_app_origin(&Url::parse(remote).unwrap(), None));
        }
    }
}
