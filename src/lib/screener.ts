import { change } from './market'
import type { Instrument, MarketStats } from './exchanges/types'

export const screenColumns = {
  exchange: 'Exchange',
  type: 'Market',
  price: 'Price',
  change: '24h change',
  volume: '24h volume',
  funding: 'Funding',
  interval: 'Funding interval',
  interest: 'Open interest',
  spread: 'Spread (bps)',
  volatility: '24h range %',
  sparkline: '24h chart',
} as const
export type ScreenColumn = keyof typeof screenColumns
type TextColumn = 'exchange' | 'type'
type MetricColumn = Exclude<ScreenColumn, TextColumn | 'sparkline'>
export type ScreenSort = MetricColumn | TextColumn | 'symbol'
export interface ScreenFilters {
  query: string
  exchange: string
  type: string
  quote: string
  list: string
  favorites: boolean
  priceMin?: number
  priceMax?: number
  volumeMin?: number
  changeMin?: number
  changeMax?: number
  fundingMin?: number
  fundingMax?: number
  interestMin?: number
  volatilityMin?: number
}
export const emptyScreen: ScreenFilters = {
  query: '', exchange: '', type: '', quote: '', list: '', favorites: false,
}
export interface ScreenRow {
  market: Instrument
  rates: Partial<Record<MetricColumn, number>>
  venueFunding?: number
}
export interface ScreenPreset {
  name: string
  filters: ScreenFilters
  sort: ScreenSort
  descending: boolean
}
export function screenRow(market: Instrument, stats: MarketStats | undefined): ScreenRow {
  const last = stats?.price ?? stats?.markPrice
  const fundingInterval = stats?.fundingIntervalHours ?? market.fundingIntervalHours
  const funding = stats?.fundingRate
  const ask = stats?.askPrice, bid = stats?.bidPrice, high = stats?.high24h, low = stats?.low24h
  const rates = {
    price: last,
    change: stats?.changePct ?? (last !== undefined && stats?.prevDayPrice ? change(last, stats.prevDayPrice) : undefined),
    volume: stats?.quoteVolume24h,
    funding: funding !== undefined && fundingInterval && fundingInterval > 0 ? funding * 800 / fundingInterval : undefined,
    interval: fundingInterval,
    interest: stats?.openInterestValue,
    spread: ask && bid && ask >= bid ? (ask - bid) / ((ask + bid) / 2) * 10000 : undefined,
    volatility: high && low && high >= low ? (high - low) / ((high + low) / 2) * 100 : undefined,
  }
  return { market, rates, venueFunding: funding !== undefined ? funding * 100 : undefined }
}

export function selectScreenRows(rows: ScreenRow[], filters: ScreenFilters, sort: ScreenSort,
  descending: boolean, favorites: Set<string>, membership: Set<string>) {
  const query = filters.query.toLowerCase().trim()
  const limits = (value: number | undefined, min?: number, max?: number) =>
    min === undefined && max === undefined || (value !== undefined &&
      (min === undefined || value >= min) && (max === undefined || value <= max))
  const selected = rows.filter(({ market: m, rates: r }) =>
    (!query || [m.name, m.base, m.symbol, m.display].some((value) => value?.toLowerCase().includes(query))) &&
    (!filters.exchange || m.exchange === filters.exchange) &&
    (!filters.type || m.type === filters.type) &&
    (!filters.quote || m.quote === filters.quote) &&
    (!filters.favorites || favorites.has(m.key)) &&
    (!filters.list || membership.has(m.key)) &&
    (!filters.quote || limits(r.price, filters.priceMin, filters.priceMax)) &&
    (!filters.quote || limits(r.volume, filters.volumeMin)) &&
    (!filters.quote || limits(r.interest, filters.interestMin)) &&
    limits(r.change, filters.changeMin, filters.changeMax) &&
    limits(r.funding, filters.fundingMin, filters.fundingMax) &&
    limits(r.volatility, filters.volatilityMin),
  )
  const direction = descending ? -1 : 1
  return selected.sort((a, b) => {
    if (sort === 'symbol') return direction * a.market.display.localeCompare(b.market.display)
    if (sort === 'exchange' || sort === 'type') return direction * a.market[sort].localeCompare(b.market[sort])
    const left = a.rates[sort], right = b.rates[sort]
    if (left === undefined) return right === undefined ? 0 : 1
    if (right === undefined) return -1
    if (!filters.quote && (sort === 'price' || sort === 'volume' || sort === 'interest')) {
      const group = a.market.quote.localeCompare(b.market.quote)
      if (group) return group
    }
    return direction * (left - right) || a.market.key.localeCompare(b.market.key)
  })
}

export const screenPresets = [
  ['Top gainers', 'change', true],
  ['Top losers', 'change', false],
  ['Most traded', 'volume', true],
  ['Highest positive funding', 'funding', true],
  ['Most negative funding', 'funding', false],
  ['Highest open interest', 'interest', true],
  ['High volatility', 'volatility', true],
] as const

export function readScreenPresets(input: unknown): ScreenPreset[] {
  if (!Array.isArray(input)) return []
  return input.flatMap((item) => {
    if (!item || typeof item.name !== 'string' || !item.name.trim() || !item.filters ||
      typeof item.descending !== 'boolean' ||
      (item.sort !== 'symbol' && (item.sort === 'sparkline' || !Object.hasOwn(screenColumns, item.sort)))) return []
    const filters = { ...emptyScreen }
    for (const key of ['query', 'exchange', 'type', 'quote', 'list'] as const)
      if (typeof item.filters[key] === 'string') filters[key] = item.filters[key]
    if (typeof item.filters.favorites === 'boolean') filters.favorites = item.filters.favorites
    for (const key of ['priceMin', 'priceMax', 'volumeMin', 'changeMin', 'changeMax', 'fundingMin', 'fundingMax', 'interestMin', 'volatilityMin'] as const)
      if (Number.isFinite(item.filters[key])) filters[key] = item.filters[key]
    return [{ name: item.name, filters, sort: item.sort, descending: item.descending }]
  })
}
