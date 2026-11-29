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
const releases = import.meta.env.VITE_RELEASES_URL as string | undefined
function packageUrl(file: string) {
  const base = releases ? `${releases}/download/v${version}` : './packages'
  return `${base}/${encodeURIComponent(file)}`
}
if (releases) {
  const brand = document.querySelector<HTMLAnchorElement>('.brand')!
  brand.href = './'
  brand.setAttribute('aria-label', 'Heartchart downloads')
  const headerLink = document.querySelector<HTMLAnchorElement>('.web-link')!
  headerLink.href = releases
  headerLink.textContent = 'GitHub releases'
  const recommended = byId('recommended') as HTMLAnchorElement
  recommended.href = '#platforms'
  recommended.textContent = 'Browse downloads'
  document.querySelector('.secondary')?.remove()
}
function size(bytes: number) {
  return bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(1)} MiB` : `${Math.ceil(bytes / 1024)} KiB`
}
function icon(name: Platform | 'download' | 'package') {
  const ns = 'http://www.w3.org/2000/svg'
  const svg = document.createElementNS(ns, 'svg')
  const use = document.createElementNS(ns, 'use')
  use.setAttribute('href', `#icon-${name}`)
  svg.setAttribute('class', 'icon')
  svg.setAttribute('aria-hidden', 'true')
  svg.append(use)
  return svg
}

function packageRow(item: Artifact) {
  const row = document.createElement('div')
  row.className = 'package'
  const info = document.createElement('div')
  info.append(element('h4', packageNames[item.kind]), element('p', `${item.arch} · ${size(item.bytes)} · ${item.signing}`))
  const checksum = document.createElement('details')
  checksum.append(element('summary', 'SHA-256'), element('code', item.sha256))
  info.append(checksum)
  const link = element('a', 'Download')
  link.className = 'download'
  link.prepend(icon('download'))
  link.href = packageUrl(item.file)
  link.download = item.file
  link.setAttribute('aria-label', `Download ${platforms[item.platform]} ${packageNames[item.kind]} for ${item.arch}`)
  row.append(info, link)
  return row
}

function render(artifacts: Artifact[]) {
  const nav = byId('platform-nav')
  const packages = byId('packages')
  const initial = detected ?? artifacts[0]?.platform ?? 'windows'
  const links = new Map<Platform, HTMLAnchorElement>()
  for (const id of Object.keys(platforms) as Platform[]) {
    const link = element('a', platforms[id])
    link.href = `#${id}`
    link.prepend(icon(id))
    links.set(id, link)
    nav.append(link)
  }

  function showPlatform(id: Platform) {
    const available = artifacts.filter((item) => item.platform === id)
    for (const [platform, link] of links) {
      if (id === platform) link.setAttribute('aria-current', 'true')
      else link.removeAttribute('aria-current')
    }
    const section = document.createElement('section')
    section.id = id
    const header = document.createElement('div')
    header.className = 'panel-heading'
    header.append(element('h3', platforms[id]), element('span', `v${version}`))
    section.append(header, ...available.map(packageRow))
    if (!available.length) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      const web = element('a', 'Open web app')
      web.href = releases ?? '/'
      if (releases) web.textContent = 'View GitHub releases'
      empty.append(icon('package'), element('p', 'No package available yet.'), web)
      section.append(empty)
    }
    packages.replaceChildren(section)
  }

  function platformFromHash() {
    const hash = location.hash.slice(1) as Platform
    return links.has(hash) ? hash : undefined
  }
  const requested = platformFromHash()
  showPlatform(requested ?? initial)
  if (requested) byId('platforms').scrollIntoView()
  window.addEventListener('hashchange', () => {
    const selected = platformFromHash()
    if (selected) showPlatform(selected)
  })

  const installable = { windows: 'installer', macos: 'dmg', linux: 'appimage', android: 'apk', ios: undefined }
  const candidates = detected ? artifacts.filter((item) => item.platform === detected && item.kind === installable[detected]) : []
  const recommended = candidates.find((item) => item.arch === 'universal') ?? (candidates.length === 1 ? candidates[0] : undefined)
  const button = byId('recommended') as HTMLAnchorElement
  if (recommended) {
    button.textContent = `Download for ${platforms[recommended.platform]}`
    button.prepend(icon('download'))
    button.href = packageUrl(recommended.file)
    button.download = recommended.file
    byId('recommendation-note').textContent = `${recommended.arch} · ${size(recommended.bytes)} · ${recommended.signing}`
  } else if (candidates.length) {
    button.textContent = `Choose a ${platforms[candidates[0].platform]} build`
    button.href = `#${candidates[0].platform}`
  }
}

for (const label of document.querySelectorAll('[data-version]')) label.textContent = version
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
