# Heartchart

A client-side perpetual futures charting terminal for Hyperliquid. Svelte 5 drives the workspace, KLineChart 10 renders the chart, and the browser connects directly to the exchange. The default workspace opens BTC at one hour with a 20-period EMA and volume.

## Run locally

Use Node.js 22.12+ or Node.js 24 LTS and npm 11. Install the locked dependencies and start Vite.

```sh
npm ci
npm run dev
```

To check, build and serve the production PWA locally, run:

```sh
npm run check
npm test
npm run build
npm run preview -- --host 127.0.0.1 --port 4173
```

Open http://127.0.0.1:4173. The development server supports live editing. The production build includes the service worker, versioned shell cache, install icons, fonts and dependency notices.

## Deploy to Nginx

1. Build with `npm ci && npm run build`. Copy the **contents** of `dist/` to the site root. For a local Linux server, run `sudo install -d /var/www/heartchart && sudo cp -a dist/. /var/www/heartchart/`. Publish hashed assets before replacing the entry HTML and service worker during subsequent releases.
2. Configure a standard HTTPS virtual host for the domain and include [deploy/heartchart.nginx.conf](deploy/heartchart.nginx.conf) inside its `server` block. The snippet assumes the app is served at `/`. Retain the standard `mime.types` include in the Nginx `http` block.
3. Run `sudo nginx -t && sudo systemctl reload nginx`. Open the domain and select a market. Only static files are served by Nginx. Client connections to `https://api.hyperliquid.xyz` and `wss://api.hyperliquid.xyz` must be reachable.
4. Open the site once online to populate the offline shell and candle cache. On a supported browser, use its install command or Add to Home Screen. Production installation and service workers require HTTPS. Localhost also works for testing.

When a new shell finishes downloading, the terminal offers **Update available · Reload**. Older fingerprinted assets can remain on the server for users finishing an earlier session.

## Work with charts

- Click the instrument or press **/**  to search discovered native perpetuals. Stars control the local watchlist. Click any watchlist row to chart that market.
- The timeframe menu covers all 14 exchange intervals. Range shortcuts choose a corresponding interval and visible window. Drag to pan, scroll or pinch to zoom, and drag the price axis to scale manually. **Auto fit** restores the price scale and scrolls to the latest candle.
- Add multiple studies under **Indicators**, then open **On chart** to edit periods and colors or remove individual instances. ATR uses Wilder smoothing. VWAP weights bar typical prices by base volume and resets at midnight UTC. Sub-day candles provide intraday VWAP detail.
- Select a drawing tool and place its points on the chart. Drag handles to edit. **Delete** removes a selected drawing. **Ctrl/⌘ Z** and **Ctrl/⌘ Shift Z** undo and redo drawing changes in the current market session. Undo also restores cleared drawings.
- **F** opens chart fullscreen. **Esc** closes menus or cancels a drawing. On phones, **Draw**, **Markets** and **Watchlist** have dedicated controls. Returning from these views preserves the chart instance.
- Watchlist prices use exchange midpoints when available. The market header shows the mark price. Recent trades and OHLC values use executed trades. Volume and open-interest values in the header are denominated in USD. Open-interest notional equals base open interest times mark price.

## Workspace controls

Use **Ctrl/⌘ K** for the command palette. **Layout** opens the chart grid and synchronization controls. Each pane has independent market, timeframe, indicators, settings, and market-specific drawings. Click a pane to target it with the toolbar. On phones, the selector below the chart switches the visible pane. Linked crosshairs share time. Linked viewports use the overlapping loaded candle history and the chart engine’s supported zoom range.

**My workspace** opens named saves. Save as new captures chart configuration, drawings, sidebar size and watchlist selection. **Save** updates the selected named save. The current session also persists between visits. In Application settings you can choose a startup workspace, new-chart defaults, shortcuts, display theme and refresh cadence.

The drawing rail’s small chevrons open related tools. Use the object manager to name, duplicate, style, hide or lock a drawing. Position drawings take entry, target distance and stop distance in that order and display hypothetical reward/risk. They are visual annotations. Indicator templates capture the study configuration. Click an indicator label for its editor. Moving averages, Bollinger Bands, RSI and MACD support alternative OHLC input sources.

The sidebar supports named watchlists, drag ordering, column sorting and visibility, plus live trades, market details and an on-demand level-2 order book. Drag the divider to resize its sections. Chart settings include per-pane color presets, scales, time zones and data labels. The previous-day reference uses the exchange’s `prevDayPx`. PNG exports capture a chart or the visible chart layout, and CSV exports include the active chart’s loaded candles.

Use **Application settings → Storage & backups** for full local JSON backups and confirmed restore or reset.

## Data and persistence

The provider requests `metaAndAssetCtxs` and `candleSnapshot`. A shared WebSocket manages symbol-specific candles, context and trades, plus market midpoints. Reconnects restore subscriptions and reload history. Candles are merged by timestamp and trade count. Superseded market requests are aborted and late responses discarded.

Scrolling backward loads earlier pages within Hyperliquid’s latest 5,000 candles per interval. Missing candles remain gaps in the exchange series. A market with less available history may have a shorter chart. IndexedDB holds retrieved candles. Local storage holds the market, interval, watchlist, studies, appearance, sidebar state and market-specific drawings. Offline status and cache timestamps identify previously received data.

This release supports the native Hyperliquid perpetual universe with single, side-by-side, stacked, and four-chart workspaces. Browser data belongs to the device and origin. The app requires a successful online session before offline markets and candles become available.

## Browser checks

With Chrome installed, run `npm run test:browser` after the production build. Playwright starts a preview or reuses the running preview on port 4173. Set `PW_CHANNEL=msedge` to use Edge. These integration tests access real mainnet data and need network access. Unit tests run without the exchange.

Browser checks cover live chart updates, market and timeframe switching, drawing properties, PNG export, editable studies, synchronized layouts, shared subscriptions, workspace switching, named watchlists, shortcuts, backup recovery, historical pagination, offline reopening, Chrome installation and touch input. Screenshots and a headless interaction timing sample are written under `.qa/`. The layout suite covers 360, 390, 768, 1024, 1440 and 1920 pixels plus landscape.

## Implementation

- `src/lib/market.ts`, `stream.ts` and `workspace.svelte.ts` handle exchange data, subscription lifecycle and batched UI updates.
- `src/lib/chart-data.ts` adapts historical and streaming data to KLineChart. `storage.ts` manages the candle cache and preferences.
- `src/lib/chart-tools.ts`, `studies.ts` and `calculations.ts` implement chart styling, indicator configuration, custom studies and drawing history.
- `src/ui/` contains the chart view, market search, indicator editor, drawing controls and sidebar. The market and indicator dialogs load on demand.
- `scripts/postbuild.mjs` generates the versioned service worker and redistributes dependency license notices in `dist/licenses/`.

[Hyperliquid REST reference](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) · [WebSocket subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions) · [KLineChart data integration](https://klinecharts.com/en-US/guide/data-integration)
