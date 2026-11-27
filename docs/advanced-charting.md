# Advanced Charting

Advanced Charting is part of the canonical Heartchart application (branch
`master`, production preview port **4173**). It was developed on
`feature/advanced-charting` in an isolated worktree and integrated at merge
commit `2b92e6b`; the worktree is retained only until the final integration is
verified. Heartchart Script 1.1 is developed in the same canonical checkout, so
the capabilities below are additive to the script feature set.

## 1. Feature map

| Area | Implementation | UI |
| --- | --- | --- |
| Chart transformations | `src/lib/charting/transforms.ts` | Chart type menu, Chart settings → Chart type |
| Custom renderers | `src/ui/charting/CustomSeries.svelte` | Kagi, Point & Figure, baseline, step, high-low |
| Chart settings | `src/lib/charting/settings.ts` | `ChartSettings.svelte` → Chart type |
| Comparison overlays | `src/lib/charting/comparison.ts`, `src/ui/charting/ComparisonOverlay.svelte` | `Compare` toolbar button, `ComparisonSettings.svelte` |
| Session / anchored / trade profiles | `src/lib/charting/profiles.ts`, `src/ui/charting/ProfilesLayer.svelte` | Volume profile dialog, chart context menu |
| Footprint and order-flow analytics | `src/lib/charting/footprint.ts`, `order-flow-analytics.ts`, `trade-tape.ts` | Flow button, Footprint toggle, chart overlay |
| Depth / heatmap | `src/lib/charting/depth.ts`, `src/ui/charting/DepthPanel.svelte` | Sidebar → Depth tab |
| Drawing tools | `src/lib/drawings.ts`, `src/ui/DrawingTools.svelte` | Drawing rail fly-outs |

## 2. Chart types and settings

Native KLineChart capabilities are used where they are reliable:

* solid candles, hollow candles (`candle_up_stroke`), OHLC bars, line, area.

Custom canvas renderers are used where KLineChart has no equivalent:

* Kagi, Point & Figure, baseline, step line, high-low.

Chart-type-specific settings are stored per pane in `Pane.charting`
(`ChartingSettings`). They are validated by `parseCharting()` and persisted with
workspace snapshots. Settings include brick size, ATR period/multiplier,
reversal amount/mode, percentage thresholds, calculation source, confirmed
versus provisional rendering (Heikin Ashi), hollow/up/down/border/wick colors,
baseline price and fills, bar/step widths, and the indicator source policy note.

The four-chart layout keeps an independent `charting` object per pane. Switching
one pane never changes another pane's representation.

## 3. Raw/transformed separation

The full transformation contract is in `docs/chart-transformations.md`. The
essential rules are:

* `ChartFeed` keeps **one raw history array** shared by Heartchart Script and the
  transformation pipeline. Scripts read the raw array (up to 50,000 bars);
  transformations read a bounded 10,000-bar tail of the same array. Live and
  replay bars update it through one `accept()` path, so the raw history, the
  displayed representation and script invalidation can never disagree.
* Large initial transformations run in a cancellable Web Worker with a
  synchronous fallback.
* `App.svelte` receives the raw latest candle from `ChartView` and uses it for
  paper trading, alerts and the trading overlay.
* Heartchart Script always reads raw market candles. Time-axis representations
  (including Heikin Ashi, which keeps source timestamps) may display script
  output; Renko, range bars, Kagi and Point & Figure disable scripts with a
  visible note because their x axis is observation order. See
  `docs/script-integration.md`.
* Trade levels and simulated fills are hidden on transformed charts because the
  price axis is transformed. The paper-trading panel still shows and executes
  at raw mark prices.
* Comparison overlays and volume profiles are disabled on transformed charts
  with a visible explanation; they would otherwise silently mix raw and
  transformed prices.
* Exports use the currently displayed series; the chart header explicitly says
  it is transformed. For transformed types the CSV action exports the **raw
  source candles** (filename suffix `-source`) instead of generated bricks. PNG
  export uses KLineChart's built-in picture API and therefore captures the
  candles/custom KLineChart overlays but not the separate canvas analytics
  layers (comparison lines, profiles, footprint); use the browser screenshot for
  those layers.

## 4. Indicator source policy

| Representation | Studies read | Why |
| --- | --- | --- |
| Raw candles, hollow, OHLC, line, area, baseline, step, high-low | Raw market series | The displayed data list is the raw series |
| Heikin Ashi | Displayed transformed series | Raw timestamps survive; execution prices remain separate |
| Renko, range bars | Displayed transformed series; volume studies disabled | Volume is apportioned across generated bars |
| Kagi, Point & Figure | Disabled | No conventional OHLCV series or volume ownership |

