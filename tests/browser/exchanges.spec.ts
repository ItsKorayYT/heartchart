import { test, expect, type Page } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

test.beforeAll(async () => {
  await mkdir('.qa', { recursive: true })
})

async function selectMarket(
  page: Page,
  exchange: string,
  type: string,
  pair: string,
  expectText = pair,
) {
  await page.locator('.toolbar-symbol').click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page
    .locator('.exchange-filters button')
    .filter({ hasText: exchange })
    .first()
    .click()
  await page
    .locator('.filter-tabs button')
    .filter({ hasText: type })
    .first()
    .click()
  const row = page
    .locator('.result')
    .filter({ hasText: pair })
    .filter({ hasText: exchange })
    .first()
  await expect(row).toBeVisible({ timeout: 45000 })
  await row.locator('.result-asset').click()
  await expect(page.locator('.chart-message')).toHaveCount(0)
  const cell = page.locator('.chart-cell.current-cell')
  await expect(cell.locator('.chart-title')).toContainText(expectText, {
    timeout: 20000,
  })
  await expect(page.locator('.feed')).toHaveText('Live feed', {
    timeout: 25000,
  })
  await expect(cell.locator('.ohlc strong').first()).not.toHaveText('—', {
    timeout: 20000,
  })
  await expect(page.locator('.trade-row').first()).toBeVisible({
    timeout: 20000,
  })
}

test('live spot and perpetual data from every enabled exchange', async ({
  page,
}) => {
  test.setTimeout(180000)
  const errors: string[] = []
  const sockets = new Set<string>()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('websocket', (ws) => sockets.add(ws.url()))
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed', {
    timeout: 25000,
  })
  const venues = [
    ['Hyperliquid', 'Perps', 'BTC/USD', true],
    ['Hyperliquid', 'Spot', 'HYPE/USDC', false],
    ['Binance', 'Spot', 'BTC/USDT', false],
    ['Binance', 'Perps', 'BTC/USDT', true],
    ['Bybit', 'Spot', 'BTC/USDT', false],
    ['Bybit', 'Perps', 'BTC/USDT', true],
    ['OKX', 'Spot', 'BTC/USDT', false],
    ['OKX', 'Perps', 'BTC/USDT', true],
  ] as const
  for (const [exchange, type, pair, perp] of venues) {
    await selectMarket(page, exchange, type, pair)
    const summary = (await page.locator('.summary').innerText()).replace(
      /\s+/g,
      ' ',
    )
    expect(summary).toContain(exchange)
    expect(summary).toContain(type === 'Spot' ? 'SPOT' : 'PERP')
    if (perp) {
      await expect(page.locator('.funding-stat')).toBeVisible({
        timeout: 20000,
      })
      await expect(page.locator('.oi-stat')).toBeVisible({ timeout: 20000 })
      await expect(page.locator('.oi-stat strong')).not.toHaveText('—')
    } else {
      await expect(page.locator('.oi-stat')).toBeHidden()
      await expect(page.locator('.funding-stat')).toBeHidden()
    }
    await page.getByRole('button', { name: 'Book', exact: true }).click()
    await expect(page.locator('.book-rows')).toBeVisible({ timeout: 20000 })
    await expect
      .poll(() => page.locator('.book-rows .book-level').count(), {
        timeout: 20000,
      })
      .toBeGreaterThan(1)
    await expect(page.locator('.spread')).toBeInViewport()
    await expect(page.locator('.empty-text')).toHaveCount(0)
    await page.screenshot({
      path: `.qa/exchange-${exchange}-${type}.png`,
    })
    await page.getByRole('button', { name: 'Trades', exact: true }).click()
  }
  expect(sockets.size).toBeGreaterThanOrEqual(5)
  expect([...sockets].some((url) => url.includes('hyperliquid'))).toBe(true)
  expect([...sockets].some((url) => url.includes('binance.vision'))).toBe(true)
  expect(
    [...sockets].some((url) => url.includes('fstream.binance.com/market')),
  ).toBe(true)
  expect([...sockets].some((url) => url.includes('bybit.com/v5/public/spot'))).toBe(
    true,
  )
  expect(
    [...sockets].some((url) => url.includes('bybit.com/v5/public/linear')),
  ).toBe(true)
  expect([...sockets].some((url) => url.includes('okx.com') && url.includes('public'))).toBe(true)
  expect([...sockets].some((url) => url.includes('okx.com') && url.includes('business'))).toBe(true)
  expect(errors).toEqual([])
})

