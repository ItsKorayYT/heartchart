# Heartchart Global Markets

Status: **merged into `master`** (merge commit `87de86a`); originally developed on branch
`feature/global-markets`, based on `master` @ `e8c53cb46008eb276e1a03e4fd3bc634920e26f8`.

This document covers what is actually implemented, what was verified live against
provider endpoints, what needs credentials or licensing, and what remains blocked.
The companion document [`global-markets-integration.md`](./global-markets-integration.md)
lists every changed shared interface, persistence change and integration risk.

Machine-readable verification evidence: [`verification/market-data-verification.json`](./verification/market-data-verification.json)
(generated 2026-11-25 from `scripts/verify-providers.mjs`). Research notes with raw
endpoint probes: [`research/`](./research/).

> Terminology: Heartchart's architecture calls a market-data source a *provider*
> (`ExchangeId`). A provider is either a single exchange or an aggregator that
> serves many listing venues. **Provider ≠ listing exchange ≠ execution venue.**
> Every instrument carries its own `listingExchange`, `mic`, `country`,
> `currency`, `sessionId` and `latency` metadata, and the UI shows all of them.

---

## 1. Integrated providers

| Provider | Kind | Browser access | Credentials | Latency | Verified instruments (2026-11-25) | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Hyperliquid | exchange | direct (CORS `*`) | none | real time | 235 main perps + 178 live HIP-3 markets | main perps, spot, HIP-3 builder perps |
| Binance | exchange | direct | none | real time | 3,756 spot symbols | existing integration preserved |
| Bybit | exchange | direct | none | real time | 499 spot + 946 linear | existing |
| OKX | exchange | direct (origin echo) | none | real time | 1,250 spot + 554 swaps | existing |
| Coinbase | exchange | direct (CORS `*`) | none | real time | 499 online products | REST + Exchange WS |
| Kraken (spot) | exchange | direct (origin echo) | none | real time | 1,436 pairs | REST + WS v2 |
| Kraken Derivatives | exchange | **WS works, REST no CORS** | none | real time | 206 futures/perps | candlesticks via REST chart API (blocked in browser), live via WS |
| Bitget | exchange | direct (CORS `*`) | none | real time | 3,666 spot + 897 USDT perps | REST + WS v2 |
| Gate | exchange | direct (CORS `*`) | none | real time | 2,136 spot + 1,042 USDT perps | REST + WS v4 |
| MEXC | exchange | **no CORS** (restricted) | none | real time | 1,699 spot + 1,180 perps | adapter complete; browser REST blocked, documented |
| KuCoin (spot) | exchange | **no CORS** (restricted) | none | real time | 970 pairs | adapter complete; browser REST + legacy WS blocked, tokenless UTA v2 WS works |
| KuCoin Futures | exchange | **no CORS** (restricted) | none | real time | 730 contracts | same limitation |
| Deribit | exchange | **candle history no CORS; live WS works** | none | real time | 169 crypto futures/perps (215 instruments total) | REST ticker/book/trades/funding OK; candle history browser-blocked, live candles stream over WS |
| Crypto.com Exchange | exchange | direct (origin echo) | none | real time | 968 instruments | REST + WS market v1 |
| Bitfinex | exchange | **no CORS** (restricted) | none | real time | 196 spot pairs + 94 derivatives | correct adapter + fixtures; browser REST blocked, WS works |
| Twelve Data | aggregator | direct (CORS `*`) | **free key required for prices** | delayed / plan dependent | catalogue: 97 venues, 1,399 FX pairs, 32 commodity references; equities/ETFs/indices via provider-side search | browser-direct traditional markets |
| EODHD | aggregator | **no CORS** (blocked) | token required | end of day | fixture-tested adapter only | needs a server proxy; disabled |

Existing providers **Binance, Bybit, OKX and Hyperliquid** keep their original
identities and behavior. `HyperliquidProvider` was extended additively for HIP-3.

## 2. Actual verified exchange / venue coverage

"Supported" below means the provider adapter can discover and chart instruments from
that venue; it does **not** mean Heartchart has a data-distribution license for it.

### Crypto venues (verified live)

Hyperliquid (main perp DEX, spot, 10 HIP-3 namespaces), Binance, Bybit, OKX,
Coinbase, Kraken spot, Kraken Derivatives, Bitget, Gate, MEXC (REST blocked in
browser), KuCoin spot, KuCoin Futures (browser-blocked), Deribit, Crypto.com
Exchange, Bitfinex (browser-blocked). That is **15 crypto venues** with working
adapters; 5 of them are browser-restricted by the venue's own CORS policy (Bitfinex, Kraken Derivatives, MEXC, KuCoin and KuCoin Futures); EODHD's REST host is browser-blocked as well.

