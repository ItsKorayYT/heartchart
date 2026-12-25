import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, homedir, totalmem } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const __dirname = dirname(fileURLToPath(import.meta.url))
export const ROOT = resolve(__dirname, '..', '..')
export const CACHE_DIR = join(ROOT, 'node_modules', '.cache', 'heartchart-build')
export const HISTORY_FILE = join(CACHE_DIR, 'history.jsonl')

export const ANDROID_TARGETS = {
  arm64: { arch: 'arm64', abi: 'arm64-v8a', tauriTarget: 'aarch64', rustTriple: 'aarch64-linux-android', clangPrefix: 'aarch64-linux-android', gradleFlavor: 'Arm64' },
  aarch64: { arch: 'arm64', abi: 'arm64-v8a', tauriTarget: 'aarch64', rustTriple: 'aarch64-linux-android', clangPrefix: 'aarch64-linux-android', gradleFlavor: 'Arm64' },
  'arm64-v8a': { arch: 'arm64', abi: 'arm64-v8a', tauriTarget: 'aarch64', rustTriple: 'aarch64-linux-android', clangPrefix: 'aarch64-linux-android', gradleFlavor: 'Arm64' },
  x86_64: { arch: 'x86_64', abi: 'x86_64', tauriTarget: 'x86_64', rustTriple: 'x86_64-linux-android', clangPrefix: 'x86_64-linux-android', gradleFlavor: 'X86_64' },
  x64: { arch: 'x86_64', abi: 'x86_64', tauriTarget: 'x86_64', rustTriple: 'x86_64-linux-android', clangPrefix: 'x86_64-linux-android', gradleFlavor: 'X86_64' },
  arm: { arch: 'arm', abi: 'armeabi-v7a', tauriTarget: 'armv7', rustTriple: 'armv7-linux-androideabi', clangPrefix: 'armv7a-linux-androideabi', gradleFlavor: 'Arm' },
  armv7: { arch: 'arm', abi: 'armeabi-v7a', tauriTarget: 'armv7', rustTriple: 'armv7-linux-androideabi', clangPrefix: 'armv7a-linux-androideabi', gradleFlavor: 'Arm' },
  x86: { arch: 'x86', abi: 'x86', tauriTarget: 'i686', rustTriple: 'i686-linux-android', clangPrefix: 'i686-linux-android', gradleFlavor: 'X86' },
  i686: { arch: 'x86', abi: 'x86', tauriTarget: 'i686', rustTriple: 'i686-linux-android', clangPrefix: 'i686-linux-android', gradleFlavor: 'X86' },
}

export function resolveAndroidTarget(input = 'arm64') {
  const key = String(input || 'arm64').trim().toLowerCase()
  const spec = ANDROID_TARGETS[key]
  if (!spec) {
    throw new Error(`Unsupported Android target "${input}". Expected one of: arm64, x86_64, arm, x86.`)
  }
  return spec
}

export function readPackageJson() {
  return JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8'))
}

function parsePositiveInt(value) {
  const num = Number(value)
  return Number.isInteger(num) && num >= 1 ? num : null
}

function semverGte(actual, minMajor, minMinor) {
  const m = String(actual || '').replace(/^v/, '').match(/^(\d+)\.(\d+)/)
  if (!m) return false
  const major = Number(m[1])
  const minor = Number(m[2])
  return major > minMajor || (major === minMajor && minor >= minMinor)
}

/**
 * Computes hardware-aware concurrency & memory budgets tuned for 16 GB RAM / 8c16t laptops
 * while allowing explicit overrides via environment variables.
 */
export function getConcurrencyProfile() {
  const totalBytes = totalmem()
  const totalGiB = Math.round((totalBytes / 1024 ** 3) * 10) / 10
  const logicalCores = Math.max(1, cpus().length)
  const constrainedRam = totalGiB <= 20

  const defaultJobs = constrainedRam ? Math.min(4, logicalCores) : Math.min(8, Math.max(2, Math.floor(logicalCores / 2)))
  const cargoJobs =
    parsePositiveInt(process.env.HEARTCHART_CARGO_JOBS) ??
    parsePositiveInt(process.env.CARGO_BUILD_JOBS) ??
    defaultJobs
  const gradleWorkers =
    parsePositiveInt(process.env.HEARTCHART_GRADLE_WORKERS) ??
    defaultJobs
  const vitestWorkers =
    parsePositiveInt(process.env.HEARTCHART_VITEST_WORKERS) ??
    defaultJobs
  const playwrightWorkers =
    parsePositiveInt(process.env.HEARTCHART_PW_WORKERS) ??
    1

  const gradleJvmArgs =
    process.env.HEARTCHART_GRADLE_JVMARGS ||
    (constrainedRam
      ? '-Xmx1536m -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8'
      : '-Xmx2048m -XX:MaxMetaspaceSize=512m -Dfile.encoding=UTF-8')

  const kotlinDaemonJvmArgs =
    process.env.HEARTCHART_KOTLIN_DAEMON_JVMARGS ||
    (constrainedRam
      ? '-Xmx1024m,-XX:MaxMetaspaceSize=384m'
      : '-Xmx1536m,-XX:MaxMetaspaceSize=512m')

  return {
    platform: process.platform,
    totalGiB,
    logicalCores,
    constrainedRam,
    cargoJobs,
    gradleWorkers,
    gradleJvmArgs,
    kotlinDaemonJvmArgs,
    vitestWorkers,
    playwrightWorkers,
  }
}

