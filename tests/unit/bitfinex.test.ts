import { afterEach, describe, expect, it, vi } from 'vitest'

import type { MarketStats, OrderBook, Trade } from '../../src/lib/exchanges/types'
import type { Candle } from '../../src/lib/market'

import pairInfo from '../fixtures/providers/bitfinex/01-conf-pair-info.json'
import listsTickers from '../fixtures/providers/bitfinex/02-conf-lists-tickers.json'
import tickerDeriv from '../fixtures/providers/bitfinex/02b-ticker-deriv.json'
import candlesFixture from '../fixtures/providers/bitfinex/03-candles.json'
import tradesFixture from '../fixtures/providers/bitfinex/04-trades.json'
import bookFixture from '../fixtures/providers/bitfinex/05-book.json'
import derivStatus from '../fixtures/providers/bitfinex/06-deriv-status.json'
import derivHistory from '../fixtures/providers/bitfinex/07-deriv-status-history.json'
import wsFrames from '../fixtures/providers/bitfinex/10-ws-frames.json'

import {
  BitfinexProvider,
  bitfinexBookLength,
  bitfinexBrowserAccessError,
  bitfinexInterval,
  bitfinexIntervals,
  bitfinexWebSocketUrl,
  divisionSymbol,
  parseBitfinexBook,
  parseBitfinexBookLevel,
  parseBitfinexCandles,
  parseBitfinexDerivHistory,
  parseBitfinexDiscovery,
  parseBitfinexStatusDeriv,
  parseBitfinexStatusDerivRow,
  parseBitfinexSymbol,
  parseBitfinexTicker,
  parseBitfinexTickers,
  parseBitfinexWsTrades,
} from '../../src/lib/exchanges/bitfinex'

const signal = () => new AbortController().signal

afterEach(() => vi.unstubAllGlobals())

/**
 * Minimal WebSocket stand-in: it records the frames the feed sends and lets the
 * test deliver server frames, so WS v2 routing is covered without a network.
 */
class FakeSocket {
  static instances: FakeSocket[] = []
  readyState = 0
  sent: unknown[] = []
  onopen: (() => void) | null = null
  onmessage: ((event: { data: string }) => void) | null = null
  onerror: (() => void) | null = null
  onclose: (() => void) | null = null
  constructor(public url: string) {
    FakeSocket.instances.push(this)
  }
  send(data: string) {
    this.sent.push(JSON.parse(data))
  }
  close() {
    this.readyState = 3
  }
  open() {
    this.readyState = 1
    this.onopen?.()
  }
  emit(frame: unknown) {
    this.onmessage?.({ data: JSON.stringify(frame) })
  }
}


describe('symbol parsing', () => {
  it('splits concatenated and colon-separated spot pair names', () => {
    expect(divisionSymbol('BTCUSD')).toEqual({ base: 'BTC', quote: 'USD' })
    expect(divisionSymbol('ADABTC')).toEqual({ base: 'ADA', quote: 'BTC' })
    // Bitfinex names USDt `UST`; the raw quote code is preserved.
    expect(divisionSymbol('ADAUST')).toEqual({ base: 'ADA', quote: 'UST' })
    expect(divisionSymbol('AAVE:USD')).toEqual({ base: 'AAVE', quote: 'USD' })
    expect(divisionSymbol('BTC:XAUT')).toEqual({ base: 'BTC', quote: 'XAUT' })
  })

  it('distinguishes spot wire symbols from derivative wire symbols', () => {
    expect(parseBitfinexSymbol('tBTCUSD')).toMatchObject({
      wire: 'tBTCUSD',
      pair: 'BTCUSD',
      type: 'spot',
      base: 'BTC',
      quote: 'USD',
      quoteCode: 'USD',
    })
    // The bare pair form returned by the config endpoints is accepted too.
    expect(parseBitfinexSymbol('BTCUSD')).toMatchObject({ wire: 'tBTCUSD' })

    const perp = parseBitfinexSymbol('tBTCF0:USTF0')
    expect(perp).toMatchObject({
      wire: 'tBTCF0:USTF0',
      pair: 'BTCF0:USTF0',
      type: 'perp',
      base: 'BTC',
      quote: 'USDT',
      quoteCode: 'UST',
      underlying: 'BTC',
      statusKey: 'deriv:tBTCF0:USTF0',
    })
    expect(parseBitfinexSymbol('')).toBeUndefined()
  })
})

