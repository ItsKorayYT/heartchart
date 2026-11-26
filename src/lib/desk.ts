import { preferences, prefix, save } from './storage'
import {
  defaultAppearance,
  defaults,
  parseAppearance,
  catalogue,
  type Appearance,
  type Study,
  type Mode,
} from './studies'
import { parseProfile, type ProfileSettings } from './volume-profile'
import { parseWorkspaceAnalytics, type WorkspaceAnalytics } from './analytics'
import { isInterval, type Interval } from './market'
import { parseCharting } from './charting/settings'
import type { ChartingSettings } from './charting/types'
import { parseComparisons, type ComparisonSpec } from './charting/comparison'
import { parseProfileSuite, type ProfileSuite } from './charting/profiles'
import { parseFootprint, type FootprintSettings } from './charting/footprint'
import {
  migrateMarketKey,
  migrateDrawingKey,
  hyperliquidPerpKey,
  exchangeMeta,
  marketLabel,
} from './exchanges/identity'
import { parseInstances, type ScriptInstance } from './script/library'
import type { ExchangeId, MarketKey } from './exchanges/types'
import { defaultEnabled } from './exchanges'
export type Layout = 'single' | 'horizontal' | 'vertical' | 'grid'
export const layouts: Record<Layout, string> = {
  single: 'Single chart',
  horizontal: 'Side by side',
  vertical: 'Stacked charts',
  grid: 'Four-chart grid',
}
export const paneCount = (layout: Layout) =>
  layout === 'grid' ? 4 : layout === 'single' ? 1 : 2
export interface Pane {
  id: string
  market: MarketKey
  interval: Interval
  studies: Study[]
  scripts?: ScriptInstance[]
  profile?: ProfileSettings
  /** Advanced representation and its independent settings. */
  charting?: ChartingSettings
  comparisons?: ComparisonSpec[]
  /** Session/anchored/trade-level volume profiles. */
  profiles?: ProfileSuite
  footprint?: FootprintSettings
  analytics?: WorkspaceAnalytics
  viewport?: {
    market: MarketKey
    interval: Interval
    spacing: number
    right?: number
  }
  heights?: Record<string, number>
  appearance: Appearance
}
export interface Desk {
  layout: Layout
  active: number
  panes: Pane[]
  linkMarket: boolean
  linkTime: boolean
  linkCross: boolean
  linkRange: boolean
}
export interface SavedDesk {
  id: string
  name: string
  desk: Desk
  drawings: Record<string, unknown>
  watchId: string
  sidebar: boolean
  width: number
}
export const pinnable = [
  'objects',
  'fit',
  'immersive',
  'screenshot',
  'csv',
  'workspaces',
] as const
export interface GlobalOptions {
  accent: string
  density: 'compact' | 'comfortable'
  uiSize: number
  pins: Command[]
  market: MarketKey
  interval: Interval
  mode: Mode
  theme: 'dark' | 'light'
  startup: string
  batch: number
  defaultExchange: ExchangeId
  enabled: Record<ExchangeId, boolean>
}
export const defaultExchange: ExchangeId = 'hyperliquid'
export const globalDefaults: GlobalOptions = {
  accent: '#af9aef',
  density: 'comfortable',
  uiSize: 12,
  pins: [],
  market: hyperliquidPerpKey('BTC'),
  interval: '1h',
  mode: 'candles',
  theme: 'dark',
  startup: '',
  batch: 350,
  defaultExchange,
  enabled: { ...defaultEnabled },
}
export const clone = <T>(v: T): T => JSON.parse(JSON.stringify(v))
export const drawingPrefix = (id: string) =>
  id === 'main' ? 'drawings.' : 'pane.' + id + '.drawings.'

/**
 * Migrates legacy bare Hyperliquid symbols and fills exchange settings added
 * after single-exchange releases.
 */
