# Offline production staging. No GitHub credentials or release mutations.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$WindowsInstaller,
    [Parameter(Mandatory)][string]$WindowsStandalone,
    [Parameter(Mandatory)][string]$LinuxX64,
    [string]$LinuxArm64,
    [Parameter(Mandatory)][string]$UnsignedApk,
    [Parameter(Mandatory)][string]$Notes,
    [string]$SigningDirectory = "$env:LOCALAPPDATA/Heartchart/Signing",
    [string]$Output
)
$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$version = (Get-Content -Raw -LiteralPath "$root/package.json" | ConvertFrom-Json).version
if (!$Output) { $Output = "$root/release-artifacts/updates-$version" }
if (Test-Path -LiteralPath $Output) { throw 'Use an empty, new staging destination.' }
if (!$env:ANDROID_HOME) { $env:ANDROID_HOME = "$root/.qa/android-sdk" }
$tools = Join-Path $env:ANDROID_HOME 'build-tools/36.0.0'
$setupInfo = (Get-Item -LiteralPath $WindowsInstaller).VersionInfo
if ($setupInfo.ProductName -ne 'Heartchart' -or $setupInfo.ProductVersion -ne $version -or
    (Split-Path -Leaf $WindowsInstaller) -cne "Heartchart_${version}_x64-setup.exe") {
    throw "Expected the Heartchart $version x64 NSIS installer."
}
$standaloneInfo = (Get-Item -LiteralPath $WindowsStandalone).VersionInfo
if ($standaloneInfo.ProductVersion -ne $version) { throw "Expected the Heartchart $version standalone executable." }
foreach ($image in @($LinuxX64, $LinuxArm64)) {
    if (!$image) { continue }
    if (!(Split-Path -Leaf $image).StartsWith("Heartchart_${version}_")) {
        throw "Expected a Heartchart $version AppImage from the desktop workflow."
    }
}
$badging = & "$tools/aapt.exe" dump badging $UnsignedApk
if ($LASTEXITCODE -or $badging[0] -notlike "package: name='app.heartchart.terminal' *versionName='$version'*" -or
    $badging -contains 'application-debuggable') {
    throw "Expected the Heartchart $version release APK."
}
function Read-ProtectedPassword([string]$file) {
    $secret = Get-Content -LiteralPath (Join-Path $SigningDirectory $file) | ConvertTo-SecureString
    return [Net.NetworkCredential]::new('', $secret).Password
}
$stage = (New-Item -ItemType Directory -Path $Output).FullName
$work = Join-Path $stage 'packages'
New-Item -ItemType Directory -Path $work | Out-Null
$apk = "$work/Heartchart_${version}_android_universal.apk"
$installer = "$work/Heartchart_${version}_x64-setup.exe"
$standalone = "$work/Heartchart_${version}_x64_standalone.exe"
$x64 = "$work/Heartchart_${version}_amd64.AppImage"
$arm = "$work/Heartchart_${version}_aarch64.AppImage"
Copy-Item -LiteralPath $WindowsInstaller -Destination $installer
Copy-Item -LiteralPath $WindowsStandalone -Destination $standalone
Copy-Item -LiteralPath $LinuxX64 -Destination $x64
$extra = @()
if ($LinuxArm64) {
    Copy-Item -LiteralPath $LinuxArm64 -Destination $arm
    $extra = @('--artifact', "linux:arm64:appimage:Updater signed=$arm")
}
$notesFile = (Resolve-Path -LiteralPath $Notes).Path
$aligned = Join-Path $stage 'aligned-input.apk'
& "$tools/zipalign.exe" -P 16 4 $UnsignedApk $aligned
if ($LASTEXITCODE) { throw 'APK alignment failed.' }
try {
    $env:HC_APK_PASS = Read-ProtectedPassword 'password.dpapi'
    & java -jar "$tools/lib/apksigner.jar" sign --ks "$SigningDirectory/heartchart-release.p12" --ks-key-alias heartchart-release --ks-pass env:HC_APK_PASS --v4-signing-enabled false --out $apk $aligned
    if ($LASTEXITCODE) { throw 'APK signing failed.' }
} finally {
    Remove-Item Env:HC_APK_PASS -ErrorAction SilentlyContinue
    Remove-Item -LiteralPath $aligned -ErrorAction SilentlyContinue
}
Push-Location $root
try {
    $env:TAURI_SIGNING_PRIVATE_KEY_PATH = "$SigningDirectory/updater.key"
    $env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = Read-ProtectedPassword 'updater.key.dpapi'
    & node scripts/release-manifest.mjs --output $stage --updates $notesFile `
        --artifact "windows:x64:installer:Updater signed=$installer" `
        --artifact "linux:x64:appimage:Updater signed=$x64" `
        --artifact "windows:x64:standalone:Detached signature=$standalone" `
        --artifact "android:arm64+x64:apk:Release signed=$apk" @extra
    if ($LASTEXITCODE) { throw 'Updater staging failed. Do not distribute this directory.' }
    Write-Host "Verified update assets staged in $stage"
} finally {
    Remove-Item Env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD,Env:TAURI_SIGNING_PRIVATE_KEY_PATH -ErrorAction SilentlyContinue
    Pop-Location
}
