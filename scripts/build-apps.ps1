[CmdletBinding()]
param(
    [ValidateSet('All', 'Windows', 'Android')]
    [string]$Target = 'All',
    [switch]$SignedUpdates,
    [string]$LinuxX64,
    [string]$LinuxArm64,
    [string]$Notes
)

$ErrorActionPreference = 'Stop'
$root = Split-Path -Parent $PSScriptRoot
$buildWindows = $Target -ne 'Android'
$buildAndroid = $Target -ne 'Windows'
$buildLock = $null
if ($SignedUpdates -and ($Target -ne 'All' -or !$LinuxX64 -or !$Notes)) {
    throw 'SignedUpdates requires Target All, LinuxX64 and Notes.'
}
if ($SignedUpdates) {
    $LinuxX64 = (Resolve-Path -LiteralPath $LinuxX64).Path
    if ($LinuxArm64) { $LinuxArm64 = (Resolve-Path -LiteralPath $LinuxArm64).Path }
    $Notes = (Resolve-Path -LiteralPath $Notes).Path
}

function Invoke-BuildCommand {
    param([string]$Program, [string[]]$Arguments)
    Write-Host "> $Program $($Arguments -join ' ')"
    & $Program @Arguments
    if ($LASTEXITCODE -ne 0) {
        throw "$Program exited with code $LASTEXITCODE."
    }
}

function Test-BuildNode {
    $node = Get-Command node.exe -ErrorAction SilentlyContinue
    if (!$node) { return $false }
    $version = [version](& $node.Source -p 'process.versions.node')
    return $LASTEXITCODE -eq 0 -and $version -ge [version]'22.12.0'
}

$savedEnvironment = @{}
foreach ($name in 'Path', 'ANDROID_HOME', 'NDK_HOME', 'CARGO_HOME', 'GRADLE_USER_HOME', 'ANDROID_USER_HOME') {
    $savedEnvironment[$name] = [Environment]::GetEnvironmentVariable($name, 'Process')
}