export function parseOptions(value: unknown): GlobalOptions {
  const input = (value && typeof value === 'object' ? value : {}) as Partial<
    GlobalOptions & { symbol?: string }
  >
  const market =
    migrateMarketKey(input.market) ??
    migrateMarketKey(input.symbol) ??
    globalDefaults.market
  const enabled = { ...defaultEnabled }
  if (input.enabled && typeof input.enabled === 'object')
    for (const id of Object.keys(defaultEnabled) as ExchangeId[])
      if (typeof input.enabled[id] === 'boolean')
        enabled[id] = input.enabled[id] as boolean
  if (!Object.values(enabled).some(Boolean)) enabled.hyperliquid = true
  const preferred =
    input.defaultExchange && input.defaultExchange in exchangeMeta
      ? input.defaultExchange
      : 'hyperliquid'
  const defaultExchange = enabled[preferred]
    ? preferred
    : ((Object.keys(enabled) as ExchangeId[]).find((id) => enabled[id]) ??
      'hyperliquid')
  return {
    accent:
      typeof input.accent === 'string' && /^#[0-9a-f]{6}$/i.test(input.accent)
        ? input.accent
        : globalDefaults.accent,
    density: input.density === 'compact' ? 'compact' : 'comfortable',
    uiSize: [11, 12, 14].includes(input.uiSize ?? 0) ? input.uiSize! : 12,
    pins: pinnable
      .filter((k) => Array.isArray(input.pins) && input.pins.includes(k))
      .slice(0, 3),
    market,
    interval: isInterval(input.interval)
      ? input.interval
      : globalDefaults.interval,
    mode: ['line', 'area', 'candles'].includes(input.mode as string)
      ? (input.mode as Mode)
      : globalDefaults.mode,
    theme: input.theme === 'light' ? 'light' : 'dark',
    startup: typeof input.startup === 'string' ? input.startup : '',
    batch: [150, 350, 1000].includes(Number(input.batch))
      ? Number(input.batch)
      : globalDefaults.batch,
    defaultExchange,
    enabled,
  }
}

export interface Watchlist {
  id: string
  name: string
  symbols: MarketKey[]
}

export function parseLists(value: unknown): Watchlist[] {
  const fallback: Watchlist[] = [
    {
      id: 'favorites',
      name: 'Favorites',
      symbols: ['BTC', 'ETH', 'SOL', 'HYPE', 'XRP', 'DOGE', 'AVAX', 'LINK'].map(
        hyperliquidPerpKey,
      ),
    },
  ]
  if (!Array.isArray(value)) return fallback
  const lists: Watchlist[] = []
  for (const entry of value) {
    if (!entry || typeof entry !== 'object') continue
    const row = entry as { id?: unknown; name?: unknown; symbols?: unknown }
    if (typeof row.id !== 'string' || typeof row.name !== 'string') continue
    const symbols = Array.isArray(row.symbols)
      ? [
          ...new Set(
            row.symbols
              .map((symbol) => migrateMarketKey(symbol))
              .filter((symbol): symbol is MarketKey => !!symbol),
          ),
        ]
      : []
    if (!lists.some((list) => list.id === row.id))
      lists.push({ id: row.id, name: row.name, symbols })
  }
  if (!lists.some((list) => list.id === 'favorites')) lists.unshift(fallback[0])
  return lists
}

