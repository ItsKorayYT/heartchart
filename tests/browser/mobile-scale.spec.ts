import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'
import { fixtureHistory } from './advanced-indicator-fixtures'

async function load(page: Page) {
  await fixtureHistory(page)
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', socket => { feed = socket })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  return () => feed
}

const fit = (page: Page) => page.getByRole('button', { name: 'Auto fit' })
async function mode(page: Page, active: boolean) {
  await expect(fit(page)).toHaveAttribute('aria-pressed', String(active))
  await expect.poll(() => fit(page).evaluate(el => {
    const css = getComputedStyle(el)
    const probe = document.createElement('span')
    probe.style.color = 'var(--purple)'
    el.append(probe)
    const purple = getComputedStyle(probe).color
    probe.remove()
    return css.color === purple
  })).toBe(active)
}

async function points(page: Page, pane = 0) {
  const box = (await page.locator('.chart-canvas').nth(pane).boundingBox())!
  return { x: box.x + box.width * .45, y: box.y + box.height * .45, axis: box.x + box.width - 30 }
}

async function drag(page: Page, x: number, y: number, dx: number, dy: number) {
  await page.mouse.move(x, y)
  await page.mouse.down()
  await page.mouse.move(x + dx, y + dy, { steps: 10 })
  await page.mouse.up()
}

async function gesture(page: Page, x: number, y: number, dx: number, dy: number, pinch = false) {
  const session = await page.context().newCDPSession(page)
  for (let i = 0; i <= 8; i++) {
    const touchPoints = [{ x: x + dx * i / 8, y: y + dy * i / 8 }]
    if (pinch) touchPoints.push({ x: x + 50 - dx * i / 8, y })
    await session.send('Input.dispatchTouchEvent', { type: i ? 'touchMove' : 'touchStart', touchPoints })
  }
  // End at rest so Chromium doesn't consume the next tap to cancel a fling.
  await page.waitForTimeout(150)
  await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await session.detach()
}

test('mouse panning, scale changes, resets and candles follow the price axis', async ({ page }) => {
  const feed = await load(page)
  const { x, y, axis } = await points(page)
  await mode(page, true)
  await drag(page, x, y, 80, 2)
  await page.mouse.wheel(0, -100)
  await mode(page, true)
  await drag(page, x, y, 0, 60)
  await mode(page, false)
  await drag(page, x, y, 40, 0)
  await mode(page, false)
  const hour = 3600000
  const send = async (offset: number) => {
    await expect.poll(() => !!feed()).toBe(true)
    feed()!.send(JSON.stringify({ channel: 'candle', data: {
      t: (Math.floor(Date.now() / hour) + offset) * hour, s: 'BTC', i: '1h',
      o: '64000', h: '72000', l: '63000', c: String(71000 + offset), v: '400', n: 300,
    } }))
    await expect(page.locator('.ohlc')).toContainText('71,00' + offset)
  }
  await page.mouse.move(2, 2)
  await send(1)
  await mode(page, false)
  await fit(page).click()
  await mode(page, true)
  await send(2)
  await mode(page, true)
  await fit(page).click()
  await mode(page, true)
  await drag(page, axis, y, 0, 70)
  await mode(page, false)
  await page.mouse.dblclick(axis, y)
  await mode(page, true)
  await page.mouse.wheel(0, 100)
  await mode(page, false)
  await page.getByRole('button', { name: 'All timeframes' }).click()
  await page.locator('.interval-pop').getByText('15m', { exact: true }).click()
  await mode(page, true)
  // Auto Fit resets before history arrives. Only a visible canvas accepts a new drag.
  await expect(page.locator('.chart-canvas')).toBeVisible()
  await drag(page, axis, y, 0, 55)
  await mode(page, false)
  await page.locator('.watch-row').filter({ hasText: 'Ethereum' }).first().click()
  await expect(page.locator('.chart-title')).toContainText('ETH/USD')
  await mode(page, true)
  await expect(page.locator('.chart-canvas')).toBeVisible()
  await drag(page, axis, y, 0, 55)
  await mode(page, false)
  await page.reload()
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await mode(page, true)
})

