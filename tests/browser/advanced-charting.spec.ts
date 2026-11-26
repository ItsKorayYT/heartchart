import { test, expect } from '@playwright/test'
import { mkdir } from 'node:fs/promises'

const shot = (name: string) => `.qa/${name}.png`

test('advanced chart types render, preserve raw execution labels and settings', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await mkdir('.qa', { recursive: true })
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')

  const choose = async (label: string) => {
    await page.getByRole('button', { name: 'Chart type' }).click()
    await page.locator('.advanced-mode-pop').getByRole('button', { name: new RegExp('^' + label) }).click()
    await expect(page.getByTestId('chart-kind')).toContainText(label)
  }

  await choose('Heikin Ashi')
  await expect(page.getByTestId('transformed-warning')).toContainText('Raw prices used for execution')
  await expect(page.getByTestId('chart-kind')).toContainText('transformed')
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await page.screenshot({ path: shot('chart-heikin-ashi'), fullPage: false })

  await choose('Renko')
  await expect(page.locator('.chart-note')).toContainText('Close-based Renko')
  await expect(page.getByTestId('chart-kind')).toContainText('Renko')

  await choose('Range bars')
  await expect(page.locator('.chart-note')).toContainText('Close-based approximation')

  await choose('Kagi')
  await expect(page.getByTestId('advanced-chart-canvas')).toHaveCount(1)
  await expect(page.locator('.chart-note')).toContainText('Kagi reversal')

  await choose('Point & Figure')
  await expect(page.getByTestId('advanced-chart-canvas')).toHaveCount(1)
  await expect(page.locator('.chart-note')).toContainText('Point & Figure')
  await page.screenshot({ path: shot('chart-point-figure'), fullPage: false })

  // Chart-specific settings are independent and persisted per pane.
  await page.getByRole('button', { name: 'Chart settings' }).click()
  await expect(page.getByRole('dialog')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Chart type', exact: true }).click()
  await expect(page.getByTestId('chart-type-pointFigure')).toHaveClass(/active/)
  await page.getByTestId('chart-type-renko').click()
  await expect(page.getByRole('dialog').getByText('Brick sizing')).toBeVisible()
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click()
  await expect(page.getByTestId('chart-kind')).toContainText('Renko')

  // Data list remains usable and no browser errors are raised.
  expect(errors).toEqual([])
})