describe('discovery normalisation', () => {
  const spotPairs = (pairInfo.pub_info_pair as unknown[][]).map((row) => row[0])
  const futuresPairs = (pairInfo.pub_info_pair_futures as unknown[][]).map(
    (row) => row[0],
  )
  const instruments = parseBitfinexDiscovery(
    spotPairs,
    pairInfo.pub_info_pair,
    futuresPairs,
    pairInfo.pub_info_pair_futures,
  )
  const byKey = new Map(instruments.map((instrument) => [instrument.key, instrument]))

  it('splits spot pairs from perpetual contracts with exact wire symbols', () => {
    expect(instruments).toHaveLength(8)
    expect(instruments.filter((i) => i.type === 'spot')).toHaveLength(4)
    expect(instruments.filter((i) => i.type === 'perp')).toHaveLength(4)
    // The real config list endpoint wraps the array in one outer array.
    const wrapped = parseBitfinexDiscovery(
      [listsTickers.pub_list_pair_exchange_first20],
      pairInfo.pub_info_pair,
      [futuresPairs],
      pairInfo.pub_info_pair_futures,
    )
    expect(wrapped.filter((i) => i.type === 'spot')).toHaveLength(
      listsTickers.pub_list_pair_exchange_first20.length,
    )

    const btc = byKey.get('bitfinex:spot:BTCUSD')!
    expect(btc).toMatchObject({
      type: 'spot',
      symbol: 'BTCUSD',
      apiSymbol: 'tBTCUSD',
      streamSymbol: 'tBTCUSD',
      base: 'BTC',
      quote: 'USD',
      volumeSemantics: 'base',
      assetClass: 'crypto',
      instrumentType: 'Spot pair',
      listingExchange: 'Bitfinex',
      timezone: 'UTC',
      sessionId: 'crypto',
      latency: 'realtime',
      adjustment: 'unadjusted',
    })
  })

  it('never fabricates price precision but derives quantity context from MIN_ORDER_SIZE', () => {
    const btc = byKey.get('bitfinex:spot:BTCUSD')!
    // v2 publishes no tick size, so display precision stays magnitude-derived.
    expect(btc.pricePrecision).toBe(-1)
    expect(btc.tickSize).toBe(0)
    // 0.00004 implies at least five quantity decimals; documented lower bound.
    expect(btc.sizePrecision).toBe(5)
    expect(btc.stepSize).toBeCloseTo(0.00001)
    // Margin metadata maps to verified leverage: 0.1 initial margin = 10x.
    expect(btc.maxLeverage).toBe(10)
    expect(byKey.get('bitfinex:spot:ETHUSD')!.maxLeverage).toBe(5)
    expect(byKey.get('bitfinex:spot:ADABTC')!.maxLeverage).toBe(3)
    expect(byKey.get('bitfinex:spot:BTC:XAUT')!.maxLeverage).toBeUndefined()
  })

  it('maps derivative metadata, 8h funding and contract volume semantics', () => {
    const perp = byKey.get('bitfinex:perp:BTCF0:USTF0')!
    expect(perp).toMatchObject({
      type: 'perp',
      symbol: 'BTCF0:USTF0',
      apiSymbol: 'tBTCF0:USTF0',
      streamSymbol: 'tBTCF0:USTF0',
      base: 'BTC',
      quote: 'USDT',
      volumeSemantics: 'contracts',
      derivative: true,
      underlying: 'BTC',
      instrumentType: 'Perpetual swap',
      executionVenue: 'Bitfinex Derivatives',
    })
    expect(perp.pricePrecision).toBe(-1)
    expect(perp.maxLeverage).toBe(100)
    expect(perp.fundingIntervalHours).toBe(8)
    expect(perp.timeframes).toEqual(bitfinexIntervals)
    expect(byKey.get('bitfinex:perp:EURF0:USTF0')!.quote).toBe('USDT')
  })
})

