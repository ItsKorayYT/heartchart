import { test, expect, type WebSocketRoute } from '@playwright/test'
import { mkdir } from 'node:fs/promises'
import { fixtureHistory } from './advanced-indicator-fixtures'

const shot = (name: string) => `.qa/${name}.png`
type AxisLabel = { text: string; x: number }

test('advanced chart types render, preserve raw execution labels and settings', async ({ page }) => {
  const errors: string[] = []
  let feed: WebSocketRoute | undefined
  let historyRequests = 0
  await page.addInitScript(() => {
    const labels = new WeakMap<HTMLCanvasElement, AxisLabel[]>()
    Object.assign(window, { observationLabels: labels })
    const { clearRect, fillText } = CanvasRenderingContext2D.prototype
    CanvasRenderingContext2D.prototype.clearRect = function (...args) {
      if (this.canvas.dataset.testid === 'advanced-chart-canvas') labels.set(this.canvas, [])
      clearRect.apply(this, args)
    }
    CanvasRenderingContext2D.prototype.fillText = function (text, x, ...args) {
      if (text.startsWith('#')) labels.get(this.canvas)?.push({ text, x })
      fillText.call(this, text, x, ...args)
    }
  })
  page.on('pageerror', (error) => errors.push(error.message))
  page.on('request', (request) => {
    if (request.postData()?.includes('candleSnapshot')) historyRequests++
  })
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    feed = socket
  })
  await mkdir('.qa', { recursive: true })
  await fixtureHistory(page)
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')

  const choose = async (label: string) => {
    await page.getByRole('button', { name: 'Chart type' }).click()
    await page.locator('.advanced-mode-pop').getByRole('button', { name: new RegExp('^' + label) }).click()
    await expect(page.getByTestId('chart-kind')).toContainText(label)
    await expect(page.locator('.chart-message')).toHaveCount(0)
  }

  const pan = async () => {
    const canvas = page.getByTestId('advanced-chart-canvas')
    await expect.poll(() => canvas.evaluate((element: HTMLCanvasElement) => element.width)).toBeGreaterThan(300)
    const chart = (await canvas.boundingBox())!
    const image = () => canvas.evaluate((element: HTMLCanvasElement) => element.toDataURL())
    const before = await image()
    await page.mouse.move(chart.x + 250, chart.y + 200)
    await page.mouse.down()
    await page.mouse.move(chart.x + 520, chart.y + 200, { steps: 16 })
    await page.mouse.up()
    await expect.poll(async () => (await image()) !== before).toBe(true)
  }

  for (const label of ['Step line', 'High-low', 'Baseline']) {
    await choose(label)
    await pan()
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
  await pan()
  await page.mouse.move(15, 15)
  const kagi = page.getByTestId('advanced-chart-canvas')
  const axisLabels = () => kagi.evaluate((element: HTMLCanvasElement) =>
    (window as Window & { observationLabels: WeakMap<HTMLCanvasElement, AxisLabel[]> }).observationLabels.get(element) ?? [],
  )
  const panned = await axisLabels()
  expect(panned.length).toBeGreaterThan(1)
  const requestsBeforeUpdate = historyRequests
  const hour = 3_600_000
  const time = Math.floor(Date.now() / hour) * hour
  await expect.poll(() => !!feed).toBe(true)
  const updates = [80_000, 90_000, 95_000].map((close, index) => ({
      s: 'BTC', i: '1h', t: time + index * hour, o: String(close - 50),
      h: String(close + 100), l: String(close - 100), c: String(close), v: '20', n: 90,
  }))
  const close = page.locator('.ohlc strong').nth(3)
  feed!.send(JSON.stringify({ channel: 'candle', data: updates.slice(0, 2) }))
  await expect(close).toHaveText('80,000')
  feed!.send(JSON.stringify({ channel: 'candle', data: updates.slice(2) }))
  await expect(close).toHaveText('90,000')
  await page.evaluate(() => new Promise<void>((resolve) =>
    requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
  ))
  const updated = await axisLabels()
  expect(updated.map(({ text }) => text)).toEqual(panned.map(({ text }) => text))
  expect(updated.every(({ x }, index) => Math.abs(x - panned[index].x) <= 1)).toBe(true)
  expect(historyRequests).toBe(requestsBeforeUpdate)

  await choose('Point & Figure')
  await expect(page.getByTestId('advanced-chart-canvas')).toHaveCount(1)
  await expect(page.locator('.chart-note')).toContainText('Point & Figure')
  await pan()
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
