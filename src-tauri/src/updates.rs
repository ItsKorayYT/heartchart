//! One signed feed per distribution channel. The renderer never supplies URLs,
//! keys, installer bytes or filesystem paths.
use base64::{engine::general_purpose::STANDARD, Engine};
use minisign_verify::{PublicKey, Signature};
use semver::Version;
use serde::{Deserialize, Serialize};
use sha2::{Digest, Sha256};
use std::{
    fs,
    io::{Read, Write},
    path::{Path, PathBuf},
    time::Duration,
};
use tauri::{async_runtime::Mutex, ipc::Channel, AppHandle, Manager, State};

const REPO: &str = "https://github.com/ItsKorayYT/heartchart/releases";
const INVALID: &str = "Update signature or package validation failed.";
const IO: &str = "Cannot access the update cache. Check free disk space.";
const NETWORK: &str = "Download interrupted or offline. Retry when connected.";
const UNSUPPORTED: &str = "No compatible update package for this installation.";
type Result<T> = std::result::Result<T, String>;

#[derive(Default)]
pub struct Updates(Mutex<Option<Release>>);

#[derive(Clone, Serialize, Deserialize)]
struct Envelope {
    data: Vec<u8>,
    signature: String,
}

#[derive(Clone, Serialize, Deserialize)]
struct Asset {
    url: String,
    signature: String,
    bytes: u64,
    sha256: String,
}

#[derive(Clone, Serialize)]
pub struct Release {
    version: String,
    notes: String,
    bytes: u64,
    ready: bool,
    #[serde(skip)]
    asset: Asset,
    #[cfg(desktop)]
    #[serde(skip)]
    raw: serde_json::Value,
}

#[tauri::command]
pub fn updates_enabled() -> &'static str {
    match (std::env::consts::OS, std::env::consts::ARCH) {
        ("windows", "x86_64") => "windows-x86_64",
        ("android", "aarch64" | "x86_64") => "android-universal",
        #[cfg(target_os = "linux")]
        ("linux", arch) if std::env::var_os("APPIMAGE").is_some() => match arch {
            "x86_64" => "linux-x86_64",
            "aarch64" => "linux-aarch64",
            _ => "",
        },
        _ => "",
    }
}

fn decode(encoded: &str) -> Result<String> {
    String::from_utf8(STANDARD.decode(encoded.trim()).map_err(|_| INVALID)?)
        .map_err(|_| INVALID.into())
}
fn key(app: &AppHandle) -> Result<PublicKey> {
    let config = app.config().plugins.0.get("updater").ok_or(INVALID)?;
    PublicKey::decode(&decode(config["pubkey"].as_str().ok_or(INVALID)?)?)
        .map_err(|_| INVALID.into())
}
fn signed_for(sig: &Signature, version: &str) -> bool {
    sig.trusted_comment()
        .split('\t')
        .find_map(|s| s.strip_prefix("version:"))
        == Some(version)
}
fn parse(
    envelope: &Envelope,
    key: &PublicKey,
    current: &Version,
    target: &str,
) -> Result<Option<Release>> {
    let sig = Signature::decode(&decode(&envelope.signature)?).map_err(|_| INVALID)?;
    key.verify(&envelope.data, &sig, false)
        .map_err(|_| INVALID)?;
    let raw: serde_json::Value = serde_json::from_slice(&envelope.data).map_err(|_| INVALID)?;
    let version = raw["version"].as_str().ok_or(INVALID)?.to_owned();
    let next = Version::parse(&version).map_err(|_| INVALID)?;
    if !signed_for(&sig, &version)
        || !next.pre.is_empty()
        || !next.build.is_empty()
        || raw["identifier"] != "app.heartchart.terminal"
    {
        return Err(INVALID.into());
    }
    if next <= *current {
        return Ok(None);
    }
    let suffix = match target {
        "windows-x86_64" => "x64-setup.exe",
        "linux-x86_64" => "amd64.AppImage",
        "linux-aarch64" => "aarch64.AppImage",
        "android-universal" => "android_universal.apk",
        _ => return Err(UNSUPPORTED.into()),
    };
    let asset: Asset =
        serde_json::from_value(raw["platforms"][target].clone()).map_err(|_| UNSUPPORTED)?;
    if asset.url != format!("{REPO}/download/v{version}/Heartchart_{version}_{suffix}")
        || !(1..=512 * 1024 * 1024).contains(&asset.bytes)
        || asset.sha256.len() != 64
        || !asset.sha256.bytes().all(|c| c.is_ascii_hexdigit())
    {
        return Err(INVALID.into());
    }
    let notes = raw["notes"].as_str().unwrap_or_default().to_owned();
    Ok(Some(Release {
        version,
        notes,
        bytes: asset.bytes,
        asset,
        ready: false,
        #[cfg(desktop)]
        raw,
    }))
}

