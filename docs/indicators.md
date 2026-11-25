# Heartchart indicators

Open **Indicators** to search by name, symbol, or calculation terms. The category menu includes Trend, Momentum, Volume, Volatility, Statistics, Order flow, Support and resistance, Market structure, and Crypto analytics. Crypto analytics opens the existing funding and open-interest controls for the active perpetual market. The library describes each study and explains when its input is unavailable.

**On chart** lets you configure, hide, or remove individual instances. Where applicable, the settings include source, placement, line color and width, stroke, individual series colors, fill color and opacity, reference thresholds, and labels. Threshold lines are visual references. Use **Restore defaults** on an instance or **Templates** to save and apply a complete set. Favorites and study settings are local to the browser and travel with Heartchart backups.

## Trend

| Study | Calculation |
|---|---|
| Aroon | `100 × (length − bars since the extreme) / length`, using the latest tied high or low across the current candle and preceding lookback. |
| Aroon Oscillator | Aroon Up minus Aroon Down. |
| Choppiness Index | `100 × log(sum of true ranges / high–low span) / log(length)`. A flat range has no result. |
| Chandelier Exit | Highest high minus ATR multiples and lowest low plus ATR multiples. Uses Wilder smoothing and rolling levels. |
| Moving Average Ribbon | Six independently configurable lookbacks using a shared SMA, EMA, linearly weighted MA, or Wilder average and one selected price source. |
| Linear Regression Channel | The endpoint of a rolling least-squares fit plus or minus the selected multiple of the population deviation of its residuals. |

## Momentum

| Study | Calculation |
|---|---|
| True Strength Index | Double EMA of price changes divided by double EMA of absolute changes, multiplied by 100. The signal is an EMA of TSI. |
| Connors RSI | Mean of Wilder RSI of price, RSI of the signed streak of price moves, and the percentage of preceding one-bar returns strictly below the latest return. |
| Fisher Transform | Positions the selected source within its high–low lookback, smooths it using weights 0.66 and 0.67, limits the transformed input to ±0.999, and applies the log transform with half of the prior output. Trigger is the preceding Fisher value. |
| TRIX | Percentage change of KLineChart’s triple EMA. The signal averages valid rates only, starting after two triple EMA samples exist. |
| Squeeze Momentum | A squeeze marker appears when Bollinger Bands fit inside a Keltner envelope using EMA and Wilder ATR. A second marker shows when both Bollinger bands are outside. The histogram fits a regression to the source minus the average of its rolling SMA and the midpoint of the high–low range. |

## Volatility and statistics

| Study | Calculation |
|---|---|
| Historical Volatility | Population standard deviation of log returns × square root of samples per year × 100. Auto uses a 365-day crypto calendar and 12 samples per year for monthly candles. Requires positive prices. |
| Z-Score | Source minus rolling mean, divided by population standard deviation. |
| Bollinger Band Width | Band width divided by the absolute center, expressed as a percentage. |
| Bollinger %B | `(source − lower band) / band width`. Uses a 0–1 scale and may extend outside that range. |
| ATR Percentage | Wilder ATR divided by the absolute close, multiplied by 100. |
| Standard Deviation | Rolling population standard deviation of the selected source. |

## Volume and order flow

Session VWAP is a cumulative base-volume-weighted mean of the selected source. The default source is typical price `(H + L + C) / 3`. Optional 1σ, 2σ, and 3σ bands use the same volume-weighted population variance. Existing saved VWAP studies with an empty parameter list keep the center line. Relative Volume compares the completed candle’s volume with the mean of the preceding N completed candles, excluding itself.

Binance spot and USDⓈ-M candles supply a taker-buy base-quantity field in historical and streaming data. The difference between reported total base volume and taker-buy base volume gives taker-sell volume. Custom buckets keep the side quantity only when every source candle reports it. A venue cache written before the taker field was added may have gaps until its candles are refreshed.