describe('candles', () => {
  it('reads [MTS, OPEN, CLOSE, HIGH, LOW, VOL] in the correct order', () => {
    const candles = parseBitfinexCandles(candlesFixture.spot_1h_tBTCUSD)
    expect(candles).toHaveLength(3)
    // Fixture rows are newest-first; the parser normalises to ascending.
    const first = candles[0]
    expect(first.timestamp).toBe(1795626000000)
    expect(first.open).toBe(58622)
    expect(first.close).toBe(59626) // index 2, not high
    expect(first.high).toBe(59979) // index 3, not low
    expect(first.low).toBe(58480)
    expect(first.volume).toBeCloseTo(52.09880252)
    expect(candles.at(-1)!.timestamp).toBe(1795633200000)
    expect(candles.at(-1)!.close).toBe(60030)
  })

  it('parses derivative and daily candles with the same row order', () => {
    const perp = parseBitfinexCandles(candlesFixture.perp_1h_tBTCF0_USTF0)
    expect(perp).toHaveLength(3)
    expect(perp[0].open).toBe(58657)
    expect(perp[0].close).toBe(59667)
    expect(perp[0].high).toBe(60035)
    expect(perp[0].low).toBe(58513)

    const daily = parseBitfinexCandles(candlesFixture.daily_1D_tBTCUSD)
    expect(daily.map((candle) => candle.timestamp)).toEqual([
      1795478400000, 1795564800000,
    ])
    expect(daily[0].close).toBe(59850)
    expect(daily[0].high).toBe(61715)
  })

  it('parses a WebSocket candle snapshot and single-bar update', () => {
    const snapshot = parseBitfinexCandles(wsFrames.candle_snapshot.first2)
    expect(snapshot.map((candle) => candle.timestamp)).toEqual([
      1795629600000, 1795633200000,
    ])
    expect(snapshot.at(-1)!.close).toBe(60006)
    expect(snapshot.at(-1)!.high).toBe(60072)

    const update = parseBitfinexCandles([wsFrames.candle_update[1]])
    expect(update).toHaveLength(1)
    expect(update[0].close).toBe(59994)
    expect(update[0].high).toBe(60072)
  })

  it('exposes the verified native timeframe map', () => {
    expect(bitfinexInterval['1d']).toBe('1D')
    expect(bitfinexInterval['1w']).toBe('1W')
    expect(bitfinexInterval['14d']).toBe('14D')
    expect(bitfinexInterval['1M']).toBe('1M')
    expect(bitfinexIntervals).not.toContain('3m')
    expect(bitfinexIntervals).not.toContain('4h')
    expect(bitfinexIntervals).not.toContain('3d')
    expect(bitfinexIntervals).toContain('3h')
  })
})

describe('tickers', () => {
  it('maps the 11-field spot ticker without using FIRST_TRADE as a timestamp', () => {
    const stats = parseBitfinexTicker(listsTickers.ticker_spot_tBTCUSD, 1234)!
    expect(stats).toMatchObject({
      bidPrice: 60028,
      askPrice: 60045,
      price: 60030,
      high24h: 60132,
      low24h: 57336,
      updatedAt: 1234,
    })
    expect(stats.midPrice).toBeCloseTo((60028 + 60045) / 2)
    expect(stats.baseVolume24h).toBeCloseTo(1292.03038346)
    expect(stats.changePct).toBeCloseTo(-0.124782)
    // CHANGE is absolute, so the previous price is derived, not invented.
    expect(stats.prevDayPrice).toBe(60105)
  })

  it('uses the identical layout for derivative tickers', () => {
    const stats = parseBitfinexTicker(tickerDeriv.raw, 7)!
    expect(stats.price).toBe(60092)
    expect(stats.bidPrice).toBe(60088)
    expect(stats.askPrice).toBe(60101)
    expect(stats.baseVolume24h).toBeCloseTo(1469.17157024)
    expect(stats.updatedAt).toBe(7)
    // The perp ticker carries no funding/OI fields.
    expect(stats.fundingRate).toBeUndefined()
    expect(stats.openInterest).toBeUndefined()
  })

  it('parses a batched tickers?symbols= response (flat and nested rows)', () => {
    // The real endpoint returns [SYMBOL, BID, BID_SIZE, …] flat rows.
    const flat = ['tBTCUSD', ...listsTickers.ticker_spot_tBTCUSD]
    const batch = parseBitfinexTickers([flat], 99)
    expect(batch.get('tBTCUSD')?.price).toBe(60030)
    expect(batch.get('tBTCUSD')?.baseVolume24h).toBeCloseTo(1292.03038346)
    expect(batch.get('tBTCUSD')?.updatedAt).toBe(99)
    // The nested capture form is accepted as well.
    const nested = parseBitfinexTickers(
      [['tBTCUSD', listsTickers.ticker_spot_tBTCUSD]],
      1,
    )
    expect(nested.get('tBTCUSD')?.price).toBe(60030)
    expect(parseBitfinexTickers([]).size).toBe(0)
  })
})

