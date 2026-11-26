import { mergeCandles, type Candle } from './market'
import { migrateDrawingKey, parseMarketKey } from './exchanges/identity'
import { providerFor } from './exchanges'
export const prefix = 'heartchart.v1.'
export function retainPreference(key: string) {
  if (key === 'providerCredentials' || key === 'providerNotes' || key === 'markets') return false
  const catalog = /^(?:instruments|stats)\.(.+)$/.exec(key)
  const provider = catalog && providerFor(catalog[1])
  return !catalog || (!!provider && !provider.capabilities.references)
}

export function cleanMarketDataStorage() {
  try {
    for (const key of Object.keys(localStorage))
      if (key.startsWith(prefix) && !retainPreference(key.slice(prefix.length)))
        localStorage.removeItem(key)
  } catch {
    /* Storage may be unavailable in private browsing. */
  }
}

export function preferences() {
  return Object.fromEntries(
    Object.keys(localStorage)
      .filter((k) => k.startsWith(prefix) && retainPreference(k.slice(prefix.length)))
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
function reusableHistory(key: string) {
  const market = parseMarketKey(key.slice(0, key.lastIndexOf('/')))
  return !!providerFor(market?.exchange)?.capabilities.candles
}

export async function cached(key: string): Promise<SavedBars | undefined> {
  if (!reusableHistory(key)) return undefined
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
  if (!bars.length || !reusableHistory(key)) return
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
  download('heartchart-backup.json', {
    format: 'heartchart/1',
    preferences: stored,
    history: Object.fromEntries(
      keys.result.flatMap((k, i) =>
        typeof k === 'string' && reusableHistory(k) ? [[k, values.result[i]]] : [],
      ),
    ),
  })
}
export async function replaceBackup(data: {
  preferences: Record<string, unknown>
  history: Record<string, SavedBars>
}) {
  cleanMarketDataStorage()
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
    for (const [k, v] of Object.entries(data.history))
      if (reusableHistory(k)) st.put(v, k)
    for (const k of Object.keys(before)) localStorage.removeItem(prefix + k)
    for (const [k, v] of Object.entries(data.preferences))
      if (retainPreference(k)) localStorage.setItem(prefix + k, JSON.stringify(v))
    await finished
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
