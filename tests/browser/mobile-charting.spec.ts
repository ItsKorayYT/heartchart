import { test, expect } from '@playwright/test'

test.use({ viewport: { width: 390, height: 844 } })

test('mobile chart types, comparison management and settings remain usable', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect(page.locator('.mobile-nav')).toBeVisible()

  await page.getByRole('button', { name: 'Compare instruments' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Search instruments to compare').fill('SOL')
  await dialog.getByRole('option').first().click()
  await expect(dialog.getByTestId('comparison-row')).toHaveCount(1)
  await expect(dialog.locator('.controls label').first()).toBeVisible()
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByTestId('comparison-legend')).toBeVisible()
  await page.screenshot({ path: '.qa/mobile-comparison.png' })

  await page.getByRole('button', { name: 'Chart type' }).click()
  await page.locator('.advanced-mode-pop').getByRole('button', { name: /^Heikin Ashi/ }).click()
  await expect(page.getByTestId('chart-kind')).toContainText('Heikin Ashi')
  await expect(page.getByTestId('comparison-legend')).toHaveCount(0)
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await page.screenshot({ path: '.qa/mobile-charting.png' })

  // Drawing fly-out is reachable through the mobile Draw sheet.
  await page.locator('.mobile-nav').getByRole('button', { name: 'Draw', exact: true }).click()
  const tools = page.getByRole('dialog')
  const lines = tools.getByRole('button', { name: 'Lines & channels', exact: true })
  await lines.click()
  await expect(tools.getByRole('button', { name: 'Horizontal ray', exact: true })).toBeVisible()
  await expect(tools.getByRole('button', { name: "Andrews' pitchfork", exact: true })).toBeVisible()
  await page.keyboard.press('Escape')
  await expect(lines).toHaveAttribute('aria-expanded', 'false')
  await page.keyboard.press('Escape')

  // Chart settings opens and exposes the advanced chart-type controls.
  await page.getByRole('button', { name: 'Chart settings' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Chart type', exact: true }).click()
  await expect(page.getByTestId('chart-type-kagi')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

  const overflow = await page.evaluate(() => ({
    width: document.documentElement.scrollWidth,
    viewport: window.innerWidth,
  }))
  expect(overflow.width).toBeLessThanOrEqual(overflow.viewport + 1)
  expect(errors).toEqual([])
})