describe('order book', () => {
  it('treats a negative amount as an ask and keeps aggregation counts', () => {
    const rows = [
      ...bookFixture.P0_tBTCUSD,
      [60010, 2, -0.5], // ask side, sign convention from the research doc
      [60020, 0, 0], // COUNT 0 removes a level, never part of a snapshot
    ]
    const book = parseBitfinexBook(rows, 42)
    expect(book.time).toBe(42)
    expect(book.bids.map((level) => level.price)).toEqual([
      59980, 59975, 59971, 59970,
    ])
    expect(book.bids[0].size).toBeCloseTo(0.01730716)
    expect(book.bids[0].orders).toBe(1)
    expect(book.asks).toHaveLength(1)
    expect(book.asks[0].price).toBe(60010)
    expect(book.asks[0].size).toBeCloseTo(0.5)
    expect(book.asks[0].orders).toBe(2)
  })

  it('parses single-level updates and maps the wire depth length', () => {
    expect(parseBitfinexBookLevel([59964, 1, -2])).toMatchObject({
      price: 59964,
      size: 2,
      orders: 1,
      side: 'ask',
      remove: false,
    })
    expect(parseBitfinexBookLevel([59964, 0, 1])).toMatchObject({
      side: 'bid',
      remove: true,
    })
    expect(bitfinexBookLength(1)).toBe(1)
    expect(bitfinexBookLength(10)).toBe(25)
    expect(bitfinexBookLength(100)).toBe(100)
    expect(bitfinexBookLength(500)).toBe(250)
  })
})

describe('derivatives status (funding and open interest)', () => {
  it('reads CURRENT_FUNDING idx 12 and OPEN_INTEREST idx 18 from the filtered snapshot', () => {
    const rows = parseBitfinexStatusDeriv(derivStatus.raw)
    expect(rows).toHaveLength(2)
    const btc = rows[0]
    expect(btc.symbol).toBe('tBTCF0:USTF0')
    expect(btc.fundingRate).toBeCloseTo(0.0001866)
    expect(btc.openInterest).toBeCloseTo(9205.03256134)
    expect(btc.markPrice).toBeCloseTo(60198.4637)
    expect(btc.derivPrice).toBeCloseTo(60277.01200945)
    expect(btc.spotPrice).toBeCloseTo(60197.5)
    expect(btc.nextFundingAt).toBe(1795651200000)
    expect(rows[1].symbol).toBe('tETHF0:USTF0')
    expect(rows[1].fundingRate).toBe(0)
    expect(rows[1].openInterest).toBeCloseTo(46851.06627895)
    // The unfiltered endpoint returns an empty array: keys= is mandatory.
    expect(parseBitfinexStatusDeriv(derivStatus.unfiltered_response)).toEqual([])
  })

  it('uses the same 23-field body for REST history and the WS status channel', () => {
    const historyRow = derivHistory.raw_tBTCF0_USTF0[0]
    const statusRow = parseBitfinexStatusDerivRow(historyRow)!
    expect(statusRow.fundingRate).toBeCloseTo(0.0001866)
    expect(statusRow.openInterest).toBeCloseTo(9205.03256134)
    // A 24-field snapshot row is the same body with a leading KEY.
    expect(parseBitfinexStatusDerivRow(derivStatus.raw[0].slice(1))).toMatchObject({
      fundingRate: 0.0001866,
      openInterest: 9205.03256134,
    })
  })

  it('maps history rows with funding idx 11 and OI idx 17', () => {
    const funding = parseBitfinexDerivHistory(
      derivHistory.raw_tBTCF0_USTF0,
      11,
    )
    expect(funding.map((point) => point.timestamp)).toEqual([
      1795634217000, 1795634277000, 1795634289000,
    ])
    expect(funding.at(-1)!.value).toBeCloseTo(0.0001866)

    const interest = parseBitfinexDerivHistory(
      derivHistory.raw_tBTCF0_USTF0,
      17,
    )
    expect(interest).toHaveLength(3)
    expect(interest.at(-1)!.value).toBeCloseTo(9205.03256134)
    // Using the 24-field REST index (12/18) against 23-field rows would be
    // null and drop every point, so the count proves the correct indices.
    expect(funding).toHaveLength(3)
  })
})