fn cache(app: &AppHandle) -> Result<PathBuf> {
    let dir = app.path().app_cache_dir().map_err(|_| IO)?.join("updates");
    fs::create_dir_all(&dir).map_err(|_| IO)?;
    Ok(dir)
}
fn response_error(code: u16, retry: Option<&str>) -> String {
    match code {
        429 | 403 => format!(
            "rate:{}",
            retry
                .and_then(|s| s.parse::<u64>().ok())
                .unwrap_or(3600)
                .clamp(60, 86400)
        ),
        404 => "No signed update feed has been published yet.".into(),
        _ => format!("GitHub Releases returned HTTP {code}. Please retry later."),
    }
}
async fn fetch(
    url: &str,
    limit: u64,
    out: &mut impl Write,
    progress: Option<&Channel<u64>>,
    dir: &Path,
) -> Result<()> {
    // Opt-in debug integration builds use signed files in private app storage.
    #[cfg(debug_assertions)]
    if option_env!("HEARTCHART_UPDATE_FIXTURES") == Some("1") {
        let path = dir
            .join("fixtures")
            .join(url.rsplit('/').next().ok_or(INVALID)?);
        let mut f = fs::File::open(path).map_err(|_| NETWORK)?.take(limit + 1);
        let count = std::io::copy(&mut f, out).map_err(|_| IO)?;
        if count > limit {
            return Err(INVALID.into());
        }
        if let Some(ch) = progress {
            let _ = ch.send(count);
        }
        return Ok(());
    }
    let _ = dir;
    #[allow(unused_mut)]
    let mut builder = reqwest::Client::builder()
        .user_agent(concat!("Heartchart/", env!("CARGO_PKG_VERSION")))
        .connect_timeout(Duration::from_secs(10))
        .read_timeout(Duration::from_secs(30))
        .redirect(reqwest::redirect::Policy::custom(|attempt| {
            let url = attempt.url();
            if attempt.previous().len() < 5
                && url.scheme() == "https"
                && url.port().is_none()
                && matches!(
                    url.host_str(),
                    Some(
                        "github.com"
                            | "release-assets.githubusercontent.com"
                            | "objects.githubusercontent.com"
                    )
                )
            {
                attempt.follow()
            } else {
                attempt.stop()
            }
        }));
    #[cfg(target_os = "android")]
    {
        let certs = super::load_android_system_certs();
        if !certs.is_empty() {
            builder = builder.tls_certs_only(certs);
        }
    }
    let mut response = builder
        .build()
        .map_err(|_| NETWORK)?
        .get(url)
        .timeout(Duration::from_secs(if progress.is_some() {
            1800
        } else {
            20
        }))
        .send()
        .await
        .map_err(|_| NETWORK)?;
    if response.status().as_u16() != 200 {
        return Err(response_error(
            response.status().as_u16(),
            response
                .headers()
                .get("retry-after")
                .and_then(|v| v.to_str().ok()),
        ));
    }
    if response.content_length().is_some_and(|n| n > limit) {
        return Err(INVALID.into());
    }
    let mut count = 0;
    let mut last = 0;
    while let Some(chunk) = response.chunk().await.map_err(|_| NETWORK)? {
        count += chunk.len() as u64;
        if count > limit {
            return Err(INVALID.into());
        }
        out.write_all(&chunk).map_err(|_| IO)?;
        if let Some(ch) = progress {
            if count - last >= 256 * 1024 || count == limit {
                let _ = ch.send(count);
                last = count;
            }
        }
    }
    if progress.is_some() && count != limit {
        return Err(NETWORK.into());
    }
    Ok(())
}

