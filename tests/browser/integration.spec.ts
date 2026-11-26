import { test, expect, type Page } from '@playwright/test'
import { changeLayout, globalDefaults, initialDesk, type Desk } from '../../src/lib/desk'
import { defaultCharting, type ChartType } from '../../src/lib/charting/types'
import { fixtureHistory } from './advanced-indicator-fixtures'

const source =
  'indicator("Integration EMA", overlay=true)\nplot(ta.ema(close, 9), "EMA")\nplot(close, "Raw close")'

function instance() {
  return {
    id: crypto.randomUUID(),
    documentId: 'integration-script',
    version: { id: 'v1', savedAt: Date.now(), source },
    visible: true,
    inputs: {},
    alerts: [],
  }
}

function deskWith(types: ChartType[], withScript = true): Desk {
  const desk = changeLayout(initialDesk(globalDefaults), 'grid', globalDefaults)
  desk.panes.forEach((pane, index) => {
    pane.charting = { ...defaultCharting, type: types[index % types.length] }
    pane.scripts = withScript ? [instance()] : []
  })
  return desk
}

async function seed(page: Page, desk: Desk, viewport?: { width: number; height: number }) {
  await page.addInitScript(
    (state) => localStorage.setItem('heartchart.v1.desk', JSON.stringify(state)),
    desk,
  )
  if (viewport) await page.setViewportSize(viewport)
}

test.beforeEach(async ({ page }) => fixtureHistory(page))

test('runs a script on Heikin Ashi and states the limitation on observation-order charts', async ({
  page,
}) => {
  const errors: string[] = []
  page.on('pageerror', (error) => errors.push(error.message))
  const desk = initialDesk(globalDefaults)
  desk.panes[0].charting = { ...defaultCharting, type: 'heikinAshi' }
  desk.panes[0].scripts = [instance()]
  await seed(page, desk)
  await page.goto('/')
  await expect(page.locator('.feed')).toHaveText('Live feed')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')

  await expect(page.getByTestId('chart-kind')).toContainText('Heikin Ashi')
  await expect(page.getByTestId('transformed-warning')).toContainText(
    'Raw prices used for execution',
  )
  // Scripts read raw candles but render on the time-aligned transformed chart.
  await expect(page.getByLabel('Script indicators')).toHaveCount(1)
  await expect(
    page
      .getByLabel('Script indicators')
      .getByRole('button', { name: 'Integration EMA', exact: true }),
  ).toBeVisible()

  const choose = async (label: string) => {
    await page.getByRole('button', { name: 'Chart type' }).click()
    await page
      .locator('.advanced-mode-pop')
      .getByRole('button', { name: new RegExp('^' + label) })
      .click()
  }
  await choose('Renko')
  await expect(page.getByTestId('chart-kind')).toContainText('Renko')
  await expect(page.getByTestId('scripts-unsupported')).toContainText(
    'Scripts disabled on this chart type',
  )
  await expect(page.getByLabel('Script indicators')).toHaveCount(0)

  await choose('Heikin Ashi')
  await expect(page.getByTestId('chart-kind')).toContainText('Heikin Ashi')
  await expect(page.getByTestId('scripts-unsupported')).toHaveCount(0)
  await expect(page.getByLabel('Script indicators')).toHaveCount(1)
  expect(errors).toEqual([])
})

test('keeps four panes with independent representations, scripts and persistence', async ({
  page,
}) => {
  const desk = deskWith(['candles', 'heikinAshi', 'renko', 'kagi'])
  await seed(page, desk, { width: 1920, height: 1080 })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect(page.locator('.chart-cell')).toHaveCount(4)

  const kinds = page.getByTestId('chart-kind')
  await expect(kinds).toHaveCount(3)
  const labels = (await kinds.allTextContents()).join(' ')
  expect(labels).toContain('Heikin Ashi')
  expect(labels).toContain('Renko')
  expect(labels).toContain('Kagi')
  // Scripts are allowed on the two time-axis panes only.
  await expect(page.getByLabel('Script indicators')).toHaveCount(2)
  await expect(page.getByTestId('scripts-unsupported')).toHaveCount(2)

  await page.reload()
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await expect(page.getByTestId('chart-kind')).toHaveCount(3)
  await expect(page.getByLabel('Script indicators')).toHaveCount(2)
  await expect(page.getByTestId('scripts-unsupported')).toHaveCount(2)
  await page.screenshot({ path: '.qa/integration-four-panes.png' })
})

test('runs a strategy backtest while an observation-order chart is displayed', async ({ page }) => {
  const desk = deskWith(['renko', 'renko', 'renko', 'renko'], false)
  await seed(page, desk)
  await page.goto('/')
  await expect(page.getByTestId('chart-kind').first()).toContainText('Renko')
  await page.getByTestId('open-strategy-tester').click()
  await expect(page.getByTestId('strategy-instrument')).toBeVisible()
  await page.getByTestId('strategy-preset').selectOption('ema-crossover')
  await page.getByTestId('strategy-interval').selectOption('1h')
  await page.getByTestId('strategy-load').click()
  await expect(page.getByTestId('strategy-bars')).toContainText(/bars/i, { timeout: 120000 })
  await page.getByTestId('strategy-run').click()
  await expect(page.getByTestId('strategy-results')).toBeVisible({ timeout: 150000 })
  await expect(page.getByTestId('strategy-results')).toContainText(/Net profit|Return/i)
  // The tester loads raw provider candles, independent of the pane's chart type.
  await expect(page.getByTestId('chart-kind').first()).toContainText('Renko')
})

test('papers a simulated order while Heikin Ashi is displayed', async ({ page }) => {
  const desk = deskWith(['heikinAshi', 'heikinAshi', 'heikinAshi', 'heikinAshi'], false)
  await seed(page, desk)
  await page.goto('/')
  await expect(page.getByTestId('chart-kind').first()).toContainText('Heikin Ashi')
  await page.getByTestId('open-paper-trading').click()
  await expect(page.getByTestId('paper-trading-panel')).toBeVisible()
  await expect(page.getByTestId('paper-trading-panel')).toContainText(/Paper|Simulated/i)
  await page.getByTestId('paper-order-buy').click()
  await page.getByTestId('paper-order-qty').fill('0.01')
  await page.getByTestId('paper-order-review').click()
  await page.getByTestId('paper-order-confirm').click()
  await expect(page.getByTestId('paper-order-status')).toContainText(/filled|resting|accepted/i)
  await page
    .getByTestId('paper-trading-panel')
    .getByRole('button', { name: /^Positions/ })
    .click()
  await expect(page.getByTestId('paper-positions')).toContainText(/Long|Buy/i)
  // Execution still reports raw prices, never the transformed display values.
  await expect(page.getByTestId('transformed-warning').first()).toContainText(
    'Raw prices used for execution',
  )
  await expect(page.getByTestId('chart-kind').first()).toContainText('Heikin Ashi')
})
