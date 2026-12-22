import { test, expect, type Page } from '@playwright/test'
import { fixtureHistory } from './advanced-indicator-fixtures'

const day = 86_400_000

async function load(page: Page, mode: 'online' | 'offline' | 'limited' = 'online') {
  await fixtureHistory(page)
  await page.routeWebSocket('wss://api.hyperliquid.xyz/ws', () => {})
  await page.clock.install()
  await page.addInitScript(mode => {
    const mock = {
      online: mode !== 'offline', limited: mode === 'limited', checks: 0, downloads: 0, installs: 0,
      finish: (_success: boolean) => {},
    }
    const callbacks: ((event: unknown) => void)[] = []
    Object.defineProperty(navigator, 'onLine', { get: () => mock.online })
    Object.assign(window, {
      mock, isTauri: true,
      __TAURI_INTERNALS__: {
        transformCallback: (callback: (event: unknown) => void) => callbacks.push(callback) - 1,
        unregisterCallback: () => {},
        async invoke(command: string, args: { cached: boolean; progress: { id: number } }) {
          if (command === 'updates_enabled') return 'windows-x86_64'
          if (command === 'check_update') {
            if (args.cached) return null
            mock.checks++
            if (mock.limited) throw 'rate:3600'
            return { version: '2.1.5', notes: 'Signed notes <strong>text</strong>', bytes: 1048576, ready: false }
          }
          if (command === 'download_update') {
            mock.downloads++
            if (mock.limited) throw 'rate:600'
            callbacks[args.progress.id]({ index: 0, message: 524288 })
            return new Promise<void>((resolve, reject) => {
              mock.finish = success => success ? resolve() : reject('Download interrupted or offline.')
            })
          }
          if (command === 'install_update') { mock.installs++; return 'installed' }
          if (command === 'fetch_public_market_data') throw 'offline'
          return null
        },
      },
    })
  }, mode)
  await page.goto('/')
  await page.getByRole('button', { name: 'Workspace settings' }).click()
  await page.locator('.category-nav').getByText('Updates', { exact: true }).click()
  await expect(page.getByText('Check for updates', { exact: true })).toBeVisible()
}

declare global {
  interface Window {
    mock: { checks: number; downloads: number; installs: number; limited: boolean; online: boolean; finish(ok: boolean): void }
  }
}

test('daily checks, explicit opt-in, interrupted download and restart choices', async ({ page }) => {
  await load(page)
  const auto = page.getByRole('switch', { name: 'Download updates automatically' })
  await expect(auto).not.toBeChecked()
  await expect(page.getByText('Signed notes <strong>text</strong>')).toBeVisible()
  expect(await page.evaluate(() => [window.mock.checks, window.mock.downloads])).toEqual([1, 0])
  await page.clock.fastForward(day - 60_000)
  expect(await page.evaluate(() => window.mock.checks)).toBe(1)
  await page.clock.fastForward(61_000)
  await expect.poll(() => page.evaluate(() => window.mock.checks)).toBe(2)
  await auto.check()
  await expect(page.getByRole('progressbar')).toHaveAttribute('value', '524288')
  await page.evaluate(() => window.mock.finish(false))
  await expect(page.getByText('Download interrupted or offline.')).toBeVisible()
  await page.getByText('Download update', { exact: true }).click()
  await page.evaluate(() => window.mock.finish(true))
  await expect(page.getByText('Install and restart')).toBeVisible()
  await expect(page.getByText('Install without restarting')).toBeVisible()
  expect(await page.evaluate(() => window.mock.installs)).toBe(0)
})

test('offline startup stays interactive and reconnect checks once', async ({ page }) => {
  await load(page, 'offline')
  await page.getByText('Check for updates', { exact: true }).click()
  await expect(page.getByText(/Offline. Saved updates/)).toBeVisible()
  expect(await page.evaluate(() => window.mock.checks)).toBe(0)
  await page.evaluate(() => { window.mock.online = true; window.dispatchEvent(new Event('online')) })
  await expect.poll(() => page.evaluate(() => window.mock.checks)).toBe(1)
})

test('download rate limits also gate manual checks until retry time', async ({ page }) => {
  await load(page)
  await page.evaluate(() => { window.mock.limited = true })
  const download = page.getByText('Download update', { exact: true })
  await download.click()
  await expect(page.getByText(/GitHub is limiting/)).toBeVisible()
  await download.click()
  await page.getByText('Check for updates', { exact: true }).click()
  expect(await page.evaluate(() => [window.mock.checks, window.mock.downloads])).toEqual([1, 1])
  await page.evaluate(() => { window.mock.limited = false })
  await page.clock.fastForward(600_001)
  await download.click()
  await expect(page.getByRole('progressbar')).toBeVisible()
  await page.evaluate(() => window.mock.finish(true))
  await expect(page.getByText('Install and restart')).toBeVisible()
})

test('rate limit survives manual retry, skipping suppresses automatic downloads', async ({ page }) => {
  await load(page, 'limited')
  await expect(page.getByText(/GitHub is limiting/)).toBeVisible()
  await page.getByText('Check for updates', { exact: true }).click()
  expect(await page.evaluate(() => window.mock.checks)).toBe(1)
  await page.evaluate(() => { window.mock.limited = false })
  await page.clock.fastForward(3600_001)
  await page.getByText('Skip version').click()
  await page.getByRole('switch', { name: 'Download updates automatically' }).check()
  await page.clock.fastForward(day + 1000)
  expect(await page.evaluate(() => [window.mock.checks, window.mock.downloads])).toEqual([3, 0])
})
