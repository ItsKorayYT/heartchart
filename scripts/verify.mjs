import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync } from 'node:fs'
import { basename, join } from 'node:path'
import { performance } from 'node:perf_hooks'
import {
  buildCargoEnv,
  getConcurrencyProfile,
  recordBuildStat,
  resolveAndroidTarget,
  resolveBuildNode,
  ROOT,
} from './lib/build-env.mjs'

const args = process.argv.slice(2)
const mode = args.find((a) => !a.startsWith('-')) || 'quick'
if (!['quick', 'full'].includes(mode)) {
  console.error('Usage: node scripts/verify.mjs <quick|full> [--scope docs|frontend|rust|android|all] [--files a,b] [--browser] [--dry-run]')
  process.exit(1)
}

function argValue(flag, fallback = '') {
  const idx = args.indexOf(flag)
  return idx >= 0 && args[idx + 1] ? args[idx + 1] : fallback
}

const dryRun = args.includes('--dry-run')
const withBrowser = args.includes('--browser')
const explicitScope = argValue('--scope', '')
const explicitFiles = argValue('--files', '')
const profile = getConcurrencyProfile()
const nodeInfo = resolveBuildNode()
const started = performance.now()

function runStep(label, cmd, cmdArgs, options = {}) {
  const t0 = performance.now()
  console.log(`\n[verify:${mode}] ==> ${label}`)
  if (dryRun) {
    console.log(`[dry-run] ${cmd} ${cmdArgs.join(' ')}`)
    return { label, durationMs: 0, dryRun: true }
  }
  execFileSync(cmd, cmdArgs, {
    cwd: options.cwd || ROOT,
    env: options.env || buildCargoEnv({ mode: 'test' }),
    stdio: 'inherit',
    shell: false,
  })
  const durationMs = Math.round(performance.now() - t0)
  console.log(`[verify:${mode}] PASS ${label} (${(durationMs / 1000).toFixed(2)}s)`)
  return { label, durationMs }
}

export function classifyChangedFiles(files) {
  const scopes = {
    docsOnly: false,
    frontend: false,
    rust: false,
    android: false,
    scripts: false,
    testsOnly: false,
    files,
  }
  if (files.length === 0) return scopes

  let hasNonDoc = false
  let hasNonTest = false
  for (const raw of files) {
    const f = raw.replaceAll('\\', '/').trim()
    if (!f) continue
    const isDoc =
      f.startsWith('docs/') ||
      f.endsWith('.md') ||
      f === 'AGENTS.md' ||
      f === 'CHANGELOG.md' ||
      f === 'LICENSE' ||
      f === '.gitignore' ||
      f === '.gitattributes'
    if (isDoc) continue
    hasNonDoc = true

    if (f.startsWith('tests/')) {
      scopes.frontend = true
      continue
    }
    hasNonTest = true

    if (f.startsWith('src-tauri/gen/android/')) {
      scopes.android = true
    } else if (f.startsWith('src-tauri/') || f === '.cargo/config.toml' || f === 'rust-toolchain.toml') {
      scopes.rust = true
    } else if (
      f.startsWith('src/') ||
      f.startsWith('public/') ||
      f.startsWith('downloads/') ||
      f === 'index.html' ||
      f === 'vite.config.ts' ||
      f === 'svelte.config.js' ||
      f === 'tsconfig.json' ||
      f === 'vitest.config.ts' ||
      f === 'playwright.config.ts'
    ) {
      scopes.frontend = true
    } else if (f.startsWith('scripts/')) {
      scopes.scripts = true
    } else if (f === 'package.json' || f === 'package-lock.json') {
      scopes.frontend = true
      scopes.scripts = true
    } else {
      scopes.frontend = true
    }
  }

  scopes.docsOnly = !hasNonDoc
  scopes.testsOnly = hasNonDoc && !hasNonTest
  return scopes
}

function detectChangedFiles() {
  if (explicitFiles) {
    return explicitFiles.split(',').map((s) => s.trim()).filter(Boolean)
  }
  try {
    const status = execFileSync('git', ['status', '--porcelain'], { cwd: ROOT, encoding: 'utf8' })
    const dirty = status
      .split(/\r?\n/)
      .filter(Boolean)
      .map((line) => line.slice(3).trim().replace(/^"|"$/g, ''))
    if (dirty.length > 0) return dirty
  } catch {}
  return []
}

function selectTargetedVitestFiles(changedFiles) {
  const unitDir = join(ROOT, 'tests', 'unit')
  if (!existsSync(unitDir)) return []
  const allUnit = readdirSync(unitDir).filter((f) => f.endsWith('.test.ts')).map((f) => `tests/unit/${f}`)

  const direct = changedFiles.filter((f) => f.startsWith('tests/unit/') && f.endsWith('.test.ts') && existsSync(join(ROOT, f)))
  if (direct.length > 0 && changedFiles.every((f) => f.startsWith('tests/unit/'))) {
    return direct
  }

  const matched = new Set(direct)
  for (const f of changedFiles) {
    const base = basename(f).replace(/\.(ts|svelte|js|mjs)$/, '').toLowerCase()
    for (const t of allUnit) {
      const tb = basename(t).toLowerCase()
      if (base.length >= 4 && tb.includes(base)) matched.add(t)
    }
    if (f.includes('script')) {
      for (const t of allUnit) if (basename(t).includes('script')) matched.add(t)
    }
    if (f.startsWith('scripts/')) {
      for (const t of allUnit) if (basename(t).includes('build-optimization')) matched.add(t)
    }
  }
  return [...matched].sort()
}

