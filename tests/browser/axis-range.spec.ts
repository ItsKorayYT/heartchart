import { test, expect, type Page } from '@playwright/test'
import type { ViteDevServer } from 'vite'

// Use real KLineCharts events and layout, with explicitly released history requests.
let server: ViteDevServer
test.beforeAll(async () => {
  const { createServer } = await import('vite')
  server = await createServer({ configFile: false, optimizeDeps: { noDiscovery: true }, server: { watch: null, hmr: false, port: 0, host: '127.0.0.1' } })
  await server.listen()
})
test.afterAll(async () => { await server?.close() })

async function setup(page: Page) {
  await page.route('**/axis.html', route => route.fulfill({ contentType: 'text/html', body:
    '<meta name="viewport" content="width=device-width"><style>body{margin:0}section{height:320px;touch-action:none}</style><section></section><section></section>' }))
  await page.goto(server.resolvedUrls!.local[0] + 'axis.html')
  await page.evaluate(async () => {
    const { init } = await import('/node_modules/klinecharts/dist/index.esm.js')
    const { ChartFeed } = await import('/src/lib/chart-data.ts')
    const { observePriceScale } = await import('/src/lib/price-scale.ts')
    ;(window as any).panes = Array.from(document.querySelectorAll('section'), host => {
      const chart = init(host)
      const pending: ((price: number) => void)[] = []
      const hub = {
        subscribeCandles() {},
        candles: () => new Promise(resolve => pending.push(price => resolve({
          hasMore: false, candles: Array.from({ length: 240 }, (_, i) => ({
            timestamp: 1700000000000 + i * 3600000, open: price, close: price,
            high: price * 1.02, low: price * .98, volume: 1, trades: 1,
          })),
        }))),
      }

      const scale = observePriceScale(chart, host, () => {}, () => !!chart.getDataList().length)
      const feed = new ChartFeed(chart, hub, s => scale.setLoading(s.kind === 'loading'), () => {})
      return { chart, feed, pending }
    })
  })
}

const select = (page: Page, key: string, period = '1h', pane = 0) =>
  page.evaluate(({ key, period, pane }) => (window as any).panes[pane].feed.select(key, period, 10, 2), { key, period, pane })
const deliver = (page: Page, price: number, index = 0, pane = 0) =>
  page.evaluate(({ price, index, pane }) => (window as any).panes[pane].pending.splice(index, 1)[0](price), { price, index, pane })
const read = (page: Page, pane = 0) => page.evaluate(pane => {
  const { chart } = (window as any).panes[pane]
  const axis = chart.getYAxes({ paneId: 'candle_pane' })[0]
  const { from, to } = axis.getRange()
  return { from, to, auto: axis.getAutoCalcTickFlag(), height: chart.getDom('candle_pane', 'main').clientHeight }
}, pane)

async function swipe(page: Page, mobile: boolean, x: number, end = 150) {
  if (!mobile) {
    await page.mouse.move(x, 100)
    await page.mouse.down()
    await page.mouse.move(x, end, { steps: 5 })
    await page.mouse.up()
    return
  }
  const session = await page.context().newCDPSession(page)
  for (let i = 0; i <= 5; i++)
    await session.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x, y: 100 + (end - 100) * i / 5 }] })
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await session.detach()
}

async function checkPan(page: Page, mobile: boolean, price: number) {
  const before = await read(page)
  expect(before.auto).toBe(true)
  expect(before.from / price).toBeGreaterThan(.8)
  expect(before.from).toBeLessThan(price)
  expect(before.to).toBeGreaterThan(price)
  expect(before.to / price).toBeLessThan(1.2)
  await swipe(page, mobile, 120)
  const after = await read(page)
  expect(after.auto).toBe(false)
  const shift = (before.to - before.from) * 50 / before.height
  expect(after.from / price).toBeCloseTo((before.from + shift) / price, 5)
  expect(after.to / price).toBeCloseTo((before.to + shift) / price, 5)
}