export function findExecutableOnPath(names) {
  const list = Array.isArray(names) ? names : [names]
  const pathVar = process.env.PATH || ''
  const sep = process.platform === 'win32' ? ';' : ':'
  const exts = process.platform === 'win32' ? ['', '.exe', '.cmd', '.bat'] : ['']
  for (const dir of pathVar.split(sep).filter(Boolean)) {
    for (const name of list) {
      for (const ext of exts) {
        const candidate = join(dir, name.endsWith(ext) ? name : name + ext)
        if (existsSync(candidate)) return candidate
      }
    }
  }
  return null
}

/**
 * Resolves a Node.js >= 22.12.0 runtime (matching package.json engines and scripts/build-apps.ps1).
 */
export function resolveBuildNode() {
  const isWin = process.platform === 'win32'
  const npmName = isWin ? 'npm.cmd' : 'npm'
  const minLabel = '>=22.12.0'

  if (semverGte(process.version, 22, 12)) {
    const npm = join(dirname(process.execPath), npmName)
    return {
      node: process.execPath,
      npm: existsSync(npm) ? npm : npmName,
      version: process.version,
      expected: minLabel,
      meetsRequirement: true,
    }
  }

  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const candidates = isWin
    ? [
        join(localAppData, 'heartchart-tools', 'node-v22.23.5-win-x64', 'node.exe'),
        join(homedir(), '.cache', 'codex-runtimes', 'codex-primary-runtime', 'dependencies', 'node', 'bin', 'node.exe'),
      ]
    : [
        join(homedir(), '.local', 'share', 'heartchart-tools', 'node-v22.23.5-linux-x64', 'bin', 'node'),
        join(homedir(), '.nvm', 'versions', 'node', 'v22.23.5', 'bin', 'node'),
      ]

  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue
    try {
      const ver = execFileSync(candidate, ['-p', 'process.version'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
      if (semverGte(ver, 22, 12)) {
        const npm = join(dirname(candidate), npmName)
        return {
          node: candidate,
          npm: existsSync(npm) ? npm : npmName,
          version: ver,
          expected: minLabel,
          meetsRequirement: true,
        }
      }
    } catch {}
  }

  const fallbackNpm = join(dirname(process.execPath), npmName)
  return {
    node: process.execPath,
    npm: existsSync(fallbackNpm) ? fallbackNpm : npmName,
    version: process.version,
    expected: minLabel,
    meetsRequirement: false,
  }
}

export function detectOptionalTools() {
  const sccache = findExecutableOnPath('sccache')
  const mold = process.platform === 'linux' ? findExecutableOnPath('mold') : null
  const lld = process.platform === 'linux' ? findExecutableOnPath(['ld.lld', 'lld']) : null
  const clang = process.platform === 'linux' ? findExecutableOnPath('clang') : null
  return {
    sccache,
    linuxFastLinker: mold && clang ? { name: 'mold', clang, flag: 'mold' } : lld && clang ? { name: 'lld', clang, flag: 'lld' } : null,
  }
}

export function resolveAndroidToolchain() {
  const isWin = process.platform === 'win32'
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const ndkVersion = '28.2.13676358'

  const javaCandidates = [
    process.env.JAVA_HOME,
    ...(isWin
      ? ['C:\\Program Files\\Java\\jdk-21', 'C:\\Program Files\\Eclipse Adoptium\\jdk-21']
      : ['/usr/lib/jvm/java-21-openjdk', '/usr/lib/jvm/temurin-21-jdk']),
  ].filter(Boolean)
  const javaHome = javaCandidates.find((p) => existsSync(p)) || process.env.JAVA_HOME || ''

  const sdkCandidates = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    join(ROOT, '.qa', 'android-sdk'),
    ...(isWin
      ? [
          join(localAppData, 'Android', 'Sdk'),
          join(localAppData, 'heartchart-android-sdk'),
        ]
      : [
          join(homedir(), 'Android', 'Sdk'),
          '/opt/android-sdk',
        ]),
  ].filter(Boolean)
  const androidHome = sdkCandidates.find((p) => existsSync(p)) || ''

  const ndkCandidates = [
    process.env.NDK_HOME,
    process.env.ANDROID_NDK_HOME,
    androidHome ? join(androidHome, 'ndk', ndkVersion) : '',
    ...(isWin ? [join(localAppData, 'heartchart-android-ndk', ndkVersion)] : ['/opt/android-ndk']),
  ].filter(Boolean)
  const ndkHome = ndkCandidates.find((p) => existsSync(p)) || ''

  const gradleUserHome =
    process.env.GRADLE_USER_HOME ||
    (existsSync(join(ROOT, '.qa', 'gradle'))
      ? join(ROOT, '.qa', 'gradle')
      : isWin && existsSync(join(localAppData, 'heartchart-gradle'))
        ? join(localAppData, 'heartchart-gradle')
        : join(homedir(), '.gradle'))

  const androidUserHome =
    process.env.ANDROID_USER_HOME ||
    (existsSync(join(ROOT, '.qa', 'android-user')) ? join(ROOT, '.qa', 'android-user') : '')

  const adbCandidates = [
    androidHome ? join(androidHome, 'platform-tools', isWin ? 'adb.exe' : 'adb') : '',
    isWin ? join(homedir(), 'adb', 'platform-tools', 'adb.exe') : '',
    findExecutableOnPath('adb'),
  ].filter(Boolean)
  const adb = adbCandidates.find((p) => existsSync(p)) || ''

  const hostTag = isWin ? 'windows-x86_64' : process.platform === 'darwin' ? 'darwin-x86_64' : 'linux-x86_64'
  const ndkBin = ndkHome ? join(ndkHome, 'toolchains', 'llvm', 'prebuilt', hostTag, 'bin') : ''

  return {
    javaHome,
    androidHome,
    ndkHome,
    ndkBin: ndkBin && existsSync(ndkBin) ? ndkBin : '',
    gradleUserHome,
    androidUserHome,
    adb,
    minSdk: 26,
  }
}

