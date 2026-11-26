import { expect, test } from '@playwright/test'
import type { WebSocketRoute } from '@playwright/test'

test('creates a price alert from the chart and manages persistent rules', async ({ page }) => {
  let feed: WebSocketRoute | undefined
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', (socket) => {
    feed = socket
    socket.connectToServer()
  })
  await page.goto('/')
  await expect(page.locator('.ohlc strong').first()).not.toHaveText('—')
  await page.locator('.chart-canvas').click({ button: 'right' })
  await page.getByRole('button', { name: 'Create price alert here' }).click()
  const manager = page.getByRole('dialog', { name: 'alerts' })
  const threshold = manager.getByRole('spinbutton', { name: /Threshold/ })
  await expect(threshold).not.toHaveValue('')
  await threshold.fill('1')
  await manager.getByLabel('Condition').selectOption('above')
  await manager.getByLabel('Alert name').fill('BTC checkpoint')
  await manager.getByLabel('Message').fill('Alert received')
  await manager.getByRole('button', { name: 'Create alert' }).click()
  await expect(manager.getByRole('button', { name: 'Alerts (1)', exact: true })).toBeVisible()
  await expect.poll(() => !!feed).toBe(true)
  const trade = JSON.stringify({ channel: 'trades', data: [
    { coin: 'BTC', side: 'B', px: '50000', sz: '0.1', time: Date.now(), tid: 900001 },
  ] })
  feed!.send(trade)
  feed!.send(trade)
  await expect(manager.getByRole('button', { name: 'Triggered history (1)', exact: true })).toBeVisible({ timeout: 22000 })
  await manager.getByRole('button', { name: 'Triggered history (1)', exact: true }).click()
  await expect(manager.getByRole('list', { name: 'Triggered alerts' })).toContainText('Alert received')
  await manager.getByRole('button', { name: 'Alerts (1)', exact: true }).click()
  await expect(manager.getByRole('switch', { name: 'Enable BTC checkpoint' })).not.toBeChecked()
  await manager.getByRole('button', { name: 'Duplicate BTC checkpoint' }).click()
  await expect(manager.getByLabel('Alert name')).toHaveValue('BTC checkpoint copy')
  await manager.getByRole('button', { name: 'Create alert' }).click()
  await manager.getByRole('button', { name: 'Edit BTC checkpoint copy' }).click()
  await expect(manager.getByRole('heading', { name: 'Edit alert' })).toBeVisible()
  await page.screenshot({ path: '.qa/expansion-alerts-desktop.png' })
  await page.reload()
  await page.getByRole('button', { name: 'Open alert manager' }).click()
  await expect(manager.getByRole('button', { name: 'Alerts (2)', exact: true })).toBeVisible()
  await manager.getByRole('button', { name: 'Delete BTC checkpoint copy' }).click()
  await expect(manager.getByRole('button', { name: 'Alerts (1)', exact: true })).toBeVisible()
})

test('opens the alert editor and triggered history on a phone', async ({ page }) => {
  await page.setViewportSize({ width: 390, height: 844 })
  await page.goto('/')
  await page.getByRole('button', { name: 'Alert manager', exact: true }).click()
  const manager = page.getByRole('dialog', { name: 'alerts' })
  await expect(manager.getByRole('form', { name: 'Alert editor' })).toBeVisible()
  await page.screenshot({ path: '.qa/expansion-alerts-mobile.png' })
  await manager.getByRole('button', { name: 'Triggered history (0)' }).click()
  await expect(manager.getByText('No alerts have fired.')).toBeVisible()
})
