import { expect, test } from '@playwright/test'
import { readFile } from 'node:fs/promises'

test('creates, favorites and persists a seven-minute aggregate with aligned CSV timestamps', async ({ page }) => {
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

test('opens the custom timeframe editor on a phone', async ({ page }) => {
  let unavailable = true
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    const headers = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'content-type' }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    if (body.type === 'metaAndAssetCtxs') {
      if (unavailable) return route.fulfill({ status: 503, headers, body: 'Temporary venue outage' })
      return route.fulfill({ headers, json: [
        { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }] },
        [{ markPx: '60000', midPx: '60000', prevDayPx: '59800', dayNtlVlm: '100000' }],
      ] })
    }
    if (body.type === 'spotMetaAndAssetCtxs')
      return route.fulfill({ headers, json: [{ tokens: [], universe: [] }, []] })
    if (body.type === 'candleSnapshot') {
      const { startTime, endTime, interval, coin } = body.req
      const step = interval === '15m' ? 900000 : 3600000
      const rows = []
      for (let time = Math.ceil(startTime / step) * step; time <= endTime; time += step)
        rows.push({ t: time, s: coin, i: interval, o: '60000', h: '60200', l: '59900', c: '60100', v: '12', n: 35 })
      return route.fulfill({ headers, json: rows })
    }
    return route.fulfill({ headers, json: [] })
  })
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.getByText('Hyperliquid market unavailable', { exact: true })).toBeVisible()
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
