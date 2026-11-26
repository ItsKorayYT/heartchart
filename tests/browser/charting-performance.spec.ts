import { test, expect } from '@playwright/test'

test('four-chart workspace and mobile interaction benchmark', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')

  const deadline = Date.now()
  await page.getByRole('button', { name: 'Chart layout' }).click()
  await page.getByRole('button', { name: 'Four-chart grid' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.chart-canvas')).toHaveCount(4, { timeout: 30000 })
  await expect(page.locator('.chart-cell').nth(3).locator('.ohlc strong').first()).not.toHaveText('—', {
    timeout: 30000,
  })
  console.log('[browser-bench] four-chart workspace ready in', Date.now() - deadline, 'ms')

  const switchStart = Date.now()
  await page.locator('.chart-cell').nth(1).click()
  await page.getByRole('button', { name: 'Chart type' }).click()
  await page.locator('.advanced-mode-pop').getByRole('button', { name: /^Heikin Ashi/ }).click()
  await expect(page.locator('.chart-cell').nth(1).getByTestId('chart-kind')).toContainText('Heikin Ashi', {
    timeout: 15000,
  })
  console.log('[browser-bench] chart type switch (fetch + transform) in', Date.now() - switchStart, 'ms')

  const memory = await page.evaluate(() => {
    const value = (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory
    return value ? Math.round(value.usedJSHeapSize / 1024 / 1024) : null
  })
  console.log('[browser-bench] used JS heap after four charts:', memory, 'MiB')

  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.mobile-nav')).toBeVisible()
  const mobileStart = Date.now()
  await page.getByRole('button', { name: 'Chart type' }).click()
  await page.locator('.advanced-mode-pop').getByRole('button', { name: /^Renko/ }).click()
  await expect(page.locator('.chart-cell').nth(1).getByTestId('chart-kind')).toContainText('Renko', {
    timeout: 15000,
  })
  console.log('[browser-bench] mobile chart type switch in', Date.now() - mobileStart, 'ms')
  await page.screenshot({ path: '.qa/mobile-four-chart.png', fullPage: false })

  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.getByRole('button', { name: 'Chart settings' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Chart type', exact: true }).click()
  await page.getByTestId('chart-type-kagi').click()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await page.waitForTimeout(1000)
  expect(errors).toEqual([])
})