fn verify(path: &Path, release: &Release, key: &PublicKey) -> Result<()> {
    let mut file = fs::File::open(path).map_err(|_| IO)?;
    if file.metadata().map_err(|_| IO)?.len() != release.bytes {
        return Err(INVALID.into());
    }
    let sig = Signature::decode(&decode(&release.asset.signature)?).map_err(|_| INVALID)?;
    let mut verifier = key.verify_stream(&sig).map_err(|_| INVALID)?;
    let mut hash = Sha256::new();
    let mut buf = [0; 65536];
    loop {
        let n = file.read(&mut buf).map_err(|_| IO)?;
        if n == 0 {
            break;
        }
        verifier.update(&buf[..n]);
        hash.update(&buf[..n]);
    }
    verifier.finalize().map_err(|_| INVALID)?;
    if !signed_for(&sig, &release.version)
        || format!("{:x}", hash.finalize()) != release.asset.sha256
    {
        return Err(INVALID.into());
    }
    Ok(())
}

#[tauri::command]
pub async fn check_update(
    app: AppHandle,
    state: State<'_, Updates>,
    cached: bool,
) -> Result<Option<Release>> {
    let mut slot = state.0.lock().await;
    let target = updates_enabled();
    if target.is_empty() {
        return Err(UNSUPPORTED.into());
    }
    let dir = cache(&app)?;
    let path = dir.join("feed.json");
    let envelope: Envelope = if cached {
        if !path.exists() {
            return Ok(None);
        }
        serde_json::from_slice(&fs::read(&path).map_err(|_| IO)?).map_err(|_| INVALID)?
    } else {
        let name = if cfg!(target_os = "android") {
            "android.json"
        } else {
            "latest.json"
        };
        let url = format!("{REPO}/latest/download/{name}");
        let mut data = Vec::new();
        let mut sig = Vec::new();
        fetch(&url, 131072, &mut data, None, &dir).await?;
        fetch(&format!("{url}.sig"), 4096, &mut sig, None, &dir).await?;
        Envelope {
            data,
            signature: String::from_utf8(sig).map_err(|_| INVALID)?,
        }
    };
    let key = key(&app)?;
    let mut release = parse(&envelope, &key, &app.package_info().version, target)?;
    if let Some(update) = &mut release {
        update.ready = verify(&dir.join("package.apk"), update, &key).is_ok();
    } else {
        let _ = fs::remove_file(dir.join("package.apk"));
    }
    if !cached {
        let mut f = tempfile::NamedTempFile::new_in(&dir).map_err(|_| IO)?;
        serde_json::to_writer(&mut f, &envelope).map_err(|_| IO)?;
        f.persist(path).map_err(|_| IO)?;
    }
    *slot = release.clone();
    Ok(release)
}

#[tauri::command]
pub async fn download_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
    progress: Channel<u64>,
) -> Result<()> {
    let mut slot = state.0.lock().await;
    let release = slot
        .as_mut()
        .filter(|r| r.version == version)
        .ok_or(INVALID)?;
    let dir = cache(&app)?;
    let mut tmp = tempfile::NamedTempFile::new_in(&dir).map_err(|_| IO)?;
    fetch(
        &release.asset.url,
        release.bytes,
        &mut tmp,
        Some(&progress),
        &dir,
    )
    .await?;
    tmp.flush().map_err(|_| IO)?;
    verify(tmp.path(), release, &key(&app)?)?;
    tmp.persist(dir.join("package.apk")).map_err(|_| IO)?;
    release.ready = true;
    Ok(())
}

#[cfg(target_os = "android")]
struct Installer(tauri::plugin::PluginHandle<tauri::Wry>);
#[cfg(target_os = "android")]
pub fn android_plugin() -> tauri::plugin::TauriPlugin<tauri::Wry> {
    tauri::plugin::Builder::new("heartchart-installer")
        .setup(|app, api| {
            let plugin = api.register_android_plugin("app.heartchart.terminal", "UpdatePlugin")?;
            app.manage(Installer(plugin));
            Ok(())
        })
        .build()
}

