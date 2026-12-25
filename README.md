<div align="center">
  <img src="public/icon-192.png" width="72" height="72" alt="">
  <h1>Heartchart</h1>
  <p>A multi-exchange charting terminal for spot and perpetual markets.</p>
  <p><strong><a href="https://github.com/ItsKorayYT/heartchart/releases/latest">Download for Windows, Linux &amp; Android</a></strong> · <a href="LICENSE">GPLv3</a></p>
</div>

![Heartchart desktop workspace with a price chart, indicators, and market sidebar](docs/screenshots/desktop-crypto.png)

## Get the app

| Platform | Which download to choose |
| --- | --- |
| **Windows x64** | Choose the setup executable for a guided installation or the standalone executable to run directly. Windows updates use the installer. Neither executable has an Authenticode certificate. |
| **Linux x86_64** | Download the AppImage, run `chmod +x Heartchart_2.1.5_amd64.AppImage`, then launch it from a writable folder. |
| **Android** | Install the release-signed universal APK for ARM64 and x86-64 devices. |

From v2.1.4, open **Settings → Updates** to install the latest signed release. Earlier versions require a manual update. On Android install directly over the production v2.1.3 APK. If you still have the v2.1.2 debug APK, export your data under **Settings → Storage & backups** and save it outside the app before uninstalling. That build uses a different signing certificate. Restore the backup after installing the release APK.

## New in v2.1.5

- Draw smooth, rounded brush strokes with a mouse or touch. New strokes default to 3 px, and existing drawings keep their saved thickness.
- Keep drawing after each stroke, even when using undo or redo. Select the brush again, press Escape, tap Cancel or choose another tool to finish.
- [Development builds](docs/build-performance.md) reuse cached work and limit memory use on 16 GB machines.

See the [changelog](CHANGELOG.md) for all changes.

## Using Heartchart

- Check for signed GitHub Releases in **Settings → Updates**. Automatic checks run daily. Downloads are opt-in.
- Tap to place the crosshair, then drag anywhere on the chart like a touchpad. Lift and reposition your finger without moving the crosshair. Tap again to dismiss.
- Switch instruments and pan vertically without jumping back to the previous price range. Each pane keeps its own scale.
- Run the Linux x86_64 AppImage directly and receive future updates in place.

- On phones, use **Chart**, **Watchlist**, **Markets**, **Draw** and **More**. Open **More** for Screener, Paper Trading, Backtesting, Journal and Settings. Swipe down, tap outside the sheet or use Android Back to dismiss it.
- Swipe the chart toolbar sideways to reach additional controls. Timeframe and chart type menus stay within the visible screen.
- **Auto fit** is purple while the active chart scales prices automatically. Drag vertically on the chart or drag the price axis to switch to manual scaling. Select **Auto fit** to restore automatic scaling and return to the latest candle.

## Inside the terminal

