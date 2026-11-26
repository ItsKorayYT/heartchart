import { test, expect } from './sample-market-fixture'
import { mkdir, writeFile } from 'node:fs/promises'
test.beforeEach(async ({ chartFixture }) => chartFixture())

test('chart focus, study visibility, spacing, toolbar preferences and ultrawide profile', async ({
  page,
}) => {
  await mkdir('.qa', { recursive: true })
  await page.setViewportSize({ width: 2560, height: 1080 })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page
    .getByRole('button', { name: 'Chart settings', exact: true })
    .click()
  await page
    .getByRole('searchbox', { name: 'Find chart setting' })
    .fill('right margin')
  await page.getByLabel('Right margin (px)').selectOption('100')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.getByLabel('Interface density').selectOption('compact')
  await page.getByRole('checkbox', { name: 'Immersive chart mode' }).check()
  await page.keyboard.press('Escape')
  await page.locator('.pinned-action').click()
  await expect(page.locator('.summary')).toBeHidden()
  await page.getByRole('button', { name: 'Exit focus' }).click()
  const chip = page.locator('.study-chip').filter({ hasText: 'VOL' })
  await chip.hover()
  await chip.getByRole('button', { name: 'Hide VOL' }).click()
  await expect(chip.getByRole('button', { name: 'Show VOL' })).toBeVisible()
  await chip.getByRole('button', { name: 'Show VOL' }).click()
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click()
  await page.getByRole('button', { name: 'Four-chart grid' }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.chart-cell')).toHaveCount(4)
  await expect(page.locator('.chart-message')).toHaveCount(0)
  const host = await page.locator('.chart-canvas').nth(1).elementHandle()
  await page.getByRole('button', { name: 'Maximize chart 2' }).click()
  await expect(page.locator('.chart-cell:visible')).toHaveCount(1)
  await page.getByRole('button', { name: 'Restore grid' }).click()
  await expect(page.locator('.chart-cell:visible')).toHaveCount(4)
  expect(
    await host!.evaluate(
      (el) => el === document.querySelectorAll('.chart-canvas')[1],
    ),
  ).toBe(true)
  await page.screenshot({ path: '.qa/refinement-ultrawide.png' })
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Performance.enable')
  const rect = (await page.locator('.chart-canvas').nth(1).boundingBox())!
  const frames = page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const ms: number[] = []
        let previous = 0
        function sample(t: number) {
          if (previous) ms.push(t - previous)
          previous = t
          if (ms.length < 90) requestAnimationFrame(sample)
          else resolve(ms.sort((a, b) => a - b))
        }
        requestAnimationFrame(sample)
      }),
  )
  await page.mouse.move(rect.x + 180, rect.y + 180)
  for (let i = 0; i < 18; i++) {
    await page.mouse.wheel(0, i % 2 ? 40 : -40)
    await page.waitForTimeout(30)
  }
  const ms = await frames
  const metrics = await cdp.send('Performance.getMetrics')
  await writeFile(
    '.qa/four-profile.json',
    JSON.stringify(
      {
        frames: ms.length,
        medianMs: ms[45],
        p95Ms: ms[85],
        metrics: metrics.metrics.filter((x) =>
          ['JSHeapUsedSize', 'Nodes', 'JSEventListeners'].includes(x.name),
        ),
      },
      null,
      2,
    ),
  )
  await page.getByRole('button', { name: 'More Rectangle tools' }).click()
  await page.screenshot({ path: '.qa/refinement-drawings.png' })
  await page.keyboard.press('Escape')
  await page.locator('.toolbar-symbol').click()
  await page
    .getByRole('textbox', { name: 'Search symbol or market name' })
    .fill('ETH')
  await expect(page.locator('.result').first()).toBeVisible()
  await page.screenshot({ path: '.qa/refinement-search.png' })
  const input = page.getByRole('textbox', {
    name: 'Search symbol or market name',
  })
  await input.press('ArrowDown')
  const expected = await page
    .locator('.cursor-result .result-asset b')
    .innerText()
  await input.press('Enter')
  await expect(page.locator('.chart-title').nth(1)).toContainText(expected)
  await page.locator('.toolbar-symbol').click()
  await page.getByRole('button', { name: 'Recent', exact: true }).click()
  await expect(page.locator('.result-asset b').first()).toHaveText(expected)
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Watchlist options' }).click()
  await page.getByLabel('Watchlist metric').selectOption('Funding')
  await expect(page.locator('.watch-head')).toContainText('Funding')
  await page.getByLabel('Filter watchlist').fill('Bitcoin')
  await expect(page.locator('.watch-row')).toHaveCount(1)
  await page.getByRole('button', { name: 'Book', exact: true }).click()
  await page.getByLabel('Book price aggregation').selectOption('5')
  await page.getByLabel('Book levels per side').selectOption('10')
  await expect(page.locator('.spread')).toBeVisible()
  await page.reload()
  await expect(page.locator('.pinned-action')).toBeVisible()
  await expect(page.locator('.terminal')).toHaveAttribute(
    'data-density',
    'compact',
  )
})
