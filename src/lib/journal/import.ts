/**
 * Automatic import of completed simulated trades into the journal.
 *
 * The paper-trading engine keeps no closed-position records, so the importer
 * rebuilds the position book from the account's fills (one position per market
 * key at a time, exactly like the engine) and derives one journal entry per
 * *closing* fill:
 *
 *  - `reduce`     a partial or full close
 *  - `exit`       reserved by the `Fill` contract for a full close
 *  - `reverse`    closes the old side and opens the other; only the closed part
 *                 becomes a trade
 *  - `liquidation` a forced close
 *
 * Entry prices are recovered honestly, in order of trust:
 *
 *  1. the replayed position book: the weighted-average entry basis built by the
 *     opening/increasing fills that precede the close in the fill log. This is
 *     the basis that actually existed when the close happened — the account's
 *     *current* position may have been enlarged or averaged up afterwards, so it
 *     is never preferred for a close that the fill log can replay,
 *  2. the account's recorded open-position `entryPrice` and `openedAt`, used only
 *     when the fill log does not contain the opening fill (trimmed history),
 *  3. the closing fill's `referencePrice`, flagged with the `approx-entry` tag
 *     and an explanatory note. A record is still imported so history is not
 *     silently lost, but the approximation is visible and never silent.
 *
 * PnL is the fill's `realizedPnl` when finite (the engine books it gross, apart
 * from liquidation fills where the engine already nets the fee), otherwise the
 * gross price difference. `fees` is the closing fill's fee: entry fees stay on
 * the opening fill and are not folded into the closing trade. `funding` is the
 * sum of the recorded funding entries for the position when its id is known.
 * Because the engine only books funding from verified funding points, a trade
 * whose funding was not simulated or cannot be attributed gets the
 * `funding-unavailable` tag: its stored `funding: 0` is a placeholder for
 * "unknown", never a claimed zero cost.
 *
 * Import is idempotent: an entry is keyed by `origin.kind + origin.fillIds[0]`.
 * Fill ids are only unique per account (the engine numbers them per engine), so
 * the dedupe key is additionally scoped by account id.
 */
import { exchangeLabel, marketLabel, parseMarketKey } from '../exchanges/identity'
import type {
  Fill,
  InstrumentSnapshot,
  Order,
  PaperAccount,
  PositionSide,
} from '../trading/types'
import { fundingUnavailableTag } from './analytics'
import {
  compareJournalNewestFirst,
  deriveJournalPnl,
  journalPnlPercent,
  mergeJournalEntries,
} from './entries'
import type { JournalSource, JournalTrade } from './types'

/** Re-exported so import consumers get the tag the importer applies. */
export { fundingUnavailableTag }

/** Newest imported paper/replay entries kept in the journal. */
export const maxImportedEntries = 2000
/** Tag added when an entry price could not be recovered from the account. */
export const approxEntryTag = 'approx-entry'

function finiteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function positiveNumber(value: unknown): value is number {
  return finiteNumber(value) && value > 0
}

/** The note paired with `approxEntryTag`; the price is quoted verbatim. */
export function approxEntryNote(referencePrice: number) {
  return (
    'Entry price could not be recovered from the saved paper account (no matching ' +
    `opening fill was found). The closing fill reference price (${referencePrice}) and its ` +
    'time are used for the entry side. PnL and fees are kept verbatim from the fill.'
  )
}

/** One replayed position, one per market key, mirroring the engine's book. */
interface PositionBook {
  side: PositionSide
  qty: number
  entryPrice: number
  openedAt: number
  leverage: number
  positionId?: string
}

interface ResolvedClosing {
  direction: PositionSide
  qty: number
  /** Omitted when the entry price cannot be recovered honestly. */
  entryPrice?: number
  entryTime?: number
  positionId?: string
  leverage: number
}

function leverageOf(order: Order | undefined) {
  return order && positiveNumber(order.leverage) && order.leverage >= 1 ? order.leverage : 1
}

function boolRecordMap<T extends { id: string }>(rows: T[] | undefined) {
  const map = new Map<string, T>()
  for (const row of Array.isArray(rows) ? rows : [])
    if (row && typeof row.id === 'string') map.set(row.id, row)
  return map
}

