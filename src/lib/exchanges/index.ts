import { BinanceProvider } from './binance'
import { BitfinexProvider } from './bitfinex'
import { BitgetProvider } from './bitget'
import { BybitProvider } from './bybit'
import { CoinbaseProvider } from './coinbase'
import { CryptocomProvider } from './cryptocom'
import { DeribitProvider } from './deribit'
import { EodhdProvider } from './eodhd'
import { GateProvider } from './gate'
import { HyperliquidProvider } from './hyperliquid'
import { KrakenProvider } from './kraken'
import { KrakenFuturesProvider } from './kraken-futures'
import { KucoinProvider } from './kucoin'
import { KucoinFuturesProvider } from './kucoin-futures'
import { MexcProvider } from './mexc'
import { OkxProvider } from './okx'
import { TwelveDataProvider } from './twelvedata'
import type { ExchangeId, ExchangeProvider } from './types'
import { exchangeMeta } from './identity'

/**
 * Provider registry.
 *
 * Crypto exchange adapters are keyless and enabled by default. Traditional
 * market-data aggregators need a user-supplied browser key, so they start
 * disabled and must be opted into from Market data settings.
 */
export const providers: Record<ExchangeId, ExchangeProvider> = {
  hyperliquid: new HyperliquidProvider(),
  binance: new BinanceProvider(),
  bybit: new BybitProvider(),
  okx: new OkxProvider(),
  coinbase: new CoinbaseProvider(),
  kraken: new KrakenProvider(),
  'kraken-futures': new KrakenFuturesProvider(),
  bitget: new BitgetProvider(),
  gate: new GateProvider(),
  mexc: new MexcProvider(),
  kucoin: new KucoinProvider(),
  'kucoin-futures': new KucoinFuturesProvider(),
  deribit: new DeribitProvider(),
  cryptocom: new CryptocomProvider(),
  bitfinex: new BitfinexProvider(),
  twelvedata: new TwelveDataProvider(),
  eodhd: new EodhdProvider(),
}

export const providerList: ExchangeProvider[] = [
  providers.hyperliquid,
  providers.binance,
  providers.bybit,
  providers.okx,
  providers.coinbase,
  providers.kraken,
  providers['kraken-futures'],
  providers.bitget,
  providers.gate,
  providers.mexc,
  providers.kucoin,
  providers['kucoin-futures'],
  providers.deribit,
  providers.cryptocom,
  providers.bitfinex,
  providers.twelvedata,
  providers.eodhd,
]

/**
 * Enabled-by-default providers. Keyless public crypto feeds are on; aggregators
 * that require credentials stay off until the user configures them.
 */
export const defaultEnabled: Record<ExchangeId, boolean> = {
  hyperliquid: true,
  binance: true,
  bybit: true,
  okx: true,
  coinbase: true,
  kraken: true,
  'kraken-futures': true,
  bitget: true,
  gate: true,
  mexc: true,
  kucoin: true,
  'kucoin-futures': true,
  deribit: true,
  cryptocom: true,
  bitfinex: true,
  twelvedata: false,
  eodhd: false,
}

/** Providers grouped for the Market data settings panel. */
export const providerGroups = [
  {
    id: 'crypto',
    label: 'Crypto exchanges',
    description:
      'Keyless public market data. Enabled by default; no credentials required.',
    providers: (Object.keys(providers) as ExchangeId[]).filter(
      (id) => exchangeMeta[id].kind === 'exchange',
    ),
  },
  {
    id: 'traditional',
    label: 'Traditional markets',
    description:
      'Aggregators for equities, ETFs, forex, indices and futures. They need a free API key stored in this browser and stay disabled until enabled.',
    providers: (Object.keys(providers) as ExchangeId[]).filter(
      (id) => exchangeMeta[id].kind === 'aggregator',
    ),
  },
]
