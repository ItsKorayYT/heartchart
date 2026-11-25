import { quantitativeStudies } from './advanced-math'
import { orderFlowStudies } from './order-flow-studies'
import { sessionStudies, sessionZone } from './session-studies'
import { structureStudies } from './structure-studies'
import { candleEnd } from './replay'
import { rollingAverage } from './technical-studies'
import { sources, type AdvancedContext, type AdvancedOptions, type AdvancedResult, type StudyBar } from './advanced-study-types'

export const advancedStudies = { ...quantitativeStudies, ...sessionStudies, ...structureStudies, ...orderFlowStudies }
const accents = ['#ad9ded', '#79bdc8', '#d9b080', '#93c9a9', '#aa9cd8']
export const advancedCatalogue = Object.entries(advancedStudies).map(([name, definition], index) => ({
  name, label: definition.label, params: definition.fields.map((field) => field.value),
  overlay: !!definition.overlay, color: accents[index % accents.length],
}))

export function validAdvancedParams(name: string, values: number[]) {
  const definition = advancedStudies[name]
  return !!definition && values.length === definition.fields.length && values.every((value, i) => {
    const field = definition.fields[i]
    return Number.isFinite(value) && value >= (field.min ?? 1) && value <= (field.max ?? Number.MAX_SAFE_INTEGER) &&
      (field.decimal || Number.isSafeInteger(value))
  })
}
export function advancedParams(name: string, values: number[]) {
  if (name === 'VWAP' && !values.length) return [0, 0, 0]
  return validAdvancedParams(name, values) ? values : advancedStudies[name].fields.map((field) => field.value)
}
export function advancedOptions(input?: AdvancedOptions): AdvancedOptions {
  if (!input) return {}
  return {
    source: input.source && sources.includes(input.source) ? input.source : undefined,
    average: input.average && ['sma', 'ema', 'wma', 'rma'].includes(input.average) ? input.average : undefined,
    zone: input.zone && input.zone !== 'UTC' ? sessionZone(input.zone) ?? 'UTC' : 'UTC',
    sessionStart: Number.isInteger(input.sessionStart) && input.sessionStart! >= 0 && input.sessionStart! < 1440 ? input.sessionStart : 0,
    pivotPeriod: input.pivotPeriod && ['day', 'week', 'month'].includes(input.pivotPeriod) ? input.pivotPeriod : 'day',
    mitigation: input.mitigation && ['touch', 'close', 'fill'].includes(input.mitigation) ? input.mitigation : 'fill',
    history: Number.isSafeInteger(input.history) && input.history! >= 0 ? input.history : 0,
  }
}

export function confirmedCount(bars: StudyBar[], context: AdvancedContext, now = Date.now()) {
  const cutoff = context.through ?? now
  let lo = 0, hi = bars.length
  while (lo < hi) {
    const mid = (lo + hi) >>> 1
    if (candleEnd(bars[mid].timestamp, context.interval) <= cutoff) lo = mid + 1
    else hi = mid
  }
  return lo
}

export function trimNativeTrix(raw: AdvancedResult[], length: number, signal: number) {
  const trix = raw.map((row, i) => i > 3 * (length - 1) && typeof row.trix === 'number' && Number.isFinite(row.trix) ? row.trix : undefined)
  const average = rollingAverage(trix, signal)
  return trix.map((value, i) => ({ trix: value, maTrix: average[i] }))
}

type CacheRow = { name: string; rows: AdvancedResult[]; size: number; displayed: AdvancedResult[] }
type Invoke = (bars: StudyBar[], params: number[], context: AdvancedContext) => AdvancedResult[]

/** One runner per chart. The tail can be replaced on every tick without invalidating the completed series. */
export class AdvancedStudyRunner {
  private first?: StudyBar
  private end?: StudyBar
  private count = -1
  private interval?: string
  private segments: StudyBar[][] = []
  private results = new Map<string, CacheRow>()
  evaluations = 0

  retain(names: ReadonlySet<string>) {
    for (const [key, entry] of this.results)
      if (!names.has(entry.name)) this.results.delete(key)
  }

  calculate(name: string, bars: StudyBar[], rawParams: number[], context: AdvancedContext,
    flowRevision = 0, native?: Invoke, now = Date.now()) {
    const count = confirmedCount(bars, context, now)
    const first = bars[0], end = bars[count - 1]
    if (first !== this.first || end !== this.end || count !== this.count || this.interval !== context.interval) {
      this.first = first
      this.end = end
      this.interval = context.interval
      this.count = count
      this.results.clear()
      this.segments = []
      let start = 0
      for (let i = 1; i < count; i++) {
        if (candleEnd(bars[i - 1].timestamp, context.interval) !== bars[i].timestamp) {
          this.segments.push(bars.slice(start, i))
          start = i
        }
      }
      if (count) this.segments.push(bars.slice(start, count))
    }
    const { flow, through, ...options } = context
    const definition = advancedStudies[name]
    const params = advancedParams(name, rawParams)
    const key = JSON.stringify([name, params, options, through !== undefined, definition.flow ? flowRevision : 0])
    let cached = this.results.get(key)
    if (!cached) {
      const calculate = native ?? definition.calculate
      if (!calculate) return []
      const calculated = this.segments.flatMap((segment) => calculate(segment, params, context))
      const rows = definition.pattern && options.history
        ? calculated.map((row, i) => i < calculated.length - options.history! ? {} : row)
        : calculated
      this.evaluations++
      cached = { name, rows, size: -1, displayed: [] }
      if (this.results.size >= 128) this.results.delete(this.results.keys().next().value!)
      this.results.set(key, cached)
    }
    if (cached.size !== bars.length) {
      cached.size = bars.length
      cached.displayed = cached.rows.concat(Array.from({ length: bars.length - count }, () => ({})))
    }
    return cached.displayed
  }
}