Push-Location -LiteralPath $root
try {
    if (![Environment]::Is64BitOperatingSystem -or $env:OS -ne 'Windows_NT') {
        throw 'Run this script on 64-bit Windows. See docs/native-apps.md for other hosts.'
    }
    if (!(Test-BuildNode)) {
        $nodeDirs = @(
            (Join-Path $env:LOCALAPPDATA 'heartchart-tools/node-v22.23.5-win-x64')
            (Join-Path $env:USERPROFILE '.cache/codex-runtimes/codex-primary-runtime/dependencies/node/bin')
        )
        foreach ($directory in $nodeDirs) {
            if (!(Test-Path -LiteralPath (Join-Path $directory 'node.exe'))) { continue }
            $env:Path = "$directory;$($savedEnvironment['Path'])"
            if (Test-BuildNode) { break }
        }
    }
    if (!(Test-BuildNode) -or !(Get-Command npm.cmd -ErrorAction SilentlyContinue)) {
        throw 'Install Node.js 22.12 or newer with npm and open a new terminal.'
    }
    if (!(Get-Command cargo.exe -ErrorAction SilentlyContinue)) {
        throw 'Install Rust with rustup and open a new terminal.'
    }

    $releaseRoot = Join-Path $root 'release-artifacts'
    New-Item -ItemType Directory -Force -Path $releaseRoot | Out-Null
    try {
        $buildLock = [IO.File]::Open(
            (Join-Path $releaseRoot '.build-apps.lock'), 'OpenOrCreate', 'ReadWrite', 'None'
        )
    } catch [IO.IOException] {
        throw 'Could not lock release-artifacts/.build-apps.lock. Check whether another app build is running.'
    }
    if (!(Test-Path -LiteralPath 'node_modules/.bin/tauri.cmd')) {
        Invoke-BuildCommand npm.cmd @('ci')
    }

    $version = (Get-Content -Raw -LiteralPath 'package.json' | ConvertFrom-Json).version
    $packages = [ordered]@{}

    if ($buildWindows) {
        $metadata = & cargo.exe metadata --manifest-path src-tauri/Cargo.toml --locked --no-deps --format-version 1
        if ($LASTEXITCODE -ne 0) { throw 'Cargo could not locate the Windows build directory.' }
        $cargoTarget = ($metadata | ConvertFrom-Json).target_directory
        Invoke-BuildCommand npm.cmd @('run', 'native:windows')
        $windows = Join-Path $cargoTarget 'x86_64-pc-windows-msvc/release'
        $setup = "Heartchart_${version}_x64-setup.exe"
        $packages[$setup] = Join-Path $windows "bundle/nsis/$setup"
        $packages["Heartchart_${version}_x64_standalone.exe"] = Join-Path $windows 'heartchart.exe'
    }

    if ($buildAndroid) {
        if (!$env:ANDROID_HOME) {
            $env:ANDROID_HOME = $env:ANDROID_SDK_ROOT
            if (!$env:ANDROID_HOME -and (Test-Path -LiteralPath '.qa/android-sdk')) {
                $env:ANDROID_HOME = Join-Path $root '.qa/android-sdk'
            }
            if (!$env:ANDROID_HOME) { $env:ANDROID_HOME = Join-Path $env:LOCALAPPDATA 'Android/Sdk' }
        }
        if (!$env:NDK_HOME) { $env:NDK_HOME = Join-Path $env:ANDROID_HOME 'ndk/28.2.13676358' }
        if (!(Test-Path -LiteralPath (Join-Path $env:ANDROID_HOME 'platforms/android-36')) -or
            !(Test-Path -LiteralPath (Join-Path $env:NDK_HOME 'source.properties'))) {
            throw 'Install Android SDK API 36 and NDK 28.2.13676358, or set ANDROID_HOME and NDK_HOME.'
        }
        $androidCaches = @{
            CARGO_HOME = '.qa/cargo-mobile'
            GRADLE_USER_HOME = '.qa/gradle'
            ANDROID_USER_HOME = '.qa/android-user'
        }
        foreach ($name in $androidCaches.Keys) {
            $cache = Join-Path $root $androidCaches[$name]
            if (!$savedEnvironment[$name] -and (Test-Path -LiteralPath $cache)) {
                [Environment]::SetEnvironmentVariable($name, $cache, 'Process')
            }
        }
        if ($SignedUpdates) {
            if (Test-Path -LiteralPath 'src-tauri/gen/android/keystore.properties') {
                throw 'Offline staging requires unsigned Gradle output. An existing Gradle signing configuration was found.'
            }
            Invoke-BuildCommand npm.cmd @('run', 'native', '--', 'android', 'build', '--apk', '--target', 'aarch64', 'x86_64', '--', '--locked')
            $apk = 'src-tauri/gen/android/app/build/outputs/apk/universal/release/app-universal-release-unsigned.apk'
            & "$PSScriptRoot/stage-updates.ps1" -WindowsInstaller $packages[$setup] -WindowsStandalone $packages["Heartchart_${version}_x64_standalone.exe"] -UnsignedApk $apk -LinuxX64 $LinuxX64 -LinuxArm64 $LinuxArm64 -Notes $Notes
            return
        }
        Invoke-BuildCommand npm.cmd @('run', 'native:android:apk')
        Invoke-BuildCommand npm.cmd @('run', 'native:android:aab')
        $android = Join-Path $root 'src-tauri/gen/android/app/build/outputs'
        $packages["Heartchart_${version}_android_arm64-x64_debug.apk"] = Join-Path $android 'apk/universal/debug/app-universal-debug.apk'
        $packages["Heartchart_${version}_android_arm64-x64_release.aab"] = Join-Path $android 'bundle/universalRelease/app-universal-release.aab'
    }

    foreach ($source in $packages.Values) {
        $file = Get-Item -LiteralPath $source
        if ($file.PSIsContainer -or $file.Length -eq 0) { throw "Invalid package $source." }
    }
    $stamp = [DateTime]::UtcNow.ToString('yyyyMMdd-HHmmss-fff')
    $output = Join-Path $releaseRoot "Heartchart-$version-$stamp"
    New-Item -ItemType Directory -Path $output | Out-Null
    $checksums = foreach ($name in $packages.Keys) {
        $destination = Join-Path $output $name
        Copy-Item -LiteralPath $packages[$name] -Destination $destination
        $hash = (Get-FileHash -LiteralPath $destination -Algorithm SHA256).Hash.ToLowerInvariant()
        "$hash  $name"
    }
    $checksums | Set-Content -LiteralPath (Join-Path $output 'SHA256SUMS.txt') -Encoding ascii
    Write-Host "`nBuilt packages in $output"
    $packages.Keys | ForEach-Object { Write-Host "  $_" }
} finally {
    if ($buildLock) { $buildLock.Dispose() }
    Pop-Location
    foreach ($name in $savedEnvironment.Keys) {
        [Environment]::SetEnvironmentVariable($name, $savedEnvironment[$name], 'Process')
    }
}
