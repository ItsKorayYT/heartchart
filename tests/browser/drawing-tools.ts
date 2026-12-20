import type { Page } from '@playwright/test'

export async function selectDrawingTool(page: Page, name: string) {
  await page.getByRole('button', { name: 'Browse drawing tools', exact: true }).click()
  await page.getByRole('dialog', { name: 'All drawing tools' })
    .getByRole('button', { name, exact: true }).click()
}
