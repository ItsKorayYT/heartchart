import { test, expect, type Locator } from '@playwright/test'

async function checkMenu(menu: Locator) {
  await expect(menu).toBeVisible()
  await expect(menu).toBeInViewport({ ratio: 0.99 })
  await expect.poll(() => menu.evaluate((el) => {
    const { x, y, width, height } = el.getBoundingClientRect()
    return x >= 0 && y >= 0 && x + width <= innerWidth && y + height <= innerHeight &&
      el.contains(document.elementFromPoint(x + width / 2, y + height / 2))
  })).toBe(true)
}

for (const width of [360, 390, 430]) {
  test.describe('touch toolbar at ' + width, () => {
    test.use({ viewport: { width, height: 780 }, isMobile: true, hasTouch: true })

    test('opens, dismisses and selects items across the scrolling toolbar', async ({ page }) => {
      await page.goto('/')
      const toolbar = page.locator('.controls').first()
      const frames = toolbar.getByRole('button', { name: 'All timeframes' })
      const menu = page.locator('.terminal > .pop')
      await frames.tap()
      await checkMenu(menu)
      await page.touchscreen.tap(width - 5, 5)
      await expect(menu).toHaveCount(0)
      await frames.tap()
      await checkMenu(menu)
      await menu.getByRole('button', { name: '15m', exact: true }).tap()
      await expect(menu).toHaveCount(0)
      await expect(frames.locator('.compact-interval')).toHaveText('15m')

      const type = toolbar.getByRole('button', { name: 'Chart type' })
      await type.tap()
      await checkMenu(menu)
      await menu.getByRole('button', { name: 'Line', exact: true }).tap()
      await expect(menu).toHaveCount(0)
      await expect(type).toContainText('Line')

      await expect(toolbar).toHaveCSS('overflow-x', 'auto')
      const overflow = await toolbar.evaluate((el) => el.scrollWidth - el.clientWidth)
      if (width === 360) expect(overflow).toBeGreaterThan(0)
      if (overflow > 0) {
        // Playwright's touchscreen.tap cannot drag. Send a swipe through Chromium.
        const session = await page.context().newCDPSession(page)
        const y = await toolbar.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return rect.y + rect.height / 2
        })
        await session.send('Input.dispatchTouchEvent', {
          type: 'touchStart', touchPoints: [{ x: width - 50, y }],
        })
        for (const x of [width - 80, width - 130, width - 180]) {
          await session.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x, y }] })
        }
        await session.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
        await session.detach()
        await expect.poll(() => toolbar.evaluate((el) => el.scrollLeft)).toBeGreaterThan(0)
      }
      await toolbar.getByRole('button', { name: 'More chart actions' }).tap()
      await checkMenu(menu)
      await menu.getByRole('button', { name: 'Search markets' }).tap()
      await expect(menu).toHaveCount(0)
      await expect(page.getByRole('dialog')).toBeVisible()
    })
  })
}
