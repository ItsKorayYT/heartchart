import { test, expect, type Page } from '@playwright/test'

const stubHyperliquidUniverse = [
  {
    universe: [
      { name: 'BTC', szDecimals: 5, maxLeverage: 50 },
      { name: 'ETH', szDecimals: 4, maxLeverage: 50 },
      { name: 'SOL', szDecimals: 2, maxLeverage: 20 },
    ],
  },
  [
    { markPx: '60000', midPx: '60000', prevDayPx: '59000', dayNtlVlm: '1200000000', funding: '0.0001', openInterest: '25000', oraclePx: '60000' },
    { markPx: '3200', midPx: '3200', prevDayPx: '3100', dayNtlVlm: '600000000', funding: '0.0001', openInterest: '150000', oraclePx: '3200' },
    { markPx: '180', midPx: '180', prevDayPx: '175', dayNtlVlm: '400000000', funding: '0.0001', openInterest: '900000', oraclePx: '180' },
  ],
]

async function mockDeterministicProviders(
  page: Page,
  options: { okxFailsInitially?: boolean; gateRateLimited?: boolean; coinbaseJsonError?: boolean } = {},
) {
  let okxAttempts = 0
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    const body = route.request().postDataJSON?.() as { type?: string } | undefined
    if (body?.type === 'metaAndAssetCtxs')
      return route.fulfill({ json: stubHyperliquidUniverse })
    if (body?.type === 'spotMetaAndAssetCtxs')
      return route.fulfill({ json: [{ tokens: [], universe: [] }, []] })
    if (body?.type === 'perpDexs') return route.fulfill({ json: [] })
    if (body?.type === 'candleSnapshot') {
      const now = Math.floor(Date.now() / 3600000) * 3600000
      return route.fulfill({
        json: Array.from({ length: 12 }, (_, i) => ({
          t: now - (11 - i) * 3600000,
          o: String(59500 + i * 40),
          h: String(59600 + i * 40),
          l: String(59400 + i * 40),
          c: String(59550 + i * 40),
          v: '120',
          n: 50,
        })),
      })
    }
    return route.fulfill({ json: [] })
  })

  await page.route('https://data-api.binance.vision/**', async (route) => {
    const url = route.request().url()
    if (url.includes('/exchangeInfo')) {
      return route.fulfill({
        json: {
          symbols: [
            {
              symbol: 'BTCUSDT',
              status: 'TRADING',
              baseAsset: 'BTC',
              quoteAsset: 'USDT',
              isSpotTradingAllowed: true,
              filters: [
                { filterType: 'PRICE_FILTER', tickSize: '0.01' },
                { filterType: 'LOT_SIZE', stepSize: '0.00001' },
              ],
            },
          ],
        },
      })
    }
    if (url.includes('/ticker/24hr')) {
      return route.fulfill({
        json: [
          {
            symbol: 'BTCUSDT',
            lastPrice: '60050',
            openPrice: '59100',
            volume: '1000',
            quoteVolume: '60000000',
            priceChangePercent: '1.6',
          },
        ],
      })
    }
    return route.fulfill({ json: [] })
  })
  await page.route('https://fapi.binance.com/**', (route) => route.fulfill({ json: { symbols: [] } }))

  await page.route('https://www.okx.com/api/v5/public/instruments**', async (route) => {
    okxAttempts++
    if (options.okxFailsInitially && okxAttempts <= 4) {
      return route.fulfill({ status: 503, body: '<html>503 Service Unavailable</html>' })
    }
    const url = route.request().url()
    if (url.includes('SPOT')) {
      return route.fulfill({
        json: {
          code: '0',
          msg: '',
          data: [
            {
              instId: 'ETH-USDT',
              instType: 'SPOT',
              state: 'live',
              baseCcy: 'ETH',
              quoteCcy: 'USDT',
              tickSz: '0.01',
              lotSz: '0.001',
            },
          ],
        },
      })
    }
    return route.fulfill({ json: { code: '0', msg: '', data: [] } })
  })
  await page.route('https://www.okx.com/api/v5/market/tickers**', (route) =>
    route.fulfill({ json: { code: '0', msg: '', data: [] } }),
  )

  await page.route('https://*.gateio.ws/**', (route) => {
    if (options.gateRateLimited) {
      return route.fulfill({
        status: 429,
        headers: { 'Retry-After': '30' },
        body: JSON.stringify({ label: 'TOO_MANY_REQUESTS', message: 'Rate limit exceeded' }),
      })
    }
    return route.fulfill({ json: [] })
  })

  await page.route('https://api.exchange.coinbase.com/**', (route) => {
    if (options.coinbaseJsonError) {
      return route.fulfill({
        status: 400,
        body: JSON.stringify({ message: 'Products catalog temporarily rejected' }),
      })
    }
    return route.fulfill({ json: [] })
  })

  // Stub remaining keyless venues quickly so tests are 100% deterministic & fast.
  await page.route('https://api.bybit.com/**', (route) =>
    route.fulfill({ json: { retCode: 0, result: { list: [] } } }),
  )
  await page.route('https://api.kraken.com/**', (route) =>
    route.fulfill({ json: { error: [], result: {} } }),
  )
  await page.route('https://api.bitget.com/**', (route) =>
    route.fulfill({ json: { code: '00000', data: [] } }),
  )
  await page.route('https://www.deribit.com/**', (route) =>
    route.fulfill({ json: { jsonrpc: '2.0', result: [] } }),
  )
  await page.route('https://api.crypto.com/**', (route) =>
    route.fulfill({ json: { code: 0, result: { data: [] } } }),
  )
}