export function getAndroidCargoEnv(targetSpec, toolchain = resolveAndroidToolchain()) {
  if (!toolchain.ndkBin) return {}
  const isWin = process.platform === 'win32'
  const clangName = `${targetSpec.clangPrefix}${toolchain.minSdk}-clang${isWin ? '.cmd' : ''}`
  const clang = join(toolchain.ndkBin, clangName)
  const ar = join(toolchain.ndkBin, isWin ? 'llvm-ar.exe' : 'llvm-ar')
  const tripleEnv = targetSpec.rustTriple.replaceAll('-', '_')
  const tripleUpper = tripleEnv.toUpperCase()
  const env = {}
  if (existsSync(clang)) {
    env[`CC_${tripleEnv}`] = clang
    env[`CARGO_TARGET_${tripleUpper}_LINKER`] = clang
  }
  if (existsSync(ar)) {
    env[`AR_${tripleEnv}`] = ar
  }
  return env
}

/**
 * Builds a clean Cargo environment for a given mode:
 * - dev / quick / test: incremental ON, bounded jobs, zero release-only RUSTFLAGS leakage
 * - release: incremental OFF, optional sccache when installed
 * - reproducible: incremental OFF, strict clean-room flags (no sccache)
 */
export function buildCargoEnv({ mode = 'dev', androidTarget = null, extraEnv = {} } = {}) {
  const profile = getConcurrencyProfile()
  const tools = detectOptionalTools()
  const nodeInfo = resolveBuildNode()
  const env = { ...process.env }

  const nodeDir = dirname(nodeInfo.node)
  // Spreading process.env loses Windows' case-insensitive lookup. A second
  // PATH key can shadow the inherited Path and hide Cargo from child processes.
  const windows = process.platform === 'win32'
  const pathKey = windows ? Object.keys(env).find(key => key.toUpperCase() === 'PATH') ?? 'PATH' : 'PATH'
  const searchPath = env[pathKey] || ''
  const sep = windows ? ';' : ':'
  const first = searchPath.split(sep, 1)[0]
  if (existsSync(nodeDir) && (windows ? first.toLowerCase() !== nodeDir.toLowerCase() : first !== nodeDir)) {
    env[pathKey] = searchPath ? `${nodeDir}${sep}${searchPath}` : nodeDir
  }
  if (existsSync(nodeInfo.npm)) {
    env.HEARTCHART_NPM = nodeInfo.npm
  }

  env.CARGO_BUILD_JOBS = String(profile.cargoJobs)

  if (mode === 'dev' || mode === 'quick' || mode === 'test') {
    if (!process.env.CARGO_INCREMENTAL) {
      env.CARGO_INCREMENTAL = '1'
    }
    if (process.env.HEARTCHART_KEEP_RUSTFLAGS !== '1') {
      delete env.CARGO_ENCODED_RUSTFLAGS
    }
    if (
      process.platform === 'linux' &&
      !androidTarget &&
      tools.linuxFastLinker &&
      process.env.HEARTCHART_FAST_LINKER !== '0' &&
      !env.CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER
    ) {
      env.CARGO_TARGET_X86_64_UNKNOWN_LINUX_GNU_LINKER = tools.linuxFastLinker.clang
      const existing = env.RUSTFLAGS ? `${env.RUSTFLAGS} ` : ''
      if (!existing.includes('-fuse-ld=')) {
        env.RUSTFLAGS = `${existing}-C link-arg=-fuse-ld=${tools.linuxFastLinker.flag}`
      }
    }
  } else {
    env.CARGO_INCREMENTAL = '0'
    if (
      mode === 'release' &&
      tools.sccache &&
      process.env.HEARTCHART_USE_SCCACHE !== '0' &&
      !env.RUSTC_WRAPPER
    ) {
      env.RUSTC_WRAPPER = tools.sccache
    }
  }

  if (androidTarget) {
    const androidTc = resolveAndroidToolchain()
    if (androidTc.javaHome) env.JAVA_HOME = androidTc.javaHome
    if (androidTc.androidHome) {
      env.ANDROID_HOME = androidTc.androidHome
      env.ANDROID_SDK_ROOT = androidTc.androidHome
    }
    if (androidTc.ndkHome) env.NDK_HOME = androidTc.ndkHome
    if (androidTc.gradleUserHome) env.GRADLE_USER_HOME = androidTc.gradleUserHome
    if (androidTc.androidUserHome) env.ANDROID_USER_HOME = androidTc.androidUserHome
    Object.assign(env, getAndroidCargoEnv(androidTarget, androidTc))
  }

  return { ...env, ...extraEnv }
}