const isEntry = import.meta.url === `file:///${process.argv[1]?.replaceAll('\\', '/')}`

if (isEntry) {
  const stepsRun = []
  const svelteCheckBin = join(ROOT, 'node_modules', 'svelte-check', 'bin', 'svelte-check')
  const vitestBin = join(ROOT, 'node_modules', 'vitest', 'vitest.mjs')
  const playwrightBin = join(ROOT, 'node_modules', '@playwright', 'test', 'cli.js')

  if (mode === 'quick') {
    const changed = detectChangedFiles()
    const scope = explicitScope
      ? {
          docsOnly: explicitScope === 'docs',
          frontend: explicitScope === 'frontend' || explicitScope === 'all',
          rust: explicitScope === 'rust' || explicitScope === 'all',
          android: explicitScope === 'android' || explicitScope === 'all',
          scripts: explicitScope === 'all',
          files: changed,
        }
      : classifyChangedFiles(changed)

    if (scope.docsOnly) {
      console.log(`[verify:quick] Docs-only changes detected (${changed.length} file(s)) — skipping executable compilation.`)
      stepsRun.push({ label: 'Docs-only fast path (zero compilation)', durationMs: 0 })
    } else if (changed.length === 0 && !explicitScope) {
      console.log('[verify:quick] Clean working tree — running fast sanity verification (no production packaging).')
      stepsRun.push(runStep('Incremental Svelte/TS check', nodeInfo.node, [svelteCheckBin, '--incremental', '--tsconfig', './tsconfig.json']))
      stepsRun.push(runStep('Rust cargo check (locked)', 'cargo', ['check', '--manifest-path', 'src-tauri/Cargo.toml', '--locked']))
    } else {
      console.log(
        `[verify:quick] Targeted verification for ${changed.length || 'explicit'} change(s): ` +
          `frontend=${scope.frontend} rust=${scope.rust} android=${scope.android} scripts=${scope.scripts}`,
      )

      if (scope.frontend) {
        stepsRun.push(runStep('Incremental Svelte/TS check', nodeInfo.node, [svelteCheckBin, '--incremental', '--tsconfig', './tsconfig.json']))
        const targetedTests = selectTargetedVitestFiles(changed)
        const vitestArgs =
          targetedTests.length > 0
            ? [vitestBin, 'run', ...targetedTests]
            : [vitestBin, 'run', 'tests/unit/price-scale.test.ts', 'tests/unit/touch-crosshair.test.ts', 'tests/unit/market.test.ts']
        stepsRun.push(runStep(`Targeted Vitest (${targetedTests.length || 3} file(s))`, nodeInfo.node, vitestArgs))
      }

      if (scope.scripts && !scope.frontend) {
        const optTest = join(ROOT, 'tests', 'unit', 'build-optimization.test.ts')
        if (existsSync(optTest)) {
          stepsRun.push(runStep('Build optimization unit tests', nodeInfo.node, [vitestBin, 'run', 'tests/unit/build-optimization.test.ts']))
        }
      }

      if (scope.rust) {
        stepsRun.push(runStep('Rust cargo check (locked)', 'cargo', ['check', '--manifest-path', 'src-tauri/Cargo.toml', '--locked']))
        stepsRun.push(runStep('Rust library unit tests (--lib --locked)', 'cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', '--locked']))
      }

      if (scope.android) {
        const arm64Env = buildCargoEnv({ mode: 'test', androidTarget: resolveAndroidTarget('arm64') })
        stepsRun.push(
          runStep('Android ARM64 Rust check', 'cargo', ['check', '--manifest-path', 'src-tauri/Cargo.toml', '--target', 'aarch64-linux-android', '--locked'], {
            env: arm64Env,
          }),
        )
      }
    }
  } else {
    // verify:full — complete regression suite independent of production packaging
    stepsRun.push(runStep('Incremental Svelte/TS check', nodeInfo.node, [svelteCheckBin, '--incremental', '--tsconfig', './tsconfig.json']))
    stepsRun.push(runStep(`Full Vitest suite (maxWorkers=${profile.vitestWorkers})`, nodeInfo.node, [vitestBin, 'run']))
    stepsRun.push(runStep('Smart-cached PWA build', nodeInfo.node, ['scripts/build-web.mjs', 'pwa']))
    stepsRun.push(runStep('Smart-cached native web build', nodeInfo.node, ['scripts/build-web.mjs', 'native']))
    stepsRun.push(runStep('Full Rust library test suite (--lib --locked)', 'cargo', ['test', '--manifest-path', 'src-tauri/Cargo.toml', '--lib', '--locked']))
    if (withBrowser) {
      stepsRun.push(
        runStep(`Playwright browser suite (workers=${profile.playwrightWorkers})`, nodeInfo.node, [
          playwrightBin,
          'test',
          `--workers=${profile.playwrightWorkers}`,
        ]),
      )
    }
  }

  const totalMs = Math.round(performance.now() - started)
  if (!dryRun) {
    recordBuildStat({ step: `verify:${mode}`, durationMs: totalMs, steps: stepsRun.length })
  }
  console.log(`\n[verify:${mode}] All ${stepsRun.length} verification step(s) passed in ${(totalMs / 1000).toFixed(2)}s.`)
}
