import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  computeFingerprint,
  copyFileIfChanged,
  saveCachedStep,
  verifyCachedStep,
  writeFileIfChanged,
} from '../../scripts/lib/build-cache.mjs'
import { buildCargoEnv, getConcurrencyProfile, resolveAndroidTarget } from '../../scripts/lib/build-env.mjs'
import { assertSafeCleanupTarget, executeCleanup, planCleanup } from '../../scripts/cache-manager.mjs'
import { classifyChangedFiles } from '../../scripts/verify.mjs'

function makeFixture(prefix = 'hc-opt-test-') {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  return {
    dir,
    cleanup: () => rmSync(dir, { recursive: true, force: true }),
  }
}

describe('build-cache content-addressed invalidation', () => {
  it('detects cache hits, input content changes, config changes, missing outputs, corrupted outputs, and extra files', () => {
    const fx = makeFixture()
    try {
      const cacheDir = join(fx.dir, '.cache')
      mkdirSync(join(fx.dir, 'src'), { recursive: true })
      mkdirSync(join(fx.dir, 'dist/assets'), { recursive: true })
      writeFileSync(join(fx.dir, 'src/app.ts'), 'export const v = 1\n', 'utf8')
      writeFileSync(join(fx.dir, 'config.json'), '{"mode":"dev"}\n', 'utf8')
      writeFileSync(join(fx.dir, 'dist/index.html'), '<html></html>\n', 'utf8')
      writeFileSync(join(fx.dir, 'dist/assets/bundle.js'), 'console.log(1)\n', 'utf8')

      const fp1 = computeFingerprint({
        name: 'web',
        mode: 'pwa',
        extra: { node: 'v22.23.5' },
        files: ['config.json'],
        dirs: ['src'],
        baseRoot: fx.dir,
      })

      expect(verifyCachedStep('web', fp1.fingerprint, { cacheDir, baseRoot: fx.dir })).toMatchObject({
        hit: false,
        reason: 'cache-miss',
      })

      saveCachedStep('web', {
        fingerprint: fp1.fingerprint,
        outputDirs: ['dist'],
        cacheDir,
        baseRoot: fx.dir,
      })

      expect(verifyCachedStep('web', fp1.fingerprint, { cacheDir, baseRoot: fx.dir }).hit).toBe(true)

      const fpConfigChanged = computeFingerprint({
        name: 'web',
        mode: 'native',
        extra: { node: 'v22.23.5' },
        files: ['config.json'],
        dirs: ['src'],
        baseRoot: fx.dir,
      })
      expect(verifyCachedStep('web', fpConfigChanged.fingerprint, { cacheDir, baseRoot: fx.dir })).toMatchObject({
        hit: false,
        reason: 'inputs-changed',
      })

      // Content change must invalidate even if mtime is restored
      const origStat = statSync(join(fx.dir, 'src/app.ts'))
      writeFileSync(join(fx.dir, 'src/app.ts'), 'export const v = 2\n', 'utf8')
      utimesSync(join(fx.dir, 'src/app.ts'), origStat.atime, origStat.mtime)
      const fpInputChanged = computeFingerprint({
        name: 'web',
        mode: 'pwa',
        extra: { node: 'v22.23.5' },
        files: ['config.json'],
        dirs: ['src'],
        baseRoot: fx.dir,
      })
      expect(fpInputChanged.fingerprint).not.toBe(fp1.fingerprint)
      expect(verifyCachedStep('web', fpInputChanged.fingerprint, { cacheDir, baseRoot: fx.dir })).toMatchObject({
        hit: false,
        reason: 'inputs-changed',
      })

      // Corrupted output detection
      writeFileSync(join(fx.dir, 'src/app.ts'), 'export const v = 1\n', 'utf8')
      writeFileSync(join(fx.dir, 'dist/assets/bundle.js'), 'console.log(999)\n', 'utf8')
      expect(verifyCachedStep('web', fp1.fingerprint, { cacheDir, baseRoot: fx.dir })).toMatchObject({
        hit: false,
        reason: 'modified-output:dist/assets/bundle.js',
      })

      // Extra stale file detection
      writeFileSync(join(fx.dir, 'dist/assets/bundle.js'), 'console.log(1)\n', 'utf8')
      writeFileSync(join(fx.dir, 'dist/assets/stale.js'), 'stale\n', 'utf8')
      expect(verifyCachedStep('web', fp1.fingerprint, { cacheDir, baseRoot: fx.dir })).toMatchObject({
        hit: false,
        reason: 'dir-file-count-mismatch:dist',
      })

      // Missing output recovery detection
      rmSync(join(fx.dir, 'dist/assets/stale.js'))
      rmSync(join(fx.dir, 'dist/assets/bundle.js'))
      expect(verifyCachedStep('web', fp1.fingerprint, { cacheDir, baseRoot: fx.dir })).toMatchObject({
        hit: false,
        reason: 'missing-output:dist/assets/bundle.js',
      })
    } finally {
      fx.cleanup()
    }
  })

  it('writeFileIfChanged and copyFileIfChanged skip redundant SSD writes and preserve mtime on identical content', () => {
    const fx = makeFixture()
    try {
      const target = join(fx.dir, 'out.txt')
      const src = join(fx.dir, 'src.txt')
      const copyDest = join(fx.dir, 'copy.txt')

      expect(writeFileIfChanged(target, 'deterministic-content')).toBe(true)
      const past = new Date(Date.now() - 60_000)
      utimesSync(target, past, past)
      const beforeMtime = statSync(target).mtimeMs

      expect(writeFileIfChanged(target, 'deterministic-content')).toBe(false)
      expect(statSync(target).mtimeMs).toBe(beforeMtime)

      expect(writeFileIfChanged(target, 'updated-content')).toBe(true)
      expect(readFileSync(target, 'utf8')).toBe('updated-content')

      writeFileSync(src, 'license-text', 'utf8')
      expect(copyFileIfChanged(src, copyDest)).toBe(true)
      utimesSync(copyDest, past, past)
      const copyMtime = statSync(copyDest).mtimeMs
      expect(copyFileIfChanged(src, copyDest)).toBe(false)
      expect(statSync(copyDest).mtimeMs).toBe(copyMtime)
    } finally {
      fx.cleanup()
    }
  })
})