describe('WebSocket trade parsing', () => {
  it('maps the signed amount to a side instead of inventing one', () => {
    const trades = parseBitfinexWsTrades(wsFrames.trades_snapshot.first2)
    expect(trades).toHaveLength(2)
    expect(trades[0]).toMatchObject({
      id: '2018823978',
      price: 60000,
      side: 'sell',
      time: 1795633987364,
    })
    expect(trades[0].size).toBeCloseTo(0.0001)

    const update = parseBitfinexWsTrades([wsFrames.trades_update[2]])
    expect(update[0]).toMatchObject({ price: 59984, side: 'sell' })
    expect(update[0].size).toBeCloseTo(0.0000588)

    // Flipping the documented sign convention yields the buy side.
    const spotRow = tradesFixture.spot_tBTCUSD[0]
    const buy = parseBitfinexWsTrades([
      [spotRow[0], spotRow[1], -spotRow[2], spotRow[3]],
    ])
    expect(buy[0].side).toBe('buy')
    expect(buy[0].size).toBeCloseTo(0.02498855)
  })
})

describe('provider contract', () => {
  const provider = new BitfinexProvider()

  it('declares the CORS-restricted browser capability and its limitations', () => {
    expect(provider.id).toBe('bitfinex')
    expect(provider.capabilities.browserAccess).toBe('restricted')
    expect(provider.capabilities.discovery).toBe(true)
    expect(provider.capabilities.credentials).toBe('none')
    expect(provider.capabilities.trades).toBe(false)
    expect(provider.capabilities.liveTrades).toBe(true)
    expect(provider.capabilities.funding).toBe(true)
    expect(provider.capabilities.openInterest).toBe(true)
    expect(provider.capabilities.fundingHistory).toBe(true)
    expect(provider.capabilities.interestHistory).toBe(true)
    expect(provider.capabilities.pageSize).toBe(10000)
    expect(provider.capabilities.notes).toMatch(/no CORS headers/)
    expect(provider.capabilities.notes).toMatch(/server proxy/)
    expect(provider.capabilities.notes).toMatch(/WebSocket/)
  })

  it('fails discovery with the documented proxy error instead of a network failure', async () => {
    await expect(provider.discover(signal())).rejects.toThrow(
      /does not allow browser cross-origin requests/,
    )
    await expect(provider.discover(signal())).rejects.toThrow(
      bitfinexBrowserAccessError,
    )
  })

  it('returns no REST trades while keeping the live channel available', async () => {
    const instrument = parseBitfinexDiscovery(
      ['BTCUSD'],
      pairInfo.pub_info_pair,
      ['BTCF0:USTF0'],
      pairInfo.pub_info_pair_futures,
    )[0]
    expect(await provider.trades(instrument, 10, signal())).toEqual([])
    const feed = provider.createFeed({
      state: () => {},
      recovered: () => {},
    })
    expect(feed.state).toBe('Idle')
    feed.close()
  })
})

