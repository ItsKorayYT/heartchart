import { describe, expect, it } from 'vitest'
import {
  applyEdit,
  capJournal,
  compareJournalNewestFirst,
  deriveJournalPnl,
  loadJournal,
  maxJournalEntries,
  maxJournalTags,
  mergeJournalEntries,
  newManualTrade,
  normaliseTags,
  parseJournalTrade,
  saveJournal,
} from '../../src/lib/journal/entries'
import {
  approxEntryTag,
  fundingUnavailableTag,
  importFromDesk,
  importKey,
  maxImportedEntries,
  tradesFromAccount,
} from '../../src/lib/journal/import'
import {
  filterJournal,
  journalMarkets,
  journalStrategies,
  journalTags,
} from '../../src/lib/journal/filter'
import {
  dataUrlBytes,
  deleteScreenshot,
  exportScreenshots,
  getScreenshot,
  isDataUrlWithinLimit,
  listScreenshotKeys,
  maxScreenshotBytes,
  putScreenshot,
  replaceScreenshots,
} from '../../src/lib/journal/screenshots'
import {
  downloadJournal,
  journalCsvHeader,
  parseJournalCsv,
  parseJournalJson,
  toJournalCsv,
  toJournalJson,
} from '../../src/lib/journal/transfer'
import {
  emptyState,
  defaultTradingConfig,
  type EngineState,
  type Fill,
  type InstrumentSnapshot,
  type Order,
  type PaperAccount,
  type Position,
} from '../../src/lib/trading/types'
import { PaperEngine } from '../../src/lib/trading/engine'
import type { JournalTrade } from '../../src/lib/journal/types'

const instrument: InstrumentSnapshot = {
  key: 'binance:perp:BTCUSDT',
  exchange: 'binance',
  type: 'perp',
  symbol: 'BTCUSDT',
  base: 'BTC',
  quote: 'USDT',
  display: 'BTC/USDT',
  tickSize: 0.1,
  stepSize: 0.001,
  pricePrecision: 1,
  sizePrecision: 3,
  contractSize: 1,
  maxLeverage: 50,
  fundingIntervalHours: 8,
}

/** A complete, valid journal entry for filter/transfer/merge tests. */
function trade(overrides: Partial<JournalTrade> = {}): JournalTrade {
  return {
    id: 'trade-1',
    source: 'manual',
    marketKey: 'binance:perp:BTCUSDT',
    instrumentDisplay: 'BTC/USDT',
    direction: 'long',
    entryTime: Date.UTC(2024, 0, 1, 0, 0, 0),
    exitTime: Date.UTC(2024, 0, 1, 1, 0, 0),
    entryPrice: 100,
    exitPrice: 110,
    qty: 1,
    notional: 100,
    leverage: 1,
    fees: 0,
    funding: 0,
    pnl: 10,
    pnlPct: 10,
    strategy: '',
    tags: [],
    notes: '',
    createdAt: 1_700_000_000_000,
    updatedAt: 1_700_000_000_000,
    ...overrides,
  }
}

function fill(overrides: Partial<Fill> = {}): Fill {
  return {
    id: 'fill-00001',
    accountId: 'acct-1',
    orderId: 'ord-00001',
    marketKey: instrument.key,
    time: 1_000,
    side: 'buy',
    price: 100,
    qty: 1,
    notional: 100,
    fee: 0,
    feeRole: 'taker',
    slippageBps: 0,
    referencePrice: 100,
    priceSource: 'last',
    realizedPnl: 0,
    kind: 'entry',
    ...overrides,
  }
}

function order(overrides: Partial<Order> = {}): Order {
  return {
    id: 'ord-00001',
    accountId: 'acct-1',
    instrument,
    side: 'buy',
    type: 'market',
    role: 'entry',
    qty: 1,
    reduceOnly: false,
    leverage: 1,
    timeInForce: 'GTC',
    status: 'filled',
    filledQty: 1,
    avgFillPrice: 100,
    fees: 0,
    realizedPnl: 0,
    createdAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  }
}

function position(overrides: Partial<Position> = {}): Position {
  return {
    id: 'pos-00001',
    accountId: 'acct-1',
    instrument,
    side: 'long',
    qty: 1,
    entryPrice: 100,
    leverage: 1,
    marginMode: 'isolated',
    initialMargin: 100,
    maintenanceMargin: 0.5,
    liquidationPrice: 0,
    realizedPnl: 0,
    fees: 0,
    funding: 0,
    openedAt: 1_000,
    updatedAt: 1_000,
    ...overrides,
  }
}

function account(
  input: {
    id?: string
    kind?: 'live' | 'replay'
    fills?: Fill[]
    orders?: Order[]
    positions?: Position[]
    funding?: EngineState['funding']
    replay?: PaperAccount['replay']
    instruments?: Record<string, InstrumentSnapshot>
  } = {},
): PaperAccount {
  const id = input.id ?? 'acct-1'
  const kind = input.kind ?? 'live'
  const state = emptyState(id, 'perp', 'USDT', 10_000)
  state.fills = input.fills ?? []
  state.orders = input.orders ?? []
  state.positions = input.positions ?? []
  state.funding = input.funding ?? []
  state.instruments = input.instruments ?? { [instrument.key]: instrument }
  return {
    id,
    name: kind === 'replay' ? 'Replay practice' : 'Paper account',
    mode: 'perp',
    currency: 'USDT',
    startingBalance: 10_000,
    kind,
    replay: input.replay,
    createdAt: 1,
    updatedAt: 2,
    state,
  }
}