- **Compare markets.** Press **/** to find an instrument across enabled venues. Open up to four panes with independent markets and intervals, then link their crosshairs to compare the same moment. [Market coverage](docs/global-markets.md)
- **Study a chart.** Add indicators, draw price levels, or replay historical candles. The default chart opens on Hyperliquid BTC/USD with hourly candles, a 20-period EMA, and volume. [Analysis tools](docs/expansion.md) · [Indicator reference](docs/indicators.md)
- **Keep your workspace.** Save a named layout with its watchlists and drawings. Use **Application settings → Storage & backups** to move it between installations. [Workspace guide](docs/refinement.md)

## Run locally

Use Node.js 22.12+ or Node.js 24 LTS and npm 11. Install the locked dependencies
and start Vite.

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

Open http://127.0.0.1:4173. The development server supports live editing. The
production build includes the service worker, versioned shell cache, install
icons, fonts and dependency notices.

[Native build and packaging instructions](docs/native-apps.md)

## Reference

<details>
<summary><strong>Deploy to Nginx</strong></summary>

1. Build with `npm ci && npm run build`. Copy the **contents** of `dist/` to the site root. For a local Linux server, run `sudo install -d /var/www/heartchart && sudo cp -a dist/. /var/www/heartchart/`. Publish hashed assets before replacing the entry HTML and service worker during subsequent releases.
2. Configure a standard HTTPS virtual host for the domain and include [deploy/heartchart.nginx.conf](deploy/heartchart.nginx.conf) inside its `server` block. The snippet assumes the app is served at `/`. Retain the standard `mime.types` include in the Nginx `http` block.
3. Run `sudo nginx -t && sudo systemctl reload nginx`. Open the domain and select a market. Only static files are served by Nginx. Browser connections to the public REST and WebSocket hosts of each enabled venue must be reachable: `api.hyperliquid.xyz`, `data-api.binance.vision`, `fapi.binance.com`, `data-stream.binance.vision`, `fstream.binance.com`, `api.bybit.com`, `stream.bybit.com`, `www.okx.com` and `ws.okx.com`.
4. Open the site once online to populate the offline shell and candle cache. On a supported browser, use its install command or Add to Home Screen. Production installation and service workers require HTTPS. Localhost also works for testing.

When a new shell finishes downloading, the terminal offers **Update available · Reload**. Older fingerprinted assets can remain on the server for users finishing an earlier session.

On Windows x64, Linux AppImage and Android, open **Settings → Updates** for signed GitHub Releases. Checks run daily. Downloads are opt-in and installation requires confirmation. See [native release staging and key recovery](docs/native-updates.md).

See [Chart workspace refinement](docs/refinement.md) for pane controls, watchlist and depth settings, and performance measurements. The [analysis tools guide](docs/expansion.md) covers replay, custom timeframes, alerts, the screener, synthetic charts, volume profiles, indicators, and perpetual market analytics.

The [indicator reference](docs/indicators.md) documents formulas, configuration, trade-side data coverage, and confirmed-bar behavior.

</details>

<details>
<summary><strong>Work with charts</strong></summary>

- Click the instrument or press **/** to search markets across every enabled exchange. Filter by exchange, spot/perpetual market type, or favorites; stars add the market to the active watchlist. Results show the pair, venue and market type. Click any watchlist row to chart that market.
- Hyperliquid is the default exchange. Enable or disable venues under **Application settings → Exchanges**. Chart panes, synthetic instruments, and active alerts share subscriptions for the markets they use.
- The timeframe menu lists native and compatible saved custom intervals. Range shortcuts choose a corresponding interval and visible window. Drag to pan, scroll or pinch to zoom, and drag the price axis to scale manually. **Auto fit** restores the price scale and scrolls to the latest candle.
- Add multiple studies under **Indicators**, then open **On chart** to edit periods and colors or remove individual instances. ATR uses Wilder smoothing. VWAP weights bar typical prices by base volume and resets at midnight UTC. Sub-day candles provide intraday VWAP detail.
- Select a drawing tool and place its points on the chart. Drag handles to edit. **Delete** removes a selected drawing. **Ctrl/⌘ Z** and **Ctrl/⌘ Shift Z** undo and redo drawing changes in the current market session. Undo also restores cleared drawings. Drawings are stored per pane and per market identity, so the same symbol on two venues has independent annotations.
- **F** opens chart fullscreen. **Esc** closes menus or cancels a drawing. On phones, **Draw**, **Markets** and **Watchlist** have dedicated controls. Returning from these views preserves the chart instance.
- Watchlist prices use the latest exchange mid, mark or last price available for that instrument. The market header shows the mark price when the venue publishes one and falls back to the traded price otherwise. Recent trades and OHLC values use executed trades. Volume and open-interest values are normalized to quote-currency notional; unavailable values are not invented.
- Spot markets hide funding and open-interest metrics. Perpetual markets show them only when the venue provides them, together with the venue's funding interval.

</details>

<details>
<summary><strong>Workspace controls</strong></summary>

Use **Ctrl/⌘ K** for the command palette. **Layout** opens the chart grid and synchronization controls. Each pane has independent market, timeframe, indicators, settings, and market-specific drawings. Click a pane to target it with the toolbar. A four-chart grid can mix Hyperliquid, Binance, Bybit and OKX markets in any combination. On phones, the selector below the chart switches the visible pane. Linked crosshairs share time. Linked viewports use the overlapping loaded candle history and the chart engine's supported zoom range.

**My workspace** opens named saves. Save as new captures chart configuration, drawings, sidebar size and watchlist selection. **Save** updates the selected named save. The current session also persists between visits. In Application settings you can choose a startup workspace, default exchange, new-chart defaults, shortcuts, display theme and refresh cadence.

The drawing rail's small chevrons open related tools. Use the object manager to name, duplicate, style, hide or lock a drawing. Position drawings take entry, target distance and stop distance in that order and display hypothetical reward/risk. They are visual annotations. Indicator templates capture the study configuration. Click an indicator label for its editor. Moving averages, Bollinger Bands, RSI and MACD support alternative OHLC input sources.

The sidebar supports named watchlists, drag ordering, column sorting and visibility, plus live trades, market details and an on-demand level-2 order book. The details panel reports the venue, market type, base/quote, precision, contract size where it differs from one, funding interval, open interest and venue-specific prices. Drag the divider to resize its sections. Chart settings include per-pane color presets, scales, time zones and data labels. The previous-day reference uses the venue's previous-day price. PNG exports capture a chart or the visible chart layout, and CSV exports include the active chart's loaded candles.

Use **Application settings → Storage & backups** for full local JSON backups and confirmed restore or reset.

</details>

<details>
<summary><strong>Exchanges and data</strong></summary>

