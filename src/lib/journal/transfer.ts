/**
 * Journal export and import.
 *
 * Two formats are supported:
 *
 *  - `heartchart-journal/1` JSON (`toJournalJson` / `parseJournalJson`), which is
 *    lossless and is also the shape the backup/restore flow can carry. Every
 *    entry is validated through `parseJournalTrade`, so restoring a corrupt file
 *    drops bad rows instead of persisting typed garbage.
 *  - RFC 4180 CSV (`toJournalCsv` / `parseJournalCsv`) for spreadsheets. The
 *    header is stable and exported with CRLF line endings and ISO timestamps.
 *    CSV is intentionally lossy: it has no market key, leverage, funding,
 *    notional or provenance columns, so imports rebuild the market key as
 *    `import:<instrument>` (the stored display string is authoritative) and
 *    derive the missing numbers from the columns that do exist.
 */
import { download } from '../storage'
import type { PositionSide } from '../trading/types'
import {
  deriveJournalPnl,
  journalPnlPercent,
  parseJournalTrade,
} from './entries'
import type { JournalBackup, JournalTrade } from './types'

export const journalFormat = 'heartchart-journal/1'

/** Stable CSV header. Do not reorder: spreadsheet templates rely on it. */
export const journalCsvHeader = [
  'id',
  'source',
  'account',
  'instrument',
  'direction',
  'entryTime',
  'exitTime',
  'entryPrice',
  'exitPrice',
  'qty',
  'fees',
  'pnl',
  'pnlPct',
  'strategy',
  'tags',
  'rating',
  'notes',
] as const

/** Tags are joined with `;` inside their (quoted when needed) CSV field. */
const tagSeparator = ';'

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

function isFiniteCell(value: number | undefined): value is number {
  return typeof value === 'number' && Number.isFinite(value)
}

function isoTime(time: number) {
  return Number.isFinite(time) ? new Date(time).toISOString() : ''
}

function numberText(value: number) {
  return Number.isFinite(value) ? String(value) : ''
}

/** Builds the backup payload shared by JSON export and `downloadJournal`. */
export function toJournalBackup(
  entries: JournalTrade[],
  screenshots?: Record<string, string>,
): JournalBackup {
  const valid: JournalTrade[] = []
  for (const entry of entries) {
    const parsed = parseJournalTrade(entry)
    if (parsed) valid.push(parsed)
  }
  const backup: JournalBackup = {
    format: journalFormat,
    entries: valid,
    exportedAt: Date.now(),
  }
  if (screenshots && Object.keys(screenshots).length) backup.screenshots = { ...screenshots }
  return backup
}

/** Serialises entries as a `heartchart-journal/1` JSON document. */
export function toJournalJson(entries: JournalTrade[]): string {
  return JSON.stringify(toJournalBackup(entries), null, 2)
}

/**
 * Parses a `heartchart-journal/1` document.
 *
 * Throws a readable `Error` for malformed JSON or a foreign format (a file
 * picker should show that message); individual bad rows are dropped.
 */
export function parseJournalBackup(text: string): JournalBackup {
  let parsed: unknown
  try {
    parsed = JSON.parse(text.replace(/^\uFEFF/, ''))
  } catch {
    throw new Error('Journal file is not valid JSON.')
  }
  if (!isRecord(parsed) || parsed.format !== journalFormat)
    throw new Error('File is not a Heartchart journal export (heartchart-journal/1).')
  const entries: JournalTrade[] = []
  const seen = new Set<string>()
  const rows = Array.isArray(parsed.entries) ? parsed.entries : []
  for (const row of rows) {
    const entry = parseJournalTrade(row)
    if (!entry || seen.has(entry.id)) continue
    seen.add(entry.id)
    entries.push(entry)
  }
  const backup: JournalBackup = {
    format: journalFormat,
    entries,
    exportedAt: typeof parsed.exportedAt === 'number' && Number.isFinite(parsed.exportedAt)
      ? parsed.exportedAt
      : 0,
  }
  if (isRecord(parsed.screenshots)) {
    const screenshots: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed.screenshots))
      if (key && typeof value === 'string') screenshots[key] = value
    if (Object.keys(screenshots).length) backup.screenshots = screenshots
  }
  return backup
}

