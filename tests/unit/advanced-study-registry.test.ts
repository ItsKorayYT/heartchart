import { expect, it } from 'vitest'
import { catalogue, studyUnavailable } from '../../src/lib/studies'

it('registers each study once and gates it by available market and replay data', () => {
  expect(new Set(catalogue.map(({ name }) => name)).size).toBe(catalogue.length)
  expect(studyUnavailable('CVD', true, false, true)).toMatch(/traded volume/)
  expect(studyUnavailable('FVG', true, false, false)).toMatch(/candle highs and lows/)
  expect(studyUnavailable('CVD', false, true, false)).toMatch(/historical/)
  expect(studyUnavailable('CVD', false, true, true)).toBeUndefined()
  expect(studyUnavailable('ZSCORE', true, true, false)).toBeUndefined()
})
