import { expect, test, type Page } from '@playwright/test'
import type { Chart, Crosshair } from 'klinecharts'
import { fixtureHistory } from './advanced-indicator-fixtures'

type Point = { x: number; y: number }
type TestChart = Chart & { getChartStore(): { getCrosshair(): Crosshair } }
declare global { interface Window { existingChart: (host: Element) => TestChart } }

async function load(page: Page) {
  await fixtureHistory(page)
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  // init(host) returns the existing chart. Resolve its minified export from
  // the production chart chunk without exposing any test API in the app.
  await page.evaluate(async () => {
    const url = performance.getEntriesByType('resource').find(e => e.name.includes('/chart-engine-'))!.name
    const engine = await import(url)
    window.existingChart = Object.values(engine).find(fn => String(fn).includes('k_line_chart_')) as typeof window.existingChart
  })
  const session = await page.context().newCDPSession(page)
  return async (type: 'touchStart' | 'touchMove' | 'touchEnd' | 'touchCancel', ...points: Point[]) => {
    await session.send('Input.dispatchTouchEvent', { type, touchPoints: points.map((point, id) => ({ ...point, id })) })
  }
}

async function state(page: Page, pane = 0) {
  return page.locator('.chart-canvas').nth(pane).evaluate(el => {
    const c = window.existingChart(el)
    const cr = c.getChartStore().getCrosshair()
    const axis = c.getYAxes({ paneId: 'candle_pane' })[0]
    const { from, to } = axis.getRange()
    const { x, y, width, height } = c.getDom('candle_pane', 'main')!.getBoundingClientRect()
    const index = cr.dataIndex!
    const ema = c.getIndicators({ id: 'initial-ema' })[0]
    const value = ema?.result[index]?.[ema.figures[0]?.key]
    return {
      point: cr.x === undefined ? null : { x: cr.x, y: cr.y },
      rect: { x, y, width, height }, bar: cr.kLineData,
      ema: typeof value === 'number' ? value.toLocaleString('en-US', { maximumSignificantDigits: 6 }) : '',
      ranges: { from, to, time: c.getVisibleRange(), spacing: c.getBarSpace().bar },
    }
  })
}
const position = (r: { x: number; y: number; width: number; height: number }, u: number, v: number) =>
  ({ x: Math.round(r.x + u * r.width), y: Math.round(r.y + v * r.height) })

for (const [width, height, dpr] of [[320, 740, 1], [360, 800, 2], [390, 844, 3], [430, 900, 2], [480, 900, 1.5], [844, 390, 3]]) {
  test.describe(width + 'x' + height, () => {
    test.use({ viewport: { width, height }, deviceScaleFactor: dpr, isMobile: true, hasTouch: true })
    test('relative cursor, candle information and stationary dismissal', async ({ page }) => {
      const send = await load(page)
      const { rect, ranges } = await state(page)
      const tap = position(rect, .31, .62), remote = position(rect, .72, .82)
      await send('touchStart', tap)
      await send('touchEnd')
      const start = await state(page)
      expect(start.point).toEqual({ x: tap.x - rect.x, y: tap.y - rect.y })
      for (let i = 0; i < 2; i++) {
        const before = (await state(page)).point!
        const finger = i ? position(rect, .18, .75) : remote
        await send('touchStart', finger)
        expect((await state(page)).point).toEqual(before)
        await send('touchMove', { x: finger.x + 20, y: finger.y - 30 })
        await send('touchEnd')
        await expect.poll(async () => (await state(page)).point).toEqual({ x: before.x + 20, y: before.y! - 30 })
        const after = await state(page)
        expect(after.ranges).toEqual(ranges)
        expect(after.bar!.timestamp).not.toBe(start.bar!.timestamp)
        const values = await page.locator('.ohlc strong').allTextContents()
        expect(values.slice(0, 4).map(v => Number(v.replaceAll(',', '')))).toEqual(
          [after.bar!.open, after.bar!.high, after.bar!.low, after.bar!.close])
        expect(Number(values[4])).toBe(after.bar!.volume)
        const change = (after.bar!.close - after.bar!.open) / after.bar!.open * 100
        await expect(page.getByTitle('Candle change')).toHaveText('+' + change.toFixed(2) + '%')
        expect(after.ema).not.toBe('')
        await expect(page.locator('.study-value').first()).toHaveText(after.ema)
        await expect(page.getByRole('button', { name: 'Auto fit' })).toHaveAttribute('aria-pressed', 'true')
      }
      await send('touchStart', remote)
      await send('touchEnd')
      expect((await state(page)).point).toBeNull()
      await send('touchStart', tap)
      for (let i = 1; i <= 5; i++) await send('touchMove', { x: tap.x + 15 * i, y: tap.y })
      expect((await state(page)).ranges.time.realFrom).toBeLessThan(ranges.time.realFrom)
      await send('touchEnd')
    })
  })
}

