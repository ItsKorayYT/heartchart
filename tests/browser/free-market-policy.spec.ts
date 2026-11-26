import { expect, test, chromium, type Page } from '@playwright/test'
import { mkdir, readdir, readFile } from 'node:fs/promises'

const ecb = 'https://data-api.ecb.europa.eu/service/data/EXR/'
const header = 'KEY,FREQ,CURRENCY,CURRENCY_DENOM,EXR_TYPE,EXR_SUFFIX,TIME_PERIOD,OBS_VALUE,DECIMALS'
const observation = (currency: string, date: string, value: string) =>
  'EXR.D.' + currency + '.EUR.SP00.A,D,' + currency + ',EUR,SP00,A,' + date + ',' + value + ',4'
const prior = 'twelvedata:stock:AAPL:XNAS'
const drawing = [{ id: 'line', name: 'horizontalStraightLine', points: [{ value: 110 }] }]

async function stubEcb(page: Page) {
  await page.route(ecb + '**', async (route) => {
    const pathname = new URL(route.request().url()).pathname
    const match = /D\.([A-Z]{3})\.EUR/.exec(pathname)
    const rates = match
      ? [observation(match[1], '2026-11-20', match[1] === 'JPY' ? '175.1' : '1.0900'),
        observation(match[1], '2026-11-24', match[1] === 'JPY' ? '175.5' : '1.1200'),
        observation(match[1], '2026-11-25', match[1] === 'JPY' ? '174.22' : '1.09350')]
      : [observation('USD', '2026-11-25', '1.09350'), observation('JPY', '2026-11-25', '174.22')]
    await route.fulfill({
      contentType: 'text/csv', headers: { 'Access-Control-Allow-Origin': '*' },
      body: [header, ...rates].join('\n'),
    })
  })
}

test.beforeAll(async () => { await mkdir('.qa', { recursive: true }) })

test('production bundles contain the ECB feed and exclude retired feed code and test fixtures', async () => {
  const assets = (await readdir('dist/assets')).filter((file) => file.endsWith('.js'))
  const js = (await Promise.all(assets.map((file) => readFile('dist/assets/' + file, 'utf8')))).join('\n')
  expect(js).toContain('data-api.ecb.europa.eu')
  const excluded = /api\.hyperliquid\.xyz|data-api\.binance\.vision|binance\.com|bybit\.com|okx\.com|api\.exchange\.coinbase\.com|kraken\.com|bitget\.com|gateio\.ws|mexc\.com|kucoin\.com|deribit\.com|crypto\.com|bitfinex\.com|api\.twelvedata\.com|eodhd\.com|Save key|Test connection|__chart_fixture/
  expect(js.match(excluded)?.[0]).toBeUndefined()
})

test('renders a reference line, labels the release cadence and exposes only the ECB in settings', async ({ page }) => {
  await stubEcb(page)
  const sockets: string[] = []
  page.on('websocket', (socket) => sockets.push(socket.url()))
  await page.goto('/')
  const chart = page.getByTestId('reference-chart')
  await expect(chart).toBeVisible()
  await expect(page.getByText('1.09350 USD · 2026-11-25', { exact: true })).toBeVisible()
  await chart.focus()
  await chart.press('Home')
  await expect(page.getByText('1.0900 USD · 2026-11-20', { exact: true })).toBeVisible()
  await expect(page.getByRole('link', { name: 'Source: ECB statistics' })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Chart type' })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Bar replay' })).toBeDisabled()
  await expect(page.locator('.ohlc')).toHaveCount(0)
  await page.screenshot({ path: '.qa/free-market-desktop.png' })
  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.getByRole('button', { name: 'Exchanges', exact: true }).click()
  await expect(page.locator('.exchange-card')).toHaveCount(1)
  await expect(page.locator('.exchange-card')).toContainText('European Central Bank')
  await expect(page.getByText(/API key|Save key|Get a key|Test connection/)).toHaveCount(0)
  expect(sockets).toEqual([])
})

