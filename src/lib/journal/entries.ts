/**
 * Manual journal entries: creation, editing, validation and persistence.
 *
 * The journal is deliberately provider-free. Every entry stores the instrument
 * display string it was created with, so removing or renaming a market-data
 * provider can never rewrite history, and rendering a journal row never needs a
 * provider lookup.
 *
 * Persistence reuses the shared `heartchart.v1.*` namespace through `read`/`save`
 * from `storage.ts`, which means journal entries are part of every Heartchart
 * backup automatically.
 *
 * Validation (`parseJournalTrade`) is strict: a row restored from a backup or a
 * file import is accepted whole or dropped. It is never "repaired" with invented
 * ids, prices or timestamps.
 */
import { read, save } from '../storage'
import { storageKeys } from '../trading/store'
import type { PositionSide } from '../trading/types'
import type { JournalEdit, JournalSource, JournalTrade } from './types'

/** Hard cap on persisted entries. Oldest entries (by exit time) are trimmed. */
export const maxJournalEntries = 5000
/** Star ratings clamp to this inclusive range. */
export const minJournalRating = 1
export const maxJournalRating = 5
/** Tag normalisation limits (lowercase, deduped, trimmed, capped). */
export const maxJournalTags = 12
export const maxJournalTagLength = 24

/** Opaque market key prefix used when a manual entry has no chosen market. */
const manualMarketPrefix = 'manual:'
const manualInstrumentFallback = 'Manual trade'

const journalSources: JournalSource[] = ['manual', 'paper', 'replay']

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function finiteOr(value: unknown, fallback: number) {
  return isFiniteNumber(value) ? value : fallback
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim() !== '' ? value : undefined
}

function trimmedString(value: unknown): string | undefined {
  return typeof value === 'string' ? value.trim() : undefined
}

export function isJournalSource(value: unknown): value is JournalSource {
  return typeof value === 'string' && (journalSources as string[]).includes(value)
}

/** Milliseconds held, clamped at zero so corrupt edits cannot produce a negative hold. */
export function journalHoldMs(trade: Pick<JournalTrade, 'entryTime' | 'exitTime'>) {
  return Math.max(0, trade.exitTime - trade.entryTime)
}

/**
 * Percentage PnL against the entry notional.
 *
 * The contract does not pin down the denominator; entry notional keeps it stable
 * across accounts and leverage settings, and 0 notional yields 0 (never NaN).
 */
export function journalPnlPercent(pnl: number, notional: number) {
  if (!Number.isFinite(pnl) || !Number.isFinite(notional) || notional <= 0) return 0
  return (pnl / notional) * 100
}

/**
 * Gross PnL implied by a price move.
 *
 * Fees and funding are *not* folded in: `JournalTrade.pnl` is the realised price
 * result and `fees`/`funding` are recorded separately, matching the paper-trading
 * engine's `realizedPnl`. Keep it that way so manual and imported trades compare.
 */
export function deriveJournalPnl(
  direction: PositionSide,
  entryPrice: number,
  exitPrice: number,
  qty: number,
) {
  const sign = direction === 'short' ? -1 : 1
  const pnl = (exitPrice - entryPrice) * qty * sign
  return Number.isFinite(pnl) ? pnl : 0
}

/** Trims, lowercases, dedupes and caps a tag list (never throws for junk input). */
export function normaliseTags(value: unknown): string[] {
  if (!Array.isArray(value)) return []
  const tags: string[] = []
  const seen = new Set<string>()
  for (const raw of value) {
    if (typeof raw !== 'string') continue
    const tag = raw.trim().toLowerCase().replace(/\s+/g, ' ').slice(0, maxJournalTagLength)
    if (!tag || seen.has(tag)) continue
    seen.add(tag)
    tags.push(tag)
    if (tags.length >= maxJournalTags) break
  }
  return tags
}

/** Rounds and clamps a star rating, or drops it when unrated/invalid. */
export function clampRating(value: unknown): number | undefined {
  if (!isFiniteNumber(value)) return undefined
  return Math.min(maxJournalRating, Math.max(minJournalRating, Math.round(value)))
}

