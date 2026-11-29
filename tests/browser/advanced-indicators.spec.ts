import { expect, test, type Page } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { advanceDefinitions, fixtureHistory } from './advanced-indicator-fixtures'

test.beforeEach(async ({ page }) => fixtureHistory(page))

test('opens the EMA and VOL editors from the chart and saves their settings', async ({ page }) => {
  await page.goto('/preview')
  const dialog = page.getByRole('dialog', { name: 'indicators' })
  await page.getByTitle('Configure EMA', { exact: true }).click()
  const period = dialog.getByLabel('EMA parameters')
  await period.fill('34')
  await period.press('Tab')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByTitle('Configure EMA')).toContainText('34')
  await page.getByTitle('Configure VOL', { exact: true }).click()
  await dialog.getByLabel('Placement').selectOption('price')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.reload()
  await page.getByTitle('Configure VOL', { exact: true }).click()
  await expect(dialog.getByLabel('Placement')).toHaveValue('price')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await page.getByTitle('Configure EMA', { exact: true }).click()
  await expect(period).toHaveValue('34')
})

async function openLibrary(page: Page) {
  await page.getByRole('button', { name: 'Indicators', exact: true }).click()
  const modal = page.getByRole('dialog', { name: 'indicators' })
  await expect(modal.getByLabel('Search indicators')).toBeVisible()
  return modal
}

test('discovers, customizes and saves new studies and applies their template', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  let modal = await openLibrary(page)
  await modal.getByLabel('Search indicators').fill('least squares')
  const regression = modal.getByRole('button', { name: /Linear Regression Channel/ })
  await expect(regression).toBeVisible()
  await regression.click()
  await regression.click()
  await modal.getByLabel('Search indicators').fill('moving average ribbon')
  await modal.getByRole('button', { name: /Moving Average Ribbon/ }).click()
  await modal.getByRole('button', { name: 'Favorite RIBBON' }).click()
  await modal.getByRole('button', { name: /On chart/ }).click()
  await expect(modal.getByLabel('LINREG parameters')).toHaveCount(2)
  await modal.getByLabel('LINREG parameters').first().fill('15, 1.5')
  await modal.getByLabel('LINREG parameters').first().press('Tab')
  await modal.getByRole('button', { name: 'Configure LINREG' }).first().click()
  await modal.getByLabel('Fill opacity %').fill('25')
  await modal.getByLabel('Fill opacity %').press('Tab')
  await modal.getByLabel('Threshold levels').fill('64000')
  await modal.getByLabel('Threshold levels').press('Tab')
  await modal.getByRole('button', { name: 'Configure RIBBON' }).click()
  await modal.getByLabel('Average type').selectOption('wma')
  await modal.getByLabel('Source').selectOption('hl2')
  await modal.getByRole('button', { name: 'Templates', exact: true }).click()
  await modal.getByLabel('Indicator template name').fill('Regression and ribbon')
  await modal.getByRole('button', { name: 'Save template' }).click()
  await modal.getByRole('button', { name: 'Apply', exact: true }).click()
  await expect(modal.getByLabel('LINREG parameters').first()).toHaveValue('15, 1.5')
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.study-chip').filter({ hasText: 'LINREG' })).toHaveCount(2)
  await page.screenshot({ path: '.qa/advanced-indicators-desktop.png' })
  await page.reload()
  await expect(page.locator('.study-chip').filter({ hasText: 'LINREG' }).first()).toContainText('15, 1.5')
  modal = await openLibrary(page)
  await modal.getByRole('button', { name: /On chart/ }).click()
  await modal.getByRole('button', { name: 'Configure LINREG' }).first().click()
  await expect(modal.getByLabel('Fill opacity %')).toHaveValue('25')
  await modal.getByRole('button', { name: 'Restore defaults' }).click()
  await expect(modal.getByLabel('LINREG parameters').first()).toHaveValue('50, 2')
})

