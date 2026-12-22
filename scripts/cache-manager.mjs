import { execFileSync } from 'node:child_process'
import { existsSync, lstatSync, readdirSync, rmSync, statSync } from 'node:fs'
import { homedir } from 'node:os'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import { resolveAndroidToolchain, ROOT } from './lib/build-env.mjs'

const PROTECTED_ROOT_PREFIXES = [
  '.git',
  'src',
  'public',
  'downloads',
  'deploy',
  'docs',
  'scripts',
  'tests',
  'release-artifacts',
  '.qa',
  'src-tauri/src',
  'src-tauri/capabilities',
  'src-tauri/icons',
  'src-tauri/permissions',
  'src-tauri/gen/android/gradle',
  'src-tauri/gen/android/app/src',
]

function normalizeRel(baseRoot, targetPath) {
  return relative(baseRoot, targetPath).replaceAll('\\', '/')
}

/**
 * Safely computes directory size without following symbolic links or NTFS junctions.
 */
export function safeDirSizeBytes(targetPath) {
  if (!existsSync(targetPath)) return { exists: false, bytes: 0, files: 0 }
  let rootStat
  try {
    rootStat = lstatSync(targetPath)
  } catch {
    return { exists: false, bytes: 0, files: 0 }
  }
  if (rootStat.isSymbolicLink()) return { exists: true, bytes: 0, files: 0, symlink: true }
  if (rootStat.isFile()) return { exists: true, bytes: rootStat.size, files: 1 }

  let bytes = 0
  let files = 0
  const stack = [targetPath]
  while (stack.length > 0) {
    const dir = stack.pop()
    let entries
    try {
      entries = readdirSync(dir)
    } catch {
      continue
    }
    for (const name of entries) {
      const full = join(dir, name)
      let st
      try {
        st = lstatSync(full)
      } catch {
        continue
      }
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) stack.push(full)
      else if (st.isFile()) {
        bytes += st.size
        files++
      }
    }
  }
  return { exists: true, bytes, files }
}

/**
 * Verifies a candidate deletion path is strictly inside `workspaceRoot`, contains zero
 * symbolic links or junctions anywhere along its path, and never intersects protected
 * source/release/worktree paths.
 */
export function assertSafeCleanupTarget(targetPath, workspaceRoot = ROOT, activeWorktrees = []) {
  const absRoot = resolve(workspaceRoot)
  const absTarget = resolve(targetPath)
  const rel = normalizeRel(absRoot, absTarget)

  if (!rel || rel === '.' || rel.startsWith('..') || isAbsolute(rel)) {
    throw new Error(`Refusing to touch path outside workspace root: ${targetPath}`)
  }

  for (const prefix of PROTECTED_ROOT_PREFIXES) {
    if (rel === prefix || rel.startsWith(prefix + '/')) {
      throw new Error(`Refusing to touch protected repository path: ${rel}`)
    }
  }

  for (const wt of activeWorktrees) {
    const absWt = resolve(wt)
    if (absWt === absRoot) continue
    if (absTarget === absWt || absTarget.startsWith(absWt + sep) || absWt.startsWith(absTarget + sep)) {
      throw new Error(`Refusing to touch active Git worktree path: ${targetPath}`)
    }
  }

  const segments = rel.split('/').filter(Boolean)
  let current = absRoot
  for (const segment of segments) {
    current = join(current, segment)
    if (!existsSync(current)) break
    const st = lstatSync(current)
    if (st.isSymbolicLink()) {
      throw new Error(`Refusing to follow symbolic link or junction: ${current}`)
    }
  }

  return { absTarget, rel }
}

