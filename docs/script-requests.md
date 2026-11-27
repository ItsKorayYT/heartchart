# Confirmed data requests

`request.security(symbol, timeframe, expression)` runs a Heartchart Script expression on a second normalized candle series. Use `symbol.current` or a canonical Heartchart key such as `"hyperliquid:perp:ETH"`. Use `timeframe.current` or a literal timeframe such as `"1D"`, `"1h"`, or `"45m"`. `1M` denotes a calendar month. Available derived frames use the same aggregation rules as the chart hub.

The expression sees the requested instrument’s OHLCV, history, timeframe and market metadata. It can use scalar inputs, ordinary expression helpers, and technical-analysis functions. Select a record field inside the expression; a requested expression that returns a record is rejected at compile time because a record cannot be aligned as a one-value-per-bar series. Requests within requested expressions and requested persistent state are unsupported. A request produces a series even when the expression refers to scalar market metadata.

The **Daily Trend Confirmation**, **Daily Support and Resistance**, **BTC and ETH Relative Strength**, **Cross-market Correlation**, and **Spread Mean Reversion** examples are available in the editor.

## Availability and gaps

- A main historical candle can observe data published by its close. A provisional main candle can observe data published by the current evaluation time. A replay or strategy run has an explicit chronological evaluation boundary.
- Requested data uses completed candles in all cases. A daily final close becomes eligible only at that day’s candle end. Date bars on session-based calendars receive an additional conservative day of delay because providers can timestamp the trading date rather than the closing instant.
- Higher and equal intervals carry the most recent confirmed value until the next expected confirmation. If that observation is missing, the result is missing until another observation arrives.
- Lower intervals choose the most recent completed requested candle whose close falls strictly after the main candle opens, and at or before the evaluation time. This is a last-observation join. It preserves gaps and does not synthesize a lower candle or an average.
- The execution clock for a strategy order with requested data must reach the signaling candle’s close before an eligible open can fill the order. Requested instruments supply signals for the single selected execution market.
- Currency comparison and conversion remain explicit. `market.quote` reports the quote currency. Price ratios and spreads use the supplied units. The built-in spread uses two USD-quoted Bitcoin markets.

## Host interface

The host resolves canonical identities through the exchange hub, shares concurrent loads for identical windows, and uses the existing candle cache. Several panes can wait on one load. Leaving a pane or editing a script releases that consumer. The load aborts when its final consumer leaves.

The chart refreshes live requested data at minute boundaries. It adds no per-script WebSocket. Each script can declare up to eight requested expressions, and each pane load fetches up to sixteen market/timeframe datasets. Each dataset is capped at 6,000 rows with up to 600 warmup intervals before the requested primary range, subject to venue coverage and pagination. Earlier lower-frame observations can be missing on very long primary histories. The inspector shows how many requested candles were available at the selected timestamp.

`ChartFeed.rawBars()` provides normalized data before chart transformations. This raw hook and the main feed’s replay filter must be preserved when integrating the advanced charting worktree.