test('mixed-exchange four-chart workspace, drawings and persistence', async ({
  page,
}) => {
  test.setTimeout(180000)
  const errors: string[] = []
  const sockets = new Set<string>()
  page.on('pageerror', (e) => errors.push(e.message))
  page.on('websocket', (ws) => sockets.add(ws.url()))
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed', {
    timeout: 25000,
  })
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click()
  await page.getByRole('button', { name: 'Four-chart grid' }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.chart-cell')).toHaveCount(4)

  await page.getByRole('button', { name: 'Activate chart 2' }).click()
  await page.getByRole('button', { name: 'Lines & channels', exact: true }).click()
  await selectMarket(page, 'Binance', 'Spot', 'BTC/USDT')
  await page.getByRole('button', { name: 'Activate chart 3' }).click()
  await page.getByRole('button', { name: 'Lines & channels', exact: true }).click()
  await selectMarket(page, 'Bybit', 'Perps', 'ETH/USDT')
  await page.getByRole('button', { name: 'Activate chart 4' }).click()
  await selectMarket(page, 'OKX', 'Perps', 'SOL/USDT')

  const titles = (await page.locator('.chart-title').allTextContents()).map(
    (text) => text.replace(/\s+/g, ' '),
  )
  expect(titles[0]).toContain('Hyperliquid')
  expect(titles[1]).toContain('Binance')
  expect(titles[1]).toContain('BTC/USDT')
  expect(titles[2]).toContain('Bybit')
  expect(titles[2]).toContain('ETH/USDT')
  expect(titles[3]).toContain('OKX')
  expect(titles[3]).toContain('SOL/USDT')
  for (const title of titles) expect(title).not.toContain('Loading')

  // Drawings are scoped by pane + market identity.
  await page.getByRole('button', { name: 'Activate chart 2' }).click()
  await page.getByRole('button', { name: 'Horizontal line', exact: true }).click()
  const box = (await page
    .locator('.chart-cell.current-cell .chart-canvas')
    .boundingBox())!
  await page.mouse.click(box.x + 120, box.y + 120)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(localStorage).filter(
            (key) =>
              key.includes('binance:spot:BTCUSDT') && key.includes('drawings'),
          ).length,
      ),
    )
    .toBe(1)
  await page.getByRole('button', { name: 'Activate chart 3' }).click()
  await page.getByRole('button', { name: 'Horizontal line', exact: true }).click()
  const box3 = (await page
    .locator('.chart-cell.current-cell .chart-canvas')
    .boundingBox())!
  await page.mouse.click(box3.x + 160, box3.y + 150)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          Object.keys(localStorage).filter(
            (key) =>
              key.includes('bybit:perp:ETHUSDT') && key.includes('drawings'),
          ).length,
      ),
    )
    .toBe(1)

  const socketUrls = [...sockets]
  expect(socketUrls.length).toBe(new Set(socketUrls).size)
  expect(
    socketUrls.some((url) => url.includes('fstream.binance.com/market')),
  ).toBe(false)
  expect(socketUrls.some((url) => url.includes('bybit.com/v5/public/linear'))).toBe(
    true,
  )
  expect(
    socketUrls.some((url) => url.includes('okx.com') && url.includes('business')),
  ).toBe(true)

  await page.keyboard.press('Control+k')
  await page
    .getByRole('textbox', { name: 'Search commands' })
    .fill('Manage workspaces')
  await page.getByRole('textbox', { name: 'Search commands' }).press('Enter')
  await page
    .getByLabel('Workspace name', { exact: true })
    .fill('Mixed venues')
  await page.getByRole('button', { name: 'Save as new' }).click()
  await page.keyboard.press('Escape')

  const stored = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('heartchart.v1.desk') || '{}'),
  )
  expect(stored.panes.map((pane: { market: string }) => pane.market)).toEqual([
    'hyperliquid:perp:BTC',
    'binance:spot:BTCUSDT',
    'bybit:perp:ETHUSDT',
    'okx:perp:SOL-USDT-SWAP',
  ])

  await page.reload()
  await expect(page.locator('.chart-cell')).toHaveCount(4)
  await expect(page.locator('.chart-title').nth(1)).toContainText('BTC/USDT', {
    timeout: 25000,
  })
  await expect(page.locator('.chart-title').nth(2)).toContainText('ETH/USDT')
  await expect(page.locator('.chart-title').nth(3)).toContainText('SOL/USDT')
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await page.screenshot({ path: '.qa/mixed-exchange-grid.png' })

  // The visible pane selector follows the active mixed-exchange pane on mobile.
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.chart-cell:visible')).toHaveCount(1)
  await page.getByLabel('Active chart', { exact: true }).selectOption('1')
  await expect(page.locator('.chart-title:visible')).toContainText('BTC/USDT')
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth <= innerWidth,
    ),
  ).toBe(true)
  await page.screenshot({ path: '.qa/mixed-exchange-mobile.png' })
  expect(errors).toEqual([])
})