/** True for the subset of untrusted fills the importer can reason about. */
function usableFill(value: unknown): value is Fill {
  if (!value || typeof value !== 'object') return false
  const fill = value as Fill
  return (
    typeof fill.id === 'string' &&
    fill.id !== '' &&
    typeof fill.marketKey === 'string' &&
    fill.marketKey !== '' &&
    (fill.side === 'buy' || fill.side === 'sell') &&
    positiveNumber(fill.price) &&
    positiveNumber(fill.qty) &&
    finiteNumber(fill.time) &&
    fill.time >= 0
  )
}

function instrumentDisplayFor(snapshot: InstrumentSnapshot | undefined, marketKey: string) {
  const display = snapshot?.display
  return typeof display === 'string' && display.trim() ? display.trim() : marketLabel(marketKey)
}

/**
 * Derives journal entries for one paper or replay account.
 *
 * Only realised closings are imported: a position with no closing fill
 * contributes nothing, so open positions are never journalled as completed
 * trades. The result is ordered by exit time.
 */
export function tradesFromAccount(account: PaperAccount): JournalTrade[] {
  const state = account.state
  if (!state || !Array.isArray(state.fills)) return []
  const source: JournalSource = account.kind === 'replay' ? 'replay' : 'paper'
  const now = Date.now()
  const orders = boolRecordMap(state.orders)
  const positions = boolRecordMap(state.positions)
  const fundingByPosition = new Map<string, number>()
  for (const funding of Array.isArray(state.funding) ? state.funding : []) {
    if (!funding || typeof funding.positionId !== 'string') continue
    if (!finiteNumber(funding.amount)) continue
    fundingByPosition.set(
      funding.positionId,
      (fundingByPosition.get(funding.positionId) ?? 0) + funding.amount,
    )
  }

  // Replay in simulation order; equal timestamps keep their stored order.
  const fills = state.fills
    .map((fill, index) => ({ fill, index }))
    .filter((row) => usableFill(row.fill))
    .sort((a, b) => a.fill.time - b.fill.time || a.index - b.index)

  const books = new Map<string, PositionBook>()
  const trades: JournalTrade[] = []

  const createTrade = (fill: Fill, resolved: ResolvedClosing) => {
    const instrument = state.instruments?.[fill.marketKey]
    const parsed = parseMarketKey(fill.marketKey)
    const approximateReference = positiveNumber(fill.referencePrice)
      ? fill.referencePrice
      : fill.price
    const approximate = !positiveNumber(resolved.entryPrice)
    const entryPrice = approximate ? approximateReference : resolved.entryPrice!
    const entryTime =
      finiteNumber(resolved.entryTime) && resolved.entryTime >= 0
        ? resolved.entryTime
        : fill.time
    const qty = positiveNumber(resolved.qty) ? resolved.qty : fill.qty
    const notional = entryPrice * qty
    const pnl = finiteNumber(fill.realizedPnl)
      ? fill.realizedPnl
      : deriveJournalPnl(resolved.direction, entryPrice, fill.price, qty)
    const fees = finiteNumber(fill.fee) ? fill.fee : 0
    // Funding is only knowable from recorded funding entries. Without them the
    // stored 0 is a placeholder for "unknown", so the trade is tagged instead of
    // presenting an invented zero cost.
    const fundingRecorded = Boolean(
      resolved.positionId && fundingByPosition.has(resolved.positionId),
    )
    const funding = resolved.positionId
      ? (fundingByPosition.get(resolved.positionId) ?? 0)
      : 0
    const tags: string[] = []
    if (approximate) tags.push(approxEntryTag)
    if (!fundingRecorded) tags.push(fundingUnavailableTag)
    const trade: JournalTrade = {
      // Deterministic so a re-import of the same fill keeps the same identity.
      id: 'journal-' + account.id + '-' + fill.id,
      source,
      marketKey: fill.marketKey,
      instrumentDisplay: instrumentDisplayFor(instrument, fill.marketKey),
      direction: resolved.direction,
      entryTime,
      exitTime: fill.time,
      entryPrice,
      exitPrice: fill.price,
      qty,
      notional,
      leverage: positiveNumber(resolved.leverage) ? resolved.leverage : 1,
      fees,
      funding,
      pnl,
      pnlPct: journalPnlPercent(pnl, notional),
      strategy: '',
      tags,
      notes: approximate ? approxEntryNote(entryPrice) : '',
      createdAt: now,
      updatedAt: now,
      origin: {
        kind: source,
        fillIds: [fill.id],
        importedAt: now,
      },
    }
    const exchange = instrument?.exchange
    if (exchange) trade.exchangeLabel = exchangeLabel(exchange)
    else if (parsed) trade.exchangeLabel = exchangeLabel(parsed.exchange)
    const base = instrument?.base
    if (typeof base === 'string' && base.trim()) trade.base = base.trim()
    const quote = instrument?.quote
    if (typeof quote === 'string' && quote.trim()) trade.quote = quote.trim()
    const accountId = account.id
    if (typeof accountId === 'string' && accountId) trade.accountId = accountId
    const accountName = account.name
    if (typeof accountName === 'string' && accountName.trim())
      trade.accountName = accountName.trim()
    if (resolved.positionId) trade.origin!.positionId = resolved.positionId
    const sessionId = account.replay?.sessionId
    if (source === 'replay' && typeof sessionId === 'string' && sessionId)
      trade.origin!.sessionId = sessionId
    trades.push(trade)
  }

  for (const { fill } of fills) {
    const sign = fill.side === 'buy' ? 1 : -1
    const order = orders.get(fill.orderId)
    const book = books.get(fill.marketKey)

    if (!book) {
      if (fill.kind === 'entry') {
        books.set(fill.marketKey, {
          side: sign > 0 ? 'long' : 'short',
          qty: fill.qty,
          entryPrice: fill.price,
          openedAt: fill.time,
          leverage: leverageOf(order),
          positionId: fill.positionId ?? order?.parentPositionId,
        })
        continue
      }
      // A closing fill without a tracked opening fill: the position may still
      // be open with its cost basis, otherwise this is the approximate case.
      const positionId = fill.positionId ?? order?.parentPositionId
      const position = positionId ? positions.get(positionId) : undefined
      // Only use the position when it is the same market and has a usable basis.
      const recovered =
        position && position.instrument?.key === fill.marketKey && positiveNumber(position.entryPrice)
          ? position
          : undefined
      createTrade(fill, {
        direction: recovered ? recovered.side : sign > 0 ? 'short' : 'long',
        qty: fill.qty,
        entryPrice: recovered ? recovered.entryPrice : undefined,
        entryTime: recovered && finiteNumber(recovered.openedAt) ? recovered.openedAt : undefined,
        positionId,
        leverage: recovered && positiveNumber(recovered.leverage)
          ? recovered.leverage
          : leverageOf(order),
      })
      // A reversal reopens a position even when the opening fill was trimmed.
      if (fill.kind === 'reverse') {
        books.set(fill.marketKey, {
          side: sign > 0 ? 'long' : 'short',
          qty: fill.qty,
          entryPrice: fill.price,
          openedAt: fill.time,
          leverage: leverageOf(order),
        })
      }
      continue
    }

    if ((book.side === 'long' ? 1 : -1) === sign) {
      const total = book.qty + fill.qty
      book.entryPrice =
        total > 0 ? (book.entryPrice * book.qty + fill.price * fill.qty) / total : fill.price
      book.qty = total
      const positionId = fill.positionId ?? order?.parentPositionId
      if (!book.positionId && positionId) book.positionId = positionId
      if (positiveNumber(order?.leverage) && order.leverage >= 1) book.leverage = order.leverage
      continue
    }

    const closedQty = Math.min(fill.qty, book.qty)
    const positionId = book.positionId ?? fill.positionId ?? order?.parentPositionId
    if (closedQty > 0) {
      // The replayed book holds the basis that existed *at this close*: later
      // fills may have enlarged/averaged the position up, so the account's
      // current `entryPrice` must not be blended into a historical exit.
      createTrade(fill, {
        direction: book.side,
        qty: closedQty,
        entryPrice: positiveNumber(book.entryPrice) ? book.entryPrice : undefined,
        entryTime: finiteNumber(book.openedAt) && book.openedAt >= 0 ? book.openedAt : undefined,
        positionId,
        leverage:
          positiveNumber(order?.leverage) && order.leverage >= 1
            ? order.leverage
            : book.leverage,
      })
    }
    if (closedQty < book.qty) {
      book.qty -= closedQty
    } else {
      books.delete(fill.marketKey)
      const reopened = fill.qty - closedQty
      if (reopened > 0) {
        books.set(fill.marketKey, {
          side: sign > 0 ? 'long' : 'short',
          qty: reopened,
          entryPrice: fill.price,
          openedAt: fill.time,
          leverage: leverageOf(order),
        })
      }
    }
  }

  return trades.sort(
    (a, b) => a.exitTime - b.exitTime || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  )
}

