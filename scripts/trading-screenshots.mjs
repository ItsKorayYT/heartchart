#!/usr/bin/env node
/**
 * Captures the desktop and mobile screenshots of the simulated trading features.
 * Requires the isolated production preview on http://127.0.0.1:4175
 * (`npm run preview -- --host 127.0.0.1 --port 4175 --strictPort`).
 *
 * Usage: node scripts/trading-screenshots.mjs
 */
import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'
import { resolve } from 'node:path'

const BASE = process.env.SCREENSHOT_BASE || 'http://127.0.0.1:4175'
const OUT = resolve(process.cwd(), 'docs/screenshots')
await mkdir(OUT, { recursive: true })

const browser = await chromium.launch({ channel: process.env.PW_CHANNEL || 'chrome' })
const errors = []

async function settle(page, timeout = 90000) {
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

async function openPaper(page) {
  await page.getByTestId('open-paper-trading').click()
  await page.getByTestId('paper-trading-panel').waitFor()
}

async function placeBuy(page, qty = '0.01') {
  await page.getByTestId('paper-order-buy').click()
  await page.getByTestId('paper-order-qty').fill(qty)
  await page.getByTestId('paper-order-review').click()
  await page.getByTestId('paper-order-confirm').click()
  await page.getByTestId('paper-order-status').waitFor()
}

try {
  const desktop = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await desktop.newPage()
  page.on('pageerror', (error) => errors.push('pageerror: ' + error.message))
  await page.goto(BASE, { waitUntil: 'domcontentloaded' })
  await settle(page)

  // Paper trading: order ticket with live estimate, then a marked position.
  await openPaper(page)
  await page.waitForTimeout(1200)
  await shot(page, 'desktop-paper-trading-ticket.png')
  await placeBuy(page)
  await page.waitForTimeout(1200)
  await shot(page, 'desktop-paper-trading-position.png')
  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Positions/ }).click()
  await page.waitForTimeout(400)
  await shot(page, 'desktop-paper-trading-positions.png')
  await page.getByTestId('paper-trading-panel').getByRole('button', { name: /^Account/ }).click()
  await page.waitForTimeout(400)
  await shot(page, 'desktop-paper-trading-account.png')

  // Strategy tester: builder + a completed run.
  await page.getByTestId('open-strategy-tester').click()
  await page.getByTestId('strategy-instrument').waitFor()
  await page.getByTestId('strategy-preset').selectOption('ema-crossover')
  await page.waitForTimeout(500)
  await shot(page, 'desktop-strategy-builder.png')
  await page.getByTestId('strategy-load').click()
  await page.getByTestId('strategy-bars').filter({ hasText: /bars/i }).waitFor({ timeout: 120000 })
  await page.getByTestId('strategy-run').click()
  await page.getByTestId('strategy-results').waitFor({ timeout: 150000 })
  await page.waitForTimeout(800)
  await shot(page, 'desktop-backtest-report.png')
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

  // Trading journal with its analytics view.
  await page.getByTestId('open-trading-journal').click()
  await page.getByTestId('journal-empty').or(page.getByTestId('journal-trade-row').first()).waitFor({
    timeout: 30000,
  })
  await shot(page, 'desktop-trading-journal.png')
  await page.getByTestId('journal-analytics').count()
  const analyticsTab = page.getByRole('dialog').getByRole('button', { name: 'Analytics' })
  if (await analyticsTab.count()) {
    await analyticsTab.first().click()
    await page.waitForTimeout(600)
    await shot(page, 'desktop-trading-journal-analytics.png')
  }
  await desktop.close()

  // Replay trading, desktop.
  const replayContext = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const replayPage = await replayContext.newPage()
  replayPage.on('pageerror', (error) => errors.push('replay pageerror: ' + error.message))
  await replayPage.goto(BASE, { waitUntil: 'domcontentloaded' })
  await settle(replayPage)
  await replayPage.getByRole('button', { name: 'Bar replay' }).click()
  await replayPage.getByRole('button', { name: 'Select replay candle in this pane' }).first().click()
  await replayPage.getByTestId('open-paper-trading').click()
  await replayPage.getByTestId('paper-trading-panel').waitFor()
  await placeBuy(replayPage)
  await replayPage.getByRole('button', { name: 'Advance one candle' }).click()
  await replayPage.waitForTimeout(1200)
  await shot(replayPage, 'desktop-replay-trading.png')
  await replayContext.close()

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
  await phone.getByTestId('mobile-paper-trading').click()
  await phone.getByTestId('paper-trading-panel').waitFor()
  await placeBuy(phone)
  await phone.waitForTimeout(800)
  await shot(phone, 'mobile-paper-trading.png')
  await phone.getByTestId('paper-trading-panel').getByRole('button', { name: /^Positions/ }).click()
  await phone.waitForTimeout(400)
  await shot(phone, 'mobile-paper-trading-positions.png')
  await mobile.close()
} catch (error) {
  console.error('screenshot failed:', error)
  for (const page of browser.contexts().flatMap((context) => context.pages())) {
    try {
      await page.screenshot({ path: resolve(OUT, 'debug-trading-failure.png') })
      console.log('debug page text:', (await page.locator('body').innerText()).slice(0, 600))
    } catch {}
  }
  process.exitCode = 1
} finally {
  await browser.close()
  if (errors.length) console.log('page errors:', errors.slice(0, 5))
}
