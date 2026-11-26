#!/usr/bin/env node
/**
 * Live market-data verification for the global-markets worktree.
 *
 * Probes the real public endpoints that the browser adapters use and writes a
 * machine-readable report to docs/verification/market-data-verification.json.
 * It is deliberately independent of the application bundle so it can be run
 * before/after a build.
 *
 * Usage: node scripts/verify-providers.mjs
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'

const ORIGIN = process.env.VERIFY_ORIGIN || 'http://127.0.0.1:4174'
const TIMEOUT = 25000
const report = {
  generatedAt: new Date().toISOString(),
  origin: ORIGIN,
  note: 'Live probes of documented public endpoints. CORS is judged from the Access-Control-Allow-Origin response header with an Origin request header, which mirrors browser behaviour.',
  providers: [],
}

const now = Date.now()

async function request(url, options = {}) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), TIMEOUT)
  try {
    const response = await fetch(url, {
      ...options,
      headers: { Origin: ORIGIN, 'User-Agent': 'Heartchart-verify/1.0', ...(options.headers || {}) },
      signal: controller.signal,
    })
    const text = await response.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      json = undefined
    }
    return {
      status: response.status,
      cors: response.headers.get('access-control-allow-origin') || '',
      json,
      text,
    }
  } catch (error) {
    return { status: 0, cors: '', error: String(error?.message || error) }
  } finally {
    clearTimeout(timer)
  }
}

const entry = (provider, name, ok, detail = {}) => {
  report.providers.push({ provider, endpoint: name, ok, ...detail })
}

async function probe(provider, name, fn) {
  const result = await fn()
  entry(provider, name, !!result.ok, result.detail || {})
  return result
}

// ---------------------------------------------------------------- Hyperliquid
await probe('hyperliquid', 'main perp universe', async () => {
  const r = await request('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'metaAndAssetCtxs' }),
  })
  const rows = r.json?.[0]?.universe ?? []
  return {
    ok: r.status === 200 && rows.length > 0,
    detail: { status: r.status, cors: r.cors, instruments: rows.length },
  }
})
let hip3Dexes = []
await probe('hyperliquid', 'HIP-3 deployed DEX namespaces', async () => {
  const r = await request('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'perpDexs' }),
  })
  hip3Dexes = (Array.isArray(r.json) ? r.json : []).filter((row) => row?.name)
  return {
    ok: r.status === 200 && hip3Dexes.length > 0,
    detail: {
      status: r.status,
      cors: r.cors,
      namespaces: hip3Dexes.map((row) => row.name),
    },
  }
})
for (const dex of ['xyz', 'para', 'io', 'mkts']) {
  if (!hip3Dexes.some((row) => row.name === dex)) continue
  await probe('hyperliquid', 'HIP-3 namespace ' + dex, async () => {
    const r = await request('https://api.hyperliquid.xyz/info', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ type: 'metaAndAssetCtxs', dex }),
    })
    const meta = r.json?.[0]
    const live = (meta?.universe ?? []).filter((row) => !row.isDelisted).length
    return {
      ok: r.status === 200 && live > 0,
      detail: { status: r.status, cors: r.cors, instruments: live },
    }
  })
}
await probe('hyperliquid', 'HIP-3 candle + funding history', async () => {
  const candle = await request('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'candleSnapshot',
      req: { coin: 'xyz:TSLA', interval: '1h', startTime: now - 86400000, endTime: now },
    }),
  })
  const funding = await request('https://api.hyperliquid.xyz/info', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      type: 'fundingHistory',
      coin: 'xyz:TSLA',
      startTime: now - 86400000,
      endTime: now,
    }),
  })
  return {
    ok: Array.isArray(candle.json) && candle.json.length > 0,
    detail: {
      candles: candle.json?.length ?? 0,
      fundingPoints: Array.isArray(funding.json) ? funding.json.length : 0,
      cors: candle.cors,
    },
  }
})

// --------------------------------------------------------------------- Binance
await probe('binance', 'spot exchangeInfo', async () => {
  const r = await request('https://data-api.binance.vision/api/v3/exchangeInfo')
  return {
    ok: r.status === 200 && (r.json?.symbols?.length ?? 0) > 0,
    detail: { status: r.status, cors: r.cors, instruments: r.json?.symbols?.length ?? 0 },
  }
})
await probe('binance', 'spot klines', async () => {
  const r = await request(
    'https://data-api.binance.vision/api/v3/klines?symbol=BTCUSDT&interval=1h&limit=5',
  )
  return { ok: Array.isArray(r.json) && r.json.length <= 5, detail: { rows: r.json?.length ?? 0, cors: r.cors } }
})

// ----------------------------------------------------------------------- Bybit
await probe('bybit', 'spot instruments', async () => {
  const r = await request('https://api.bybit.com/v5/market/instruments-info?category=spot&limit=1000')
  return {
    ok: r.status === 200 && (r.json?.result?.list?.length ?? 0) > 0,
    detail: { status: r.status, cors: r.cors, instruments: r.json?.result?.list?.length ?? 0 },
  }
})
await probe('bybit', 'linear instruments', async () => {
  const r = await request('https://api.bybit.com/v5/market/instruments-info?category=linear&limit=1000')
  return {
    ok: r.status === 200 && (r.json?.result?.list?.length ?? 0) > 0,
    detail: { status: r.status, instruments: r.json?.result?.list?.length ?? 0 },
  }
})

// ------------------------------------------------------------------------- OKX
await probe('okx', 'spot instruments', async () => {
  const r = await request('https://www.okx.com/api/v5/public/instruments?instType=SPOT')
  return {
    ok: r.status === 200 && (r.json?.data?.length ?? 0) > 0,
    detail: { status: r.status, cors: r.cors, instruments: r.json?.data?.length ?? 0 },
  }
})
await probe('okx', 'swap instruments', async () => {
  const r = await request('https://www.okx.com/api/v5/public/instruments?instType=SWAP')
  return {
    ok: r.status === 200 && (r.json?.data?.length ?? 0) > 0,
    detail: { status: r.status, instruments: r.json?.data?.length ?? 0 },
  }
})

// -------------------------------------------------------------------- Coinbase
await probe('coinbase', 'products + candles', async () => {
  const products = await request('https://api.exchange.coinbase.com/products')
  const online = (products.json ?? []).filter((row) => row.status === 'online')
  const candles = await request(
    'https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=3600',
  )
  return {
    ok: products.status === 200 && online.length > 0 && Array.isArray(candles.json),
    detail: {
      instruments: online.length,
      candles: candles.json?.length ?? 0,
      cors: products.cors,
    },
  }
})

// ----------------------------------------------------------------------- Kraken
let krakenPairs = 0
await probe('kraken', 'AssetPairs(assetVersion=1) + OHLC', async () => {
  const pairs = await request('https://api.kraken.com/0/public/AssetPairs?assetVersion=1')
  krakenPairs = Object.keys(pairs.json?.result ?? {}).length
  const ohlc = await request('https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60')
  return {
    ok: krakenPairs > 0 && Object.keys(ohlc.json?.result ?? {}).length > 0,
    detail: { instruments: krakenPairs, cors: pairs.cors, rows: Object.values(ohlc.json?.result ?? {})[0]?.length ?? 0 },
  }
})

// ----------------------------------------------------------- Kraken Derivatives
await probe('kraken-futures', 'instruments + charts + funding', async () => {
  const instruments = await request('https://futures.kraken.com/derivatives/api/v3/instruments')
  const charts = await request('https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1h')
  const funding = await request(
    'https://futures.kraken.com/derivatives/api/v3/historical-funding-rates?symbol=PF_XBTUSD',
  )
  return {
    ok: instruments.status === 200 && (charts.json?.candles?.length ?? 0) > 0,
    detail: {
      instruments: instruments.json?.instruments?.length ?? 0,
      candles: charts.json?.candles?.length ?? 0,
      fundingPoints: funding.json?.rates?.length ?? 0,
      cors: instruments.cors || '(none)',
    },
  }
})

// ----------------------------------------------------------------------- Bitget
await probe('bitget', 'spot symbols + mix contracts', async () => {
  const spot = await request('https://api.bitget.com/api/v2/spot/public/symbols')
  const mix = await request('https://api.bitget.com/api/v2/mix/market/contracts?productType=USDT-FUTURES')
  return {
    ok: spot.status === 200 && (spot.json?.data?.length ?? 0) > 0,
    detail: {
      spot: spot.json?.data?.length ?? 0,
      perps: mix.json?.data?.length ?? 0,
      cors: spot.cors,
    },
  }
})
await probe('bitget', 'spot candles + funding history', async () => {
  const candles = await request(
    'https://api.bitget.com/api/v2/spot/market/candles?symbol=BTCUSDT&granularity=1h&limit=5',
  )
  const funding = await request(
    'https://api.bitget.com/api/v2/mix/market/history-fund-rate?symbol=BTCUSDT&productType=USDT-FUTURES&pageSize=5',
  )
  return {
    ok: Array.isArray(candles.json?.data),
    detail: { candles: candles.json?.data?.length ?? 0, funding: funding.json?.data?.length ?? 0 },
  }
})

// ------------------------------------------------------------------------- Gate
await probe('gate', 'spot pairs + usdt contracts', async () => {
  const spot = await request('https://api.gateio.ws/api/v4/spot/currency_pairs')
  const perps = await request('https://api.gateio.ws/api/v4/futures/usdt/contracts')
  return {
    ok: Array.isArray(spot.json) && spot.json.length > 0,
    detail: { spot: spot.json?.length ?? 0, perps: Array.isArray(perps.json) ? perps.json.length : 0, cors: spot.cors },
  }
})
await probe('gate', 'candlesticks + funding history', async () => {
  const candles = await request(
    'https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT&interval=1h&limit=5',
  )
  const funding = await request(
    'https://api.gateio.ws/api/v4/futures/usdt/funding_rate?contract=BTC_USDT&limit=5',
  )
  return {
    ok: Array.isArray(candles.json),
    detail: { candles: candles.json?.length ?? 0, funding: Array.isArray(funding.json) ? funding.json.length : 0 },
  }
})

// ------------------------------------------------------------------------- MEXC
await probe('mexc', 'spot exchangeInfo + klines', async () => {
  const info = await request('https://api.mexc.com/api/v3/exchangeInfo')
  const klines = await request('https://api.mexc.com/api/v3/klines?symbol=BTCUSDT&interval=60m&limit=5')
  return {
    ok: info.status === 200 && (info.json?.symbols?.length ?? 0) > 0,
    detail: {
      spot: info.json?.symbols?.length ?? 0,
      klines: klines.json?.length ?? 0,
      cors: info.cors || '(none)',
    },
  }
})
await probe('mexc', 'contract detail + funding history', async () => {
  const detail = await request('https://contract.mexc.com/api/v1/contract/detail')
  const funding = await request('https://contract.mexc.com/api/v1/contract/funding_rate/history?symbol=BTC_USDT&page_size=5')
  return {
    ok: detail.status === 200 && (detail.json?.data?.length ?? 0) > 0,
    detail: {
      perps: detail.json?.data?.length ?? 0,
      funding: Array.isArray(funding.json?.result) ? funding.json.result.length : 0,
      cors: detail.cors || '(none)',
    },
  }
})

// ----------------------------------------------------------------------- KuCoin
let kucoinSpot = 0
await probe('kucoin', 'symbols + candles + CORS', async () => {
  const symbols = await request('https://api.kucoin.com/api/v1/symbols')
  kucoinSpot = symbols.json?.data?.length ?? 0
  const candles = await request('https://api.kucoin.com/api/v1/market/candles?type=1hour&symbol=BTC-USDT')
  return {
    ok: kucoinSpot > 0,
    detail: {
      instruments: kucoinSpot,
      candles: Array.isArray(candles.json?.data) ? candles.json.data.length : 0,
      cors: symbols.cors || '(none — browser REST blocked)',
    },
  }
})
await probe('kucoin-futures', 'active contracts + CORS', async () => {
  const contracts = await request('https://api-futures.kucoin.com/api/v1/contracts/active')
  const kline = await request(
    'https://api-futures.kucoin.com/api/v1/kline/query?symbol=XBTUSDTM&granularity=60',
  )
  return {
    ok: (contracts.json?.data?.length ?? 0) > 0,
    detail: {
      perps: contracts.json?.data?.length ?? 0,
      candles: Array.isArray(kline.json?.data) ? kline.json.data.length : 0,
      cors: contracts.cors || '(none — browser REST blocked)',
    },
  }
})

// --------------------------------------------------------------------- Deribit
await probe('deribit', 'instruments + chart data + funding history + CORS', async () => {
  const instruments = await request(
    'https://www.deribit.com/api/v2/public/get_instruments?currency=any&kind=future',
  )
  const future = (instruments.json?.result ?? [])[0]?.instrument_name ?? 'BTC-PERPETUAL'
  const chart = await request(
    'https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=' +
      encodeURIComponent(future) +
      '&start_timestamp=' +
      (now - 86400000) +
      '&end_timestamp=' +
      now +
      '&resolution=60',
  )
  const funding = await request(
    'https://www.deribit.com/api/v2/public/get_funding_rate_history?instrument_name=BTC-PERPETUAL&start_timestamp=' +
      (now - 604800000) +
      '&end_timestamp=' +
      now,
  )
  return {
    ok: (instruments.json?.result?.length ?? 0) > 0 && (chart.json?.result?.ticks?.length ?? 0) > 0,
    detail: {
      instruments: instruments.json?.result?.length ?? 0,
      candles: chart.json?.result?.ticks?.length ?? 0,
      fundingPoints: funding.json?.result?.length ?? 0,
      cors: instruments.cors,
      note:
        'Instruments/funding CORS mirrors the origin; get_tradingview_chart_data sends no Access-Control-Allow-Origin, so browser candle history is restricted (live candles stream over WS).',
      candleCors: chart.cors || '(none — browser candle history blocked)',
    },
  }
})

// ------------------------------------------------------------------ Crypto.com
await probe('cryptocom', 'instruments + candlestick + funding history', async () => {
  const instruments = await request('https://api.crypto.com/exchange/v1/public/get-instruments')
  const candles = await request(
    'https://api.crypto.com/exchange/v1/public/get-candlestick?instrument_name=BTC_USDT&timeframe=1h&count=5',
  )
  const funding = await request(
    'https://api.crypto.com/exchange/v1/public/get-funding-rate-history?instrument_name=BTCUSD-PERP&count=5',
  )
  const rows = instruments.json?.result?.data ?? []
  return {
    ok: rows.length > 0 && (candles.json?.result?.data?.length ?? 0) > 0,
    detail: {
      instruments: rows.length,
      candles: candles.json?.result?.data?.length ?? 0,
      fundingPoints: funding.json?.result?.data?.length ?? 0,
      cors: instruments.cors,
    },
  }
})

// -------------------------------------------------------------------- Bitfinex
await probe('bitfinex', 'pairs + candles + derivatives (CORS verdict)', async () => {
  const pairs = await request('https://api-pub.bitfinex.com/v2/conf/pub:list:pair:exchange')
  const candles = await request(
    'https://api-pub.bitfinex.com/v2/candles/trade:1h:tBTCUSD/hist?limit=5',
  )
  return {
    ok: Array.isArray(pairs.json) && (pairs.json?.[0]?.length ?? 0) > 0,
    detail: {
      instruments: pairs.json?.[0]?.length ?? 0,
      candles: Array.isArray(candles.json) ? candles.json.length : 0,
      cors: pairs.cors || '(none — browser REST blocked; WS works)',
    },
  }
})

// ----------------------------------------------------------------- Twelve Data
await probe('twelvedata', 'keyless catalogue', async () => {
  const exchanges = await request('https://api.twelvedata.com/exchanges')
  const forex = await request('https://api.twelvedata.com/forex_pairs')
  const commodities = await request('https://api.twelvedata.com/commodities')
  const search = await request('https://api.twelvedata.com/symbol_search?symbol=AAPL')
  return {
    ok: (exchanges.json?.data?.length ?? 0) > 0,
    detail: {
      exchanges: exchanges.json?.data?.length ?? 0,
      forexPairs: forex.json?.data?.length ?? 0,
      commodities: commodities.json?.data?.length ?? 0,
      searchHits: search.json?.data?.length ?? 0,
      cors: exchanges.cors,
    },
  }
})
await probe('twelvedata', 'price endpoints require key (expected 401)', async () => {
  const series = await request(
    'https://api.twelvedata.com/time_series?symbol=AAPL&interval=1day&outputsize=5',
  )
  return {
    ok: series.status === 401,
    detail: {
      status: series.status,
      errorCode: series.json?.code,
      note: 'Documented behaviour: price endpoints need a free user key (or the "demo" sandbox for trial symbols).',
    },
  }
})
await probe('twelvedata', 'demo key price access', async () => {
  const series = await request(
    'https://api.twelvedata.com/time_series?symbol=AAPL&interval=1day&outputsize=5&apikey=demo',
  )
  return {
    ok: series.status === 200 && (series.json?.values?.length ?? 0) > 0,
    detail: { status: series.status, rows: series.json?.values?.length ?? 0, cors: series.cors },
  }
})

// ----------------------------------------------------------------------- EODHD
await probe('eodhd', 'CORS verdict + demo EOD (expected browser-blocked)', async () => {
  const eod = await request('https://eodhd.com/api/eod/AAPL.US?api_token=demo&fmt=json&period=d')
  return {
    ok: Array.isArray(eod.json) && (eod.json?.length ?? 0) > 0,
    detail: {
      status: eod.status,
      rows: Array.isArray(eod.json) ? eod.json.length : 0,
      cors: eod.cors || '(none — browser access blocked; adapter requires server proxy)',
    },
  }
})

// ------------------------------------------------------------- gettex / Munich
await probe('gettex', 'official delayed-data service reachability', async () => {
  const r = await request('https://erdk.bayerische-boerse.de:8000/delayed-data/')
  return {
    ok: false,
    detail: {
      status: r.status,
      error: r.error || 'No public API; MiFID II delayed file service is private-use only and sends no CORS headers.',
      cors: r.cors || '(none)',
      note: 'Documented in docs/research/gettex.md and docs/global-markets.md. Not enabled for public deployment.',
    },
  }
})

// ------------------------------------------------------------------- reporting
const outDir = resolve(process.cwd(), 'docs/verification')
await mkdir(dirname(resolve(outDir, 'x')), { recursive: true })
report.summary = {
  providersProbed: [...new Set(report.providers.map((row) => row.provider))],
  totalProbes: report.providers.length,
  passed: report.providers.filter((row) => row.ok).length,
  failed: report.providers.filter((row) => !row.ok).map((row) => row.provider + ' / ' + row.endpoint),
}
await writeFile(
  resolve(outDir, 'market-data-verification.json'),
  JSON.stringify(report, null, 2),
)
for (const row of report.providers) {
  const state = row.ok ? 'OK  ' : 'FAIL'
  const extra =
    row.instruments !== undefined
      ? ' instruments=' + row.instruments
      : row.candles !== undefined
        ? ' candles=' + row.candles
        : row.status !== undefined
          ? ' status=' + row.status
          : ''
  console.log(state, row.provider.padEnd(16), row.endpoint + extra + (row.cors && row.cors.includes('none') ? ' [cors ' + row.cors + ']' : ''))
}
console.log(
  '\n' +
    report.summary.passed +
    '/' +
    report.summary.totalProbes +
    ' probes passed; report: docs/verification/market-data-verification.json',
)
