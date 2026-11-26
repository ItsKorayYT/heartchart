import { writeFile } from 'node:fs/promises'
import { expect, test } from '@playwright/test'
import { fixtureHistory } from './advanced-indicator-fixtures'

test.beforeEach(async ({ page }) => fixtureHistory(page))

test('inspects confirmed cross-instrument series and clicks source diagnostics', async ({ page }) => {
  await page.addInitScript(() => {
    const measured: { roundTripMs: number; executionMs: number; compilationMs: number; transportAndSchedulingMs: number }[] = []
    Object.defineProperty(window, 'scriptWorkerMeasurements', { value: measured })
    const post = Worker.prototype.postMessage
    Worker.prototype.postMessage = function (message: any, ...rest: unknown[]) {
      if (message?.context?.debug && Array.isArray(message.jobs)) {
        const started = performance.now()
        this.addEventListener('message', (event) => {
          const inspection = event.data?.[0]?.result?.debug
          if (!inspection) return
          const roundTripMs = performance.now() - started
          const executionMs = inspection.executionMs, compilationMs = inspection.compilationMs ?? 0
          measured.push({ roundTripMs, executionMs, compilationMs, transportAndSchedulingMs: Math.max(0, roundTripMs - executionMs - compilationMs) })
        }, { once: true })
      }
      Reflect.apply(post, this, [message, ...rest])
    }
  })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'Heartchart Script', exact: true }).click()
  const studio = page.getByRole('dialog', { name: 'scripts' })
  const code = studio.getByLabel('Heartchart Script source')
  await code.fill(
    'indicator("ETH vs BTC")\neth = request.security("hyperliquid:perp:ETH", "1h", close)\nratio = eth / close\nplot(ratio)\ndebug.log("ratio", ratio)',
  )
  await studio.getByRole('button', { name: 'Inspect', exact: true }).click()
  const panel = studio.getByRole('region', { name: 'Script inspector' })
  await panel.getByRole('button', { name: 'Run inspector' }).click()
  await expect(studio.getByRole('status')).toHaveText('Inspection complete')
  await expect(panel.getByText(/hyperliquid:perp:ETH.*[1-9]\d* available candles/)).toBeVisible()
  await expect(panel.getByText('Runtime console')).toBeVisible()
  await panel.getByRole('button', { name: 'Run inspector' }).click()
  await expect(studio.getByRole('status')).toHaveText('Inspection complete')
  const measurements = await page.evaluate(() => Reflect.get(window, 'scriptWorkerMeasurements'))
  expect(measurements).toHaveLength(2)
  await writeFile('.qa/heartchart-expansion-worker.json', JSON.stringify(measurements, null, 2))
  await page.screenshot({ path: '.qa/heartchart-expansion-desktop.png' })
  await code.fill('indicator("Invalid")\nplot(window)')
  await panel.getByRole('button', { name: 'Run inspector' }).click()
  await studio.getByRole('button', { name: 'Go to source diagnostic' }).click()
  await expect(code).toBeFocused()
})

test('optimizes script inputs, renders a heatmap and saves an unseen walk-forward run on mobile', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.getByRole('button', { name: 'Heartchart Script', exact: true }).click()
  const studio = page.getByRole('dialog', { name: 'scripts' })
  await studio
    .getByLabel('Heartchart Script source')
    .fill(
      'strategy("Research cycle", size=0.01, size_mode="fixedQty")\nn = input.int(4, "Period", min=2, max=12)\nactive = input.bool(true, "Enabled")\nif active and bar_index % n == 0\n    strategy.entry("one", direction.long)\nif bar_index % n == 1\n    strategy.close("one")\nplot(close)',
    )
  await studio.getByRole('button', { name: 'Apply to chart' }).click()
  await expect(studio.getByRole('status')).toContainText('Applied Research cycle')
  await studio.getByRole('button', { name: 'On chart (1)' }).click()
  await studio.getByRole('button', { name: 'Open strategy tester' }).click()
  await page.getByTestId('strategy-interval').selectOption('1h')
  await page.getByTestId('strategy-range').selectOption('custom')
  const date = (offset: number) => new Date(Date.now() + offset * 86400000).toISOString().slice(0, 10)
  await page.getByTestId('strategy-custom-from').fill(date(-8))
  await page.getByTestId('strategy-custom-to').fill(date(-1))
  await page.getByTestId('strategy-load').click()
  await expect(page.getByTestId('strategy-bars')).toBeVisible()
  await page.getByTestId('strategy-tab-research').click()
  const research = page.getByRole('region', { name: 'Strategy research' })
  await research.getByRole('combobox', { name: 'Parameter', exact: true }).selectOption({ label: 'Period' }, { timeout: 10000 })
  await research.getByRole('button', { name: 'Add parameter' }).click()
  await research.getByLabel('Candidates for Period').fill('4, 6')
  await research.getByRole('combobox', { name: 'Parameter', exact: true }).selectOption({ label: 'Enabled' }, { timeout: 10000 })
  await research.getByRole('button', { name: 'Add parameter' }).click()
  await research.getByRole('button', { name: 'Run optimization' }).click()
  await expect(research.getByRole('table', { name: 'Two-parameter sensitivity heatmap' })).toBeVisible()
  await expect(
    research.getByRole('table', { name: 'Optimization trials' }).locator('tbody tr'),
  ).toHaveCount(2)
  await research.getByRole('button', { name: 'Apply parameters' }).first().click()
  await expect(research.getByRole('status')).toHaveText('Parameters applied to the current tester.')
  await research.getByLabel('Walk-forward testing').check()
  await research.getByLabel('Training candles').fill('40')
  await research.getByLabel('Testing candles').fill('30')
  await research.getByRole('button', { name: 'Run walk-forward' }).click()
  await expect(
    research.getByRole('table', { name: 'Walk-forward windows' }).locator('tbody tr').first(),
  ).toBeVisible()
  await research.getByText('Parameter stability', { exact: true }).click()
  await expect(research.getByRole('table', { name: 'Walk-forward parameter selections' })).toBeVisible()
  await research.getByRole('button', { name: 'Save research result' }).click()
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          JSON.parse(localStorage.getItem('heartchart.v1.strategyResearch') || '[]')[0]?.identity?.digest
            ?.length,
      ),
    )
    .toBe(64)
  expect(await research.evaluate((panel) => panel.scrollWidth <= panel.clientWidth)).toBe(true)
  await research.getByRole('heading', { name: 'Out-of-sample results' }).scrollIntoViewIfNeeded()
  await page.screenshot({ path: '.qa/heartchart-expansion-mobile.png' })
})