test('finds only supported reference markets on mobile and selects through search', async ({ page }) => {
  await stubEcb(page)
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByTestId('reference-chart')).toBeVisible()
  await page.locator('.mobile-nav').getByRole('button', { name: 'Markets' }).click()
  const search = page.getByRole('dialog', { name: 'markets' })
  await search.getByRole('button', { name: 'FX & references' }).click()
  await search.getByRole('textbox', { name: 'Search symbol or market name' }).fill('JPY')
  const result = search.getByRole('button', { name: /EUR\/JPY.*REFERENCE.*EOD/ })
  await expect(result).toBeVisible()
  await expect(search.getByText(/Twelve Data|EODHD|Binance|Hyperliquid/)).toHaveCount(0)
  await page.screenshot({ path: '.qa/free-market-mobile-search.png' })
  await result.click()
  await expect(page.getByText('174.22 JPY · 2026-11-25', { exact: true })).toBeVisible()
  await expect(page.getByTestId('reference-chart')).toBeInViewport()
  expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
  await page.screenshot({ path: '.qa/free-market-mobile.png' })
})

test('loads only admitted screener rows with reference prices and working selection', async ({ page }) => {
  await stubEcb(page)
  await page.goto('/')
  await page.getByRole('button', { name: 'Market screener' }).click()
  const dialog = page.getByRole('dialog', { name: 'screener' })
  await dialog.getByLabel('Screener market type').selectOption('forex')
  await expect(dialog.getByLabel('Matching markets')).toHaveText('2 markets')
  await expect(dialog.getByText('Daily FX reference prices · Source: ECB statistics')).toBeVisible()
  await dialog.getByRole('button', { name: 'Open EUR/JPY on European Central Bank daily reference' }).click()
  await expect(page.getByText('174.22 JPY · 2026-11-25', { exact: true })).toBeVisible()
})

test('restores a legacy backup without enabling its feeds, catalogs or credentials', async ({ page }) => {
  await stubEcb(page)
  const remote: string[] = []
  page.on('request', (request) => {
    const url = new URL(request.url())
    if (url.protocol === 'https:' && !url.href.startsWith(ecb)) remote.push(url.origin)
  })
  const backup = {
    format: 'heartchart/1', history: {},
    preferences: {
      options: { market: prior, interval: '1d', defaultExchange: 'twelvedata', enabled: { twelvedata: true, eodhd: true } },
      lists: [{ id: 'favorites', name: 'Favorites', symbols: [prior] }],
      ['drawings.' + prior]: drawing,
      alertHistory: [{ id: 'evt', name: 'Legacy alert', market: prior, message: '', condition: 'above', value: 110, time: 1795647600000 }],
      providerCredentials: { twelvedata: { apiKey: 'discard-fixture-secret' } },
      'instruments.twelvedata': [{ key: prior }], 'stats.twelvedata': { [prior]: { price: 110 } },
    },
  }
  await page.goto('/')
  await page.evaluate(() => localStorage.setItem('heartchart.v1.providerCredentials', '"legacy-fixture-secret"'))
  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.getByRole('button', { name: 'Storage & backups' }).click()
  await page.locator('input[type=file]').setInputFiles({
    name: 'legacy.json', mimeType: 'application/json', buffer: Buffer.from(JSON.stringify(backup)),
  })
  const app = page.getByRole('dialog', { name: 'application' })
  await app.getByRole('button', { name: 'Confirm and reload', exact: true }).click()
  await expect(page.getByText('Twelve Data market unavailable', { exact: true })).toBeVisible()
  await expect(page.locator('.watch-row')).toContainText('AAPL:XNAS')
  expect(await page.evaluate((key) => ({
    options: JSON.parse(localStorage.getItem('heartchart.v1.options')!),
    drawing: JSON.parse(localStorage.getItem('heartchart.v1.drawings.' + key)!),
    alertHistory: JSON.parse(localStorage.getItem('heartchart.v1.alertHistory')!),
    hasCredentials: localStorage.getItem('heartchart.v1.providerCredentials') !== null,
    staleMarkets: localStorage.getItem('heartchart.v1.instruments.twelvedata'),
  }), prior)).toMatchObject({
    options: { market: prior, enabled: { ecb: true }, defaultExchange: 'ecb' },
    drawing, alertHistory: backup.preferences.alertHistory, hasCredentials: false, staleMarkets: null,
  })
  await page.getByRole('button', { name: 'Choose market', exact: true }).click()
  await page.getByRole('button', { name: /EUR\/USD.*REFERENCE/ }).click()
  await expect(page.getByTestId('reference-chart')).toBeVisible()
  expect(remote).toEqual([])
  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.getByRole('button', { name: 'Storage & backups' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: /Export backup/ }).click()
  const saved = await readFile(await (await download).path(), 'utf8')
  expect(saved).not.toMatch(/providerCredentials|discard-fixture-secret|legacy-fixture-secret|instruments\.twelvedata/)
  expect(saved).toContain('drawings.' + prior)
})

