import { parseOptions, validateDesk, type SavedDesk } from './desk'
import { isInterval } from './market'
import { catalogue, parseAppearance, toolNames } from './studies'
import type { SavedBars } from './storage'
import { isAlertEvent, isPriceAlert } from './alerts'
import { isSyntheticDefinition } from './synthetics'

type Dictionary = Record<string, unknown>
const record = (v: unknown): v is Dictionary =>
  v !== null && typeof v === 'object' && !Array.isArray(v)
const text = (v: unknown): v is string => typeof v === 'string'
const strings = (v: unknown): v is string[] => Array.isArray(v) && v.every(text)
function requireField(value: unknown, field: string): asserts value {
  if (!value) throw Error('Invalid ' + field + ' in backup.')
}
function drawings(entries: unknown) {
  requireField(Array.isArray(entries), 'drawings')
  for (const d of entries) {
    requireField(
      record(d) &&
        text(d.id) &&
        text(d.name) &&
        Object.hasOwn(toolNames, d.name) &&
        Array.isArray(d.points) &&
        d.points.every(
          (p) =>
            record(p) &&
            (Number.isFinite(p.value) || Number.isFinite(p.timestamp)),
        ),
      'drawing',
    )
  }
}
function studies(list: unknown) {
  requireField(
    Array.isArray(list) &&
      list.every(
        (s) =>
          record(s) &&
          text(s.id) &&
          catalogue.some((c) => c.name === s.name) &&
          Array.isArray(s.params) &&
          s.params.every(Number.isFinite) &&
          text(s.color) &&
          /^#[0-9a-f]{6}$/i.test(s.color),
      ),
    'indicators',
  )
}
export function parseBackup(input: unknown) {
  requireField(
    record(input) &&
      input.format === 'heartchart/1' &&
      record(input.preferences) &&
      record(input.history),
    'file format',
  )
  const prefs = { ...input.preferences }
  delete prefs.providerCredentials
  delete prefs.providerNotes
  if ('desk' in prefs) validateDesk(prefs.desk)
  if ('appearance' in prefs) parseAppearance(prefs.appearance)
  if ('named' in prefs) {
    requireField(Array.isArray(prefs.named), 'saved workspaces')
    for (const value of prefs.named) {
      const w = value as SavedDesk
      requireField(
        w &&
          text(w.name) &&
          text(w.id) &&
          text(w.watchId) &&
          typeof w.sidebar === 'boolean' &&
          Number.isFinite(w.width) &&
          record(w.drawings),
        'saved workspace',
      )
      validateDesk(w.desk)
      Object.values(w.drawings).forEach(drawings)
    }
  }
  if ('lists' in prefs) {
    const ls = prefs.lists
    requireField(
      Array.isArray(ls) &&
        ls.length &&
        ls.every(
          (l) =>
            record(l) &&
            text(l.id) &&
            text(l.name) &&
            strings(l.symbols) &&
            new Set(l.symbols).size === l.symbols.length,
        ) &&
        new Set(ls.map((l) => l.id)).size === ls.length &&
        ls.some((l) => l.id === 'favorites'),
      'watchlists',
    )
  }
  if ('options' in prefs) {
    const o = prefs.options
    requireField(record(o), 'application settings')
    const options = parseOptions(o)
    requireField(
      !!options.market &&
        isInterval(options.interval) &&
        ['line', 'area', 'candles'].some((m) => m === options.mode) &&
        ['light', 'dark'].some((t) => t === options.theme) &&
        typeof options.startup === 'string' &&
        [150, 350, 1000].some((n) => n === options.batch),
      'application settings',
    )
  }
  if ('markets' in prefs)
    requireField(
      Array.isArray(prefs.markets) &&
        prefs.markets.every(
          (m) => record(m) && text(m.symbol) && record(m.context),
        ),
      'cached markets',
    )
  for (const key of ['watch', 'quick', 'studyFavorites', 'studyRecent'])
    if (key in prefs) requireField(strings(prefs[key]), key)
  for (const key of ['listId', 'savedId', 'symbol'])
    if (key in prefs) requireField(text(prefs[key]), key)
  if ('interval' in prefs)
    requireField(
      isInterval(prefs.interval),
      'timeframe',
    )
  if ('customTimeframes' in prefs)
    requireField(
      Array.isArray(prefs.customTimeframes) && prefs.customTimeframes.every(isInterval),
      'custom timeframes',
    )
  if ('alerts' in prefs)
    requireField(Array.isArray(prefs.alerts) && prefs.alerts.every(isPriceAlert), 'price alerts')
  if ('alertHistory' in prefs)
    requireField(Array.isArray(prefs.alertHistory) && prefs.alertHistory.every(isAlertEvent), 'alert history')
  if ('syntheticInstruments' in prefs)
    requireField(Array.isArray(prefs.syntheticInstruments) && prefs.syntheticInstruments.every(isSyntheticDefinition), 'synthetic instruments')
  if ('keys' in prefs)
    requireField(
      record(prefs.keys) && Object.values(prefs.keys).every(text),
      'shortcuts',
    )
  if ('presets' in prefs) {
    requireField(record(prefs.presets), 'presets')
    Object.values(prefs.presets).forEach(parseAppearance)
  }
  if ('studies' in prefs) studies(prefs.studies)
  if ('studyTemplates' in prefs) {
    requireField(record(prefs.studyTemplates), 'indicator templates')
    Object.values(prefs.studyTemplates).forEach(studies)
  }
  for (const [key, entries] of Object.entries(prefs))
    if (key.startsWith('drawings.') || /^pane\..+\.drawings\./.test(key))
      drawings(entries)
  for (const h of Object.values(input.history)) {
    requireField(
      record(h) &&
        Array.isArray(h.bars) &&
        Number.isFinite(h.savedAt) &&
        h.bars.every(
          (b) =>
            record(b) &&
            [
              'timestamp',
              'open',
              'high',
              'low',
              'close',
              'volume',
              'trades',
            ].every((k) => Number.isFinite(b[k])),
        ),
      'candle history',
    )
  }
  return {
    preferences: prefs,
    history: input.history as Record<string, SavedBars>,
  }
}
