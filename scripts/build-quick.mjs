import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  acquireNativeBuildLock,
  buildCargoEnv,
  getConcurrencyProfile,
  recordBuildStat,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'

const args = process.argv.slice(2)
const wantWeb = args.includes('--web')
const wantWindows = args.includes('--windows')
const wantAndroid = args.includes('--android')
const checkOnly = args.includes('--check-only')
const force = args.includes('--force')
const dryRun = args.includes('--dry-run')

function argValue(flag, fallback) {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const nodeInfo = resolveBuildNode()
const profile = getConcurrencyProfile()
const started = performance.now()

// Default quick target: current host desktop platform (smart-cached native web + incremental host binary, no installers)
const selectedWindows = wantWindows || (!wantWeb && !wantAndroid && process.platform === 'win32')
const selectedDesktopOther = !wantWeb && !wantWindows && !wantAndroid && process.platform !== 'win32'

if (wantWeb) {
  const cmdArgs = [join(ROOT, 'scripts', 'build-web.mjs'), 'pwa', ...(force ? ['--force'] : [])]
  if (dryRun) {
    console.log(`[dry-run] ${nodeInfo.node} ${cmdArgs.join(' ')}`)
  } else {
    execFileSync(nodeInfo.node, cmdArgs, { cwd: ROOT, stdio: 'inherit', shell: false })
  }
}

if (selectedWindows || selectedDesktopOther) {
  const label = selectedWindows ? 'build:windows' : 'build:quick:desktop'
  const webArgs = [join(ROOT, 'scripts', 'build-web.mjs'), 'native', ...(force ? ['--force'] : [])]
  const cargoEnv = buildCargoEnv({ mode: 'quick' })
  // Build ONLY the desktop executable (`--bin heartchart`) so Cargo never wastes ~229 MB
  // archiving the iOS `staticlib` (`heartchart_lib.lib`) or linking unused `cdylib` on desktop.
  const cargoArgs = checkOnly
    ? ['check', '--manifest-path', 'src-tauri/Cargo.toml', '--locked']
    : ['build', '--manifest-path', 'src-tauri/Cargo.toml', '--bin', 'heartchart', '--locked']

  console.log(
    `[${label}] Incremental dev build (jobs=${profile.cargoJobs}, CARGO_INCREMENTAL=${cargoEnv.CARGO_INCREMENTAL}, --bin heartchart, no installer packaging).`,
  )
  if (dryRun) {
    console.log(`[dry-run] ${nodeInfo.node} ${webArgs.join(' ')}`)
    console.log(`[dry-run] cargo ${cargoArgs.join(' ')}`)
  } else {
    const releaseLock = acquireNativeBuildLock(label)
    try {
      execFileSync(nodeInfo.node, webArgs, { cwd: ROOT, env: cargoEnv, stdio: 'inherit', shell: false })
      execFileSync('cargo', cargoArgs, { cwd: ROOT, env: cargoEnv, stdio: 'inherit', shell: false })
      const durationMs = Math.round(performance.now() - started)
      recordBuildStat({ step: label, mode: 'quick', durationMs, cargoJobs: profile.cargoJobs })
      console.log(`[${label}] Completed in ${(durationMs / 1000).toFixed(2)}s.`)
    } finally {
      releaseLock()
    }
  }
}

if (wantAndroid) {
  const arch = argValue('--arch', 'arm64')
  const androidArgs = [
    join(ROOT, 'scripts', 'build-android.mjs'),
    '--arch',
    arch,
    ...(force ? ['--force'] : []),
    ...(args.includes('--install') ? ['--install'] : []),
    ...(dryRun ? ['--dry-run'] : []),
  ]
  execFileSync(nodeInfo.node, androidArgs, { cwd: ROOT, stdio: 'inherit', shell: false })
}
