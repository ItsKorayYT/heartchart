import { chromium } from 'playwright'
import { mkdir } from 'node:fs/promises'

const origin = process.env.PW_BASE_URL ?? 'http://127.0.0.1:4173'
const browser = await chromium.launch({ channel: process.env.PW_CHANNEL ?? 'chrome' })
try {
  await mkdir('.qa', { recursive: true })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  await page.goto(origin)
  await page.locator('.reference-chart output').first().waitFor({ timeout: 30000 })
  await page.screenshot({ path: '.qa/free-market-live-desktop.png' })

  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.getByRole('button', { name: 'Exchanges', exact: true }).click()
  await page.locator('.exchange-card').first().waitFor()
  await page.screenshot({ path: '.qa/free-market-live-settings.png' })
  await page.getByRole('button', { name: 'Close', exact: true }).click()

  await page.setViewportSize({ width: 390, height: 844 })
  await page.screenshot({ path: '.qa/free-market-live-mobile.png' })
  await page.locator('.mobile-nav').getByRole('button', { name: 'Markets', exact: true }).click()
  const search = page.getByRole('textbox', { name: 'Search symbol or market name' })
  await search.fill('JPY')
  await page.getByRole('button', { name: /EUR\/JPY.*REFERENCE.*EOD/ }).waitFor()
  await page.screenshot({ path: '.qa/free-market-live-mobile-search.png' })
} finally {
  await browser.close()
}
