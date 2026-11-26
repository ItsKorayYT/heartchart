#!/usr/bin/env node
/**
 * Deterministic desktop/mobile screenshots for the final integration report.
 *
 * Uses fixed Hyperliquid candle fixtures and seeds the workspace through the
 * app's own saved desk, so the captures do not depend on live market data or a
 * hand-written desk schema. Requires the built canonical preview
 * (default http://127.0.0.1:4173).
 *
 * Usage: node scripts/integration-screenshots.mjs
 */
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const BASE = process.env.SCREENSHOT_BASE || 'http://127.0.0.1:4173'
const OUT = resolve(process.cwd(), 'docs/screenshots')
await mkdir(OUT, { recursive: true })

const source =
  'indicator("Integration EMA", overlay=true)\nfast = ta.ema(close, 9)\nslow = ta.sma(close, 21)\nplot(fast, "EMA", "#be53ff", width=3)\nplot(slow, "SMA")'

const script = () => ({
  id: 'integration-script-' + Math.random().toString(36).slice(2, 8),
  documentId: 'integration-script',
  version: { id: 'v1', savedAt: Date.now(), source },
  visible: true,
  inputs: {},
  alerts: [],
})

async function fixtures(page) {
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    const headers = {
      'access-control-allow-origin': '*',
      'access-control-allow-headers': 'content-type',
    }
    if (route.request().method() === 'OPTIONS') return route.fulfill({ status: 204, headers })
    const body = route.request().postDataJSON()
    if (body.type === 'metaAndAssetCtxs')
      return route.fulfill({
        headers,
        json: [
          { universe: [{ name: 'BTC', szDecimals: 5, maxLeverage: 40 }] },
          [{ markPx: '64000', midPx: '64000', prevDayPx: '63800', dayNtlVlm: '100000' }],
        ],
      })
    if (body.type === 'spotMetaAndAssetCtxs')
      return route.fulfill({ headers, json: [{ tokens: [], universe: [] }, []] })
    if (body.type === 'candleSnapshot') {
      const { startTime, endTime, interval } = body.req
      const step = interval === '15m' ? 900000 : 3600000
      const rows = []
      for (let time = Math.ceil(startTime / step) * step; time <= endTime && rows.length < 1200; time += step) {
        const index = time / step
        const price = Math.round((64000 + 1700 * Math.sin(index * 0.47) + (index % 120) * 5) * 100) / 100
        rows.push({
          t: time, s: 'BTC', i: interval,
          o: String(price - 70), h: String(price + 260), l: String(price - 180), c: String(price),
          v: String(12 + (index % 37)), n: 60,
        })
      }
      return route.fulfill({ headers, json: rows })
    }
    return route.fulfill({ headers, json: [] })
  })
}

async function settle(page) {
  await page.waitForFunction(
    () => {
      const text = document.querySelector('.ohlc strong')?.textContent?.trim() ?? ''
      return /[0-9]/.test(text)
    },
    undefined,
    { timeout: 90000 },
  )
}

async function session(browser, viewport) {
  const context = await browser.newContext({ viewport })
  const page = await context.newPage()
  await fixtures(page)
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await settle(page)
  return { context, page }
}

async function readDesk(page) {
  return page.evaluate(() => JSON.parse(localStorage.getItem('heartchart.v1.desk') || 'null'))
}

async function writeDesk(page, desk) {
  await page.evaluate((state) => localStorage.setItem('heartchart.v1.desk', JSON.stringify(state)), desk)
  await page.reload({ waitUntil: 'domcontentloaded' })
  await settle(page)
}

async function shot(page, name) {
  await page.waitForTimeout(700)
  await page.screenshot({ path: resolve(OUT, name), fullPage: false })
  console.log('saved', name)
}

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' })
const errors = []
try {
  // Desktop: Heikin Ashi with a script, plus a second comparison-free pane set.
  {
    const { context, page } = await session(browser, { width: 1440, height: 900 })
    page.on('pageerror', (error) => errors.push('desktop: ' + error.message))
    const desk = await readDesk(page)
    desk.panes = desk.panes.slice(0, 1)
    desk.layout = 'single'
    desk.active = 0
    desk.panes[0].charting = { ...(desk.panes[0].charting || {}), type: 'heikinAshi' }
    desk.panes[0].scripts = [script()]
    await writeDesk(page, desk)
    await page.getByLabel('Script indicators').first().waitFor({ timeout: 60000 })
    await shot(page, 'integration-desktop-heikin-script.png')
    await context.close()
  }

  // Desktop: four panes with independent representations and scripts.
  {
    const { context, page } = await session(browser, { width: 1920, height: 1080 })
    page.on('pageerror', (error) => errors.push('grid: ' + error.message))
    await page.getByRole('button', { name: 'Chart layout' }).click()
    await page.getByRole('button', { name: 'Four-chart grid' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await page.locator('.chart-cell').nth(3).waitFor()
    const desk = await readDesk(page)
    const types = ['heikinAshi', 'renko', 'heikinAshi', 'kagi']
    desk.panes = desk.panes.slice(0, 4).map((pane, index) => ({
      ...pane,
      charting: { ...(pane.charting || {}), type: types[index] },
      scripts: [script()],
    }))
    desk.layout = 'grid'
    desk.active = 0
    await writeDesk(page, desk)
    await page.locator('.chart-cell').nth(3).waitFor()
    await page.waitForTimeout(1500)
    await shot(page, 'integration-desktop-four-panes.png')
    await context.close()
  }

  // Mobile: Heikin Ashi with a script and the mobile chart-type control.
  {
    const { context, page } = await session(browser, { width: 390, height: 844 })
    page.on('pageerror', (error) => errors.push('mobile: ' + error.message))
    const desk = await readDesk(page)
    desk.panes = desk.panes.slice(0, 1)
    desk.layout = 'single'
    desk.active = 0
    desk.panes[0].charting = { ...(desk.panes[0].charting || {}), type: 'heikinAshi' }
    desk.panes[0].scripts = [script()]
    await writeDesk(page, desk)
    await page.getByLabel('Script indicators').first().waitFor({ timeout: 60000 })
    await shot(page, 'integration-mobile-heikin-script.png')
    await context.close()
  }
} finally {
  await browser.close()
}
if (errors.length) {
  console.error('page errors:', errors)
  process.exitCode = 1
}