function listActiveWorktrees(workspaceRoot = ROOT) {
  try {
    const out = execFileSync('git', ['worktree', 'list', '--porcelain'], {
      cwd: workspaceRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
    return out
      .split(/\r?\n/)
      .filter((line) => line.startsWith('worktree '))
      .map((line) => line.slice('worktree '.length).trim())
  } catch {
    return []
  }
}

/**
 * Finds older duplicate Rust incremental session directories and older duplicate
 * `build/heartchart-*` directories while ALWAYS preserving the newest `keepPerGroup`
 * entries and NEVER touching `deps/` or `.fingerprint/`.
 */
export function findStaleRustEntries(workspaceRoot = ROOT, keepPerGroup = 2) {
  const stale = []
  const debugDir = join(workspaceRoot, 'src-tauri', 'target', 'debug')

  const incDir = join(debugDir, 'incremental')
  if (existsSync(incDir) && !lstatSync(incDir).isSymbolicLink()) {
    const groups = new Map()
    for (const name of readdirSync(incDir)) {
      const full = join(incDir, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      const prefix = name.replace(/-[a-z0-9]{10,}$/i, '')
      const mtimeMs = statSync(full).mtimeMs
      if (!groups.has(prefix)) groups.set(prefix, [])
      groups.get(prefix).push({ full, name, mtimeMs })
    }
    for (const [prefix, entries] of groups.entries()) {
      entries.sort((a, b) => b.mtimeMs - a.mtimeMs)
      const keep = prefix === 'heartchart_trade' || prefix === 'heartchart_trade_lib' ? 0 : keepPerGroup
      for (const item of entries.slice(keep)) {
        stale.push({ category: 'stale-rust-incremental', path: item.full })
      }
    }
  }

  const buildDir = join(debugDir, 'build')
  if (existsSync(buildDir) && !lstatSync(buildDir).isSymbolicLink()) {
    const hcBuilds = []
    for (const name of readdirSync(buildDir)) {
      if (!name.startsWith('heartchart-')) continue
      const full = join(buildDir, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink() || !st.isDirectory()) continue
      hcBuilds.push({ full, name, mtimeMs: statSync(full).mtimeMs })
    }
    hcBuilds.sort((a, b) => b.mtimeMs - a.mtimeMs)
    for (const item of hcBuilds.slice(keepPerGroup)) {
      stale.push({ category: 'stale-rust-build-script', path: item.full })
    }
  }

  return stale
}

export function planCleanup({
  workspaceRoot = ROOT,
  scopes = ['test-artifacts', 'stale-rust'],
  keepPerGroup = 2,
} = {}) {
  const scopeSet = new Set(scopes)
  const activeWorktrees = listActiveWorktrees(workspaceRoot)
  const candidates = []

  if (scopeSet.has('test-artifacts') || scopeSet.has('all-generated')) {
    candidates.push(
      { category: 'test-artifacts', path: join(workspaceRoot, 'test-results') },
      { category: 'test-artifacts', path: join(workspaceRoot, 'playwright-report') },
    )
  }

  if (scopeSet.has('frontend') || scopeSet.has('all-generated')) {
    candidates.push(
      { category: 'frontend-output', path: join(workspaceRoot, 'dist') },
      { category: 'frontend-output', path: join(workspaceRoot, 'dist-native') },
      { category: 'frontend-cache', path: join(workspaceRoot, '.svelte-check') },
      { category: 'frontend-cache', path: join(workspaceRoot, 'node_modules', '.cache', 'heartchart-build') },
      { category: 'frontend-cache', path: join(workspaceRoot, 'node_modules', '.cache', 'tsc') },
    )
  }

  if (scopeSet.has('android-intermediates') || scopeSet.has('all-generated')) {
    candidates.push(
      { category: 'android-intermediates', path: join(workspaceRoot, 'src-tauri', 'gen', 'android', 'app', 'build', 'intermediates') },
      { category: 'android-intermediates', path: join(workspaceRoot, 'src-tauri', 'gen', 'android', 'app', 'build', 'tmp') },
      { category: 'android-intermediates', path: join(workspaceRoot, 'src-tauri', 'gen', 'android', 'app', 'build', 'reports') },
    )
  }

  if (scopeSet.has('stale-rust') || scopeSet.has('all-generated')) {
    candidates.push(...findStaleRustEntries(workspaceRoot, keepPerGroup))
  }

  const plan = []
  let totalBytes = 0
  for (const item of candidates) {
    if (!existsSync(item.path)) continue
    const safe = assertSafeCleanupTarget(item.path, workspaceRoot, activeWorktrees)
    const size = safeDirSizeBytes(safe.absTarget)
    if (size.symlink) continue
    totalBytes += size.bytes
    plan.push({
      category: item.category,
      relPath: safe.rel,
      absPath: safe.absTarget,
      bytes: size.bytes,
      files: size.files,
    })
  }

  return { workspaceRoot: resolve(workspaceRoot), totalBytes, items: plan }
}

export function executeCleanup(plan, { execute = false } = {}) {
  const activeWorktrees = listActiveWorktrees(plan.workspaceRoot)
  const removed = []
  let reclaimedBytes = 0

  for (const item of plan.items) {
    const safe = assertSafeCleanupTarget(item.absPath, plan.workspaceRoot, activeWorktrees)
    if (!existsSync(safe.absTarget)) continue
    if (execute) {
      rmSync(safe.absTarget, { recursive: true, force: true })
      removed.push(item.relPath)
      reclaimedBytes += item.bytes
    }
  }

  return { executed: execute, removedCount: removed.length, removed, reclaimedBytes }
}

function collectCacheStats() {
  const isWin = process.platform === 'win32'
  const localAppData = process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local')
  const cargoHome = resolve(process.env.CARGO_HOME || join(homedir(), '.cargo'))
  const androidTc = resolveAndroidToolchain()
  const defaultGradle = join(homedir(), '.gradle')
  const npmCacheCandidates = [
    process.env.npm_config_cache,
    isWin ? join(localAppData, 'npm-cache') : join(homedir(), '.npm'),
  ].filter(Boolean)
  const npmCachePath = npmCacheCandidates.find((p) => existsSync(p)) || npmCacheCandidates[0]

  const targetRoot = join(ROOT, 'src-tauri', 'target')
  const targetBreakdown = {}
  if (existsSync(targetRoot)) {
    for (const entry of readdirSync(targetRoot).sort()) {
      const full = join(targetRoot, entry)
      const st = lstatSync(full)
      if (st.isDirectory() && !st.isSymbolicLink()) {
        targetBreakdown[entry] = safeDirSizeBytes(full)
      }
    }
  }

  const stalePlan = planCleanup({ scopes: ['stale-rust'] })
  const testPlan = planCleanup({ scopes: ['test-artifacts'] })
  const androidIntPlan = planCleanup({ scopes: ['android-intermediates'] })
  const frontendPlan = planCleanup({ scopes: ['frontend'] })

  const external = {
    cargoRegistry: { path: join(cargoHome, 'registry'), ...safeDirSizeBytes(join(cargoHome, 'registry')) },
    cargoGit: { path: join(cargoHome, 'git'), ...safeDirSizeBytes(join(cargoHome, 'git')) },
    gradleActive: { path: androidTc.gradleUserHome, ...safeDirSizeBytes(androidTc.gradleUserHome) },
    ...(resolve(androidTc.gradleUserHome) !== resolve(defaultGradle)
      ? { gradleDefault: { path: defaultGradle, ...safeDirSizeBytes(defaultGradle) } }
      : {}),
    npmCache: { path: npmCachePath, ...safeDirSizeBytes(npmCachePath) },
  }

  const workspace = {
    cargoTargetTotal: safeDirSizeBytes(targetRoot),
    cargoTargetBreakdown: targetBreakdown,
    androidIntermediates: safeDirSizeBytes(join(ROOT, 'src-tauri', 'gen', 'android', 'app', 'build', 'intermediates')),
    androidOutputs: safeDirSizeBytes(join(ROOT, 'src-tauri', 'gen', 'android', 'app', 'build', 'outputs')),
    androidProjectGradle: safeDirSizeBytes(join(ROOT, 'src-tauri', 'gen', 'android', '.gradle')),
    frontendDist: safeDirSizeBytes(join(ROOT, 'dist')),
    frontendDistNative: safeDirSizeBytes(join(ROOT, 'dist-native')),
    frontendCaches: {
      svelteCheck: safeDirSizeBytes(join(ROOT, '.svelte-check')),
      buildCache: safeDirSizeBytes(join(ROOT, 'node_modules', '.cache', 'heartchart-build')),
    },
    nodeModules: safeDirSizeBytes(join(ROOT, 'node_modules')),
    testResults: safeDirSizeBytes(join(ROOT, 'test-results')),
    playwrightReport: safeDirSizeBytes(join(ROOT, 'playwright-report')),
    releaseArtifactsProtected: safeDirSizeBytes(join(ROOT, 'release-artifacts')),
  }

  const reclaimableEstimates = {
    staleRustSessionsAndBuildScriptsBytes: stalePlan.totalBytes,
    staleRustEntryCount: stalePlan.items.length,
    testArtifactsBytes: testPlan.totalBytes,
    androidIntermediatesBytes: androidIntPlan.totalBytes,
    frontendGeneratedAndCacheBytes: frontendPlan.totalBytes,
    totalSafeGeneratedBytes: stalePlan.totalBytes + testPlan.totalBytes + androidIntPlan.totalBytes + frontendPlan.totalBytes,
  }

  return { external, workspace, reclaimableEstimates }
}

function fmtSize(bytes) {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(2)} GB`
  return `${(bytes / 1024 ** 2).toFixed(1)} MB`
}

const isEntry = import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}`

if (isEntry) {
  const args = process.argv.slice(2)
  const cmd = args.find((a) => !a.startsWith('-')) || 'stats'
  const asJson = args.includes('--json')

  if (cmd === 'stats') {
    const stats = collectCacheStats()
    if (asJson) {
      console.log(JSON.stringify(stats, null, 2))
      process.exit(0)
    }
    console.log('=== Heartchart Cache & Storage Statistics (Directory Sizes) ===')
    console.log('\nShared Toolchain Caches (preserved; shared across projects):')
    for (const [label, info] of Object.entries(stats.external)) {
      console.log(`  ${label.padEnd(22)} ${fmtSize(info.bytes).padStart(10)}  (${info.exists ? `${info.files} files` : 'absent'})  ${info.path}`)
    }
    console.log('\nWorkspace Native Target Directories (src-tauri/target):')
    console.log(`  ${'TOTAL'.padEnd(28)} ${fmtSize(stats.workspace.cargoTargetTotal.bytes).padStart(10)}`)
    for (const [name, info] of Object.entries(stats.workspace.cargoTargetBreakdown)) {
      console.log(`    - ${name.padEnd(24)} ${fmtSize(info.bytes).padStart(10)}  (${info.files} files)`)
    }
    console.log('\nWorkspace Android, Frontend & Test Outputs:')
    console.log(`  Android intermediates        ${fmtSize(stats.workspace.androidIntermediates.bytes).padStart(10)}`)
    console.log(`  Android APK/AAB outputs      ${fmtSize(stats.workspace.androidOutputs.bytes).padStart(10)}`)
    console.log(`  Android project .gradle      ${fmtSize(stats.workspace.androidProjectGradle.bytes).padStart(10)}`)
    console.log(`  Frontend dist/               ${fmtSize(stats.workspace.frontendDist.bytes).padStart(10)}`)
    console.log(`  Frontend dist-native/        ${fmtSize(stats.workspace.frontendDistNative.bytes).padStart(10)}`)
    console.log(`  Frontend caches (.svelte/bc) ${fmtSize(stats.workspace.frontendCaches.svelteCheck.bytes + stats.workspace.frontendCaches.buildCache.bytes).padStart(10)}`)
    console.log(`  node_modules/                ${fmtSize(stats.workspace.nodeModules.bytes).padStart(10)}`)
    console.log(`  Test artifacts               ${fmtSize(stats.workspace.testResults.bytes + stats.workspace.playwrightReport.bytes).padStart(10)}`)
    console.log(`  release-artifacts/ (LOCKED)  ${fmtSize(stats.workspace.releaseArtifactsProtected.bytes).padStart(10)}  (never cleaned)`)

    console.log('\nEstimated Safely Reclaimable Workspace Storage (directory sizes):')
    const r = stats.reclaimableEstimates
    console.log(`  Stale Rust incremental/build ${fmtSize(r.staleRustSessionsAndBuildScriptsBytes).padStart(10)}  (${r.staleRustEntryCount} old session/build dirs; keeps deps/ & 2 newest)`)
    console.log(`  Android intermediates        ${fmtSize(r.androidIntermediatesBytes).padStart(10)}`)
    console.log(`  Frontend outputs & caches    ${fmtSize(r.frontendGeneratedAndCacheBytes).padStart(10)}`)
    console.log(`  Test artifacts               ${fmtSize(r.testArtifactsBytes).padStart(10)}`)
    console.log(`  TOTAL safely reclaimable     ${fmtSize(r.totalSafeGeneratedBytes).padStart(10)}`)
    console.log('\nPreview cleanup safely (dry-run default): npm run clean:generated')
    process.exit(0)
  }

  if (cmd === 'clean') {
    const execute = args.includes('--execute')
    const scopes = []
    if (args.includes('--test-artifacts')) scopes.push('test-artifacts')
    if (args.includes('--frontend')) scopes.push('frontend')
    if (args.includes('--android-intermediates')) scopes.push('android-intermediates')
    if (args.includes('--stale-rust')) scopes.push('stale-rust')
    if (args.includes('--all-generated')) scopes.push('all-generated')
    if (scopes.length === 0) scopes.push('test-artifacts', 'stale-rust')

    const plan = planCleanup({ scopes })
    const result = executeCleanup(plan, { execute })

    if (asJson) {
      console.log(JSON.stringify({ mode: execute ? 'execute' : 'dry-run', scopes, plan, result }, null, 2))
      process.exit(0)
    }

    console.log(`=== Heartchart Safe Selective Cleanup (${execute ? 'EXECUTE' : 'DRY-RUN PREVIEW'}) ===`)
    console.log(`Scopes      : ${scopes.join(', ')}`)
    console.log('Protected   : release-artifacts/, .qa/, src/, downloads/, deploy/, docs/, tests/, scripts/, .git/, active worktrees, node_modules/, target/*/deps/, global caches')
    if (plan.items.length === 0) {
      console.log('\nNothing matching selected scopes to remove.')
      process.exit(0)
    }
    console.log(`\nMatched ${plan.items.length} item(s) totaling ${fmtSize(plan.totalBytes)}:`)
    for (const item of plan.items.slice(0, 30)) {
      console.log(`  [${item.category.padEnd(23)}] ${fmtSize(item.bytes).padStart(9)}  ${item.relPath}`)
    }
    if (plan.items.length > 30) {
      console.log(`  ... and ${plan.items.length - 30} more item(s).`)
    }
    if (!execute) {
      console.log('\nDRY-RUN ONLY — nothing was deleted.')
      console.log('To perform this cleanup explicitly, re-run with --execute:')
      console.log(`  npm run clean:generated -- ${scopes.map((s) => `--${s}`).join(' ')} --execute`)
    } else {
      console.log(`\nRemoved ${result.removedCount} item(s), reclaiming ${fmtSize(result.reclaimedBytes)}.`)
    }
    process.exit(0)
  }

  console.error('Usage: node scripts/cache-manager.mjs <stats|clean> [--dry-run|--execute] [--stale-rust] [--test-artifacts] [--frontend] [--android-intermediates] [--all-generated] [--json]')
  process.exit(1)
}
