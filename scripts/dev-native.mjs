import { execFileSync, spawnSync } from 'node:child_process'
import { join } from 'node:path'
import {
  acquireNativeBuildLock,
  buildCargoEnv,
  getConcurrencyProfile,
  resolveAndroidTarget,
  resolveAndroidToolchain,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'

const args = process.argv.slice(2)
const platform = args.find((a) => !a.startsWith('-'))
if (!['windows', 'android'].includes(platform)) {
  console.error('Usage: node scripts/dev-native.mjs <windows|android> [--arch arm64|x86_64|arm|x86] [--dry-run] [-- ...extra tauri args]')
  process.exit(1)
}

function argValue(flag, fallback) {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const dryRun = args.includes('--dry-run')
const dashIdx = args.indexOf('--')
const passthrough = dashIdx >= 0 ? args.slice(dashIdx + 1) : []
const profile = getConcurrencyProfile()
const nodeInfo = resolveBuildNode()
const tauriEntry = join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js')

if (platform === 'windows') {
  const env = buildCargoEnv({ mode: 'dev' })
  const tauriArgs = [tauriEntry, 'dev', ...passthrough]
  console.log(
    `[dev:windows] Incremental Cargo (jobs=${profile.cargoJobs}, CARGO_INCREMENTAL=${env.CARGO_INCREMENTAL}), Vite HMR on 127.0.0.1:1420 (loopback-only, no installer packaging).`,
  )
  if (dryRun) {
    console.log(`[dry-run] ${nodeInfo.node} ${tauriArgs.join(' ')}`)
    process.exit(0)
  }
  const releaseLock = acquireNativeBuildLock('dev:windows')
  try {
    execFileSync(nodeInfo.node, tauriArgs, {
      cwd: ROOT,
      env,
      stdio: 'inherit',
      shell: false,
    })
  } finally {
    releaseLock()
  }
  process.exit(0)
}

// Android live-reload development mode (defaults to ARM64 physical device; pass --arch x86_64 for emulator).
const targetSpec = resolveAndroidTarget(argValue('--arch', 'arm64'))
const androidTc = resolveAndroidToolchain()
const env = buildCargoEnv({
  mode: 'dev',
  androidTarget: targetSpec,
  extraEnv: {
    ORG_GRADLE_PROJECT_org_gradle_caching: 'true',
    ORG_GRADLE_PROJECT_kotlin_caching_enabled: 'true',
    GRADLE_OPTS: profile.gradleJvmArgs,
  },
})

// Keep the Vite dev server bound strictly to 127.0.0.1 (never exposed to external networks).
// For USB-connected Android devices, forward loopback port 1420 via `adb reverse`.
if (!dryRun && androidTc.adb) {
  const devicesOut = spawnSync(androidTc.adb, ['devices'], { encoding: 'utf8' })
  const online = (devicesOut.stdout || '')
    .split(/\r?\n/)
    .slice(1)
    .map((line) => line.trim())
    .filter((line) => line && /\tdevice$/.test(line))
  if (online.length === 1) {
    const rev = spawnSync(androidTc.adb, ['reverse', 'tcp:1420', 'tcp:1420'], { encoding: 'utf8' })
    if (rev.status === 0) {
      console.log('[dev:android] Configured USB loopback forwarding (adb reverse tcp:1420 tcp:1420).')
    }
  }
}

const tauriArgs = [
  tauriEntry,
  'android',
  'dev',
  '--host',
  '127.0.0.1',
  '--target',
  targetSpec.tauriTarget,
  ...passthrough,
]
console.log(
  `[dev:android] Target=${targetSpec.arch} (${targetSpec.abi}), incremental Cargo (jobs=${profile.cargoJobs}), Gradle workers=${profile.gradleWorkers}, loopback-only HMR (127.0.0.1:1420).`,
)
if (dryRun) {
  console.log(`[dry-run] ${nodeInfo.node} ${tauriArgs.join(' ')}`)
  process.exit(0)
}

const releaseLock = acquireNativeBuildLock(`dev:android:${targetSpec.arch}`)
try {
  execFileSync(nodeInfo.node, tauriArgs, {
    cwd: ROOT,
    env,
    stdio: 'inherit',
    shell: false,
  })
} finally {
  releaseLock()
}
