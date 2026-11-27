# Chart Transformations

This document describes every non-candle representation implemented on the
`feature/advanced-charting` branch. All calculations live in
`src/lib/charting/` and are independent of the indicator registry, exchange
providers and the trading engine.

## 1. Raw versus transformed data

Heartchart keeps two distinct things:

| Concept | Owner | Used for |
| --- | --- | --- |
| Raw market observations | `ChartFeed` (`src/lib/chart-data.ts`), cache, provider hub | paper fills, backtests, alerts, source prices, CSV of the source cache |
| Transformed representation | `transformCandles()` and the canvas renderers | drawing the chart, transformed-series studies, visual analysis |

The chart may display transformed prices, but the trading engine never receives
them. `ChartView` continues to report the raw `Candle` from
`ChartFeed.latest()` to `App.svelte`; paper trading, execution prices, candles
used by the backtester and the order-flow tape all use raw market data.

The chart title carries two explicit badges for transformed types:

* `HEIKIN ASHI · TRANSFORMED` (or the selected type) — the bars are generated.
* `Raw prices used for execution` — the displayed values are not executable.

Trade-level overlays that project raw prices (simulated positions, stops, take
profits) are hidden on transformed charts because the price axis is no longer a
raw-price axis. The paper-trading panel remains available and uses the raw mark
price.

## 2. Heikin Ashi

Settings: `heikinAshi.provisional` (show the forming source candle).

Initialisation, using the first source candle `(o,h,l,c)`:

```text
haClose[0] = (o + h + l + c) / 4
haOpen[0]  = (o + c) / 2
haHigh[0]  = max(h, haOpen[0], haClose[0])
haLow[0]   = min(l, haOpen[0], haClose[0])
```

Recursion for every later candle:

```text
haClose[i] = (o[i] + h[i] + l[i] + c[i]) / 4
haOpen[i]  = (haOpen[i-1] + haClose[i-1]) / 2
haHigh[i]  = max(h[i], haOpen[i], haClose[i])
haLow[i]   = min(l[i], haOpen[i], haClose[i])
```

Source timestamps and source volume are preserved. The final source bar is
marked `provisional` while it is still forming; disabling
`Show provisional candle` drops it and labels the chart "Showing confirmed
candles only." Because the initialisation depends on the first loaded bar, the
series is anchored to the loaded window (documented limitation; see
`docs/advanced-charting.md`).

## 3. Renko

Settings:

* `sizing`: `fixed`, `atr`, `percent`.
* `brickSize`, `atrPeriod`, `atrMultiplier`, `percent`.
* `reversalBricks`: `1` or `2`.
* `source`: `close` (default), `open`, `HL/2`, `HLC/3`, `OHLC/4`.

### Brick size

* Fixed: the configured absolute price.
* ATR: `frozenAtr(first atrPeriod true ranges) × atrMultiplier`. The ATR is
  computed **once from the first warm-up window and frozen for the whole
  series**. Later bars never recalculate confirmed bricks.
* Percent: `first source price × percent / 100`, frozen for the series.

If a fixed size is left at zero, 0.1% of the first source price is used and the
chart note says so (no silent flat/empty chart). The default Point & Figure box
is 0.25% of the first price and can be changed in Chart settings.

### Generation

Only the selected source price is observed. Intrabar highs/lows never generate
bricks, so the chart is explicitly labelled **close-based Renko** and no
intrabar path is invented. One source observation can generate several bricks:

* moving `n` bricks in the current direction emits `n` bricks;
* a reversal requires `reversalBricks × brickSize` beyond the last brick close
  and opens the new column with `reversalBricks` bricks;
* a brick's high/low equal max/min of its open/close (no fabricated wicks).

```
open ───────── close   each brick spans exactly brickSize
high = max(open, close)
low  = min(open, close)
```

Volume and trade count from a source candle are split evenly between the bricks
that candle generated, so total source volume is conserved rather than
multiplied. The latest source candle is excluded until it closes; historical
bricks never retract. The x-axis is synthetic (see §7).

## 4. Range bars

Settings: `rangeBars.range` (absolute price) and `source`.

Range bars need intrabar ordering to be exact. Historical candles do not contain
that ordering, so Heartchart builds a documented **close-based approximation**:

* start at the first source value;
* accumulate observed source values and their min/max;
* when `max − min ≥ range`, close the bar at the observed source price and start
  a new bar at that price;
* at most one bar is emitted per source observation, so a gap is never split
  into invented intermediate bars;
* if a single observation exceeds the range, the bar is wider than the target
  and the note reports that a gap exceeded the range.

Volume and trades are partitioned across the generated bars. The chart legend
says "Close-based approximation" and the current forming bar is not emitted as
a confirmed historical bar.

## 5. Kagi

Settings: `reversalMode` (`fixed` / `percent`), `reversal`, `source`.

Semantics:

* The series starts at the first source value.
* A rising line extends while new source values make new extremes; a falling
  line does the same on the downside.
* A direction change requires a move of:
  * `reversal` price units for `fixed`, or
  * `reversal% × the current extreme` for `percent`.
* The reversal point becomes a new vertex. Segments are emitted between
  vertices.