function roundTrip(input: {
  entryPrice?: number
  exitPrice?: number
  qty?: number
  entryTime?: number
  exitTime?: number
  fee?: number
  id?: string
} = {}) {
  const entryPrice = input.entryPrice ?? 100
  const exitPrice = input.exitPrice ?? 110
  const qty = input.qty ?? 2
  const entryTime = input.entryTime ?? 1_000
  const exitTime = input.exitTime ?? 2_000
  const suffix = input.id ?? '1'
  const entryFill = fill({
    id: 'fill-00001',
    orderId: 'ord-00001',
    time: entryTime,
    price: entryPrice,
    qty,
    notional: entryPrice * qty,
    referencePrice: entryPrice,
  })
  const exitFill = fill({
    id: 'fill-00002',
    orderId: 'ord-00002',
    time: exitTime,
    side: 'sell',
    price: exitPrice,
    qty,
    notional: exitPrice * qty,
    referencePrice: exitPrice,
    fee: input.fee ?? 0.5,
    realizedPnl: (exitPrice - entryPrice) * qty,
    kind: 'reduce',
  })
  const orders = [
    order({ id: 'ord-00001', parentPositionId: 'pos-' + suffix, leverage: 3 }),
    order({
      id: 'ord-00002',
      side: 'sell',
      reduceOnly: true,
      parentPositionId: 'pos-' + suffix,
      leverage: 3,
    }),
  ]
  return { entryFill, exitFill, orders }
}

// ---------------------------------------------------------------------------
// Manual entries
// ---------------------------------------------------------------------------

describe('manual journal entries', () => {
  it('creates a manual trade with derived values and fresh identity', () => {
    const entry = newManualTrade({
      marketKey: 'binance:perp:BTCUSDT',
      instrumentDisplay: 'BTC/USDT',
      direction: 'long',
      entryPrice: 100,
      exitPrice: 110,
      qty: 2,
    })
    expect(entry.source).toBe('manual')
    expect(entry.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    )
    expect(entry.notional).toBe(200)
    expect(entry.pnl).toBe(20)
    expect(entry.pnlPct).toBe(10)
    expect(entry.entryTime).toBeLessThanOrEqual(entry.exitTime)
    expect(entry.createdAt).toBe(entry.updatedAt)
    expect(entry.origin).toBeUndefined()
    expect(entry.tags).toEqual([])
    expect(entry.strategy).toBe('')
    // A entry with no chosen market still stores an opaque key and a display.
    const loose = newManualTrade({})
    expect(loose.marketKey.startsWith('manual:')).toBe(true)
    expect(loose.instrumentDisplay.length).toBeGreaterThan(0)
    expect(loose.id).not.toBe(entry.id)
  })

  it('derives long and short PnL from the price move', () => {
    expect(deriveJournalPnl('long', 100, 110, 2)).toBe(20)
    expect(deriveJournalPnl('short', 100, 90, 3)).toBe(30)
    expect(newManualTrade({ direction: 'short', entryPrice: 100, exitPrice: 90, qty: 3 }).pnl).toBe(
      30,
    )
  })

  it('keeps a supplied PnL and avoids NaN percentages', () => {
    expect(newManualTrade({ pnl: 4, entryPrice: 0, qty: 0 }).pnl).toBe(4)
    const empty = newManualTrade({})
    expect(empty.notional).toBe(0)
    expect(empty.pnlPct).toBe(0)
    expect(Number.isFinite(empty.pnlPct)).toBe(true)
  })
})

describe('editing journal entries', () => {
  function imported(): JournalTrade {
    return trade({
      origin: { kind: 'paper', fillIds: ['fill-9'], importedAt: 5 },
      rating: 3,
      tags: ['swing'],
    })
  }

  it('recomputes derived fields and keeps identity and provenance', () => {
    const before = imported()
    const edited = applyEdit(before, {
      entryPrice: 120,
      qty: 3,
      rating: 9,
      tags: [' Swing ', 'swing', 'BREAKOUT', 'x'.repeat(40)],
      notes: 'reviewed',
    })
    expect(edited.id).toBe(before.id)
    expect(edited.source).toBe(before.source)
    expect(edited.createdAt).toBe(before.createdAt)
    expect(edited.origin).toEqual(before.origin)
    expect(edited.instrumentDisplay).toBe(before.instrumentDisplay)
    expect(edited.updatedAt).toBeGreaterThanOrEqual(before.updatedAt)
    expect(edited.entryPrice).toBe(120)
    expect(edited.qty).toBe(3)
    expect(edited.notional).toBe(360)
    expect(edited.pnl).toBe(before.pnl)
    expect(edited.pnlPct).toBeCloseTo((before.pnl / 360) * 100, 10)
    expect(edited.rating).toBe(5)
    expect(edited.tags).toEqual(['swing', 'breakout', 'x'.repeat(24)])
    expect(edited.notes).toBe('reviewed')
    expect(edited.direction).toBe(before.direction)
  })

  it('clamps ratings and caps/normalises tags', () => {
    expect(applyEdit(trade({ rating: 3 }), { rating: 0 }).rating).toBe(1)
    expect(applyEdit(trade({ rating: 3 }), { rating: 4.7 }).rating).toBe(5)
    expect(applyEdit(trade({ rating: 3 }), { rating: Number.NaN }).rating).toBeUndefined()
    expect(applyEdit(trade({ rating: 3 }), {}).rating).toBe(3)
    const tags = Array.from({ length: 15 }, (_, index) => `TAG-${index}`)
    expect(applyEdit(trade(), { tags }).tags).toHaveLength(maxJournalTags)
    expect(normaliseTags([' A ', 'a', '', 'B', 5, 'b'])).toEqual(['a', 'b'])
  })

  it('ignores non-finite numeric edits and applies valid ones', () => {
    const edited = applyEdit(trade(), {
      entryPrice: Number.POSITIVE_INFINITY,
      exitPrice: Number.NaN,
      qty: -5,
      fees: Number.NEGATIVE_INFINITY,
      pnl: Number.NaN,
      direction: 'short',
    })
    expect(edited.entryPrice).toBe(100)
    expect(edited.exitPrice).toBe(110)
    expect(edited.qty).toBe(1)
    expect(edited.fees).toBe(0)
    expect(edited.pnl).toBe(10)
    expect(edited.direction).toBe('short')
    expect(applyEdit(trade(), { fees: 1.5 }).fees).toBe(1.5)
    expect(applyEdit(trade(), { pnl: 99 }).pnl).toBe(99)
  })

  it('can clear an attached screenshot key', () => {
    const edited = applyEdit(trade({ screenshotKey: 'shot-1' }), { screenshotKey: '  ' })
    expect(edited.screenshotKey).toBeUndefined()
  })
})

