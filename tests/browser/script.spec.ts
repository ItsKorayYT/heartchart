import { test, expect, type Page, type WebSocketRoute } from '@playwright/test'
import { writeFile } from 'node:fs/promises'
import { changeLayout, globalDefaults, initialDesk } from '../../src/lib/desk'
import { fixtureHistory } from './advanced-indicator-fixtures'

test.beforeEach(async ({ page }) => fixtureHistory(page))

async function openEditor(page: Page) {
  await page.getByRole('button', { name: 'Heartchart Script', exact: true }).click()
  const editor = page.getByRole('dialog', { name: 'scripts' })
  await expect(editor.getByRole('button', { name: 'Editor', exact: true })).toBeVisible()
  return editor
}

test('runs an indicator in a worker, persists independent instances and saves an editor version', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const editor = await openEditor(page)
  const workers = page.waitForEvent('worker')
  await editor.getByRole('button', { name: 'Moving Averages', exact: false }).click()
  await editor.getByRole('button', { name: 'Save', exact: true }).click()
  await expect(editor.getByRole('status')).toHaveText('Version saved')
  await editor.getByRole('button', { name: 'Apply to chart' }).click()
  await workers
  await expect(editor.getByRole('status')).toContainText('Applied Moving Averages')
  await editor.getByRole('button', { name: 'Apply to chart' }).click()
  await editor.getByRole('button', { name: 'On chart (2)' }).click()
  await editor.getByLabel('EMA length').fill('15')
  await editor.getByLabel('EMA length').press('Tab')
  await expect(editor.getByLabel('EMA length')).toHaveValue('15')
  await editor
    .getByRole('button', { name: /^Moving Averages · / })
    .first()
    .click()
  await expect(editor.getByLabel('EMA length')).toHaveValue('9')
  await editor.getByLabel('Script template name').fill('Averages pair')
  await editor.getByRole('button', { name: 'Save chart scripts' }).click()
  await expect(editor.getByText('Averages pair', { exact: true })).toBeVisible()
  await editor.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(
    page.getByLabel('Script indicators').getByRole('button', { name: 'Moving Averages', exact: true }),
  ).toHaveCount(2)
  await page.getByRole('button', { name: 'Hide Moving Averages' }).first().click()
  await expect(page.getByRole('button', { name: 'Show Moving Averages' })).toBeVisible()
  await page.reload()
  await expect(page.getByRole('button', { name: 'Show Moving Averages' })).toBeVisible()
  await openEditor(page)
  await editor.getByRole('button', { name: 'EMA Crossover trend · alerts', exact: true }).click()
  await page.screenshot({ path: '.qa/heartchart-script-desktop.png' })
  expect(errors).toEqual([])
})

test('keeps mobile drafts and reports hostile source positions', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  const studio = await openEditor(page)
  const code = studio.getByLabel('Heartchart Script source')
  await studio.getByRole('button', { name: 'Library', exact: true }).click()
  await studio.getByRole('button', { name: /Relative Strength Index/ }).click()
  await expect(code).toContainText('ta.rsi')
  await page.screenshot({ path: '.qa/heartchart-script-mobile.png' })
  const box = await studio.boundingBox()
  expect(box?.height).toBeGreaterThan(810)
  await code.fill('indicator("Hostile")\nplot(fetch("https://example.com/private"))')
  await studio.getByRole('button', { name: 'Apply to chart' }).click()
  await expect(studio.getByRole('status')).toHaveText(/2:6.*Unknown value function fetch/)
  await studio.getByRole('button', { name: 'Close', exact: true }).click()
  await openEditor(page)
  await expect(code).toContainText('fetch(')
  await expect(studio.getByRole('button', { name: 'On chart (0)' })).toBeVisible()
  await studio.locator('input[type=file]').setInputFiles({
    name: 'invalid.hcs',
    mimeType: 'text/plain',
    buffer: Buffer.from('indicator("Import")\nplot(localStorage)'),
  })
  await expect(studio.getByRole('status')).toHaveText(/Unknown name localStorage/)
})

test('loads a script strategy into the existing worker and backtest report', async ({ page }) => {
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  const studio = await openEditor(page)
  await studio.getByRole('button', { name: /EMA Crossover Strategy/ }).click()
  await studio.getByRole('button', { name: 'Apply to chart' }).click()
  await expect(studio.getByRole('status')).toContainText('Applied EMA Crossover Strategy')
  await studio.getByRole('button', { name: 'On chart (1)' }).click()
  await studio.getByRole('button', { name: 'Open strategy tester' }).click()
  await expect(page.getByTestId('strategy-starting-capital')).toHaveValue('10000')
  await page.getByTestId('strategy-interval').selectOption('1h')
  await page.getByTestId('strategy-range').selectOption('custom')
  const date = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
  await page.getByTestId('strategy-custom-from').fill(date(-8))
  await page.getByTestId('strategy-custom-to').fill(date(-1))
  await page.getByTestId('strategy-load').click()
  await expect(page.getByTestId('strategy-bars')).toBeVisible()
  await page.getByTestId('strategy-run').click()
  await expect(page.getByTestId('strategy-results')).toContainText('EMA Crossover Strategy')
  await expect(page.getByTestId('strategy-results')).toContainText(/Heartchart Script 1\.1\.0/)
  await page.getByTestId('strategy-save-result').click()
  await expect
    .poll(() =>
      page.evaluate(
        () => JSON.parse(localStorage.getItem('heartchart.v1.backtestRuns') || '[]')[0]?.script?.runtime,
      ),
    )
    .toBe('1.1.0')
})

