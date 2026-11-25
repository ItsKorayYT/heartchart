import { expect, it } from 'vitest'
import { joinSynthetic, syntheticCandle, type SyntheticDefinition } from '../../src/lib/synthetics'
import { validateDesk, initialDesk, globalDefaults } from '../../src/lib/desk'
import type { Candle } from '../../src/lib/market'

const definition: SyntheticDefinition = {
  key: 'synthetic:00000000-0000-4000-8000-000000000000', a: 'binance:spot:BTCUSDT',
  b: 'hyperliquid:perp:ETH', name: '', operation: 'ratio',
}
const candle = (timestamp: number, close: number): Candle =>
  ({ timestamp, close, open: close, high: close + 10, low: 1, volume: 55, trades: 5 })

it('intersects timestamps and emits only closes for arithmetic and ratio instruments', () => {
  const a = candle(60000, 12), b = candle(60000, 3)
  expect(joinSynthetic(definition, '1m', [a, candle(120000, 14)], [b])).toEqual([
    { timestamp: 60000, close: 4, open: 4, high: 4, low: 4, volume: 0, trades: 10 },
  ])
  expect(syntheticCandle({ ...definition, operation: 'subtract' }, '1m', b, a)?.close).toBe(-9)
  expect(syntheticCandle({ ...definition, operation: 'add' }, '1m', b, a)?.close).toBe(15)
  expect(syntheticCandle({ ...definition, operation: 'multiply' }, '1m', b, a)?.close).toBe(36)
  expect(syntheticCandle({ ...definition, operation: 'spread' }, '1m', b, a)?.close).toBe(-75)
  expect(syntheticCandle(definition, '1m', a, candle(60000, 0))).toBeUndefined()
})

it('retains the same normalization anchor and rejects earlier candles', () => {
  const relative = { ...definition, operation: 'relative' as const, anchor: { through: 180000, ratio: 2 } }
  expect(syntheticCandle(relative, '1m', candle(60000, 12), candle(60000, 3))).toBeUndefined()
  expect(syntheticCandle(relative, '1m', candle(120000, 12), candle(120000, 3))?.close).toBe(100)
  const desk = initialDesk({ ...globalDefaults, market: definition.key })
  expect(validateDesk(desk).panes[0].market).toBe(definition.key)
})
