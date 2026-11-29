import {
  emptyCapabilities,
  sourceValue,
  type ChartCapabilities,
  type ChartType,
  type ChartingSettings,
  type CustomRenderData,
  type KagiPoint,
  type KagiSegment,
  type PointFigureColumn,
  type TransformResult,
  type TransformedBar,
} from './types'
import type { Candle } from '../market'

const EPS = 1e-9

function validRows(input: Candle[]) {
  return input.filter(
    (bar) =>
      Number.isFinite(bar.timestamp) &&
      bar.timestamp > 0 &&
      Number.isFinite(bar.open) &&
      Number.isFinite(bar.high) &&
      Number.isFinite(bar.low) &&
      Number.isFinite(bar.close) &&
      bar.low > 0 &&
      bar.high >= Math.max(bar.open, bar.close) - EPS &&
      bar.low <= Math.min(bar.open, bar.close) + EPS,
  )
}

function baseBar(
  raw: Candle,
  sourceIndex: number,
  sequence: number,
  values: { open: number; high: number; low: number; close: number; volume?: number; trades?: number },
): TransformedBar {
  const high = Math.max(values.high, values.open, values.close)
  const low = Math.min(values.low, values.open, values.close)
  return {
    timestamp: raw.timestamp,
    open: values.open,
    high,
    low,
    close: values.close,
    volume: values.volume ?? raw.volume ?? 0,
    trades: values.trades ?? raw.trades ?? 0,
    sourceTimestamp: raw.timestamp,
    sourceIndex,
    subIndex: 0,
    sequence,
  }
}

/** True range series, index aligned with the input. First row uses high-low. */
export function trueRanges(candles: Candle[]) {
  const rows: number[] = []
  for (let i = 0; i < candles.length; i++) {
    const bar = candles[i]
    if (i === 0) rows.push(Math.max(0, bar.high - bar.low))
    else
      rows.push(
        Math.max(
          bar.high - bar.low,
          Math.abs(bar.high - candles[i - 1].close),
          Math.abs(bar.low - candles[i - 1].close),
        ),
      )
  }
  return rows
}

/**
 * Deterministic ATR used to size Renko bricks. The value is calculated from the
 * first `period` true ranges only and then frozen for the whole series. Later
 * bars can never change already-confirmed brick sizes.
 */
export function frozenAtr(candles: Candle[], period: number) {
  const ranges = trueRanges(candles)
  if (!ranges.length) return 0
  const span = Math.max(1, Math.min(Math.floor(period) || 14, ranges.length))
  let total = 0
  for (let i = 0; i < span; i++) total += ranges[i]
  return total / span
}

export function heikinAshi(input: Candle[], provisional = true): TransformResult {
  const rows = validRows(input)
  const use = provisional ? rows : rows.slice(0, -1)
  const bars: TransformedBar[] = []
  let previousOpen = 0
  let previousClose = 0
  for (let i = 0; i < use.length; i++) {
    const raw = use[i]
    const haClose = (raw.open + raw.high + raw.low + raw.close) / 4
    const haOpen = i === 0 ? (raw.open + raw.close) / 2 : (previousOpen + previousClose) / 2
    const bar: TransformedBar = {
      timestamp: raw.timestamp,
      open: haOpen,
      high: Math.max(raw.high, haOpen, haClose),
      low: Math.min(raw.low, haOpen, haClose),
      close: haClose,
      volume: raw.volume,
      trades: raw.trades,
      sourceTimestamp: raw.timestamp,
      sourceIndex: i,
      subIndex: 0,
      sequence: i,
      provisional: provisional && i === use.length - 1 && use.length === rows.length,
    }
    previousOpen = haOpen
    previousClose = haClose
    bars.push(bar)
  }
  return {
    type: 'heikinAshi',
    bars,
    capabilities: {
      ...emptyCapabilities('heikinAshi'),
      // Raw timestamps survive the transformation, but the last bar is live.
      provisional: provisional,
    },
    sourceCount: use.length,
    sourceFrom: use[0]?.timestamp,
    sourceTo: use.at(-1)?.timestamp,
    confirmed: !provisional || use.length === rows.length,
    provisional: provisional && use.length > 0,
    note: provisional ? undefined : 'Showing confirmed candles only.',
  }
}