* Rising (yang) segments are drawn thick; falling (yin) segments are drawn thin.
  This is explicitly documented so the thickness rule is not guessed.
* Volume is not attributed to vertices (Kagi is not a volume representation);
  volume-derived studies are disabled.

## 6. Point & Figure

Settings: `boxMode` (`fixed` / `percent`), `boxSize`, `boxPercent`, `reversal`
(whole boxes), `source`.

* The grid is `floor(price / boxSize)`; chart columns alternate `X` (rising) and
  `O` (falling).
* An X column extends while the source price prints a new box above the column
  high; it reverses when the price falls `reversal` boxes below the column high.
  The O column then fills from one box below the high down to the current box.
* The reverse is symmetric for an O column.
* Columns store their filled integer box levels and are rendered as X/O glyphs
  by the custom canvas layer.
* Source volume is attributed to the column it helped extend; no volume is
  invented. The representation is labelled **close-based** because intrabar
  trade ordering is unavailable.

## 7. Synthetic timestamps and the x-axis

Renko, range bars, Kagi and Point & Figure are observation-ordered
representations, not time series. Generated observations receive monotonic
synthetic timestamps:

```text
generatedTimestamp = max(sourceTimestamp, previousGeneratedTimestamp + 1)
```

The chart x-axis displays `#1`, `#2`, ... (observation order) for these types.
Every generated bar also keeps `sourceTimestamp` and `sourceIndex`, which are
used for tooltips, replay cutoffs and persistence. Drawings stay anchored to
their stored timestamps and remain meaningful, but time-projection tools should
be interpreted against observation order, not elapsed wall-clock time.

## 8. Capability matrix

| Type | Time axis | Indicators | Volume studies | Profiles | Comparisons | Replay | Raw trade overlay | Scripts |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Candles / hollow / OHLC | yes | yes | yes | yes | yes | yes | yes | yes (raw) |
| Line / area / baseline / step / high-low | yes | yes | yes | yes | yes | yes | yes | yes (raw) |
| Heikin Ashi | yes | yes (transformed) | yes | no | no | yes | no | yes (raw) |
| Renko | no | yes (transformed) | no | no | no | no | no | no |
| Range bars | no | yes (transformed) | no | no | no | no | no | no |
| Kagi | no | no | no | no | no | no | no | no |
| Point & Figure | no | no | no | no | no | no | no | no |

Scripts always read raw market candles; the column only says whether a script
can be displayed on that x axis. See `docs/script-integration.md`.

The UI displays the reason whenever a combination is disabled. Nothing is
silently approximated across an unsupported boundary.

## 9. Incremental update strategy

`ChartFeed` keeps a bounded raw history (50,000 bars, shared with Heartchart Script). A transformed type is active over a bounded window and reads the latest 10,000 source bars. On every confirmed live bar it:

1. upserts the raw observation;
2. recomputes the representation;
3. diffs generated observations by timestamp and field values;
4. pushes only additions/changes to KLineChart;
5. reloads the chart if an exchange correction actually retracts a generated
   observation.

Synthetic representations are confirmed-only, so a forming source candle cannot
create and then retract a historical brick. Heikin Ashi updates only its final
provisional bar. Large initial rebuilds (≥500 raw bars) run in a Web Worker via
`transform-async.ts`; the worker is terminated when the request is superseded.
Environments without Worker support use the same synchronous transform as a
fallback, so behaviour is identical.

## 10. Measured performance

Measured on the development workstation with the portable Node 22.23.5 runtime
(`tests/unit/charting-performance.test.ts`). Times are wall-clock, single run,
and include object allocation; treat them as engineering measurements rather
than guarantees.

| Operation | 5,000 bars | 20,000 bars |
| --- | ---: | ---: |
| Heikin Ashi | 6.3 ms | 12.3 ms |
| Renko (close-based) | 5.1 ms | 13.8 ms |
| Range bars | 1.8 ms | 7.2 ms |
| Kagi | 1.9 ms | 4.3 ms |
| Point & Figure | 3.2 ms | 14.5 ms |

Visible-range profile over 1,500 bars × 36 bins: 1.1 ms. Further profile,
footprint and heatmap numbers are in `docs/advanced-volume-profiles.md` and
`docs/order-flow.md`.

## 11. Known limitations

* Historical bricks are anchored to the loaded window. Loading a different
  history window can change the initial ATR/percent brick size or the Heikin
  Ashi until the series settles; confirmed history is never recomputed from
  later ATR values within a window.
* Renko/range/Kagi/P&F are close-derived. They are not tick-accurate.
* Forward paging is disabled for transformed representations because prepending
  older history would re-anchor the transformation. Load a longer interval or
  refresh to extend the window.
* Kagi and Point & Figure disable indicators because their generated
  observations do not form a conventional OHLCV series.
* Heikin Ashi indicators read transformed values; raw execution prices remain
  separate. This is shown in the chart header.
* Hollow candles use KLineChart's `candle_up_stroke` renderer: rising candles
  are hollow and falling candles are filled. Up/down/border/wick colours are
  configurable, but a fully hollow down-candle renderer is not provided because
  it would require replacing KLineChart's candle drawing.
