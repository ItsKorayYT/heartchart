import { expect, test, type Page } from '@playwright/test'
import { readFileSync } from 'node:fs'

/**
 * End-to-end coverage for the simulated trading features.
 *
 * Every assertion is about *simulated* state: no order ever leaves the browser.
 * Tests use the default chart market (loaded through the normal market-data
 * pipeline) and never depend on a specific provider's price level.
 */

async function waitForMarket(page: Page) {
  await page.goto('/')
  // The chart legend shows a real price once history has loaded.
  await expect(page.locator('.ohlc strong').first()).not.toHaveText(/^[—-]?$/, {
    timeout: 90000,
  })
}

async function openPaperPanel(page: Page) {
  await page.getByTestId('open-paper-trading').click()
  await expect(page.getByTestId('paper-trading-panel')).toBeVisible()
}

async function placeMarketOrder(page: Page, side: 'buy' | 'sell', qty = '0.01') {
  await page.getByTestId(side === 'buy' ? 'paper-order-buy' : 'paper-order-sell').click()
  await page.getByTestId('paper-order-qty').fill(qty)
  await page.getByTestId('paper-order-review').click()
  await expect(page.getByRole('group', { name: 'Order review' })).toBeVisible()
  await page.getByTestId('paper-order-confirm').click()
  await expect(page.getByTestId('paper-order-status')).toContainText(/filled|resting|accepted/i)
}

test('paper trading places, marks and closes a simulated position', async ({ page }) => {
  await waitForMarket(page)
  await openPaperPanel(page)
  await expect(page.getByTestId('paper-trading-panel')).toContainText(/Paper|Simulated/i)

  await placeMarketOrder(page, 'buy')

  // The chart projects the simulated entry onto the price pane.
  // The level container is a zero-height anchor; its label is the visible part.
  await expect(page.locator('[data-testid=chart-trade-level] button').first()).toBeVisible({
    timeout: 15000,
  })

  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Positions/ }).click()
  await expect(page.getByTestId('paper-positions')).toBeVisible()
  await expect(page.getByTestId('paper-positions')).toContainText(/Long|Buy/i)

  // Close 100% of the position.
  await page.locator('[data-testid=paper-close-position][data-fraction="1"]').first().click()
  await expect(page.getByTestId('paper-positions')).toContainText(/No open positions|Flat/i, {
    timeout: 15000,
  })

  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^History/ }).click()
  await expect(page.getByTestId('paper-history')).toContainText(/entry|reduce|closed/i)

  // Reset is destructive and therefore requires an explicit confirmation.
  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Account/ }).click()
  await page.getByTestId('paper-account-reset').first().click()
  await expect(page.getByTestId('paper-account-reset-confirm')).toBeVisible()
  await page.getByTestId('paper-account-reset-confirm').click()
  await expect(page.getByTestId('paper-trading-panel')).toContainText('10,000', {
    timeout: 15000,
  })
})

test('a resting paper limit order can be modified and cancelled', async ({ page }) => {
  await waitForMarket(page)
  await openPaperPanel(page)
  await page.getByTestId('paper-order-sell').click()
  await page.getByTestId('paper-order-type').selectOption('limit')
  const price = page.getByTestId('paper-order-price')
  const current = Number((await price.inputValue()).replace(/,/g, '')) || 1
  // Far from the market so the order cannot fill immediately.
  await price.fill((current * 1.5).toFixed(2))
  await page.getByTestId('paper-order-qty').fill('0.01')
  await page.getByTestId('paper-order-review').click()
  await page.getByTestId('paper-order-confirm').click()
  await expect(page.getByTestId('paper-order-status')).toContainText(/resting|open/i)

  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Orders/ }).click()
  await expect(page.getByTestId('paper-orders')).toBeVisible()
  await page.getByTestId('paper-order-modify').first().click()
  const modifyPrice = page.getByTestId('paper-order-modify-price').first()
  const modified = (Number((await modifyPrice.inputValue()).replace(/,/g, '')) || current) * 1.1
  await modifyPrice.fill(modified.toFixed(2))
  await page.getByTestId('paper-order-modify-save').first().click()
  await page.getByTestId('paper-order-modify').first().click()
  const saved = Number(
    (await page.getByTestId('paper-order-modify-price').first().inputValue()).replace(/,/g, ''),
  )
  expect(saved).toBeCloseTo(modified, 1)
  await page.getByRole('button', { name: 'Cancel modification' }).first().click()

  await page.getByTestId('paper-cancel-order').first().click()
  await expect(page.getByTestId('paper-orders')).toContainText(/cancel|No open orders/i, {
    timeout: 15000,
  })
})

