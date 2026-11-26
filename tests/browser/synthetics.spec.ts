import { test, expect } from './sample-market-fixture'
import { readFile } from 'node:fs/promises'

test.beforeEach(async ({ chartFixture }) => chartFixture())

test('charts and persists a cross-exchange synthetic with a close-only export', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'Synthetic instruments', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'synthetics' })
  await editor.getByLabel('Search market b').fill('ETHUSDT')
  await editor.getByRole('combobox', { name: 'Market B', exact: true }).selectOption('fixture-c:perp:ETHUSDT', { timeout: 22000 })
  await editor.getByLabel('Instrument name').fill('Cross-venue BTC / ETH')
  await editor.getByRole('button', { name: 'Save and open chart' }).click()
  await expect(page.locator('.chart-title')).toContainText('Cross-venue BTC / ETH')
  await expect(page.locator('.chart-title')).toContainText('SYNTHETIC')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect(page.locator('.legend-vol')).toHaveCount(0)
  await page.screenshot({ path: '.qa/expansion-synthetics-desktop.png' })
  await page.getByRole('button', { name: 'More chart actions' }).click()
  const file = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export candle CSV' }).click()
  const rows = (await readFile(await (await file).path(), 'utf8')).split('\n')
  expect(rows[0]).toBe('UTC,Value')
  expect(rows.length).toBeGreaterThan(30)
  await page.reload()
  await expect(page.locator('.chart-title')).toContainText('Cross-venue BTC / ETH')
})

test('opens searchable comparison legs on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: 'More chart actions' }).click()
  await page.getByRole('button', { name: 'Synthetic instruments', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'synthetics' })
  await expect(editor.getByLabel('Search market a')).toBeVisible()
  await expect(editor.getByLabel('Search market b')).toBeVisible()
  await page.screenshot({ path: '.qa/expansion-synthetics-mobile.png' })
})