Hyperliquid, Bybit, and OKX use observed public trades for live order flow. Heartchart shares each market stream, deduplicates trade IDs, discards the first partial interval, and shows a completed bucket only when observed buy plus sell quantity reconciles to the venue’s reported candle volume. OKX swap trade sizes are converted from contracts to base units. Gaps, disconnects, and a venue’s trade coverage can leave blanks. The live collector belongs to the open chart session. Historical replay uses only embedded venue-reported taker data, which is currently available from Binance.

**Taker Buy/Sell Volume** plots both sides and draws sells below zero for visual separation. **Volume Delta** is buy minus sell. **Cumulative Volume Delta** sums delta within the selected session and resets on a session boundary or a data gap. Missing side data remains blank. A reported zero remains distinct from missing data.

## Support and resistance

Session time uses an IANA timezone and local start time. The default is midnight UTC. Weeks start Monday and months start on day one. Prior-period studies require uninterrupted candles covering the entire preceding session. Candles spanning a chosen boundary leave that period unsupported, including some custom timeframes and local-time combinations.

| Study | Calculation |
|---|---|
| Classic Pivot Points | Prior `P = (H + L + C) / 3`. R1 and S1 reflect the prior low and high about P. Higher levels use ±1, ±2, and ±3 prior ranges. |
| Fibonacci Pivot Points | Classic P ± 0.382, 0.618, and 1.0 times prior range. |
| Camarilla Pivot Points | Prior close ± `1.1 × range` divided by 12, 6, 4, or 2. R5 is `close × high / low` and S5 reflects R5 about the close. |
| Woodie Pivot Points | `P = (previous H + previous L + 2 × current open) / 4` with Woodie support and resistance levels. |
| Central Pivot Range | Classic P, the prior high–low midpoint, and its reflection about P, ordered from bottom to top. |
| Previous Day, Week, or Month High and Low | Carries forward extrema from the complete preceding period. |
| Session Open, High and Low | The current session’s opening price and extrema from completed candles since the selected boundary. |

## Market structure

- **Fair Value Gaps** compare the first and third candles of a contiguous three-candle window. A bullish gap exists when the third low exceeds the first high. A bearish gap exists when the third high is below the first low. Heartchart tracks the latest zone per direction. A zone expires after its configured age or is removed on first wick touch, close into the gap, or full wick fill. The minimum size is a percentage of the first boundary.
- **Swing Highs and Lows** require a strict extremum relative to both the configured left bars and the configured right bars. A label first appears on the confirmation candle. Higher and lower classifications compare consecutive confirmed swings on the same side. Equal levels use an absolute difference expressed as a percentage of the previous swing level.
- **Break of Structure** marks the first close beyond an unbroken confirmed swing in the established direction, plus the first break that establishes a direction. **Change of Character** marks a close beyond an unbroken swing that reverses that direction. Each confirmed swing can break once.

These are descriptive rules. The chart can show all history or a configured number of recent bars. Event markers remain visible when zoomed out. Text labels are spaced to reduce overlap, and hovering a candle can show its event labels. Confirmed events have no look-ahead and appear at the confirmation candle. The same rules apply during replay.

## Accuracy and performance

The new studies use completed bars. The forming candle stays blank until the bar closes and the chart receives a data update. Rolling and structural calculations restart after a candle gap. Insufficient history and undefined divisions stay blank. Synthetic instruments expose close-based measures. Studies that require genuine OHLC extremes or traded volume are unavailable on them.

Heartchart shares completed results across identical instances within a chart, reuses session classifications, and reuses results on forming-candle ticks. Order-flow buckets update incrementally as trades arrive. No study-count limit is imposed.

References for the selected conventions and data fields include [Pivot Points Standard](https://www.tradingview.com/support/solutions/43000521824-pivot-points-standard/), [Connors RSI](https://www.tradingview.com/support/solutions/43000502017-connors-rsi-crsi/), [LazyBear’s Squeeze Momentum](https://www.tradingview.com/script/nqQ1DT5a-Squeeze-Momentum-Indicator-LazyBear/), [Binance futures market data](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data), [Hyperliquid subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions), [Bybit public trades](https://bybit-exchange.github.io/docs/v5/websocket/public/trade), and [OKX API](https://www.okx.com/docs-v5/en/).
