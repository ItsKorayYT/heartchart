import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import { CACHE_DIR, ROOT } from './build-env.mjs'

export function sha256Buffer(buf) {
  return createHash('sha256').update(buf).digest('hex')
}

export function sha256File(filePath) {
  return sha256Buffer(readFileSync(filePath))
}

export function walkFilesSorted(dir, { ignore = new Set() } = {}) {
  const absDir = resolve(dir)
  const results = []
  if (!existsSync(absDir)) return results

  function visit(current) {
    const entries = readdirSync(current).sort((a, b) => a.localeCompare(b))
    for (const name of entries) {
      if (ignore.has(name)) continue
      const full = join(current, name)
      const st = lstatSync(full)
      if (st.isSymbolicLink()) continue
      if (st.isDirectory()) {
        visit(full)
      } else if (st.isFile()) {
        results.push(full)
      }
    }
  }

  visit(absDir)
  return results
}

/**
 * Computes a deterministic SHA-256 input fingerprint from files, directories, and metadata.
 * Never relies on mtimes alone: every input file's full content SHA-256 is incorporated.
 */
export function computeFingerprint({
  name,
  mode = 'default',
  extra = {},
  files = [],
  dirs = [],
  ignore = new Set(),
  baseRoot = ROOT,
}) {
  const rootDir = resolve(baseRoot)
  const hash = createHash('sha256')
  hash.update(`step:${name}\nmode:${mode}\n`)

  const sortedExtraKeys = Object.keys(extra).sort()
  for (const key of sortedExtraKeys) {
    hash.update(`meta:${key}=${JSON.stringify(extra[key])}\n`)
  }

  const allFiles = new Set()
  for (const file of files) {
    allFiles.add(resolve(rootDir, file))
  }
  for (const dir of dirs) {
    const absDir = resolve(rootDir, dir)
    for (const f of walkFilesSorted(absDir, { ignore })) {
      allFiles.add(f)
    }
  }

  const sortedFiles = [...allFiles].sort((a, b) =>
    relative(rootDir, a).replaceAll('\\', '/').localeCompare(relative(rootDir, b).replaceAll('\\', '/')),
  )

  for (const abs of sortedFiles) {
    const rel = relative(rootDir, abs).replaceAll('\\', '/')
    if (!existsSync(abs)) {
      hash.update(`file:${rel}=MISSING\n`)
      continue
    }
    const st = lstatSync(abs)
    if (!st.isFile()) {
      hash.update(`file:${rel}=NONFILE\n`)
      continue
    }
    hash.update(`file:${rel}=${sha256File(abs)}\n`)
  }

  return {
    fingerprint: hash.digest('hex'),
    inputFileCount: sortedFiles.length,
  }
}

function recordPath(stepName, cacheDir = CACHE_DIR) {
  return join(cacheDir, `${stepName}.json`)
}

/**
 * Verifies both the input fingerprint AND every expected output file's existence & SHA-256.
 * Automatically invalidates on missing, corrupted, modified, or extra output files.
 */
