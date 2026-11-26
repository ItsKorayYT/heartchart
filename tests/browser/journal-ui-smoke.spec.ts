import { expect, test } from '@playwright/test'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function backup(entries: unknown[]) {
  return {
    format: 'heartchart-journal/1',
    entries,
    exportedAt: Date.now(),
  }
}

test('journal create edit export import delete smoke', async ({ page }) => {
  const pageErrors: string[] = []
  page.on('pageerror', (error) => pageErrors.push(String(error)))

  await page.goto('/')
  await page.waitForSelector('[data-testid=open-trading-journal]', { timeout: 60000 })
  await page.click('[data-testid=open-trading-journal]')
  await expect(page.locator('.dialog')).toBeVisible()

  const empty = page.locator('[data-testid=journal-empty]')
  const rows = page.locator('[data-testid=journal-trade-row]')
  await expect(empty.or(rows.first())).toBeVisible({ timeout: 15000 })

  if (await empty.isVisible()) {
    await page.click('[data-testid=journal-add-first]')
  } else {
    await page.click('[data-testid=journal-new]')
  }

  await page.fill('[aria-label=Instrument]', 'TEST/USD')
  await page.fill('[aria-label="Entry price"]', '100')
  await page.fill('[aria-label="Exit price"]', '110')
  await page.fill('[aria-label="Position size"]', '2')
  await page.fill('[aria-label=Strategy]', 'breakout')
  await page.fill('[aria-label="Add tag"]', 'smoke')
  await page.press('[aria-label="Add tag"]', 'Enter')
  await page.click('[aria-label="Rate 4 of 5"]')
  await expect(page.locator('[data-testid=journal-tags] .tag')).toHaveCount(1)
  await page.setInputFiles('[data-testid=journal-screenshot]', {
    name: 'shot.png',
    mimeType: 'image/png',
    buffer: png,
  })
  await expect(page.locator('.shot img')).toBeVisible({ timeout: 15000 })
  await expect(page.locator('[data-testid=journal-save]')).toBeEnabled()
  await page.click('[data-testid=journal-save]')

  await expect(rows).toHaveCount(1)
  await expect(rows.first()).toContainText('TEST/USD')
  await expect(rows.first()).toContainText('+20.00')
  await expect(rows.first()).toContainText('smoke')

  await page.click('[aria-label="View details for TEST/USD"]')
  await expect(page.locator('.detail-row img')).toBeVisible({ timeout: 15000 })

  // Edit changes the derived PnL.
  await page.click('[data-testid=journal-edit]')
  await page.fill('[aria-label="Exit price"]', '120')
  await page.click('[data-testid=journal-save]')
  await expect(rows.first()).toContainText('+40.00')

  // JSON + CSV export.
  const jsonDownload = page.waitForEvent('download')
  await page.click('[data-testid=journal-export-json]')
  const jsonFile = await jsonDownload
  expect(jsonFile.suggestedFilename()).toMatch(/heartchart-journal-\d{4}-\d{2}-\d{2}\.json/)
  const jsonPath = await jsonFile.path()
  const exported = JSON.parse(readFileSync(jsonPath, 'utf8'))
  expect(exported.format).toBe('heartchart-journal/1')
  expect(exported.entries).toHaveLength(1)
  expect(exported.entries[0].instrumentDisplay).toBe('TEST/USD')
  expect(exported.entries[0].screenshotKey).toBeTruthy()

  const csvDownload = page.waitForEvent('download')
  await page.click('[data-testid=journal-export-csv]')
  const csvFile = await csvDownload
  expect(csvFile.suggestedFilename()).toMatch(/heartchart-journal-\d{4}-\d{2}-\d{2}\.csv/)
  const csvText = readFileSync(await csvFile.path(), 'utf8')
  expect(csvText.split('\r\n')[0]).toContain('instrument')

  // Import JSON with one invalid row -> preview reports it and merges.
  const dir = mkdtempSync(join(tmpdir(), 'journal-'))
  const importPath = join(dir, 'journal.json')
  const now = Date.now()
  writeFileSync(
    importPath,
    JSON.stringify(
      backup([
        {
          id: 'imported-1',
          source: 'manual',
          marketKey: 'manual:imported-1',
          instrumentDisplay: 'IMPORT/USD',
          direction: 'short',
          entryTime: now - 7_200_000,
          exitTime: now - 3_600_000,
          entryPrice: 200,
          exitPrice: 190,
          qty: 1,
          notional: 200,
          leverage: 1,
          fees: 0,
          funding: 0,
          pnl: 10,
          pnlPct: 5,
          strategy: 'imported',
          tags: ['backup'],
          notes: '',
          createdAt: now,
          updatedAt: now,
        },
        { id: 'invalid-row' },
      ]),
    ),
  )
  await page.setInputFiles('[data-testid=journal-import]', importPath)
  await expect(page.locator('.preview')).toContainText('1 invalid row')
  await page.click('[data-testid=journal-import-confirm]')
  await expect(page.locator('.status')).toContainText('1 added')
  await page.click('button:has-text("Trades")')
  await expect(rows).toHaveCount(2)

  // Filters.
  await page.fill('[data-testid=journal-search]', 'TEST')
  await expect(rows).toHaveCount(1)
  await page.fill('[data-testid=journal-search]', 'nothing-matches-this')
  await expect(page.locator('.no-match')).toContainText('No trades match these filters')
  await page.click('.no-match button')
  await expect(rows).toHaveCount(2)

  // Analytics renders charts.
  await page.click('button:has-text("Analytics")')
  await expect(page.locator('[data-testid=journal-analytics]')).toBeVisible()
  await expect(page.locator('[data-testid=journal-analytics] svg').first()).toBeVisible()
  await expect(page.locator('[data-testid=journal-analytics] tbody tr').first()).toBeVisible()
  await page.click('button:has-text("Trades")')

  // Delete the imported row.
  await page
    .locator('[data-testid=journal-trade-row]', { hasText: 'IMPORT/USD' })
    .locator('[data-testid=journal-delete]')
    .click()
  await expect(page.locator('[data-testid=journal-delete-confirm]')).toBeVisible()
  await page.click('[data-testid=journal-delete-confirm]')
  await expect(rows).toHaveCount(1)

  // Reload: entry, rating and tags persist.
  await page.reload()
  await page.waitForSelector('[data-testid=open-trading-journal]', { timeout: 60000 })
  await page.click('[data-testid=open-trading-journal]')
  await expect(page.locator('[data-testid=journal-trade-row]')).toHaveCount(1)
  await expect(page.locator('[data-testid=journal-trade-row]').first()).toContainText('smoke')

  expect(pageErrors).toEqual([])
})
