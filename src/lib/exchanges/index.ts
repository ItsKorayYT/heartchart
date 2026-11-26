import { EcbProvider } from './ecb'
import type { ExchangeId, ExchangeProvider } from './types'

/** Feed admission is explicit. See docs/provider-audit.md before adding an adapter. */
export const providers: Readonly<Partial<Record<ExchangeId, ExchangeProvider>>> =
  Object.freeze(Object.assign(Object.create(null), { ecb: new EcbProvider() }))

export const admittedIds = Object.freeze(Object.keys(providers) as ExchangeId[])

export function providerFor(id: string | undefined) {
  return id && Object.hasOwn(providers, id) ? providers[id as ExchangeId] : undefined
}

export const defaultEnabled: Partial<Record<ExchangeId, boolean>> =
  Object.fromEntries(admittedIds.map((id) => [id, true]))