test('filters on a phone, uses a custom timeframe and gates flow during replay', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'All timeframes' }).click()
  await page.getByLabel('Custom timeframe', { exact: true }).fill('45')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('.chart-title')).toContainText('45m')
  let modal = await openLibrary(page)
  await modal.getByLabel('Indicator category').selectOption('Volatility')
  await modal.getByLabel('Search indicators').fill('annualized log')
  await modal.getByRole('button', { name: /Historical Volatility/ }).click()
  await page.screenshot({ path: '.qa/advanced-indicators-mobile.png' })
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.study-chip').filter({ hasText: 'HVOL' })).toBeVisible()
  await page.getByRole('button', { name: 'Bar replay' }).click()
  const date = new Date(Date.now() - 2 * 86400000)
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60000)
  await page.getByLabel('Replay start date and time (local)').fill(local.toISOString().slice(0, 16))
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(page.getByLabel('Replay cursor')).toHaveText(/UTC$/)
  modal = await openLibrary(page)
  await modal.getByLabel('Indicator category').selectOption('Order flow')
  await expect(modal.getByRole('button', { name: /Cumulative Volume Delta/ })).toBeDisabled()
  await expect(modal.getByText(/Replay requires venue-reported/).first()).toBeVisible()
})

test('renders many additional studies on four active panes and measures interaction', async ({ page }) => {
  await page.setViewportSize({ width: 1920, height: 1080 })
  await page.addInitScript((desk) => localStorage.setItem('heartchart.v1.desk', JSON.stringify(desk)), advanceDefinitions())
  await page.goto('/')
  await expect(page.locator('.chart-cell')).toHaveCount(4)
  await expect(page.locator('.chart-cell .study-chip').filter({ hasText: 'SWING' })).toHaveCount(4)
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect(page.locator('.study-chip').filter({ hasText: 'LINREG' })).toHaveCount(4)
  const measured = page.evaluate(() => new Promise<number[]>((resolve) => {
    const frames: number[] = []
    let previous = 0
    function next(timestamp: number) {
      if (previous) frames.push(timestamp - previous)
      previous = timestamp
      if (frames.length === 100) resolve(frames.sort((a, b) => a - b))
      else requestAnimationFrame(next)
    }
    requestAnimationFrame(next)
  }))
  const canvas = (await page.locator('.chart-canvas').first().boundingBox())!
  await page.mouse.move(canvas.x + canvas.width / 2, canvas.y + canvas.height / 2)
  for (let i = 0; i < 28; i++) await page.mouse.wheel(0, i < 14 ? -24 : 24)
  const frames = await measured
  const stats = { panes: 4, studiesPerPane: 8, frames: frames.length, medianMs: frames[49], p95Ms: frames[94] }
  expect(stats.p95Ms).toBeLessThan(100)
  await writeFile('.qa/advanced-indicators-performance.json', JSON.stringify(stats, null, 2))
  await page.screenshot({ path: '.qa/advanced-indicators-four-charts.png' })
})

test('plots Binance taker history and disables volume studies on a synthetic comparison', async ({ page }) => {
  await page.addInitScript(() => {
    const tag = 'heartchart.v1.'
    const comparison = {
      key: 'synthetic:00000000-0000-4000-8000-000000000000', name: 'BTC / ETH test',
      a: 'hyperliquid:perp:BTC', b: 'hyperliquid:perp:ETH', operation: 'ratio',
    }
    localStorage.setItem(tag + 'syntheticInstruments', JSON.stringify([comparison]))
    if (!localStorage.getItem(tag + 'options'))
      localStorage.setItem(tag + 'options', JSON.stringify({ market: 'binance:spot:BTCUSDT', interval: '1h' }))
  })
  await page.goto('/')
  await expect(page.locator('.chart-title')).toContainText('Binance', { timeout: 25000 })
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  let modal = await openLibrary(page)
  await modal.getByLabel('Indicator category').selectOption('Order flow')
  await modal.getByRole('button', { name: /VDELTA Volume Delta/ }).click()
  await modal.getByRole('button', { name: 'Close', exact: true }).click()
  await page.locator('.chart-canvas').hover({ position: { x: 240, y: 175 } })
  await expect(page.locator('.study-chip').filter({ hasText: 'VDELTA' }).locator('.study-value')).toHaveText(/\d/)
  await page.screenshot({ path: '.qa/advanced-indicators-order-flow.png' })
  await page.getByRole('button', { name: 'Synthetic instruments', exact: true }).click()
  await page.getByRole('button', { name: /BTC \/ ETH test/ }).click()
  await expect(page.locator('.chart-title')).toContainText('SYNTHETIC')
  modal = await openLibrary(page)
  await modal.getByLabel('Indicator category').selectOption('Order flow')
  await expect(modal.getByRole('button', { name: /Taker Buy\/Sell Volume/ })).toBeDisabled()
  await expect(modal.getByText(/Requires traded volume/).first()).toBeVisible()
})
