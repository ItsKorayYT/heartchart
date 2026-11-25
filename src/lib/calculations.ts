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
  let previous = -1, moments = volumeMoments()
  return data.map((b) => {
    const day = Math.floor(b.timestamp / 86400000)
    if (day !== previous) {
      previous = day
      moments = volumeMoments()
    }
    const result = moments((b.high + b.low + b.close) / 3, b.volume ?? 0)
    return result ? { vwap: result.mean } : {}
  })
}

/** Online weighted mean and population variance for cumulative volume averages. */
export function volumeMoments() {
  let volume = 0, mean = 0, secondMoment = 0
  return (price: number, weight: number) => {
    if (weight > 0) {
      const difference = price - mean
      volume += weight
      mean += difference * weight / volume
      secondMoment += weight * difference * (price - mean)
    }
    return volume ? { mean, deviation: Math.sqrt(Math.max(0, secondMoment / volume)) } : undefined
  }
}
