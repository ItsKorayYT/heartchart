import { expect, test } from '@playwright/test'
import { fixtureHistory } from './advanced-indicator-fixtures'

test.beforeEach(async ({ page }) => fixtureHistory(page))

test('renders visible and chart-selected fixed volume profiles and persists settings', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'More chart actions' }).click()
  await page.getByRole('button', { name: 'Volume profile', exact: true }).click()
  await page.getByLabel('Range mode').selectOption('visible')
  await page.getByLabel('Value area (%)').fill('75')
  await page.getByLabel('Value area (%)').press('Tab')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  const levels = page.getByLabel('Volume profile levels')
  await expect(levels).toContainText('Visible profile')
  await expect(levels).toContainText(/POC [0-9]/)
  const canvas = levels.locator('xpath=preceding-sibling::canvas[1]')
  const bounds = await canvas.evaluate((element: HTMLCanvasElement) => {
    const { width, height } = element
    const pixels = element.getContext('2d')!.getImageData(0, 0, width, height).data
    let left = width, right = -1
    for (let i = 3; i < pixels.length; i += 4) {
      if (!pixels[i]) continue
      const x = ((i - 3) / 4) % width
      left = Math.min(x, left)
      right = Math.max(x, right)
    }
    return { left: left / width, right: right / width }
  })
  expect(bounds.left).toBeGreaterThan(0.74)
  expect(bounds.right).toBeGreaterThan(0.98)
  await page.getByRole('button', { name: 'More chart actions' }).click()
  await page.getByRole('button', { name: 'Volume profile', exact: true }).click()
  await page.getByRole('button', { name: 'Select fixed range on chart' }).click()
  const boundary = page.getByRole('button', { name: 'Select volume profile boundary' })
  const size = await boundary.boundingBox()
  if (!size) throw Error('Chart range selector was unavailable')
  await boundary.click({ position: { x: size.width * .25, y: size.height * .4 } })
  await expect(page.getByText('Select the last candle')).toBeVisible()
  await boundary.click({ position: { x: size.width * .62, y: size.height * .4 } })
  await expect(levels).toContainText('Fixed profile')
  await expect(levels).toContainText(/VAH [0-9]/)
  await page.screenshot({ path: '.qa/expansion-profile-desktop.png' })
  await page.reload()
  await expect(levels).toContainText('Fixed profile')
})

test('adjusts the visible range profile on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'More chart actions' }).click()
  await page.getByRole('button', { name: 'Volume profile', exact: true }).click()
  await page.getByLabel('Range mode').selectOption('visible')
  await page.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByLabel('Volume profile levels')).toContainText(/VAL [0-9]/)
  await page.screenshot({ path: '.qa/expansion-profile-mobile.png' })
})
