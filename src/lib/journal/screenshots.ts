/**
 * IndexedDB blob store for journal screenshots.
 *
 * Screenshots are kept out of localStorage: data URLs are large, and a single
 * browser profile can hit the 5 MB localStorage budget with a handful of images.
 * The store uses out-of-line keys (`JournalTrade.screenshotKey`), so a journal
 * entry only stores the key and the blobs can be exported/restored separately.
 *
 * Storage settings: database `heartchart-trading`, version 1, object store
 * `screenshots` with no key path (the screenshot key is supplied by the caller).
 *
 * Size guard: a data URL whose decoded payload exceeds `maxScreenshotBytes`
 * (2 MB) is rejected with a clear `Error`. Screenshots are stored exactly as
 * supplied — this module deliberately does not downscale or re-encode images, so
 * the caller owns the pixel budget.
 *
 * Private-browsing / SSR safety: every function returns a graceful empty result
 * (`undefined`, `false`, `[]` or `{}`) when IndexedDB is unavailable instead of
 * throwing. The only intentional throws are caller mistakes: an empty key, a
 * non-data-URL payload, or an oversized screenshot.
 */
export const journalDatabaseName = 'heartchart-trading'
export const screenshotStoreName = 'screenshots'
export const journalDatabaseVersion = 1
/** Hard per-screenshot limit, measured on the decoded payload. */
export const maxScreenshotBytes = 2 * 1024 * 1024

let databasePromise: Promise<IDBDatabase> | undefined

function indexedDbAvailable() {
  try {
    return typeof indexedDB !== 'undefined' && indexedDB !== null
  } catch {
    return false
  }
}

/**
 * Approximate decoded size of a data URL, in bytes.
 *
 * Base64 payloads are measured as `length * 3 / 4` minus padding; other
 * payloads are measured by their raw text length (percent-encoding is not
 * decoded, which is a conservative upper bound). Invalid input measures 0.
 */
export function dataUrlBytes(dataUrl: string): number {
  if (typeof dataUrl !== 'string') return 0
  const comma = dataUrl.indexOf(',')
  if (comma <= 0) return 0
  const meta = dataUrl.slice(0, comma)
  const payload = dataUrl.slice(comma + 1)
  if (/;base64/i.test(meta)) {
    const padding = payload.endsWith('==') ? 2 : payload.endsWith('=') ? 1 : 0
    return Math.max(0, Math.floor((payload.length * 3) / 4) - padding)
  }
  return payload.length
}

/** True when the data URL fits the 2 MB screenshot budget. */
export function isDataUrlWithinLimit(dataUrl: string): boolean {
  return dataUrlBytes(dataUrl) <= maxScreenshotBytes
}

function validateScreenshot(key: unknown, dataUrl: unknown) {
  if (typeof key !== 'string' || key.trim() === '')
    throw new Error('A screenshot needs a non-empty key.')
  if (typeof dataUrl !== 'string' || !dataUrl.startsWith('data:'))
    throw new Error('A screenshot must be a data URL.')
  if (!isDataUrlWithinLimit(dataUrl))
    throw new Error(
      'Screenshot is larger than the ' +
        maxScreenshotBytes / (1024 * 1024) +
        ' MB journal limit.',
    )
}

function database(): Promise<IDBDatabase> {
  if (databasePromise) return databasePromise
  databasePromise = new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open(journalDatabaseName, journalDatabaseVersion)
    request.onupgradeneeded = () => {
      const db = request.result
      if (!db.objectStoreNames.contains(screenshotStoreName))
        db.createObjectStore(screenshotStoreName)
    }
    request.onsuccess = () => resolve(request.result)
    request.onerror = () =>
      reject(request.error ?? new Error('Journal screenshot storage could not be opened.'))
    request.onblocked = () =>
      reject(new Error('Journal screenshot storage is blocked by another browser tab.'))
  }).catch((error) => {
    databasePromise = undefined
    throw error
  })
  return databasePromise
}

