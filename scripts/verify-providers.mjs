import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright'

const origin = process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173'
const endpoint = 'https://data-api.ecb.europa.eu/service/data/EXR/'
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome', headless: true })
try {
  const page = await browser.newPage()
  const sockets = []
  page.on('websocket', (socket) => sockets.push(socket.url()))
  const initial = page.waitForResponse((response) =>
    response.url().startsWith(endpoint + 'D..EUR.SP00.A'))
  await page.goto(origin)
  const discovery = await initial
  if (!discovery.ok()) throw Error('ECB catalog HTTP ' + discovery.status())
  const csv = (await discovery.text()).trim().split(/\r?\n/)
  const currencyIndex = csv[0].split(',').indexOf('CURRENCY')
  if (currencyIndex < 0) throw Error('ECB catalog lacks currency')
  const currencies = [...new Set(csv.slice(1).map((line) => line.split(',')[currencyIndex]))]
    .filter((value) => /^[A-Z]{3}$/.test(value)).sort()
  if (!currencies.length) throw Error('No currencies in the current catalog')
  await page.getByTestId('reference-chart').waitFor()
  const detail = await page.evaluate(async ({ currencies, endpoint }) => {
    const pending = [...currencies]
    const rows = []
    const fetchHistory = async () => {
      while (pending.length) {
        const quote = pending.shift()
        try {
          const response = await fetch(endpoint + 'D.' + quote + '.EUR.SP00.A?format=csvdata&detail=dataonly',
            { credentials: 'omit', signal: AbortSignal.timeout(25000) })
          if (!response.ok || response.type !== 'cors') throw Error(response.status + ' ' + response.type)
          const [header, ...lines] = (await response.text()).trim().split(/\r?\n/)
          const columns = header.split(',')
          const date = columns.indexOf('TIME_PERIOD'), value = columns.indexOf('OBS_VALUE')
          if (date < 0 || value < 0) throw Error('Unexpected SDMX columns')
          const published = lines.map((line) => line.split(','))
            .filter((row) => /^\d{4}-\d{2}-\d{2}$/.test(row[date] ?? '') && Number(row[value]) > 0)
          if (published.length < 30) throw Error('No meaningful history')
          rows.push({ pair: 'EUR/' + quote, http: response.status, observations: published.length,
            first: published[0][date], last: published.at(-1)[date] })
        } catch (error) {
          rows.push({ pair: 'EUR/' + quote, error: String(error) })
        }
      }
    }
    await Promise.all([fetchHistory(), fetchHistory(), fetchHistory()])
    return rows.sort((a, b) => a.pair.localeCompare(b.pair))
  }, { currencies, endpoint })
  const latest = await page.locator('.reference-chart output').first().textContent({ timeout: 30000 })
  const report = {
    origin, provider: 'ecb', data: 'Daily bilateral EUR reference rates',
    verifiedAt: new Date().toISOString(), discoveryStatus: discovery.status(),
    catalogSeries: currencies.length, verifiedSeries: detail.filter((row) => !row.error).length,
    latestOnDefaultChart: latest, websocketConnections: sockets, series: detail,
  }
  await mkdir('.qa', { recursive: true })
  await writeFile('.qa/verified-ecb-coverage.json', JSON.stringify(report, null, 2) + '\n')
  await page.screenshot({ path: '.qa/free-market-live-desktop.png' })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: '.qa/free-market-live-mobile.png' })
  console.log(JSON.stringify(report, null, 2))
  if (!latest || report.verifiedSeries !== report.catalogSeries || sockets.length) process.exitCode = 1
} finally {
  await browser.close()
}
