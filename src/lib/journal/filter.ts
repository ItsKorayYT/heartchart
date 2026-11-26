/**
 * Journal search, filtering and dropdown helpers.
 *
 * Filtering is pure and deterministic: `filterJournal` never mutates its input
 * and always returns entries ordered newest exit first, with the entry id as the
 * tie-break. The query is matched case-insensitively across the fields a user
 * can actually see (instrument display, strategy, tags, notes); every
 * whitespace-separated term has to match.
 */
import { compareJournalNewestFirst } from './entries'
import type { JournalFilter, JournalTrade } from './types'

/** One market option for the journal filter dropdown. */
export interface JournalMarketOption {
  /** Stable key the filter compares against (`JournalTrade.marketKey`). */
  key: string
  /** Provider-independent label stored with the entry. */
  display: string
}

function searchHaystack(entry: JournalTrade) {
  return [entry.instrumentDisplay, entry.strategy, entry.tags.join(' '), entry.notes]
    .join(' ')
    .toLowerCase()
}

function matchesSearch(entry: JournalTrade, search: string) {
  const terms = search.toLowerCase().split(/\s+/).filter(Boolean)
  if (!terms.length) return true
  const haystack = searchHaystack(entry)
  return terms.every((term) => haystack.includes(term))
}

function compareText(a: string, b: string) {
  const left = a.toLowerCase()
  const right = b.toLowerCase()
  return left < right ? -1 : left > right ? 1 : a < b ? -1 : a > b ? 1 : 0
}

function uniqueSorted(values: string[]) {
  // Dedupe case-insensitively so `Breakout` and `breakout` are one dropdown entry.
  const byKey = new Map<string, string>()
  for (const value of values) {
    const key = value.toLowerCase()
    if (!byKey.has(key)) byKey.set(key, value)
  }
  return [...byKey.values()].sort(compareText)
}

/**
 * Applies a `JournalFilter` to the journal.
 *
 * - `search`: all whitespace-separated terms must appear (case-insensitive) in
 *   the instrument display, strategy, tags or notes.
 * - `source`, `direction`, `outcome` (`win` = pnl > 0, `loss` = pnl < 0),
 *   `minRating`, `marketKey`, `strategy` and `tag` are exact matches; text
 *   values are compared case-insensitively.
 * - `from`/`to` are an inclusive window on **exit time** (unix ms).
 */
export function filterJournal(entries: JournalTrade[], filter: JournalFilter = {}): JournalTrade[] {
  const search = filter.search?.trim() ?? ''
  const source = filter.source && filter.source !== 'all' ? filter.source : undefined
  const direction = filter.direction && filter.direction !== 'all' ? filter.direction : undefined
  const strategy = filter.strategy?.trim().toLowerCase() || undefined
  const tag = filter.tag?.trim().toLowerCase() || undefined
  const marketKey = filter.marketKey?.trim() || undefined
  const outcome = filter.outcome && filter.outcome !== 'all' ? filter.outcome : undefined
  const minRating = Number.isFinite(filter.minRating) ? filter.minRating : undefined
  return entries
    .filter((entry) => {
      if (search && !matchesSearch(entry, search)) return false
      if (source && entry.source !== source) return false
      if (direction && entry.direction !== direction) return false
      if (marketKey && entry.marketKey !== marketKey) return false
      if (strategy && entry.strategy.trim().toLowerCase() !== strategy) return false
      if (tag && !entry.tags.some((value) => value.toLowerCase() === tag)) return false
      if (outcome === 'win' && !(entry.pnl > 0)) return false
      if (outcome === 'loss' && !(entry.pnl < 0)) return false
      if (minRating !== undefined && !(entry.rating !== undefined && entry.rating >= minRating))
        return false
      if (filter.from !== undefined && entry.exitTime < filter.from) return false
      if (filter.to !== undefined && entry.exitTime > filter.to) return false
      return true
    })
    .sort(compareJournalNewestFirst)
}

/** Distinct non-empty strategy labels, alphabetically sorted. */
export function journalStrategies(entries: JournalTrade[]): string[] {
  return uniqueSorted(
    entries.map((entry) => entry.strategy.trim()).filter((strategy) => strategy !== ''),
  )
}

/** Distinct tags, alphabetically sorted (tags are stored lowercased). */
export function journalTags(entries: JournalTrade[]): string[] {
  return uniqueSorted(entries.flatMap((entry) => entry.tags).filter(Boolean))
}

/**
 * Distinct markets for the filter dropdown, keyed by `marketKey` and labelled
 * with the display string stored on the newest entry that used it.
 */
export function journalMarkets(entries: JournalTrade[]): JournalMarketOption[] {
  const byKey = new Map<string, string>()
  for (const entry of entries)
    if (!byKey.has(entry.marketKey)) byKey.set(entry.marketKey, entry.instrumentDisplay)
  return [...byKey]
    .map(([key, display]) => ({ key, display }))
    .sort((a, b) => compareText(a.display, b.display) || compareText(a.key, b.key))
}
