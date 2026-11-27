# Supported exchanges

Heartchart's authoritative registry contains **17 market-data providers**
(15 keyless crypto venues plus the credential-gated Twelve Data and EODHD
aggregators); see [`global-markets.md`](./global-markets.md) and the current
per-provider matrix in [`final-release-readiness.md`](./final-release-readiness.md).
This page documents the four browser-direct venues that shipped with the original
charting foundation in detail. No API keys, account authentication, wallet
connection or order execution are used for these four venues.

| Venue | Spot | USDT-margined perpetuals | Notes |
| --- | --- | --- | --- |
| Hyperliquid | HIP-1 spot pairs | Native perps | Default venue; hourly funding |
| Binance | USDT / USDC / FDUSD / USD1 / USD spot pairs | USDT-M perpetuals | USD-quoted spot pairs only |
| Bybit | USDT / USDC spot pairs | Linear USDT perpetuals | Spot accepts at most 10 stream args per subscribe message |
| OKX | USDT / USDC spot pairs | Linear USDT swaps | Candles use a separate WebSocket endpoint |

## Market identity

Every instrument has a stable identifier of the form
`exchange:marketType:nativeSymbol`:

```
hyperliquid:perp:BTC
hyperliquid:spot:HYPE/USDC
binance:spot:BTCUSDT
binance:perp:BTCUSDT
bybit:spot:BTCUSDT
bybit:perp:BTCUSDT
okx:spot:BTC-USDT
okx:perp:BTC-USDT-SWAP
```

The exchange and market type are part of the key, so identical native tickers on
different venues or in different market types never collide. Panes, watchlists,
drawings, workspaces, candle cache entries and WebSocket subscriptions all use
this identity.

Hyperliquid spot pairs use the readable `BASE/QUOTE` name in the identity. The
public API addresses non-canonical pairs as `@<spotIndex>`; that native API symbol
is stored separately on the instrument and used for REST/WebSocket requests.

Legacy releases stored bare Hyperliquid symbols such as `BTC`. They are migrated
to `hyperliquid:perp:BTC` when local storage, saved workspaces, watchlists,
drawings or backups load. Old drawing blobs are copied to market-scoped keys and
the original keys are left intact. IndexedDB candle caches written under
`BTC/1h` are adopted when the new `hyperliquid:perp:BTC/1h` key is first read.

## Endpoints used

| Venue | REST | Public WebSocket |
| --- | --- | --- |
| Hyperliquid | `POST https://api.hyperliquid.xyz/info` | `wss://api.hyperliquid.xyz/ws` |
| Binance Spot | `https://data-api.binance.vision/api/v3/*` | `wss://data-stream.binance.vision/stream` |
| Binance USDT-M | `https://fapi.binance.com/fapi/v1/*` | `wss://fstream.binance.com/market/stream` |
| Bybit | `https://api.bybit.com/v5/market/*` | `wss://stream.bybit.com/v5/public/spot`, `.../linear` |
| OKX | `https://www.okx.com/api/v5/*` | `wss://ws.okx.com:443/ws/v5/public`, `.../business` |

Current official documentation:

- Hyperliquid: <https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api>
- Binance Spot: <https://developers.binance.com/docs/binance-spot-api-docs>
- Binance USD-M futures: <https://developers.binance.com/docs/derivatives/usds-margined-futures>
- Bybit v5: <https://bybit-exchange.github.io/docs/v5/intro>
- OKX v5: <https://www.okx.com/docs-v5/en/>

The Binance USD-M market-data stream is served from the routed `/market` path.
The unrouted `/ws` path used by older integrations did not deliver kline or trade
events during verification, so Heartchart uses `/market/stream`.

## Capability matrix