/** Parses a JSON journal export into valid entries only. */
export function parseJournalJson(text: string): JournalTrade[] {
  return parseJournalBackup(text).entries
}

/** RFC 4180 field quoting; also protects meaningful leading/trailing spaces. */
function csvField(value: string) {
  const needsQuotes = /[",\r\n]/.test(value) || /^\s|\s$/.test(value)
  return needsQuotes ? '"' + value.replace(/"/g, '""') + '"' : value
}

function csvRow(values: readonly string[]) {
  return values.map(csvField).join(',')
}

/** Serialises entries as RFC 4180 CSV with a stable header and CRLF endings. */
export function toJournalCsv(entries: JournalTrade[]): string {
  const lines = [csvRow(journalCsvHeader)]
  for (const entry of entries) {
    lines.push(
      csvRow([
        entry.id,
        entry.source,
        entry.accountName ?? entry.accountId ?? '',
        entry.instrumentDisplay,
        entry.direction,
        isoTime(entry.entryTime),
        isoTime(entry.exitTime),
        numberText(entry.entryPrice),
        numberText(entry.exitPrice),
        numberText(entry.qty),
        numberText(entry.fees),
        numberText(entry.pnl),
        numberText(entry.pnlPct),
        entry.strategy,
        entry.tags.join(tagSeparator),
        entry.rating === undefined ? '' : String(entry.rating),
        entry.notes,
      ]),
    )
  }
  return lines.join('\r\n') + '\r\n'
}

/**
 * Splits RFC 4180 text into rows/fields. Quoted fields may contain commas,
 * doubled quotes and CRLF/LF newlines; a leading BOM is removed.
 */
function parseCsvRows(text: string): string[][] {
  const source = text.charCodeAt(0) === 0xfeff ? text.slice(1) : text
  const rows: string[][] = []
  let row: string[] = []
  let field = ''
  let quoted = false
  let index = 0
  while (index < source.length) {
    const char = source[index]
    if (quoted) {
      if (char === '"') {
        if (source[index + 1] === '"') {
          field += '"'
          index += 2
          continue
        }
        quoted = false
        index += 1
        continue
      }
      field += char
      index += 1
      continue
    }
    if (char === '"') {
      quoted = true
      index += 1
      continue
    }
    if (char === ',') {
      row.push(field)
      field = ''
      index += 1
      continue
    }
    if (char === '\r' || char === '\n') {
      if (char === '\r' && source[index + 1] === '\n') index += 1
      row.push(field)
      rows.push(row)
      row = []
      field = ''
      index += 1
      continue
    }
    field += char
    index += 1
  }
  if (field !== '' || row.length) {
    row.push(field)
    rows.push(row)
  }
  return rows
}

function csvNumber(value: string): number | undefined {
  const text = value.trim()
  if (!text) return undefined
  return Number(text)
}

function csvTime(value: string): number | undefined {
  const text = value.trim()
  if (!text) return undefined
  if (/^\d+$/.test(text)) {
    const numeric = Number(text)
    return Number.isFinite(numeric) ? numeric : undefined
  }
  const parsed = Date.parse(text)
  return Number.isFinite(parsed) ? parsed : undefined
}

/**
 * Parses a journal CSV export, tolerantly: quoted commas/quotes, embedded
 * newlines, BOMs and CRLF or LF line endings are all accepted, and rows that
 * cannot be validated are dropped. Returns entries ordered as they appeared.
 */
export function parseJournalCsv(text: string): JournalTrade[] {
  if (typeof text !== 'string' || !text.trim()) return []
  const rows = parseCsvRows(text)
  const headerIndex = rows.findIndex((row) => row.some((cell) => cell.trim() !== ''))
  if (headerIndex < 0) return []
  const columns = new Map<string, number>()
  rows[headerIndex].forEach((name, index) => {
    const key = name.trim().toLowerCase()
    if (key && !columns.has(key)) columns.set(key, index)
  })
  const cell = (row: string[], name: string) => {
    const index = columns.get(name)
    return index === undefined ? '' : (row[index] ?? '').trim()
  }
  const required = ['id', 'source', 'instrument', 'direction', 'entrytime', 'exittime']
  if (!required.every((name) => columns.has(name))) return []
  const entries: JournalTrade[] = []
  for (const row of rows.slice(headerIndex + 1)) {
    if (!row.some((value) => value.trim() !== '')) continue
    const directionCell = cell(row, 'direction')
    if (directionCell !== 'long' && directionCell !== 'short') continue
    const direction: PositionSide = directionCell
    const entryTime = csvTime(cell(row, 'entrytime'))
    const exitTime = csvTime(cell(row, 'exittime'))
    const entryPrice = csvNumber(cell(row, 'entryprice'))
    const exitPrice = csvNumber(cell(row, 'exitprice'))
    const qty = csvNumber(cell(row, 'qty'))
    if (entryTime === undefined || exitTime === undefined) continue
    if (!isFiniteCell(entryPrice) || entryPrice < 0) continue
    if (!isFiniteCell(exitPrice) || exitPrice < 0) continue
    if (!isFiniteCell(qty) || qty < 0) continue
    const instrument = cell(row, 'instrument')
    if (!instrument) continue
    // Optional numeric columns: `undefined` means empty (derive/default);
    // `null` means present but malformed, which drops the row.
    const optional = (name: string): number | undefined | null => {
      const raw = cell(row, name)
      if (!raw) return undefined
      const parsed = Number(raw)
      return Number.isFinite(parsed) ? parsed : null
    }
    const notionalCell = optional('notional')
    const leverageCell = optional('leverage')
    const fundingCell = optional('funding')
    const feesCell = optional('fees')
    const pnlCell = optional('pnl')
    const pnlPctCell = optional('pnlpct')
    const ratingCell = optional('rating')
    if (
      notionalCell === null ||
      leverageCell === null ||
      fundingCell === null ||
      feesCell === null ||
      pnlCell === null ||
      pnlPctCell === null ||
      ratingCell === null
    )
      continue
    const notional = notionalCell !== undefined && notionalCell >= 0 ? notionalCell : entryPrice * qty
    const leverage = leverageCell !== undefined && leverageCell >= 0 ? leverageCell : 1
    const funding = fundingCell ?? 0
    const fees = feesCell ?? 0
    const pnl = pnlCell ?? deriveJournalPnl(direction, entryPrice, exitPrice, qty)
    const pnlPct = pnlPctCell ?? journalPnlPercent(pnl, notional)
    const tags = cell(row, 'tags')
      .split(tagSeparator)
      .map((tag) => tag.trim())
      .filter(Boolean)
    // CSV has no market key column; keep the display string authoritative and
    // make the missing identity explicit instead of guessing a venue.
    const marketKey = cell(row, 'marketkey') || 'import:' + instrument
    const candidate: Record<string, unknown> = {
      id: cell(row, 'id'),
      source: cell(row, 'source'),
      accountName: cell(row, 'account') || undefined,
      marketKey,
      instrumentDisplay: instrument,
      direction,
      entryTime,
      exitTime,
      entryPrice,
      exitPrice,
      qty,
      notional,
      leverage,
      fees,
      funding,
      pnl,
      pnlPct,
      strategy: cell(row, 'strategy'),
      tags,
      notes: cell(row, 'notes'),
      rating: ratingCell,
      // CSV carries no audit timestamps: the trade times are the honest basis.
      createdAt: entryTime,
      updatedAt: Math.max(entryTime, exitTime),
    }
    const entry = parseJournalTrade(candidate)
    if (entry) entries.push(entry)
  }
  return entries
}

/** Downloads the journal as a `heartchart-journal/1` JSON file. */
export function downloadJournal(
  name: string,
  entries: JournalTrade[],
  screenshots?: Record<string, string>,
) {
  download(name, toJournalBackup(entries, screenshots))
}