### Traditional venues through Twelve Data (browser-direct, free key)

Twelve Data's reference catalogue advertises **97 exchanges** (returned live; MIC,
country and IANA time zone per venue) including NASDAQ, NYSE, NYSE Arca, Cboe,
OTC, gettex/München (`XMUN`), Xetra (`XETR`), Frankfurt, Tradegate, Stuttgart,
Berlin, Hamburg, Hannover, Düsseldorf, London (`XLON`), Euronext Paris/Amsterdam/
Brussels/Lisbon/Milan/Oslo, SIX (`XSWX`), Nasdaq Stockholm/Copenhagen/Helsinki,
Vienna, Madrid, Warsaw, Tokyo (`XJPX`), Hong Kong, Shanghai, Shenzhen, Korea,
Taiwan, Singapore, NSE/BSE India, Toronto, ASX, NZX, B3, JSE and more.

Important honesty constraints:

- Catalogue visibility is **not** price entitlement. Twelve Data's own support
  documentation states that the exchange catalogue includes venues the current
  plan may not serve. The UI labels this provider **DELAYED** and the settings
  panel links to the provider's plan page; it never claims exchange-official feeds.
- Heartchart does not download the full global equity catalogue. Equities, ETFs
  and indices are resolved through debounced provider-side symbol search
  (`/symbol_search`), then registered in the local hub on selection. This keeps
  startup light and respects the provider's rate limits.
- The free/delayed Twelve Data tier is suitable for personal charting. Public
  redistribution or commercial display requires the provider's own licensing.

### EODHD (documented, fixture-tested, browser-blocked)

EODHD's documented exchange-code table covers 40+ venues (`US`, `XETRA`, `F`,
`STU`, `MU`, `BE`, `DU`, `HA`, `HM`, `VI`, `SW`, `LSE`, `PA`, `AS`, `BR`, `LS`,
`MI`, `OL`, `ST`, `CO`, `HE`, `MC`, `WA`, `T`, `HK`, `SS`, `SZ`, `KS`, `TW`,
`SI`, `NS`, `BO`, `TO`, `AX`, `NZ`, `SA`, `JO`, …). The adapter parses the
documented EOD/intraday/real-time shapes and is covered by fixture tests, but
**eodhd.com sends no CORS headers**, so direct browser use is impossible. It is
shipped disabled and documented as "server proxy required".

### gettex (investigated, not enabled)

See section 10.

## 3. Asset classes

| Asset class | Coverage | Providers |
| --- | --- | --- |
| Crypto spot | broad, live | 15 crypto adapters |
| Crypto perpetuals / futures | broad, live | Hyperliquid (+HIP-3), Binance, Bybit, OKX, Bitget, Gate, MEXC, KuCoin Futures, Deribit, Crypto.com, Bitfinex, Kraken Derivatives |
| International equities | search-driven, delayed | Twelve Data (free key); EODHD adapter (proxy only) |
| ETFs | search-driven, delayed | Twelve Data; EODHD adapter |
| Forex | 1,399 pairs listed, delayed | Twelve Data; EODHD adapter; crypto-venue FX-linked HIP-3 perps are labelled separately |
| Precious/industrial metals & energy & agriculture (spot references) | 32 reference instruments | Twelve Data `/commodities` (e.g. `XAU/USD`, `XAG/USD`, `XPT/USD`, `XPD/USD`, `XBR/USD`, energy and agriculture pairs) |
| Cash indices | search-driven | Twelve Data (e.g. `SPX`, `NDX`, `DJI`, `VIX`, `DAX`, `FTSE 100`, `CAC 40`, `Nikkei 225`, `TOPIX`, `Hang Seng`) — resolved through symbol search; not downloaded as a catalogue |
| Futures | not implemented as a live feed | No legitimate keyless/browser-direct derivatives feed was verified. Twelve Data documents some futures access on paid plans; CME/CBOT/COMEX/NYMEX/Eurex/ICE all require licensed feeds. The architecture supports futures metadata (`expiration`, `contractMonth`, `contractMultiplier`, `settlementPrice`, `continuous`, `rollNote`) and the UI/session engine understands them, but **no futures provider is enabled** rather than shipping fabricated contracts. |
| Equity/commodity/index/FX-linked perps | 178 live HIP-3 markets | Hyperliquid HIP-3 |