// ---------------------------------------------------------------------------
// Strict parsing
// ---------------------------------------------------------------------------

describe('strict journal parsing', () => {
  it('accepts a valid record and normalises cosmetic fields', () => {
    const parsed = parseJournalTrade({
      ...trade(),
      strategy: '  breakout ',
      tags: [' Swing ', 'swing', 'NEWS'],
      notes: 'note',
      rating: 4,
      unrelated: 'ignored',
    })
    expect(parsed).toBeDefined()
    expect(parsed!.id).toBe('trade-1')
    expect(parsed!.strategy).toBe('breakout')
    expect(parsed!.tags).toEqual(['swing', 'news'])
    expect(parsed!.rating).toBe(4)
    expect(Object.keys(parsed!)).not.toContain('unrelated')
  })

  it('rejects every untrustworthy shape instead of repairing it', () => {
    const cases: unknown[] = [
      null,
      'entry',
      42,
      {},
      { ...trade(), id: '' },
      { ...trade(), id: 7 },
      { ...trade(), source: 'backtest' },
      { ...trade(), source: undefined },
      { ...trade(), marketKey: '' },
      { ...trade(), instrumentDisplay: '' },
      { ...trade(), direction: 'flat' },
      { ...trade(), entryTime: Number.NaN },
      { ...trade(), entryTime: 'yesterday' },
      { ...trade(), exitTime: Number.POSITIVE_INFINITY },
      { ...trade(), createdAt: undefined },
      { ...trade(), updatedAt: Number.NaN },
      { ...trade(), entryPrice: Number.NaN },
      { ...trade(), entryPrice: Number.POSITIVE_INFINITY },
      { ...trade(), exitPrice: null },
      { ...trade(), entryPrice: -1 },
      { ...trade(), qty: -1 },
      { ...trade(), qty: Number.NaN },
      { ...trade(), notional: Number.NEGATIVE_INFINITY },
      { ...trade(), leverage: Number.NaN },
      { ...trade(), fees: Number.NaN },
      { ...trade(), funding: Number.POSITIVE_INFINITY },
      { ...trade(), pnl: Number.NaN },
      { ...trade(), pnl: null },
      { ...trade(), pnlPct: Number.NEGATIVE_INFINITY },
    ]
    for (const value of cases) expect(parseJournalTrade(value)).toBeUndefined()
    // JSON cannot carry NaN, but it can carry nulls where a number is required.
    const fromJson = JSON.parse(JSON.stringify({ ...trade(), pnl: null }))
    expect(parseJournalTrade(fromJson)).toBeUndefined()
  })

  it('keeps a stale market key but still requires the display string', () => {
    const stale = { ...trade(), marketKey: 'retired-provider:perp:BTCUSDT' }
    expect(parseJournalTrade(stale)?.marketKey).toBe('retired-provider:perp:BTCUSDT')
    expect(parseJournalTrade({ ...stale, instrumentDisplay: '' })).toBeUndefined()
  })

  it('validates provenance without discarding a good row', () => {
    expect(parseJournalTrade({ ...trade(), origin: { kind: 'nope', importedAt: 1 } })).toBeDefined()
    const parsed = parseJournalTrade({
      ...trade(),
      origin: {
        kind: 'paper',
        fillIds: ['fill-1', 5, ''],
        importedAt: 7,
        positionId: 'pos-1',
        sessionId: 'session-1',
      },
    })
    expect(parsed?.origin).toEqual({
      kind: 'paper',
      fillIds: ['fill-1'],
      importedAt: 7,
      positionId: 'pos-1',
      sessionId: 'session-1',
    })
  })

  it('drops an invalid rating rather than the row', () => {
    expect(parseJournalTrade({ ...trade(), rating: 9 })?.rating).toBeUndefined()
    expect(parseJournalTrade({ ...trade(), rating: 0 })?.rating).toBeUndefined()
    expect(parseJournalTrade({ ...trade(), rating: 2.5 })?.rating).toBeUndefined()
    expect(parseJournalTrade({ ...trade(), rating: 5 })?.rating).toBe(5)
  })
})

// ---------------------------------------------------------------------------
// Persistence helpers
// ---------------------------------------------------------------------------

