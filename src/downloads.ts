import './downloads.css'
import packageInfo from '../package.json' with { type: 'json' }
import notes from '../docs/native-release-notes.json' with { type: 'json' }

const { version } = packageInfo

const platforms = {
  windows: 'Windows', macos: 'macOS', linux: 'Linux', android: 'Android', ios: 'iOS & iPadOS',
}
type Platform = keyof typeof platforms
type PackageKind = 'installer' | 'standalone' | 'dmg' | 'appimage' | 'deb' | 'apk' | 'aab'
type Artifact = {
  platform: Platform
  arch: string
  kind: PackageKind
  signing: string
  file: string
  bytes: number
  sha256: string
}
const packageNames: Record<PackageKind, string> = {
  installer: 'Setup executable', standalone: 'Standalone executable', dmg: 'Disk image',
  appimage: 'AppImage', deb: 'Debian package', apk: 'APK', aab: 'App Bundle',
}
const userAgent = navigator.userAgent
const detected: Platform | undefined =
  /Android/i.test(userAgent) ? 'android' :
  /iPhone|iPod|iPad/i.test(userAgent) || (/Macintosh/.test(userAgent) && navigator.maxTouchPoints > 1) ? 'ios' :
  /Windows/i.test(userAgent) ? 'windows' :
  /Macintosh/i.test(userAgent) ? 'macos' :
  /Linux/i.test(userAgent) ? 'linux' : undefined

const byId = (id: string) => document.getElementById(id)!
function element<K extends keyof HTMLElementTagNameMap>(tag: K, text: string) {
  const node = document.createElement(tag)
  node.textContent = text
  return node
}
function isArtifact(value: unknown): value is Artifact {
  if (!value || typeof value !== 'object') return false
  const item = value as Artifact
  return Object.hasOwn(platforms, item.platform) && Object.hasOwn(packageNames, item.kind)
    && typeof item.arch === 'string' && /^[a-z0-9_+ -]{1,40}$/i.test(item.arch)
    && typeof item.signing === 'string' && /^[a-z0-9 ._-]{1,40}$/i.test(item.signing)
    && typeof item.file === 'string' && /^[a-z0-9][a-z0-9._-]{0,180}$/i.test(item.file)
    && /^[a-f0-9]{64}$/.test(item.sha256) && Number.isSafeInteger(item.bytes) && item.bytes > 0
}
function packageUrl(file: string) { return `./packages/${encodeURIComponent(file)}` }
function size(bytes: number) {
  return bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`
}
function render(artifacts: Artifact[]) {
  const nav = byId('platform-nav')
  const packages = byId('packages')
  for (const [id, name] of Object.entries(platforms)) {
    const link = element('a', name)
    link.href = `#${id}`
    nav.append(link)
    const section = document.createElement('section')
    section.id = id
    section.append(element('h3', name))
    const available = artifacts.filter((item) => item.platform === id)
    if (!available.length) section.append(element('p', 'No package available yet.'))
    for (const item of available) {
      const row = document.createElement('div')
      row.className = 'package'
      const download = element('a', `Download ${packageNames[item.kind]}`)
      download.href = packageUrl(item.file)
      download.download = item.file
      const checksum = document.createElement('details')
      checksum.append(element('summary', 'SHA-256'), element('code', item.sha256))
      row.append(download, element('p', `${item.arch} · ${size(item.bytes)} · ${item.signing}`), checksum)
      section.append(row)
    }
    packages.append(section)
  }
  const installable = { windows: 'installer', macos: 'dmg', linux: 'appimage', android: 'apk', ios: undefined }
  const candidates = detected ? artifacts.filter((item) => item.platform === detected && item.kind === installable[detected]) : []
  const recommended = candidates.find((item) => item.arch === 'universal') ?? (candidates.length === 1 ? candidates[0] : undefined)
  const button = byId('recommended') as HTMLAnchorElement
  if (recommended) {
    button.textContent = `Download for ${platforms[recommended.platform]}`
    button.href = packageUrl(recommended.file)
    button.download = recommended.file
    byId('recommendation-note').textContent = `${recommended.arch} · ${size(recommended.bytes)} · ${recommended.signing}`
  } else {
    byId('recommendation-note').textContent = candidates.length
      ? 'Choose the package that matches your processor below.'
      : 'Use the web app or check package availability below.'
  }
}

byId('version').textContent = version
for (const note of notes) byId('release-notes').append(element('li', note))
void (async () => {
  try {
    const response = await fetch('./manifest.json', { cache: 'no-store' })
    if (!response.ok) throw Error('No manifest')
    const manifest = await response.json()
    render(manifest.version === version && Array.isArray(manifest.artifacts)
      ? manifest.artifacts.filter(isArtifact) : [])
  } catch {
    render([])
  }
})()