test('replay trading uses a dedicated account and only revealed candles', async ({ page }) => {
  await waitForMarket(page)
  await page.getByRole('button', { name: 'Bar replay' }).click()
  await page.getByRole('button', { name: 'Select replay candle in this pane' }).first().click()
  await expect(page.getByLabel('Replay cursor')).toHaveText(/UTC$/)

  await openPaperPanel(page)
  const replayBadge = page
    .getByTestId('paper-trading-panel')
    .locator('.badge')
    .filter({ hasText: 'Replay practice' })
  await expect(replayBadge).toHaveCount(1)
  await placeMarketOrder(page, 'buy')

  // Advancing one candle must keep the position and move the practice cursor.
  const before = await page.getByLabel('Replay cursor').innerText()
  await page.getByRole('button', { name: 'Advance one candle' }).click()
  await expect(page.getByLabel('Replay cursor')).not.toHaveText(before)
  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Positions/ }).click()
  await expect(page.getByTestId('paper-positions')).toContainText(/Long|Buy/i)

  // Live price updates must never reach the practice account.
  const clockBefore = await page.getByLabel('Replay cursor').innerText()
  await page.waitForTimeout(1200)
  await expect(page.getByLabel('Replay cursor')).toHaveText(clockBefore)

  await page.getByRole('button', { name: 'Exit replay' }).click()
  await expect(replayBadge).toHaveCount(0)
  // The finished session is archived for later review.
  const records = await page.evaluate(() =>
    JSON.parse(localStorage.getItem('heartchart.v1.replayPracticeSessions') ?? '[]'),
  )
  expect(Array.isArray(records) ? records.length : 0).toBeGreaterThan(0)
  expect(records[0].accountName).toMatch(/replay/i)
})

test('the journal imports completed paper trades automatically', async ({ page }) => {
  await waitForMarket(page)
  await openPaperPanel(page)
  await placeMarketOrder(page, 'buy')
  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Positions/ }).click()
  await page.locator('[data-testid=paper-close-position][data-fraction="1"]').first().click()
  await page.waitForTimeout(800)

  await page.getByTestId('open-trading-journal').click()
  const rows = page.getByTestId('journal-trade-row')
  await expect(rows.first()).toBeVisible({ timeout: 20000 })
  await expect(rows.first()).toContainText(/paper|simulated/i)
})

test('the strategy tester runs a preset backtest and exports trades', async ({ page }) => {
  test.setTimeout(180_000)
  await waitForMarket(page)
  await page.getByTestId('open-strategy-tester').click()
  await expect(page.getByTestId('strategy-instrument')).toBeVisible()
  await page.getByTestId('strategy-preset').selectOption('ema-crossover')
  await page.getByTestId('strategy-load').click()
  await expect(page.getByTestId('strategy-bars')).toContainText(/bars/i, { timeout: 120000 })
  await page.getByTestId('strategy-run').click()
  await expect(page.getByTestId('strategy-results')).toBeVisible({ timeout: 150_000 })
  await expect(page.getByTestId('strategy-results')).toContainText(/Net profit|Return/i)

  const download = page.waitForEvent('download')
  await page.getByTestId('strategy-export-csv').click()
  const file = await download
  expect(file.suggestedFilename()).toMatch(/\.csv$/i)
  const text = readFileSync(await file.path(), 'utf8')
  expect(text.split(/\r?\n/)[0]).toMatch(/entry/i)
})

test('mobile layout keeps the paper trading panel usable', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await waitForMarket(page)
  await page.locator('.mobile-nav').getByText('More').click()
  await page.getByTestId('mobile-paper-trading').click()
  await expect(page.getByTestId('paper-trading-panel')).toBeVisible()
  await placeMarketOrder(page, 'buy')
  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Positions/ }).click()
  await expect(page.getByTestId('paper-positions')).toContainText(/Long|Buy/i)
  await page.screenshot({ path: '.qa/trading-mobile.png' })
})

