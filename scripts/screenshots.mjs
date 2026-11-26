#!/usr/bin/env node
/**
 * Captures the desktop and mobile screenshots used in the integration report.
 * Requires the isolated production preview on http://127.0.0.1:4174.
 *
 * Usage: node scripts/screenshots.mjs
 */
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const BASE = process.env.SCREENSHOT_BASE || 'http://127.0.0.1:4174'
const OUT = resolve(process.cwd(), 'docs/screenshots')
await mkdir(OUT, { recursive: true })

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' })
const errors = []

async function settle(page, timeout = 90000) {
  // The chart legend shows a real price once history has loaded; never accept
  // the dash placeholder.
  await page.waitForFunction(
    () => {
      const text = document.querySelector('.ohlc strong')?.textContent?.trim() ?? ''
      return /[0-9]/.test(text) && text !== '-' && text !== '\u2014'
    },
    undefined,
    { timeout },
  )
}

async function shot(page, name) {
  await page.screenshot({ path: resolve(OUT, name), fullPage: false })
  console.log('saved', name)
}

try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await desktop.newPage()
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await settle(page)
  await shot(page, 'desktop-crypto.png')

  // Global search: providers, latency badges and asset-class filters.
  await page.locator('.toolbar-symbol').click()
  await page.getByRole('dialog').waitFor()
  const search = page.getByRole('textbox', { name: 'Search symbol or market name' })
  await search.fill('TSLA')
  // HIP-3 namespaces load lazily on the first search; wait for the equity-linked row.
  const hip3Row = page
    .locator('.result')
    .filter({ hasText: 'TSLA/USD' })
    .filter({ hasText: 'HIP-3' })
    .first()
  await hip3Row.waitFor({ timeout: 120000 })
  await shot(page, 'desktop-global-search.png')

  // HIP-3 equity-linked perpetual chart.
  await hip3Row.locator('.result-asset').click()
  await page.waitForFunction(
    () => document.querySelector('.pair-symbol')?.textContent?.includes('TSLA/USD'),
    undefined,
    { timeout: 60000 },
  )
  await settle(page)
  await shot(page, 'desktop-hip3.png')

  // Market data settings (providers, credentials, HIP-3 namespaces).
  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.getByRole('button', { name: 'Exchanges', exact: true }).click()
  await page.getByRole('dialog').waitFor()
  await page.waitForTimeout(800)
  await shot(page, 'desktop-market-data-settings.png')
  await desktop.close()

  // Mobile layout.
  const mobile = await browser.newContext({
    viewport: { width: 390, height: 844 },
    isMobile: true,
    deviceScaleFactor: 2,
  })
  const phone = await mobile.newPage()
  phone.on('pageerror', (error) => errors.push('mobile pageerror: ' + error.message))
  await phone.goto(BASE, { waitUntil: 'domcontentloaded' })
  await settle(phone)
  await shot(phone, 'mobile-crypto.png')
  await phone.getByRole('button', { name: 'Markets', exact: true }).click()
  await phone.getByRole('dialog').waitFor()
  await phone.locator('.result').first().waitFor({ timeout: 90000 })
  await shot(phone, 'mobile-market-search.png')
  await mobile.close()
} catch (error) {
  console.error('screenshot failed:', error)
  for (const page of browser.contexts().flatMap((context) => context.pages())) {
    try {
      await page.screenshot({ path: resolve(OUT, 'debug-failure.png') })
      console.log('debug page text:', (await page.locator('body').innerText()).slice(0, 500))
    } catch {}
  }
  process.exitCode = 1
} finally {
  await browser.close()
  if (errors.length) console.log('page errors:', errors.slice(0, 5))
}
