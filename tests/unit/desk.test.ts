import { it, expect } from 'vitest'
import {
  defaultAppearance,
  parseAppearance,
  defaults,
} from '../../src/lib/studies'
import {
  changeLayout,
  validateDesk,
  globalDefaults,
  type Desk,
} from '../../src/lib/desk'
it('gives each pane independent preferences and restores hidden slots', () => {
  const d: Desk = {
    active: 0,
    layout: 'single',
    linkMarket: false,
    linkTime: false,
    linkCross: false,
    linkRange: false,
    panes: [
      {
        id: 'main',
        symbol: 'BTC',
        interval: '1h',
        studies: defaults,
        appearance: defaultAppearance,
      },
    ],
  }
  const four = changeLayout(d, 'grid', globalDefaults)
  four.panes[1].studies[0].params[0] = 65
  expect(four.panes[0].studies[0].params[0]).toBe(20)
  expect(new Set(four.panes.map((p) => p.id)).size).toBe(4)
  expect(
    changeLayout(
      changeLayout(four, 'single', globalDefaults),
      'grid',
      globalDefaults,
    ).panes,
  ).toEqual(four.panes)
  expect(() => validateDesk({ ...d, active: 2 })).toThrow()
})
it('validates imported numeric and timezone settings', () => {
  expect(() => parseAppearance({ precision: -5 })).toThrow()
  expect(() => parseAppearance({ zone: 'wrong/zone' })).toThrow()
})
