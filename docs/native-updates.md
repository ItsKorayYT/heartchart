# Native updates

Install the first updater-enabled build manually over the previous installation. Keep the existing app identifier, Android certificate and user profile. Never uninstall to resolve a signer mismatch. Subsequent stable versions use the public GitHub Releases page for ItsKorayYT/heartchart. No account, token or update server is required.

Settings → Updates checks on demand. The app checks in the background when due, including on resume or reconnect. Successful checks start a new 24-hour interval. Network failures back off for an hour. HTTP 403 and 429 respect numeric Retry-After within 60 seconds to one day, defaulting to an hour. The app retains verified packages in its cache for offline installation. Clearing the cache requires a fresh download. Interrupted transfers restart from zero.

Downloads default to off. Skip suppresses automatic prompts and downloads for that version. Remind tomorrow defers them for 24 hours. Save work before starting installation. Windows can close even without a restart. Linux needs a writable AppImage. Android may ask to allow installation from Heartchart. Return and tap Install APK again, then confirm in Android and reopen the app.

## Stage a production release

Use a trusted Windows signing machine with the existing Android identity, Android SDK build tools 36.0.0, JDK, Node and the locked project dependencies. Keep secrets off CI. Build the x86_64 AppImage from the same reviewed revision. Verify its provenance, filename, version and hash before signing. Use UTF-8 plain text release notes up to 32 KiB.

```powershell
./scripts/build-apps.ps1 -SignedUpdates -LinuxX64 ./inputs/Heartchart_2.1.4_amd64.AppImage -Notes ./inputs/notes.txt
```

Alternatively use `scripts/stage-updates.ps1` with `-LinuxX64`, `-Notes`, `-WindowsInstaller` for the x64 NSIS setup, `-WindowsStandalone` for the application executable and `-UnsignedApk` for the universal release APK. Add `-LinuxArm64` only when shipping a verified fifth package. Never use a debug APK. Staging requires a new output directory. Discard incomplete output after any failure. The scripts do not create tags or upload assets.

The staging folder is `release-artifacts/updates-<version>`. Use only the contents of its `github` subfolder for the GitHub release tagged `v<version>`. Run `sha256sum -c SHA256SUMS.txt` inside that subfolder before uploading.

* The four packages and their four .sig files
* latest.json, latest.json.sig, android.json and android.json.sig, byte-for-byte unchanged
* manifest.json and SHA256SUMS.txt

Keep the release in draft until all assets are present. The client fetches the latest feed and detached signature separately. A missing feed or a mismatched pair cannot authorize installation. The public key in src-tauri/tauri.conf.json authenticates both metadata and packages. Trusted version comments, a strictly newer stable version, platform, fixed release URL, byte length and SHA-256 must agree. Desktop installation uses the [Tauri v2 updater](https://v2.tauri.app/plugin/updater/). Updater signatures provide no Windows Authenticode identity. Android also checks the installed certificate, package, SDK, ABI and increasing version code before opening the system installer.

## Encrypted signing backups

The signing directory is `%LOCALAPPDATA%\Heartchart\Signing`. Restrict access to the release operator. Keep updater.key and updater.key.pub together. The encrypted password in updater.key.dpapi depends on the Windows profile. Copying that file alone to another machine cannot restore signing. Keep the Android heartchart-release.p12, its alias heartchart-release, password.dpapi and public release.der under separate backup custody. The Android production certificate SHA-256 is `E09157AF96179EC3BB37BEBF2AE41E6EEB294610C4BCC2182C822A92E44A661F`. Exclude fixture keys.

Run the following on an isolated Windows signing host with transcription disabled. Use a dedicated document encryption certificate, a strong unique PFX password saved in an offline password vault and two separate encrypted removable volumes. Substitute the actual volume letters. Keep the PFX separate from the encrypted payload and keep a second offline copy of each. The commands never write plaintext passwords to disk.

```powershell
$ErrorActionPreference = 'Stop'
$dir = "$env:LOCALAPPDATA/Heartchart/Signing"
$cert = New-SelfSignedCertificate -Type DocumentEncryptionCert -Subject 'CN=Heartchart updater recovery' -KeyLength 3072 -KeyExportPolicy Exportable -CertStoreLocation Cert:\CurrentUser\My
Export-PfxCertificate -Cert $cert -FilePath E:\updater-recovery.pfx -Password (Read-Host 'Recovery password' -AsSecureString) -NoClobber
$secret = Get-Content "$dir/updater.key.dpapi" | ConvertTo-SecureString
@{
    key = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$dir/updater.key"))
    pub = [Convert]::ToBase64String([IO.File]::ReadAllBytes("$dir/updater.key.pub"))
    password = [Net.NetworkCredential]::new('', $secret).Password
} | ConvertTo-Json -Compress | Protect-CmsMessage -To $cert -OutFile F:\updater.cms
```

Close the session. Repeat with independent recovery credentials for Android using heartchart-release.p12, release.der and password.dpapi in place of the three updater files. Use distinct backup filenames. Record the certificate thumbprints and backup date separately.

Test restoration on a clean offline Windows profile. Use a new access-restricted directory and never overwrite working keys.

```powershell
$ErrorActionPreference = 'Stop'
Import-PfxCertificate -FilePath E:\updater-recovery.pfx -CertStoreLocation Cert:\CurrentUser\My -Password (Read-Host 'Recovery password' -AsSecureString)
$dir = (New-Item -ItemType Directory "$env:LOCALAPPDATA/Heartchart/RecoveredSigning").FullName
$data = Unprotect-CmsMessage -Path F:\updater.cms | ConvertFrom-Json
[IO.File]::WriteAllBytes("$dir/updater.key", [Convert]::FromBase64String($data.key))
[IO.File]::WriteAllBytes("$dir/updater.key.pub", [Convert]::FromBase64String($data.pub))
ConvertTo-SecureString $data.password -AsPlainText -Force | ConvertFrom-SecureString | Set-Content "$dir/updater.key.dpapi"
```

Close the session. Restore Android separately with corresponding names. Verify the public key against the pinned configuration, sign a disposable test message and verify the signature, then compare the Android certificate fingerprint before trusting restored keys. Repeat recovery drills after rotation. Never replace the pinned key without an upgrade path for installed versions. If the key is compromised, suspend distribution and provide an independently verified manual reinstall with the new key.

## Verification

Run cargo test --locked in src-tauri and the Playwright native-updates spec against a fresh browser build. For isolated end-to-end testing, compile only a debug build with HEARTCHART_UPDATE_FIXTURES=1, a test public key override and an older version. Place that test key's signed feeds and matching assets by basename under the app cache in updates/fixtures. Verify the installed version and a saved workspace marker after restart. Tamper with the detached signature, truncate the package and try an older version separately. Release builds exclude this file source. Never distribute fixture builds.
