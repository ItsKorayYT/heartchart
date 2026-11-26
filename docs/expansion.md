# Heartchart analysis tools

> Historical integration record. Provider availability and permissions have since changed. See [the current policy](market-data-policy.md) and [provider audit](provider-audit.md).

## Historical bar replay

Open **Replay** in the chart toolbar or search for it in the command palette. Click a finished candle in any pane, or enter a date and time in your browser's local timezone. The cursor displays UTC and represents the instant through which candles have finished.

Play, pause, step through individual candles, adjust playback speed, or restart at the original cursor. The pane used to start replay drives the clock. Other panes reveal their own candles when they finish by that same cursor. Drawings and chart tools remain available. Exit to resume live updates.

The chart and indicators receive only completed candles through the cursor. The live market summary, tickers, order book, trades, and countdown are hidden while replay is active. Replay uses the exchange's available candle history and can fall back to cached history. Playback pauses when the next available window contains no completed candle.

## Custom timeframes

Open **All timeframes**, enter a positive whole number, and choose minutes, hours, days, or weeks. **Add** saves and opens the timeframe. Star any interval for quick access. Saved intervals and favorites carry across sessions and backups. Existing workspaces keep their selected timeframe.

Heartchart uses native candles when a venue offers the selected interval. Otherwise, it uses the largest compatible native interval and aligns fixed buckets to the UTC epoch, with weekly buckets anchored on Monday. The first open, extrema, final close, and summed volume come from contiguous source candles. Missing source bars leave gaps. A current bucket can appear while it is still forming. Available depth depends on the source interval and venue retention, with up to 5,000 source candles per history request.

## Price alerts

Open the bell in the chart toolbar or watchlist. To prefill a price, open the chart's context menu at the desired level and choose **Create price alert here**. Enabled price thresholds appear as dashed lines. They stay separate from saved drawings.

Price conditions use public trades. Absolute percentage change uses the venue's rolling 24-hour statistic when available. Funding levels are percentages per settlement interval, open interest is in base units, and volume is in the market's quote currency. Recurring alerts rearm when a reading crosses back out of the condition. Readings during a cooldown update the condition without producing a delayed notification.

Heartchart must remain open and connected. Browser sound may require an interaction after reload. Desktop notifications require browser permission. Alert rules and the most recent 500 triggers are stored locally and included in backups. Delivery is muted during historical replay.

## Market screener

Open **Screener** from the workspace navigation. Filter across exchanges, market types, quote currencies, and watchlists, or start from a built-in screen. The **Columns** and **Saved screens** menus keep local preferences. Selecting a market opens it in the active chart. Use the watchlist column to add it to the selected list.

The screener uses venue snapshots already retrieved for discovery and refresh. Loading a row's 24-hour chart requests that market's hourly history on demand. The 24-hour range is the high minus the low as a percentage of their midpoint. It is a range-based volatility measure. Spread is measured in basis points of the midpoint. Funding displays the venue's raw rate and sorts or filters by its linearly scaled 8-hour equivalent. Price, volume, and open-interest amounts are grouped by quote currency when all quotes are shown.

## Synthetic instruments

Use **Synthetic instruments** beside market search or in the command palette. Pick two markets and an operation. Saved instruments can be opened in any pane and included in named workspaces. A definition used by a workspace is protected from removal.

Synthetic charts are lines of matched candle closes. Missing timestamps produce gaps. Cross-venue charts use aligned source intervals, and an incompatible calendar timeframe may be unavailable. Live changes use the two most recent observations for the same bar timestamp. The resulting value has no exact intrabar OHLC or synthetic trading volume, and exports contain only time and value. Different quotes are used as received without currency conversion.

Percentage spread is `100 × (A/B − 1)`. Relative performance is `100 × ((A/B)/(A₀/B₀) − 1)`. The earliest matching closed hourly observation in the seven days before creation sets that instrument's baseline. The series starts at that baseline.

## Volume profile

Open **Volume profile** from More chart actions or the command palette. Visible range follows the viewport. Fixed range uses two candle selections and stays anchored as you pan. An extra fixed-range shortcut is available in the chart context menu. Profile settings and selected boundaries are saved with the pane.

Each candle's base volume is spread uniformly between its low and high. Zero-range candles assign their volume to one bin. The Point of Control identifies the busiest bin. The value area expands from it toward the larger neighboring bin until it contains the selected share. Continuous historical trades at each price are unavailable for the full chart range across providers, so the profile uses candle estimates and shows no synthetic buy/sell split.

The calculation ran at a median of 0.10 ms and a 95th percentile of 0.22 ms for a 5,000-candle, 200-bin sample over 200 runs on the development host. The chart throttles refreshes and reuses the existing distribution when the range and candle values are unchanged.

## Technical studies

The Indicator library includes Supertrend, Ichimoku Cloud, Stochastic RSI, ADX, CCI, MFI, OBV, Donchian Channels, Keltner Channels, HMA, WMA, DEMA, TEMA, Parabolic SAR, Williams %R, ROC, Chaikin Money Flow, and Anchored VWAP. Each instance keeps its own parameters, style, placement, and visibility. Use templates to reuse a set of studies. Lookback-based studies leave their warmup period blank. Ichimoku displays displaced values within the loaded timeline.

Use **Anchor VWAP here** in the chart context menu, or enter a local date and time in the study settings. The calculation weights each candle's typical price by base volume. An explicit anchor requires history through that date. Leaving the anchor blank uses the first loaded candle.

Calculation references include the published [Supertrend](https://www.tradingview.com/support/solutions/43000634738-supertrend/), [Ichimoku](https://www.tradingview.com/support/solutions/43000589152-ichimoku-cloud/), [ADX](https://www.tradingview.com/support/solutions/43000589099-average-directional-index-adx/) and [Hull Moving Average](https://alanhull.com/the-hull-moving-average/) definitions.

## Perpetual market analytics

Open **Market analytics** from the workspace navigation, the chart action menu, or the sidebar's Details tab. View current funding, next settlement where available, current open interest, and 24-hour, 7-day or 30-day history. Toggle either available history into a separately scaled chart pane. Chart panes use a 30-day window and only observations known by each candle's close. Replay panes use historical values through the replay cursor.

Funding history shows settled rates as percentages of the venue settlement interval. The change statistic compares the last two rates on an 8-hour equivalent basis using their observed settlement intervals. Historical open interest uses base units. The most recent observation may also carry separate reported contracts, quote notional, or USD notional. Spot and synthetic instruments have no perpetual analytics.

All four venues provide funding history. Binance, Bybit, and OKX document instrument-level historical open interest. The OKX history endpoint returned data over HTTP but omitted the cross-origin response header in localhost testing. Heartchart reports that restriction and still shows current OKX open interest. Hyperliquid provides current open interest through its public API. Venue retention, browser reachability, request limits, and listing date constrain the history returned.

[Hyperliquid funding history](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals) · [Binance futures market data](https://developers.binance.com/en/docs/catalog/core-trading-derivatives-trading-usd-s-m-futures/api/rest-api/market-data) · [Bybit funding history](https://bybit-exchange.github.io/docs/v5/market/history-fund-rate) · [Bybit open interest](https://bybit-exchange.github.io/docs/v5/market/open-interest) · [OKX funding history](https://www.okx.com/docs-v5/en/#public-data-rest-api-get-funding-rate-history) · [OKX open interest history](https://www.okx.com/docs-v5/en/#trading-statistics-rest-api-get-contract-open-interest-history)
