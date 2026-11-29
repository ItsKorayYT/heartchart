import {
  assetClassOf,
  type AssetClass,
  type DataLatency,
  type ExchangeId,
  type Instrument,
  type MarketKey,
  type MarketStats,
  type MarketType,
} from './exchanges/types'
import { exchangeMeta } from './exchanges/identity'
import { calendarFor } from './sessions'
import { change } from './market'

export type MarketOrder = 'relevance' | 'symbol' | 'volume' | 'gainers' | 'losers'

export function marketChange(row?: MarketStats) {
  const last = row?.markPrice ?? row?.midPrice ?? row?.price
  return row?.changePct ?? change(last ?? NaN, row?.prevDayPrice ?? NaN)
}

export interface SearchFilters {
  query: string
  assetClass: 'all' | AssetClass
  type: 'all' | MarketType
  provider: 'all' | ExchangeId
  country: 'all' | string
  currency: 'all' | string
  latency: 'all' | DataLatency
  favoritesOnly: boolean
}

export const emptyFilters = (): SearchFilters => ({
  query: '',
  assetClass: 'all',
  type: 'all',
  provider: 'all',
  country: 'all',
  currency: 'all',
  latency: 'all',
  favoritesOnly: false,
})

/** Everything a user may type to find an instrument. */
export function searchText(instrument: Instrument) {
  return [
    instrument.display,
    instrument.symbol,
    instrument.apiSymbol,
    instrument.base,
    instrument.quote,
    instrument.name,
    instrument.listingExchange,
    instrument.executionVenue,
    instrument.mic,
    instrument.country,
    instrument.currency,
    instrument.isin,
    instrument.instrumentType,
    instrument.underlying,
    instrument.type,
    assetClassOf(instrument),
    exchangeMeta[instrument.exchange]?.label,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase()
}

export const latencyOf = (instrument: Instrument): DataLatency =>
  instrument.latency ??
  exchangeMeta[instrument.exchange]?.latency ??
  'unknown'

/** Pure filter used by the market search dialog and unit tests. */
export function filterInstruments(
  instruments: Instrument[],
  filters: SearchFilters,
  options: {
    stats?: Record<MarketKey, MarketStats>
    favorites?: MarketKey[]
    enabled?: Partial<Record<ExchangeId, boolean>>
    limit?: number
    order?: MarketOrder
  } = {},
): Instrument[] {
  const needle = filters.query.trim().toLowerCase()
  const favorites = new Set(options.favorites ?? [])
  const stats = options.stats ?? {}
  const rows = instruments.filter((instrument) => {
    if (options.enabled && options.enabled[instrument.exchange] === false)
      return false
    if (filters.provider !== 'all' && instrument.exchange !== filters.provider)
      return false
    if (
      filters.assetClass !== 'all' &&
      assetClassOf(instrument) !== filters.assetClass
    )
      return false
    if (filters.type !== 'all' && instrument.type !== filters.type) return false
    if (filters.country !== 'all' && instrument.country !== filters.country)
      return false
    if (filters.currency !== 'all' && instrument.currency !== filters.currency)
      return false
    if (filters.latency !== 'all' && latencyOf(instrument) !== filters.latency)
      return false
    if (filters.favoritesOnly && !favorites.has(instrument.key)) return false
    return !needle || searchText(instrument).includes(needle)
  })
  const rank = (instrument: Instrument) => {
    if (!needle) return 2
    const exact = [instrument.symbol, instrument.base, instrument.display].some(
      (value) => value?.toLowerCase() === needle,
    )
    if (exact) return 0
    if (
      instrument.symbol?.toLowerCase().startsWith(needle) ||
      instrument.base?.toLowerCase().startsWith(needle)
    )
      return 1
    return 2
  }
  const order = options.order ?? 'relevance'
  const byChange = order === 'gainers' || order === 'losers'
  rows.sort((a, b) => {
    if (order === 'relevance') {
      const diff = rank(a) - rank(b)
      if (diff) return diff
    }
    if (order !== 'symbol') {
      const av = byChange ? marketChange(stats[a.key]) : stats[a.key]?.quoteVolume24h ?? NaN
      const bv = byChange ? marketChange(stats[b.key]) : stats[b.key]?.quoteVolume24h ?? NaN
      if (Number.isFinite(av) !== Number.isFinite(bv)) return Number.isFinite(av) ? -1 : 1
      if (Number.isFinite(av) && av !== bv) return order === 'losers' ? av - bv : bv - av
    }
    return a.display.localeCompare(b.display)
  })
  return options.limit ? rows.slice(0, options.limit) : rows
}

/** Facet values actually present in the loaded catalogue. */
export function searchFacets(instruments: Instrument[]) {
  const countries = new Set<string>()
  const currencies = new Set<string>()
  const assetClasses = new Set<AssetClass>()
  const providers = new Set<ExchangeId>()
  for (const instrument of instruments) {
    if (instrument.country) countries.add(instrument.country)
    if (instrument.currency) currencies.add(instrument.currency)
    assetClasses.add(assetClassOf(instrument))
    providers.add(instrument.exchange)
  }
  return {
    countries: [...countries].sort(),
    currencies: [...currencies].sort(),
    assetClasses: [...assetClasses],
    providers: [...providers],
  }
}

/** User-facing session summary for a search result row. */
export function sessionHint(instrument: Instrument) {
  const calendar = calendarFor(instrument)
  return calendar.continuous ? '24/7' : calendar.summary
}

/**
 * Merges provider-side search hits into a locally filtered result list,
 * deduplicating by market key and preserving local results first.
 */
export function mergeSearchResults(
  local: Instrument[],
  remote: Instrument[],
  options: { limit?: number } = {},
) {
  const seen = new Set(local.map((row) => row.key))
  const merged = [...local]
  for (const instrument of remote) {
    if (seen.has(instrument.key)) continue
    seen.add(instrument.key)
    merged.push(instrument)
    if (options.limit !== undefined && merged.length >= options.limit) break
  }
  return merged.slice(0, options.limit)
}