function requestResult<T>(request: IDBRequest<T>): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    request.onsuccess = () => resolve(request.result)
    request.onerror = () => reject(request.error ?? new Error('Screenshot storage read failed.'))
  })
}

function transactionDone(transaction: IDBTransaction): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    transaction.oncomplete = () => resolve()
    transaction.onabort = () =>
      reject(transaction.error ?? new Error('Screenshot storage transaction was aborted.'))
    transaction.onerror = () =>
      reject(transaction.error ?? new Error('Screenshot storage transaction failed.'))
  })
}

/** Stores one screenshot. Returns false when storage is unavailable. */
export async function putScreenshot(key: string, dataUrl: string): Promise<boolean> {
  validateScreenshot(key, dataUrl)
  if (!indexedDbAvailable()) return false
  try {
    const db = await database()
    const transaction = db.transaction(screenshotStoreName, 'readwrite')
    transaction.objectStore(screenshotStoreName).put(dataUrl, key)
    await transactionDone(transaction)
    return true
  } catch {
    return false
  }
}

/** Reads one screenshot, or undefined when missing/unavailable. */
export async function getScreenshot(key: string): Promise<string | undefined> {
  if (typeof key !== 'string' || key === '' || !indexedDbAvailable()) return undefined
  try {
    const db = await database()
    const transaction = db.transaction(screenshotStoreName, 'readonly')
    const value = await requestResult(
      transaction.objectStore(screenshotStoreName).get(key),
    )
    return typeof value === 'string' ? value : undefined
  } catch {
    return undefined
  }
}

/** Deletes one screenshot. Returns false when missing/unavailable. */
export async function deleteScreenshot(key: string): Promise<boolean> {
  if (typeof key !== 'string' || key === '' || !indexedDbAvailable()) return false
  try {
    const db = await database()
    const transaction = db.transaction(screenshotStoreName, 'readwrite')
    transaction.objectStore(screenshotStoreName).delete(key)
    await transactionDone(transaction)
    return true
  } catch {
    return false
  }
}

/** All stored screenshot keys, sorted for deterministic UI ordering. */
export async function listScreenshotKeys(): Promise<string[]> {
  if (!indexedDbAvailable()) return []
  try {
    const db = await database()
    const transaction = db.transaction(screenshotStoreName, 'readonly')
    const keys = await requestResult(transaction.objectStore(screenshotStoreName).getAllKeys())
    return keys.map((key) => String(key)).sort()
  } catch {
    return []
  }
}

/**
 * Replaces the whole store from a backup payload (clear + write).
 *
 * Every screenshot is validated before the store is touched, so a corrupt or
 * oversized backup cannot leave the store half-written. Returns false when
 * storage is unavailable; throws only for invalid records.
 */
export async function replaceScreenshots(record: Record<string, string>): Promise<boolean> {
  const entries = Object.entries(record ?? {})
  for (const [key, dataUrl] of entries) validateScreenshot(key, dataUrl)
  if (!indexedDbAvailable()) return false
  try {
    const db = await database()
    const transaction = db.transaction(screenshotStoreName, 'readwrite')
    const store = transaction.objectStore(screenshotStoreName)
    store.clear()
    for (const [key, dataUrl] of entries) store.put(dataUrl, key)
    await transactionDone(transaction)
    return true
  } catch {
    return false
  }
}

/** Exports every screenshot as a `{ key: dataUrl }` record for backups. */
export async function exportScreenshots(): Promise<Record<string, string>> {
  if (!indexedDbAvailable()) return {}
  try {
    const db = await database()
    const transaction = db.transaction(screenshotStoreName, 'readonly')
    const store = transaction.objectStore(screenshotStoreName)
    const keysRequest = store.getAllKeys()
    const valuesRequest = store.getAll()
    const done = transactionDone(transaction)
    const keys = await requestResult(keysRequest)
    const values = await requestResult(valuesRequest)
    await done
    const record: Record<string, string> = {}
    keys.forEach((key, index) => {
      const value = values[index]
      if (typeof value === 'string') record[String(key)] = value
    })
    return record
  } catch {
    return {}
  }
}
