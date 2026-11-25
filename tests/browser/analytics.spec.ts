import { expect, test } from '@playwright/test'

test('shows live perpetual metrics, settled funding history and a chart pane', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'Market analytics', exact: true }).click()
  const view = page.getByRole('dialog', { name: 'analytics' })
  await expect(view.getByText('Current open interest', { exact: true })).toBeVisible()
  await expect(view.getByText('Settled rates (%)', { exact: true })).toBeVisible({ timeout: 22000 })
  await expect(view.getByRole('region', { name: 'Historical open interest' })).toContainText('does not provide')
  const canvasCount = await page.locator('.chart-canvas canvas').count()
  await view.getByRole('checkbox', { name: 'Show funding rate pane' }).check()
  await page.screenshot({ path: '.qa/expansion-analytics-desktop.png' })
  await view.getByRole('button', { name: 'Close', exact: true }).click()
  await expect.poll(() => page.locator('.chart-canvas canvas').count(), { timeout: 22000 }).toBeGreaterThan(canvasCount)
  await page.screenshot({ path: '.qa/expansion-analytics-pane.png' })
  await page.reload()
  await page.getByRole('button', { name: 'Market analytics', exact: true }).click()
  await expect(view.getByRole('checkbox', { name: 'Show funding rate pane' })).toBeChecked()
})

for (const [venue, market] of [
  ['Binance', 'binance:perp:BTCUSDT'],
  ['OKX', 'okx:perp:BTC-USDT-SWAP'],
] as const) {
  test('loads settled funding and open interest from ' + venue, async ({ page }) => {
    await page.addInitScript((key) => {
      localStorage.setItem('heartchart.v1.options', JSON.stringify({ market: key, interval: '1h' }))
    }, market)
    await page.goto('/')
    await expect(page.locator('.chart-title')).toContainText(venue)
    await page.getByRole('button', { name: 'Market analytics', exact: true }).click()
    const view = page.getByRole('dialog', { name: 'analytics' })
    await expect(view.getByText('Settled rates (%)', { exact: true })).toBeVisible({ timeout: 22000 })
    const interest = view.getByText('Open interest (BTC)', { exact: true })
    const browserRestriction = view.getByText('OKX open interest history could not be read from this browser.', { exact: false })
    await expect(venue === 'OKX' ? interest.or(browserRestriction) : interest).toBeVisible({ timeout: 22000 })
    if (venue === 'OKX' && await browserRestriction.isVisible())
      await expect(view.getByRole('region', { name: 'Historical open interest' }).getByRole('button', { name: 'Retry' })).toBeVisible()
  })
}

test('shows a separately normalized Bybit open interest history on a phone', async ({ page }) => {
  await page.addInitScript(() => {
    localStorage.setItem('heartchart.v1.options', JSON.stringify({ market: 'bybit:perp:BTCUSDT', interval: '1h' }))
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('.chart-title')).toContainText('Bybit')
  await page.getByRole('button', { name: 'More chart actions' }).click()
  await page.getByRole('button', { name: 'Market analytics', exact: true }).click()
  const view = page.getByRole('dialog', { name: 'analytics' })
  await expect(view.getByText('Open interest (BTC)', { exact: true })).toBeVisible({ timeout: 22000 })
  await expect(view.getByText(/Period change/)).toBeVisible()
  await page.screenshot({ path: '.qa/expansion-analytics-mobile.png' })
})
