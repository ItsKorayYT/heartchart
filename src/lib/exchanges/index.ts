import { BinanceProvider } from './binance'
import { BybitProvider } from './bybit'
import { HyperliquidProvider } from './hyperliquid'
import { OkxProvider } from './okx'
import type { ExchangeId, ExchangeProvider } from './types'

export const providers: Record<ExchangeId, ExchangeProvider> = {
  hyperliquid: new HyperliquidProvider(),
  binance: new BinanceProvider(),
  bybit: new BybitProvider(),
  okx: new OkxProvider(),
}

export const providerList: ExchangeProvider[] = [
  providers.hyperliquid,
  providers.binance,
  providers.bybit,
  providers.okx,
]

export const defaultEnabled: Record<ExchangeId, boolean> = {
  hyperliquid: true,
  binance: true,
  bybit: true,
  okx: true,
}
