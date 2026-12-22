import { execFileSync } from 'node:child_process'
import { createHash, createPublicKey, verify } from 'node:crypto'
import { readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

const cli = fileURLToPath(new URL('../node_modules/@tauri-apps/cli/tauri.js', import.meta.url))
const certificate = 'e09157af96179ec3bb37bebf2ae41e6eeb294610c4bcc2182c822a92e44a661f'
const platforms = {
  'windows:x64:installer': ['windows-x86_64', 'x64-setup.exe'],
  'windows:x64:standalone': ['standalone', 'x64_standalone.exe'],
  'linux:x64:appimage': ['linux-x86_64', 'amd64.AppImage'],
  'linux:arm64:appimage': ['linux-aarch64', 'aarch64.AppImage'],
  'android:arm64+x64:apk': ['android-universal', 'android_universal.apk'],
}

function validateApk(path, version) {
  const tools = join(process.env.ANDROID_HOME, 'build-tools', '36.0.0')
  const info = execFileSync(join(tools, process.platform === 'win32' ? 'aapt.exe' : 'aapt'),
    ['dump', 'badging', path], { encoding: 'utf8' })
  const signer = execFileSync('java', ['-jar', join(tools, 'lib', 'apksigner.jar'), 'verify', '--print-certs', path],
    { encoding: 'utf8' })
  const [major, minor, patch] = version.split('.').map(Number)
  const code = major * 1_000_000 + minor * 1000 + patch
  if (!info.includes("package: name='app.heartchart.terminal'") || !info.includes("versionName='" + version + "'") ||
      !info.includes("versionCode='" + code + "'") || info.includes('application-debuggable') ||
      !info.includes("'arm64-v8a'") || !info.includes("'x86_64'") ||
      !signer.includes('Signer #1 certificate SHA-256 digest: ' + certificate) || signer.includes('Signer #2')) {
    throw Error('Expected the production-signed Heartchart universal APK for ' + version)
  }
}

// Fail staging on a wrong key, stale signature or mismatched trusted comment.
// Tauri CLI emits prehashed Minisign signatures (ED), verified again in Rust.
export async function sign(path, version, pubkey) {
  execFileSync(process.execPath, [cli, 'signer', 'sign', '--app-version', version, path], { stdio: 'ignore' })
  const signature = (await readFile(path + '.sig', 'utf8')).trim()
  await verifySignature(path, version, pubkey, signature)
  return signature
}

export async function verifySignature(path, version, pubkey, signature) {
  const lines = encoded => Buffer.from(encoded, 'base64').toString('utf8').split(/\r?\n/)
  const [, encoded, comment, global] = lines(signature)
  const packet = Buffer.from(encoded, 'base64')
  const pub = Buffer.from(lines(pubkey)[1], 'base64')
  const key = createPublicKey({ format: 'der', type: 'spki',
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), pub.subarray(10)]) })
  const trusted = comment.slice('trusted comment: '.length)
  const digest = createHash('blake2b512').update(await readFile(path)).digest()
  if (packet.toString('ascii', 0, 2) !== 'ED' || !packet.subarray(2, 10).equals(pub.subarray(2, 10)) ||
      !trusted.split('\t').includes('version:' + version) ||
      !verify(null, digest, key, packet.subarray(10)) ||
      !verify(null, Buffer.concat([packet.subarray(10), Buffer.from(trusted)]), key, Buffer.from(global, 'base64')))
    throw Error('The updater signature did not verify against the embedded public key.')
}

export async function stageUpdates(output, version, artifacts, notesFile) {
  const { identifier, plugins } = JSON.parse(await readFile(new URL('../src-tauri/tauri.conf.json', import.meta.url)))
  const notes = (await readFile(notesFile, 'utf8')).trim()
  if (!/^\d+\.\d+\.\d+$/.test(version) || !notes || Buffer.byteLength(notes) > 32768)
    throw Error('Expected stable version and nonempty UTF-8 notes up to 32 KiB.')
  const base = { identifier, version, notes, pub_date: new Date().toISOString() }
  const desktop = {}, android = {}, signed = new Set()
  for (const artifact of artifacts) {
    const entry = platforms[[artifact.platform, artifact.arch, artifact.kind].join(':')]
    if (!entry) throw Error('Unsupported signed artifact ' + artifact.file)
    const [target, suffix] = entry
    const name = 'Heartchart_' + version + '_' + suffix
    const path = join(output, 'packages', name)
    if (artifact.file !== name || artifact.bytes > 512 * 1024 * 1024) throw Error('Expected ' + name)
    if (artifact.platform === 'android') validateApk(path, version)
    else {
      const header = (await readFile(path)).subarray(0, 20)
      if (artifact.platform === 'windows' ? header.toString('ascii', 0, 2) !== 'MZ' :
        header.toString('hex', 0, 4) !== '7f454c46' || header.toString('hex', 8, 11) !== '414902' ||
        header.readUInt16LE(18) !== (artifact.arch === 'arm64' ? 183 : 62)) throw Error('Wrong installer format or architecture')
    }
    const signature = await sign(path, version, plugins.updater.pubkey)
    signed.add(target)
    if (target === 'standalone') continue
    const feed = artifact.platform === 'android' ? android : desktop
    feed[target] = { url: 'https://github.com/ItsKorayYT/heartchart/releases/download/v' + version + '/' + name,
      signature, bytes: artifact.bytes, sha256: artifact.sha256 }
  }
  for (const target of ['windows-x86_64', 'standalone', 'linux-x86_64', 'android-universal'])
    if (!signed.has(target)) throw Error('Missing production package for ' + target)
  for (const [file, entries] of [['latest.json', desktop], ['android.json', android]]) {
    const path = join(output, file)
    await writeFile(path, JSON.stringify({ ...base, platforms: entries }, null, 2) + '\n')
    await sign(path, version, plugins.updater.pubkey)
  }
}
