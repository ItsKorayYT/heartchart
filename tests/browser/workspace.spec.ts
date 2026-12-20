import { test, expect, chromium } from '@playwright/test'
import { selectDrawingTool } from './drawing-tools'
import { mkdir } from 'node:fs/promises'
test('mainnet chart, responsive views, market selection and workspace persistence', async ({
  page,
  context,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  const candles = page.waitForResponse(
    async (r) =>
      r.url().endsWith('/info') &&
      r.request().postData()?.includes('candleSnapshot') === true &&
      r.ok(),
  )
  await page.goto('/')
  await candles
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await page.getByRole('button', { name: 'Lines & channels', exact: true }).click()
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect(page.locator('.trade-row').first()).toBeVisible()
  await mkdir('.qa', { recursive: true })
  for (const [width, height] of [
    [1440, 900],
    [1920, 1080],
    [1024, 768],
    [768, 1024],
    [390, 844],
    [360, 740],
    [844, 390],
  ]) {
    await page.setViewportSize({ width, height })
    await page.waitForTimeout(150)
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    expect((await page.locator('.plot').boundingBox())!.width).toBeGreaterThan(
      200,
    )
    await page.screenshot({ path: '.qa/workspace-' + width + '.png' })
  }
  await page.setViewportSize({ width: 390, height: 844 })
  await page
    .locator('.mobile-nav')
    .getByRole('button', { name: 'Watchlist' })
    .click()
  await expect(page.locator('.watch-row').first()).toBeVisible()
  await page.locator('.watch-row').filter({ hasText: 'Ethereum' }).click()
  await expect(page.locator('.chart-title')).toContainText('ETH/USD')
  await page.getByRole('button', { name: 'All timeframes' }).click()
  await page
    .locator('.interval-pop')
    .getByRole('button', { name: '4h', exact: true })
    .click()
  await expect(page.locator('.chart-title')).toContainText('4h')
  await page.setViewportSize({ width: 1440, height: 900 })
  await page.getByRole('button', { name: 'Chart type', exact: true }).click()
  await page.locator('.mode-pop').getByText('Area', { exact: true }).click()
  await page.getByRole('button', { name: 'Indicators', exact: true }).click()
  await page
    .locator('.study-item')
    .filter({ hasText: 'Relative Strength' })
    .click()
  await page.getByRole('button', { name: /On chart/ }).click()
  await page.getByRole('textbox', { name: 'RSI parameters' }).fill('9')
  await page.getByRole('textbox', { name: 'RSI parameters' }).press('Tab')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await page.keyboard.press('/')
  await page
    .getByRole('textbox', { name: 'Search symbol or market name' })
    .fill('SUI')
  const star = page
    .locator('.result')
    .filter({ hasText: /Sui/ })
    .first()
    .locator('.icon-btn')
  await star.click()
  await page.keyboard.press('Escape')
  await expect(
    page.locator('.watch-row').filter({ hasText: 'SUI' }),
  ).toBeVisible()
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await selectDrawingTool(page, 'Trend line')
  const box = (await page.locator('.chart-canvas').boundingBox())!
  await page.mouse.click(box.x + 100, box.y + 135)
  await page.mouse.move(box.x + 240, box.y + 110)
  await page.mouse.click(box.x + 240, box.y + 110)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:ETH') || '[]')
            .length,
      ),
    )
    .toBe(1)
  await page.getByRole('button', { name: 'Undo drawing' }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:ETH') || '[]')
            .length,
      ),
    )
    .toBe(0)
  await page.getByRole('button', { name: 'Redo drawing' }).click()
  await page.reload()
  await expect(page.locator('.chart-title')).toContainText('ETH/USD')
  await expect(page.locator('.chart-title')).toContainText('4h')
  await expect(page.locator('.type-text')).toHaveText('Area')
  await expect(
    page.locator('.watch-row').filter({ hasText: 'SUI' }),
  ).toBeVisible()
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await page.evaluate(() => navigator.serviceWorker.ready)
  await expect
    .poll(() => page.evaluate(() => !!navigator.serviceWorker.controller))
    .toBe(true)
  await context.setOffline(true)
  await page.reload()
  await expect(page.locator('.feed')).toHaveText('Offline')
  await expect(page.locator('.cache-note')).toContainText('Cached history')
  await context.setOffline(false)
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.cache-note')).toHaveCount(0)
  await expect(page.locator('.trade-row').first()).toBeVisible()
  expect(errors).toEqual([])
})

test('Chrome accepts installation in a standard browser profile', async ({ baseURL }) => {
  const profile = await chromium.launchPersistentContext('', {
    baseURL,
    channel: process.env.PW_CHANNEL || 'chrome',
    headless: true,
  })
  try {
    const page = await profile.newPage()
    await page.goto('/')
    await page.evaluate(() => navigator.serviceWorker.ready)
    const cdp = await profile.newCDPSession(page)
    await expect
      .poll(
        async () =>
          (await cdp.send('Page.getInstallabilityErrors')).installabilityErrors,
      )
      .toEqual([])
  } finally {
    await profile.close()
  }
})
