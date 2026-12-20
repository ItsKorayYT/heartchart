import { test, expect } from '@playwright/test'
import { writeFile, mkdir } from 'node:fs/promises'
import { selectDrawingTool } from './drawing-tools'
test('drawing overlays, backfill, crosshair and chart interaction profile', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let snapshots = 0,
    frames = 0
  page.on('request', (r) => {
    if (r.postData()?.includes('candleSnapshot')) snapshots++
  })
  page.on('websocket', (ws) =>
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.includes('"channel":"candle"'))
        frames++
    }),
  )
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const box = (await page.locator('.chart-canvas').boundingBox())!
  const chartPoint = async (x: number, y: number) => {
    await page.mouse.move(box.x + x, box.y + y)
    await page.mouse.click(box.x + x, box.y + y)
  }
  const initial = await page.locator('.ohlc').innerText()
  await page.mouse.move(box.x + 160, box.y + 180)
  await expect(page.locator('.ohlc')).not.toHaveText(initial!)
  for (const [name, points] of [
    ['Trend line', 2],
    ['Horizontal line', 1],
    ['Vertical line', 1],
    ['Ray', 2],
    ['Parallel channel', 3],
    ['Fibonacci retracement', 2],
    ['Rectangle', 2],
    ['Price range', 2],
  ] as const) {
    await selectDrawingTool(page, name)
    for (let p = 0; p < points; p++)
      await chartPoint(210 + 60 * p, 155 + 25 * p)
    await expect(page.locator('.draw-hint')).toHaveCount(0)
  }
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
            .length,
      ),
    )
    .toBe(8)
  await page
    .getByRole('button', { name: 'Clear drawings', exact: true })
    .click()
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Clear drawings' })
    .click()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
            .length,
      ),
    )
    .toBe(0)
  const earlier = page.waitForRequest(
    (r) => {
      if (!r.postData()?.includes('candleSnapshot')) return false
      return r.postDataJSON().req.endTime < Date.now() - 300 * 3600000
    },
    { timeout: 20000 },
  )
  for (let i = 0; i < 9; i++) {
    await page.mouse.move(box.x + 80, box.y + 160)
    await page.mouse.down()
    await page.mouse.move(box.x + box.width - 150, box.y + 160, { steps: 7 })
    await page.mouse.up()
  }
  await earlier
  await page.getByRole('button', { name: 'Auto fit' }).click()
  const profile = page.evaluate(
    () =>
      new Promise<{ medianMs: number; p95Ms: number; frames: number }>(
        (resolve) => {
          const samples: number[] = []
          let prev = performance.now()
          function frame(t: number) {
            if (t > prev) samples.push(t - prev)
            prev = t
            if (samples.length < 90) requestAnimationFrame(frame)
            else {
              samples.sort((a, b) => a - b)
              resolve({
                medianMs: samples[45],
                p95Ms: samples[85],
                frames: samples.length,
              })
            }
          }
          requestAnimationFrame(frame)
        },
      ),
  )
  for (let i = 0; i < 20; i++) {
    await page.mouse.wheel(0, i % 2 === 0 ? -45 : 45)
    await page.waitForTimeout(30)
  }
  const result = await profile
  await mkdir('.qa', { recursive: true })
  await writeFile(
    '.qa/interaction-profile.json',
    JSON.stringify({ ...result, viewport: '1440x900', snapshots }, null, 2),
  )
  await expect.poll(() => frames).toBeGreaterThan(0)
  await page.getByRole('button', { name: 'Expand chart', exact: true }).click()
  await expect(page.locator('.sidebar')).toBeHidden()
  await page.getByRole('button', { name: 'Exit full screen' }).click()
  expect(errors).toEqual([])
})

test('touch drawing, sheets, and rapid selection on a phone', async ({
  browser,
}) => {
  const context = await browser.newContext({
    isMobile: true,
    hasTouch: true,
    viewport: { width: 390, height: 844 },
    deviceScaleFactor: 2,
  })
  try {
    const page = await context.newPage()
    await page.goto('/')
    await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
    await page
      .locator('.mobile-nav')
      .getByRole('button', { name: 'Draw', exact: true })
      .tap()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Lines & channels', exact: true })
      .tap()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Horizontal line', exact: true })
      .tap()
    const plot = (await page.locator('.chart-canvas').boundingBox())!
    await page.touchscreen.tap(plot.x + 145, plot.y + 170)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            JSON.parse(
              localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]',
            ).length,
        ),
      )
      .toBe(1)
    await page.getByRole('button', { name: 'Indicators', exact: true }).tap()
    await expect(page.getByRole('dialog')).toBeVisible()
    await page.screenshot({ path: '.qa/mobile-indicators.png' })
    await page.getByRole('button', { name: 'Close', exact: true }).tap()
    await page.getByRole('button', { name: 'All timeframes' }).tap()
    await page
      .locator('.interval-pop')
      .getByRole('button', { name: '1m', exact: true })
      .tap()
    await page.getByRole('button', { name: 'All timeframes' }).tap()
    await page
      .locator('.interval-pop')
      .getByRole('button', { name: '1d', exact: true })
      .tap()
    await expect(page.locator('.chart-title')).toContainText('1d')
    await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
    await page
      .locator('.mobile-nav')
      .getByRole('button', { name: 'Draw', exact: true })
      .tap()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Shapes & annotations', exact: true })
      .tap()
    await page
      .getByRole('dialog')
      .getByRole('button', { name: 'Ellipse', exact: true })
      .tap()
    await page.touchscreen.tap(plot.x + 70, plot.y + 190)
    await page.touchscreen.tap(plot.x + 140, plot.y + 240)
    await expect
      .poll(() =>
        page.evaluate(() =>
          JSON.parse(
            localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]',
          ).map((d: { name: string }) => d.name),
        ),
      )
      .toContain('ellipse')
    await page.getByRole('button', { name: 'More chart actions' }).tap()
    await page
      .getByRole('button', { name: 'Chart context menu', exact: true })
      .tap()
    await expect(
      page.getByRole('button', { name: 'Copy price', exact: true }),
    ).toBeEnabled()
  } finally {
    await context.close()
  }
})
