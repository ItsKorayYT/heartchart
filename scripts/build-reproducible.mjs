import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { sha256File } from './lib/build-cache.mjs'
import {
  acquireNativeBuildLock,
  getConcurrencyProfile,
  readPackageJson,
  recordBuildStat,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'

const args = process.argv.slice(2)
const confirmed = args.includes('--confirm')
const dryRun = args.includes('--dry-run') || !confirmed

const pkg = readPackageJson()
const nodeInfo = resolveBuildNode()
const profile = getConcurrencyProfile()
const head = execFileSync('git', ['rev-parse', 'HEAD'], { cwd: ROOT, encoding: 'utf8' }).trim()
const dirty = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' }).trim()

console.log(`[build:reproducible] Heartchart ${pkg.version} @ ${head.slice(0, 12)}`)
console.log(`  Node.js     : ${nodeInfo.version} (requires ${nodeInfo.expected})`)
console.log(`  Working tree: ${dirty ? 'DIRTY (must be clean to execute)' : 'CLEAN'}`)
console.log(`  Concurrency : CARGO_BUILD_JOBS=${profile.cargoJobs}, Gradle --no-daemon --no-build-cache`)

if (dryRun) {
  console.log('\n[build:reproducible] DRY-RUN PREVIEW (expensive double clean-worktree rebuild is opt-in only):')
  console.log('  1. Create two independent clean detached git worktrees at HEAD.')
  console.log('  2. In each worktree: npm ci --prefer-offline, forced PWA + native builds,')
  console.log('     and release builds (CARGO_INCREMENTAL=0, --locked, no sccache, no Gradle cache).')
  console.log('  3. Compare SHA-256 hashes of produced packages across both clean worktrees.')
  console.log('  4. Clean up both temporary worktrees without touching this workspace or its warm caches.')
  console.log('\nTo execute a full clean double-rebuild verification, run:')
  console.log('  npm run build:reproducible -- --confirm')
  process.exit(0)
}

if (dirty) {
  console.error('Refusing to run reproducible verification on a dirty working tree:\n' + dirty)
  process.exit(1)
}
if (!nodeInfo.meetsRequirement) {
  console.error(`Node.js ${nodeInfo.expected} is required (detected ${nodeInfo.version}).`)
  process.exit(1)
}

function collectOutputs(worktree, outDir) {
  mkdirSync(outDir, { recursive: true })
  const mappings = [
    [join(worktree, 'src-tauri/target/x86_64-pc-windows-msvc/release/heartchart.exe'), 'heartchart.exe'],
    [
      join(worktree, `src-tauri/target/x86_64-pc-windows-msvc/release/bundle/nsis/Heartchart_${pkg.version}_x64-setup.exe`),
      `Heartchart_${pkg.version}_x64-setup.exe`,
    ],
  ]
  const hashes = {}
  for (const [src, name] of mappings) {
    if (!existsSync(src)) throw new Error(`Missing expected build output: ${src}`)
    const dest = join(outDir, name)
    copyFileSync(src, dest)
    hashes[name] = sha256File(dest)
  }
  return hashes
}

function buildWorktree(worktree, outDir) {
  const env = {
    ...process.env,
    HEARTCHART_REPRODUCIBLE: '1',
    HEARTCHART_FORCE_BUILD: '1',
    HEARTCHART_USE_SCCACHE: '0',
    CARGO_INCREMENTAL: '0',
    CARGO_BUILD_JOBS: String(profile.cargoJobs),
  }
  execFileSync(nodeInfo.npm, ['ci', '--prefer-offline'], { cwd: worktree, env, stdio: 'inherit', shell: process.platform === 'win32' })
  execFileSync(nodeInfo.node, ['scripts/build-release.mjs', '--target', 'windows', '--force-frontend'], {
    cwd: worktree,
    env,
    stdio: 'inherit',
    shell: false,
  })
  return collectOutputs(worktree, outDir)
}

const releaseLock = acquireNativeBuildLock('build:reproducible')
const scratch = mkdtempSync(join(tmpdir(), 'heartchart-repro-'))
const wtA = join(scratch, 'build-a')
const wtB = join(scratch, 'build-b')
const started = performance.now()

try {
  execFileSync('git', ['worktree', 'add', '--detach', wtA, head], { cwd: ROOT, stdio: 'inherit' })
  execFileSync('git', ['worktree', 'add', '--detach', wtB, head], { cwd: ROOT, stdio: 'inherit' })

  const hashesA = buildWorktree(wtA, join(scratch, 'out-a'))
  const hashesB = buildWorktree(wtB, join(scratch, 'out-b'))

  let mismatches = 0
  for (const name of Object.keys(hashesA).sort()) {
    const match = hashesA[name] === hashesB[name]
    console.log(`${match ? 'BIT-IDENTICAL' : 'MISMATCH     '}  ${name}  ${hashesA[name]}`)
    if (!match) mismatches++
  }
  if (mismatches > 0) {
    throw new Error(`Reproducibility verification FAILED with ${mismatches} mismatched artifact(s).`)
  }
  const durationMs = Math.round(performance.now() - started)
  recordBuildStat({ step: 'build:reproducible', durationMs, artifacts: Object.keys(hashesA).length, identical: true })
  console.log(`\n[build:reproducible] PASS: All ${Object.keys(hashesA).length} packages are bit-for-bit identical (${(durationMs / 1000).toFixed(1)}s).`)
} finally {
  for (const wt of [wtA, wtB]) {
    try {
      execFileSync('git', ['worktree', 'remove', '--force', wt], { cwd: ROOT, stdio: 'ignore' })
    } catch {}
  }
  rmSync(scratch, { recursive: true, force: true })
  releaseLock()
}