test('mobile navigation reaches the strategy tester and the trading journal', async ({ page }) => {
  test.setTimeout(120_000)
  await page.setViewportSize({ width: 390, height: 844 })
  await waitForMarket(page)

  const more = page.locator('.mobile-nav').getByText('More')
  await more.click()
  await expect(page.getByTestId('mobile-strategy-tester')).toBeVisible()
  await expect(page.getByTestId('mobile-trading-journal')).toBeVisible()

  await page.getByTestId('mobile-strategy-tester').click()
  await expect(page.getByRole('dialog', { name: 'strategies' })).toBeVisible()
  await expect(page.getByTestId('strategy-instrument')).toBeVisible()
  await page.keyboard.press('Escape')

  await more.click()
  await page.getByTestId('mobile-trading-journal').click()
  await expect(page.getByRole('dialog', { name: 'journal' })).toBeVisible()
  await expect(page.getByTestId('journal-new')).toBeVisible()
  await page.screenshot({ path: '.qa/trading-mobile-nav.png' })
})

test('restarting replay starts from a clean practice ledger', async ({ page }) => {
  test.setTimeout(150_000)
  await waitForMarket(page)
  await page.getByRole('button', { name: 'Bar replay' }).click()
  await page.getByRole('button', { name: 'Select replay candle in this pane' }).first().click()
  await expect(page.getByLabel('Replay cursor')).toHaveText(/UTC$/)

  await openPaperPanel(page)
  await placeMarketOrder(page, 'buy')
  await page.getByRole('button', { name: 'Advance one candle' }).click()
  await page.getByRole('button', { name: 'Advance one candle' }).click()

  const readPractice = () =>
    page.evaluate(() => {
      const accounts = JSON.parse(
        localStorage.getItem('heartchart.v1.paperTradingAccounts') ?? '[]',
      ) as {
        id: string
        kind?: string
        state: {
          fills: unknown[]
          positions: unknown[]
          orders: { status: string }[]
          clock: number
        }
      }[]
      return accounts
        .filter((account) => account.kind === 'replay')
        .map((account) => ({
          id: account.id,
          fills: account.state.fills.length,
          positions: account.state.positions.length,
          openOrders: account.state.orders.filter((order) => order.status === 'open').length,
          clock: account.state.clock,
        }))
    })

  const before = await readPractice()
  expect(before.length).toBeGreaterThan(0)
  expect(before[0].fills).toBeGreaterThan(0)

  await page.getByRole('button', { name: 'Restart replay' }).click()
  await expect.poll(async () => (await readPractice())[0]?.fills, { timeout: 20000 }).toBe(0)

  const after = await readPractice()
  expect(after[0].positions).toBe(0)
  expect(after[0].openOrders).toBe(0)
  // The restarted session is anchored at the chosen cursor, not the old one.
  expect(after[0].clock).toBeLessThanOrEqual(before[0].clock)

  // The finished practice session remains archived for review.
  const records = await page.evaluate(
    () => JSON.parse(localStorage.getItem('heartchart.v1.replayPracticeSessions') ?? '[]').length,
  )
  expect(records).toBeGreaterThan(0)
})

test('the ticket exposes post-only and time-in-force only where supported', async ({ page }) => {
  test.setTimeout(120_000)
  await waitForMarket(page)
  await openPaperPanel(page)

  const postOnly = page.getByTestId('paper-order-post-only')
  const timeInForce = page.getByTestId('paper-order-tif')
  const type = page.getByTestId('paper-order-type')

  await expect(postOnly).toHaveCount(0)
  await expect(timeInForce).toHaveCount(0)

  await type.selectOption('limit')
  await expect(postOnly).toBeVisible()
  await expect(timeInForce).toBeVisible()

  await type.selectOption('stop-limit')
  await expect(postOnly).toHaveCount(0)
  await expect(timeInForce).toBeVisible()

  await type.selectOption('take-profit')
  await expect(postOnly).toHaveCount(0)
  await expect(timeInForce).toHaveCount(0)

  await type.selectOption('market')
  await expect(postOnly).toHaveCount(0)
  await expect(timeInForce).toHaveCount(0)

  // A post-only limit that would take liquidity is cancelled with a reason.
  await type.selectOption('limit')
  const price = page.getByTestId('paper-order-price')
  const last = Number((await price.inputValue()).replace(/,/g, '')) || 1
  await price.fill((last * 1.1).toFixed(2))
  await page.getByTestId('paper-order-qty').fill('0.01')
  await postOnly.check()
  await page.getByTestId('paper-order-review').click()
  await page.getByTestId('paper-order-confirm').click()
  await expect(page.getByTestId('paper-order-status')).toContainText(/post-only/i, {
    timeout: 15000,
  })
})