/** Idempotency key for an imported entry: `origin.kind + origin.fillIds[0]`. */
export function importKey(entry: Pick<JournalTrade, 'origin'>): string | undefined {
  const origin = entry.origin
  const fillId = origin?.fillIds?.[0]
  if (!origin || !fillId) return undefined
  return origin.kind + ':' + fillId
}

/**
 * Fill ids are only unique per account, so the dedupe key is account-scoped.
 * This keeps re-importing one account idempotent without treating another
 * account's identically numbered fill as the same trade.
 */
function scopedKey(entry: JournalTrade, key: string) {
  return entry.accountId ? key + '@' + entry.accountId : key
}

/** Keeps manual entries and only the newest `maxImportedEntries` imports. */
function trimImported(entries: JournalTrade[]): JournalTrade[] {
  const imported = entries.filter((entry) => entry.source !== 'manual')
  if (imported.length <= maxImportedEntries) return entries
  const keep = new Set<JournalTrade>()
  imported
    .slice()
    .sort(compareJournalNewestFirst)
    .slice(0, maxImportedEntries)
    .forEach((entry) => keep.add(entry))
  return entries.filter((entry) => entry.source === 'manual' || keep.has(entry))
}

/**
 * Imports every completed trade from the supplied accounts.
 *
 * Idempotent: entries whose id or provenance key already exist are skipped, so
 * calling it after every commit is safe. Manual entries are never modified and
 * never count towards the imported-history cap. Returns the merged journal the
 * caller should persist plus the number of genuinely new entries kept.
 */