describe('WebSocket v2 feed', () => {
  const spot = () =>
    parseBitfinexDiscovery(['BTCUSD'], pairInfo.pub_info_pair, [], [])[0]
  const perp = () =>
    parseBitfinexDiscovery(
      [],
      [],
      ['BTCF0:USTF0'],
      pairInfo.pub_info_pair_futures,
    )[0]

  it('sends v2 subscribe payloads and routes trades, book and candle frames', () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.instances.length = 0
    const feed = new BitfinexProvider().createFeed({
      state: () => {},
      recovered: () => {},
    })
    const instrument = spot()
    const trades: Trade[][] = []
    const books: OrderBook[] = []
    const candles: Candle[] = []
    const stopTrades = feed.subscribeTrades(instrument, (rows) =>
      trades.push(rows),
    )
    const stopBook = feed.subscribeBook(instrument, (book) => books.push(book))
    const stopCandles = feed.subscribeCandles(instrument, '1h', (candle) =>
      candles.push(candle),
    )
    const socket = FakeSocket.instances.at(-1)!
    expect(socket.url).toBe(bitfinexWebSocketUrl)
    socket.open()
    expect(socket.sent).toEqual(
      expect.arrayContaining([
        { event: 'subscribe', channel: 'trades', symbol: 'tBTCUSD' },
        {
          event: 'subscribe',
          channel: 'book',
          symbol: 'tBTCUSD',
          prec: 'P0',
          freq: 'F0',
          len: '25',
        },
        { event: 'subscribe', channel: 'candles', key: 'trade:1h:tBTCUSD' },
      ]),
    )
    // Channel ids are assigned by the server in the `subscribed` events.
    socket.emit({
      event: 'subscribed',
      channel: 'trades',
      chanId: 112,
      symbol: 'tBTCUSD',
      pair: 'BTCUSD',
    })
    socket.emit({
      event: 'subscribed',
      channel: 'book',
      chanId: 11174,
      symbol: 'tBTCUSD',
      prec: 'P0',
      freq: 'F0',
      len: '25',
      pair: 'BTCUSD',
    })
    socket.emit({
      event: 'subscribed',
      channel: 'candles',
      chanId: 11173,
      key: 'trade:1h:tBTCUSD',
    })
    // Heartbeats must never surface as data.
    socket.emit([112, 'hb'])
    socket.emit([112, wsFrames.trades_snapshot.first2])
    expect(trades).toHaveLength(1)
    expect(trades[0]).toHaveLength(2)
    expect(trades[0][0]).toMatchObject({ side: 'sell', price: 60000 })
    socket.emit([112, 'te', wsFrames.trades_update[2]])
    expect(trades).toHaveLength(2)
    expect(trades[1][0]).toMatchObject({ side: 'sell', price: 59984 })

    // Book snapshot is a full replacement; updates patch one level.
    socket.emit([
      11174,
      [
        [59980, 1, 0.5],
        [60010, 2, -0.5],
      ],
    ])
    expect(books.at(-1)!.bids[0]).toMatchObject({ price: 59980, size: 0.5 })
    expect(books.at(-1)!.asks[0]).toMatchObject({ price: 60010, size: 0.5 })
    socket.emit([11174, [59980, 0, 0]]) // COUNT 0 removes the bid
    expect(books.at(-1)!.bids).toHaveLength(0)
    socket.emit([11174, [60020, 3, -1.5]]) // negative amount = ask
    expect(books.at(-1)!.asks.map((level) => level.price)).toEqual([
      60010, 60020,
    ])

    socket.emit([11173, wsFrames.candle_snapshot.first2])
    expect(candles).toHaveLength(1)
    expect(candles[0].timestamp).toBe(1795633200000)
    socket.emit([11173, wsFrames.candle_update[1]])
    expect(candles).toHaveLength(2)
    expect(candles[1].close).toBe(59994)

    stopTrades()
    stopBook()
    stopCandles()
    feed.close()
  })

  it('merges the derivative ticker and status channels for perp stats', () => {
    vi.stubGlobal('WebSocket', FakeSocket)
    FakeSocket.instances.length = 0
    const feed = new BitfinexProvider().createFeed({
      state: () => {},
      recovered: () => {},
    })
    const updates: MarketStats[] = []
    const stop = feed.subscribeStats(perp(), (stats) => updates.push(stats))
    const socket = FakeSocket.instances.at(-1)!
    socket.open()
    expect(socket.sent).toEqual(
      expect.arrayContaining([
        { event: 'subscribe', channel: 'ticker', symbol: 'tBTCF0:USTF0' },
        {
          event: 'subscribe',
          channel: 'status',
          key: 'deriv:tBTCF0:USTF0',
        },
      ]),
    )
    socket.emit({
      event: 'subscribed',
      channel: 'ticker',
      chanId: 1089,
      symbol: 'tBTCF0:USTF0',
      pair: 'BTCF0:USTF0',
    })
    socket.emit({
      event: 'subscribed',
      channel: 'status',
      chanId: 5735,
      key: 'deriv:tBTCF0:USTF0',
    })

    socket.emit([1089, tickerDeriv.raw])
    expect(updates.at(-1)!.price).toBe(60092)
    expect(updates.at(-1)!.fundingRate).toBeUndefined()

    // The WS status array is the same 23-field body as REST history rows.
    socket.emit([5735, derivHistory.raw_tBTCF0_USTF0[0]])
    const merged = updates.at(-1)!
    expect(merged.fundingRate).toBeCloseTo(0.0001866)
    expect(merged.fundingIntervalHours).toBe(8)
    expect(merged.openInterest).toBeCloseTo(9205.03256134)
    expect(merged.openInterestValue).toBeCloseTo(9205.03256134 * 60198.4637)

    stop()
    feed.close()
  })
})