function syntheticTimestamp(previous: number, source: number) {
  return Math.max(source, previous + 1)
}

function volumeShare(raw: Candle) {
  return { volume: raw.volume ?? 0, trades: raw.trades ?? 0 }
}

export type BrickSizeSource = { size: number; note?: string }

export function resolveRenkoBrickSize(rows: Candle[], settings: ChartingSettings['renko']): BrickSizeSource {
  if (!rows.length) return { size: 0 }
  const first = Math.max(EPS, sourceValue(rows[0], settings.source))
  if (settings.sizing === 'atr') {
    const atr = frozenAtr(rows, settings.atrPeriod)
    const size = atr * Math.max(EPS, settings.atrMultiplier)
    return {
      size: Number.isFinite(size) && size > 0 ? size : 0,
      note: `ATR(${settings.atrPeriod}) frozen at ${atr.toPrecision(6)} from the first ${Math.min(settings.atrPeriod, rows.length)} source bars.`,
    }
  }
  if (settings.sizing === 'percent') {
    const size = (first * Math.max(0, settings.percent)) / 100
    return {
      size: size > 0 ? size : 0,
      note: `Brick size frozen at ${settings.percent}% of the first source price.`,
    }
  }
  if (settings.brickSize > 0) return { size: settings.brickSize }
  // A zero fixed size would generate no bricks; use a documented fallback
  // instead of silently rendering a flat chart.
  return {
    size: Math.max(EPS, first * 0.001),
    note: 'No fixed brick size was set; using 0.1% of the first source price.',
  }
}

interface RawBrick {
  open: number
  close: number
  sourceIndex: number
  direction: 1 | -1
}

/**
 * Close-based Renko. Only the configured source price is used: intrabar highs
 * and lows never generate bricks, so no intrabar path is invented. Reversal is
 * explicit: a move of `reversalBricks * brickSize` beyond the last brick close
 * opens the new column with that many bricks.
 */
export function renko(input: Candle[], settings: ChartingSettings['renko'], includeProvisional = false) {
  const rows = validRows(input)
  const use = rows
  const cap = emptyCapabilities('renko')
  if (use.length < 2) return emptyResult('renko', cap, rows, 'Not enough confirmed source bars for Renko.', includeProvisional)
  const { size, note } = resolveRenkoBrickSize(use, settings)
  if (!(size > 0)) return emptyResult('renko', cap, rows, 'Renko brick size resolved to zero.', includeProvisional)
  const reversal = settings.reversalBricks === 1 ? 1 : 2
  const rawBricks: RawBrick[] = []
  let start = sourceValue(use[0], settings.source)
  let lastClose = start
  let direction: 0 | 1 | -1 = 0
  let provisional = false
  for (let index = 1; index < use.length; index++) {
    const bar = use[index]
    const price = sourceValue(bar, settings.source)
    if (!Number.isFinite(price)) continue
    let guard = 0
    while (guard++ < 100000) {
      if (direction >= 0) {
        if (price >= lastClose + size - EPS) {
          rawBricks.push({ open: lastClose, close: lastClose + size, sourceIndex: index, direction: 1 })
          lastClose += size
          direction = 1
          continue
        }
        if (
          direction === 1 &&
          price <= lastClose - reversal * size + EPS
        ) {
          direction = -1
          for (let step = 0; step < reversal; step++) {
            rawBricks.push({ open: lastClose, close: lastClose - size, sourceIndex: index, direction: -1 })
            lastClose -= size
          }
          continue
        }
        break
      }
      if (price <= lastClose - size + EPS) {
        rawBricks.push({ open: lastClose, close: lastClose - size, sourceIndex: index, direction: -1 })
        lastClose -= size
        direction = -1
        continue
      }
      if (direction === -1 && price >= lastClose + reversal * size - EPS) {
        direction = 1
        for (let step = 0; step < reversal; step++) {
          rawBricks.push({ open: lastClose, close: lastClose + size, sourceIndex: index, direction: 1 })
          lastClose += size
        }
        continue
      }
      break
    }
    if (includeProvisional && index === use.length - 1 && rawBricks.length) provisional = true
  }
  if (!rawBricks.length)
    return emptyResult('renko', cap, rows, 'No brick threshold was crossed in the loaded window.', includeProvisional)
  // Split each source bar's volume between the bricks it generated so total
  // source volume is conserved without inventing extra volume.
  const counts = new Map<number, number>()
  for (const brick of rawBricks) counts.set(brick.sourceIndex, (counts.get(brick.sourceIndex) ?? 0) + 1)
  const bars: TransformedBar[] = []
  let lastTs = 0
  for (let i = 0; i < rawBricks.length; i++) {
    const brick = rawBricks[i]
    const raw = use[brick.sourceIndex]
    const share = counts.get(brick.sourceIndex) ?? 1
    const { volume, trades } = volumeShare(raw)
    const timestamp = syntheticTimestamp(lastTs, raw.timestamp)
    lastTs = timestamp
    bars.push({
      timestamp,
      open: brick.open,
      high: Math.max(brick.open, brick.close),
      low: Math.min(brick.open, brick.close),
      close: brick.close,
      volume: volume / share,
      trades: trades / share,
      sourceTimestamp: raw.timestamp,
      sourceIndex: brick.sourceIndex,
      subIndex: i,
      sequence: i,
      provisional: provisional && i === rawBricks.length - 1,
    })
  }
  return finish('renko', bars, rows, includeProvisional, {
    note: [note, 'Close-based Renko: bricks form from the selected source price only; no intrabar path is assumed.'].filter(Boolean).join(' '),
  })
}

