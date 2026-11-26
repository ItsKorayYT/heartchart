import { mergeCandles, type Candle } from './market'
import { migrateDrawingKey, parseMarketKey } from './exchanges/identity'
import { exportScreenshots, replaceScreenshots } from './journal/screenshots'
export const prefix = 'heartchart.v1.'
export function preferences() {
  return Object.fromEntries(
    Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix))
      .map((k) => [
        k.slice(prefix.length),
        JSON.parse(localStorage.getItem(k)!),
      ]),
  )
}
export function download(name: string, value: unknown) {
  const url = URL.createObjectURL(
    new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }),
  )
  const a = document.createElement('a')
  a.href = url
  a.download = name
  a.click()
  setTimeout(() => URL.revokeObjectURL(url), 3000)
}
export function read<T>(key: string, fallback: T): T {
  try {
    return JSON.parse(localStorage.getItem(prefix + key) ?? 'null') ?? fallback
  } catch {
    return fallback
  }
}
export function save(key: string, value: unknown) {
  try {
    localStorage.setItem(prefix + key, JSON.stringify(value))
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
}
let db: Promise<IDBDatabase> | undefined
function database() {
  return (db ??= new Promise((resolve, reject) => {
    const req = indexedDB.open('heartchart-market-history', 1)
    req.onupgradeneeded = () => req.result.createObjectStore('history')
    req.onsuccess = () => resolve(req.result)
    req.onerror = () => reject(req.error)
  }))
}
export interface SavedBars {
  bars: Candle[]
  savedAt: number
}
/** Cache keys before multi-exchange used the bare symbol (`BTC/1h`). */
function legacyCacheKey(key: string): string | undefined {
  const slash = key.lastIndexOf('/')
  if (slash < 0) return undefined
  const market = parseMarketKey(key.slice(0, slash))
  if (!market || market.exchange !== 'hyperliquid' || market.type !== 'perp')
    return undefined
  return market.symbol + key.slice(slash)
}
export async function cached(key: string): Promise<SavedBars | undefined> {
  try {
    const d = await database()
    const readKey = (name: string) =>
      new Promise<SavedBars | undefined>((resolve, reject) => {
        const request = d.transaction('history').objectStore('history').get(name)
        request.onsuccess = () => resolve(request.result)
        request.onerror = () => reject(request.error)
      })
    const found = await readKey(key)
    if (found) return found
    const legacy = legacyCacheKey(key)
    if (!legacy) return undefined
    const old = await readKey(legacy)
    if (old) {
      // Adopt the old cache under the new identity without discarding it.
      await remember(key, old.bars, old.savedAt)
    }
    return old
  } catch {
    return undefined
  }
}

/** Copies pre-multi-exchange drawing blobs to their market-scoped keys. */
export function migrateDrawingStorage() {
  try {
    const marker = prefix + 'storageMigration'
    if (Number(localStorage.getItem(marker)) >= 2) return
    const copies: [string, string][] = []
    for (const key of Object.keys(localStorage)) {
      if (!key.startsWith(prefix) || !key.includes('drawings.')) continue
      const suffix = key.slice(prefix.length)
      const migrated = migrateDrawingKey(suffix)
      if (migrated !== suffix) copies.push([key, prefix + migrated])
    }
    for (const [from, to] of copies)
      if (!localStorage.getItem(to)) localStorage.setItem(to, localStorage.getItem(from)!)
    localStorage.setItem(marker, '2')
  } catch {
    /* Private browsing may reject storage writes. */
  }
}
export async function remember(
  key: string,
  bars: Candle[],
  receivedAt = Date.now(),
) {
  if (!bars.length) return
  try {
    const d = await database()
    const store = d.transaction('history', 'readwrite').objectStore('history')
    const req = store.get(key)
    req.onsuccess = () =>
      store.put(
        {
          bars: mergeCandles(req.result?.bars ?? [], bars).slice(-5000),
          savedAt: Math.max(req.result?.savedAt ?? 0, receivedAt),
        },
        key,
      )
  } catch {
    /* Reading real-time data also works when storage is disabled. */
  }
}
export async function exportBackup() {
  const d = await database()
  const tx = d.transaction('history')
  const st = tx.objectStore('history')
  const keys = st.getAllKeys(),
    values = st.getAll()
  await new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onerror = () => reject(tx.error)
  })
  const stored = preferences()
  // Never export provider credentials, even locally-scoped ones: a backup file
  // is easy to share and localStorage is not secret storage.
  delete stored.providerCredentials
  // Trading journal screenshots live in IndexedDB next to the market history.
  // They are optional: a browser without IndexedDB simply omits them.
  let screenshots: Record<string, string> = {}
  try {
    screenshots = await exportScreenshots()
  } catch {
    screenshots = {}
  }
  download('heartchart-backup.json', {
    format: 'heartchart/1',
    preferences: stored,
    history: Object.fromEntries(
      keys.result.map((k, i) => [String(k), values.result[i]]),
    ),
    screenshots,
  })
}
export async function replaceBackup(data: {
  preferences: Record<string, unknown>
  history: Record<string, SavedBars>
  screenshots?: Record<string, string>
}) {
  const before = preferences(),
    d = await database(),
    tx = d.transaction('history', 'readwrite'),
    st = tx.objectStore('history')
  const finished = new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve()
    tx.onabort = tx.onerror = () =>
      reject(tx.error ?? Error('Backup could not be restored'))
  })
  try {
    st.clear()
    for (const [k, v] of Object.entries(data.history)) st.put(v, k)
    // Provider credentials are intentionally not part of backups; keep any
    // credentials the user already configured in this browser.
    const preserved = localStorage.getItem(prefix + 'providerCredentials')
    for (const k of Object.keys(before))
      if (k !== 'providerCredentials') localStorage.removeItem(prefix + k)
    for (const [k, v] of Object.entries(data.preferences))
      if (k !== 'providerCredentials')
        localStorage.setItem(prefix + k, JSON.stringify(v))
    if (preserved && !localStorage.getItem(prefix + 'providerCredentials'))
      localStorage.setItem(prefix + 'providerCredentials', preserved)
    await finished
    try {
      // Screenshots are a convenience: never fail a restore because of them.
      await replaceScreenshots(data.screenshots ?? {})
    } catch {
      /* IndexedDB unavailable or out of quota. */
    }
  } catch (e) {
    try {
      tx.abort()
    } catch {}
    await finished.catch(() => {})
    for (const k of Object.keys(data.preferences))
      localStorage.removeItem(prefix + k)
    for (const [k, v] of Object.entries(before))
      localStorage.setItem(prefix + k, JSON.stringify(v))
    throw e
  }
}
