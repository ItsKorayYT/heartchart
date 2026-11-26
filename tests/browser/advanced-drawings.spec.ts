import { test, expect } from '@playwright/test'

test('expanded drawing tools create and persist objects', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const box = (await page.locator('.chart-canvas').boundingBox())!
  const at = async (x: number, y: number) => {
    await page.mouse.move(box.x + x, box.y + y)
    await page.mouse.click(box.x + x, box.y + y)
  }
  const openFamily = async (name: string) => {
    await page.getByRole('button', { name: 'More ' + name + ' tools' }).click()
  }
  const draw = async (family: string, tool: string, points: number) => {
    await openFamily(family)
    await page.getByRole('button', { name: tool, exact: true }).click()
    for (let i = 0; i < points; i++) await at(260 + i * 42, 200 + (i % 3) * 40)
    await expect(page.locator('.draw-hint')).toHaveCount(0)
  }

  await draw('Fibonacci retracement', 'Fibonacci time zones', 2)
  await draw('Fibonacci retracement', 'Fibonacci fan', 2)
  await draw('Fibonacci retracement', 'Trend-based Fibonacci extension', 3)
  await draw('Ray', 'Gann fan', 2)
  await draw('Ray', "Andrews' pitchfork", 3)
  await draw('Ray', 'Regression channel', 2)
  await draw('Ray', 'Anchored VWAP', 1)
  await draw('Ray', 'Anchored volume profile', 1)
  await draw('Rectangle', 'Support / resistance zone', 2)
  await draw('Rectangle', 'Elliott Wave labels', 6)
  await draw('Trend line', 'Callout', 1)

  // Continuous freehand brush.
  await openFamily('Trend line')
  await page.getByRole('button', { name: 'Brush / freehand', exact: true }).click()
  await page.mouse.move(box.x + 300, box.y + 260)
  await page.mouse.down()
  await page.mouse.move(box.x + 420, box.y + 300, { steps: 12 })
  await page.mouse.move(box.x + 500, box.y + 240, { steps: 12 })
  await page.mouse.up()
  await expect(page.locator('.draw-hint')).toHaveCount(0)

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
            .length,
      ),
    )
    .toBe(12)
  expect(errors).toEqual([])
})