test('market search hides error banners, keeps results immediately visible, and supports individual retry + retry all', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockDeterministicProviders(page, {
    okxFailsInitially: true,
    gateRateLimited: true,
    coinbaseJsonError: true,
  })
  await page.goto('/')
  await expect(page.locator('.toolbar-symbol')).toBeVisible()
  await page.locator('.toolbar-symbol').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()

  // Wait for working results to appear immediately without scrolling past errors.
  await expect(dialog.locator('.result').first()).toBeVisible({ timeout: 15000 })
  await expect(dialog.locator('.search-note.error')).toHaveCount(0)

  // First market result must be inside the visible dialog viewport (not pushed off-screen).
  const firstResultBox = await dialog.locator('.result').first().boundingBox()
  const dialogBox = await dialog.boundingBox()
  expect(firstResultBox).not.toBeNull()
  expect(dialogBox).not.toBeNull()
  expect(firstResultBox!.y).toBeLessThan(dialogBox!.y + dialogBox!.height - 40)

  // Unconfigured providers (Twelve Data, EODHD) and unavailable 0-market providers
  // must stay out of the active exchange filter pills.
  const activeFilterTexts = await dialog.locator('.exchange-filters button').allTextContents()
  expect(activeFilterTexts.some((t) => t.includes('Hyperliquid'))).toBe(true)
  expect(activeFilterTexts.some((t) => t.includes('Binance'))).toBe(true)
  for (const hidden of ['Twelve Data', 'EODHD', 'MEXC', 'KuCoin', 'Bitfinex', 'Kraken Derivatives']) {
    expect(activeFilterTexts.some((t) => t.includes(hidden)), hidden).toBe(false)
  }

  // Subtle connection-status bar summarizes issues and expands cleanly.
  const statusBtn = dialog.locator('.status-summary-btn')
  await expect(statusBtn).toBeVisible()
  await expect(statusBtn).toContainText('unavailable')
  await statusBtn.click()
  const panel = dialog.locator('#market-provider-status-panel')
  await expect(panel).toBeVisible()

  // Error descriptions must be understandable (never raw JSON).
  const panelText = await panel.innerText()
  expect(panelText).not.toContain('{"')
  expect(panelText).toContain('Coinbase')
  expect(panelText).toContain('Products catalog temporarily rejected')
  expect(panelText).toContain('Gate')
  expect(panelText).toContain('OKX')
  expect(panelText).toContain('Twelve Data')
  expect(panelText).toContain('EODHD')

  // Individual retry on OKX recovers it and adds OKX to active exchange filters.
  const okxRow = panel.locator('.provider-issue-row').filter({ hasText: 'OKX' })
  await okxRow.getByRole('button', { name: 'Retry' }).click()
  await expect(
    dialog.locator('.exchange-filters button').filter({ hasText: 'OKX' }),
  ).toBeVisible({ timeout: 15000 })

  // Retry-all control exists in the status bar.
  await expect(dialog.locator('.status-retry-all')).toBeVisible()

  // Selecting an instrument from a working exchange succeeds while others are unavailable.
  await dialog.getByRole('textbox', { name: 'Search symbol or market name' }).fill('ETH/USDT')
  const ethRow = dialog.locator('.result').filter({ hasText: 'ETH/USDT' }).first()
  await expect(ethRow).toBeVisible()
  await ethRow.locator('.result-asset').click()
  await expect(dialog).toHaveCount(0)
  expect(errors).toEqual([])
})