/**
 * Range bars from source observations. Without trade-level data the intrabar
 * path is unknown, so a bar closes at the observed source price and can exceed
 * the configured range across a gap. This approximation is surfaced in the UI
 * and the documentation.
 */
export function rangeBars(input: Candle[], settings: ChartingSettings['rangeBars'], includeProvisional = false) {
  const rows = validRows(input)
  const use = rows
  const cap = emptyCapabilities('rangeBars')
  if (use.length < 2) return emptyResult('rangeBars', cap, rows, 'Not enough confirmed source bars for range bars.', includeProvisional)
  const first = sourceValue(use[0], settings.source)
  const range = settings.range > 0 ? settings.range : Math.max(EPS, first * 0.001)
  const note =
    settings.range > 0
      ? 'Close-based range approximation: bars close at observed source prices; intrabar path is unknown.'
      : 'No range was set; using 0.1% of the first source price. Close-based approximation.'
  const bars: TransformedBar[] = []
  let open = first
  let high = first
  let low = first
  let startIndex = 0
  let volume = use[0].volume ?? 0
  let trades = use[0].trades ?? 0
  let exceeded = false
  for (let index = 1; index < use.length; index++) {
    const raw = use[index]
    const price = sourceValue(raw, settings.source)
    if (!Number.isFinite(price)) continue
    high = Math.max(high, price)
    low = Math.min(low, price)
    volume += raw.volume ?? 0
    trades += raw.trades ?? 0
    if (high - low < range - EPS) continue
    if (Math.abs(price - open) > range + EPS) exceeded = true
    const timestamp = syntheticTimestamp(bars.at(-1)?.timestamp ?? 0, raw.timestamp)
    bars.push({
      timestamp,
      open,
      high,
      low,
      close: price,
      volume,
      trades,
      sourceTimestamp: raw.timestamp,
      sourceIndex: index,
      subIndex: 0,
      sequence: bars.length,
      provisional: includeProvisional && index === use.length - 1,
    })
    open = price
    high = price
    low = price
    startIndex = index
    volume = 0
    trades = 0
  }
  // Preserve the still-forming bar when asked, clearly marked provisional.
  if (includeProvisional && !bars.length && use.length > 1) {
    const raw = use.at(-1)!
    bars.push({
      timestamp: raw.timestamp,
      open,
      high,
      low,
      close: sourceValue(raw, settings.source),
      volume,
      trades,
      sourceTimestamp: raw.timestamp,
      sourceIndex: use.length - 1,
      subIndex: 0,
      sequence: 0,
      provisional: true,
    })
  }
  if (!bars.length)
    return emptyResult('rangeBars', cap, rows, 'The configured range was not reached in the loaded window.', includeProvisional)
  void startIndex
  return finish('rangeBars', bars, rows, includeProvisional, {
    note: exceeded
      ? note + ' At least one observed gap exceeded the configured range.'
      : note,
  })
}

