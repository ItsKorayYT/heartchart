# Heartchart

Heartchart is a browser-based charting workspace for free market data. The current release opens the ECB EUR/USD daily reference series. Search offers the ECB’s published bilateral EUR reference rates with source attribution and a daily publication label.

See [available coverage](docs/exchanges.md), the [market-data policy](docs/market-data-policy.md) and the [provider audit](docs/provider-audit.md).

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
npm run test:browser
npm run preview -- --host 127.0.0.1 --port 4173
```

Open http://127.0.0.1:4173. The development server supports live editing. The
production build includes the service worker, versioned shell cache, install
icons, fonts and dependency notices.

## Deploy to Nginx

1. Build with `npm ci && npm run build`. Copy the **contents** of `dist/` to the site root. For a local Linux server, run `sudo install -d /var/www/heartchart && sudo cp -a dist/. /var/www/heartchart/`. Publish hashed assets before replacing the entry HTML and service worker during subsequent releases.
2. Configure a standard HTTPS virtual host for the domain and include [deploy/heartchart.nginx.conf](deploy/heartchart.nginx.conf) inside its `server` block. The snippet assumes the app is served at `/`. Retain the standard `mime.types` include in the Nginx `http` block.
3. Run `sudo nginx -t && sudo systemctl reload nginx`. Open the domain and select a reference series. Only static files are served by Nginx. Browsers fetch the ECB Data Portal directly at `data-api.ecb.europa.eu`.
4. Open the site once online to install the offline shell. Production installation and service workers require HTTPS. Localhost also works for testing.

The service worker automatically activates once the new shell is ready. The policy update refreshes tabs using a pre-policy shell. Keep older fingerprinted assets during the rollout so existing tabs can finish loading.

See [Chart workspace refinement](docs/refinement.md) for pane controls, watchlist and depth settings, and performance measurements. The [analysis tools guide](docs/expansion.md) covers replay, custom timeframes, alerts, the screener, synthetic charts, volume profiles, indicators, and perpetual market analytics.

The [indicator reference](docs/indicators.md) documents formulas, configuration, trade-side data coverage, and confirmed-bar behavior.

## Work with reference rates

- Click the market name or press **/** to search by pair or currency name. The result shows the provider, instrument type and publication cadence. Star a series to add it to the active watchlist.
- Select a time span or **All** for the published history. Move the pointer across the line or focus it and use the arrow keys to inspect a published rate and its date.
- **Layout** opens the workspace grid. Each pane has its own market. On phones, the selector below the chart switches the visible pane.
- Saved markets from retired feeds retain their identities. Choose a replacement from the unavailable pane. The original market’s drawings, watchlist entries and alert history stay in local storage.

## Workspace controls

Use **Ctrl/⌘ K** for the command palette and **My workspace** for named saves. Application settings let you choose a startup workspace, chart defaults, shortcuts, theme and refresh cadence. **Storage & backups** exports and restores local user data. Legacy provider credentials and retired market-data catalogs are removed during migration and excluded from backups.

Heartchart keeps the candle chart engine, all 62 indicators, drawings, replay, custom timeframes, order flow, volume profiles, synthetic charts, alerts and shared WebSocket infrastructure. Those features need data with the corresponding capabilities. ECB reference rates use a dedicated line renderer and provide a single observation per working day.

## Browser checks

Run `npm run test:browser` after the production build with Chrome installed. Playwright tests the production preview on port 4173 and an isolated chart fixture build on port 45173. Set `PW_FIXTURE_PORT` if the fixture port is busy. The fixture project exercises charting features with deterministic local candle, trade and book messages. It uses no retired exchange endpoints. Playwright records screenshots and frame timing samples under `.qa/`.

Use `node scripts/verify-providers.mjs` with the production preview running to check the ECB catalog and history using real Chrome requests.

## Implementation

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
