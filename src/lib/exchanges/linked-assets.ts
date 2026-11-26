import type { AssetClass } from './types'

/**
 * Classification of the underlying referenced by a linked derivative (for
 * example a Hyperliquid HIP-3 builder-deployed perpetual).
 *
 * This is *classification metadata only*: it never changes the instrument's
 * asset class. A HIP-3 `xyz:TSLA` perpetual is a crypto-venue derivative whose
 * underlying is an equity — it is not the NASDAQ-listed share, and the UI must
 * keep saying so.
 *
 * The lists below are deliberately conservative. Anything unrecognised returns
 * `assetClass: 'unknown'` instead of guessing, because mislabelling a linked
 * derivative as an equity or a commodity would be worse than saying "unspecified".
 */
export interface LinkedAssetInfo {
  assetClass: AssetClass | 'unknown'
  label: string
  /** Normalised underlying symbol, e.g. `TSLA`, `XAU`, `EUR`. */
  underlying: string
}

const COMMODITIES = new Set([
  'GOLD', 'XAU', 'SILVER', 'XAG', 'PLATINUM', 'XPT', 'PALLADIUM', 'XPD',
  'COPPER', 'ALUMINIUM', 'ALUMINUM', 'NICKEL', 'ZINC', 'LEAD', 'TIN',
  'BRENTOIL', 'BRENT', 'WTI', 'CL', 'CRUDE', 'NATGAS', 'NATURALGAS',
  'HEATINGOIL', 'GASOLINE', 'RBOB', 'CORN', 'WHEAT', 'SOYBEAN', 'SOY',
  'COFFEE', 'COCOA', 'SUGAR', 'COTTON', 'LUMBER', 'CATTLE', 'HOGS',
  'URANIUM', 'LITHIUM', 'COBALT',
])

const INDICES = new Set([
  'SPX', 'SP500', 'NDX', 'NASDAQ', 'NASDAQ100', 'DJI', 'DOW', 'RUSSELL2000',
  'RUT', 'VIX', 'DAX', 'FDAX', 'EUROSTOXX50', 'SX5E', 'FTSE100', 'UKX',
  'CAC40', 'NIKKEI225', 'N225', 'TOPIX', 'HSI', 'HANGSENG', 'XYZ100',
  'KR100', 'KOSPI', 'ASX200', 'TSX60', 'IBEX35', 'SMI', 'DXY', 'USDX',
  'SPY', 'QQQ', 'IWM', 'DIA',
])

const FOREX = new Set([
  'EUR', 'USD', 'GBP', 'JPY', 'CHF', 'AUD', 'CAD', 'NZD', 'CNY', 'CNH',
  'SEK', 'NOK', 'DKK', 'HKD', 'SGD', 'MXN', 'BRL', 'ZAR', 'INR', 'KRW',
  'TRY', 'RUB', 'PLN', 'EURUSD', 'GBPUSD', 'USDJPY', 'USDCHF', 'AUDUSD',
  'USDCAD', 'NZDUSD', 'EURGBP', 'EURJPY', 'GBPJPY',
])

/**
 * Common listed-equity tickers that appear on linked-perpetual venues. This is
 * a classification aid for the underlying symbol, not an instrument list: the
 * actual tradable instruments are always discovered dynamically from the venue.
 */
const EQUITIES = new Set([
  'AAPL', 'MSFT', 'NVDA', 'GOOGL', 'GOOG', 'AMZN', 'META', 'TSLA', 'AVGO',
  'AMD', 'INTC', 'MU', 'QCOM', 'ARM', 'ASML', 'TSM', 'ORCL', 'CRM', 'ADBE',
  'NFLX', 'DIS', 'PYPL', 'SQ', 'COIN', 'HOOD', 'PLTR', 'SNOW', 'UBER', 'LYFT',
  'ABNB', 'SHOP', 'SPOT', 'CRCL', 'MSTR', 'BMNR', 'GME', 'BB', 'NOK', 'BABA',
  'JD', 'PDD', 'BIDU', 'NIO', 'TSM', 'SONY', 'TM', 'HMC', 'EWJ', 'EWY',
  'EWT', 'EWZ', 'FXI', 'KWEB', 'JPM', 'BAC', 'GS', 'MS', 'C', 'WFC', 'BRK',
  'V', 'MA', 'AXP', 'SCHW', 'BLK', 'XOM', 'CVX', 'COP', 'SLB', 'OXY',
  'JNJ', 'PFE', 'MRK', 'ABBV', 'LLY', 'UNH', 'CVS', 'WMT', 'COST', 'TGT',
  'HD', 'LOW', 'NKE', 'SBUX', 'MCD', 'KO', 'PEP', 'PG', 'GE', 'GEV', 'BA',
  'CAT', 'DE', 'HON', 'MMM', 'LMT', 'RTX', 'GD', 'NOC', 'HIMS', 'CVNA',
  'DKNG', 'RBLX', 'U', 'APP', 'NET', 'DDOG', 'ZS', 'PANW', 'CRWD', 'OKTA',
  'MDB', 'TEAM', 'WDAY', 'NOW', 'INTU', 'IBM', 'CSCO', 'TXN', 'AMAT', 'LRCX',
  'KLAC', 'MRVL', 'SMCI', 'DELL', 'HPE', 'ACN', 'EPAM', 'ANET', 'CEG', 'VST',
  'NRG', 'FSLR', 'ENPH', 'RUN', 'PLUG', 'FCEL', 'BE', 'GLW', 'AAOI', 'BIRD',
  'BOT', 'CXMT', 'DRAM', 'GIGADEV', 'CAMBRICON', 'H100', 'CRWV', 'ANT',
  'BX', 'KKR', 'APO', 'CBRS', 'AMAT',
])

export function classifyLinkedAsset(symbol: string): LinkedAssetInfo {
  const underlying = symbol
    .replace(/^.*:/, '')
    .replace(/[-_/].*$/, '')
    .toUpperCase()
  if (COMMODITIES.has(underlying))
    return { assetClass: 'commodity', label: 'commodity', underlying }
  if (INDICES.has(underlying))
    return { assetClass: 'index', label: 'index', underlying }
  if (FOREX.has(underlying))
    return { assetClass: 'forex', label: 'forex', underlying }
  if (EQUITIES.has(underlying))
    return { assetClass: 'equity', label: 'equity', underlying }
  return { assetClass: 'unknown', label: 'unspecified asset', underlying }
}

/** Human sentence used in instrument names and market-status tooltips. */
export function linkedAssetDescription(info: LinkedAssetInfo) {
  return info.assetClass === 'unknown'
    ? 'linked derivative (underlying asset class unspecified)'
    : info.label + '-linked derivative'
}
