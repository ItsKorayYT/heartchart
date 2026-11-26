import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Instrument } from '../../src/lib/exchanges/types'
import type { Fill, InstrumentSnapshot, PaperAccount, Position } from '../../src/lib/trading/types'
import { emptyState } from '../../src/lib/trading/types'
import {
  instrumentSnapshot,
  loadAccounts,
  maxPersistedFills,
  parseAccount,
  parseEngineState,
  saveAccounts,
  storageKeys,
} from '../../src/lib/trading/store'
import { tradeLevelsFor, tradeMarkersFor, trackedMarkets } from '../../src/lib/trading/presentation'
import { parseBackup } from '../../src/lib/backup'
import { PaperEngine } from '../../src/lib/trading/engine'

// ---------------------------------------------------------------------------
// localStorage stub (mirrors tests/unit/desk.test.ts)
// ---------------------------------------------------------------------------
let store: Map<string, string>
beforeEach(() => {
  store = new Map()
  const storage = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === 'length') return store.size
        if (prop === 'getItem') return (key: string) => store.get(String(key)) ?? null
        if (prop === 'setItem')
          return (key: string, value: string) => store.set(String(key), String(value))
        if (prop === 'removeItem') return (key: string) => store.delete(String(key))
        if (prop === 'clear') return () => store.clear()
        if (prop === 'key') return (index: number) => [...store.keys()][index] ?? null
        return store.get(String(prop))
      },
      set(_target, prop, value) {
        store.set(String(prop), String(value))
        return true
      },
      deleteProperty(_target, prop) {
        store.delete(String(prop))
        return true
      },
    },
  )
  vi.stubGlobal('localStorage', storage)
})

const marketKey = 'binance:perp:BTCUSDT'

function instrument(overrides: Partial<Instrument> = {}): Instrument {
  return {
    key: marketKey,
    exchange: 'binance',
    type: 'perp',
    symbol: 'BTCUSDT',
    base: 'BTC',
    quote: 'USDT',
    display: 'BTC/USDT',
    pricePrecision: 1,
    sizePrecision: 3,
    tickSize: 0.1,
    stepSize: 0.001,
    contractSize: 1,
    maxLeverage: 50,
    fundingIntervalHours: 8,
    timeframes: ['1m', '1h'],
    ...overrides,
  }
}

function snapshot(): InstrumentSnapshot {
  return instrumentSnapshot(instrument())
}

function accountWith(fills: Fill[], positions: Position[] = []): PaperAccount {
  const state = emptyState('acc-1', 'perp', 'USDT', 10_000)
  return {
    id: 'acc-1',
    name: 'Paper account',
    mode: 'perp',
    currency: 'USDT',
    startingBalance: 10_000,
    kind: 'live',
    createdAt: 1,
    updatedAt: 1,
    state: { ...state, fills, positions },
  }
}

function fill(id: string): Fill {
  return {
    id,
    accountId: 'acc-1',
    orderId: 'ord-1',
    marketKey,
    time: 1_000,
    side: 'sell',
    price: 100,
    qty: 1,
    notional: 100,
    fee: 0.05,
    feeRole: 'taker',
    slippageBps: 0,
    referencePrice: 100,
    priceSource: 'last',
    realizedPnl: 5,
    kind: 'reduce',
  }
}

describe('instrument snapshots', () => {
  it('freezes the metadata a simulation needs', () => {
    const frozen = instrumentSnapshot(instrument())
    expect(frozen.key).toBe(marketKey)
    expect(frozen.tickSize).toBe(0.1)
    expect(frozen.stepSize).toBe(0.001)
    expect(frozen.maxLeverage).toBe(50)
    expect(frozen.display).toBe('BTC/USDT')
  })

  it('derives a fallback tick and step when a provider reports none', () => {
    const frozen = instrumentSnapshot(
      instrument({ tickSize: 0, stepSize: 0, pricePrecision: 2, sizePrecision: 4 }),
    )
    expect(frozen.tickSize).toBeCloseTo(0.01, 12)
    expect(frozen.stepSize).toBeCloseTo(0.0001, 12)
  })

  it('never returns a zero tick size for a magnitude-derived precision', () => {
    const frozen = instrumentSnapshot(instrument({ tickSize: 0, pricePrecision: -1 }))
    expect(frozen.tickSize).toBeGreaterThan(0)
  })
})