function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false
  try {
    process.kill(pid, 0)
    return true
  } catch (err) {
    return err?.code === 'EPERM'
  }
}

/**
 * Advisory lock preventing simultaneous heavyweight native builds (Windows + Android) on 16 GB RAM.
 */
export function acquireNativeBuildLock(label) {
  if (process.env.HEARTCHART_ALLOW_CONCURRENT_NATIVE === '1') {
    return () => {}
  }
  const lockDir = join(ROOT, 'src-tauri', 'target')
  mkdirSync(lockDir, { recursive: true })
  const lockPath = join(lockDir, '.heartchart-native-build.lock')

  if (existsSync(lockPath)) {
    try {
      const info = JSON.parse(readFileSync(lockPath, 'utf8'))
      if (info?.pid && info.pid !== process.pid && isPidAlive(info.pid)) {
        throw new Error(
          `Another native build ("${info.label}", PID ${info.pid}, started ${info.startedAt}) is already running.\n` +
            `Running simultaneous heavyweight native builds on 16 GB RAM causes severe paging and SSD churn.\n` +
            `Wait for it to finish, or set HEARTCHART_ALLOW_CONCURRENT_NATIVE=1 to override.`,
        )
      }
    } catch (err) {
      if (err instanceof Error && err.message.includes('Another native build')) throw err
    }
  }

  const payload = JSON.stringify({ pid: process.pid, label, startedAt: new Date().toISOString() })
  writeFileSync(lockPath, payload, 'utf8')

  let released = false
  const release = () => {
    if (released) return
    released = true
    try {
      if (existsSync(lockPath)) {
        const current = JSON.parse(readFileSync(lockPath, 'utf8'))
        if (current?.pid === process.pid) rmSync(lockPath, { force: true })
      }
    } catch {}
  }
  process.once('exit', release)
  return release
}

export function recordBuildStat(entry) {
  try {
    mkdirSync(CACHE_DIR, { recursive: true })
    const line = JSON.stringify({ timestamp: new Date().toISOString(), ...entry }) + '\n'
    let existing = ''
    if (existsSync(HISTORY_FILE)) {
      existing = readFileSync(HISTORY_FILE, 'utf8')
      const lines = existing.split(/\r?\n/).filter(Boolean)
      if (lines.length >= 200) {
        existing = lines.slice(-150).join('\n') + '\n'
      }
    }
    writeFileSync(HISTORY_FILE, existing + line, 'utf8')
  } catch {}
}

export function getCargoToolchainVersions() {
  const safe = (cmd, args) => {
    try {
      return execFileSync(cmd, args, { cwd: ROOT, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim()
    } catch {
      return 'unavailable'
    }
  }
  return {
    rustc: safe('rustc', ['--version']),
    cargo: safe('cargo', ['--version']),
  }
}
