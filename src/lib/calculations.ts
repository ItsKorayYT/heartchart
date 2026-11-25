export function wilderAtr(
  data: { high: number; low: number; close: number }[],
  period: number,
) {
  let atr = 0
  return data.map((bar, i) => {
    const prev = data[i - 1]?.close ?? bar.close
    const range = Math.max(
      bar.high - bar.low,
      Math.abs(bar.high - prev),
      Math.abs(bar.low - prev),
    )
    atr =
      i < period ? atr + range / period : (atr * (period - 1) + range) / period
    return i >= period - 1 ? { atr } : {}
  })
}
export function sessionVwap(
  data: {
    timestamp: number
    high: number
    low: number
    close: number
    volume?: number
  }[],
) {
  let previous = -1,
    sum = 0,
    volume = 0
  return data.map((b) => {
    const day = Math.floor(b.timestamp / 86400000)
    if (day !== previous) {
      previous = day
      sum = 0
      volume = 0
    }
    const v = b.volume ?? 0
    sum += ((b.high + b.low + b.close) / 3) * v
    volume += v
    return volume ? { vwap: sum / volume } : {}
  })
}
