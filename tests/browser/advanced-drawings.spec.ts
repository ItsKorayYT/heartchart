import { test, expect } from '@playwright/test'
import { fixtureHistory } from './advanced-indicator-fixtures'

for (const mobile of [false, true]) {
  test(`all drawing tools are discoverable on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 })
    await fixtureHistory(page)
    await page.goto('/preview#drawing-tools')
    const library = page.getByRole('dialog', { name: 'All drawing tools' })
    await expect(library.locator('section button')).toHaveCount(49)
    await library.getByRole('button', { name: 'Close', exact: true }).click()
    if (mobile) {
      await page.locator('.mobile-nav').getByRole('button', { name: 'Draw', exact: true }).click()
      await page.getByRole('button', { name: 'Browse all 49 drawing tools' }).click()
    } else await page.getByRole('button', { name: 'Browse drawing tools' }).click()
    const search = library.getByRole('searchbox', { name: 'Search drawing tools' })
    await search.fill('ray horizontal')
    await expect(library.locator('section button')).toHaveCount(1)
    await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
    await search.press('Enter')
    await expect(library).toHaveCount(0)
    await page.locator('.chart-canvas').click({ position: { x: 140, y: 150 } })
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')[0]?.name,
    )).toBe('horizontalRayLine')
    const openToolbar = async () => {
      if (mobile) await page.locator('.mobile-nav').getByRole('button', { name: 'Draw', exact: true }).click()
    }
    await openToolbar()
    await page.getByRole('button', { name: 'Shapes & annotations', exact: true }).click()
    await page.getByRole('button', { name: 'Flag', exact: true }).click()
    await page.reload()
    await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
    await openToolbar()
    await expect(page.getByRole('button', { name: 'Use Flag', exact: true })).toBeVisible()
    await page.getByRole('button', { name: 'Use Horizontal ray', exact: true }).click()
    await expect(page.locator('.draw-hint')).toContainText('Horizontal ray')
    await page.locator('.chart-canvas').click({ position: { x: 180, y: 200 } })
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
        .map((drawing: { name: string }) => drawing.name),
    )).toEqual(['horizontalRayLine', 'horizontalRayLine'])
    await openToolbar()
    await page.getByRole('button', { name: 'Lines & channels', exact: true }).click()
    await page.getByRole('button', { name: 'Horizontal line', exact: true }).click()
    await openToolbar()
    await expect(page.getByRole('button', { name: 'Use Horizontal line', exact: true })).toBeVisible()
    await expect(page.getByRole('button', { name: 'Use Flag', exact: true })).toBeVisible()
  })

  test(`chart symbols and market choices work on ${mobile ? 'mobile' : 'desktop'}`, async ({ page }, testInfo) => {
    if (mobile) await page.setViewportSize({ width: 390, height: 844 })
    await fixtureHistory(page)
    await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
    await page.goto('/')
    await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
    await page.getByRole('button', { name: 'Chart type', exact: true }).click()
    const types = page.locator('.advanced-mode-pop')
    await expect(types.getByRole('button')).toHaveCount(13)
    await types.getByRole('button', { name: 'Step line', exact: true }).click()
    if (mobile) await page.locator('.mobile-nav').getByRole('button', { name: 'Draw', exact: true }).click()
    await page.getByRole('button', { name: 'Shapes & annotations', exact: true }).click()
    const tray = page.getByRole('group', { name: 'Chart symbols' })
    await expect(tray.getByRole('button')).toHaveCount(6)
    await page.screenshot({ path: testInfo.outputPath('symbols.png') })
    await tray.getByRole('button', { name: 'Flag', exact: true }).click()
    await page.locator('.chart-canvas').click({ position: { x: 140, y: 150 } })
    await page.getByTitle('Drawing properties').click()
    await page.getByLabel('Symbol size').selectOption({ label: 'Large' })
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
        .map((d: { name: string; markerSize: number }) => [d.name, d.markerSize]),
    )).toEqual([['markerFlag', 36]])
    await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
    await page.getByRole('button', { name: 'More chart actions' }).click()
    const more = page.locator('.more-pop')
    await expect(more.getByRole('button', { name: 'Reset chart view' })).toBeVisible()
    await page.screenshot({ path: testInfo.outputPath('actions.png') })
    await more.getByRole('button', { name: 'Search markets' }).click()
    const markets = page.getByRole('dialog')
    await markets.locator('.exchange-filters').getByRole('button', { name: /Hyperliquid/ }).click()
    const first = markets.locator('.result-lines b').first()
    await markets.getByLabel('Sort symbols').selectOption('gainers')
    await expect(first).toHaveText('ETH/USD')
    await page.screenshot({ path: testInfo.outputPath('market-search.png') })
    await markets.getByLabel('Sort symbols').selectOption('volume')
    await expect(first).toHaveText('BTC/USD')
    await markets.getByLabel('Sort symbols').selectOption('gainers')
    await markets.getByRole('textbox', { name: 'Search symbol or market name' }).press('Enter')
    await expect(page.locator('.toolbar-symbol')).toHaveText('ETH/USD')
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(mobile ? 390 : 1440)
  })
}

test('horizontal ray keeps its price badge after deselection and respects drawing visibility', async ({ page }) => {
  await fixtureHistory(page)
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const chart = page.locator('.chart-canvas')
  const plot = (await chart.boundingBox())!
  const level = 185
  const badge = () => page.screenshot({
    clip: { x: plot.x + plot.width - 72, y: plot.y + level - 11, width: 72, height: 22 },
  })
  await page.mouse.move(2, 2)
  const empty = await badge()
  await page.getByRole('button', { name: 'Lines & channels', exact: true }).click()
  await page.getByRole('button', { name: 'Horizontal ray', exact: true }).click()
  await chart.click({ position: { x: 220, y: level } })
  await page.mouse.move(2, 2)
  await expect.poll(async () => (await badge()).equals(empty)).toBe(false)
  const selected = await badge()
  await chart.click({ position: { x: 160, y: level + 55 } })
  await page.mouse.move(2, 2)
  await expect(page.getByLabel('Selected drawing controls')).toHaveCount(0)
  await expect.poll(async () => (await badge()).equals(selected)).toBe(true)
  await chart.dblclick({ position: { x: 360, y: level } })
  const properties = page.getByRole('dialog', { name: 'objects' })
  await expect(properties.locator('.object-row.active').getByRole('button', { name: 'Horizontal ray', exact: true })).toBeVisible()
  await properties.getByRole('button', { name: 'Close', exact: true }).click()
  await chart.click({ position: { x: 160, y: level + 55 } })
  await page.mouse.move(2, 2)
  const visibility = page.getByRole('button', { name: 'Toggle drawing visibility' })
  await visibility.click()
  await expect.poll(async () => (await badge()).equals(empty)).toBe(true)
  await visibility.click()
  await expect.poll(async () => (await badge()).equals(selected)).toBe(true)
})

test('retracement levels and labels stay between the anchors in either direction', async ({ page }, testInfo) => {
  await fixtureHistory(page)
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const chart = page.locator('.chart-canvas')
  const plot = (await chart.boundingBox())!
  const strip = (x: number, width: number) => page.screenshot({
    clip: { x: plot.x + x, y: plot.y + 165, width, height: 200 },
  })
  await page.mouse.move(2, 2)
  const beforeLeft = await strip(80, 140)
  const beforeMiddle = await strip(270, 250)
  const beforeRight = await strip(610, 90)
  for (const [startX, endX] of [[250, 560], [560, 250]]) {
    await page.getByRole('button', { name: 'Fibonacci & projections', exact: true }).click()
    await page.getByRole('button', { name: 'Fibonacci retracement', exact: true }).click()
    await chart.click({ position: { x: startX, y: 170 } })
    await chart.click({ position: { x: endX, y: 360 } })
    await page.mouse.move(2, 2)
    await expect.poll(async () => (await strip(270, 250)).equals(beforeMiddle)).toBe(false)
    expect((await strip(80, 140)).equals(beforeLeft)).toBe(true)
    expect((await strip(610, 90)).equals(beforeRight)).toBe(true)
    if (startX < endX) {
      await page.screenshot({ path: testInfo.outputPath('retracement.png'),
        clip: { x: plot.x + 195, y: plot.y + 140, width: 440, height: 254 } })
      const shaded = await strip(280, 100)
      const withPrices = await strip(460, 90)
      await chart.dblclick({ position: { x: 400, y: 170 } })
      const properties = page.getByRole('dialog', { name: 'objects' })
      await expect(properties.getByLabel('Reverse levels')).toBeVisible()
      await properties.getByRole('button', { name: 'Add level', exact: true }).click()
      await properties.getByLabel('Ratio for level 8').fill('0.65')
      await properties.getByLabel('Ratio for level 8').press('Tab')
      await properties.getByLabel('Reverse levels').check()
      await properties.getByLabel('Extend right').check()
      await properties.getByLabel('Shade retracement bands').uncheck()
      await properties.getByLabel('Show level prices').uncheck()
      await properties.getByRole('button', { name: 'Close', exact: true }).click()
      await page.mouse.move(2, 2)
      await expect.poll(async () => (await strip(610, 90)).equals(beforeRight)).toBe(false)
      expect((await strip(80, 140)).equals(beforeLeft)).toBe(true)
      await expect.poll(() => page.evaluate(() =>
        JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')[0]?.fibLevels?.[7]?.ratio,
      )).toBe(0.65)
      await expect.poll(async () => (await strip(280, 100)).equals(shaded)).toBe(false)
      await expect.poll(async () => (await strip(460, 90)).equals(withPrices)).toBe(false)
      await expect.poll(() => page.evaluate(() => {
        const [saved] = JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
        return [saved?.retracementFill, saved?.retracementPrices]
      })).toEqual([false, false])
    }
    await page.keyboard.press('Backspace')
    await expect.poll(async () => (await strip(270, 250)).equals(beforeMiddle)).toBe(true)
  }
})

test('shows loading context and removes only the selected drawing with Backspace', async ({ page }) => {
  await fixtureHistory(page)
  const history = Promise.withResolvers<void>()
  await page.route('https://api.hyperliquid.xyz/info', async (route) => {
    if (route.request().postData()?.includes('candleSnapshot')) await history.promise
    await route.fallback()
  })
  await page.addInitScript(() => {
    const fillText = CanvasRenderingContext2D.prototype.fillText
    const fonts: string[] = []
    Object.assign(window, { drawingFonts: fonts })
    CanvasRenderingContext2D.prototype.fillText = function (value, ...args) {
      if (value === '61.8%') fonts.push(this.font)
      fillText.call(this, value, ...args)
    }
  })
  await page.goto('/')
  const loading = page.locator('.chart-loading')
  try {
    await expect(loading).toContainText('Loading candles')
    await expect(loading).toContainText('BTC/USD · 1h · Hyperliquid')
  } finally {
    history.resolve()
  }
  await expect(loading).toHaveCount(0)
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')

  const plot = (await page.locator('.chart-canvas').boundingBox())!
  const clickChart = (x: number, y: number) => page.mouse.click(plot.x + x, plot.y + y)
  const draw = async (group: string, tool: string) => {
    await page.getByRole('button', { name: group, exact: true }).click()
    await page.getByRole('button', { name: tool, exact: true }).click()
  }
  await draw('Lines & channels', 'Horizontal ray')
  await clickChart(220, 185)
  await draw('Fibonacci & projections', 'Fibonacci retracement')
  await clickChart(250, 205)
  await clickChart(450, 310)
  await expect(page.getByLabel('Selected drawing controls')).toBeVisible()
  await expect.poll(() => page.evaluate(() =>
    (window as Window & { drawingFonts?: string[] }).drawingFonts?.at(-1),
  )).toContain('Inter')

  const drawings = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
      .map(({ name }: { name: string }) => name),
  )
  await expect.poll(drawings).toEqual(['horizontalRayLine', 'fibonacciLine'])
  await page.keyboard.press('Backspace')
  await expect.poll(drawings).toEqual(['horizontalRayLine'])
  await page.keyboard.press('Backspace')
  expect(await drawings()).toEqual(['horizontalRayLine'])
  await page.getByRole('button', { name: 'Undo drawing', exact: true }).first().click()
  await expect.poll(drawings).toEqual(['horizontalRayLine', 'fibonacciLine'])
})

test('brush stays active for separate strokes until explicitly deselected', async ({ page }, testInfo) => {
  await fixtureHistory(page)
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const box = (await page.locator('.chart-canvas').boundingBox())!
  const hint = page.locator('.draw-hint')
  const brush = page.getByRole('button', { name: 'Use Brush / freehand', exact: true })
  const strokes = () => page.evaluate(() =>
    JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
      .map((d: { name: string; points: unknown[] }) => [d.name, d.points.length > 1]))
  await page.getByRole('button', { name: 'Shapes & annotations', exact: true }).click()
  await page.getByRole('button', { name: 'Brush / freehand', exact: true }).click()
  await page.mouse.click(box.x + 180, box.y + 160)
  for (const offset of [0, 100]) {
    await page.mouse.move(box.x + 200 + offset, box.y + 180 + offset / 2)
    await page.mouse.down()
    for (let i = 1; i <= 50; i++) {
      const t = i / 50
      await page.mouse.move(box.x + 200 + offset + 220 * t * t - 40 * t,
        box.y + 180 + offset / 2 - 70 * (1 - (1 - t) ** 4) + (i % 3))
    }
    await page.mouse.up()
    await expect(hint).toContainText('Brush / freehand')
    await expect(brush).toHaveClass(/chosen/)
  }
  const both = [['brush', true], ['brush', true]]
  await expect.poll(strokes).toEqual(both)
  await page.mouse.move(2, 2)
  await page.screenshot({ path: testInfo.outputPath('brush.png'),
    clip: { x: box.x + 165, y: box.y + 85, width: 350, height: 170 } })
  await page.getByRole('button', { name: 'Undo drawing' }).click()
  await expect.poll(strokes).toEqual(both.slice(0, 1))
  await page.getByRole('button', { name: 'Redo drawing' }).click()
  await expect.poll(strokes).toEqual(both)
  await expect(hint).toContainText('Brush / freehand')
  await brush.click()
  await expect(hint).toHaveCount(0)
  await brush.click()
  await hint.getByRole('button', { name: 'Cancel' }).click()
  await expect(hint).toHaveCount(0)
  await expect.poll(strokes).toEqual(both)
})

test.describe('touch brush', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })

  test('lifting a finger finishes only the current stroke', async ({ page }) => {
    await fixtureHistory(page)
    await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
    await page.goto('/')
    await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
    await page.locator('.mobile-nav').getByRole('button', { name: 'Draw', exact: true }).tap()
    await page.getByRole('button', { name: 'Shapes & annotations', exact: true }).tap()
    await page.getByRole('button', { name: 'Brush / freehand', exact: true }).tap()
    const box = (await page.locator('.chart-canvas').boundingBox())!
    const session = await page.context().newCDPSession(page)
    for (const y of [145, 210]) {
      for (let i = 0; i <= 12; i++) {
        await session.send('Input.dispatchTouchEvent', {
          type: i ? 'touchMove' : 'touchStart', touchPoints: [{ x: box.x + 60 + i * 12, y: box.y + y + i * 3 }],
        })
      }
      await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
      await expect(page.locator('.draw-hint')).toContainText('Brush / freehand')
    }
    await session.detach()
    await page.locator('.draw-hint button').tap()
    await expect(page.locator('.draw-hint')).toHaveCount(0)
    await expect.poll(() => page.evaluate(() =>
      JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
        .map((d: { name: string }) => d.name))).toEqual(['brush', 'brush'])
  })
})

test('expanded drawing tools create and persist objects', async ({ page }) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await fixtureHistory(page)
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const box = (await page.locator('.chart-canvas').boundingBox())!
  const at = async (x: number, y: number) => {
    await page.mouse.move(box.x + x, box.y + y)
    await page.mouse.click(box.x + x, box.y + y)
  }
  const openGroup = async (name: string) => {
    await page.getByRole('button', { name, exact: true }).click()
  }
  const draw = async (group: string, tool: string, points: number) => {
    await openGroup(group)
    await page.getByRole('button', { name: tool, exact: true }).click()
    for (let i = 0; i < points; i++) await at(260 + i * 42, 200 + (i % 3) * 40)
    await expect(page.locator('.draw-hint')).toHaveCount(0)
  }

  await draw('Lines & channels', 'Horizontal ray', 1)
  await draw('Lines & channels', 'Horizontal segment', 2)
  await draw('Lines & channels', 'Vertical ray', 2)
  await draw('Lines & channels', 'Vertical segment', 2)
  await draw('Lines & channels', 'Cross line', 1)
  await draw('Lines & channels', 'Parallel lines', 3)
  await draw('Lines & channels', 'Regression channel', 2)
  await draw('Lines & channels', "Andrews' pitchfork", 3)
  await draw('Fibonacci & projections', 'Fibonacci channel', 3)
  await draw('Fibonacci & projections', 'Fibonacci time zones', 2)
  await draw('Fibonacci & projections', 'Fibonacci fan', 2)
  await draw('Fibonacci & projections', 'Trend-based Fibonacci extension', 3)
  await draw('Fibonacci & projections', 'Gann fan', 2)
  await draw('Fibonacci & projections', 'Time cycles', 2)
  await draw('Fibonacci & projections', 'Elliott Wave labels', 6)
  await draw('Shapes & annotations', 'Support / resistance zone', 2)
  await draw('Shapes & annotations', 'Rotated rectangle', 3)
  await draw('Shapes & annotations', 'Callout', 1)
  for (const symbol of ['Up arrow', 'Down arrow', 'Flag', 'Star', 'Diamond', 'Lightning bolt'])
    await draw('Shapes & annotations', symbol, 1)
  await draw('VWAP & volume profiles', 'Anchored VWAP', 1)
  await draw('VWAP & volume profiles', 'Anchored volume profile', 1)
  await draw('VWAP & volume profiles', 'Fixed range volume profile', 2)

  // Continuous freehand brush.
  await openGroup('Shapes & annotations')
  await page.getByRole('button', { name: 'Brush / freehand', exact: true }).click()
  await page.mouse.move(box.x + 300, box.y + 260)
  await page.mouse.down()
  await page.mouse.move(box.x + 420, box.y + 300, { steps: 12 })
  await page.mouse.move(box.x + 500, box.y + 240, { steps: 12 })
  await page.mouse.up()
  await expect(page.locator('.draw-hint')).toContainText('Brush / freehand')
  await page.keyboard.press('Escape')
  await expect(page.locator('.draw-hint')).toHaveCount(0)

  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.drawings.hyperliquid:perp:BTC') || '[]')
            .length,
      ),
    )
    .toBe(28)
  await page.reload()
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'Drawing objects' }).click()
  const objects = page.getByRole('dialog')
  await expect(objects.getByRole('button', { name: 'Horizontal ray', exact: true })).toBeVisible()
  await expect(objects.getByRole('button', { name: 'Star', exact: true })).toBeVisible()
  await expect(objects.getByRole('button', { name: 'Fixed range volume profile', exact: true })).toBeVisible()
  expect(errors).toEqual([])
})