The provider layer requests metadata, tickers, candles, recent trades and order
books from each venue and normalizes the result into one instrument model. Market
identities contain the exchange, market type and native symbol:

```
hyperliquid:perp:BTC
hyperliquid:spot:HYPE/USDC
binance:spot:BTCUSDT
binance:perp:BTCUSDT
bybit:perp:BTCUSDT
okx:perp:BTC-USDT-SWAP
```

A single reconnecting socket per exchange and market category serves every pane
and panel. Subscriptions are deduplicated and reference counted. The terminal
handles heartbeats, exponential backoff, stale sockets, offline/online events,
message-rate limits, out-of-order messages, and venue-specific order-book
sequencing. OKX uses separate public and candlestick sockets; Bybit uses separate
spot and linear sockets; Binance USD-M data streams use the current `/market`
route. A failure in one venue does not close or block the others.

Scrolling backward loads earlier pages within each venue's limits: Hyperliquid
5,000 candles per interval, Binance 1,000 (spot) or 1,500 (USDT-M) per request,
Bybit 1,000, and OKX 300 with automatic pagination. Missing candles remain gaps in
the exchange series. A market with less available history may have a shorter
chart. IndexedDB holds retrieved candles under the full market identity; legacy
Hyperliquid candle keys are adopted on first read. Local storage holds the
workspace, market identities, watchlists, studies, appearance, sidebar state and
market-specific drawings.

Hyperliquid user data from earlier releases is migrated on load. Bare symbols such
as `BTC` become `hyperliquid:perp:BTC`; legacy drawing blobs are copied to
market-scoped keys; saved workspaces, watchlists and backups are upgraded. The
original keys are retained, so a rollback does not lose local data.

This release supports spot and perpetual markets from the registered providers
with single, side-by-side, stacked, and four-chart workspaces; five venues are
browser-CORS-restricted and are served through the scoped native HTTPS bridge in
the desktop and mobile apps. Browser data
belongs to the device and origin. The app requires a successful online session
before offline markets and candles become available.

</details>

<details>
<summary><strong>Browser checks</strong></summary>

With Chrome installed, run `npm run test:browser` after the production build.
Playwright starts a preview or reuses the running preview on port 4173. Set
`PW_CHANNEL=msedge` to use Edge. These integration tests access real mainnet data
and need network access. Unit tests run without the exchange.

Browser checks cover live chart updates, market and timeframe switching, drawing
properties, PNG export, editable studies, synchronized layouts, shared
subscriptions, workspace switching, named watchlists, shortcuts, backup recovery,
historical pagination, offline reopening, Chrome installation and touch input. The
multi-exchange suite verifies Hyperliquid spot/perpetual, Binance spot/USDT-M,
Bybit spot/linear and OKX spot/swap markets, filters, live trades and order books,
mixed-exchange four-chart layouts, per-market drawings, exchange settings,
disabled venues and legacy data migration. Screenshots and a headless interaction
timing sample are written under `.qa/`. The layout suite covers 320, 360, 390, 430, 480, 768, 1024,
1440 and 1920 pixels plus landscape.

</details>

<details>
<summary><strong>Implementation</strong></summary>

- `src/lib/exchanges/` contains the provider interface, identity and migration
  helpers, HTTP client, per-venue adapters, order-book reducers and the shared
  exchange hub.
- `src/lib/stream.ts` implements the reconnecting, reference-counted channel
  socket used by all providers.
- `src/lib/market.ts` holds candle primitives, formatting and interval helpers.
  `src/lib/chart-data.ts` adapts historical and streaming data to KLineChart;
  `src/lib/storage.ts` manages candle cache and preference migration.
- `src/lib/workspace.svelte.ts` coordinates discovery, active-market statistics,
  trades and per-pane subscriptions.
- `src/lib/desk.ts`, `studies.ts`, `calculations.ts` and `drawings.ts` implement
  workspaces, indicators, custom studies and drawing history.
- `src/ui/` contains the chart view, market search, exchange settings, indicator
  editor, drawing controls and sidebar. The market and indicator dialogs load on
  demand.
- `scripts/postbuild.mjs` generates the versioned service worker and redistributes
  dependency license notices in `dist/licenses/`.

[Hyperliquid REST reference](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint) · [WebSocket subscriptions](https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/websocket/subscriptions) · [Binance Spot API](https://developers.binance.com/docs/binance-spot-api-docs) · [Bybit v5 API](https://bybit-exchange.github.io/docs/v5/intro) · [OKX v5 API](https://www.okx.com/docs-v5/en/) · [KLineChart data integration](https://klinecharts.com/en-US/guide/data-integration)

</details>

## License

Heartchart is licensed under the [GNU General Public License, version 3 only](LICENSE). Third-party components retain their respective licenses.
