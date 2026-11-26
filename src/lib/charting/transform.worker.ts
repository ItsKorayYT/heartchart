/// <reference lib="webworker" />
import type { Candle } from '../market'
import type { ChartingSettings, TransformResult } from './types'
import { transformCandles } from './transforms'

export type TransformRequest = {
  rows: Candle[]
  settings: Pick<
    ChartingSettings,
    'type' | 'heikinAshi' | 'renko' | 'rangeBars' | 'kagi' | 'pointFigure'
  >
}

self.onmessage = (event: MessageEvent<TransformRequest>) => {
  const { rows, settings } = event.data
  const result = transformCandles(rows, settings)
  postMessage(result)
}