| Capability | Hyperliquid | Binance Spot | Binance USDT-M | Bybit Spot | Bybit Linear | OKX Spot | OKX Swap |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Dynamic discovery | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| REST historical candles | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| WebSocket candle updates | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Market price / 24h stats | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| REST recent trades | No | Yes | Yes | Yes | Yes | Yes | Yes |
| WebSocket trades | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| REST order book | No | Yes | Yes | Yes | Yes | Yes | Yes |
| WebSocket order book | Yes | Yes | Yes | Yes | Yes | Yes | Yes |
| Funding rate | Perps | — | Yes | — | Yes | — | Yes |
| Open interest | Perps | — | Yes | — | Yes | — | Yes |
| Historical limit | Latest 5,000 bars | 1,000/request | 1,500/request | 1,000/request | 1,000/request | 300/request | 300/request |
| Order book mode | Snapshot | Partial snapshots | Partial snapshots | Sequenced deltas | Sequenced deltas | Sequenced deltas | Sequenced deltas |

Timeframes are exposed per instrument:

- Hyperliquid: all 14 Heartchart intervals.
- Binance: all 14 Heartchart intervals plus `6h`.
- Bybit: 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d, 1w, 1M (no 8h or 3d).
- OKX: 1m, 3m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 12h, 1d, 2d, 3d, 1w, 1M (no 8h).

If a workspace or saved default requests an unsupported interval after switching
markets, Heartchart selects the nearest supported interval.

## Normalization rules

- **Timestamps** are Unix milliseconds. Candle windows are returned in ascending
  timestamp order and de-duplicated by open time.
- **Candle volume** is base-asset volume. OKX swap candles expose contract volume
  in one field and base volume in another; Heartchart uses the base field.
  Binance, Bybit and Hyperliquid already report base volume.
- **Contract quantities** are not treated as base quantities. OKX swaps include a
  `contractSize` (`ctVal`, e.g. 0.01 BTC) and convert trade sizes, order-book
  sizes, quantity steps and open interest to base units. Binance USDT-M and Bybit
  linear quantities are already base units, so their contract size is 1.
- **Funding rates** are decimals. The display multiplies by 100. Funding interval
  is taken from exchange metadata where available (Binance `fundingInfo`, Bybit
  instrument/ticker, OKX funding timestamps, Hyperliquid = 1h). An interval is
  omitted rather than guessed when it cannot be determined.
- **Open interest** is stored in base units; notional value uses `oi × mark` when
  the exchange does not provide a notional field. OKX uses `oiCcy` / `oiUsd`.
- **Trades** use `buy` / `sell` taker-side labels. Binance buyer-maker trades are
  normalized to `sell`.
- **Prices** use the exchange tick size. Hyperliquid keeps its five-significant-
  figure rule with `szDecimals` as the size constraint.
- **24h volume** is quote-currency notional. OKX swap tickers only publish base
  volume and last price, so notional is derived from those two fields.

## WebSocket infrastructure

`src/lib/stream.ts` implements a reusable, reconnecting channel socket:

- One socket per exchange and market category, created lazily on first use and
  shared by all panes and panels. OKX needs a public socket plus a business socket
  because candlesticks are published on the business endpoint; Bybit needs a spot
  and a linear socket because it uses separate public URLs.
- Subscriptions are deduplicated by logical channel key and reference counted.
  The last listener removal sends an unsubscribe. An idle socket closes after 30
  seconds without subscriptions.
- Reconnection uses exponential backoff with jitter (0.7s to 30s), restores all
  active subscriptions, and reports recovery so charts reload history and stats.
- Heartbeats match each venue: Hyperliquid JSON ping, Bybit `{op:"ping"}` every
  20s, OKX text `ping`, Binance native ping/pong.
- Stale sockets are closed when no frame arrives within the venue watchdog
  window. Offline/online browser events pause and resume connections.
- Outbound subscribe/unsubscribe bursts are coalesced (60ms) and split into
  venue batches, respecting Binance's message-rate limit and Bybit spot's
  10-argument limit.
- Malformed frames and out-of-order updates are ignored.

Order book handling:

- **Hyperliquid**: `l2Book` full snapshot replaces the local book.
- **Binance**: partial depth streams are treated as top-level snapshots. No diff
  sequence is required; Heartchart does not reconstruct the full book locally.
- **Bybit**: snapshot plus absolute deltas, tracking `u`. A `u` jump triggers a
  REST resync. Deltas older than the last update are ignored, and zero sizes
  remove levels.