/**
 * Kagi reversal threshold. Percentage reversals are relative to the current
 * extreme, which is the only price the historical series has established.
 */
export function kagi(input: Candle[], settings: ChartingSettings['kagi'], includeProvisional = false) {
  const rows = validRows(input)
  const use = rows
  const cap = emptyCapabilities('kagi')
  if (use.length < 2) return emptyResult('kagi', cap, rows, 'Not enough confirmed source bars for Kagi.', includeProvisional)
  const points: KagiPoint[] = []
  let lastTs = 0
  const at = (raw: Candle) => {
    lastTs = syntheticTimestamp(lastTs, raw.timestamp)
    return lastTs
  }
  let firstValue = sourceValue(use[0], settings.source)
  if (!Number.isFinite(firstValue)) return emptyResult('kagi', cap, rows, 'Kagi source price is invalid.', includeProvisional)
  points.push({ time: at(use[0]), value: firstValue, direction: 'up' })
  let direction: 'up' | 'down' = 'up'
  let extreme = firstValue
  const thresholdAt = (price: number) =>
    settings.reversalMode === 'percent'
      ? (Math.abs(price) * Math.max(0, settings.reversal)) / 100
      : Math.max(0, settings.reversal)
  for (let index = 1; index < use.length; index++) {
    const raw = use[index]
    const price = sourceValue(raw, settings.source)
    if (!Number.isFinite(price)) continue
    const threshold = thresholdAt(extreme)
    if (!(threshold > 0)) continue
    if (direction === 'up') {
      if (price > extreme) {
        extreme = price
        const last = points.at(-1)!
        last.value = price
        last.time = at(raw)
      } else if (price <= extreme - threshold) {
        direction = 'down'
        extreme = price
        points.push({ time: at(raw), value: price, direction })
      }
    } else if (price < extreme) {
      extreme = price
      const last = points.at(-1)!
      last.value = price
      last.time = at(raw)
    } else if (price >= extreme + threshold) {
      direction = 'up'
      extreme = price
      points.push({ time: at(raw), value: price, direction })
    }
  }
  if (points.length < 2)
    return emptyResult('kagi', cap, rows, 'No Kagi reversal was observed in the loaded window.', includeProvisional)
  const segments: KagiSegment[] = []
  for (let i = 1; i < points.length; i++) {
    const from = points[i - 1]
    const to = points[i]
    const rising = to.value >= from.value
    segments.push({
      fromTime: from.time,
      toTime: to.time,
      fromValue: from.value,
      toValue: to.value,
      direction: rising ? 'up' : 'down',
      thick: rising,
    })
  }
  const bars: TransformedBar[] = points.map((point, index) => {
    const prior = points[Math.max(0, index - 1)].value
    return {
      timestamp: point.time,
      open: prior,
      high: Math.max(prior, point.value),
      low: Math.min(prior, point.value),
      close: point.value,
      volume: 0,
      trades: 0,
      sourceTimestamp: point.time,
      sourceIndex: Math.min(use.length - 1, index),
      subIndex: 0,
      sequence: index,
      provisional: includeProvisional && index === points.length - 1,
    }
  })
  return finish('kagi', bars, rows, includeProvisional, {
    render: { kind: 'kagi', points, segments },
    note: `Kagi reversal ${settings.reversal}${settings.reversalMode === 'percent' ? '% of the current extreme' : ' price units'}; source ${settings.source}. Thick lines rise, thin lines fall.`,
  })
}

/**
 * Point & Figure on a close-derived box grid. No intrabar path is assumed.
 * Columns alternate X/O and reverse after `reversal` boxes.
 */