No existing study behaviour changed for raw charts. The only changes are
explicit user selection of a transformed chart type, with the policy displayed
in Chart settings and the chart header.

## 5. Drawing tools

The existing 19 tools are preserved. The following were added (see the drawing
test `tests/browser/advanced-drawings.spec.ts`):

* Fibonacci time zones, Fibonacci fan, trend-based Fibonacci extension.
* Gann fan.
* Andrews' pitchfork.
* Regression channel (computed over the bars inside the two anchor points).
* Anchored VWAP (running VWAP from the anchor to the latest bar).
* Anchored volume profile (estimated candle distribution from the anchor).
* Elliott Wave labels.
* Price/time projection.
* Support/resistance zone.
* Brush/freehand (continuous drawing).
* Callout.
* Measured move (price and time projection from two anchors).

Colour, line style, width, opacity, labels, locking, visibility, duplication,
undo/redo and persistence use the existing `DrawingBook` pipeline. Magnet/snap
modes continue to work. Transform charts preserve the stored timestamps/values,
so drawings remain anchored; time-projection tools are only meaningful on
time-based representations.

## 6. Comparison overlays

`ComparisonSpec` supports raw price, percent performance and indexed (100)
performance; primary/shared/independent scales; normalization start timestamp;
colour, width, visibility and ordering.

* Overlays can use instruments from any enabled exchange.
* Missing observations are **not forward-filled**; lines break at gaps.
* Different quote currencies produce an explicit warning. Nominal price
  comparison across currencies is refused in the UI; percent/indexed comparison
  is allowed and labelled.
* Shared hub subscriptions/caching are reused; no new provider connections are
  created per overlay.
* Configuration is persisted in `Pane.comparisons` and validated by
  `parseComparisons()`.

## 7. Rendering architecture

```
ChartFeed (raw candles, replay, live)
   │
   ├─ transformCandles() ──► KLineChart data list (native candles or hidden
   │                         series for custom renderers)
   ├─ raw candle callback ──► App (paper trading, alerts)
   └─ series snapshot ─────► ChartView
                               ├─ CustomSeries.svelte (Kagi/P&F/baseline/step/high-low)
                               ├─ ComparisonOverlay.svelte
                               ├─ ProfilesLayer.svelte
                               └─ FootprintOverlay.svelte
```

All overlays are plain canvas layers positioned over the KLineChart plot. They
use `chart.convertToPixel` for price/time mapping and subscribe to
`onVisibleRangeChange`, `onZoom`, `onScroll`, `onPaneDrag` and a `ResizeObserver`.
Rendering is debounced (40–140 ms) and uses device-pixel-ratio-aware canvases.
No custom renderer replaces the chart engine.

## 8. Interaction and mobile

* Chart type picker: grouped native/transformed types, chart-specific settings
  in Chart settings.
* Compare button and modal; mobile management is the same responsive component.
* Volume profile modal includes session, anchored and trade settings; anchored
  profiles can be created from the chart context menu.
* Flow button opens order-flow analytics; footprint is toggled in the profile
  dialog.
* Depth/heatmap is a Sidebar tab.
* Keyboard shortcuts, undo/redo, magnet and existing tool states are preserved.
* On small screens the chart toolbar scrolls horizontally and hides secondary
  labels; Chart settings and the comparison manager remain usable.

## 9. Persistence and compatibility

`Pane` gains optional `charting`, `comparisons`, `profiles` and `footprint`.
`validateDesk()` sanitizes each with a dedicated parser. Missing fields keep
existing workspaces valid; unknown fields are ignored. Presets still store
`Appearance`; per-pane chart settings are independent.

No raw trade history is written to `localStorage`. The trade tape is bounded
in memory (20,000 observations) and is rebuilt from the live subscription.

## 10. Verification

* Unit tests: `chart-transforms.test.ts`, `comparison.test.ts`,
  `profiles.test.ts`, `footprint.test.ts`, `depth-heatmap.test.ts`,
  `charting-performance.test.ts` (49 charting tests), plus the integrated
  `replay-integration.test.ts`, `charting-resources.test.ts` and
  `feature-inventory.test.ts` suites.
* Browser tests: `advanced-charting.spec.ts`, `advanced-analysis.spec.ts`,
  `advanced-drawings.spec.ts`, `charting-performance.spec.ts`,
  `mobile-charting.spec.ts` (5 charting scenarios), plus `integration.spec.ts`
  for script/chart/paper-trading combinations.
* The combined application has **650 unit tests** (54 files) and **59 browser
  scenarios**, all passing after integration. See
  `docs/final-integration-report.md` for the final verification run.

See `docs/advanced-charting-integration.md` for the exact commands, measured
results and integration risks.
