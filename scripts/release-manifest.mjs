import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'
import { copyFile, mkdir, readFile, rename, stat, writeFile } from 'node:fs/promises'
import { basename, join, resolve } from 'node:path'
import { parseArgs } from 'node:util'

const { values } = parseArgs({
  options: {
    output: { type: 'string', default: 'release-artifacts/downloads' },
    artifact: { type: 'string', multiple: true, default: [] },
  },
})
const { version } = JSON.parse(await readFile(new URL('../package.json', import.meta.url), 'utf8'))
const packages = {
  windows: { installer: '.exe', standalone: '.exe' },
  macos: { dmg: '.dmg' },
  linux: { appimage: '.appimage', deb: '.deb' },
  android: { apk: '.apk', aab: '.aab' },
}
const output = resolve(values.output)
const artifacts = []
const filenames = new Set()

for (const option of values.artifact) {
  const separator = option.indexOf('=')
  const [platform, arch, kind, signing, extra] = option.slice(0, separator).split(':')
  const source = option.slice(separator + 1)
  const suffix = Object.hasOwn(packages, platform) && Object.hasOwn(packages[platform], kind)
    ? packages[platform][kind] : undefined
  if (separator < 1 || extra || !suffix || !arch || !/^[a-z0-9_+ -]{1,40}$/i.test(arch)
    || !signing || !/^[a-z0-9 ._-]{1,40}$/i.test(signing) || !source.toLowerCase().endsWith(suffix)) {
    throw Error('Use --artifact platform:architecture:package:signing=path.')
  }
  const file = basename(source).replace(/[^a-z0-9._-]/gi, '-')
  if (!/^[a-z0-9][a-z0-9._-]{0,180}$/i.test(file) || filenames.has(file.toLowerCase())) {
    throw Error(`Invalid or duplicate package filename: ${file}`)
  }
  filenames.add(file.toLowerCase())
  const destination = join(output, 'packages', file)
  if (resolve(source) !== destination) {
    await mkdir(join(output, 'packages'), { recursive: true })
    await copyFile(source, destination)
  }
  const info = await stat(destination)
  if (!info.isFile() || info.size === 0) throw Error(`Empty or invalid artifact: ${file}`)
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(destination)) hash.update(chunk)
  artifacts.push({ platform, arch, kind, signing, file, bytes: info.size, sha256: hash.digest('hex') })
}

await mkdir(output, { recursive: true })
await writeFile(join(output, 'SHA256SUMS.txt'), artifacts.map(({ file, sha256 }) => `${sha256}  packages/${file}\n`).join(''))
const temporary = join(output, `manifest.${process.pid}.tmp`)
await writeFile(temporary, JSON.stringify({ version, artifacts }, null, 2) + '\n')
await rename(temporary, join(output, 'manifest.json'))
