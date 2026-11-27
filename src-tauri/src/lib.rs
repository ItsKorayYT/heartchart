use base64::{engine::general_purpose::STANDARD, Engine};
use serde::Serialize;
use std::sync::atomic::{AtomicUsize, Ordering};
use std::time::Duration;
use tauri::async_runtime::Mutex;
#[cfg(desktop)]
use tauri::Manager;
use tauri::{Url, WebviewUrl, WebviewWindowBuilder};
use tauri_plugin_dialog::DialogExt;
use tauri_plugin_fs::{FsExt, OpenOptions};
use tauri_plugin_opener::OpenerExt;

struct MarketHttp(reqwest::Client);

#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
struct MarketHttpResponse {
    status: u16,
    retry_after: Option<String>,
    body: String,
}

const MAX_MARKET_URL_BYTES: usize = 2048;
const MAX_MARKET_RESPONSE_BYTES: usize = 16 * 1024 * 1024;
/// Upper bound on public market-data requests that may be in flight at once.
/// The renderer is expected to pace requests, but the native bridge must not
/// allow unbounded concurrent downloads of 16 MiB responses.
const MAX_MARKET_CONCURRENCY: usize = 8;
const ALLOWED_PUBLIC_MARKET_ENDPOINTS: &[(&str, &[&str])] = &[
    (
        "futures.kraken.com",
        &["/derivatives/api/v3/", "/api/charts/v1/"],
    ),
    ("api.mexc.com", &["/api/v3/"]),
    ("contract.mexc.com", &["/api/v1/contract/"]),
    ("api.kucoin.com", &["/api/v1/", "/api/ua/v2/market/"]),
    ("api-futures.kucoin.com", &["/api/v1/"]),
    ("www.deribit.com", &["/api/v2/public/"]),
    ("api-pub.bitfinex.com", &["/v2/"]),
    ("eodhd.com", &["/api/"]),
];

static MARKET_IN_FLIGHT: AtomicUsize = AtomicUsize::new(0);

/// Releases one concurrency slot when the request finishes or fails.
struct MarketRequestSlot;

impl Drop for MarketRequestSlot {
    fn drop(&mut self) {
        MARKET_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
    }
}

fn acquire_market_slot() -> Result<MarketRequestSlot, String> {
    let previous = MARKET_IN_FLIGHT.fetch_add(1, Ordering::SeqCst);
    if previous >= MAX_MARKET_CONCURRENCY {
        MARKET_IN_FLIGHT.fetch_sub(1, Ordering::SeqCst);
        return Err("Too many concurrent public market-data requests.".into());
    }
    Ok(MarketRequestSlot)
}

/// Decodes one layer of percent-encoding in a URL path. Returns `None` for
/// malformed escapes or non-UTF-8 output.
fn percent_decode_path(path: &str) -> Option<String> {
    let bytes = path.as_bytes();
    let mut out = Vec::with_capacity(bytes.len());
    let mut index = 0;
    while index < bytes.len() {
        if bytes[index] == b'%' {
            if index + 2 >= bytes.len() {
                return None;
            }
            let high = (bytes[index + 1] as char).to_digit(16)?;
            let low = (bytes[index + 2] as char).to_digit(16)?;
            out.push((high * 16 + low) as u8);
            index += 3;
        } else {
            out.push(bytes[index]);
            index += 1;
        }
    }
    String::from_utf8(out).ok()
}

/// True when a decoded path still carries an escape, traversal or control byte.
fn decoded_path_is_unsafe(decoded: &str) -> bool {
    decoded.contains('%')
        || decoded.contains("..")
        || decoded.contains('\\')
        || decoded.contains('\0')
        || decoded
            .bytes()
            .any(|byte| byte < 0x20 || byte == 0x7f)
}

