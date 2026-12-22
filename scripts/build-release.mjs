import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  acquireNativeBuildLock,
  buildCargoEnv,
  getConcurrencyProfile,
  recordBuildStat,
  resolveAndroidToolchain,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'

const args = process.argv.slice(2)
function argValue(flag, fallback) {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const defaultTarget = process.platform === 'win32' ? 'windows' : 'android-aab'
const targetArg = argValue('--target', defaultTarget)
const forceFrontend = args.includes('--force-frontend')
const dryRun = args.includes('--dry-run')

const validTargets = new Set(['windows', 'android-apk', 'android-aab', 'all'])
const targets =
  targetArg === 'all'
    ? ['windows', 'android-apk', 'android-aab']
    : targetArg
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)

for (const t of targets) {
  if (!validTargets.has(t)) {
    console.error(`Unsupported release target "${t}". Expected: windows, android-apk, android-aab, or all.`)
    process.exit(1)
  }
}

const nodeInfo = resolveBuildNode()
const profile = getConcurrencyProfile()
const androidTc = resolveAndroidToolchain()
const tauriEntry = join(ROOT, 'node_modules', '@tauri-apps', 'cli', 'tauri.js')
const started = performance.now()

console.log(
  `[build:release] Target(s)=${targets.join(', ')} | Node=${nodeInfo.version} (requires ${nodeInfo.expected}) | Cargo jobs=${profile.cargoJobs} | Single-pass release packaging (no automatic second independent rebuild).`,
)

if (!nodeInfo.meetsRequirement && process.env.HEARTCHART_ALLOW_UNPINNED_NODE !== '1') {
  console.error(
    `Node.js ${nodeInfo.expected} is required for release builds (detected ${nodeInfo.version}). Prepend Node 22+ to PATH or set HEARTCHART_ALLOW_UNPINNED_NODE=1.`,
  )
  process.exit(1)
}

function tauriArgsFor(target) {
  if (target === 'windows') return [tauriEntry, 'build', '--target', 'x86_64-pc-windows-msvc', '--bundles', 'nsis', '--', '--locked']
  if (target === 'android-apk') return [tauriEntry, 'android', 'build', '--debug', '--apk', '--target', 'aarch64', 'x86_64', '--', '--locked']
  return [tauriEntry, 'android', 'build', '--aab', '--target', 'aarch64', 'x86_64', '--', '--locked']
}

const planned = [
  { label: 'Build PWA web bundle (dist/)', args: [join(ROOT, 'scripts', 'build-web.mjs'), 'pwa', ...(forceFrontend ? ['--force'] : [])] },
  { label: 'Build native web bundle (dist-native/)', args: [join(ROOT, 'scripts', 'build-web.mjs'), 'native', ...(forceFrontend ? ['--force'] : [])] },
  ...targets.map((t) => ({
    label: `Release native package (${t})`,
    nativeTarget: t,
    args: tauriArgsFor(t),
  })),
]

if (dryRun) {
  for (const step of planned) {
    console.log(`[dry-run] ${step.label}: ${nodeInfo.node} ${step.args.join(' ')}`)
  }
  process.exit(0)
}

const releaseLock = acquireNativeBuildLock(`build:release:${targets.join(',')}`)
try {
  for (const step of planned) {
    console.log(`\n[build:release] ==> ${step.label}`)
    const extraEnv = step.nativeTarget?.startsWith('android')
      ? {
          ...(androidTc.javaHome ? { JAVA_HOME: androidTc.javaHome } : {}),
          ...(androidTc.androidHome ? { ANDROID_HOME: androidTc.androidHome, ANDROID_SDK_ROOT: androidTc.androidHome } : {}),
          ...(androidTc.ndkHome ? { NDK_HOME: androidTc.ndkHome } : {}),
          ...(androidTc.gradleUserHome ? { GRADLE_USER_HOME: androidTc.gradleUserHome } : {}),
          ...(androidTc.androidUserHome ? { ANDROID_USER_HOME: androidTc.androidUserHome } : {}),
          HEARTCHART_SKIP_GRADLE_RUST_BUILD: '0',
          ORG_GRADLE_PROJECT_kotlin_caching_enabled: 'false',
        }
      : {}
    const env = buildCargoEnv({ mode: 'release', extraEnv })
    execFileSync(nodeInfo.node, step.args, { cwd: ROOT, env, stdio: 'inherit', shell: false })
  }

  const durationMs = Math.round(performance.now() - started)
  recordBuildStat({ step: 'build:release', targets, durationMs })
  console.log(`\n[build:release] Completed target(s) [${targets.join(', ')}] in ${(durationMs / 1000).toFixed(2)}s.`)
  console.log('For full multi-platform release staging and signed updater metadata, use scripts/build-apps.ps1.')
} finally {
  releaseLock()
}
