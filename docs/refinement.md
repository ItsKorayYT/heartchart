# Chart workspace refinement

## Chart controls

Use the expand icon beside a chart number to maximize that pane. Restore grid returns to the same chart instances, including their drawings, zoom, subscriptions and study panels. Immersive chart mode hides the surrounding terminal and works in mobile browsers without native fullscreen. Find it in the chart actions menu or command palette. Exit focus or Escape returns to the workspace.

Hover or focus a study label to configure, hide or remove that study. Touch layouts expose these actions directly. Hiding a separate study releases its vertical space and keeps its configuration. Hovering over candles shows the first plotted figure’s value when KLineChart has calculated it. Drag a study separator to set a per-pane height.

In Chart settings, search by field name or open **Scales & time** to set candle spacing, right-side space and default study height. The default study allocation is 80 pixels. Restoring automatic scale keeps the time window in place. Auto fit also returns to the latest candle. The chart footer provides linear, log and percentage scale selection.

## Interface and markets

Application settings → Appearance controls the interface accent, density, font size and up to three pinned actions. Smaller screens move pins to the chart actions menu. Each chart retains its independent theme and color settings.

Market search prioritizes exact symbol, pair and base-asset matches before prefix and volume ranking. Use the arrow keys and Enter to select a result. Recent keeps the last 20 instrument selections on this device. Favorites, venue and spot/perpetual filters use exchange-qualified market IDs.

The watchlist can filter by symbol, exchange or name. Its optional metric column switches between 24-hour quote volume, funding per venue interval and quote-currency open-interest notional. Click the column heading to sort. Optional session sparklines sample existing quote updates at most every five seconds and keep up to 30 observations per watched market. They start collecting when enabled and do not request historical candles.

The book displays individual size and cumulative base quantity. Depth bars share a scale across bids and asks. Price grouping rounds asks upward and bids downward. Spread always uses the original best bid and ask. The level selector can fit the panel or show up to 50 levels per side, subject to the venue’s available depth. Visual updates coalesce over 80 ms after provider-side integrity checks.

## Verification and limits

The single-chart timing test samples 90 animation frames during wheel input in desktop Chrome at 1440 × 900. The four-chart regression samples 90 frames at 2560 × 1080. Median / 95th-percentile frame intervals were 6.9 / 7.0 ms for one pane and 6.9 / 13.8 ms for four in the final verification run. An earlier four-pane run measured 7.0 / 7.1 ms. The pre-refinement single-chart run was 6.9 / 7.1 ms. These short headless samples characterize this host. They do not establish physical-device performance.

A controlled regression sent four simultaneous requests for an identical historical window. The hub made one provider call. Detaching one consumer left the other three active. Different markets, timeframes, limits or windows remain independent.

A separate Chrome lifecycle check repeatedly opened a four-chart grid and returned to one chart four times. Each return had 10 mounted canvases, 106 event listeners and 2,632 DOM nodes after collection. Used JavaScript heap rose from 6.56 MB before the first cycle to 8.18 MB after the fourth while live data continued arriving. This short run does not establish a long-session memory bound.

Run the production build, unit suite and Playwright suite using the README commands. The browser suite exercises all four live providers, workspace and backup persistence, drawing tools, touch emulation and PWA installation. Captures and timing JSON are written to `.qa/`. Exchange reachability and the venue’s history limits still apply. Restoring a previously hidden pane can position it only within the candles available to that chart. Font sizes for chart axes are independent of interface sizing.