test('removes old PWA shells and preserves unrelated origin data on activation', async ({ page, context }) => {
  await stubEcb(page)
  await page.goto('/manifest.webmanifest')
  await page.evaluate(async () => {
    await caches.open('heartchart-shell-old')
    await caches.open('unrelated-test-cache')
    localStorage.setItem('unrelated-test-preference', 'keep')
  })
  await page.addInitScript(() => {
    if (location.pathname === '/')
      sessionStorage.setItem('policyPageLoads', String(Number(sessionStorage.getItem('policyPageLoads')) + 1))
  })
  await page.goto('/')
  await expect.poll(() => page.evaluate(() => Number(sessionStorage.getItem('policyPageLoads'))).catch(() => 0))
    .toBeGreaterThanOrEqual(2)
  await expect.poll(() => page.evaluate(() => caches.keys())).toEqual([
    'unrelated-test-cache', expect.stringMatching(/^heartchart-shell-policy-1-/),
  ])
  await expect.poll(() => page.evaluate(() => !!navigator.serviceWorker.controller)).toBe(true)
  expect(await page.evaluate(() => localStorage.getItem('unrelated-test-preference'))).toBe('keep')
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.feed')).toHaveText('Offline')
  await expect(page.locator('.toolbar-symbol')).toContainText('EUR/USD')
})

test('keeps pre-multi-exchange symbols and drawings under their original venue identity', async ({ page }) => {
  await stubEcb(page)
  await page.addInitScript((oldDrawing) => {
    const prefix = 'heartchart.v1.'
    localStorage.setItem(prefix + 'options', JSON.stringify({ symbol: 'ETH', interval: '4h' }))
    localStorage.setItem(prefix + 'drawings.ETH', JSON.stringify(oldDrawing))
    localStorage.setItem(prefix + 'lists', JSON.stringify([{ id: 'favorites', name: 'Favorites', symbols: ['ETH'] }]))
  }, drawing)
  await page.goto('/')
  await expect(page.getByText('Hyperliquid market unavailable', { exact: true })).toBeVisible()
  await expect(page.locator('.watch-row')).toContainText('ETH')
  expect(await page.evaluate(() => {
    const prefix = 'heartchart.v1.'
    return {
      original: JSON.parse(localStorage.getItem(prefix + 'drawings.ETH')!),
      migrated: JSON.parse(localStorage.getItem(prefix + 'drawings.hyperliquid:perp:ETH')!),
      market: JSON.parse(localStorage.getItem(prefix + 'desk')!).panes[0].market,
    }
  })).toEqual({ original: drawing, migrated: drawing, market: 'hyperliquid:perp:ETH' })
})

test('Chrome accepts installation in a standard browser profile', async ({ baseURL }) => {
  const profile = await chromium.launchPersistentContext('', {
    channel: process.env.PW_CHANNEL || 'chrome', headless: true,
  })
  try {
    const page = await profile.newPage()
    await stubEcb(page)
    await page.goto(baseURL!)
    await page.evaluate(() => navigator.serviceWorker.ready.then(() => undefined))
    const cdp = await profile.newCDPSession(page)
    await expect.poll(async () => (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors).toEqual([])
  } finally {
    await profile.close()
  }
})
