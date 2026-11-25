import type { BookLevel } from './exchanges/types'
/** Groups nearest-first source levels without changing the provider book. */
export function depthRows(
  levels: BookLevel[],
  asks: boolean,
  tick: number,
  multiple: number,
  limit: number,
) {
  const rows: { price: number; size: number; total: number }[] = []
  let total = 0
  for (const level of levels) {
    const bucket = Number((level.price / (tick * multiple)).toPrecision(14))
    const price =
      multiple === 1
        ? level.price
        : Number(
            (
              (asks ? Math.ceil(bucket) : Math.floor(bucket)) *
              multiple *
              tick
            ).toPrecision(14),
          )
    const last = rows.at(-1)
    if (last?.price !== price && rows.length >= limit) break
    total += level.size
    if (last && last.price === price) {
      last.size += level.size
      last.total = total
    } else rows.push({ price, size: level.size, total })
  }
  return rows
}