test('fires one configured intrabar alert and rejects the duplicate market update', async ({ page }) => {
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    socket.onMessage((message) => {
      if (String(message).includes('"type":"candle"')) feed = socket
    })
  })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect.poll(() => !!feed).toBe(true)
  const studio = await openEditor(page)
  const code = studio.getByLabel('Heartchart Script source')
  await code.fill(
    'indicator("Live threshold", overlay=true)\nplot(close)\nalertcondition(close > 80000, "Threshold", "Live candle crossed the limit")',
  )
  await studio.getByRole('button', { name: 'Apply to chart' }).click()
  await expect(studio.getByRole('status')).toContainText('Applied Live threshold')
  await studio.getByRole('button', { name: 'On chart (1)' }).click()
  await studio.getByRole('button', { name: 'Add Threshold' }).click()
  await studio.getByLabel('Timing').selectOption('intrabar')
  await studio.getByRole('button', { name: 'Close', exact: true }).click()
  await expect(page.getByLabel('Script indicators')).toHaveAttribute('aria-busy', 'false')
  const time = Math.floor(Date.now() / 3600000) * 3600000
  const frame = JSON.stringify({
    channel: 'candle',
    data: {
      t: time,
      s: 'BTC',
      i: '1h',
      o: '65000',
      h: '91000',
      l: '64000',
      c: '90000',
      v: '200',
      n: 999,
    },
  })
  feed!.send(frame)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.alertHistory') || '[]').filter(
            (entry: { condition: string }) => entry.condition === 'script',
          ).length,
      ),
    )
    .toBe(1)
  feed!.send(frame)
  await page.getByRole('button', { name: 'Alert manager', exact: true }).click()
  await page.getByRole('button', { name: 'Triggered history (1)' }).click()
  await expect(page.getByText('Live candle crossed the limit', { exact: true })).toBeVisible()
})

test('renders scripted plots across four panes and keeps replay isolated', async ({ page }) => {
  const workspace = changeLayout(initialDesk(globalDefaults), 'grid', globalDefaults)
  const version = {
    id: 'grid-version',
    savedAt: Date.now(),
    source:
      'indicator("Grid EMA", overlay=true)\nfast = ta.ema(close, 9)\nslow = ta.sma(close, 21)\nplot(fast, "EMA", "#be53ff", width=3)\nplot(slow, "SMA")\nplot(ta.atr() + close, "ATR band", "#695cec")',
  }
  const other = {
    id: 'grid-second-version',
    savedAt: Date.now(),
    source:
      'indicator("Grid range")\nmomentum = ta.macd(close)\nplot(high - low, "Range", "#6bf58f", kind="histogram")\nplot(momentum.histogram, "MACD histogram")\nplot(ta.rsi(close, 14), "RSI")',
  }
  for (const pane of workspace.panes) {
    pane.scripts = [version, other].map((item) => ({
      id: crypto.randomUUID(),
      documentId: 'grid-script',
      version: item,
      visible: true,
      inputs: {},
      alerts: [],
    }))
  }
  await page.addInitScript(
    (desk) => localStorage.setItem('heartchart.v1.desk', JSON.stringify(desk)),
    workspace,
  )
  await page.setViewportSize({ width: 1920, height: 1080 })
  const started = Date.now()
  await page.goto('/')
  await expect(page.getByLabel('Script indicators')).toHaveCount(4)
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          [...document.querySelectorAll('.chart-cell')].filter((cell) =>
            [...cell.querySelectorAll('canvas')].some((canvas) => {
              const data = canvas
                .getContext('2d', { willReadFrequently: true })
                ?.getImageData(0, 0, canvas.width, canvas.height).data
              if (!data) return false
              for (let i = 0; i < data.length; i += 4)
                if (data[i] === 190 && data[i + 1] === 83 && data[i + 2] === 255 && data[i + 3] === 255)
                  return true
              return false
            }),
          ).length,
      ),
    )
    .toBe(4)
  const firstPaintMs = Date.now() - started
  const frames = await page.evaluate(
    () =>
      new Promise<number[]>((resolve) => {
        const times: number[] = []
        let previous = 0
        const frame = (timestamp: number) => {
          if (previous) times.push(timestamp - previous)
          previous = timestamp
          if (times.length >= 90) resolve(times.sort((a, b) => a - b))
          else requestAnimationFrame(frame)
        }
        requestAnimationFrame(frame)
      }),
  )
  await writeFile(
    '.qa/heartchart-script-grid-benchmark.json',
    JSON.stringify(
      {
        panes: 4,
        scriptsPerPane: 2,
        approximateBarsPerPane: 360,
        firstPaintMs,
        medianFrameMs: frames[44],
        p95FrameMs: frames[85],
      },
      null,
      2,
    ),
  )
  await page.screenshot({ path: '.qa/heartchart-script-grid.png' })
  await page.getByRole('button', { name: 'Bar replay' }).click()
  const historical = new Date(Date.now() - 2 * 86400000)
  const local = new Date(historical.getTime() - historical.getTimezoneOffset() * 60000)
  await page.getByLabel('Replay start date and time (local)').fill(local.toISOString().slice(0, 16))
  await page.getByRole('button', { name: 'Go', exact: true }).click()
  await expect(page.getByLabel('Replay cursor')).toHaveText(/UTC$/)
  await expect(page.getByText('Latest bar provisional')).toHaveCount(0)
  await expect(page.getByLabel('Script indicators')).toHaveCount(4)
})
