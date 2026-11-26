import { test, expect } from '@playwright/test'

test('comparison overlays, session/anchored profiles, footprint, depth and order flow', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')

  // Multi-asset comparison from another instrument on the same venue.
  await page.getByRole('button', { name: 'Compare instruments' }).click()
  const dialog = page.getByRole('dialog')
  await dialog.getByLabel('Search instruments to compare').fill('ETH')
  await dialog.getByRole('option').first().click()
  await expect(dialog.getByTestId('comparison-row')).toHaveCount(1)
  await dialog.locator('.controls label').filter({ hasText: 'Mode' }).locator('select').selectOption('indexed')
  await dialog.locator('.controls label').filter({ hasText: 'Scale' }).locator('select').selectOption('shared')
  await dialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByTestId('comparison-legend')).toBeVisible()
  await expect(page.getByTestId('comparison-legend')).toContainText('ETH')
  await expect(page.getByTestId('comparison-legend').locator('.chip em').first()).not.toHaveText('—')
  await page.screenshot({ path: '.qa/comparison-overlay.png' })

  // Session profile + footprint + anchored profile via the profile dialog.
  await page.getByRole('button', { name: 'More chart actions' }).click()
  await page.getByRole('button', { name: 'Volume profile', exact: true }).click()
  const profileDialog = page.getByRole('dialog')
  await profileDialog.getByTestId('session-profile-enabled').check()
  await profileDialog.getByTestId('footprint-enabled').check()
  await profileDialog.getByTestId('add-anchored-profile').click()
  await expect(profileDialog.getByTestId('anchored-profile-row')).toHaveCount(1)
  await profileDialog.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByTestId('profiles-canvas')).toBeVisible()
  await expect(page.getByTestId('profiles-label')).toBeVisible()
  await expect(page.getByTestId('profiles-label')).toContainText('Session')
  await expect(page.getByTestId('footprint-legend')).toBeVisible()
  await page.screenshot({ path: '.qa/profiles-footprint.png' })

  // Anchor at a specific bar through the chart context menu.
  const box = (await page.locator('.chart-canvas').boundingBox())!
  await page.mouse.click(box.x + box.width * 0.45, box.y + box.height * 0.5, { button: 'right' })
  await page.getByRole('button', { name: 'Anchor volume profile here' }).click()
  await expect(page.getByTestId('profiles-label')).toBeVisible()

  // Depth panel uses the existing shared book subscription.
  await page.getByRole('button', { name: 'Depth', exact: true }).click()
  await expect(page.getByTestId('depth-panel')).toBeVisible()
  await expect(page.getByTestId('depth-panel')).not.toContainText('Bid 0')
  await page.getByRole('button', { name: 'Heatmap', exact: true }).click()
  await expect
    .poll(
      async () => {
        const text = await page.getByTestId('depth-panel').innerText()
        return /Heatmap samples: [1-9]/.test(text) ? text : ''
      },
      { timeout: 15000 },
    )
    .not.toBe('')
  await page.screenshot({ path: '.qa/depth-heatmap.png' })

  // Order-flow analytics panel.
  await page.getByRole('button', { name: 'Order flow', exact: true }).click()
  await expect(page.getByTestId('order-flow-panel')).toBeVisible()
  await expect(page.getByTestId('flow-coverage')).toBeVisible()
  await page.screenshot({ path: '.qa/order-flow.png' })
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()

  // Persistence of the new settings across a reload.
  await page.reload()
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.getByTestId('profiles-canvas')).toBeVisible()
  await expect(page.getByTestId('comparison-legend')).toBeVisible()

  expect(errors).toEqual([])
})


