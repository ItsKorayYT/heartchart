# Order Flow, Footprint and Depth

## 1. Data sources and shared subscriptions

All order-flow features consume the existing exchange hub:

* `ExchangeHub.subscribeTrades()` for normalized live trades;
* `ExchangeHub.trades()` for a bounded recent seed when the provider supports it;
* `ExchangeHub.subscribeBook()` / `book()` for order-book snapshots.

`src/lib/charting/trade-tape.ts` provides a reference-counted `TradeTape` pool
per hub+market. Every footprint, trade-level profile and order-flow panel for
one market shares **one** exchange subscription. Tapes are bounded (20,000
observations, 40,000 dedupe ids) and are discarded when the last observer
closes. No per-indicator WebSocket connections are created.

Trades are de-duplicated by `(time, id)`. A trade with an unrecognized or missing
aggressor side is stored as `unknown`; **no side is guessed from price
direction**. Quantity is the provider-normalized trade size (base units, as
documented on `Trade.size`); when an instrument reports contracts or quote
volume instead, the UI retains the native unit and labels it
(`quantityUnit()`).

## 2. Coverage semantics

Historical trade data is generally not available from the public endpoints used
by Heartchart. The tape therefore reports:

* first/last observed timestamp;
* observation count;
* whether any explicit aggressor side was observed;
* `complete: false` — live accumulation is always partial.

The footprint legend and order-flow panel show the start time and state
"Live-accumulated, incomplete history." Missing history is never invented from
candles.

## 3. Footprint

Settings (`FootprintSettings`): enabled, price grouping (multiples of the
instrument tick), imbalance ratio, stacked-imbalance threshold, volume/delta
display, colour mode, minimum text spacing.

Aggregation:

1. bucket trades into chart-aligned bars (`bucketTrades`);
2. bucket each trade price into `tickSize × priceGrouping` cells;
3. accumulate buy, sell and unknown quantities per cell;
4. compute cell delta = buy − sell, bar totals and bar delta;
5. POC = highest-volume cell (midpoint of the cell);
6. diagonal imbalance:
   * buy imbalance when buy volume at a level ≥ `ratio ×` sell volume one level
     below;
   * sell imbalance when sell volume at a level ≥ `ratio ×` buy volume one level
     above;
7. stacked imbalance counts consecutive imbalanced cells on the same side;
8. the renderer draws sell/buy halves, unknown overlay, imbalance outlines and
   zoom-dependent text (minimum bar spacing). Above 60 px spacing the bar delta
   is also labelled.

Only real trades produce cells. If no trades are available, the legend says so;
no candle-derived footprint is fabricated. The overlay is hidden during replay
and on transformed charts because the price/time mapping would mix live tape and
replay data.

## 4. Order-flow analytics

`src/lib/charting/order-flow-analytics.ts` provides deterministic functions used
by the Flow panel:

* per-bar delta and cumulative delta (`deltaSeries`);
* session reset of cumulative delta;
* deterministic delta divergence over a lookback (`deltaDivergence`);
* rolling aggressor imbalance/delta over a window (`rollingFlow`);
* large-trade filtering (`largeTrades`);
* buy/sell size distribution (`sizeDistribution`);
* aggressor breakdown (`aggressionBreakdown`);
* coverage labels (`coverageLabel`).

The Flow panel shows the live tape coverage, rolling delta/imbalance, buy/sell/
unknown totals, a CVD/delta canvas, size distribution, divergence markers and a
configurable large-trade list. It reuses the existing TAKER/VDELTA/CVD studies
for candle-level reported flow; it does not duplicate those indicator
implementations.

## 5. Order-book depth and heatmap

`src/lib/charting/depth.ts` implements:

* cumulative bid/ask curves around the mid price, with configurable depth range
  and tick grouping;
* spread and spread percentage;
* resting-liquidity imbalance;
* a bounded live `DepthHistory` (max 240 snapshots by default, configurable
  10–1,000; throttled sampling at 50–60,000 ms);
* a heatmap matrix of resting size by price/time bucket.

The Sidebar **Depth** tab reuses the existing book subscription. The heatmap is
accumulated **only after the user enables it**; the panel displays the start time
and sample count. No historical book snapshots are fabricated.

Resting liquidity is explicitly not executed volume. Cancelled orders are not
counted as trades, and the book has no execution information. The separate
footprint/tape is the only source of executed volume.

## 6. Memory and rendering bounds

| Buffer | Bound |
| --- | --- |
| Trade tape | 20,000 observations / 40,000 dedupe ids |
| Footprint bars built per draw | 600 |
| Depth heatmap snapshots | 10–1,000 (default 240) |
| Depth levels per side | 5–500 (default 60) |
| Large-trade list | 30 most recent |
| Order-flow panel bars | 400 footprint bars |

The renderers use debounced canvas redraws (120 ms footprint, 140 ms profiles)
and draw only visible bars/levels. Cumulative depth curves and heatmap cells are
recomputed from stored bounded snapshots on redraw.

## 7. Measured performance

From `tests/unit/charting-performance.test.ts`:

| Operation | Measurement |
| --- | ---: |
| Trade-level profile, 20,000 trades × 40 bins | 6.1 ms |
| Footprint, 20,000 trades, 1h buckets | 11.8 ms |
| Heatmap, 240 snapshots × 80 levels | 12.2 ms |

Browser measurements (four-chart workspace, 390 px mobile) are in
`docs/advanced-charting-integration.md`. Single-run wall-clock numbers are
engineering measurements, not guarantees.

## 8. Unknown aggressors and exchange semantics

* Binance uses `isBuyerMaker`; Bitget uses the explicit side column; Bitfinex
  uses the signed amount. These provider normalisations are unchanged.
* A side that cannot be established remains `unknown` in the tape and is shown
  as a grey footprint overlay and an explicit "Unknown" total.
* The UI never presents unknown quantity as buy or sell.
* Trade quantities are base units when the provider supplies them; contract
  size is not silently applied to trade tape quantities. When the instrument
  metadata says volume semantics are contracts/quote, the UI labels the native
  unit instead of pretending it is base volume.

## 9. Limitations

* Historical footprint records are unavailable; only live-accumulated data is
  shown.
* Some providers expose only a single recent trade or no trade history; the
  panel reports the actual coverage rather than synthesising data.
* Footprint and depth are live-only; replay disables them.
* Depth heatmaps start when enabled; they cannot show earlier book states.
* There is no aggressor inference from candle `buyVolume`; candle-level flow is
  available only through the existing reported-flow studies.