describe('journal persistence helpers', () => {
  it('caps the journal to the newest entries', () => {
    const entries = Array.from({ length: maxJournalEntries + 5 }, (_, index) =>
      trade({ id: 'id-' + index, exitTime: index }),
    )
    const capped = capJournal(entries)
    expect(capped).toHaveLength(maxJournalEntries)
    expect(capped.some((entry) => entry.id === 'id-0')).toBe(false)
    expect(capped.at(-1)?.id).toBe('id-' + (maxJournalEntries + 4))
  })

  it('upserts by id and appends new entries', () => {
    const merged = mergeJournalEntries(
      [trade({ id: 'a', notes: 'old' }), trade({ id: 'b' })],
      [trade({ id: 'a', notes: 'new' }), trade({ id: 'c' })],
    )
    expect(merged.map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(merged[0].notes).toBe('new')
  })

  it('orders newest first with a deterministic id tie-break', () => {
    const rows = [
      trade({ id: 'b', exitTime: 2 }),
      trade({ id: 'a', exitTime: 2 }),
      trade({ id: 'c', exitTime: 3 }),
    ]
    expect(rows.slice().sort(compareJournalNewestFirst).map((entry) => entry.id)).toEqual([
      'c',
      'a',
      'b',
    ])
  })

  it('loads and saves safely when storage is unavailable', () => {
    expect(loadJournal()).toEqual([])
    expect(() => saveJournal([trade()])).not.toThrow()
  })
})

// ---------------------------------------------------------------------------
// Import from paper/replay accounts
// ---------------------------------------------------------------------------

describe('importing completed simulated trades', () => {
  it('imports one trade per closing fill and recovers the entry price', () => {
    const { entryFill, exitFill, orders } = roundTrip()
    const trades = tradesFromAccount(account({ fills: [entryFill, exitFill], orders }))
    expect(trades).toHaveLength(1)
    const imported = trades[0]
    expect(imported.source).toBe('paper')
    expect(imported.direction).toBe('long')
    expect(imported.entryPrice).toBe(100)
    expect(imported.exitPrice).toBe(110)
    expect(imported.entryTime).toBe(1_000)
    expect(imported.exitTime).toBe(2_000)
    expect(imported.qty).toBe(2)
    expect(imported.notional).toBe(200)
    expect(imported.pnl).toBe(20)
    expect(imported.fees).toBe(0.5)
    expect(imported.leverage).toBe(3)
    expect(imported.instrumentDisplay).toBe('BTC/USDT')
    expect(imported.accountId).toBe('acct-1')
    expect(imported.accountName).toBe('Paper account')
    // No funding payment is recorded, so the stored 0 is flagged as unknown.
    expect(imported.tags).toEqual([fundingUnavailableTag])
    expect(imported.notes).toBe('')
    expect(imported.origin).toEqual({
      kind: 'paper',
      fillIds: ['fill-00002'],
      positionId: 'pos-1',
      importedAt: expect.any(Number),
    })
  })

  it('tags replay accounts as replay and records the session id', () => {
    const { entryFill, exitFill, orders } = roundTrip()
    const replay = account({
      kind: 'replay',
      fills: [entryFill, exitFill],
      orders,
      replay: {
        sessionId: 'session-1',
        marketKey: instrument.key,
        interval: '1h',
        startedAt: 0,
        cursor: 2_000,
      },
    })
    const [imported] = tradesFromAccount(replay)
    expect(imported.source).toBe('replay')
    expect(imported.origin?.kind).toBe('replay')
    expect(imported.origin?.sessionId).toBe('session-1')
  })

  it('never imports a still-open position', () => {
    const { entryFill } = roundTrip()
    const open = account({
      fills: [entryFill],
      orders: [order({ id: 'ord-00001', parentPositionId: 'pos-1' })],
      positions: [position({ id: 'pos-1', qty: 2 })],
    })
    expect(tradesFromAccount(open)).toEqual([])
  })

  it('replays the historical basis for a partial close', () => {
    const entryFill = fill({
      id: 'fill-00001',
      orderId: 'ord-00001',
      time: 1_000,
      side: 'buy',
      price: 100,
      qty: 2,
      notional: 200,
    })
    const exitFill = fill({
      id: 'fill-00002',
      orderId: 'ord-00002',
      time: 2_000,
      side: 'sell',
      price: 110,
      qty: 1,
      notional: 110,
      fee: 0.1,
      referencePrice: 110,
      realizedPnl: 10,
      kind: 'reduce',
    })
    const [imported] = tradesFromAccount(
      account({
        fills: [entryFill, exitFill],
        orders: [
          order({ id: 'ord-00001', parentPositionId: 'pos-1' }),
          order({
            id: 'ord-00002',
            side: 'sell',
            reduceOnly: true,
            parentPositionId: 'pos-1',
          }),
        ],
        positions: [position({ id: 'pos-1', qty: 1, entryPrice: 100 })],
      }),
    )
    expect(imported.entryPrice).toBe(100)
    expect(imported.qty).toBe(1)
    expect(imported.pnl).toBe(10)
    expect(imported.direction).toBe('long')
  })

  it('keeps the basis that existed at an earlier partial close after the position grows', () => {
    // 2 @ 100 → close 1 @ 110 → add 2 @ 130 (basis becomes 120) → close 1 @ 140.
    // The account's current position only remembers the final 120 basis; the
    // first exit must keep the 100 basis it actually had at the time.
    const openFill = fill({
      id: 'fill-open',
      orderId: 'ord-open',
      time: 1_000,
      side: 'buy',
      price: 100,
      qty: 2,
      notional: 200,
      referencePrice: 100,
    })
    const firstClose = fill({
      id: 'fill-close-1',
      orderId: 'ord-close-1',
      time: 2_000,
      side: 'sell',
      price: 110,
      qty: 1,
      notional: 110,
      fee: 0.1,
      referencePrice: 110,
      // Deliberately not (110 - 100) * 1: the fill's booked PnL is kept verbatim.
      realizedPnl: 9.5,
      kind: 'reduce',
    })
    const addFill = fill({
      id: 'fill-add',
      orderId: 'ord-add',
      time: 3_000,
      side: 'buy',
      price: 130,
      qty: 2,
      notional: 260,
      referencePrice: 130,
    })
    const secondClose = fill({
      id: 'fill-close-2',
      orderId: 'ord-close-2',
      time: 4_000,
      side: 'sell',
      price: 140,
      qty: 1,
      notional: 140,
      fee: 0.1,
      referencePrice: 140,
      realizedPnl: 20,
      kind: 'reduce',
    })
    const desk = account({
      fills: [openFill, firstClose, addFill, secondClose],
      orders: [
        order({ id: 'ord-open', parentPositionId: 'pos-1' }),
        order({ id: 'ord-close-1', side: 'sell', reduceOnly: true, parentPositionId: 'pos-1' }),
        order({ id: 'ord-add', parentPositionId: 'pos-1' }),
        order({ id: 'ord-close-2', side: 'sell', reduceOnly: true, parentPositionId: 'pos-1' }),
      ],
      // The enlarged, current position: same as the old importer would have used
      // for both exits, which proves the earlier basis is no longer taken from it.
      positions: [position({ id: 'pos-1', qty: 2, entryPrice: 120, openedAt: 1_000 })],
    })
    const trades = tradesFromAccount(desk)
    expect(trades).toHaveLength(2)
    expect(trades[0]).toMatchObject({
      direction: 'long',
      entryPrice: 100,
      exitPrice: 110,
      qty: 1,
      entryTime: 1_000,
      exitTime: 2_000,
      pnl: 9.5,
    })
    // The later exit uses the weighted-average basis the increase actually built:
    // (100 × 1 + 130 × 2) / 3 = 120.
    expect(trades[1]).toMatchObject({
      direction: 'long',
      entryPrice: 120,
      exitPrice: 140,
      qty: 1,
      entryTime: 1_000,
      exitTime: 4_000,
      pnl: 20,
    })
    // Re-importing the same fills remains idempotent.
    const first = importFromDesk([desk], [])
    expect(first.added).toBe(2)
    expect(importFromDesk([desk], first.entries).added).toBe(0)
  })

  it('falls back to the recorded position basis when the opening fill is missing', () => {
    const trimmedClose = fill({
      id: 'fill-trimmed-close',
      orderId: 'ord-trimmed-close',
      time: 2_000,
      side: 'sell',
      price: 110,
      qty: 1,
      notional: 110,
      fee: 0.1,
      referencePrice: 110,
      realizedPnl: 10,
      kind: 'reduce',
    })
    const [imported] = tradesFromAccount(
      account({
        fills: [trimmedClose],
        orders: [
          order({ id: 'ord-trimmed-close', side: 'sell', reduceOnly: true, parentPositionId: 'pos-1' }),
        ],
        positions: [position({ id: 'pos-1', qty: 1, entryPrice: 105, openedAt: 900 })],
      }),
    )
    // Fill history is incomplete, so the saved position is the only honest basis.
    expect(imported.entryPrice).toBe(105)
    expect(imported.entryTime).toBe(900)
    expect(imported.tags).not.toContain(approxEntryTag)
  })

  it('splits a reversal into a closing trade and a new counter-trade', () => {
    const entryFill = fill({
      id: 'fill-00001',
      orderId: 'ord-00001',
      time: 1_000,
      side: 'buy',
      price: 100,
      qty: 1,
      notional: 100,
    })
    const reverseFill = fill({
      id: 'fill-00002',
      orderId: 'ord-00002',
      time: 2_000,
      side: 'sell',
      price: 110,
      qty: 2,
      notional: 220,
      fee: 0.1,
      referencePrice: 110,
      realizedPnl: 10,
      kind: 'reverse',
    })
    const coverFill = fill({
      id: 'fill-00003',
      orderId: 'ord-00003',
      time: 3_000,
      side: 'buy',
      price: 105,
      qty: 1,
      notional: 105,
      fee: 0.1,
      referencePrice: 105,
      realizedPnl: 5,
      kind: 'reduce',
    })
    const trades = tradesFromAccount(
      account({
        fills: [entryFill, reverseFill, coverFill],
        orders: [
          order({ id: 'ord-00001', parentPositionId: 'pos-1', leverage: 2 }),
          order({
            id: 'ord-00002',
            side: 'sell',
            reduceOnly: true,
            parentPositionId: 'pos-1',
            leverage: 2,
          }),
          order({ id: 'ord-00003', side: 'buy', reduceOnly: true, leverage: 2 }),
        ],
      }),
    )
    expect(trades).toHaveLength(2)
    expect(trades[0]).toMatchObject({
      direction: 'long',
      entryPrice: 100,
      exitPrice: 110,
      qty: 1,
      pnl: 10,
      exitTime: 2_000,
    })
    expect(trades[1]).toMatchObject({
      direction: 'short',
      entryPrice: 110,
      exitPrice: 105,
      qty: 1,
      pnl: 5,
      exitTime: 3_000,
    })
  })

  it('flags an unrecoverable entry price with a tag and a note', () => {
    const orphan = fill({
      id: 'fill-00009',
      orderId: 'missing-order',
      time: 2_000,
      side: 'sell',
      price: 110,
      qty: 1,
      notional: 110,
      fee: 0.05,
      referencePrice: 112,
      realizedPnl: 12,
      kind: 'reduce',
    })
    const [imported] = tradesFromAccount(account({ fills: [orphan] }))
    expect(imported.entryPrice).toBe(112)
    expect(imported.tags).toContain(approxEntryTag)
    expect(imported.tags).toEqual([approxEntryTag, fundingUnavailableTag])
    expect(imported.notes).toContain('could not be recovered')
    expect(imported.notes).toContain('112')
    expect(imported.pnl).toBe(12)
  })

  it('books recorded funding against the imported trade only', () => {
    const { entryFill, exitFill, orders } = roundTrip()
    const [imported] = tradesFromAccount(
      account({
        fills: [entryFill, exitFill],
        orders,
        funding: [
          {
            id: 'fund-00001',
            accountId: 'acct-1',
            positionId: 'pos-1',
            marketKey: instrument.key,
            time: 1_500,
            rate: 0.0001,
            amount: 0.25,
            markPrice: 105,
            source: 'historical',
          },
        ],
      }),
    )
    expect(imported.funding).toBe(0.25)
  })

  it('imports a round trip produced by the real paper engine', () => {
    const engine = PaperEngine.create('acct-engine', 'perp', 'USDT', 10_000, {
      ...defaultTradingConfig,
      makerFeeBps: 0,
      takerFeeBps: 0,
      slippageBps: 0,
    })
    engine.observePrice(instrument, { time: 1, price: 100, source: 'last' })
    expect(
      engine.place({
        instrument,
        side: 'buy',
        type: 'market',
        qty: 2,
        leverage: 2,
        now: 1_000,
      })?.ok,
    ).toBe(true)
    engine.observePrice(instrument, { time: 2, price: 110, source: 'last' })
    const open = engine.state.positions[0]
    expect(engine.closePosition(open.id, 1, 2_000)?.ok).toBe(true)
    const imported = tradesFromAccount({
      id: 'acct-engine',
      name: 'Engine account',
      mode: 'perp',
      currency: 'USDT',
      startingBalance: 10_000,
      kind: 'live',
      createdAt: 1,
      updatedAt: 2,
      state: engine.state,
    })
    expect(imported).toHaveLength(1)
    expect(imported[0]).toMatchObject({
      source: 'paper',
      direction: 'long',
      entryPrice: 100,
      exitPrice: 110,
      entryTime: 1_000,
      exitTime: 2_000,
      qty: 2,
      pnl: 20,
      leverage: 2,
      tags: [fundingUnavailableTag],
      notes: '',
    })
  })

  it('distinguishes unverified funding from a recorded zero funding cost', () => {
    const { entryFill, exitFill, orders } = roundTrip()
    // The engine only books funding from verified funding points. With none
    // recorded, the stored zero must be disclosed as unknown, not as a zero cost.
    const [unfunded] = tradesFromAccount(account({ fills: [entryFill, exitFill], orders }))
    expect(unfunded.funding).toBe(0)
    expect(unfunded.tags).toContain(fundingUnavailableTag)
    // A recorded funding payment is summed and the trade is not flagged.
    const [funded] = tradesFromAccount(
      account({
        fills: [entryFill, exitFill],
        orders,
        funding: [
          {
            id: 'fund-00001',
            accountId: 'acct-1',
            positionId: 'pos-1',
            marketKey: instrument.key,
            time: 1_500,
            rate: 0.0001,
            amount: -0.5,
            markPrice: 105,
            source: 'historical',
          },
        ],
      }),
    )
    expect(funded.funding).toBe(-0.5)
    expect(funded.tags).not.toContain(fundingUnavailableTag)
    expect(funded.tags).toEqual([])
  })

  it('keeps an import idempotent across repeated runs', () => {
    const { entryFill, exitFill, orders } = roundTrip()
    const paper = account({ fills: [entryFill, exitFill], orders })
    const manual = newManualTrade({ marketKey: instrument.key, instrumentDisplay: 'BTC/USDT' })
    const first = importFromDesk([paper], [manual])
    expect(first.added).toBe(1)
    expect(first.entries).toHaveLength(2)
    expect(first.entries[0].id).toBe(manual.id)
    const second = importFromDesk([paper], first.entries)
    expect(second.added).toBe(0)
    expect(second.entries).toHaveLength(2)
    // Rebuilding the same batch from scratch must produce the same entry id.
    const rebuild = importFromDesk([paper], [])
    expect(rebuild.entries[0].id).toBe(first.entries[1].id)
    expect(importKey(first.entries[1])).toBe('paper:fill-00002')
    expect(importKey(manual)).toBeUndefined()
  })

  it('keeps identically numbered fills from different accounts separate', () => {
    const first = roundTrip()
    const second = roundTrip()
    const a = account({ id: 'acct-a', fills: [first.entryFill, first.exitFill], orders: first.orders })
    const b = account({ id: 'acct-b', fills: [second.entryFill, second.exitFill], orders: second.orders })
    const { entries, added } = importFromDesk([a, b], [])
    expect(added).toBe(2)
    expect(entries).toHaveLength(2)
    expect(new Set(entries.map((entry) => entry.accountId))).toEqual(new Set(['acct-a', 'acct-b']))
  })

  it('caps imported history to the newest entries without touching manual rows', () => {
    const total = maxImportedEntries + 5
    const fills: Fill[] = []
    for (let index = 0; index < total; index += 1) {
      const time = 1_000 + index * 10
      fills.push(
        fill({
          id: 'open-' + index,
          time,
          side: 'buy',
          price: 100,
          qty: 1,
          notional: 100,
          kind: 'entry',
        }),
        fill({
          id: 'close-' + index,
          time: time + 5,
          side: 'sell',
          price: 101,
          qty: 1,
          notional: 101,
          referencePrice: 101,
          realizedPnl: 1,
          kind: 'reduce',
        }),
      )
    }
    const manual = newManualTrade({ marketKey: instrument.key, instrumentDisplay: 'BTC/USDT' })
    const { entries, added } = importFromDesk([account({ fills })], [manual])
    expect(added).toBe(maxImportedEntries)
    expect(entries).toHaveLength(maxImportedEntries + 1)
    const imported = entries.filter((entry) => entry.source !== 'manual')
    expect(imported).toHaveLength(maxImportedEntries)
    const newestExit = 1_000 + (total - 1) * 10 + 5
    const oldestExit = 1_005
    expect(imported.some((entry) => entry.exitTime === newestExit)).toBe(true)
    expect(imported.some((entry) => entry.exitTime === oldestExit)).toBe(false)
    expect(entries.some((entry) => entry.id === manual.id)).toBe(true)
  })
})

// ---------------------------------------------------------------------------
// Filtering
// ---------------------------------------------------------------------------

describe('journal filtering', () => {
  const rows = [
    trade({
      id: 'a',
      exitTime: 300,
      instrumentDisplay: 'BTC/USDT',
      strategy: 'breakout',
      tags: ['swing'],
      notes: 'clean breakout',
      pnl: 10,
      direction: 'long',
      source: 'manual',
      rating: 5,
    }),
    trade({
      id: 'b',
      exitTime: 200,
      marketKey: 'binance:perp:ETHUSDT',
      instrumentDisplay: 'ETH/USDT',
      strategy: 'mean reversion',
      tags: ['scalp'],
      notes: 'faded',
      pnl: -4,
      direction: 'short',
      source: 'paper',
    }),
    trade({
      id: 'c',
      exitTime: 100,
      marketKey: 'bybit:perp:SOLUSDT',
      instrumentDisplay: 'SOL/USDT',
      strategy: 'Breakout',
      tags: ['news'],
      notes: 'event',
      pnl: 0,
      direction: 'long',
      source: 'replay',
      rating: 4,
    }),
  ]

  it('returns everything newest first by default', () => {
    expect(filterJournal(rows).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
    expect(filterJournal(rows, {}).map((entry) => entry.id)).toEqual(['a', 'b', 'c'])
  })

  it('searches instrument, strategy, tags and notes case-insensitively', () => {
    expect(filterJournal(rows, { search: 'btc' }).map((entry) => entry.id)).toEqual(['a'])
    expect(filterJournal(rows, { search: 'BREAKOUT' }).map((entry) => entry.id)).toEqual(['a', 'c'])
    expect(filterJournal(rows, { search: 'faded' }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterJournal(rows, { search: 'news' }).map((entry) => entry.id)).toEqual(['c'])
    expect(filterJournal(rows, { search: 'btc swing' }).map((entry) => entry.id)).toEqual(['a'])
    expect(filterJournal(rows, { search: 'btc news' })).toEqual([])
    expect(filterJournal(rows, { search: 'zzz' })).toEqual([])
  })

  it('applies the structured filters', () => {
    expect(filterJournal(rows, { source: 'paper' }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterJournal(rows, { source: 'all' })).toHaveLength(3)
    expect(filterJournal(rows, { direction: 'short' }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterJournal(rows, { outcome: 'win' }).map((entry) => entry.id)).toEqual(['a'])
    expect(filterJournal(rows, { outcome: 'loss' }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterJournal(rows, { outcome: 'all' })).toHaveLength(3)
    expect(filterJournal(rows, { minRating: 4 }).map((entry) => entry.id)).toEqual(['a', 'c'])
    expect(filterJournal(rows, { strategy: 'breakout' }).map((entry) => entry.id)).toEqual([
      'a',
      'c',
    ])
    expect(filterJournal(rows, { tag: 'SCALP' }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterJournal(rows, { marketKey: 'bybit:perp:SOLUSDT' }).map((entry) => entry.id)).toEqual(
      ['c'],
    )
  })

  it('applies an inclusive exit-time window', () => {
    expect(filterJournal(rows, { from: 150, to: 250 }).map((entry) => entry.id)).toEqual(['b'])
    expect(filterJournal(rows, { from: 300 }).map((entry) => entry.id)).toEqual(['a'])
    expect(filterJournal(rows, { to: 100 }).map((entry) => entry.id)).toEqual(['c'])
  })

  it('exposes dropdown values deterministically', () => {
    expect(journalStrategies(rows)).toEqual(['breakout', 'mean reversion'])
    expect(journalTags(rows)).toEqual(['news', 'scalp', 'swing'])
    expect(journalMarkets(rows)).toEqual([
      { key: 'binance:perp:BTCUSDT', display: 'BTC/USDT' },
      { key: 'binance:perp:ETHUSDT', display: 'ETH/USDT' },
      { key: 'bybit:perp:SOLUSDT', display: 'SOL/USDT' },
    ])
  })
})

// ---------------------------------------------------------------------------
// CSV and JSON transfer
// ---------------------------------------------------------------------------

describe('journal transfer', () => {
  it('exports a stable CSV header', () => {
    expect(toJournalCsv([]).trim()).toBe(journalCsvHeader.join(','))
  })

  it('round-trips CSV values including quoted commas, quotes and newlines', () => {
    const original = newManualTrade({
      marketKey: 'binance:perp:BTCUSDT',
      instrumentDisplay: 'BTC/USDT',
      accountName: 'Paper account',
      direction: 'short',
      entryTime: Date.UTC(2024, 0, 1, 0, 0, 0),
      exitTime: Date.UTC(2024, 0, 1, 2, 0, 0),
      entryPrice: 100.5,
      exitPrice: 97.25,
      qty: 0.123,
      fees: 0.42,
      pnl: 0.4,
      strategy: 'mean reversion',
      tags: ['swing', 'news'],
      rating: 4,
      notes: 'line one, with "quotes"\r\nand a second line',
    })
    const parsed = parseJournalCsv(toJournalCsv([original]))
    expect(parsed).toHaveLength(1)
    const round = parsed[0]
    expect(round.id).toBe(original.id)
    expect(round.source).toBe(original.source)
    expect(round.accountName).toBe('Paper account')
    expect(round.instrumentDisplay).toBe('BTC/USDT')
    expect(round.direction).toBe('short')
    expect(round.entryTime).toBe(original.entryTime)
    expect(round.exitTime).toBe(original.exitTime)
    expect(round.entryPrice).toBe(100.5)
    expect(round.exitPrice).toBe(97.25)
    expect(round.qty).toBe(0.123)
    expect(round.fees).toBe(0.42)
    expect(round.pnl).toBe(0.4)
    expect(round.pnlPct).toBe(original.pnlPct)
    expect(round.strategy).toBe('mean reversion')
    expect(round.tags).toEqual(['swing', 'news'])
    expect(round.rating).toBe(4)
    expect(round.notes).toBe('line one, with "quotes"\r\nand a second line')
    // CSV cannot carry the provider market identity; the display is authoritative.
    expect(round.marketKey).toBe('import:BTC/USDT')
  })

  it('tolerates a BOM and mixed CRLF line endings', () => {
    const text = '\uFEFF' + toJournalCsv([trade()])
    expect(parseJournalCsv(text)).toHaveLength(1)
    const lf = toJournalCsv([trade()]).replace(/\r\n/g, '\n')
    expect(parseJournalCsv(lf)).toHaveLength(1)
  })

  it('drops malformed CSV rows and keeps valid ones', () => {
    const valid = toJournalCsv([trade()])
    const validRow = valid.trim().split('\r\n')[1]
    const header = journalCsvHeader.join(',')
    const fields = validRow.split(',')
    expect(fields).toHaveLength(journalCsvHeader.length)
    const rowWith = (index: number, value: string) => {
      const copy = [...fields]
      copy[index] = value
      return copy.join(',')
    }
    const text = [
      header,
      rowWith(7, 'abc'), // entryPrice
      rowWith(0, ''), // id
      rowWith(1, 'backtest'), // source
      rowWith(4, 'sideways'), // direction
      rowWith(4, 'flat'),
      validRow,
    ].join('\r\n')
    const parsed = parseJournalCsv(text)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].id).toBe('trade-1')
    expect(parseJournalCsv('')).toEqual([])
    expect(parseJournalCsv('not,a,journal')).toEqual([])
  })

  it('round-trips the lossless JSON journal format', () => {
    const entries = [
      trade({ origin: { kind: 'paper', fillIds: ['fill-7'], positionId: 'pos-1', importedAt: 9 } }),
      trade({ id: 'second', direction: 'short', pnl: -4 }),
    ]
    const parsed = parseJournalJson(toJournalJson(entries))
    expect(parsed).toEqual(entries)
  })

  it('validates the JSON envelope and drops corrupt rows', () => {
    expect(() => parseJournalJson('{oops')).toThrow()
    expect(() => parseJournalJson(JSON.stringify({ format: 'something-else', entries: [] }))).toThrow()
    const document = JSON.stringify({
      format: 'heartchart-journal/1',
      entries: [trade(), { ...trade(), id: 'broken', pnl: null }],
      exportedAt: Date.now(),
    })
    const parsed = parseJournalJson(document)
    expect(parsed).toHaveLength(1)
    expect(parsed[0].id).toBe('trade-1')
    expect(typeof downloadJournal).toBe('function')
  })
})

// ---------------------------------------------------------------------------
// Screenshot storage
// ---------------------------------------------------------------------------

describe('journal screenshots', () => {
  const hasIndexedDb = typeof indexedDB !== 'undefined'

  it('measures base64 data URL payloads', () => {
    expect(dataUrlBytes('data:image/png;base64,AAAA')).toBe(3)
    expect(dataUrlBytes('data:image/png;base64,AAA=')).toBe(2)
    expect(dataUrlBytes('data:image/png;base64,AA==')).toBe(1)
    expect(dataUrlBytes('data:image/png;base64,')).toBe(0)
    expect(dataUrlBytes('not-a-data-url')).toBe(0)
    expect(dataUrlBytes('')).toBe(0)
  })

  it('enforces the documented 2 MB limit', () => {
    expect(maxScreenshotBytes).toBe(2 * 1024 * 1024)
    expect(isDataUrlWithinLimit('data:image/png;base64,AAAA')).toBe(true)
    const oversize = 'data:image/png;base64,' + 'A'.repeat(3_000_000)
    expect(dataUrlBytes(oversize)).toBeGreaterThan(maxScreenshotBytes)
    expect(isDataUrlWithinLimit(oversize)).toBe(false)
  })

  it('rejects invalid and oversized screenshots with clear errors', async () => {
    await expect(putScreenshot('', 'data:image/png;base64,AAAA')).rejects.toThrow(/non-empty key/)
    await expect(putScreenshot('shot', 'not-a-data-url')).rejects.toThrow(/data URL/)
    await expect(
      putScreenshot('shot', 'data:image/png;base64,' + 'A'.repeat(3_000_000)),
    ).rejects.toThrow(/2 MB journal limit/)
    await expect(
      replaceScreenshots({ shot: 'data:image/png;base64,' + 'A'.repeat(3_000_000) }),
    ).rejects.toThrow(/2 MB journal limit/)
  })

  it.skipIf(hasIndexedDb)('degrades gracefully without IndexedDB', async () => {
    expect(await putScreenshot('shot', 'data:image/png;base64,AAAA')).toBe(false)
    expect(await getScreenshot('shot')).toBeUndefined()
    expect(await deleteScreenshot('shot')).toBe(false)
    expect(await listScreenshotKeys()).toEqual([])
    expect(await exportScreenshots()).toEqual({})
    expect(await replaceScreenshots({})).toBe(false)
  })
})