test('exchange settings disable, default and reconnect', async ({ page }) => {
  test.setTimeout(120000)
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed', {
    timeout: 25000,
  })
  await page
    .getByRole('button', { name: 'Workspace settings' })
    .click()
  await page.getByRole('button', { name: 'Exchanges', exact: true }).click()
  // The global-markets build renders one card per provider (17 providers:
  // 15 keyless crypto venues + 2 credential-gated aggregators).
  await expect(page.locator('.exchange-card')).toHaveCount(17)
  const binance = page
    .locator('.exchange-card')
    .filter({ hasText: 'Binance' })
    .first()
  await binance.getByRole('switch', { name: 'Binance enabled' }).uncheck()
  await expect(binance.locator('.exchange-state')).toHaveText('Disabled')

  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator('.toolbar-symbol').click()
  await expect(
    page
      .locator('.exchange-filters button')
      .filter({ hasText: 'Binance' }),
  ).toHaveCount(0)
  await page.keyboard.press('Escape')

  await page
    .getByRole('button', { name: 'Workspace settings' })
    .click()
  await page.getByRole('button', { name: 'Exchanges', exact: true }).click()
  const binanceAgain = page
    .locator('.exchange-card')
    .filter({ hasText: 'Binance' })
    .first()
  await binanceAgain.getByRole('switch', { name: 'Binance enabled' }).check()
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            JSON.parse(localStorage.getItem('heartchart.v1.options') || '{}')
              .enabled?.binance,
        ),
      { timeout: 15000 },
    )
    .toBe(true)
  await page
    .getByRole('combobox', { name: /Default exchange/ })
    .last()
    .selectOption('bybit')
  await page
    .locator('.exchange-card')
    .filter({ hasText: 'Bybit' })
    .first()
    .getByRole('button', { name: 'Reconnect' })
    .click()
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            JSON.parse(localStorage.getItem('heartchart.v1.options') || '{}')
              .defaultExchange,
        ),
      { timeout: 10000 },
    )
    .toBe('bybit')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.reload()
  await expect(page.locator('.feed')).toHaveText('Live feed', {
    timeout: 25000,
  })
  await page
    .getByRole('button', { name: 'Workspace settings' })
    .click()
  await page.getByRole('button', { name: 'Exchanges', exact: true }).click()
  await expect(
    page.getByRole('combobox', { name: /Default exchange/ }).last(),
  ).toHaveValue('bybit')
  expect(errors).toEqual([])
})

test('legacy Hyperliquid options, lists and drawings migrate', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.clear()
    localStorage.setItem(
      'heartchart.v1.options',
      JSON.stringify({
        symbol: 'ETH',
        interval: '4h',
        mode: 'candles',
        theme: 'dark',
        startup: '',
        batch: 350,
      }),
    )
    localStorage.setItem(
      'heartchart.v1.lists',
      JSON.stringify([
        { id: 'favorites', name: 'Favorites', symbols: ['ETH', 'SOL'] },
      ]),
    )
    localStorage.setItem(
      'heartchart.v1.drawings.ETH',
      JSON.stringify([
        {
          id: 'legacy-line',
          name: 'horizontalStraightLine',
          points: [{ value: 1000, timestamp: 1 }],
          color: '#ad9cfa',
          width: 2,
          style: 'solid',
          opacity: 90,
          label: 'Legacy level',
          lock: false,
          visible: true,
        },
      ]),
    )
    localStorage.removeItem('heartchart.v1.desk')
  })
  await page.goto('/')
  await expect(page.locator('.chart-title')).toContainText('ETH/USD', {
    timeout: 30000,
  })
  await expect(page.locator('.feed')).toHaveText('Live feed', {
    timeout: 25000,
  })
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(
            localStorage.getItem(
              'heartchart.v1.drawings.hyperliquid:perp:ETH',
            ) || 'null',
          )?.length ?? 0,
      ),
    )
    .toBe(1)
  await expect
    .poll(
      () =>
        page.evaluate(
          () =>
            new Promise<string[]>((resolve, reject) => {
              const request = indexedDB.open('heartchart-market-history', 1)
              request.onerror = () => reject(request.error)
              request.onupgradeneeded = () =>
                request.result.createObjectStore('history')
              request.onsuccess = () => {
                const db = request.result
                const tx = db.transaction('history')
                const keys = tx.objectStore('history').getAllKeys()
                keys.onsuccess = () => resolve(keys.result.map(String))
                keys.onerror = () => reject(keys.error)
              }
            }),
        ),
      { timeout: 30000 },
    )
    .toContain('hyperliquid:perp:ETH/4h')
  expect(
    await page.evaluate(() => {
      const options = JSON.parse(
        localStorage.getItem('heartchart.v1.options') || '{}',
      )
      const lists = JSON.parse(
        localStorage.getItem('heartchart.v1.lists') || '[]',
      )
      return [
        options.market,
        options.defaultExchange,
        lists[0].symbols[0],
        localStorage.getItem('heartchart.v1.drawings.ETH') !== null,
      ]
    }),
  ).toEqual([
    'hyperliquid:perp:ETH',
    'hyperliquid',
    'hyperliquid:perp:ETH',
    true,
  ])
  await expect(
    page.locator('.watch-row').filter({ hasText: 'ETH/USD' }),
  ).toBeVisible()
  await expect(page.locator('.chart-message')).toHaveCount(0)
})