Every instrument models: provider, listing exchange, execution venue, MIC, native
symbol, display symbol, name, asset class, instrument type, country, trading and
quote currency, exchange time zone, trading sessions, timeframes, data latency,
price/quantity precision, contract multiplier, expiration, ISIN, corporate-action
adjustment status, volume semantics and capabilities. Identity keys are
`provider:type:nativeSymbol`, e.g. `twelvedata:stock:AAPL:XNGS`,
`hyperliquid:perp:xyz:TSLA`, `twelvedata:commodity:XAU/USD`,
`twelvedata:futures:GC`. The same underlying on different venues is therefore a
different instrument, as required.

## 4. Hyperliquid HIP-3

Discovery is dynamic: `{"type":"perpDexs"}` returns the deployed namespaces and the
adapter then loads `{"type":"metaAndAssetCtxs","dex":"<name>"}` for **every**
namespace. Nothing is hardcoded.

HIP-3 namespaces are loaded lazily: on the first search query (or when the
"Perpetuals" filter is used) rather than on every page load, because the fan-out
costs a dozen info requests and venues rate-limit per IP. Results are cached in
the browser for ten minutes (and per tab for five), and a HIP-3 market key from a
saved workspace is resolved on demand with a single namespace request.

Verified live on 2026-11-25:

- 10 deployed namespaces: `xyz` (125 live markets), `para` (33), `io` (19),
  `mkts` (1); `flx`, `vntl`, `hyna`, `km`, `abcd`, `cash` currently have no live
  markets (fully delisted at capture time). Total: **178 live HIP-3 markets**.
- Coin ids are namespace-qualified (`xyz:TSLA`) and preserved verbatim in market
  identity (`hyperliquid:perp:xyz:TSLA`). An equity-linked HIP-3 market can never
  collide with the NASDAQ listing or another HIP-3 deployment.
- Candles, live candle WS, order book, trades, funding (`fundingHistory`,
  hourly) and OI (`openInterest` in asset context) work with namespaced coins.
- Classification uses the venue's own `perpCategories` feed first, then a
  conservative local classifier; unknown underlyings are labelled
  "unspecified asset" rather than guessed.
- The UI labels these `HIP-3 PERP` and the instrument name says
  `equity-/commodity-/index-/fx-linked HIP-3 perpetual`. They are **derivatives
  on a crypto venue**, not listed shares, regulated futures or spot commodities.

## 5. Timeframes

| Provider | Native timeframes | Aggregation |
| --- | --- | --- |
| Hyperliquid (main + HIP-3) | 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 8h, 12h, 1d, 3d, 1w | any larger frame from the largest divisor |
| Binance / Bybit / OKX / Bitget / Gate / MEXC / KuCoin / Crypto.com / Bitfinex / Coinbase / Kraken spot | venue-native set (typically 1m…1w, some with 6h/3d/2d) | derived locally, never a fabricated source bar |
| Kraken Derivatives | 1m, 5m, 15m, 30m, 1h, 4h, 12h, 1d, 1w | derived |
| Deribit | 1m, 3m, 5m, 10m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d | derived |
| Twelve Data | 1m, 5m, 15m, 30m, 1h, 2h, 4h, 1d, 1w, 1M | derived for custom frames; session-anchored |
| EODHD (proxy) | 1m, 5m, 1h, 1d, 1w | derived |

Custom user-defined timeframes remain supported. For session venues the
aggregation is anchored to the exchange's first open of the trading day, so a 4h
equity candle never straddles the overnight close; no rows are invented for closed
periods.

## 6. Historical data limits (documented, not hidden)

- Coinbase: 300 candles per ranged request, 350 default window.
- Kraken spot: 720 OHLC rows per interval.
- Kraken Derivatives: chart endpoint paginates; up to 2,000 rows per page-ish
  window (documented in research notes).
- Binance/Bybit/OKX/Bitget/Gate/MEXC/KuCoin/Crypto.com/Bitfinex: venue caps used
  by the adapters are recorded in each provider's `capabilities.pageSize` and
  `capabilities.history` and shown in Market data settings.
- Hyperliquid: latest 5,000 candles per interval; HIP-3 candle history starts at
  the DEX launch (~2025-11), so short history is real, not a bug.
- Twelve Data: history depth depends on plan and interval (free tier limited);
  the adapter requests at most 5,000 bars per call and says so in settings.