#[tauri::command]
pub async fn install_update(
    app: AppHandle,
    state: State<'_, Updates>,
    version: String,
    restart: bool,
) -> Result<String> {
    let slot = state.0.lock().await;
    let release = slot
        .as_ref()
        .filter(|r| r.version == version && r.ready)
        .ok_or(INVALID)?;
    let path = cache(&app)?.join("package.apk");
    verify(&path, release, &key(&app)?)?;
    #[cfg(target_os = "android")]
    {
        let _ = restart;
        let result: serde_json::Value = app
            .state::<Installer>()
            .0
            .run_mobile_plugin_async("install", serde_json::json!({"version":version}))
            .await
            .map_err(|_| "Android rejected this package or could not open the installer.")?;
        return Ok(result["status"].as_str().ok_or(INVALID)?.to_owned());
    }
    #[cfg(desktop)]
    {
        use tauri_plugin_updater::UpdaterExt;
        let updater = app
            .updater_builder()
            .target(updates_enabled())
            .build()
            .map_err(|_| UNSUPPORTED)?;
        let update = updater
            .restore_update(release.raw.clone())
            .map_err(|_| INVALID)?
            .ok_or(INVALID)?;
        if update.download_url.as_str() != release.asset.url
            || update.signature != release.asset.signature
        {
            return Err(INVALID.into());
        }
        let bytes = fs::read(path).map_err(|_| IO)?;
        update
            .restart_after_install(restart)
            .install(bytes)
            .map_err(|_| "Installation failed. Verify the installation is writable.")?;
        if restart {
            app.restart()
        }
        return Ok("installed".into());
    }
    #[cfg(target_os = "ios")]
    Err(UNSUPPORTED.into())
}

#[cfg(test)]
mod tests {
    use super::*;
    const TARGET: &str = "windows-x86_64";
    fn fixture() -> (Envelope, PublicKey) {
        let f: serde_json::Value =
            serde_json::from_str(include_str!("test-data/signed-feed.json")).unwrap();
        let key = PublicKey::decode(&decode(f["pubkey"].as_str().unwrap()).unwrap()).unwrap();
        let envelope = Envelope {
            data: f["data"].as_str().unwrap().as_bytes().to_vec(),
            signature: f["signature"].as_str().unwrap().into(),
        };
        (envelope, key)
    }

    #[test]
    fn only_a_newer_compatible_signed_release_is_offered() {
        let (feed, key) = fixture();
        let old = Version::new(2, 1, 3);
        assert!(parse(&feed, &key, &old, TARGET).unwrap().is_some());
        assert!(parse(&feed, &key, &Version::new(2, 1, 4), TARGET)
            .unwrap()
            .is_none());
        assert!(parse(&feed, &key, &Version::new(2, 2, 0), TARGET)
            .unwrap()
            .is_none());
        assert!(parse(&feed, &key, &old, "linux-aarch64").is_err());
        assert!(parse(&feed, &key, &old, "android-universal").is_err());
    }

    #[test]
    fn metadata_tampering_and_wrong_keys_fail_before_use() {
        let (mut feed, key) = fixture();
        let old = Version::new(2, 1, 3);
        let config: serde_json::Value =
            serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let production = PublicKey::decode(
            &decode(config["plugins"]["updater"]["pubkey"].as_str().unwrap()).unwrap(),
        )
        .unwrap();
        assert!(parse(&feed, &production, &old, TARGET).is_err());
        feed.data.push(b' ');
        assert!(parse(&feed, &key, &old, TARGET).is_err());
        feed.data.pop();
        feed.signature.truncate(20);
        assert!(parse(&feed, &key, &old, TARGET).is_err());
    }

    #[test]
    fn interrupted_corrupt_and_relabelled_payloads_fail() {
        let (feed, key) = fixture();
        let mut release = parse(&feed, &key, &Version::new(2, 1, 3), TARGET)
            .unwrap()
            .unwrap();
        let f = tempfile::NamedTempFile::new().unwrap();
        fs::write(f.path(), b"Heartchart test").unwrap();
        assert!(verify(f.path(), &release, &key).is_err());
        fs::write(f.path(), b"Heartchart test payloaD").unwrap();
        assert!(verify(f.path(), &release, &key).is_err());
        fs::write(f.path(), b"Heartchart test payload").unwrap();
        verify(f.path(), &release, &key).unwrap();
        release.version = "9.9.9".to_string();
        assert!(verify(f.path(), &release, &key).is_err());
    }

    #[test]
    fn github_backoff_has_limits() {
        assert_eq!(response_error(429, Some("7200")), "rate:7200");
        assert_eq!(response_error(403, None), "rate:3600");
        assert_eq!(response_error(429, Some("9999999")), "rate:86400");
        assert_eq!(response_error(429, Some("0")), "rate:60");
        assert!(!response_error(404, None).starts_with("rate:"));
    }
}
