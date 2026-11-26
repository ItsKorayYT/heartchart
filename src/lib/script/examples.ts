export const examples = [
  {
    name: 'Daily Trend Confirmation',
    tags: ['multi-timeframe', 'trend'],
    description: 'Compare price with a confirmed daily EMA.',
    source:
      'indicator("Daily Trend Confirmation", overlay=true)\ndaily = request.security(symbol.current, "1D", ta.ema(close, 50))\nplot(daily, "Daily EMA")\nalertcondition(ta.crossover(close, daily), "Daily trend crosses up")\n',
  },
  {
    name: 'Daily Support and Resistance',
    tags: ['multi-timeframe', 'levels'],
    description: 'Plot completed daily support and resistance windows.',
    source:
      'indicator("Daily Support and Resistance", overlay=true)\nsupport = request.security(symbol.current, "1D", ta.lowest(low, 5))\nresistance = request.security(symbol.current, "1D", ta.highest(high, 5))\nplot(support, "Support", "#7bc8a8")\nplot(resistance, "Resistance", "#ef8498")\n',
  },
  {
    name: 'BTC and ETH Relative Strength',
    tags: ['multi-instrument'],
    description: 'Compare Hyperliquid USD-quoted perpetual prices.',
    source:
      'indicator("BTC and ETH Relative Strength")\nbtc = request.security("hyperliquid:perp:BTC", timeframe.current, close)\neth = request.security("hyperliquid:perp:ETH", timeframe.current, close)\nratio = eth / btc\nplot(ratio, "ETH / BTC")\nplot(ta.ema(ratio, 20), "EMA", "#f59e0b")\n',
  },
  {
    name: 'Cross-market Correlation',
    tags: ['multi-instrument', 'statistics'],
    description: 'Pearson correlation of hourly BTC and ETH returns.',
    source:
      'indicator("Cross-market Correlation")\nbtc = request.security("hyperliquid:perp:BTC", "1h", ta.roc(close))\neth = request.security("hyperliquid:perp:ETH", "1h", ta.roc(close))\nplot(ta.correlation(btc, eth, 24), "Return correlation")\nhline(0)\n',
  },
  {
    name: 'Spread Mean Reversion',
    tags: ['multi-instrument', 'statistics'],
    description: 'Standardize the USD spread between a perpetual and spot Bitcoin.',
    source:
      'indicator("Spread Mean Reversion")\nleft = request.security("hyperliquid:perp:BTC", timeframe.current, close)\nright = request.security("coinbase:spot:BTC-USD", timeframe.current, close)\nspread = left - right\nplot(ta.zscore(spread, 20), "Spread z-score")\nhline(0)\n',
  },
  {
    name: 'Persistent Session Range',
    tags: ['state', 'levels'],
    description: 'Track the UTC-day high and low using confirmed candles.',
    source:
      'indicator("Persistent Session Range", overlay=true)\nvar float ceiling = na\nvar float floor = na\nnewDay = bar.first or time.utc_day_start(time) != time.utc_day_start(time[1])\nif bar.confirmed\n    if newDay\n        ceiling := high\n        floor := low\n    else\n        ceiling := math.max(nz(ceiling, high), high)\n        floor := math.min(nz(floor, low), low)\nplot(ceiling, "High")\nplot(floor, "Low", "#7bc8a8")\n',
  },
  {
    name: 'Stateful Breakout Counter',
    tags: ['state', 'alerts'],
    description: 'Count confirmed breaks of previous highs.',
    source:
      'indicator("Stateful Breakout Counter")\nlevel = ta.highest(high, 12)[1]\nbreakout = bar.confirmed and close > level\nvar count = 0\nif breakout\n    count := count + 1\nplot(count, "Breakouts")\nalertcondition(breakout, "Breakout")\ndebug.log("Breakout count", count)\n',
  },
  {
    name: 'Array Rolling Statistics',
    tags: ['arrays', 'statistics'],
    description: 'Retain a bounded array of recent confirmed closes.',
    source:
      'indicator("Array Rolling Statistics", overlay=true)\nvar prices = array.new_float()\nif bar.confirmed\n    array.push(prices, close)\n    if array.size(prices) > 20\n        array.shift(prices)\nplot(array.median(prices), "Rolling median")\nplot(array.avg(prices), "Rolling average", "#f59e0b")\n',
  },
  {
    name: 'Supply and Demand Zones',
    tags: ['drawings', 'levels'],
    description: 'Maintain the most recent swing zones with stable drawing IDs.',
    source:
      'indicator("Supply and Demand Zones", overlay=true)\nsupply = ta.pivothigh(high, 3, 3)\ndemand = ta.pivotlow(low, 3, 3)\nwidth = ta.atr(14)\nif not isna(supply)\n    draw.box("supply", bar_index - 3, supply, bar_index + 10, supply - width, "#ef8498")\nif not isna(demand)\n    draw.box("demand", bar_index - 3, demand + width, bar_index + 10, demand, "#7bc8a8")\nplot(ta.ema(close, 20), "EMA")\n',
  },
  {
    name: 'Recent Fair Value Gap',
    tags: ['drawings'],
    description: 'Mark the latest confirmed three-candle gap.',
    source:
      'indicator("Recent Fair Value Gap", overlay=true)\nif bar.confirmed and low > high[2]\n    draw.box("gap", bar_index - 2, high[2], bar_index + 12, low, "#7bc8a8")\nif bar.confirmed and high < low[2]\n    draw.box("gap", bar_index - 2, high, bar_index + 12, low[2], "#ef8498")\nplot(ta.ema(close, 20), "EMA")\n',
  },
  {
    name: 'Momentum Dashboard',
    tags: ['drawings', 'momentum'],
    description: 'Show RSI in a dynamically updated panel table.',
    source:
      'indicator("Momentum Dashboard")\nrsi = ta.rsi(close, 14)\nplot(rsi, "RSI")\ndraw.cell("momentum", 0, 0, "RSI")\ndraw.cell("momentum", 1, 0, str.tostring(math.round(rsi)), "#7bc8a8")\n',
  },
  {
    name: 'Bidirectional Trend Follower',
    tags: ['backtest', 'trend'],
    description: 'Illustrative derivative strategy with next-open reversal.',
    source:
      'strategy("Bidirectional Trend Follower", reversal="reverse")\nfast = input.int(9, "Fast length", min=2, max=100)\nslow = input.int(21, "Slow length", min=3, max=200)\na = ta.ema(close, fast)\nb = ta.ema(close, slow)\nif ta.crossover(a, b)\n    strategy.entry("trend", direction.long)\nif ta.crossunder(a, b)\n    strategy.entry("trend", direction.short)\nplot(a, "Fast")\nplot(b, "Slow", "#f59e0b")\n',
  },
  {
    name: 'Mean Reversion Research',
    tags: ['backtest', 'optimization', 'walk-forward'],
    description: 'Illustrative strategy with a numeric lookback and a boolean filter for Research.',
    source:
      'strategy("Mean Reversion Research")\nlength = input.int(20, "Lookback", min=5, max=80)\ncheckTrend = input.bool(true, "Trend filter")\nz = ta.zscore(close, length)\nif z < -1.5 and (not checkTrend or close > ta.ema(close, 80))\n    strategy.entry("reversion", direction.long)\nif z > 0\n    strategy.close("reversion")\nplot(z, "Z-score")\n',
  },
  {
    name: 'Moving Averages',
    tags: ['trend'],
    description: 'Compare a simple and exponential average with adjustable lengths.',
    source:
      'indicator("Moving Averages", overlay=true)\n\nfast = input.int(9, "EMA length", min=1, max=500)\nslow = input.int(21, "SMA length", min=1, max=500)\nprice = input.source(close, "Price source")\nemaColor = input.color("#a78bfa", "EMA color")\nplot(ta.ema(price, fast), "Fast EMA", emaColor, width=2)\nplot(ta.sma(price, slow), "Slow SMA", "#f59e0b")\n',
  },
  {
    name: 'Relative Strength Index',
    tags: ['momentum'],
    description: 'Wilder RSI with two reference levels.',
    source:
      'indicator("Relative Strength Index")\nlength = input.int(14, "Period", min=1, max=500)\nplot(ta.rsi(close, length), "RSI", width=2)\nhline(70, "Overbought", style="dashed")\nhline(30, "Oversold", style="dashed")\n',
  },
  {
    name: 'MACD',
    tags: ['momentum'],
    description: 'MACD line, signal and histogram.',
    source:
      'indicator("MACD")\nm = ta.macd(close)\nplot(m.histogram, "Histogram", "#698fa8", kind="histogram")\nplot(m.line, "MACD", "#a78bfa")\nplot(m.signal, "Signal", "#f59e0b")\n',
  },
  {
    name: 'Bollinger Bands',
    tags: ['volatility'],
    description: 'Draw a rolling mean and population standard-deviation bands.',
    source:
      'indicator("Bollinger Bands", overlay=true)\nbands = ta.bb(close)\nfill(bands.upper, bands.lower, "Band range")\nplot(bands.upper, "Upper")\nplot(bands.middle, "Middle", "#f59e0b")\nplot(bands.lower, "Lower")\n',
  },
  {
    name: 'EMA Crossover',
    tags: ['trend', 'alerts'],
    description: 'Plot two EMAs and define named crossover alerts.',
    source:
      'indicator("EMA Crossover", overlay=true)\nfastLength = input.int(9, "Fast EMA", min=1, max=500)\nslowLength = input.int(21, "Slow EMA", min=1, max=500)\nfast = ta.ema(close, fastLength)\nslow = ta.ema(close, slowLength)\nplot(fast, "Fast EMA", "#a78bfa")\nplot(slow, "Slow EMA", "#f59e0b")\nbull = ta.crossover(fast, slow)\nbear = ta.crossunder(fast, slow)\nplotshape(bull, "Bullish", color="#7bc8a8")\nplotshape(bear, "Bearish", shape="triangle_down", color="#ef8498")\nalertcondition(bull, "Bullish crossover", "Fast EMA crossed above slow EMA.")\nalertcondition(bear, "Bearish crossover", "Fast EMA crossed below slow EMA.")\n',
  },
  {
    name: 'Supertrend',
    tags: ['trend'],
    description: 'An ATR-based trailing trend line.',
    source:
      'indicator("Supertrend", overlay=true)\ntrend = ta.supertrend(10, 3)\nplot(trend.direction > 0 ? trend.line : na, "Uptrend", "#7bc8a8", width=2)\nplot(trend.direction < 0 ? trend.line : na, "Downtrend", "#ef8498", width=2)\n',
  },
  {
    name: 'Momentum Oscillator',
    tags: ['momentum'],
    description: 'Rate of change smoothed by a moving average.',
    source:
      'indicator("Momentum Oscillator")\nlength = input.int(12, "Lookback", min=1, max=500)\nplot(ta.sma(ta.roc(close, length), 3), "Smoothed ROC", kind="area")\nhline(0, "Zero", style="dashed")\n',
  },
  {
    name: 'Breakout Signals',
    tags: ['trend', 'alerts'],
    description: 'Signal when price clears a prior rolling high.',
    source:
      'indicator("Breakout Signals", overlay=true)\nlevel = ta.highest(high, 20)[1]\nbreakout = ta.crossover(close, level)\nplot(level, "Previous range high", style="dotted")\nplotshape(breakout, "Breakout", shape="label", text="Breakout", at=high)\nalertcondition(breakout, "Price breakout")\n',
  },
  {
    name: 'Volume Average',
    tags: ['volume'],
    description: 'Show reported volume and a moving average.',
    source:
      'indicator("Volume Average")\nplot(volume, "Volume", "#698fa8", kind="histogram")\nplot(ta.sma(volume, 20), "Average volume", "#a78bfa")\n',
  },
  {
    name: 'EMA Crossover Strategy',
    tags: ['trend', 'backtest'],
    description: 'Simulate a long crossover strategy with next-open fills.',
    source:
      'strategy("EMA Crossover Strategy", initial_capital=10000, size=25, stop_loss=3, take_profit=8)\nfast = ta.ema(close, 9)\nslow = ta.ema(close, 21)\nif ta.crossover(fast, slow)\n    strategy.entry("EMA", direction.long)\nif ta.crossunder(fast, slow)\n    strategy.close("EMA")\nplot(fast, "Fast EMA")\nplot(slow, "Slow EMA", "#f59e0b")\n',
  },
]
