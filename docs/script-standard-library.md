# Heartchart Script standard library

## Market data

| Variable | Meaning |
| --- | --- |
| `open`, `high`, `low`, `close` | Supplied candle prices |
| `hl2`, `hlc3`, `ohlc4` | Mean of the named price fields |
| `volume` | Reported traded volume in the candle’s provider-normalized units |
| `buy_volume`, `sell_volume`, `volume_delta` | Reported taker buys, residual sells, and buy minus sell when complete data exists |
| `time`, `bar_index` | Candle opening Unix timestamp in milliseconds and zero-based loaded index |
| `confirmed` | True for completed bars and false for a provisional candle |
| `funding_rate`, `open_interest` | Latest supplied funding rate fraction and base-unit OI observation available at evaluation time |
| `symbol`, `exchange`, `market_type`, `timeframe` | Scalar instrument metadata when supplied |

The chart uses verified observations from the existing analytics feed where supported. A chart observation becomes eligible by the bar close or current provisional time, whichever comes first. Data without a supported source remains missing. The strategy tester can supply its verified funding series when funding is enabled. Open-interest history is available in charts on supported venues. Session metadata is currently represented only by the UTC anchoring of VWAP.

## Technical analysis

Lookbacks are scalar integers from 1 to 5,000. Pivot offsets and value occurrence may start at zero. Multipliers are positive and at most 100. Unless stated otherwise, rolling windows require a complete window.

| Signature | Definition |
| --- | --- |
| `ta.sma(source, length)` | Simple mean |
| `ta.ema(source, length)` | EMA seeded by the first N available samples, with coefficient 2 / (N + 1). A gap emits missing and retains prior state. |
| `ta.wma(source, length)` | Linear weights from 1 through N, highest on the latest sample |
| `ta.hma(source, length)` | WMA of twice the half-length WMA minus the full-length WMA, smoothed over round(√N) |
| `ta.rma(source, length)` | Wilder smoothing seeded by a full contiguous window, coefficient 1 / N |
| `ta.rsi(source, length)` | Wilder average gains and losses, seeded by N consecutive changes. Flat strength is 50. |
| `ta.macd(source, fast=12, slow=26, signal=9)` | Fast minus slow EMA, EMA signal, and difference. Fields `line`, `signal`, `histogram`. |
| `ta.atr(length=14)` | Wilder smoothing of true range, including the high-low range on the first candle |
| `ta.stdev(source, length)`, `ta.variance(source, length)` | Population standard deviation and variance |
| `ta.highest(source, length)`, `ta.lowest(source, length)` | Rolling maximum and minimum |
| `ta.change(source, length=1)`, `ta.roc(source, length=1)` | Current minus past value, and percent change from past value |
| `ta.crossover(left, right)`, `ta.crossunder(left, right)`, `ta.cross(left, right)` | Strict relationship change from the previous bar, allowing equality on the previous bar. False when operands are missing. |
| `ta.sum(source, length)` | Rolling sum |
| `ta.vwap()` | UTC-day cumulative typical price weighted by volume. Missing quantity invalidates the remaining session. |
| `ta.bb(source, length=20, multiplier=2)` | SMA plus/minus population standard deviation scaled by multiplier. Fields `middle`, `upper`, `lower`. |
| `ta.supertrend(length=10, multiplier=3)` | ATR trailing bands. Fields `line` and `direction`, with direction +1 or −1. |
| `ta.obv()` | Signed cumulative volume. A missing quantity invalidates the cumulative result until a fresh history starts. |
| `ta.mfi(length=14)` | Ratio of rolling positive and negative volume-weighted typical price flows |
| `ta.cci(length=20)` | Typical price minus rolling mean, divided by 0.015 times mean absolute deviation |
| `ta.adx(length=14, smoothing=14)` | Wilder directional movement and smoothed directional index |
| `ta.stochastic(length=14, smooth=3, signal=3)` | Close position in rolling high-low range, smoothed with two SMAs. Fields `k` and `d`. |
| `ta.linreg(source, length)` | Least-squares fit at the end of the rolling window |
| `ta.pivothigh(source, left, right)`, `ta.pivotlow(source, left, right)` | Strict extreme within the window. The value appears on the confirmation bar, after `right` further candles have closed. |
| `ta.barssince(condition)` | Number of bars since the last true, or missing until one occurs |
| `ta.valuewhen(condition, source, occurrence=0)` | Source at the indicated true occurrence. Zero selects the most recent. |

## Utilities

`math.abs`, `math.min`, `math.max`, `math.round`, `math.floor`, `math.ceil`, `math.sqrt`, `math.exp`, `math.pow`, `math.log`, `math.log10`, `math.sign`, `math.sin`, `math.cos`, `math.tan`, `math.asin`, `math.acos` and `math.atan` follow conventional numeric definitions. Angles are in radians. Constants `math.pi` and `math.e` are scalar. `math.percent(value, other)` calculates value / other × 100. `math.percent_change(value, other)` calculates (value − other) / other × 100. Invalid domains and nonfinite outputs yield `na`.

`isna(value)` and `nz(value, replacement)` work on scalar or series values. `color.rgb(red, green, blue, opacity=100)` accepts channels from 0–255. `color.alpha(color, opacity)` sets absolute opacity from 0–100.

