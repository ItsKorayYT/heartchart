import { compile } from './compiler'
import { validInput, isColor } from './builtins'
import { limits } from './syntax'
import type { ScriptInputs } from './runtime'

export const libraryKey = 'scriptLibrary'
export const draftsKey = 'scriptDrafts'
export const lastDocumentKey = 'scriptLastDocument'
export const scriptTemplatesKey = 'scriptTemplates'
export const indicatorTemplateScriptsKey = 'indicatorTemplateScripts'
export const chartId = (id: string) => 'hcs:' + id
export interface ScriptVersion {
  id: string
  source: string
  savedAt: number
}
export interface ScriptDocument {
  id: string
  name: string
  description: string
  tags: string[]
  favorite: boolean
  updatedAt: number
  versions: ScriptVersion[]
}
export interface ScriptAlertRule {
  id: string
  title: string
  message: string
  enabled: boolean
  recurring: boolean
  provisional: boolean
  cooldown: number
  created: number
}
export interface ScriptInstance {
  id: string
  documentId: string
  version: ScriptVersion
  inputs: ScriptInputs
  visible: boolean
  pane?: 'price' | 'panel'
  plotColor?: string
  alerts: ScriptAlertRule[]
}

export const object = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === 'object' && !Array.isArray(value)
const string = (value: unknown, max: number): value is string =>
  typeof value === 'string' && value.length <= max
const identifier = (value: unknown): value is string =>
  typeof value === 'string' && /^[a-z0-9-]{1,80}$/i.test(value)
const timestamp = (value: unknown): value is number =>
  typeof value === 'number' && Number.isSafeInteger(value) && value > 0
const unique = (items: { id: string }[]) => new Set(items.map((item) => item.id)).size === items.length

export function validateSource(source: unknown) {
  if (!string(source, limits.source)) throw Error('Invalid Heartchart Script source.')
  return compile(source)
}
function version(value: unknown): value is ScriptVersion {
  if (!object(value) || !identifier(value.id) || !timestamp(value.savedAt)) return false
  validateSource(value.source)
  return true
}
function isDocument(value: unknown): value is ScriptDocument {
  return (
    object(value) &&
    identifier(value.id) &&
    string(value.name, 120) &&
    !!value.name.trim() &&
    string(value.description, 1_000) &&
    Array.isArray(value.tags) &&
    value.tags.length <= 20 &&
    value.tags.every((tag) => string(tag, 40)) &&
    typeof value.favorite === 'boolean' &&
    timestamp(value.updatedAt) &&
    Array.isArray(value.versions) &&
    !!value.versions.length &&
    value.versions.every(version) &&
    unique(value.versions)
  )
}
export function parseLibrary(value: unknown): ScriptDocument[] {
  if (!Array.isArray(value) || !value.every(isDocument) || !unique(value))
    throw Error('Invalid Heartchart Script library.')
  return value
}

export function parseLastDocument(value: unknown): string {
  if (!identifier(value)) throw Error('Invalid last Heartchart Script document.')
  return value
}

export function parseDrafts(value: unknown): Record<string, string> {
  if (
    !object(value) ||
    Object.entries(value).some(([id, source]) => !identifier(id) || !string(source, limits.source))
  )
    throw Error('Invalid Heartchart Script drafts.')
  return value as Record<string, string>
}

function alert(value: unknown, names: string[]): value is ScriptAlertRule {
  return (
    object(value) &&
    identifier(value.id) &&
    string(value.title, 512) &&
    names.includes(value.title) &&
    string(value.message, 512) &&
    typeof value.enabled === 'boolean' &&
    typeof value.recurring === 'boolean' &&
    typeof value.provisional === 'boolean' &&
    typeof value.cooldown === 'number' &&
    Number.isSafeInteger(value.cooldown) &&
    value.cooldown >= 0 &&
    value.cooldown <= 604800 &&
    timestamp(value.created)
  )
}
export function parseInstances(value: unknown): ScriptInstance[] {
  if (!Array.isArray(value)) throw Error('Invalid chart scripts.')
  for (const row of value) {
    if (
      !object(row) ||
      !identifier(row.id) ||
      !identifier(row.documentId) ||
      !version(row.version) ||
      !object(row.inputs) ||
      typeof row.visible !== 'boolean' ||
      (row.pane !== undefined && row.pane !== 'price' && row.pane !== 'panel') ||
      (row.plotColor !== undefined && !isColor(row.plotColor)) ||
      !Array.isArray(row.alerts)
    )
      throw Error('Invalid chart script instance.')
    const program = validateSource(row.version.source)
    if (
      Object.entries(row.inputs).some(([name, value]) => {
        const schema = program.inputs.find((input) => input.id === name)
        return !schema || !validInput(schema, value)
      }) ||
      !row.alerts.every((item) => alert(item, program.alertNames)) ||
      !unique(row.alerts)
    )
      throw Error('Invalid script settings or alerts.')
  }
  if (!unique(value)) throw Error('Duplicate script instances.')
  return value
}

export function parseScriptTemplates(value: unknown): Record<string, ScriptInstance[]> {
  if (!object(value)) throw Error('Invalid script templates.')
  return Object.fromEntries(
    Object.entries(value).map(([name, instances]) => [name, parseInstances(instances)]),
  )
}

export function instantiateTemplate(rows: ScriptInstance[]): ScriptInstance[] {
  return rows.map((row) => ({ ...row, id: crypto.randomUUID(), alerts: [] }))
}

export const newVersion = (source: string): ScriptVersion => {
  validateSource(source)
  return { id: crypto.randomUUID(), savedAt: Date.now(), source }
}

export function createDocument(source: string, name?: string): ScriptDocument {
  const program = validateSource(source)
  return {
    id: crypto.randomUUID(),
    name: (name ?? program.title).slice(0, 120),
    description: '',
    tags: [],
    favorite: false,
    updatedAt: Date.now(),
    versions: [newVersion(source)],
  }
}