describe('verify scope classification & dev/prod isolation', () => {
  it('preserves the inherited tool search path without shadowing Windows Path', () => {
    const pathKeys = (env: NodeJS.ProcessEnv) => Object.keys(env).filter(key => key.toUpperCase() === 'PATH')
    const [key] = pathKeys(process.env)
    for (const mode of ['test', 'release']) {
      const env = buildCargoEnv({ mode })
      expect(pathKeys(env)).toEqual([key])
      expect(env[key].endsWith(process.env[key]!)).toBe(true)
    }
  })

  it('classifies docs-only changes without triggering frontend, Rust, or Android rebuilds', () => {
    const scope = classifyChangedFiles(['docs/build-performance.md', 'AGENTS.md', 'CHANGELOG.md', 'README.md'])
    expect(scope.docsOnly).toBe(true)
    expect(scope.frontend).toBe(false)
    expect(scope.rust).toBe(false)
    expect(scope.android).toBe(false)
  })

  it('scopes frontend-only, Rust-only, and Android-only changes independently', () => {
    const fe = classifyChangedFiles(['src/style.css', 'src/ui/AppSettings.svelte', 'downloads/index.html'])
    expect(fe.docsOnly).toBe(false)
    expect(fe.frontend).toBe(true)
    expect(fe.rust).toBe(false)
    expect(fe.android).toBe(false)

    const rs = classifyChangedFiles(['src-tauri/src/updates.rs'])
    expect(rs.rust).toBe(true)
    expect(rs.frontend).toBe(false)
    expect(rs.android).toBe(false)

    const andr = classifyChangedFiles(['src-tauri/gen/android/app/build.gradle.kts'])
    expect(andr.android).toBe(true)
    expect(andr.frontend).toBe(false)
    expect(andr.rust).toBe(false)
  })

  it('isolates development and release environments and preserves security/pages invariants', () => {
    const prevEncoded = process.env.CARGO_ENCODED_RUSTFLAGS
    const prevInc = process.env.CARGO_INCREMENTAL
    try {
      process.env.CARGO_ENCODED_RUSTFLAGS = '--remap-path-prefix=foo=bar'
      delete process.env.CARGO_INCREMENTAL

      const devEnv = buildCargoEnv({ mode: 'dev' })
      expect(devEnv.CARGO_INCREMENTAL).toBe('1')
      expect(devEnv.CARGO_ENCODED_RUSTFLAGS).toBeUndefined()

      const relEnv = buildCargoEnv({ mode: 'release' })
      expect(relEnv.CARGO_INCREMENTAL).toBe('0')

      const reproEnv = buildCargoEnv({ mode: 'reproducible' })
      expect(reproEnv.CARGO_INCREMENTAL).toBe('0')
      expect(reproEnv.RUSTC_WRAPPER).toBeUndefined()
    } finally {
      if (prevEncoded === undefined) delete process.env.CARGO_ENCODED_RUSTFLAGS
      else process.env.CARGO_ENCODED_RUSTFLAGS = prevEncoded
      if (prevInc === undefined) delete process.env.CARGO_INCREMENTAL
      else process.env.CARGO_INCREMENTAL = prevInc
    }

    const profile = getConcurrencyProfile()
    expect(profile.cargoJobs).toBeGreaterThanOrEqual(1)
    expect(profile.gradleWorkers).toBeGreaterThanOrEqual(1)
    expect(profile.vitestWorkers).toBeGreaterThanOrEqual(1)

    expect(resolveAndroidTarget('arm64').abi).toBe('arm64-v8a')
    expect(resolveAndroidTarget('x86_64').abi).toBe('x86_64')

    const root = resolve(process.cwd())
    const viteConf = readFileSync(join(root, 'vite.config.ts'), 'utf8')
    expect(viteConf).toContain("host: '127.0.0.1'")
    expect(viteConf).toContain("mode === 'pages'")
    expect(viteConf).not.toContain('0.0.0.0')

    const gradleProps = readFileSync(join(root, 'src-tauri/gen/android/gradle.properties'), 'utf8')
    expect(gradleProps).toContain('org.gradle.caching=false')
    expect(gradleProps).toContain('kotlin.caching.enabled=false')

    const buildTask = readFileSync(
      join(root, 'src-tauri/gen/android/buildSrc/src/main/java/app/heartchart/terminal/kotlin/BuildTask.kt'),
      'utf8',
    )
    expect(buildTask).toContain('if (!release && System.getenv("HEARTCHART_SKIP_GRADLE_RUST_BUILD") == "1")')
  })
})