describe('account persistence', () => {
  it('round-trips an account through storage', () => {
    const account = accountWith([fill('f1')])
    saveAccounts([account])
    const loaded = loadAccounts()
    expect(loaded).toHaveLength(1)
    expect(loaded[0].id).toBe('acc-1')
    expect(loaded[0].state.fills).toHaveLength(1)
    expect(loaded[0].state.balance).toBe(10_000)
  })

  it('drops records that cannot be trusted instead of inventing values', () => {
    store.set(
      'heartchart.v1.' + storageKeys.accounts,
      JSON.stringify([
        { id: 'ok', name: 'A', mode: 'perp', currency: 'USDT', startingBalance: 100 },
        { id: '', mode: 'perp', currency: 'USDT' },
        { id: 'bad-mode', mode: 'margin', currency: 'USDT' },
        { id: 'bad-currency', mode: 'spot', currency: 'XYZ' },
        null,
        'nope',
      ]),
    )
    const loaded = loadAccounts()
    expect(loaded.map((account) => account.id)).toEqual(['ok'])
  })

  it('keeps an account whose market no longer exists', () => {
    const state = emptyState('acc-1', 'perp', 'USDT', 10_000)
    const removed: InstrumentSnapshot = {
      ...snapshot(),
      key: 'removed-provider:perp:ZZZUSDT',
      exchange: 'binance',
      base: 'ZZZ',
      display: 'ZZZ/USDT',
    }
    state.instruments[removed.key] = removed
    state.positions = [
      {
        id: 'pos-1',
        accountId: 'acc-1',
        instrument: removed,
        side: 'long',
        qty: 1,
        entryPrice: 10,
        leverage: 1,
        marginMode: 'isolated',
        initialMargin: 10,
        maintenanceMargin: 0,
        liquidationPrice: 0,
        realizedPnl: 0,
        fees: 0,
        funding: 0,
        openedAt: 1,
        updatedAt: 1,
      },
    ]
    saveAccounts([{ ...accountWith([]), state }])
    const loaded = loadAccounts()
    expect(loaded[0].state.positions[0].instrument.display).toBe('ZZZ/USDT')
    expect(loaded[0].state.instruments[removed.key].display).toBe('ZZZ/USDT')
  })

  it('keeps the persisted history bounded without breaking ledger totals', () => {
    const fills = Array.from({ length: maxPersistedFills + 12 }, (_, index) => fill('f' + index))
    const account = accountWith(fills)
    account.state.balance = 9_500
    account.state.realizedPnl = 123
    saveAccounts([account])
    const loaded = loadAccounts()
    expect(loaded[0].state.fills).toHaveLength(maxPersistedFills)
    expect(loaded[0].state.fills[0].id).toBe('f12')
    expect(loaded[0].state.balance).toBe(9_500)
    expect(loaded[0].state.realizedPnl).toBe(123)
  })

  it('restores positions and orders from a serialised engine state', () => {
    const engine = PaperEngine.create('acc-1', 'perp', 'USDT', 1_000)
    engine.observePrice(snapshot(), { time: 1, price: 100, source: 'last' })
    engine.place({ instrument: snapshot(), side: 'buy', type: 'market', qty: 1, leverage: 1, now: 2 })
    engine.place({
      instrument: snapshot(),
      side: 'buy',
      type: 'limit',
      qty: 1,
      limitPrice: 80,
      leverage: 1,
      now: 2,
    })
    const parsed = parseEngineState(
      JSON.parse(JSON.stringify(engine.state)),
      'acc-1',
      'perp',
      'USDT',
    )
    expect(parsed.positions).toHaveLength(1)
    expect(parsed.orders).toHaveLength(2)
    expect(parsed.startingBalance).toBe(1_000)
    expect(parsed.config.takerFeeBps).toBe(
      JSON.parse(JSON.stringify(engine.state)).config.takerFeeBps,
    )
  })

  it('refuses malformed engine state and falls back to an empty account', () => {
    const parsed = parseEngineState({ balance: 'nope', positions: 'x' }, 'acc', 'spot', 'USD')
    expect(parsed.balance).toBe(10_000)
    expect(parsed.positions).toEqual([])
    expect(parsed.mode).toBe('spot')
  })

  it('parses an account from a backup round trip', () => {
    const account = accountWith([fill('f1')])
    const parsed = parseAccount(JSON.parse(JSON.stringify(account)))
    expect(parsed?.id).toBe('acc-1')
    expect(parsed?.state.fills).toHaveLength(1)
  })
})