/** Stable comparator: newest exit first, id ascending as the tie-break. */
export function compareJournalNewestFirst(a: JournalTrade, b: JournalTrade) {
  if (a.exitTime !== b.exitTime) return b.exitTime - a.exitTime
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/** Stable comparator: oldest exit first, id ascending as the tie-break. */
export function compareJournalOldestFirst(a: JournalTrade, b: JournalTrade) {
  if (a.exitTime !== b.exitTime) return a.exitTime - b.exitTime
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0
}

/**
 * Creates a manual entry with sane defaults.
 *
 * `id` and `createdAt`/`updatedAt` are always fresh and `source` is always
 * `'manual'`; imported provenance (`origin`) belongs to `import.ts` and is
 * ignored here. `pnl` is derived from direction/entry/exit/qty when the caller
 * does not supply a finite value, and `pnlPct` is derived from `pnl`/notional.
 */
export function newManualTrade(partial: Partial<JournalTrade> = {}): JournalTrade {
  const now = Date.now()
  const id = crypto.randomUUID()
  const marketKey =
    nonEmptyString(partial.marketKey)?.trim() || manualMarketPrefix + id
  const instrumentDisplay =
    nonEmptyString(partial.instrumentDisplay)?.trim() ||
    nonEmptyString(partial.marketKey)?.trim() ||
    manualInstrumentFallback
  const direction: PositionSide = partial.direction === 'short' ? 'short' : 'long'
  const entryTime = finiteOr(partial.entryTime, now)
  const exitTime = Math.max(entryTime, finiteOr(partial.exitTime, entryTime))
  const entryPrice = Math.max(0, finiteOr(partial.entryPrice, 0))
  const exitPrice = Math.max(0, finiteOr(partial.exitPrice, 0))
  const qty = Math.max(0, finiteOr(partial.qty, 0))
  const notional = entryPrice * qty
  const pnl = isFiniteNumber(partial.pnl)
    ? partial.pnl
    : deriveJournalPnl(direction, entryPrice, exitPrice, qty)
  const trade: JournalTrade = {
    id,
    source: 'manual',
    marketKey,
    instrumentDisplay,
    direction,
    entryTime,
    exitTime,
    entryPrice,
    exitPrice,
    qty,
    notional,
    leverage: Math.max(1, finiteOr(partial.leverage, 1)),
    fees: finiteOr(partial.fees, 0),
    funding: finiteOr(partial.funding, 0),
    pnl,
    pnlPct: journalPnlPercent(pnl, notional),
    strategy: trimmedString(partial.strategy) ?? '',
    tags: normaliseTags(partial.tags),
    notes: typeof partial.notes === 'string' ? partial.notes : '',
    createdAt: now,
    updatedAt: now,
  }
  const accountId = nonEmptyString(partial.accountId)
  if (accountId) trade.accountId = accountId
  const accountName = nonEmptyString(partial.accountName)
  if (accountName) trade.accountName = accountName
  const exchangeLabel = nonEmptyString(partial.exchangeLabel)
  if (exchangeLabel) trade.exchangeLabel = exchangeLabel
  const base = nonEmptyString(partial.base)
  if (base) trade.base = base
  const quote = nonEmptyString(partial.quote)
  if (quote) trade.quote = quote
  const rating = clampRating(partial.rating)
  if (rating !== undefined) trade.rating = rating
  const screenshotKey = nonEmptyString(partial.screenshotKey)
  if (screenshotKey) trade.screenshotKey = screenshotKey
  return trade
}

/**
 * Applies a user edit to an existing entry.
 *
 * Identity and provenance are immutable: `id`, `source`, `createdAt`, the
 * instrument fields and `origin` are never touched, so an edited import keeps
 * its audit trail. Price/quantity edits recompute `notional`, and `pnlPct` is
 * always recomputed from the resulting `pnl` and `notional`. Non-finite numbers
 * in the edit are ignored rather than persisted. Times are accepted as edited;
 * analytics clamps a negative hold to zero instead of mutating the record.
 */
export function applyEdit(trade: JournalTrade, edit: JournalEdit): JournalTrade {
  const next: JournalTrade = { ...trade, tags: [...trade.tags], updatedAt: Date.now() }
  if (edit.strategy !== undefined && typeof edit.strategy === 'string')
    next.strategy = edit.strategy.trim()
  if (edit.notes !== undefined && typeof edit.notes === 'string') next.notes = edit.notes
  if (edit.tags !== undefined) next.tags = normaliseTags(edit.tags)
  if (edit.rating !== undefined) {
    const rating = clampRating(edit.rating)
    if (rating === undefined) delete next.rating
    else next.rating = rating
  }
  if (edit.screenshotKey !== undefined && typeof edit.screenshotKey === 'string') {
    const screenshotKey = edit.screenshotKey.trim()
    if (screenshotKey) next.screenshotKey = screenshotKey
    else delete next.screenshotKey
  }
  if (edit.direction === 'long' || edit.direction === 'short') next.direction = edit.direction
  if (isFiniteNumber(edit.entryTime) && edit.entryTime >= 0) next.entryTime = edit.entryTime
  if (isFiniteNumber(edit.exitTime) && edit.exitTime >= 0) next.exitTime = edit.exitTime
  if (isFiniteNumber(edit.entryPrice) && edit.entryPrice >= 0) next.entryPrice = edit.entryPrice
  if (isFiniteNumber(edit.exitPrice) && edit.exitPrice >= 0) next.exitPrice = edit.exitPrice
  if (isFiniteNumber(edit.qty) && edit.qty >= 0) next.qty = edit.qty
  if (isFiniteNumber(edit.fees)) next.fees = edit.fees
  if (isFiniteNumber(edit.pnl)) next.pnl = edit.pnl
  if (edit.entryPrice !== undefined || edit.qty !== undefined)
    next.notional = next.entryPrice * next.qty
  next.pnlPct = journalPnlPercent(next.pnl, next.notional)
  return next
}

function parseOrigin(value: unknown): JournalTrade['origin'] | undefined {
  if (!isRecord(value)) return undefined
  if (!isJournalSource(value.kind)) return undefined
  if (!isFiniteNumber(value.importedAt) || value.importedAt < 0) return undefined
  const fillIds = Array.isArray(value.fillIds)
    ? value.fillIds.filter((id): id is string => typeof id === 'string' && id !== '')
    : []
  const origin: NonNullable<JournalTrade['origin']> = {
    kind: value.kind,
    importedAt: value.importedAt,
  }
  if (fillIds.length) origin.fillIds = fillIds
  const positionId = nonEmptyString(value.positionId)
  if (positionId) origin.positionId = positionId
  const sessionId = nonEmptyString(value.sessionId)
  if (sessionId) origin.sessionId = sessionId
  return origin
}

/**
 * Strictly validates one entry loaded from untrusted JSON (storage, backup or a
 * file import). Returns `undefined` — never a repaired record — when an
 * identity, instrument, direction, timestamp or number is missing or invalid.
 *
 * Required: id, source, marketKey, instrumentDisplay, direction, entry and exit
 * times, entry and exit prices, qty, notional, leverage, fees, funding, pnl,
 * pnlPct, createdAt, updatedAt. Text fields (`strategy`, `notes`, `tags`) default
 * to empty because they are cosmetic, and optional metadata with the wrong type
 * is dropped instead of destroying the row.
 *
 * `marketKey` only has to be a non-empty string: a provider that no longer
 * exists may leave an unparseable key behind, and the stored display string is
 * what the journal renders.
 */
export function parseJournalTrade(value: unknown): JournalTrade | undefined {
  if (!isRecord(value)) return undefined
  const id = nonEmptyString(value.id)
  if (!id) return undefined
  if (!isJournalSource(value.source)) return undefined
  const marketKey = nonEmptyString(value.marketKey)
  if (!marketKey) return undefined
  const instrumentDisplay = nonEmptyString(value.instrumentDisplay)?.trim()
  if (!instrumentDisplay) return undefined
  const direction = value.direction
  if (direction !== 'long' && direction !== 'short') return undefined
  const entryTime = value.entryTime
  const exitTime = value.exitTime
  const createdAt = value.createdAt
  const updatedAt = value.updatedAt
  if (!isFiniteNumber(entryTime) || entryTime < 0) return undefined
  if (!isFiniteNumber(exitTime) || exitTime < 0) return undefined
  if (!isFiniteNumber(createdAt) || createdAt < 0) return undefined
  if (!isFiniteNumber(updatedAt) || updatedAt < 0) return undefined
  const entryPrice = value.entryPrice
  const exitPrice = value.exitPrice
  const qty = value.qty
  const notional = value.notional
  const leverage = value.leverage
  const fees = value.fees
  const funding = value.funding
  const pnl = value.pnl
  const pnlPct = value.pnlPct
  if (
    !isFiniteNumber(entryPrice) ||
    !isFiniteNumber(exitPrice) ||
    !isFiniteNumber(qty) ||
    !isFiniteNumber(notional) ||
    !isFiniteNumber(leverage) ||
    !isFiniteNumber(fees) ||
    !isFiniteNumber(funding) ||
    !isFiniteNumber(pnl) ||
    !isFiniteNumber(pnlPct)
  )
    return undefined
  if (entryPrice < 0 || exitPrice < 0) return undefined
  if (qty < 0 || notional < 0 || leverage < 0) return undefined
  const trade: JournalTrade = {
    id,
    source: value.source,
    marketKey,
    instrumentDisplay,
    direction,
    entryTime,
    exitTime,
    entryPrice,
    exitPrice,
    qty,
    notional,
    leverage,
    fees,
    funding,
    pnl,
    pnlPct,
    strategy: typeof value.strategy === 'string' ? value.strategy.trim() : '',
    tags: normaliseTags(value.tags),
    notes: typeof value.notes === 'string' ? value.notes : '',
    createdAt,
    updatedAt,
  }
  const accountId = nonEmptyString(value.accountId)
  if (accountId) trade.accountId = accountId
  const accountName = nonEmptyString(value.accountName)
  if (accountName) trade.accountName = accountName
  const exchangeLabel = nonEmptyString(value.exchangeLabel)
  if (exchangeLabel) trade.exchangeLabel = exchangeLabel
  const base = nonEmptyString(value.base)
  if (base) trade.base = base
  const quote = nonEmptyString(value.quote)
  if (quote) trade.quote = quote
  if (
    isFiniteNumber(value.rating) &&
    Number.isInteger(value.rating) &&
    value.rating >= minJournalRating &&
    value.rating <= maxJournalRating
  )
    trade.rating = value.rating
  const screenshotKey = nonEmptyString(value.screenshotKey)
  if (screenshotKey) trade.screenshotKey = screenshotKey
  const origin = parseOrigin(value.origin)
  if (origin) trade.origin = origin
  return trade
}

/** Trims a list to the newest `cap` entries, keeping their original order. */
export function capJournal(entries: JournalTrade[], cap = maxJournalEntries): JournalTrade[] {
  if (entries.length <= cap) return entries.slice()
  const keep = new Set<number>()
  entries
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => compareJournalNewestFirst(a.entry, b.entry))
    .slice(0, cap)
    .forEach((row) => keep.add(row.index))
  return entries.filter((_, index) => keep.has(index))
}

/** Loads the journal, dropping rows that cannot be validated. */
export function loadJournal(): JournalTrade[] {
  const stored = read<unknown>(storageKeys.journal, [])
  if (!Array.isArray(stored)) return []
  const entries: JournalTrade[] = []
  const seen = new Set<string>()
  for (const row of stored) {
    const entry = parseJournalTrade(row)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  return capJournal(entries)
}

/**
 * Persists the journal, capped at `maxJournalEntries` (oldest closed trades are
 * dropped). Never throws: `save` swallows storage-unavailable errors.
 */
export function saveJournal(entries: JournalTrade[]) {
  save(storageKeys.journal, capJournal(entries))
}

/**
 * Id-based upsert used by imports and backup restores.
 *
 * Incoming records win on conflict (they may be a newer edit); the result keeps
 * the existing order and appends genuinely new entries in the order supplied.
 */
export function mergeJournalEntries(
  existing: JournalTrade[],
  incoming: JournalTrade[],
): JournalTrade[] {
  const merged = new Map<string, JournalTrade>()
  for (const entry of existing) merged.set(entry.id, entry)
  for (const entry of incoming) merged.set(entry.id, entry)
  return [...merged.values()]
}