describe('cache-manager safe selective cleanup (disposable fixtures only)', () => {
  it('defaults to dry-run preview, protects release/source/downloads/deps paths, and cleans only targeted fixtures on execute', () => {
    const fx = makeFixture()
    try {
      mkdirSync(join(fx.dir, 'release-artifacts/Heartchart-2.1.4'), { recursive: true })
      writeFileSync(join(fx.dir, 'release-artifacts/Heartchart-2.1.4/Heartchart.exe'), 'release')
      mkdirSync(join(fx.dir, '.qa/pub212'), { recursive: true })
      writeFileSync(join(fx.dir, '.qa/pub212/worktree.txt'), 'wt')
      mkdirSync(join(fx.dir, 'src'), { recursive: true })
      writeFileSync(join(fx.dir, 'src/main.ts'), 'source')
      mkdirSync(join(fx.dir, 'downloads'), { recursive: true })
      writeFileSync(join(fx.dir, 'downloads/index.html'), 'downloads')
      mkdirSync(join(fx.dir, 'src-tauri/target/debug/deps'), { recursive: true })
      writeFileSync(join(fx.dir, 'src-tauri/target/debug/deps/libkeep.rlib'), 'reusable-dep')

      mkdirSync(join(fx.dir, 'test-results'), { recursive: true })
      writeFileSync(join(fx.dir, 'test-results/trace.zip'), 'trace-bytes')

      const incRoot = join(fx.dir, 'src-tauri/target/debug/incremental')
      const sessionNames = [
        'heartchart-aaaaaaaaaa01',
        'heartchart-aaaaaaaaaa02',
        'heartchart-aaaaaaaaaa03',
        'heartchart-aaaaaaaaaa04',
      ]
      sessionNames.forEach((name, idx) => {
        const p = join(incRoot, name)
        mkdirSync(p, { recursive: true })
        writeFileSync(join(p, 'session.bin'), 'x'.repeat(100))
        const ts = new Date(Date.now() - (10 - idx) * 60_000)
        utimesSync(p, ts, ts)
      })

      const plan = planCleanup({ workspaceRoot: fx.dir, scopes: ['test-artifacts', 'stale-rust'], keepPerGroup: 2 })
      const relPaths = plan.items.map((i) => i.relPath).sort()
      expect(relPaths).toEqual([
        'src-tauri/target/debug/incremental/heartchart-aaaaaaaaaa01',
        'src-tauri/target/debug/incremental/heartchart-aaaaaaaaaa02',
        'test-results',
      ])

      const dry = executeCleanup(plan, { execute: false })
      expect(dry.executed).toBe(false)
      expect(dry.removedCount).toBe(0)
      expect(existsSync(join(fx.dir, 'test-results/trace.zip'))).toBe(true)

      const exec = executeCleanup(plan, { execute: true })
      expect(exec.executed).toBe(true)
      expect(exec.removedCount).toBe(3)
      expect(existsSync(join(fx.dir, 'test-results'))).toBe(false)
      expect(existsSync(join(incRoot, 'heartchart-aaaaaaaaaa01'))).toBe(false)
      expect(existsSync(join(incRoot, 'heartchart-aaaaaaaaaa02'))).toBe(false)
      expect(existsSync(join(incRoot, 'heartchart-aaaaaaaaaa03'))).toBe(true)
      expect(existsSync(join(incRoot, 'heartchart-aaaaaaaaaa04'))).toBe(true)
      expect(existsSync(join(fx.dir, 'src-tauri/target/debug/deps/libkeep.rlib'))).toBe(true)
      expect(existsSync(join(fx.dir, 'release-artifacts/Heartchart-2.1.4/Heartchart.exe'))).toBe(true)
      expect(existsSync(join(fx.dir, '.qa/pub212/worktree.txt'))).toBe(true)
      expect(existsSync(join(fx.dir, 'src/main.ts'))).toBe(true)
      expect(existsSync(join(fx.dir, 'downloads/index.html'))).toBe(true)
    } finally {
      fx.cleanup()
    }
  })

  it('rejects protected paths, workspace escapes, and symbolic links/junctions', () => {
    const fx = makeFixture()
    const outside = makeFixture('hc-outside-')
    try {
      mkdirSync(join(fx.dir, 'release-artifacts'), { recursive: true })
      mkdirSync(join(fx.dir, '.qa'), { recursive: true })
      mkdirSync(join(fx.dir, 'src'), { recursive: true })
      mkdirSync(join(fx.dir, 'downloads'), { recursive: true })
      writeFileSync(join(outside.dir, 'keep.txt'), 'outside-data')

      expect(() => assertSafeCleanupTarget(join(fx.dir, 'release-artifacts'), fx.dir)).toThrow(/protected/)
      expect(() => assertSafeCleanupTarget(join(fx.dir, '.qa/pub212'), fx.dir)).toThrow(/protected/)
      expect(() => assertSafeCleanupTarget(join(fx.dir, 'src/main.ts'), fx.dir)).toThrow(/protected/)
      expect(() => assertSafeCleanupTarget(join(fx.dir, 'downloads/index.html'), fx.dir)).toThrow(/protected/)
      expect(() => assertSafeCleanupTarget(join(fx.dir, '..', 'escape'), fx.dir)).toThrow(/outside workspace/)

      const linkPath = join(fx.dir, 'test-results')
      symlinkSync(outside.dir, linkPath, process.platform === 'win32' ? 'junction' : 'dir')
      expect(() => assertSafeCleanupTarget(linkPath, fx.dir)).toThrow(/symbolic link or junction/)
      expect(existsSync(join(outside.dir, 'keep.txt'))).toBe(true)
    } finally {
      fx.cleanup()
      outside.cleanup()
    }
  })
})
