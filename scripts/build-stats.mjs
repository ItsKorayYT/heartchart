import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs'
import { join } from 'node:path'
import {
  CACHE_DIR,
  detectOptionalTools,
  getCargoToolchainVersions,
  getConcurrencyProfile,
  HISTORY_FILE,
  resolveAndroidToolchain,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'
import { walkFilesSorted } from './lib/build-cache.mjs'

const args = process.argv.slice(2)
const asJson = args.includes('--json')

function dirSizeBytes(relOrAbs) {
  const abs = join(ROOT, relOrAbs)
  if (!existsSync(abs)) return 0
  let total = 0
  for (const f of walkFilesSorted(abs)) {
    try {
      total += statSync(f).size
    } catch {}
  }
  return total
}

function fmtMB(bytes) {
  return `${(bytes / (1024 * 1024)).toFixed(2)} MB`
}

const profile = getConcurrencyProfile()
const tools = detectOptionalTools()
const nodeInfo = resolveBuildNode()
const androidTc = resolveAndroidToolchain()
const cargoVersions = getCargoToolchainVersions()

const cacheEntries = []
if (existsSync(CACHE_DIR)) {
  for (const file of readdirSync(CACHE_DIR).filter((f) => f.endsWith('.json')).sort()) {
    try {
      const rec = JSON.parse(readFileSync(join(CACHE_DIR, file), 'utf8'))
      cacheEntries.push({
        step: rec.step || file.replace(/\.json$/, ''),
        savedAt: rec.savedAt || '',
        outputs: Object.keys(rec.outputs || {}).length,
        fingerprint: (rec.fingerprint || '').slice(0, 12),
      })
    } catch {}
  }
}

const history = []
if (existsSync(HISTORY_FILE)) {
  for (const line of readFileSync(HISTORY_FILE, 'utf8').split(/\r?\n/).filter(Boolean)) {
    try {
      history.push(JSON.parse(line))
    } catch {}
  }
}

const summaryByStep = {}
for (const ev of history) {
  const key = ev.step || 'unknown'
  if (!summaryByStep[key]) summaryByStep[key] = { runs: 0, hits: 0, misses: 0, lastMs: 0, avgMs: 0, totalMs: 0 }
  const s = summaryByStep[key]
  s.runs++
  if (ev.cache === 'hit') s.hits++
  if (ev.cache === 'miss') s.misses++
  const ms = Number(ev.durationMs) || 0
  s.lastMs = ms
  s.totalMs += ms
  s.avgMs = Math.round(s.totalMs / s.runs)
}

const outputs = {
  distBytes: dirSizeBytes('dist'),
  distNativeBytes: dirSizeBytes('dist-native'),
  svelteCheckCacheBytes: dirSizeBytes('.svelte-check'),
}

const report = {
  hardware: {
    platform: profile.platform,
    totalGiB: profile.totalGiB,
    logicalCores: profile.logicalCores,
    constrainedRamMode: profile.constrainedRam,
  },
  concurrency: {
    cargoJobs: profile.cargoJobs,
    gradleWorkers: profile.gradleWorkers,
    gradleJvmArgs: profile.gradleJvmArgs,
    kotlinDaemonJvmArgs: profile.kotlinDaemonJvmArgs,
    vitestWorkers: profile.vitestWorkers,
    playwrightWorkers: profile.playwrightWorkers,
  },
  toolchains: {
    node: `${nodeInfo.version} (requires ${nodeInfo.expected}, ok=${nodeInfo.meetsRequirement})`,
    rustc: cargoVersions.rustc,
    cargo: cargoVersions.cargo,
    javaHome: androidTc.javaHome ? 'detected' : 'not found',
    androidSdk: androidTc.androidHome ? 'detected' : 'not found',
    androidNdk: androidTc.ndkHome ? 'detected' : 'not found',
    adb: androidTc.adb ? 'detected' : 'not found',
    sccache: tools.sccache ? 'detected (auto-used for non-incremental release builds)' : 'not installed (graceful fallback)',
    linuxFastLinker: tools.linuxFastLinker ? `${tools.linuxFastLinker.name} (detected)` : 'default',
  },
  outputs,
  cacheEntries,
  stepHistory: summaryByStep,
  recentRuns: history.slice(-10),
}

if (asJson) {
  console.log(JSON.stringify(report, null, 2))
  process.exit(0)
}

console.log('=== Heartchart Build Statistics ===')
console.log(`Host        : ${profile.platform} | ${profile.logicalCores} threads | ${profile.totalGiB} GiB RAM (${profile.constrainedRam ? '16 GB memory-safe profile' : 'standard profile'})`)
console.log(`Concurrency : Cargo jobs=${profile.cargoJobs} | Gradle workers=${profile.gradleWorkers} | Vitest=${profile.vitestWorkers} | Playwright=${profile.playwrightWorkers}`)
console.log(`JVM Budgets : Gradle (${profile.gradleJvmArgs}) | Kotlin daemon (${profile.kotlinDaemonJvmArgs})`)
console.log(`Toolchains  : Node ${nodeInfo.version} (${nodeInfo.expected}) | ${cargoVersions.rustc}`)
console.log(`Optional    : sccache=${tools.sccache ? 'available' : 'absent (fallback)'} | Android SDK=${androidTc.androidHome ? 'ready' : 'absent'} | ADB=${androidTc.adb ? 'ready' : 'absent'}`)
console.log(`Outputs     : dist/ ${fmtMB(outputs.distBytes)} | dist-native/ ${fmtMB(outputs.distNativeBytes)} | .svelte-check/ ${fmtMB(outputs.svelteCheckCacheBytes)}`)

if (cacheEntries.length > 0) {
  console.log('\nContent-Addressed Build Cache Manifests:')
  for (const c of cacheEntries) {
    console.log(`  - ${c.step.padEnd(22)} fingerprint=${c.fingerprint}  outputs=${String(c.outputs).padStart(3)}  saved=${c.savedAt}`)
  }
} else {
  console.log('\nContent-Addressed Build Cache Manifests: (none recorded yet)')
}

const stepNames = Object.keys(summaryByStep).sort()
if (stepNames.length > 0) {
  console.log('\nRecorded Build Step Telemetry:')
  for (const name of stepNames) {
    const s = summaryByStep[name]
    const cacheText = s.hits + s.misses > 0 ? ` | cache hits=${s.hits}/${s.hits + s.misses}` : ''
    console.log(`  - ${name.padEnd(22)} runs=${String(s.runs).padStart(3)} | last=${(s.lastMs / 1000).toFixed(2)}s | avg=${(s.avgMs / 1000).toFixed(2)}s${cacheText}`)
  }
}