fn validate_public_market_url(raw: &str) -> Result<Url, String> {
    if raw.is_empty() || raw.len() > MAX_MARKET_URL_BYTES {
        return Err("Market data URL length is out of bounds.".into());
    }
    let url = Url::parse(raw).map_err(|_| "Invalid market data URL.".to_string())?;
    if url.scheme() != "https"
        || !url.username().is_empty()
        || url.password().is_some()
        || url.port().is_some()
        || url.fragment().is_some()
    {
        return Err("Only plain HTTPS public market-data endpoints are permitted.".into());
    }
    let host = url
        .host_str()
        .ok_or_else(|| "Missing market-data host.".to_string())?
        .to_ascii_lowercase();
    let path = url.path();
    if path.contains('\\') {
        return Err("Path traversal is not permitted in market-data URLs.".into());
    }
    // Normalise one layer of percent-encoding before matching. Providers encode
    // symbols (for example a base currency containing a slash), so encodings are
    // legitimate - but the decoded path must not hide traversal or escapes.
    let decoded = percent_decode_path(path).ok_or_else(|| {
        "Malformed percent-encoding is not permitted in market-data URLs.".to_string()
    })?;
    if decoded_path_is_unsafe(&decoded) {
        return Err("Path traversal is not permitted in market-data URLs.".into());
    }
    let allowed = ALLOWED_PUBLIC_MARKET_ENDPOINTS
        .iter()
        .find(|(allowed_host, _)| *allowed_host == host)
        .is_some_and(|(_, prefixes)| prefixes.iter().any(|prefix| decoded.starts_with(prefix)));
    if !allowed {
        return Err("Host or path is outside the permitted public market-data scope.".into());
    }
    Ok(url)
}

#[cfg(target_os = "android")]
fn load_android_system_certs() -> Vec<reqwest::Certificate> {
    let mut certs = Vec::new();
    for dir in [
        "/apex/com.android.conscrypt/cacerts",
        "/system/etc/security/cacerts",
    ] {
        let Ok(entries) = std::fs::read_dir(dir) else {
            continue;
        };
        for entry in entries.flatten() {
            let Ok(bytes) = std::fs::read(entry.path()) else {
                continue;
            };
            if let Ok(bundle) = reqwest::Certificate::from_pem_bundle(&bytes) {
                certs.extend(bundle);
            } else if let Ok(cert) = reqwest::Certificate::from_pem(&bytes) {
                certs.push(cert);
            } else if let Ok(cert) = reqwest::Certificate::from_der(&bytes) {
                certs.push(cert);
            }
        }
        if !certs.is_empty() {
            break;
        }
    }
    certs
}

fn build_market_http() -> reqwest::Client {
    let _ = rustls::crypto::ring::default_provider().install_default();
    #[allow(unused_mut)]
    let mut builder = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .connect_timeout(Duration::from_secs(10))
        .user_agent(concat!("Heartchart/", env!("CARGO_PKG_VERSION")));
    #[cfg(target_os = "android")]
    {
        let certs = load_android_system_certs();
        if !certs.is_empty() {
            builder = builder.tls_certs_only(certs);
        }
    }
    builder
        .build()
        .expect("failed to initialize Heartchart public market-data HTTP client")
}

