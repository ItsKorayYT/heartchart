import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  linkSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import { join, resolve } from 'node:path'
import { performance } from 'node:perf_hooks'
import { copyFileIfChanged, sha256File } from './lib/build-cache.mjs'
import {
  acquireNativeBuildLock,
  buildCargoEnv,
  CACHE_DIR,
  getConcurrencyProfile,
  recordBuildStat,
  resolveAndroidTarget,
  resolveAndroidToolchain,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'

const args = process.argv.slice(2)
function argValue(flag, fallback) {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const targetSpec = resolveAndroidTarget(argValue('--arch', 'arm64'))
const wantInstall = args.includes('--install')
const wantOnline = args.includes('--online')
const wantNoDaemon = args.includes('--no-daemon')
const force = args.includes('--force')
const dryRun = args.includes('--dry-run')
const deviceSerial = argValue('--device', '')

const profile = getConcurrencyProfile()
const nodeInfo = resolveBuildNode()
const androidTc = resolveAndroidToolchain()
const started = performance.now()

const androidDir = join(ROOT, 'src-tauri', 'gen', 'android')
const gradlew = join(androidDir, process.platform === 'win32' ? 'gradlew.bat' : 'gradlew')
const builtSo = join(ROOT, 'src-tauri', 'target', targetSpec.rustTriple, 'debug', 'libheartchart_lib.so')
const jniRoot = join(androidDir, 'app', 'src', 'main', 'jniLibs')
const targetAbiDir = join(jniRoot, targetSpec.abi)
const targetJniSo = join(targetAbiDir, 'libheartchart_lib.so')
const apkPath = join(
  androidDir,
  'app',
  'build',
  'outputs',
  'apk',
  targetSpec.arch,
  'debug',
  `app-${targetSpec.arch}-debug.apk`,
)

const cargoEnv = buildCargoEnv({
  mode: 'dev',
  androidTarget: targetSpec,
  extraEnv: {
    HEARTCHART_SKIP_GRADLE_RUST_BUILD: '1',
  },
})

const gradleArgs = [
  `:app:assemble${targetSpec.gradleFlavor}Debug`,
  ...(wantOnline ? [] : ['--offline']),
  ...(wantNoDaemon ? ['--no-daemon'] : ['--daemon']),
  '--build-cache',
  '-Dorg.gradle.caching=true',
  '-Pkotlin.caching.enabled=true',
  `--max-workers=${profile.gradleWorkers}`,
  `-Dorg.gradle.jvmargs=${profile.gradleJvmArgs}`,
  `-Pkotlin.daemon.jvmargs=${profile.kotlinDaemonJvmArgs}`,
]

console.log(
  `[build:android] Dev debug APK for ${targetSpec.arch} (${targetSpec.abi}) | Cargo jobs=${profile.cargoJobs} incremental | Gradle workers=${profile.gradleWorkers} build-cache=on daemon=${!wantNoDaemon} | No release AAB.`,
)

if (dryRun) {
  console.log(`[dry-run] ${nodeInfo.node} scripts/build-web.mjs native`)
  console.log(`[dry-run] cargo build --manifest-path src-tauri/Cargo.toml --target ${targetSpec.rustTriple} --lib --locked`)
  console.log(`[dry-run] link ${targetJniSo} -> ${builtSo}`)
  console.log(`[dry-run] ${gradlew} ${gradleArgs.join(' ')}`)
  if (wantInstall) console.log(`[dry-run] adb install -r -d ${apkPath} (skipped if device already has matching SHA-256)`)
  process.exit(0)
}

function linkNativeLibrary() {
  mkdirSync(jniRoot, { recursive: true })
  // Remove stale non-requested ABI folders in jniLibs so debug APKs only package the requested architecture.
  for (const entry of readdirSync(jniRoot)) {
    if (entry !== targetSpec.abi) {
      rmSync(join(jniRoot, entry), { recursive: true, force: true })
    }
  }
  mkdirSync(targetAbiDir, { recursive: true })

  // Reuse existing valid symlink or same-inode hard link to avoid unnecessary ~33 MB file copies.
  const srcStat = statSync(builtSo, { bigint: true })
  if (existsSync(targetJniSo)) {
    try {
      const st = lstatSync(targetJniSo, { bigint: true })
      if (st.isSymbolicLink() && resolve(readlinkSync(targetJniSo)) === resolve(builtSo)) {
        return 'symlink-reused'
      }
      if (!st.isSymbolicLink() && st.ino === srcStat.ino && st.dev === srcStat.dev) {
        return 'hardlink-reused'
      }
      rmSync(targetJniSo, { force: true })
    } catch {}
  }

  // Prefer zero-copy hard link (works without Admin/Developer Mode on Windows NTFS & Linux same-volume),
  // then symbolic link, then content-checked copy fallback.
  try {
    linkSync(builtSo, targetJniSo)
    return 'hardlink-created'
  } catch {}

  try {
    symlinkSync(builtSo, targetJniSo, 'file')
    return 'symlink-created'
  } catch {
    const copied = copyFileIfChanged(builtSo, targetJniSo)
    return copied ? 'copied' : 'copy-unchanged'
  }
}

function maybeInstallApk() {
  if (!androidTc.adb) {
    throw new Error('adb executable not found. Set ANDROID_HOME or add platform-tools to PATH.')
  }
  const devicesRes = spawnSync(androidTc.adb, ['devices'], { encoding: 'utf8' })
  if (devicesRes.status !== 0) {
    throw new Error(`adb devices failed: ${devicesRes.stderr || devicesRes.stdout}`)
  }
  const devices = (devicesRes.stdout || '')
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => /\tdevice$/.test(line))
    .map((line) => line.split(/\s+/)[0])

  if (devices.length === 0) {
    console.log('[build:android] No connected ADB device found; skipping installation.')
    return { installed: false, reason: 'no-device' }
  }
  const targetDevice = deviceSerial || devices[0]
  if (!devices.includes(targetDevice)) {
    throw new Error(`Requested ADB device "${targetDevice}" not found. Connected: ${devices.join(', ')}`)
  }

  const apkSha = sha256File(apkPath)
  const statePath = join(CACHE_DIR, `android-installed-${targetDevice.replaceAll(/[^A-Za-z0-9_.-]/g, '_')}.json`)
  const pmCheck = spawnSync(androidTc.adb, ['-s', targetDevice, 'shell', 'pm', 'path', 'app.heartchart.terminal'], {
    encoding: 'utf8',
  })
  const alreadyInstalledOnDevice = pmCheck.status === 0 && (pmCheck.stdout || '').includes('package:')

  if (alreadyInstalledOnDevice && existsSync(statePath)) {
    try {
      const prev = JSON.parse(readFileSync(statePath, 'utf8'))
      if (prev.apkSha256 === apkSha) {
        console.log(`[build:android] Device ${targetDevice} already has identical APK (${apkSha.slice(0, 12)}); skipping reinstall.`)
        return { installed: false, reason: 'unchanged' }
      }
    } catch {}
  }

  // `-r` replaces existing app while preserving local application data.
  console.log(`[build:android] Installing debug APK on ${targetDevice} (preserving app data via adb install -r -d)...`)
  execFileSync(androidTc.adb, ['-s', targetDevice, 'install', '-r', '-d', apkPath], {
    cwd: ROOT,
    stdio: 'inherit',
    shell: false,
  })
  mkdirSync(CACHE_DIR, { recursive: true })
  writeFileSync(
    statePath,
    JSON.stringify({ device: targetDevice, arch: targetSpec.arch, apkSha256: apkSha, installedAt: new Date().toISOString() }, null, 2) + '\n',
    'utf8',
  )
  return { installed: true, device: targetDevice }
}

const releaseLock = acquireNativeBuildLock(`build:android:${targetSpec.arch}`)
try {
  // 1. Smart-cached native frontend bundle (dist-native/)
  execFileSync(nodeInfo.node, [join(ROOT, 'scripts', 'build-web.mjs'), 'native', ...(force ? ['--force'] : [])], {
    cwd: ROOT,
    env: cargoEnv,
    stdio: 'inherit',
    shell: false,
  })

  // 2. Incremental Rust Android library build for ONLY the requested architecture
  execFileSync(
    'cargo',
    ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--target', targetSpec.rustTriple, '--lib', '--locked'],
    {
      cwd: ROOT,
      env: cargoEnv,
      stdio: 'inherit',
      shell: false,
    },
  )

  if (!existsSync(builtSo)) {
    throw new Error(`Expected native library was not produced at ${builtSo}`)
  }

  // 3. Hardlink/symlink (or copy-if-changed) into jniLibs without unnecessary ~33 MB copies
  const linkMode = linkNativeLibrary()
  console.log(`[build:android] Native library ready (${linkMode}).`)

  // 4. Incremental Gradle debug APK assembly (preserving intermediates, build cache, Kotlin cache)
  if (process.platform === 'win32') {
    execFileSync('cmd.exe', ['/c', gradlew, ...gradleArgs], {
      cwd: androidDir,
      env: cargoEnv,
      stdio: 'inherit',
      shell: false,
    })
  } else {
    execFileSync(gradlew, gradleArgs, {
      cwd: androidDir,
      env: cargoEnv,
      stdio: 'inherit',
      shell: false,
    })
  }

  if (!existsSync(apkPath)) {
    throw new Error(`Expected debug APK not found at ${apkPath}`)
  }

  let installStatus = null
  if (wantInstall) {
    installStatus = maybeInstallApk()
  }

  const durationMs = Math.round(performance.now() - started)
  recordBuildStat({
    step: 'build:android',
    mode: 'dev',
    arch: targetSpec.arch,
    durationMs,
    cargoJobs: profile.cargoJobs,
    gradleWorkers: profile.gradleWorkers,
    linkMode,
    installStatus,
  })
  console.log(`[build:android] Built ${apkPath} in ${(durationMs / 1000).toFixed(2)}s.`)
} finally {
  releaseLock()
}