- **OKX**: snapshot plus updates. An update is applied only when `prevSeqId`
  matches the local `seqId`; otherwise a REST resync replaces the book. The
  checksum field is not used because OKX is deprecating it in favour of
  `seqId`/`prevSeqId`.

Order-book entries show the order count only when the venue provides it; Bybit
and Binance display `—` in that column. Values are never fabricated.

## Market selector and settings

The market dialog searches every enabled venue and can filter by exchange, spot
or perpetual market type, and favorite/watchlist membership. Rows show the pair,
venue, market type, last price and 24h change. Results are ranked by 24h quote
volume when available.

The header, chart legend, watchlist, details panel, trades and order book are
driven by the active pane's instrument, so mixed-exchange layouts display each
venue's own data.

**Application settings → Exchanges** lets you:

- Enable or disable each venue. Disabling aborts discovery, closes that venue's
  sockets, removes its markets from search and leaves a clear disabled state.
- Choose the default exchange. Hyperliquid is the initial default.
- Inspect per-venue connection state, market counts, discovery errors, funding/OI
  support and the historical page limit.
- Reconnect an individual venue or all venues.
- Open the venue's current API documentation.

Disabled venues are not polled and open no WebSocket connection. Enabling a venue
triggers discovery only.

## Persistence and offline behavior

Discovered instruments and the latest discovery statistics are cached in local
storage per venue. On reload, offline reopening, or before background discovery
finishes, charts can render from that cache and from IndexedDB candle history.
Legacy Hyperliquid market metadata (`markets` preference) is converted on first
load so existing offline history keeps working.

Cache keys include the full market identity. The legacy `SYMBOL/interval` cache
key is used as a read fallback only for Hyperliquid perpetuals.

## CORS and regional access

Verified from Chrome on 2026-11-25 against the production endpoints:

- Hyperliquid returned `access-control-allow-origin: *`.
- Binance Spot and USD-M futures returned `access-control-allow-origin: *`.
- Bybit and OKX echoed the requesting origin and allowed the public REST calls.
- All public WebSocket endpoints connected and delivered live frames.

No CORS proxy is used. If a venue blocks the browser by region, the provider
surfaces an error such as “unreachable from this browser” or the exchange's HTTP
message. Binance, Bybit and OKX availability varies by jurisdiction; Heartchart
does not attempt to bypass those restrictions.

## Known limitations

- Binance discovery is limited to USDT, USDC, FDUSD, USD1 and USD quoted spot
  pairs; Bybit and OKX discovery is limited to USDT- and USDC-quoted spot pairs.
  Fiat-quoted, BTC-quoted and ETH-quoted spot pairs are excluded so the terminal
  never labels a non-USD quote as USD.
- Binance USDT-M discovery includes `PERPETUAL` contracts only; delivery futures
  and TradFi perpetuals are excluded.
- Hyperliquid has no public REST trades or order-book endpoints in this
  integration; those panels populate from the live feed. Historical candle data is
  limited to the latest 5,000 candles per interval.
- OKX historical candles are fetched in 300-bar pages. Deep history can require
  several requests and older windows may be served from the history endpoint.
- Bybit and OKX do not offer every Heartchart interval (8h is missing on both;
  Bybit also lacks 3d).
- Funding interval is omitted for OKX until a funding-rate response is received.
- Order-book depth is intentionally shallow (top levels) and panes share one
  subscription per market. A venue outage only affects its own cards and sockets.
- Public APIs can rate-limit by IP. Heartchart spaces requests and honours
  `Retry-After` for 429/418 responses, then retries on the next refresh.

## Verification

```sh
npm run check
npm test
npm run build
npm run test:browser
```

The browser suite uses real mainnet data. `tests/browser/exchanges.spec.ts`
verifies Hyperliquid spot/perps, Binance spot/perps, Bybit spot/perps and OKX
spot/swaps, mixed-exchange four-chart workspaces, drawings scoped by market,
exchange settings, disabled venues and legacy Hyperliquid migration.