- EODHD: EOD history is the primary dataset; intraday depth depends on plan.

## 7. Real-time vs delayed coverage

The UI never converts one into the other:

- Crypto exchange adapters are live WebSocket feeds where verified (Coinbase
  Exchange WS, Kraken v2, Bitget v2, Gate v4, Deribit JSON-RPC, Crypto.com market
  v1, plus the existing four). Session status never pretends a closed venue is
  disconnected.
- Twelve Data is labelled **DELAYED** everywhere (search results carry a
  `DELAYED`/`LIVE` badge derived from `instrument.latency`, and the footer shows
  `Delayed data`). It has no live streaming in Heartchart; charts use
  request/response polling and say so.
- EODHD is labelled **End of day** and is disabled.
- CORS-restricted adapters are labelled `browser access restricted`; their
  discovery error is shown verbatim in settings instead of a fake empty state.
- Stale cache fallback is shown as `Cached <timestamp>` by the existing chart
  loader; unavailable fields render as `—`, never as `0`.

## 8. Credentials

| Provider | Credential | Where it is stored | Notes |
| --- | --- | --- | --- |
| Twelve Data | `apikey` query parameter | browser `localStorage` under `heartchart.v1.providerCredentials` | Free key from https://twelvedata.com/pricing. Catalogue/search work without it; prices need it. The documented `demo` sandbox key can be entered but only covers trial symbols. |
| EODHD | `api_token` | same local store (adapter disabled) | Confidential token: should live in a server proxy, not a browser. Documented in settings. |
| All crypto exchanges | none | — | Public market data only; no trading, no wallet, no private endpoints. |

Local storage is **not** secure secret storage. Backups deliberately strip
`providerCredentials` so a shared backup cannot leak a key. There is no build-time
secret, no `VITE_*` secret, and no key embedded in the repository.

## 9. Licensing and redistribution

This is a summary; it is not legal advice, and each provider's current terms
prevail. Heartchart's default deployment is a personal-use, client-side terminal.

| Source | Personal use | Commercial display / redistribution | Historical storage | Attribution |
| --- | --- | --- | --- | --- |
| Crypto exchange public APIs (Binance, Bybit, OKX, Coinbase, Kraken, Bitget, Gate, MEXC, KuCoin, Deribit, Crypto.com, Bitfinex, Hyperliquid) | generally allowed under their API terms | most require a data/market-making agreement for public redistribution; do not assume | venue terms apply; Heartchart stores a local chart cache | provider label shown on every chart and search row |
| Twelve Data | free tier is personal-ish with rate limits; plan terms apply | requires appropriate paid plan/license from Twelve Data and exchange entitlements | plan dependent | shown as provider |
| EODHD | personal/private display with account | commercial licence required (sales@eodhistoricaldata.com); EODHD documents that it aggregates OTC/peer data, not exchange feeds | plan dependent | shown as provider |
| J-Quants (JPX) | free plan = ~12-week delay, 2-year history | redistribution not permitted without agreement | limited | catalogue only, not integrated |
| Nasdaq Data Link | — | API v3 endpoints returned **410 Gone** / retired docs (Aug 2026) | — | not integrated |
| gettex / Bayerische Börse AG | MiFID II delayed files for **private use by a natural person only**, no third-party disclosure | needs a bilateral market-data agreement (KDV) with gettex/Bayerische Börse | 24h file retention | not integrated |
| Munich Stock Exchange (XMUN) | separate from gettex | price marketing via Deutsche Börse "Regionalbörsenpaket" | — | not integrated |

Consequences enforced in code:

- No paid subscription or account was created; nothing requires a paid tier to build.
- Restricted/unauthorized feeds stay **disabled** and are documented here.
- Heartchart must not present aggregator data as exchange-official, nor HIP-3
  derivatives as the underlying asset — the labels enforce this.

## 10. gettex investigation

Verified findings (`docs/research/gettex.md` has the full quotes):

- **No public API.** The only documented delayed access is a MiFID II 15-minute
  delayed file service on `erdk.bayerische-boerse.de:8000` (24h retention,
  headerless CSV, UTC stamps). Its terms restrict use to **private use by a
  natural person, no disclosure to third parties**.
- The delayed-data host sends **no CORS headers**, so a browser cannot read it
  directly even for private use.
- Real-time gettex data requires a bilateral agreement / market-data
  distribution contract (contact `marketdata@gettex.de`). gettex itself does not
  charge separate direct fees; licensed redistribution is the constraint.