export function pointFigure(input: Candle[], settings: ChartingSettings['pointFigure'], includeProvisional = false) {
  const rows = validRows(input)
  const use = rows
  const cap = emptyCapabilities('pointFigure')
  if (use.length < 2) return emptyResult('pointFigure', cap, rows, 'Not enough confirmed source bars for Point & Figure.', includeProvisional)
  const first = sourceValue(use[0], settings.source)
  const boxSize =
    settings.boxMode === 'percent'
      ? (Math.max(EPS, first) * Math.max(0, settings.boxPercent)) / 100
      : settings.boxSize
  const reversal = Math.max(1, Math.floor(settings.reversal) || 3)
  if (!(boxSize > 0)) return emptyResult('pointFigure', cap, rows, 'Box size resolved to zero.', includeProvisional)
  const levelOf = (price: number) => Math.floor(price / boxSize + EPS)
  const columns: PointFigureColumn[] = []
  let direction: 'X' | 'O' | undefined
  let highLevel = 0
  let lowLevel = 0
  let startTime = 0
  let endTime = 0
  let volume = 0
  let trades = 0
  let startLevel = 0
  const pushLevels = (from: number, to: number) => {
    const levels: number[] = []
    const step = to >= from ? 1 : -1
    for (let level = from; step > 0 ? level <= to : level >= to; level += step) levels.push(level)
    return levels
  }
  for (let index = 0; index < use.length; index++) {
    const raw = use[index]
    const price = sourceValue(raw, settings.source)
    if (!Number.isFinite(price)) continue
    const level = levelOf(price)
    volume += raw.volume ?? 0
    trades += raw.trades ?? 0
    if (!direction) {
      // Wait for at least one full box before starting the first column.
      if (level === levelOf(first)) continue
      if (level > levelOf(first)) {
        direction = 'X'
        // The first filled box is one level above the starting price; the
        // anchor box itself is not part of the column.
        lowLevel = levelOf(first) + 1
        highLevel = level
        startLevel = lowLevel
        startTime = raw.timestamp
        endTime = raw.timestamp
      } else {
        direction = 'O'
        highLevel = levelOf(first) - 1
        lowLevel = level
        startLevel = highLevel
        startTime = raw.timestamp
        endTime = raw.timestamp
      }
      continue
    }
    if (direction === 'X') {
      if (level > highLevel) {
        highLevel = level
        endTime = raw.timestamp
        continue
      }
      if (level <= highLevel - reversal) {
        columns.push({
          startTime,
          endTime,
          direction: 'X',
          boxes: pushLevels(lowLevel, highLevel),
          low: lowLevel * boxSize,
          high: highLevel * boxSize,
          volume,
          trades,
        } as PointFigureColumn & { volume: number; trades: number })
        direction = 'O'
        lowLevel = level
        highLevel = highLevel - 1
        startLevel = highLevel
        startTime = raw.timestamp
        endTime = raw.timestamp
        volume = 0
        trades = 0
      }
    } else {
      if (level < lowLevel) {
        lowLevel = level
        endTime = raw.timestamp
        continue
      }
      if (level >= lowLevel + reversal) {
        columns.push({
          startTime,
          endTime,
          direction: 'O',
          boxes: pushLevels(lowLevel, highLevel),
          low: lowLevel * boxSize,
          high: highLevel * boxSize,
          volume,
          trades,
        } as PointFigureColumn & { volume: number; trades: number })
        direction = 'X'
        highLevel = level
        lowLevel = lowLevel + 1
        startLevel = lowLevel
        startTime = raw.timestamp
        endTime = raw.timestamp
        volume = 0
        trades = 0
      }
    }
  }
  if (direction) {
    columns.push({
      startTime,
      endTime,
      direction,
      boxes: pushLevels(lowLevel, highLevel),
      low: lowLevel * boxSize,
      high: highLevel * boxSize,
      volume,
      trades,
    } as PointFigureColumn & { volume: number; trades: number })
  }
  void startLevel
  if (!columns.length)
    return emptyResult('pointFigure', cap, rows, 'No box threshold was crossed in the loaded window.', includeProvisional)
  const bars: TransformedBar[] = []
  let nextTimestamp = 0
  for (const [index, column] of columns.entries()) {
    const rawIndex = use.findIndex((bar) => bar.timestamp >= column.startTime)
    nextTimestamp = syntheticTimestamp(nextTimestamp, column.endTime)
    bars.push({
      timestamp: nextTimestamp,
      open: column.direction === 'X' ? column.low : column.high,
      high: column.high,
      low: column.low,
      close: column.direction === 'X' ? column.high : column.low,
      volume: (column as PointFigureColumn & { volume?: number }).volume ?? 0,
      trades: (column as PointFigureColumn & { trades?: number }).trades ?? 0,
      sourceTimestamp: column.endTime,
      sourceIndex: Math.max(0, rawIndex),
      subIndex: 0,
      sequence: index,
      provisional: includeProvisional && index === columns.length - 1,
    })
  }
  return finish('pointFigure', bars, rows, includeProvisional, {
    render: { kind: 'pointFigure', columns, boxSize, reversal },
    note: `Close-based Point & Figure: ${settings.boxMode === 'percent' ? settings.boxPercent + '%' : settings.boxSize} box, ${reversal}-box reversal.`,
  })
}