export function verifyCachedStep(stepName, expectedFingerprint, { cacheDir = CACHE_DIR, baseRoot = ROOT } = {}) {
  const rootDir = resolve(baseRoot)
  const file = recordPath(stepName, cacheDir)
  if (!existsSync(file)) return { hit: false, reason: 'cache-miss' }

  let record
  try {
    record = JSON.parse(readFileSync(file, 'utf8'))
  } catch {
    return { hit: false, reason: 'corrupt-cache-record' }
  }

  if (record.fingerprint !== expectedFingerprint) {
    return { hit: false, reason: 'inputs-changed' }
  }

  const outputs = record.outputs || {}
  const outputKeys = Object.keys(outputs)
  if (outputKeys.length === 0) {
    return { hit: false, reason: 'empty-output-manifest' }
  }

  for (const rel of outputKeys) {
    const abs = resolve(rootDir, rel)
    if (!existsSync(abs)) {
      return { hit: false, reason: `missing-output:${rel}` }
    }
    const st = lstatSync(abs)
    if (!st.isFile()) {
      return { hit: false, reason: `invalid-output:${rel}` }
    }
    if (sha256File(abs) !== outputs[rel]) {
      return { hit: false, reason: `modified-output:${rel}` }
    }
  }

  // Ensure tracked output directories contain no stale or extra unrecorded files.
  for (const relDir of record.outputDirs || []) {
    const absDir = resolve(rootDir, relDir)
    if (!existsSync(absDir)) {
      return { hit: false, reason: `missing-dir:${relDir}` }
    }
    const actualFiles = walkFilesSorted(absDir)
      .map((f) => relative(rootDir, f).replaceAll('\\', '/'))
      .sort()
    const prefix = relDir.replaceAll('\\', '/').replace(/\/$/, '') + '/'
    const expectedDirFiles = outputKeys.filter((k) => k.startsWith(prefix)).sort()
    if (actualFiles.length !== expectedDirFiles.length) {
      return { hit: false, reason: `dir-file-count-mismatch:${relDir}` }
    }
    for (let i = 0; i < actualFiles.length; i++) {
      if (actualFiles[i] !== expectedDirFiles[i]) {
        return { hit: false, reason: `dir-contents-mismatch:${relDir}` }
      }
    }
  }

  return { hit: true, record }
}

export function saveCachedStep(
  stepName,
  { fingerprint, outputFiles = [], outputDirs = [], meta = {}, cacheDir = CACHE_DIR, baseRoot = ROOT },
) {
  const rootDir = resolve(baseRoot)
  const outputs = {}
  const normalizedDirs = outputDirs.map((d) => relative(rootDir, resolve(rootDir, d)).replaceAll('\\', '/')).sort()

  for (const file of outputFiles) {
    const abs = resolve(rootDir, file)
    if (!existsSync(abs)) {
      throw new Error(`Cannot cache step "${stepName}": expected output file missing (${file})`)
    }
    const rel = relative(rootDir, abs).replaceAll('\\', '/')
    outputs[rel] = sha256File(abs)
  }

  for (const relDir of normalizedDirs) {
    const absDir = resolve(rootDir, relDir)
    for (const abs of walkFilesSorted(absDir)) {
      const rel = relative(rootDir, abs).replaceAll('\\', '/')
      outputs[rel] = sha256File(abs)
    }
  }

  mkdirSync(cacheDir, { recursive: true })
  const payload = JSON.stringify(
    {
      schemaVersion: 1,
      step: stepName,
      fingerprint,
      savedAt: new Date().toISOString(),
      outputDirs: normalizedDirs,
      outputs,
      meta,
    },
    null,
    2,
  ) + '\n'

  const target = recordPath(stepName, cacheDir)
  const tmp = `${target}.${process.pid}.tmp`
  writeFileSync(tmp, payload, 'utf8')
  renameSync(tmp, target)
  return { outputCount: Object.keys(outputs).length }
}

/**
 * Writes content only if target does not exist or its bytes differ, avoiding unnecessary SSD writes
 * and mtime churn.
 */
export function writeFileIfChanged(filePath, content) {
  const buf = Buffer.isBuffer(content) ? content : Buffer.from(content, 'utf8')
  if (existsSync(filePath)) {
    const current = readFileSync(filePath)
    if (current.length === buf.length && current.equals(buf)) {
      return false
    }
  }
  mkdirSync(dirname(filePath), { recursive: true })
  writeFileSync(filePath, buf)
  return true
}

/**
 * Copies src to dest only if dest does not exist or its bytes differ from src.
 */
export function copyFileIfChanged(src, dest) {
  const srcBuf = readFileSync(src)
  if (existsSync(dest)) {
    const destBuf = readFileSync(dest)
    if (destBuf.length === srcBuf.length && destBuf.equals(srcBuf)) {
      return false
    }
  }
  mkdirSync(dirname(dest), { recursive: true })
  copyFileSync(src, dest)
  return true
}