describe('chart presentation', () => {
  function engineWithTrade() {
    const engine = PaperEngine.create('acc-1', 'perp', 'USDT', 10_000)
    engine.observePrice(snapshot(), { time: 1, price: 100, source: 'last' })
    engine.place({ instrument: snapshot(), side: 'buy', type: 'market', qty: 1, leverage: 10, now: 2 })
    return engine
  }

  it('projects the entry, liquidation and protective orders onto the chart', () => {
    const engine = engineWithTrade()
    const position = engine.state.positions[0]
    engine.place({
      instrument: snapshot(),
      side: 'sell',
      type: 'stop-market',
      role: 'stop-loss',
      qty: 1,
      triggerPrice: 95,
      reduceOnly: true,
      parentPositionId: position.id,
      now: 3,
    })
    engine.place({
      instrument: snapshot(),
      side: 'sell',
      type: 'stop-market',
      role: 'take-profit',
      qty: 1,
      triggerPrice: 105,
      reduceOnly: true,
      parentPositionId: position.id,
      now: 3,
    })
    const levels = tradeLevelsFor(engine.state, marketKey, 1)
    const kinds = levels.map((level) => level.kind)
    expect(kinds).toContain('entry')
    expect(kinds).toContain('stop')
    expect(kinds).toContain('target')
    expect(kinds).toContain('liquidation')
    expect(levels.filter((level) => level.editable)).toHaveLength(2)
    // Sorted by price descending for stable rendering.
    expect(levels.map((level) => level.price)).toEqual(
      [...levels.map((level) => level.price)].sort((a, b) => b - a),
    )
  })

  it('ignores other markets and inactive orders', () => {
    const engine = engineWithTrade()
    engine.cancelAll(undefined, 'test', 9)
    const other = tradeLevelsFor(engine.state, 'bybit:perp:ETHUSDT', 2)
    expect(other.every((level) => level.kind === 'entry' || level.kind === 'liquidation')).toBe(true)
  })

  it('derives trade markers from executed fills', () => {
    const engine = engineWithTrade()
    engine.advance(snapshot(), { timestamp: 3_600_000, open: 100, high: 110, low: 100, close: 110 })
    engine.closePosition(engine.state.positions[0].id, 1, 7_200_000)
    const markers = tradeMarkersFor(engine.state, marketKey)
    expect(markers).toHaveLength(2)
    expect(markers[1].kind).toBe('exit')
    expect(markers[0].side).toBe('buy')
  })

  it('tracks the markets a live account still needs prices for', () => {
    const engine = engineWithTrade()
    expect(trackedMarkets(engine.state)).toEqual([marketKey])
    engine.closePosition(engine.state.positions[0].id, 1, 5)
    expect(trackedMarkets(engine.state)).toEqual([])
  })
})

describe('backup compatibility', () => {
  const base = {
    format: 'heartchart/1',
    preferences: {},
    history: {},
  }

  it('accepts a backup that carries simulated trading data', () => {
    const account = accountWith([fill('f1')])
    const parsed = parseBackup({
      ...base,
      preferences: {
        paperTradingAccounts: [JSON.parse(JSON.stringify(account))],
        tradingPreferences: { defaultMode: 'perp', defaultCurrency: 'USDT' },
        replayPracticeSessions: [],
        backtestStrategies: [{ id: 's1', name: 'EMA cross' }],
        backtestRuns: [{ id: 'r1', metrics: { returnPct: 1 } }],
        journalEntries: [
          {
            id: 'j1',
            source: 'paper',
            marketKey,
            instrumentDisplay: 'BTC/USDT',
            direction: 'long',
            entryTime: 1,
            exitTime: 2,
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
            createdAt: 1,
            updatedAt: 1,
          },
        ],
      },
    })
    expect(parsed.preferences.paperTradingAccounts).toHaveLength(1)
    expect(parsed.screenshots).toBeUndefined()
  })

  it('accepts and validates trade screenshots', () => {
    const dataUrl = 'data:image/png;base64,' + 'A'.repeat(64)
    const parsed = parseBackup({ ...base, screenshots: { 'shot-1': dataUrl } })
    expect(parsed.screenshots?.['shot-1']).toBe(dataUrl)
  })

  it('rejects a corrupt screenshot payload', () => {
    expect(() => parseBackup({ ...base, screenshots: { 'shot-1': 'not-a-data-url' } })).toThrow(
      /screenshot/i,
    )
    expect(() =>
      parseBackup({ ...base, screenshots: { '../etc/passwd': 'data:image/png;base64,QQ==' } }),
    ).toThrow(/screenshot/i)
  })

  it('rejects a corrupt paper account instead of restoring an invented one', () => {
    expect(() =>
      parseBackup({
        ...base,
        preferences: { paperTradingAccounts: [{ id: 'x', mode: 'margin', currency: 'USDT' }] },
      }),
    ).toThrow(/paper trading accounts/i)
  })

  it('rejects a corrupt journal entry', () => {
    expect(() =>
      parseBackup({
        ...base,
        preferences: { journalEntries: [{ id: 'j1', source: 'paper', pnl: Number.NaN }] },
      }),
    ).toThrow(/journal entries/i)
  })

  it('keeps older backups without trading keys valid', () => {
    const parsed = parseBackup({ ...base, preferences: { alerts: [] } })
    expect(parsed.preferences.alerts).toEqual([])
    expect(parsed.screenshots).toBeUndefined()
  })
})