function finish(
  type: ChartType,
  bars: TransformedBar[],
  rows: Candle[],
  includeProvisional: boolean,
  extra: { note?: string; render?: CustomRenderData },
): TransformResult {
  const lastSource = rows.at(-1)?.timestamp
  return {
    type,
    bars,
    capabilities: { ...emptyCapabilities(type), provisional: includeProvisional },
    sourceCount: rows.length,
    sourceFrom: rows[0]?.timestamp,
    sourceTo: lastSource,
    confirmed: !includeProvisional,
    provisional: includeProvisional && bars.some((bar) => bar.provisional),
    render: extra.render,
    note: extra.note,
    xLabels: emptyCapabilities(type).timeAxis
      ? undefined
      : new Map(bars.map((bar) => [bar.timestamp, '#' + (bar.sequence + 1)])),
  }
}

function emptyResult(
  type: ChartType,
  capabilities: ChartCapabilities,
  rows: Candle[],
  note: string,
  includeProvisional: boolean,
): TransformResult {
  return {
    type,
    bars: [],
    capabilities: { ...capabilities, provisional: includeProvisional },
    sourceCount: rows.length,
    sourceFrom: rows[0]?.timestamp,
    sourceTo: rows.at(-1)?.timestamp,
    confirmed: !includeProvisional,
    provisional: false,
    note,
  }
}

function passthrough(type: ChartType, rows: Candle[]): TransformResult {
  return {
    type,
    bars: rows.map((bar, index) => ({
      ...bar,
      sourceTimestamp: bar.timestamp,
      sourceIndex: index,
      subIndex: 0,
      sequence: index,
    })),
    capabilities: emptyCapabilities(type),
    sourceCount: rows.length,
    sourceFrom: rows[0]?.timestamp,
    sourceTo: rows.at(-1)?.timestamp,
    confirmed: true,
    provisional: false,
  }
}

/**
 * Single entry point used by the feed. The result always contains the raw
 * source coverage so callers can keep execution prices separate.
 */
export function transformCandles(
  input: Candle[],
  settings: Pick<ChartingSettings, 'type' | 'heikinAshi' | 'renko' | 'rangeBars' | 'kagi' | 'pointFigure'>,
  options: { includeProvisional?: boolean } = {},
): TransformResult {
  const rows = validRows(input)
  if (!rows.length)
    return {
      type: settings.type,
      bars: [],
      capabilities: emptyCapabilities(settings.type),
      sourceCount: 0,
      confirmed: true,
      provisional: false,
    }
  const provisional = options.includeProvisional === true
  // Synthetic representations are confirmed-only: a still-forming source candle
  // must not create (and later retract) historical bricks/bars. Heikin Ashi is
  // timestamps-preserving and can safely show its live provisional bar.
  const confirmed = provisional ? rows : rows.slice(0, -1)
  switch (settings.type) {
    case 'heikinAshi':
      return heikinAshi(rows, settings.heikinAshi.provisional)
    case 'renko':
      return renko(confirmed, settings.renko, provisional)
    case 'rangeBars':
      return rangeBars(confirmed, settings.rangeBars, provisional)
    case 'kagi':
      return kagi(confirmed, settings.kagi, provisional)
    case 'pointFigure':
      return pointFigure(confirmed, settings.pointFigure, provisional)
    default:
      return passthrough(settings.type, rows)
  }
}

/** Stable key for deciding when the feed must rebuild its representation. */
export function chartingKey(settings: ChartingSettings) {
  switch (settings.type) {
    case 'heikinAshi': return JSON.stringify([settings.type, settings.heikinAshi])
    case 'renko': return JSON.stringify([settings.type, settings.renko])
    case 'rangeBars': return JSON.stringify([settings.type, settings.rangeBars])
    case 'kagi': return JSON.stringify([settings.type, settings.kagi])
    case 'pointFigure': return JSON.stringify([settings.type, settings.pointFigure])
    default: return 'raw'
  }
}