test('cached market catalog stays usable with explicit stale-data indicator on refresh failure', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.addInitScript(() => {
    localStorage.setItem(
      'heartchart.v1.instruments.okx',
      JSON.stringify([
        {
          key: 'okx:spot:SOL-USDT',
          exchange: 'okx',
          type: 'spot',
          symbol: 'SOL-USDT',
          base: 'SOL',
          quote: 'USDT',
          display: 'SOL/USDT',
          name: 'Solana / Tether spot',
          pricePrecision: 2,
          sizePrecision: 3,
          tickSize: 0.01,
          stepSize: 0.001,
          contractSize: 1,
          timeframes: ['1m', '1h', '1d'],
        },
      ]),
    )
    localStorage.setItem(
      'heartchart.v1.catalogMeta.okx',
      JSON.stringify({ updatedAt: Date.now() - 3_600_000 }),
    )
  })
  await mockDeterministicProviders(page, { okxFailsInitially: true })
  await page.goto('/')
  await page.locator('.toolbar-symbol').click()
  const dialog = page.getByRole('dialog')
  await expect(dialog).toBeVisible()

  // Cached OKX chip stays active and carries an explicit stale indicator.
  const okxChip = dialog.locator('.exchange-filters button').filter({ hasText: 'OKX' })
  await expect(okxChip).toBeVisible({ timeout: 15000 })
  await expect(okxChip).toHaveClass(/stale-chip/)
  await okxChip.click()
  await expect(dialog.locator('.result').filter({ hasText: 'SOL/USDT' })).toBeVisible()
  expect(errors).toEqual([])
})

test('market search has zero horizontal overflow and no clipped controls on desktop and mobile viewports', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await mockDeterministicProviders(page, { okxFailsInitially: true })

  for (const viewport of [
    { width: 1440, height: 900 },
    { width: 390, height: 844 },
    { width: 360, height: 780 },
  ]) {
    await page.setViewportSize(viewport)
    await page.goto('/')
    if (viewport.width <= 700) {
      await page.getByRole('button', { name: 'Markets' }).click()
    } else {
      await page.locator('.toolbar-symbol').click()
    }
    const dialog = page.getByRole('dialog')
    await expect(dialog).toBeVisible()
    await expect(dialog.locator('.result').first()).toBeVisible({ timeout: 15000 })

    const overflow = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]') as HTMLElement | null
      return {
        pageOverflow: document.documentElement.scrollWidth > window.innerWidth + 1,
        dialogOverflow: dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : false,
      }
    })
    expect(overflow.pageOverflow, `page overflow at ${viewport.width}px`).toBe(false)
    expect(overflow.dialogOverflow, `dialog overflow at ${viewport.width}px`).toBe(false)

    // Verify filter buttons remain inside the dialog bounds (not clipped horizontally).
    const clippedFilters = await dialog.evaluate((dlg) => {
      const bounds = dlg.getBoundingClientRect()
      const buttons = [...dlg.querySelectorAll('.filter-tabs button')]
      return buttons.filter((btn) => {
        const rect = btn.getBoundingClientRect()
        return rect.right > bounds.right + 1 || rect.left < bounds.left - 1
      }).length
    })
    expect(clippedFilters, `clipped filter buttons at ${viewport.width}px`).toBe(0)

    // Expand connection status and verify no overflow there either.
    await dialog.locator('.status-summary-btn').click()
    await expect(dialog.locator('#market-provider-status-panel')).toBeVisible()
    const expandedOverflow = await page.evaluate(() => {
      const dlg = document.querySelector('[role="dialog"]') as HTMLElement | null
      return dlg ? dlg.scrollWidth > dlg.clientWidth + 1 : false
    })
    expect(expandedOverflow, `expanded overflow at ${viewport.width}px`).toBe(false)

    await page.keyboard.press('Escape')
  }
  expect(errors).toEqual([])
})