test.describe('touch transitions', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('pinch, interrupted touches, edge reversal and orientation', async ({ page }) => {
    const send = await load(page)
    const { rect, ranges } = await state(page)
    const a = position(rect, .25, .6), b = position(rect, .75, .7)
    await send('touchStart', a)
    await send('touchEnd')
    const original = (await state(page)).point
    await send('touchStart', b)
    await send('touchCancel')
    await expect.poll(async () => (await state(page)).point).toEqual(original)
    await send('touchStart', b)
    await send('touchMove', { ...b, x: b.x - 12 })
    await send('touchStart', { ...b, x: b.x - 12 }, a)
    await send('touchMove', { ...b, x: b.x + 30 }, { ...a, x: a.x - 35 })
    await send('touchEnd')
    await expect.poll(async () => (await state(page)).ranges.spacing).toBeGreaterThan(ranges.spacing)
    await expect.poll(async () => (await state(page)).point).toEqual({ x: original!.x - 12, y: original!.y })
    await send('touchStart', b)
    await send('touchMove', a)
    await expect.poll(async () => (await state(page)).point?.x).toBe(0)
    await send('touchMove', { ...a, x: a.x + 1 })
    await send('touchEnd')
    await expect.poll(async () => (await state(page)).point?.x).toBe(1)
    await page.setViewportSize({ width: 844, height: 390 })
    await expect.poll(async () => {
      const current = await state(page)
      return current.point && current.point.y! < current.rect.height && current.point.x === 1
    }).toBe(true)
  })

  test('manual price range stays fixed, timeframe replacement clears cursor', async ({ page }) => {
    const send = await load(page)
    const { rect } = await state(page)
    const a = position(rect, .36, .55), b = position(rect, .65, .7)
    await send('touchStart', a)
    await send('touchMove', { ...a, y: a.y + 35 })
    await send('touchEnd')
    const fit = page.getByRole('button', { name: 'Auto fit' })
    await expect(fit).toHaveAttribute('aria-pressed', 'false')
    const manual = (await state(page)).ranges
    await send('touchStart', a)
    await send('touchEnd')
    await send('touchStart', b)
    for (let i = 1; i <= 20; i++) await send('touchMove', { x: b.x + i / 2, y: b.y - i / 2 })
    await send('touchEnd')
    await expect.poll(async () => (await state(page)).point).toEqual({ x: a.x - rect.x + 10, y: a.y - rect.y - 10 })
    expect((await state(page)).ranges).toEqual(manual)
    await expect(fit).toHaveAttribute('aria-pressed', 'false')
    await page.getByRole('button', { name: 'All timeframes' }).tap()
    await page.locator('.interval-pop').getByText('15m', { exact: true }).tap()
    await expect(page.locator('.chart-title')).toContainText('15m')
    await expect.poll(async () => (await state(page)).point).toBeNull()
    await expect(fit).toHaveAttribute('aria-pressed', 'true')
  })

  test('drawing tool takes priority over an active cursor', async ({ page }) => {
    const send = await load(page)
    const a = position((await state(page)).rect, .4, .55)
    await send('touchStart', a)
    await send('touchEnd')
    expect((await state(page)).point).not.toBeNull()
    await page.locator('.mobile-nav').getByText('Draw').tap()
    const dialog = page.getByRole('dialog')
    await dialog.getByRole('button', { name: 'Lines & channels', exact: true }).tap()
    await dialog.getByRole('button', { name: 'Horizontal line', exact: true }).tap()
    await page.touchscreen.tap(a.x, a.y)
    await expect.poll(() => page.evaluate(() => JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') ?? '[]').length)).toBe(1)
    expect((await state(page)).point).toBeNull()
  })
})

test.describe('large touch display', () => {
  test.use({ hasTouch: true })
  test('linked charts share candle time and clear together', async ({ page }) => {
    const send = await load(page)
    await page.getByRole('button', { name: 'Chart layout' }).click()
    await page.getByRole('button', { name: 'Side by side' }).click()
    await page.getByRole('switch', { name: 'Crosshair time' }).check()
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.locator('.ohlc').nth(1).locator('strong').first()).not.toHaveText('—')
    const a = position((await state(page)).rect, .4, .58)
    await send('touchStart', a)
    await send('touchEnd')
    const linked = await state(page, 1)
    expect(linked.point).not.toBeNull()
    expect(linked.bar?.timestamp).toBe((await state(page)).bar?.timestamp)
    await send('touchStart', a)
    await send('touchEnd')
    expect((await state(page, 1)).point).toBeNull()
  })

  test('an indicator pane keeps its local cursor while dragging from the price pane', async ({ page }) => {
    const send = await load(page)
    const indicator = await page.locator('.chart-canvas').evaluate(el => {
      const chart = window.existingChart(el)
      const pane = chart.getIndicators({ id: 'initial-vol' })[0].paneId
      return chart.getDom(pane, 'main')!.getBoundingClientRect().toJSON()
    })
    const a = position(indicator, .4, .5)
    await send('touchStart', a)
    await send('touchEnd')
    const before = await state(page)
    expect(before.point).toEqual({ x: a.x - indicator.x, y: a.y - indicator.y })
    const b = position(before.rect, .6, .65)
    await send('touchStart', b)
    await send('touchMove', { x: b.x + 15, y: b.y - 10 })
    await send('touchEnd')
    await expect.poll(async () => (await state(page)).point).toEqual({ x: before.point!.x + 15, y: before.point!.y! - 10 })
    expect((await state(page)).ranges).toEqual(before.ranges)
  })

  test('independent charts and instrument replacement', async ({ page }) => {
    const send = await load(page)
    await page.getByRole('button', { name: 'Chart layout' }).click()
    await page.getByRole('button', { name: 'Side by side' }).click()
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await expect(page.locator('.chart-canvas')).toHaveCount(2)
    await expect(page.locator('.ohlc').nth(1).locator('strong').first()).not.toHaveText('—')
    const a = position((await state(page)).rect, .32, .54)
    const b = position((await state(page, 1)).rect, .55, .7)
    await send('touchStart', a)
    await send('touchEnd')
    const left = (await state(page)).point
    expect(left).not.toBeNull()
    await send('touchStart', b)
    await send('touchEnd')
    expect((await state(page, 1)).point).not.toBeNull()
    expect((await state(page)).point).toEqual(left)
    await page.getByLabel('Activate chart 1').tap()
    await page.locator('.watch-row').filter({ hasText: 'Ethereum' }).first().tap()
    await expect(page.locator('.chart-title').first()).toContainText('ETH/USD')
    await expect.poll(async () => (await state(page)).point).toBeNull()
    expect((await state(page, 1)).point).not.toBeNull()
  })
})

test('desktop mouse still tracks absolute coordinates and pans', async ({ page }) => {
  await load(page)
  const { rect, ranges } = await state(page)
  const a = position(rect, .3, .5), b = position(rect, .7, .6)
  for (const point of [a, b]) {
    await page.mouse.move(point.x, point.y)
    expect((await state(page)).point).toEqual({ x: point.x - rect.x, y: point.y - rect.y })
  }
  await page.mouse.down()
  await page.mouse.move(a.x, a.y, { steps: 6 })
  await page.mouse.up()
  expect((await state(page)).ranges.time).not.toEqual(ranges.time)
})