for (const mobile of [true, false]) test.describe(mobile ? 'touch' : 'mouse', () => {
  test.use({ isMobile: mobile, hasTouch: mobile, viewport: { width: mobile ? 390 : 1024, height: 780 } })
  test('manual scale released outside chart then SOL to ETH', async ({ page }) => {
    await setup(page)
    await select(page, 'hyperliquid:perp:SOL')
    await deliver(page, 60)
    await swipe(page, mobile, (mobile ? 390 : 1024) - 15, 365)
    expect((await read(page)).auto).toBe(false)
    await select(page, 'hyperliquid:perp:ETH')
    await deliver(page, 1500)
    await checkPan(page, mobile, 1500)
  })

  test('bidirectional, exchange and timeframe switches preserve independent panes', async ({ page }) => {
    await setup(page)
    await select(page, 'hyperliquid:perp:ETH', '1h', 1)
    await deliver(page, 1500, 0, 1)
    await page.mouse.move(120, 420)
    await page.mouse.down()
    await page.mouse.move(120, 460, { steps: 4 })
    await page.mouse.up()
    const other = await read(page, 1)
    expect(other.auto).toBe(false)
    for (const [market, price, interval] of [
      ['hyperliquid:perp:ETH', 1500, '1h'],
      ['hyperliquid:perp:SOL', 60, '1h'],
      ['hyperliquid:perp:BTC', 64000, '1h'],
      ['binance:spot:PEPEUSDT', .000008, '1h'],
      ['binance:spot:BTCUSDT', 64000, '1h'],
      ['kraken:spot:BTCUSDT', 65000, '1h'],
      ['kraken:spot:BTCUSDT', 67000, '15m'],
    ] as const) {
      await select(page, market, interval)
      await deliver(page, price)
      await checkPan(page, mobile, price)
      expect(await read(page, 1)).toEqual(other)
    }
  })

  test('loading gestures and late A-B-A responses cannot seed a price range', async ({ page }) => {
    await setup(page)
    await select(page, 'hyperliquid:perp:SOL')
    await deliver(page, 60)
    await checkPan(page, mobile, 60)
    await select(page, 'hyperliquid:perp:ETH')
    await select(page, 'hyperliquid:perp:BTC')
    await select(page, 'hyperliquid:perp:ETH')
    await swipe(page, mobile, 120)
    await swipe(page, mobile, (mobile ? 390 : 1024) - 15)
    await deliver(page, 1500, 2)
    await deliver(page, 64000, 1)
    await deliver(page, 1200)
    await checkPan(page, mobile, 1500)
  })

  for (const axis of [false, true]) test('switch during ' + (axis ? 'axis scale' : 'plot pan'), async ({ page }) => {
    await setup(page)
    await select(page, 'hyperliquid:perp:SOL')
    await deliver(page, 60)
    const x = axis ? (mobile ? 390 : 1024) - 15 : 120
    const session = await page.context().newCDPSession(page)
    const move = async (y: number) => {
      if (mobile) await session.send('Input.dispatchTouchEvent', {
        type: y === 100 ? 'touchStart' : 'touchMove', touchPoints: [{ x, y }],
      })
      else {
        await page.mouse.move(x, y)
        if (y === 100) await page.mouse.down()
      }
    }
    await move(100)
    await move(125)
    await move(145)
    expect((await read(page)).auto).toBe(false)
    await select(page, 'hyperliquid:perp:ETH')
    await deliver(page, 1500)
    const before = await read(page)
    await move(180)
    if (mobile) await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    else await page.mouse.up()
    await session.detach()
    expect(await read(page)).toEqual(before)
    await checkPan(page, mobile, 1500)
  })
})

test.describe('native chart navigation', () => {
  test.use({ isMobile: true, hasTouch: true, viewport: { width: 390, height: 780 } })
  test('horizontal swipe and pinch still scroll and zoom after a switch', async ({ page }) => {
    await setup(page)
    await select(page, 'hyperliquid:perp:SOL')
    await deliver(page, 60)
    await checkPan(page, true, 60)
    await select(page, 'hyperliquid:perp:ETH')
    await deliver(page, 1500)
    const view = () => page.evaluate(() => {
      const { chart } = (window as any).panes[0]
      return { from: chart.getVisibleRange().realFrom, width: chart.getBarSpace().bar }
    })
    const session = await page.context().newCDPSession(page)
    for (const pinch of [false, true]) {
      const before = await view()
      for (let i = 0; i <= 6; i++) {
        const touchPoints = [{ x: 90 + (pinch ? -8 : 12) * i, y: 120 }]
        if (pinch) touchPoints.push({ x: 170 + 8 * i, y: 120 })
        await session.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints })
      }
      const after = await view()
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })

      if (pinch) expect(after.width).toBeGreaterThan(before.width)
      else expect(after.from).toBeLessThan(before.from)
      expect((await read(page)).auto).toBe(true)
    }
    await session.detach()
    await checkPan(page, true, 1500)
  })
})