- **MIC split matters.** gettex = `MUNC`/`MUND`; Börse München floor = `XMUN`,
  `MUNA`/`MUNB`, with separate files and different hours (gettex ~07:30–23:00 CET
  vs XMUN 08:00–22:00). Heartchart's calendar registry therefore has separate
  `de-gettex` and `de-regional` calendars and never relabels Munich floor data as
  gettex trading data.
- Because Twelve Data's catalogue includes `XMUN`, users *can* chart Munich
  exchange-listed instruments through a licensed third-party provider. That data
  is labelled as Twelve Data/Munich, never as gettex.

**To enable gettex for public deployment**, the operator must: (1) sign a
market-data agreement with Bayerische Börse AG for gettex real-time/delayed
distribution, (2) obtain the licensed endpoint/entitlements, (3) run a server-side
proxy (no CORS, private license keys), and (4) update the provider's capability
matrix and attribution. Until then the integration stays disabled and no gettex
feed is shipped.

## 11. Browser connectivity limitations (verified)

| Host | `Access-Control-Allow-Origin` | Browser-direct verdict |
| --- | --- | --- |
| api.hyperliquid.xyz | `*` | ✅ |
| data-api.binance.vision | `*` | ✅ |
| api.bybit.com | echoes origin | ✅ |
| www.okx.com | echoes origin | ✅ |
| api.exchange.coinbase.com | `*` | ✅ (Advanced Trade REST has no CORS; not used) |
| api.kraken.com | echoes origin (simple GETs only; OPTIONS 404) | ✅ |
| futures.kraken.com | **empty** header | ❌ REST; ✅ WebSocket |
| api.bitget.com | `*` | ✅ |
| api.gateio.ws | `*` | ✅ |
| api.mexc.com / contract.mexc.com | **absent** | ❌ |
| api.kucoin.com / api-futures.kucoin.com | **absent** (token POST preflight has no allow headers) | ❌ REST; tokenless UTA v2 WS works |
| www.deribit.com | echoes origin for most endpoints; **`get_tradingview_chart_data` sends none** | ✅ live REST/WS; ❌ candle history |
| api.crypto.com | echoes origin | ✅ |
| api-pub.bitfinex.com | **absent** | ❌ REST; ✅ WebSocket |
| api.twelvedata.com | `*` (preflight 204 + `*`) | ✅ |
| eodhd.com | **absent** | ❌ (server proxy only) |
| erdk.bayerische-boerse.de (gettex delayed) | **absent** | ❌ |

No CORS proxy is used anywhere, and no restriction is circumvented.

## 12. Remaining blockers

1. **gettex** — licensing (market-data agreement) + server proxy; no public API.
2. **EODHD** — browser-blocked by CORS; adapter needs a server proxy (and a
   commercial licence for anything beyond private display).
3. **MEXC / KuCoin / KuCoin Futures / Bitfinex / Kraken Derivatives / Deribit candle history** —
   venue-side CORS blocks browser REST (Deribit only blocks the TradingView candle endpoint;
   ticker/book/trades/funding and the whole live WS feed work). Adapters are complete and
   documented; KuCoin/Bitfinex/Deribit live WebSocket data works where the venue exposes a
   browser-safe socket. A future optional proxy can unlock REST without changing the provider
   interface.
4. **Futures (CME/CBOT/COMEX/NYMEX/Eurex/ICE)** — no verified
   keyless/free browser-direct feed. Shipping fabricated contracts was rejected.
   The data model and session engine already support them.
5. **Corporate actions** — the model supports `adjustment` and multiple price
   series, but no integrated provider currently exposes a documented
   corporate-action feed in the free browser-direct tier. Nothing is fabricated;
   instruments default to `unadjusted` and the UI labels it.
6. **Holiday calendars** — full-day closures are bundled for US, German, UK and
   Japanese venues; other calendars expose session hours with an explicit
   `holiday calendar not bundled` marker instead of assuming every weekday trades.
7. **J-Quants / Nasdaq Data Link** — not viable as browser integrations today
   (auth flow / retired API). Documented instead of integrated.

## 13. Architecture and performance notes

- One shared `ExchangeHub` owns lazy provider discovery; one shared WebSocket per
  provider; channel subscriptions are deduplicated and reference counted.
- Discovery only runs for providers the user enables or touches; full provider
  catalogue loading is an explicit action (market search / settings), bounded to
  four concurrent providers.
