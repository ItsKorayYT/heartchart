import { test, expect } from './sample-market-fixture'
import { readFile } from 'node:fs/promises'

test('creates, favorites and persists a seven-minute aggregate with aligned CSV timestamps', async ({ page, chartFixture }) => {
  await chartFixture()
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'All timeframes' }).click()
  await page.getByLabel('Custom timeframe', { exact: true }).fill('7')
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('.chart-title')).toContainText('7m')
  await expect(page.locator('.chart-title')).toContainText('From 1m')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'All timeframes' }).click()
  await page.getByRole('button', { name: 'Favorite timeframe 7m' }).click()
  await page.screenshot({ path: '.qa/expansion-timeframes-desktop.png' })
  await page.reload()
  await expect(page.getByRole('button', { name: '7m', exact: true }).first()).toBeVisible()
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'More chart actions' }).click()
  const download = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export candle CSV' }).click()
  const csv = await readFile(await (await download).path(), 'utf8')
  const times = csv.split('\n').slice(1).map((row) => Date.parse(row.split(',')[0]))
  expect(times.length).toBeGreaterThan(30)
  expect(times.every((time) => time % 420000 === 0)).toBe(true)
})

test('opens the custom timeframe editor on a phone', async ({ page, chartFixture }) => {
  let unavailable = true
  await chartFixture({ discoveryBlocked: () => unavailable })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByText('Sample A market unavailable', { exact: true })).toBeVisible()
  unavailable = false
  await page.getByRole('button', { name: 'Retry discovery' }).click()
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'All timeframes' }).click()
  await page.getByLabel('Custom timeframe', { exact: true }).fill('45')
  await page.screenshot({ path: '.qa/expansion-timeframes-mobile.png' })
  await page.getByRole('button', { name: 'Add', exact: true }).click()
  await expect(page.locator('.chart-title')).toContainText('45m')
  await expect(page.locator('.chart-title')).toContainText('From 15m')
})
