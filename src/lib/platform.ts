import { invoke, isTauri } from '@tauri-apps/api/core'
export const nativeApp = isTauri()
export const nativeMobile = nativeApp && (
  /Android|iPhone|iPad|iPod/.test(navigator.userAgent)
  || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)
)
export const nativeDesktop = nativeApp && !nativeMobile

export async function saveFile(name: string, blob: Blob): Promise<boolean> {
  if (nativeApp) {
    if (blob.size > 64 * 1024 * 1024) throw Error('This export exceeds the 64 MiB file limit.')
    // Android's WebView IPC transports JSON rather than binary request bodies.
    const payload = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader()
      reader.onload = () => resolve(String(reader.result).split(',', 2)[1])
      reader.onerror = () => reject(reader.error)
      reader.readAsDataURL(blob)
    })
    return invoke('save_export', {
      name: name.replace(/[^a-z0-9 ._-]/gi, '_'),
      payload,
    })
  }
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
  return true
}

export async function copyText(text: string) {
  if (nativeApp) {
    const { writeText } = await import('@tauri-apps/plugin-clipboard-manager')
    await writeText(text)
  } else {
    await navigator.clipboard.writeText(text)
  }
}

export const showNativeAbout = () => invoke('about')
export const openNativeLink = (url: string) => invoke('open_external', { url })

const NATIVE_PUBLIC_MARKET_ENDPOINTS: ReadonlyArray<[string, readonly string[]]> = [
  ['futures.kraken.com', ['/derivatives/api/v3/', '/api/charts/v1/']],
  ['api.mexc.com', ['/api/v3/']],
  ['contract.mexc.com', ['/api/v1/contract/']],
  ['api.kucoin.com', ['/api/v1/', '/api/ua/v2/market/']],
  ['api-futures.kucoin.com', ['/api/v1/']],
  ['www.deribit.com', ['/api/v2/public/']],
  ['api-pub.bitfinex.com', ['/v2/']],
  ['eodhd.com', ['/api/']],
]

export interface NativeHttpResponse {
  status: number
  retryAfter: string | null
  body: string
}

/**
 * Decodes a percent-encoded path once so the allowlist sees what the remote
 * server would route on. Returns undefined when the encoding is malformed.
 */
function decodePercentPath(path: string): string | undefined {
  if (!path.includes('%')) return path
  try {
    return decodeURIComponent(path)
  } catch {
    return undefined
  }
}

/** True when `url` matches the strictly scoped read-only native market-data allowlist. */
export function isNativePublicMarketUrl(raw: string): boolean {
  if (raw.length === 0 || raw.length > 2048) return false
  try {
    const parsed = new URL(raw)
    if (parsed.protocol !== 'https:' || parsed.username || parsed.password || parsed.port) return false
    if (raw.includes('#')) return false
    const host = parsed.hostname.toLowerCase()
    const path = parsed.pathname
    if (path.includes('\\')) return false
    // Reject any path that still decodes to a percent escape (double encoding).
    const decoded = decodePercentPath(path)
    if (decoded === undefined || decoded.includes('%') || decoded.includes('..')) return false
    if (decoded.includes('\\') || decoded.includes('\0')) return false
    const entry = NATIVE_PUBLIC_MARKET_ENDPOINTS.find(([allowed]) => allowed === host)
    return !!entry && entry[1].some((prefix) => decoded.startsWith(prefix))
  } catch {
    return false
  }
}

let nativeHttpOverride: boolean | undefined

/** Test hook to override native HTTP detection in unit tests. */
export function setNativeHttpOverrideForTests(value: boolean | undefined) {
  nativeHttpOverride = value
}

export function isNativeHttpAvailable(): boolean {
  return nativeHttpOverride ?? nativeApp
}

export function canNativeFetch(url: string): boolean {
  return isNativeHttpAvailable() && isNativePublicMarketUrl(url)
}

export function nativePublicMarketFetch(
  url: string,
  timeoutMs = 15000,
): Promise<NativeHttpResponse> {
  return invoke<NativeHttpResponse>('fetch_public_market_data', {
    url,
    timeoutMs,
  })
}

export async function nativeNotificationPermission(request = false): Promise<NotificationPermission> {
  const { isPermissionGranted, requestPermission } = await import('@tauri-apps/plugin-notification')
  if (await isPermissionGranted()) return 'granted'
  return request ? requestPermission() : 'default'
}

export async function sendNativeNotification(title: string, body: string) {
  const { sendNotification } = await import('@tauri-apps/plugin-notification')
  // The Rust notification plugin accepts no global config. Android resolves
  // the small icon by drawable name on each notification.
  const icon = /Android/.test(navigator.userAgent) ? 'ic_stat_heartchart' : undefined
  sendNotification({ title, body, icon })
}