## Charts, alerts and strategies

| Statement | Behavior |
| --- | --- |
| `plot(source, title="", color="#a78bfa", kind="line", width=1, style="solid", opacity=100)` | Line, histogram, or area. Styles include solid, dashed, and dotted. Width is 1–8 and opacity is 0–100. |
| `hline(value, title="", color="#a78bfa", width=1, style="solid", opacity=100)` | Horizontal scalar reference line |
| `plotshape(condition, title="", shape="triangle_up", color="#a78bfa", text="", at=na, opacity=100)` | Triangle up/down, circle, or label. Supply `at` for a custom position, especially in an oscillator panel. Defaults are candle high or low. |
| `fill(upper, lower, title="", color="#a78bfa", opacity=20)` | Fill between two series where both are defined |
| `alertcondition(condition, title, message="")` | Exposes a unique, named alert for opt-in configuration |
| `strategy.entry(id, direction)` | Requests a simulated long or short entry |
| `strategy.close(id, side=na)` | Requests a simulated close of the current position using the same ID. An optional side limits the close to that direction. |

Use `direction.long` or `direction.short`. One position ID is allowed per strategy. Earliest fill is the next eligible candle open. The default reversal policy requires an explicit close. Derivative strategies can opt into next-open reversal. A same-bar conflict between long and short entries leaves the simulator flat. Shorts require a supported derivative market. Stops, targets, leverage, fees and slippage use the existing simulator’s accounting and rules.

Plots use a scalar style per series. Independent plot styles can be expressed as multiple conditional plots. See [confirmed requests](script-requests.md) and [programmable drawings](script-state-and-drawings.md).

## Heartchart Script 1.1 additions

The library has 62 technical-analysis and statistics functions in the ta namespace. Additional rolling statistics require a complete window. Angle, timestamp and string utilities are also available in the editor reference.

| Signatures | Calculation and availability |
| --- | --- |
| ta.correlation(left, right, length), ta.covariance(left, right, length), ta.beta(left, right, length) | Population paired moments. Correlation uses both variances. Beta divides covariance by right-hand variance. Zero denominator yields missing. |
| ta.weighted_mean(left, right, length) | Weighted mean with nonnegative right-hand weights. Zero total weight yields missing. |
| ta.median(source, length), ta.percentile(source, length, percent=50), ta.mode(source, length) | Ordered window statistics. Percentiles interpolate over positions 0 through N−1. Mode breaks ties with the smallest value. |
| ta.rank(source, length), ta.percentile_rank(source, length) | Rank of the current sample in the rolling window with averaged ties. Percentile rank uses the midpoint of tied cumulative mass. |
| ta.zscore(source, length) | Deviation from the population mean in units of population standard deviation. A constant window yields missing. |
| ta.regression(source, length) | Slope, x=0 intercept, and residual standard error as slope, intercept and stderr. The standard error needs at least three values. |
| ta.tr(), ta.dm(length=14), ta.chop(length=14) | True range, Wilder directional indicators plus and minus, and logarithmic choppiness. |
| ta.donchian(length=20), ta.keltner(length=20, atr_length=10, multiplier=2) | High/low range and EMA with ATR bands. Fields upper, middle and lower. |
| ta.momentum(source, length), ta.ulcer(source, length) | Sample difference and root-mean-square drawdown from a rolling peak. Ulcer uses two windows. |
| ta.fisher(length=9), ta.williams(length=14), ta.stochrsi(length=14, window=14, smooth=3, signal=3) | Fisher returns value and trigger. Williams uses the −100 to 0 range. Stochastic RSI returns k and d. |
| ta.kama(source, length=10, fast=2, slow=30), ta.dema(source, length), ta.tema(source, length), ta.zlema(source, length), ta.trix(source, length) | Efficiency-adjusted, double, triple, and lag-compensated exponential smoothing, plus percentage change of the triple EMA. Nested EMA warmup follows its input stages. |
| ta.eom(length=14), ta.ad(), ta.cmf(length=14) | Smoothed range motion per reported volume, cumulative accumulation/distribution, and volume-weighted money-flow pressure. Missing volume remains missing. |
| ta.ao(fast=5, slow=34), ta.rvi(length=14) | Difference of midpoint SMAs and smoothed weighted close–open movement over high–low range. |

Time utilities accept Unix milliseconds and use UTC. time.in_session(timestamp, from_minute, to_minute) uses an inclusive start and exclusive end with overnight support. time.hour, time.minute, time.dayofweek, time.day, time.month, time.year and time.utc_day_start extract fields or boundaries. timeframe.seconds returns nominal interval duration. market.quote, market.tick_size and market.quantity_precision return supplied metadata. price.round accepts an explicit positive tick size. bar.first and bar.confirmed identify the first supplied bar and confirmed bars.

String utilities include str.concat, str.length, str.substring, str.lower, str.upper, str.replace, str.contains, str.index_of, str.tonumber, str.tostring and str.format. Substrings use zero-based start and exclusive end. Replacement uses literal text. Formatting substitutes braces in the supplied template and caps output at 512 characters.