#[tauri::command]
async fn fetch_public_market_data(
    url: String,
    timeout_ms: Option<u64>,
    client: tauri::State<'_, MarketHttp>,
) -> Result<MarketHttpResponse, String> {
    let parsed = validate_public_market_url(&url)?;
    let _slot = acquire_market_slot()?;
    let timeout = Duration::from_millis(timeout_ms.unwrap_or(15_000).clamp(1_000, 30_000));
    let mut response = client
        .0
        .get(parsed)
        .header(reqwest::header::ACCEPT, "application/json")
        .timeout(timeout)
        .send()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "timeout: The provider did not respond in time.".to_string()
            } else if error.is_connect() {
                "network: Could not reach the provider over HTTPS.".to_string()
            } else if let Some(status) = error.status() {
                // Never forward the raw error: reqwest includes the full request
                // URL (and therefore any query-string API token) in its message.
                format!("network: The provider returned HTTP {}.", status.as_u16())
            } else {
                "network: The provider request failed.".to_string()
            }
        })?;
    let status = response.status().as_u16();
    let retry_after = response
        .headers()
        .get(reqwest::header::RETRY_AFTER)
        .and_then(|value| value.to_str().ok())
        .map(str::to_string);
    let mut bytes = Vec::new();
    while let Some(chunk) = response
        .chunk()
        .await
        .map_err(|error| {
            if error.is_timeout() {
                "timeout: The provider timed out while streaming the response.".to_string()
            } else {
                format!("network: {error}")
            }
        })?
    {
        if bytes.len().saturating_add(chunk.len()) > MAX_MARKET_RESPONSE_BYTES {
            return Err("Response exceeded the 16 MiB public market-data limit.".into());
        }
        bytes.extend_from_slice(&chunk);
    }
    let body = String::from_utf8(bytes)
        .map_err(|_| "The provider returned non-UTF-8 response data.".to_string())?;
    Ok(MarketHttpResponse {
        status,
        retry_after,
        body,
    })
}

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
        .manage(Mutex::new(()))
        .manage(MarketHttp(build_market_http()));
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
            updates_enabled,
            fetch_public_market_data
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
    use super::{
        acquire_market_slot, is_app_origin, validate_public_market_url, Url,
        MAX_MARKET_CONCURRENCY,
    };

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

    #[test]
    fn public_market_http_allows_only_scoped_endpoints() {
        for allowed in [
            "https://futures.kraken.com/derivatives/api/v3/instruments",
            "https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1h?from=1&to=2",
            "https://api.mexc.com/api/v3/exchangeInfo",
            "https://contract.mexc.com/api/v1/contract/detail",
            "https://api.kucoin.com/api/v1/symbols",
            "https://api.kucoin.com/api/ua/v2/market/open-interest?symbol=XBTUSDTM",
            "https://api-futures.kucoin.com/api/v1/contracts/active",
            "https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=BTC-PERPETUAL",
            "https://api-pub.bitfinex.com/v2/conf/pub:list:pair:exchange",
            "https://eodhd.com/api/eod/AAPL.US?api_token=demo&fmt=json",
            // Host/scheme case and the default HTTPS port are canonicalised by
            // the URL parser and must still resolve to the same allowlisted host.
            "HTTPS://API.MEXC.COM/api/v3/exchangeInfo",
            "https://api.mexc.com:443/api/v3/exchangeInfo",
            // Providers percent-encode symbols in path segments; a single
            // well-formed encoding layer is legitimate.
            "https://api.mexc.com/api/v3/%42TCUSDT",
            "https://api-pub.bitfinex.com/v2/candles/trade:1h:tBTCUSD/hist",
        ] {
            assert!(
                validate_public_market_url(allowed).is_ok(),
                "expected allowed URL: {allowed}"
            );
        }
        for rejected in [
            "http://api.mexc.com/api/v3/exchangeInfo",
            "https://api.mexc.com:8443/api/v3/exchangeInfo",
            "https://user:pass@api.mexc.com/api/v3/exchangeInfo",
            "https://api.mexc.com/api/v3/exchangeInfo#frag",
            "https://api.mexc.com/api/v3/exchangeInfo#",
            "https://example.com/api/v3/exchangeInfo",
            "https://www.deribit.com/api/v2/private/get_account_summary",
            "https://futures.kraken.com/derivatives/api/v3/../../private/orders",
            "https://futures.kraken.com/derivatives/api/v3/%2e%2e/private",
            "https://api.kucoin.com/api/v2/accounts",
            "https://127.0.0.1/api/v3/exchangeInfo",
            "https://[::1]/api/v3/exchangeInfo",
            "https://169.254.169.254/api/v3/exchangeInfo",
            "https://api.mexc.com./api/v3/exchangeInfo",
            "https://localapi.mexc.com/api/v3/exchangeInfo",
            "https://api.mexc.com@evil.com/api/v3/exchangeInfo",
            "https://api.mexc.com\\@evil.com/api/v3/exchangeInfo",
            "https://api.mexc.com/api/v3/..%2f..%2fprivate",
            "https://api.mexc.com/api/v3/..;/private",
            "https://api.mexc.com/api/v3/%2e%2e%3b/private",
            "https://api.mexc.com/api/v3/%252e%252e/private",
            "https://api.mexc.com/api/v3/%252e%252e%252fprivate",
            "https://api.mexc.com/api/v3/..%252f..%252fprivate",
            "https://api.mexc.com/api/v3/%c0%ae%c0%ae/private",
            "https://api.mexc.com/api/v3/%00",
            "https://api.mexc.com/api/v3/x%0d%0aHost:%20evil.com",
            "file:///etc/passwd",
            "data:text/plain,hello",
            "javascript:alert(1)",
        ] {
            assert!(
                validate_public_market_url(rejected).is_err(),
                "expected rejected URL: {rejected}"
            );
        }
        // The 2 KiB URL bound is enforced before parsing.
        let long = format!(
            "https://api.mexc.com/api/v3/exchangeInfo?query={}",
            "a".repeat(2048)
        );
        assert!(validate_public_market_url(&long).is_err());
    }

    #[test]
    fn public_market_bridge_bounds_concurrent_requests() {
        let mut slots = Vec::new();
        for _ in 0..MAX_MARKET_CONCURRENCY {
            slots.push(acquire_market_slot().expect("slot within the concurrency limit"));
        }
        assert!(acquire_market_slot().is_err());
        slots.pop();
        let extra = acquire_market_slot().expect("released slot can be reused");
        drop(extra);
        drop(slots);
        let again = acquire_market_slot().expect("all slots released");
        drop(again);
    }
}
