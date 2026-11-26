import { marketKey } from './identity'
import type { Capabilities, Discovery, ExchangeProvider, Instrument, MarketStats, ReferencePoint } from './types'

const endpoint = 'https://data-api.ecb.europa.eu/service/data/EXR/'
export const ecbSource = 'https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html'
const day = 86_400_000
const freshness = 300_000
const currencyName = new Intl.DisplayNames('en', { type: 'currency' })

type Row = ReferencePoint & { currency: string; decimals: number }

export function parseEcbCsv(csv: string): Row[] {
  const lines = csv.replace(/^\uFEFF/, '').trim().split(/\r?\n/)
  // The SDMX data-only format has fixed columns. Quoted commas can still
  // appear in metadata when the server returns the full CSV schema.
  const fields = (line: string) =>
    line.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/).map((field) => field.replace(/^"|"$/g, ''))
  const columns = fields(lines[0])
  const currency = columns.indexOf('CURRENCY'), date = columns.indexOf('TIME_PERIOD')
  const value = columns.indexOf('OBS_VALUE'), decimals = columns.indexOf('DECIMALS')
  const required = ['FREQ', 'CURRENCY_DENOM', 'EXR_TYPE', 'EXR_SUFFIX'].map((name) => columns.indexOf(name))
  if ([currency, date, value, ...required].some((index) => index < 0))
    throw Error('ECB returned an unexpected reference-rate format.')
  const rows = new Map<string, Row>()
  for (const line of lines.slice(1)) {
    if (!line) continue
    const row = fields(line)
    if (!['D', 'EUR', 'SP00', 'A'].every((field, index) => row[required[index]] === field)) continue
    const quote = row[currency], period = row[date], published = row[value]
    if (!/^[A-Z]{3}$/.test(quote ?? '') || !/^\d{4}-\d{2}-\d{2}$/.test(period ?? '') ||
      !/^\d+(?:\.\d+)?$/.test(published ?? '')) continue
    const timestamp = Date.parse(period + 'T00:00:00Z')
    const rate = Number(published)
    if (!Number.isFinite(timestamp) || !Number.isFinite(rate) || rate <= 0 ||
      new Date(timestamp).toISOString().slice(0, 10) !== period) continue
    const precision = row[decimals] ? Number(row[decimals]) : (published.split('.')[1] ?? '').length
    rows.set(quote + ':' + period, {
      timestamp, date: period, value: rate, published, currency: quote,
      decimals: Number.isInteger(precision) && precision >= 0 && precision <= 12 ? precision : 4,
    })
  }
  return [...rows.values()].sort((a, b) => a.timestamp - b.timestamp)
}

async function request(series: string, params: Record<string, string>, signal: AbortSignal) {
  const url = new URL(series, endpoint)
  url.search = new URLSearchParams({ format: 'csvdata', ...params }).toString()
  const response = await fetch(url, { credentials: 'omit', signal: AbortSignal.any([signal, AbortSignal.timeout(25000)]) })
  if (!response.ok) throw Error('ECB reference rates returned HTTP ' + response.status + '.')
  return parseEcbCsv(await response.text())
}

const keyFor = (currency: string) => marketKey('ecb', 'forex', 'EUR/' + currency)

export class EcbProvider implements ExchangeProvider {
  readonly id = 'ecb'
  readonly label = 'European Central Bank'
  readonly docs = ecbSource
  readonly capabilities: Capabilities = {
    discovery: true, candles: false, liveCandles: false, references: true, stats: true,
    liveStats: false, trades: false, liveTrades: false, book: false, liveBook: false,
    funding: false, openInterest: false, pageSize: 0, orderBook: 'snapshot',
    history: 'Daily reference observations from each series’ first publication',
    assetClasses: ['forex'], latency: 'eod', browserAccess: 'direct',
    notes: 'Daily EUR reference rates published around 16:00 Central European time on TARGET working days. Source: ECB statistics.',
  }
  private latest?: { received: number; data: Discovery }

  private async current(signal: AbortSignal): Promise<Discovery> {
    signal.throwIfAborted()
    if (this.latest && Date.now() - this.latest.received < freshness) return this.latest.data
    const startPeriod = new Date(Date.now() - 12 * day).toISOString().slice(0, 10)
    const rows = await request('D..EUR.SP00.A', { startPeriod, lastNObservations: '1' }, signal)
    const latest = new Map(rows.map((row) => [row.currency, row]))
    if (!latest.size) throw Error('ECB has no recent reference observations.')
    const instruments: Instrument[] = []
    const stats: Record<string, MarketStats> = {}
    for (const [currency, row] of latest) {
      const symbol = 'EUR/' + currency
      const key = keyFor(currency)
      instruments.push({
        key, exchange: this.id, type: 'forex', symbol, base: 'EUR', quote: currency,
        display: symbol, name: (currencyName.of(currency) ?? currency) + ' per euro',
        pricePrecision: row.decimals, sizePrecision: 0, tickSize: 0, stepSize: 0,
        contractSize: 1, timeframes: ['1d'], assetClass: 'forex', instrumentType: 'Daily reference rate',
        currency, timezone: 'Europe/Frankfurt', latency: 'eod', volumeSemantics: 'none',
        reference: true, docs: this.docs, features: { candles: false, volume: false },
      })
      stats[key] = { price: row.value, updatedAt: row.timestamp }
    }
    const data = { instruments, stats }
    this.latest = { received: Date.now(), data }
    return data
  }

  discover(signal: AbortSignal) {
    return this.current(signal)
  }

  async stats(instruments: Instrument[], signal: AbortSignal) {
    const { stats } = await this.current(signal)
    return Object.fromEntries(instruments.flatMap(({ key }) => stats[key] ? [[key, stats[key]]] : []))
  }

  async referencePoints(instrument: Instrument, signal: AbortSignal): Promise<ReferencePoint[]> {
    if (!/^[A-Z]{3}$/.test(instrument.quote) || instrument.key !== keyFor(instrument.quote)) return []
    const rows = await request('D.' + instrument.quote + '.EUR.SP00.A', { detail: 'dataonly' }, signal)
    return rows.filter((row) => row.currency === instrument.quote).map(({ timestamp, date, value, published }) =>
      ({ timestamp, date, value, published }))
  }

  async candles() { return { candles: [], hasMore: false, pageSize: 0 } }
  async trades() { return [] }
  async book(): Promise<never> { throw Error('Order books are unavailable for reference rates.') }
  createFeed(): never { throw Error('Reference rates are published daily over HTTP.') }
}