export function initialDesk(options: GlobalOptions): Desk {
  const pane: Pane = {
    id: 'main',
    market: options.market,
    interval: options.interval,
    appearance: { ...defaultAppearance, mode: options.mode },
    studies: clone(defaults),
  }
  return {
    layout: 'single',
    active: 0,
    panes: [pane],
    linkMarket: false,
    linkTime: false,
    linkCross: false,
    linkRange: false,
  }
}
export function validateDesk(input: unknown): Desk {
  const d = input as Desk
  if (
    !d ||
    !Object.hasOwn(layouts, d.layout) ||
    !Array.isArray(d.panes) ||
    d.panes.length < paneCount(d.layout) ||
    d.panes.length > 4 ||
    !Number.isInteger(d.active) ||
    d.active < 0 ||
    d.active >= paneCount(d.layout)
  )
    throw Error('Invalid workspace layout.')
  const ids = new Set<string>()
  for (const p of d.panes) {
    if (!p || !p.id) throw Error('Invalid chart in workspace.')
    const legacy = p as Pane & { symbol?: string }
    const market = migrateMarketKey(legacy.market ?? legacy.symbol)
    if (
      ids.has(p.id) ||
      !market ||
      !isInterval(p.interval) ||
      !Array.isArray(p.studies) ||
      p.studies.some(
        (s) =>
          !s?.id ||
          !catalogue.some((c) => c.name === s.name) ||
          !Array.isArray(s.params) ||
          !/^#[0-9a-f]{6}$/i.test(s.color),
      )
    )
      throw Error('Invalid chart in workspace.')
    p.market = market
    delete legacy.symbol
    ids.add(p.id)
    p.appearance = parseAppearance(p.appearance)
    if (p.scripts !== undefined) p.scripts = parseInstances(p.scripts)
    if (p.profile !== undefined) p.profile = parseProfile(p.profile)
    if (p.charting !== undefined) p.charting = parseCharting(p.charting)
    if (p.comparisons !== undefined) p.comparisons = parseComparisons(p.comparisons)
    if (p.profiles !== undefined) p.profiles = parseProfileSuite(p.profiles)
    if (p.footprint !== undefined) p.footprint = parseFootprint(p.footprint)
    if (p.analytics !== undefined) p.analytics = parseWorkspaceAnalytics(p.analytics)
  }
  return d
}
export function changeLayout(d: Desk, l: Layout, options: GlobalOptions): Desk {
  const next = clone(d)
  next.layout = l
  next.active = Math.min(next.active, paneCount(l) - 1)
  while (next.panes.length < paneCount(l)) {
    const p = clone(d.panes[d.active])
    p.id = crypto.randomUUID()
    if (!d.linkMarket) p.market = options.market
    if (!d.linkTime) p.interval = options.interval
    p.appearance.mode = options.mode
    next.panes.push(p)
  }
  return next
}
export function snapshot(
  name: string,
  desk: Desk,
  watchId: string,
  sidebar: boolean,
  width: number,
  id = crypto.randomUUID() as string,
): SavedDesk {
  const prefixes = desk.panes.map((p) => drawingPrefix(p.id))
  return {
    name,
    id,
    desk: clone(desk),
    drawings: Object.fromEntries(
      Object.entries(preferences())
        .filter(([k]) => prefixes.some((p) => k.startsWith(p)))
        .map(([k, v]) => [migrateDrawingKey(k), v]),
    ),
    watchId,
    sidebar,
    width,
  }
}
export function restore(saved: SavedDesk): Desk {
  const desk = validateDesk(clone(saved.desk))
  const drawings = Object.fromEntries(
    Object.entries(saved.drawings).map(([key, value]) => [
      migrateDrawingKey(key),
      value,
    ]),
  )
  // Each saved pane owns a stable working copy. Reloading discards unsaved drawing edits.
  for (const [index, p] of desk.panes.entries()) {
    const old = drawingPrefix(p.id)
    p.id = 'saved-' + saved.id + '-' + index
    const destination = drawingPrefix(p.id)
    for (const key of Object.keys(localStorage)) {
      if (
        key.startsWith(prefix + destination) &&
        !Object.hasOwn(
          drawings,
          old + key.slice(prefix.length + destination.length),
        )
      )
        localStorage.removeItem(key)
    }
    for (const [key, v] of Object.entries(drawings))
      if (key.startsWith(old)) save(destination + key.slice(old.length), v)
  }
  return desk
}
export const commandLabels = {
  markets: 'Search markets',
  palette: 'Command palette',
  indicators: 'Indicators',
  settings: 'Chart settings',
  fullscreen: 'Toggle full screen',
  immersive: 'Immersive chart mode',
  sidebar: 'Toggle watchlist',
  undo: 'Undo drawing',
  redo: 'Redo drawing',
  remove: 'Delete selected drawing',
  cycle: 'Next favorite timeframe',
  fit: 'Reset chart view',
  workspaces: 'Manage workspaces',
  save: 'Save workspace',
  layouts: 'Chart layout',
  objects: 'Drawing objects',
  export: 'Export chart PNG',
  screenshot: 'Export layout PNG',
  csv: 'Export candle CSV',
  application: 'Application settings',
  context: 'Chart context menu',
  tools: 'Drawing tools',
  replay: 'Historical bar replay',
  alerts: 'Price alerts',
  screener: 'Market screener',
  synthetics: 'Synthetic instruments',
  profile: 'Volume profile',
  analytics: 'Market analytics',
  trading: 'Paper trading',
  strategies: 'Strategy tester',
  scripts: 'Heartchart Script',
  journal: 'Trading journal',
} as const
export type Command = keyof typeof commandLabels
export const defaultKeys: Partial<Record<Command, string>> = {
  markets: '/',
  palette: 'Mod+k',
  indicators: 'i',
  settings: ',',
  fullscreen: 'f',
  sidebar: 'w',
  undo: 'Mod+z',
  redo: 'Mod+Shift+z',
  remove: 'Delete',
  cycle: ']',
  fit: '0',
}
export function keyChord(e: KeyboardEvent) {
  return [
    e.ctrlKey || e.metaKey ? 'Mod' : '',
    e.altKey ? 'Alt' : '',
    e.shiftKey ? 'Shift' : '',
    e.key.length === 1 ? e.key.toLowerCase() : e.key,
  ]
    .filter(Boolean)
    .join('+')
}

export { marketLabel }