test('desktop panes retain independent price modes', async ({ page }) => {
  await load(page)
  await expect(page.locator('.mobile-nav')).toBeHidden()
  await page.getByRole('button', { name: 'Chart layout' }).click()
  await page.getByRole('button', { name: 'Side by side' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.locator('.chart-canvas')).toHaveCount(2)
  const { axis, y } = await points(page)
  await drag(page, axis, y, 0, 60)
  await mode(page, false)
  await page.getByLabel('Activate chart 2').click()
  await mode(page, true)
  await page.getByLabel('Activate chart 1').click()
  await mode(page, false)
  await fit(page).click()
  await mode(page, true)
})

for (const width of [320, 360, 390, 430, 480]) {
  test.describe('phone ' + width, () => {
    test.use({ viewport: { width, height: 780 }, isMobile: true, hasTouch: true })
    test('five navigation items, sheet, pinch, vertical drag and price scale', async ({ page }) => {
      await load(page)
      const nav = page.locator('.mobile-nav')
      const items = nav.getByRole('button')
      await expect(items).toHaveText(['Chart', 'Watchlist', 'Markets', 'Draw', 'More'])
      for (const rect of await items.evaluateAll(els => els.map(el => el.getBoundingClientRect().toJSON()))) {
        expect(rect.width).toBeCloseTo(width / 5, 0)
        expect(rect.height).toBeGreaterThanOrEqual(44)
      }
      await items.nth(1).tap()
      await expect(items.nth(1)).toHaveAttribute('aria-current', 'page')
      await items.first().tap()
      await items.last().tap()
      const sheet = page.getByRole('dialog', { name: 'More', exact: true })
      await expect(sheet.locator('.sheet-links button')).toHaveText(['Screener', 'Paper Trading', 'Backtesting', 'Journal', 'Settings'])
      await expect(sheet).toBeInViewport({ ratio: .99 })
      await page.touchscreen.tap(20, 120)
      await expect(sheet).toHaveCount(0)
      await items.last().tap()
      await expect(sheet).toBeInViewport({ ratio: .99 })
      const box = (await sheet.boundingBox())!
      await gesture(page, width / 2, box.y + 12, 0, 120)
      await expect(sheet).toHaveCount(0)
      await items.last().tap()
      await sheet.getByText('Settings').tap()
      await expect(page.getByRole('dialog', { name: 'application' })).toBeVisible()
      await page.keyboard.press('Escape')
      const { x, y, axis } = await points(page)
      await gesture(page, x, y, 60, 0)
      await mode(page, true)
      await gesture(page, x, y, -30, 0, true)
      await mode(page, true)
      await gesture(page, x, y, 0, 65)
      await mode(page, false)
      await fit(page).tap()
      await mode(page, true)
      await gesture(page, axis, y, 0, 70)
      await mode(page, false)
      await fit(page).tap()
      await mode(page, true)
    })
  })
}
test('workspace restore, context reset and real price ticks follow vertical panning', async ({ page }) => {
  // Observe the actual price-axis canvas, independently of the button state.
  await page.addInitScript(() => {
    const draw = CanvasRenderingContext2D.prototype.fillText
    CanvasRenderingContext2D.prototype.fillText = function (text, x, y, maxWidth) {
      if (this.canvas.clientWidth === 72 && /^[0-9,]+$/.test(text)) {
        this.canvas.dataset.tick = text + '@' + y
      }
      draw.call(this, text, x, y, maxWidth)
    }
  })
  await load(page)
  const ticks = page.locator('.chart-canvas canvas[data-tick]').first()
  await expect(ticks).toBeAttached()
  const initial = await ticks.getAttribute('data-tick')
  const { x, y, axis } = await points(page)
  await drag(page, x, y, 0, 95)
  await mode(page, false)
  await expect(ticks).not.toHaveAttribute('data-tick', initial!)
  await page.mouse.click(x, y, { button: 'right' })
  await page.getByText('Reset chart view', { exact: true }).click()
  await mode(page, true)
  await page.locator('.workspace-chooser').click()
  await page.getByLabel('Workspace name', { exact: true }).fill('Price scale')
  await page.getByText('Save as new', { exact: true }).click()
  await page.keyboard.press('Escape')
  await drag(page, axis, y, 0, 60)
  await mode(page, false)
  await page.locator('.workspace-chooser').click()
  await page.locator('.saved-name').filter({ hasText: 'Price scale' }).click()
  await mode(page, true)
})

test.describe('mobile destinations', () => {
  test.use({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true })
  test('More links, active destinations and keyboard dismissal', async ({ page }) => {
    await load(page)
    const nav = page.locator('.mobile-nav')
    const more = nav.getByText('More')
    for (const [label, target] of [
      ['Screener', 'screener'], ['Backtesting', 'strategies'], ['Journal', 'journal'], ['Settings', 'application'],
    ]) {
      await more.tap()
      await page.locator('.sheet-links').getByText(label).tap()
      await expect(page.getByRole('dialog', { name: target, exact: true })).toBeVisible()
      await expect(more).toHaveAttribute('aria-current', 'page')
      await page.keyboard.press('Escape')
      await expect(nav.getByText('Chart')).toHaveAttribute('aria-current', 'page')
    }
    await more.tap()
    await page.getByTestId('mobile-paper-trading').tap()
    await expect(page.getByTestId('paper-trading-panel')).toBeVisible()
    await page.getByLabel('Close paper trading panel').tap()
    for (const label of ['Markets', 'Draw', 'More']) {
      const item = nav.getByText(label)
      await item.tap()
      await expect(item).toHaveAttribute('aria-current', 'page')
      await page.keyboard.press('Escape')
      await expect(page.getByRole('dialog')).toHaveCount(0)
    }
  })
})
