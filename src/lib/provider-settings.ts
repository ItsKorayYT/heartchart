import { read, save } from './storage'
import { exchangeIds } from './exchanges/types'
import type {
  ExchangeId,
  ProviderCredentials,
  ProviderSearchResult,
} from './exchanges/types'
import { exchangeMeta } from './exchanges/identity'
import type { ExchangeHub } from './exchanges/hub'

/**
 * Local provider configuration.
 *
 * SECURITY: credentials entered here live in `localStorage`, exactly like every
 * other Heartchart preference. That is *not* secure secret storage: any script
 * running on the origin can read it. It is acceptable only for free-tier,
 * locally-scoped API keys that the user can revoke. Confidential keys
 * (server-side trading or licensed feeds) must never be entered here — those
 * need a future server proxy (documented in docs/global-markets.md).
 */
export const credentialStoreKey = 'providerCredentials'
export const providerNotesKey = 'providerNotes'

/** Providers that accept a browser-stored key. */
export const keyProviders = exchangeIds.filter(
  (id) => exchangeMeta[id].keyRequired,
)

export interface StoredCredentials {
  [provider: string]: ProviderCredentials
}

export function readCredentials(): StoredCredentials {
  const value = read<unknown>(credentialStoreKey, {})
  if (!value || typeof value !== 'object') return {}
  const result: StoredCredentials = {}
  for (const [provider, fields] of Object.entries(
    value as Record<string, unknown>,
  )) {
    if (!exchangeIds.includes(provider as ExchangeId)) continue
    if (!fields || typeof fields !== 'object') continue
    const clean: ProviderCredentials = {}
    for (const [key, field] of Object.entries(
      fields as Record<string, unknown>,
    ))
      if (typeof field === 'string' && field.trim()) clean[key] = field.trim()
    if (Object.keys(clean).length) result[provider] = clean
  }
  return result
}

export function saveCredentials(credentials: StoredCredentials) {
  save(credentialStoreKey, credentials)
}

export function providerCredentials(
  provider: ExchangeId,
): ProviderCredentials | undefined {
  return readCredentials()[provider]
}

/** Applies every stored credential set to the hub's providers. */
export function applyStoredCredentials(hub: ExchangeHub) {
  hub.configureCredentials(readCredentials())
}

export interface SearchHit {
  instrument: import('./exchanges/types').Instrument
  /** Provider that produced the hit. */
  provider: ExchangeId
}

/**
 * Provider-side search wrapper.
 *
 * Results are cached per normalised query for a short window so typing in the
 * global search cannot hammer a provider. Callers debounce before invoking.
 */
const searchCache = new Map<
  string,
  { at: number; value: ProviderSearchResult }
>()
const SEARCH_TTL = 30000

export async function providerSearch(
  hub: ExchangeHub,
  provider: ExchangeId,
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<ProviderSearchResult> {
  const adapter = hub.providers[provider]
  const needle = query.trim()
  if (!needle) return { instruments: [], hasMore: false }
  if (!adapter.search) return { instruments: [], hasMore: false }
  const key = provider + '\u0000' + needle.toLowerCase() + '\u0000' + limit
  const cached = searchCache.get(key)
  if (cached && Date.now() - cached.at < SEARCH_TTL) return cached.value
  const value = await adapter.search(needle, limit, signal)
  searchCache.set(key, { at: Date.now(), value })
  if (searchCache.size > 200) {
    // Drop the oldest entries; caches are small and ephemeral.
    const oldest = [...searchCache.entries()]
      .sort((a, b) => a[1].at - b[1].at)
      .slice(0, 100)
    for (const [id] of oldest) searchCache.delete(id)
  }
  return value
}

/** Clears the provider search cache (used after discovery refreshes). */
export function clearProviderSearchCache() {
  searchCache.clear()
}
