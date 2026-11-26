import { initialDesk, changeLayout, globalDefaults } from '../../src/lib/desk'
import { fixtureOptions } from './sample-market-fixture'
import { advancedCatalogue } from '../../src/lib/advanced-studies'

export function advanceDefinitions() {
  const options = { ...globalDefaults, ...fixtureOptions, defaultExchange: fixtureOptions.defaultExchange as typeof globalDefaults.defaultExchange }
  const desk = changeLayout(initialDesk(options), 'grid', options)
  const names = ['RIBBON', 'LINREG', 'CPR', 'VWAP', 'SWING', 'FVG', 'AROONOSC', 'ZSCORE']
  for (const pane of desk.panes)
    pane.studies = advancedCatalogue.filter((study) => names.includes(study.name)).map(({ name, params, color }) => ({
      name, color, id: crypto.randomUUID(), params,
    }))
  return desk
}
