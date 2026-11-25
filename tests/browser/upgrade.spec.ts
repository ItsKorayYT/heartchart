import { test, expect, type Page } from '@playwright/test'
import { mkdir, readFile } from 'node:fs/promises'
test.beforeAll(async () => {
  await mkdir('.qa', { recursive: true })
})
async function command(p: Page, text: string) {
  await p.keyboard.press('Control+k')
  await p.getByRole('textbox', { name: 'Search commands' }).fill(text)
  await p.getByRole('textbox', { name: 'Search commands' }).press('Enter')
}
test('categorized settings, drawing properties and exports', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await page.locator('.watch-row').filter({hasText:'Ethereum'}).click()
  await page.locator('button.quick').filter({hasText:'4h'}).click()
  await expect(page.locator('.chart-title')).toContainText('ETH/USD')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.keyboard.press(',')
  await page.getByRole('switch', { name: 'Candle countdown' }).check()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await page.getByLabel('Market watermark').check()
  await page.getByLabel('Axis font size').selectOption('14')
  await page.getByRole('button', { name: 'Scales & time' }).click()
  await page
    .getByLabel('Price scale', { exact: true })
    .selectOption('logarithm')
  await page
    .getByLabel('Time zone', { exact: true })
    .selectOption('Europe/Berlin')
  await page.screenshot({ path: '.qa/heartchart-settings.png' })
  await page.keyboard.press('Escape')
  await page.reload()
  await expect(page.locator('.candle-clock')).toBeVisible()
  await expect(page.locator('.chart-watermark')).toContainText('ETH')
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await command(page, 'Chart context menu')
  await expect(
    page.getByRole('button', { name: 'Copy timestamp' }),
  ).toBeEnabled()
  await page.getByRole('button', { name: 'Add horizontal line here' }).click()
  await command(page, 'Drawing objects')
  await page
    .getByRole('button', { name: 'Horizontal line', exact: true })
    .last()
    .click()
  await page.getByLabel('Object label').fill('Reference level')
  await page.getByLabel('Object label').press('Tab')
  await page.getByLabel('Thickness').selectOption('4')
  await page.getByLabel('Line style').selectOption('dashed')
  await page
    .getByRole('button', { name: 'Duplicate drawing', exact: true })
    .last()
    .click()
  await expect(page.locator('.object-row')).toHaveCount(2)
  await page.keyboard.press('Escape')
  const dl = page.waitForEvent('download')
  await command(page, 'Export chart PNG')
  expect((await dl).suggestedFilename()).toBe('Heartchart-ETHUSD-4h.png')
  await page.reload()
  await command(page, 'Drawing objects')
  await expect(page.locator('.object-row')).toHaveCount(2)
  await expect(page.locator('.object-row').first()).toContainText(
    'Reference level',
  )
  expect(errors).toEqual([])
})
test('named watchlists, shortcut reassignment and backup restore', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'Watchlist options' }).click()
  await page.getByRole('textbox', { name: 'Watchlist name' }).fill('Layer ones')
  await page.getByRole('button', { name: 'Create', exact: true }).click()
  await page
    .getByRole('button', { name: 'Manage watchlist', exact: true })
    .click()
  await page
    .locator('.exchange-filters button')
    .filter({ hasText: 'Hyperliquid' })
    .first()
    .click()
  for (const symbol of ['ETH', 'SOL']) {
    await page
      .getByRole('textbox', { name: 'Search symbol or market name' })
      .fill(symbol)
    await page
      .getByRole('button', {
        name: 'Add ' + symbol + '/USD in watchlist',
        exact: true,
      })
      .click()
  }
  await page.keyboard.press('Escape')
  await page.locator('.watch-row').nth(1).press('Alt+ArrowUp')
  await expect(page.locator('.watch-row').first()).toContainText('SOL')
  await page.getByRole('checkbox', { name: 'Mid price' }).uncheck()
  await expect(page.locator('.watch-head').getByText('Mid price')).toHaveCount(
    0,
  )
  await command(page, 'Application settings')
  await page.getByLabel('Terminal theme').selectOption('light')
  await page
    .getByRole('dialog')
    .getByRole('button', { name: 'Keyboard shortcuts', exact: true })
    .click()
  const binding = page
    .locator('.setting-row')
    .filter({ hasText: 'Chart settings' })
    .getByRole('button')
  await binding.click()
  await binding.press('z')
  await page.keyboard.press('Escape')
  await page.keyboard.press('z')
  await expect(
    page.getByRole('heading', { name: 'Chart settings' }),
  ).toBeVisible()
  await page.getByRole('button', { name: 'Appearance', exact: true }).click()
  await page
    .getByRole('combobox', { name: 'Chart theme' })
    .selectOption('light')
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Watchlist options' }).click()
  await page.screenshot({ path: '.qa/heartchart-light.png' })
  async function storage() {
    await command(page, 'Application settings')
    await page.getByRole('button', { name: 'Storage & backups' }).click()
  }
  await storage()
  const dl = page.waitForEvent('download')
  await page.getByRole('button', { name: 'Export backup' }).click()
  const f = await (await dl).path()
  const backup = await readFile(f!)
  const parsed = JSON.parse(backup.toString())
  expect(parsed.preferences.lists).toHaveLength(2)
  expect(parsed.preferences.keys.settings).toBe('z')
  const upload = page.locator('input[type=file]')
  await upload.setInputFiles({
    name: 'invalid.json',
    mimeType: 'application/json',
    buffer: Buffer.from(
      JSON.stringify({
        ...parsed,
        preferences: { ...parsed.preferences, lists: [] },
      }),
    ),
  })
  await expect(page.getByRole('status')).toContainText('Invalid watchlists')
  await expect(
    page.getByRole('button', { name: 'Confirm and reload' }),
  ).toHaveCount(0)
  await page.getByRole('button', { name: 'Reset local data' }).click()
  await page.getByRole('button', { name: 'Cancel', exact: true }).click()
  await page.getByRole('button', { name: 'Reset local data' }).click()
  await page.getByRole('button', { name: 'Confirm and reload' }).click()
  await expect(page.locator('.terminal')).not.toHaveClass(/light-ui/)
  await expect(
    page.getByLabel('Active watchlist').locator('option'),
  ).toHaveCount(1)
  await storage()
  await page.locator('input[type=file]').setInputFiles({
    name: 'backup.json',
    mimeType: 'application/json',
    buffer: backup,
  })
  await page.getByRole('button', { name: 'Confirm and reload' }).click()
  await expect(page.locator('.terminal')).toHaveClass(/light-ui/)
  await expect(page.locator('.watch-row').first()).toContainText('SOL')
  await expect(
    page.getByLabel('Active watchlist').locator('option:checked'),
  ).toHaveText('Layer ones')
  expect(errors).toEqual([])
})
test('independent panes, shared candle feed, linked timeframes and named workspaces', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (e) => errors.push(e.message))
  let btcSubs = 0
  page.on('websocket', (ws) =>
    ws.on('framesent', ({ payload }) => {
      if (typeof payload === 'string') {
        const m = JSON.parse(payload)
        if (
          m.method === 'subscribe' &&
          m.subscription?.type === 'candle' &&
          m.subscription.coin === 'BTC' &&
          m.subscription.interval === '1h'
        )
          btcSubs++
      }
    }),
  )
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const before = btcSubs
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click()
  await page.getByRole('button', { name: 'Four-chart grid' }).click()
  await page.keyboard.press('Escape')
  await expect(page.locator('.chart-cell')).toHaveCount(4)
  await expect(page.locator('.chart-message')).toHaveCount(0)
  expect(btcSubs).toBe(before)
  await page.getByRole('button', { name: 'Activate chart 2' }).click()
  await page.locator('.watch-row').filter({ hasText: 'Ethereum' }).click()
  await expect(page.locator('.chart-title').nth(1)).toContainText('ETH/USD')
  await expect(page.locator('.chart-title').first()).toContainText('BTC/USD')
  await page.getByRole('button', { name: 'Activate chart 3' }).click()
  await page.locator('.watch-row').filter({ hasText: 'Solana' }).click()
  await page.getByRole('button', { name: 'Activate chart 4' }).click()
  await page.locator('.watch-row').filter({ hasText: 'Hyperliquid' }).click()
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click()
  await page.getByRole('switch', { name: 'Timeframe', exact: true }).check()
  await page.keyboard.press('Escape')
  await page.locator('button.quick').filter({ hasText: '4h' }).click()
  await expect
    .poll(
      async () =>
        (await page.locator('.chart-title').allTextContents()).filter((t) =>
          t.includes('4h'),
        ).length,
    )
    .toBe(4)
  await command(page, 'Manage workspaces')
  await page
    .getByLabel('Workspace name', { exact: true })
    .fill('Market overview')
  await page.getByRole('button', { name: 'Save as new' }).click()
  await page.keyboard.press('Escape')
  await page.getByRole('button', { name: 'Book', exact: true }).click()
  await expect(page.locator('.book-rows .book-level').first()).toBeVisible()
  await expect(page.locator('.chart-message')).toHaveCount(0)
  await expect(page.locator('.spread')).toBeInViewport()
  await expect(page.locator('.toast')).toHaveCount(0)
  await page.screenshot({ path: '.qa/heartchart-four-charts.png' })
  await page.getByRole('button', { name: 'Chart layout', exact: true }).click()
  await page.getByRole('button', { name: 'Single chart' }).click()
  await page.keyboard.press('Escape')
  await command(page, 'Manage workspaces')
  await page
    .locator('.saved-name')
    .filter({ hasText: 'Market overview' })
    .click()
  await expect(page.locator('.chart-cell')).toHaveCount(4)
  await expect(page.locator('.chart-title').nth(1)).toContainText('ETH/USD')
  await page.setViewportSize({ width: 390, height: 844 })
  await expect(page.locator('.chart-cell:visible')).toHaveCount(1)
  await page.getByLabel('Active chart', { exact: true }).selectOption('1')
  await expect(page.locator('.chart-title:visible')).toContainText('ETH/USD')
  expect(errors).toEqual([])
})