- Statistics polling is batched per provider and interval-throttled; no
  per-instrument polling for inactive markets.
- Large catalogues (Twelve Data equities/ETFs/indices) are never downloaded:
  provider-side search is debounced (260 ms), cancellable, cached for 30 s, and
  merged with local results with pagination (`Show more`). Selecting a remote
  result registers it with the hub so charts and watchlists work.
- Sessions, custom timeframe aggregation, replay, volume profile and chart history
  keep working for 24/7 crypto and session-based venues alike.
- No mandatory backend. A future optional proxy would be required only for the
  blocked providers listed above (and for confidential/licensed credentials).

## 14. Official API references

- Hyperliquid: https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api ·
  HIP-3: https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals
- Coinbase Exchange: https://docs.cdp.coinbase.com/exchange/docs/welcome
- Kraken: https://docs.kraken.com/api/docs/rest-api/get-server-time ·
  Derivatives: https://docs.kraken.com/api/docs/futures-api/trading/introduction
- Bitget: https://www.bitget.com/api-doc/common/intro
- Gate: https://www.gate.io/docs/developers/apiv4/en/
- MEXC: https://mexcdevelop.github.io/apidocs/spot_v3_en/
- KuCoin: https://www.kucoin.com/docs-new/introduction
- Deribit: https://docs.deribit.com/
- Crypto.com Exchange: https://exchange-docs.crypto.com/exchange/v1/rest-ws/index.html
- Bitfinex: https://docs.bitfinex.com/docs/introduction
- Twelve Data: https://twelvedata.com/docs · https://twelvedata.com/exchanges
- EODHD: https://eodhd.com/financial-apis/
- gettex: https://www.gettex.de/en/trading/delayed-data/ · Bayerische Börse:
  https://www.boerse-muenchen.de/
- J-Quants: https://jpx-jquants.com/
- Nasdaq Data Link: https://www.nasdaq.com/products/data/data-link/api
- ISO 10383 MIC list: https://www.iso10383.org/

## 15. Verification

> **Historical verification snapshot.** The figures in this section describe the isolated feature branch at merge time. Current HEAD results are recorded in [`final-release-readiness.md`](./final-release-readiness.md).

- `scripts/verify-providers.mjs` probes every documented public endpoint with an
  `Origin: http://127.0.0.1:4174` header and records status, CORS header and
  instrument/candle counts: **31/32 probes passed**; the single failure is the
  intentionally-undocumented gettex delayed host (403, no CORS) which is expected
  and documented above. Evidence: `docs/verification/market-data-verification.json`.
- Unit tests: **141 passing** across 20 files, covering provider normalization
  (fixtures), instrument identity, asset-class metadata, sessions/holidays/DST,
  session-aware aggregation, adjustment/missing-data labeling, delayed-data
  labeling, provider authentication states, search/filtering, HIP-3 category
  mapping, hub on-demand registration and shared-subscription behavior.
- Playwright browser tests: **30 passing** against the isolated production preview
  on `http://127.0.0.1:4174` (the canonical 4173 was never touched).
- Production build: succeeds (Vite + postbuild, `dist/` includes the PWA worker).
- Type checking: `svelte-check` reports 0 errors / 0 warnings.
- Screenshots inspected (desktop 1440×900, mobile 390×844):
  [`screenshots/desktop-crypto.png`](./screenshots/desktop-crypto.png),
  [`screenshots/desktop-global-search.png`](./screenshots/desktop-global-search.png),
  [`screenshots/desktop-hip3.png`](./screenshots/desktop-hip3.png),
  [`screenshots/desktop-market-data-settings.png`](./screenshots/desktop-market-data-settings.png),
  [`screenshots/mobile-crypto.png`](./screenshots/mobile-crypto.png),
  [`screenshots/mobile-market-search.png`](./screenshots/mobile-market-search.png).
- Note on venue rate limits: Hyperliquid limits info requests per IP, so HIP-3
  namespace discovery is lazy (first search / perpetuals filter) and cached for
  ten minutes; this keeps normal browsing and the regression suite under the limit.

## 16. Data-quality semantics

Heartchart distinguishes and displays: real-time, delayed, end-of-day,
historical-only, cached/stale, unavailable (shown as `—`), authentication
required, and subscription required. Instrument latency is metadata, not an
assumption: search rows, the chart footer, the settings matrix and the data-quality
panel all render it from the same value. Aggressor-side trades are shown only where
the venue reports them; otherwise trades are unlabeled rather than assigned a fake
side.
