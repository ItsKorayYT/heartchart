import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { performance } from 'node:perf_hooks'
import { computeFingerprint, saveCachedStep, verifyCachedStep } from './lib/build-cache.mjs'
import { recordBuildStat, resolveBuildNode, ROOT } from './lib/build-env.mjs'

const args = process.argv.slice(2)
const mode = args.find((a) => !a.startsWith('-')) || 'pwa'
if (!['pwa', 'native'].includes(mode)) {
  console.error('Usage: node scripts/build-web.mjs <pwa|native> [--force]')
  process.exit(1)
}

const force = args.includes('--force') || process.env.HEARTCHART_FORCE_BUILD === '1'
const outDir = mode === 'native' ? 'dist-native' : 'dist'
const stepName = `frontend-${mode}`
const started = performance.now()
const nodeInfo = resolveBuildNode()

const { fingerprint, inputFileCount } = computeFingerprint({
  name: stepName,
  mode,
  extra: {
    nodeVersion: nodeInfo.version,
    outDir,
    viteMode: mode === 'native' ? 'native' : 'production',
    releasesUrl: process.env.VITE_RELEASES_URL || '',
  },
  files: [
    'index.html',
    'package.json',
    'package-lock.json',
    'vite.config.ts',
    'svelte.config.js',
    'tsconfig.json',
    'scripts/postbuild.mjs',
    'scripts/build-web.mjs',
  ],
  dirs: mode === 'native' ? ['src', 'public'] : ['src', 'public', 'downloads'],
})

if (!force) {
  const cached = verifyCachedStep(stepName, fingerprint)
  if (cached.hit) {
    const durationMs = Math.round(performance.now() - started)
    recordBuildStat({
      step: `build:${mode === 'native' ? 'native' : 'web'}`,
      cache: 'hit',
      durationMs,
      outputs: Object.keys(cached.record.outputs).length,
    })
    console.log(
      `Frontend ${mode} bundle (${outDir}/) is up to date (${Object.keys(cached.record.outputs).length} outputs verified from ${inputFileCount} inputs in ${durationMs} ms; pass --force to rebuild).`,
    )
    process.exit(0)
  }
}

const viteEntry = join(ROOT, 'node_modules', 'vite', 'bin', 'vite.js')
const viteArgs = mode === 'native' ? [viteEntry, 'build', '--mode', 'native', '--outDir', outDir] : [viteEntry, 'build']

execFileSync(nodeInfo.node, viteArgs, {
  cwd: ROOT,
  stdio: 'inherit',
  shell: false,
})

execFileSync(nodeInfo.node, [join(ROOT, 'scripts', 'postbuild.mjs'), outDir], {
  cwd: ROOT,
  stdio: 'inherit',
  shell: false,
})

const { outputCount } = saveCachedStep(stepName, {
  fingerprint,
  outputDirs: [outDir],
  meta: { mode, outDir, nodeVersion: nodeInfo.version },
})

const durationMs = Math.round(performance.now() - started)
recordBuildStat({ step: `build:${mode === 'native' ? 'native' : 'web'}`, cache: 'miss', durationMs, outputs: outputCount })
console.log(`Built ${outDir}/ (${outputCount} verified outputs) in ${(durationMs / 1000).toFixed(2)}s.`)
