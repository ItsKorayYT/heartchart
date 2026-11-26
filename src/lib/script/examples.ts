export const examples = [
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