export function importFromDesk(
  accounts: PaperAccount[],
  existing: JournalTrade[],
): { entries: JournalTrade[]; added: number } {
  const existingIds = new Set(existing.map((entry) => entry.id))
  const existingKeys = new Set<string>()
  for (const entry of existing) {
    const key = importKey(entry)
    if (key) existingKeys.add(scopedKey(entry, key))
  }
  const candidates: JournalTrade[] = []
  const seenIds = new Set<string>()
  const seenKeys = new Set<string>()
  for (const account of Array.isArray(accounts) ? accounts : []) {
    if (!account || typeof account.id !== 'string') continue
    for (const entry of tradesFromAccount(account)) {
      const key = importKey(entry)
      const scoped = key ? scopedKey(entry, key) : undefined
      if (existingIds.has(entry.id) || seenIds.has(entry.id)) continue
      if (scoped && (existingKeys.has(scoped) || seenKeys.has(scoped))) continue
      seenIds.add(entry.id)
      if (scoped) seenKeys.add(scoped)
      candidates.push(entry)
    }
  }
  // Newest first so a huge history keeps the trades a user is most likely to
  // review; `mergeJournalEntries` restores the caller's ordering afterwards.
  candidates.sort(compareJournalNewestFirst)
  const accepted = candidates.slice(0, maxImportedEntries)
  const entries = trimImported(mergeJournalEntries(existing, accepted))
  const finalIds = new Set(entries.map((entry) => entry.id))
  const added = accepted.filter(
    (entry) => finalIds.has(entry.id) && !existingIds.has(entry.id),
  ).length
  return { entries, added }
}
