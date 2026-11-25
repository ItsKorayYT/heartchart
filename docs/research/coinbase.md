# Coinbase spot — verified public API reference

**Venue:** Coinbase spot (Coinbase Exchange / Advanced Trade public market data)
**Verified:** 2026-11-25, live probes from PowerShell/Node against production. All CORS checks sent
`Origin: http://127.0.0.1:4174`. Captured fixtures live in
[`tests/fixtures/providers/coinbase/`](../../tests/fixtures/providers/coinbase/).
**Scope:** public market data only (no API keys, no order entry).

| Question | Verdict |
| :-- | :-- |
| Browser-usable REST? | **Coinbase Exchange (`https://api.exchange.coinbase.com`) — YES**, `Access-Control-Allow-Origin: *` on GET and preflight. **Advanced Trade (`https://api.coinbase.com/api/v3/brokerage`) — NO**, no `Access-Control-Allow-Origin` header at all. |
| Browser-usable WebSocket? | **YES** for both `wss://ws-feed.exchange.coinbase.com` and `wss://advanced-trade-ws.coinbase.com` (public channels, no auth; WS is not subject to CORS). |
| Native candle timeframes (Exchange) | 1m, 5m, 15m, 1h, 6h, 1d only (`granularity` 60/300/900/3600/21600/86400). |
| Native candle timeframes (Advanced Trade, server-side only) | 1m, 5m, 15m, 30m, 1h, 2h, 4h, 6h, 1d (`ONE_MINUTE`…`ONE_DAY`). |
| Funding / OI | Not applicable (spot). No funding, mark or index price anywhere in the public spot feed. |
| Recommendation | Use **Coinbase Exchange** for all browser REST + WS. Keep Advanced Trade only as an optional server-side fallback for the extra granularities. |

---

## 1. Hosts and browser connectivity (CORS)

Two separate public REST products exist today:

| Host | Base | CORS observed | Browser verdict |
| :-- | :-- | :-- | :-- |
| Coinbase Exchange (CBE) | `https://api.exchange.coinbase.com` | `access-control-allow-origin: *`, also on `OPTIONS`; `access-control-expose-headers: cb-before, cb-after, cb-gdpr`; max-age 7200 | **Usable** |
| Coinbase Advanced Trade | `https://api.coinbase.com/api/v3/brokerage` | No `access-control-allow-origin` header on GET; no `access-control-allow-origin` on `OPTIONS` either (other `access-control-*` headers exist, `vary: Origin`). Browser fetch is blocked. | **Server-side only** |

Evidence (GET `/products/BTC-USD/candles?granularity=60`, Exchange):

```
HTTP/2 200
access-control-allow-origin: *
access-control-expose-headers: cb-before, cb-after, cb-gdpr
```

Evidence (GET `/api/v3/brokerage/market/products/BTC-USD/candles?granularity=ONE_MINUTE&limit=2`, Advanced Trade):

```
HTTP/2 200
access-control-allow-headers: Authorization, Content-Type, ...
access-control-allow-methods: GET,POST,DELETE,PUT,...
access-control-max-age: 7200
vary: Origin
(no access-control-allow-origin header)
```

A `GET` with `Origin: http://127.0.0.1:4174` and a same-URL `OPTIONS` preflight both lack
`Access-Control-Allow-Origin`, so a browser will refuse to expose the response. Do not plan on
Advanced Trade REST from the client bundle.

### Verdict

- **REST:** Coinbase Exchange is browser-safe (wildcard CORS, no credentials needed).
- **Advanced Trade REST:** not browser-safe, server-side proxy only.
- **WebSocket:** both feeds need no auth and are reachable from browsers directly. Note browsers cannot
  set custom headers on the WS handshake, which is irrelevant here because public channels need none.

---

## 2. Instrument discovery

### 2.1 Coinbase Exchange `GET /products` (browser-usable)

```
GET https://api.exchange.coinbase.com/products
```

- Captured 847 products total, **499 with `status: "online"`** on 2026-11-25 19:10Z.
- Response is a JSON **array** (no envelope) of product objects:

| Field | Type | Meaning / use |
| :-- | :-- | :-- |
| `id` | string | Native symbol, e.g. `BTC-USD`. Use as `Instrument.symbol`. |
| `base_currency` / `quote_currency` | string | `BTC` / `USD`. |
| `display_name` | string | `BTC-USD`. |
| `quote_increment` | string | Price tick, e.g. `"0.01"` → `tickSize`, `pricePrecision = 2`. |
| `base_increment` | string | Quantity step, e.g. `"0.00000001"` → `stepSize`, `sizePrecision = 8`. |
| `min_market_funds` | string | Minimum notional for limit orders (quote units), `"1"`. |
| `status` | string | `online` \| `offline` \| `delisted` \| `unknown`. |
| `status_message` | string | Free text, usually `""`. |
| `trading_disabled` | bool | Hard trading off. |
| `cancel_only`, `post_only`, `limit_only` | bool | Degraded modes; at most one true. |
| `margin_enabled` | bool | Margin flag (spot). |
| `fx_stablecoin` | bool | Stable pair. |
| `auction_mode` | bool | Book in auction (see `/book?level=1`). |
| `max_slippage_percentage` | string | `"0.02000000"`. |
| `high_bid_limit_percentage` | string | Usually `""`. |

Single product: `GET https://api.exchange.coinbase.com/products/BTC-USD` returns the same field set
(verified: identical keys to the list entry, 18 fields, no extra `hidden_*`/52-week fields in the
Exchange response).
Sample (`BTC-USD`, captured): `quote_increment "0.01"`, `base_increment "0.00000001"`,
`min_market_funds "1"`, `status "online"`, `trading_disabled false`, `margin_enabled false`.

> There is no leverage, contract size, funding or expiry for spot. The legacy `base_min_size` /
> `base_max_size` / `max_market_funds` order-size fields were removed in 2022; do not read them.

**Tradable filter:** `status === "online" && !trading_disabled`. Also skip `cancel_only` /
`post_only` / `limit_only` if the UI expects normal continuous trading.

### 2.2 Advanced Trade `GET /api/v3/brokerage/market/products` (server-side only)

```
GET https://api.coinbase.com/api/v3/brokerage/market/products?limit=250&product_type=SPOT
GET https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD
```

Response is `{ "products": [ ... ] }` / a single product object. Richer fields than Exchange:
`product_id`, `price`, `price_percentage_change_24h`, `volume_24h` (base units),
`volume_percentage_change_24h`, `base_increment`, `quote_increment`, `quote_min_size`,
`quote_max_size`, `base_min_size`, `base_max_size`, `base_name`, `quote_name`, `is_disabled`,
`status`, `product_type` (`SPOT`), `quote_currency_id`, `base_currency_id`, `mid_market_price`,
`alias`, `alias_to`, `base_display_symbol`, `quote_display_symbol`, `price_increment`,
`display_name`, `product_venue` (`CBE`), `approximate_quote_24h_volume`, `high_24h`, `low_24h`,
`new_at`, `view_only`, `trading_disabled`, `auction_mode`, `cancel_only`, `limit_only`,
`post_only`, `fcm_trading_session_details`, `market_cap`, `icon_*`, `hidden_from_discovery`.
`price_increment` is an alias of `quote_increment`; `approximate_quote_24h_volume` is a ready-made
quote volume (Exchange does not provide one).

### 2.3 Mapping to the project `Instrument`

```ts
{
  key: `coinbase:spot:${p.id}`,
  exchange: 'coinbase', type: 'spot',
  symbol: p.id,                  // BTC-USD (REST + WS both use this form)
  base: p.base_currency, quote: p.quote_currency,
  display: p.display_name ?? `${p.base_currency}/${p.quote_currency}`,
  tickSize: Number(p.quote_increment),
  stepSize: Number(p.base_increment),
  pricePrecision: decimals(p.quote_increment),  // 2
  sizePrecision: decimals(p.base_increment),    // 8
  contractSize: 1, maxLeverage: undefined,
  minNotional: Number(p.min_market_funds),
  timeframes: ['1m','5m','15m','1h','6h','1d'],  // native; everything else needs aggregation
}
```

---

## 3. Native candles / OHLC

### 3.1 Coinbase Exchange `GET /products/{product_id}/candles` (browser-usable)

```
GET https://api.exchange.coinbase.com/products/BTC-USD/candles?granularity=60&start=2026-11-25T17:00:00Z&end=2026-11-25T19:00:00Z
```

| Param | Required | Notes |
| :-- | :-- | :-- |
| `granularity` | yes | One of **60, 300, 900, 3600, 21600, 86400** (seconds). Anything else → `400 {"message":"Unsupported granularity"}` (verified: 120, 1800, 7200 rejected). |
| `start`, `end` | no | ISO-8601 timestamps (`2026-11-25T17:00:00Z`). **If either is omitted, both are ignored** and the server returns its default recent window. |

**Limits (measured 2026-11-25):**

- With both `start` and `end`: **max 300 candles per request**. Exceeding it returns
  `400 {"message":"granularity too small for the requested time range. Count of aggregations requested exceeds 300"}`.
  - Example: `granularity=60&start=11:00Z&end=19:00Z` (480 minutes) → 400.
  - Example: `granularity=60&start=14:01Z&end=19:00Z` → exactly 300 rows.
- With no range: the server returned **350 rows** for every granularity (60…86400) — this contradicts
  the published doc ("maximum of 300"), so treat 350 as the observed default window and never rely on
  a fixed size. Page out with explicit windows of ≤ 300 buckets.
- `start`-only is ignored (verified: `start=18:00Z` returned the default 350 rows going back to
  `13:22Z`). Always pass both.

**Response shape:** a bare JSON array of **newest → oldest** rows, each row:

```
[ timeSeconds, low, high, open, close, volume ]
```

Note the order: **low first, then high, then open, close** (unlike most venues). `volume` is base units.
Timestamps are **seconds**, not milliseconds. Buckets with no trades are omitted, so rows can be
non-contiguous. Example (real):

```
[[1795633200,59617.29,59699.08,59650.91,59650.93,13.66671042],
 [1795633140,59651.99,59724.3,59667.16,59651.99,5.92339397]]
```

**History depth:** bounded by how far back you page; each page is ≤ 300 rows and pages are cheap
(public rate limit). The docs warn historical rate data may be incomplete and should not be polled
frequently.

### 3.2 Advanced Trade `GET /api/v3/brokerage/market/products/{id}/candles` (server-side only)

```
GET https://api.coinbase.com/api/v3/brokerage/market/products/BTC-USD/candles
    ?start=1794000000&end=1795633000&granularity=ONE_MINUTE&limit=350
```

- `start`/`end` are **unix seconds and are required**.
- `granularity` enum: `ONE_MINUTE, FIVE_MINUTE, FIFTEEN_MINUTE, THIRTY_MINUTE, ONE_HOUR, TWO_HOUR,
  FOUR_HOUR, SIX_HOUR, ONE_DAY` (verified all eight return 200; `FOUR_HOUR` included).
- `limit`: default and **max 350**.
- Response: `{ "candles": [ { "start": "1795633800", "low", "high", "open", "close", "volume" } ] }` —
  objects with **string** numbers, `start` in **seconds**, newest first.
- No CORS header → unusable from the browser.

### 3.3 Mapping to the project `Candle`

```ts
// Exchange
bar(row[0] * 1000, row[3], row[2], row[1], row[4], row[5])   // open, high, low, close — note row order
// Advanced Trade
bar(Number(c.start) * 1000, Number(c.open), Number(c.high), Number(c.low), Number(c.close), Number(c.volume))
```

Rows arrive newest-first; reverse before feeding the chart. `trades` count is not provided — use 0.

### 3.4 Timeframe support matrix

| Project interval | Exchange code | Advanced Trade code (server-only) |
| :-- | :-- | :-- |
| 1m | `60` | `ONE_MINUTE` |
| 3m | — | — |
| 5m | `300` | `FIVE_MINUTE` |
| 15m | `900` | `FIFTEEN_MINUTE` |
| 30m | — | `THIRTY_MINUTE` |
| 1h | `3600` | `ONE_HOUR` |
| 2h | — | `TWO_HOUR` |
| 4h | — | `FOUR_HOUR` |
| 6h | `21600` | `SIX_HOUR` |
| 8h | — | — |
| 12h | — | — |
| 1d | `86400` | `ONE_DAY` |
| 3d | — | — |
| 1w | — | — |
| 1M | — | — |

Anything not in the Exchange column must be **aggregated client-side** from a native interval
(e.g. 4h = 4 × 1h). There is **no candles channel on the Exchange WebSocket**; build the live bar
from the `matches` stream (see §7).

---

## 4. Current price and market statistics

### 4.1 Exchange ticker — `GET /products/BTC-USD/ticker`

```json
{"ask":"59926.43","bid":"59926.42","volume":"15749.10352541","trade_id":1147613636,
 "price":"59926.42","size":"0.00671103","time":"2026-11-25T19:10:31.734788917Z",
 "rfq_volume":"358.667735"}
```

`price` = last trade; `size` = last trade size; `bid`/`ask` = best; `volume` = 24h **base** volume;
`time` = RFC3339 with nanoseconds.

### 4.2 Exchange stats — `GET /products/BTC-USD/stats`

```json
{"open":"59601.3","high":"60024.1","low":"57208.17","last":"59941.19",
 "volume":"15749.98545989","volume_30day":"329072.93311265",
 "rfq_volume_24hour":"358.663777","rfq_volume_30day":"5278.713237"}
```

- `open` = price 24 hours ago → `prevDayPrice`; `changePct = (last - open) / open * 100`.
- `volume` / `volume_30day` are **base units**; `open`/`high`/`low`/`last` are **quote (USD)**.
- There is **no quote volume** field. Compute `quoteVolume24h ≈ last × volume` or
  `volume × (high+low)/2`, or use Advanced Trade's `approximate_quote_24h_volume` server-side.

### 4.3 Mapping to `MarketStats`

```ts
{
  price: ticker.price,
  bidPrice: ticker.bid, askPrice: ticker.ask,
  high24h: stats.high, low24h: stats.low, prevDayPrice: stats.open,
  changePct: (stats.last - stats.open) / stats.open * 100,
  baseVolume24h: stats.volume,
  quoteVolume24h: stats.volume * stats.last,      // approximation — no native field
  updatedAt: Date.parse(ticker.time),
}
```

Live stats: Exchange WS `ticker` channel gives `price`, `open_24h`, `volume_24h`, `low_24h`,
`high_24h`, `best_bid`, `best_ask`, `best_bid_size`, `best_ask_size`, `side`, `time`, `trade_id`,
`last_size`, plus `volume_30d`, `sequence`. Advanced Trade WS `ticker` gives a shorter snapshot
(`price`, `volume_24_h`, `low_24_h`, `high_24_h`, `price_percent_chg_24_h`, `best_bid`, `best_ask`,
`best_bid_quantity`, `best_ask_quantity`, `low_52_w`, `high_52_w`).

---

## 5. Recent trades — `GET /products/BTC-USD/trades`

```
GET https://api.exchange.coinbase.com/products/BTC-USD/trades?limit=2
```

```json
[{"trade_id":1147614021,"side":"sell","size":"0.00823209","price":"59870.77000000",
  "time":"2026-11-25T19:10:52.845003Z"}]
```

- `limit`: up to **1000** (verified: `limit=1000` returned 1000 rows; with no `limit` the server also
  returned 1000 rows, i.e. 1000 is the default page size too — always page with the cursor headers).
- Pagination via response headers `cb-after` / `cb-before` (unix trade-id cursors); also
  `access-control-expose-headers: cb-before, cb-after, cb-gdpr` so the browser can read them.
- **`side` is the MAKER order side, not the taker side.** Docs: "A `buy` side indicates a down-tick
  because the maker was a buy order". Invert for a taker-side trade tape:
  `takerSide = side === 'buy' ? 'sell' : 'buy'`.
- Timestamps are RFC3339 strings; trade ids are ints.

---

## 6. Order book — `GET /products/BTC-USD/book`

```
GET https://api.exchange.coinbase.com/products/BTC-USD/book?level=1|2|3
```

| `level` | Contents | Auth | Size observed (BTC-USD) |
| :-- | :-- | :-- | :-- |
| 1 | best bid/ask only + `sequence`, `auction_mode`, `auction`, `time` | public | 174 B |
| 2 | **entire** aggregated book, each level `[price, size, num_orders]` | public | ~960 KB (BTC-USD) |
| 3 | entire non-aggregated book, each level `[price, size, order_id]` | public (200 OK unauthenticated) | huge |

- `size` at level 2 is the aggregated size at the price and must **not** be multiplied by
  `num_orders`.
- There is no `limit`/depth parameter on the REST book (level only); level 2 on BTC-USD returns
  thousands of levels — trim client-side to the depth you render.
- WS `level2` channel (auth required) / `level2_batch` (public) deliver snapshot + `l2update` deltas
  with `sequence` numbers; `size = "0"` removes a level.

### Mapping to `OrderBook`

```ts
{ bids: book.bids.slice(0, n).map(([price, size]) => ({ price: +price, size: +size })),
  asks: book.asks.slice(0, n).map(([price, size]) => ({ price: +price, size: +size })),
  time: Date.parse(book.time) }
```

---

## 7. WebSocket

### 7.1 Coinbase Exchange feed — `wss://ws-feed.exchange.coinbase.com`

- Public, no auth. (`wss://ws-direct.exchange.coinbase.com` is the authenticated low-latency variant;
  `wss://ws-feed-public.sandbox.exchange.coinbase.com` is sandbox.)
- **You must send a `subscribe` within 5 seconds or the server disconnects you.** No client-side ping
  is required; the server sends `heartbeat` messages once per second per product.
- Subscribe (verified working):

```json
{"type":"subscribe","product_ids":["BTC-USD"],
 "channels":["ticker","matches","level2_batch","heartbeat"]}
```

- Unsubscribe: `{"type":"unsubscribe","product_ids":["BTC-USD"],"channels":["ticker"]}`; a
  `subscriptions` message is returned for both subscribe and unsubscribe. You may also subscribe
  per-channel with objects: `{"name":"ticker","product_ids":["ETH-BTC"]}`.
- Channels: `heartbeat`, `status`, `auction`, `matches`, `rfq_matches`, `ticker`, `ticker_batch`
  (alias `ticker_1000`), `full`, `level2_batch` (public, ack appears as **`level2_50`** — 50 ms
  batches), `level2` (**authentication required**, guaranteed delivery), `user` (auth).
- Frames observed:

```json
// subscriptions ack
{"type":"subscriptions","channels":[{"name":"level2_50","product_ids":["BTC-USD"],"account_ids":null},
 {"name":"ticker","product_ids":["BTC-USD"],"account_ids":null}, ...]}
// ticker
{"type":"ticker","sequence":140294031288,"product_id":"BTC-USD","price":"59908.57",
 "open_24h":"59601.3","volume_24h":"15756.17287762","low_24h":"57208.17","high_24h":"60024.1",
 "volume_30d":"329079.12053038","best_bid":"59908.57","best_bid_size":"0.00024716",
 "best_ask":"59908.58","best_ask_size":"0.13465216","side":"sell",
 "time":"2026-11-25T19:11:30.023869Z","trade_id":1147614741,"last_size":"0.00000008"}
// last_match / match — same schema; first match after subscribe is last_match
{"type":"match","trade_id":1147614742,"maker_order_id":"...","taker_order_id":"...",
 "side":"buy","size":"0.00000002","price":"59908.57","product_id":"BTC-USD",
 "sequence":140294031319,"time":"2026-11-25T19:11:30.244914Z"}
// level2 snapshot, then l2update deltas
{"type":"snapshot","product_id":"BTC-USD","asks":[["59908.58","0.13465216"], ...],
 "bids":[["59908.57","0.00024716"], ...],"time":"2026-11-25T19:11:30.023869Z"}
{"type":"l2update","product_id":"BTC-USD",
 "changes":[["buy","59908.57","0.00028053"]],"time":"2026-11-25T19:11:30.244914Z"}
// heartbeat (once per second, per product)
{"type":"heartbeat","last_trade_id":1147626617,"product_id":"BTC-USD",
 "sequence":140294738874,"time":"2026-11-25T19:20:08.000000Z"}
```

- Sequence numbers are per product and increment by one; gaps mean dropped messages. `matches` is
  not guaranteed-delivery — reconcile via `heartbeat.last_trade_id` + REST `/trades?after=`.
- `side` in `match` is the **maker** side (same convention as REST trades).
- `l2update.changes` are `[side, price, size]` with `size` being the **new absolute size** ("0" = remove).
- Compression: add `Sec-WebSocket-Extensions: permessage-deflate` in the handshake.
- Rate limits: **8 requests/s per IP, bursts to 20; client messages ≤ 100/s per IP**. Spread
  subscriptions over several connections, prefer `level2_batch`/`ticker_batch`.

### 7.2 Advanced Trade WS — `wss://advanced-trade-ws.coinbase.com`

- Public market data needs **no auth** (verified: ticker, candles, market_trades, level2, heartbeats
  all stream unauthenticated). Authenticated user streams live on
  `wss://advanced-trade-ws-user.coinbase.com`.
- Envelope: `{ "channel": "...", "timestamp": "...", "sequence_num": N, "events": [ {"type":"snapshot"|"update", ... } ] }`.
- Subscribe:

```json
{"type":"subscribe","product_ids":["BTC-USD"],"channel":"ticker"}
{"type":"subscribe","product_ids":["BTC-USD"],"channel":"candles"}
{"type":"subscribe","product_ids":["BTC-USD"],"channel":"market_trades"}
{"type":"subscribe","product_ids":["BTC-USD"],"channel":"level2"}
{"type":"subscribe","channel":"heartbeats"}          // no products required
```

- Unsubscribe mirrors subscribe with `"type":"unsubscribe"`. A `subscriptions` channel event
  acknowledges; `sequence_num` increments per message on the connection.
- `candles` channel: **always five-minute buckets** (observed with and without a `granularity`
  field; docs describe "grouped into five-minute buckets, updates every second"). Fields
  `start` (seconds string), `high`, `low`, `open`, `close`, `volume` (base), `product_id`.
- `ticker`: snapshot/update with `tickers[]` = `{type, product_id, price, volume_24_h, low_24_h,
  high_24_h, low_52_w, high_52_w, price_percent_chg_24_h, best_bid, best_ask, best_bid_quantity,
  best_ask_quantity}`.
- `market_trades`: snapshot/update with `trades[]` = `{product_id, trade_id, price, size, time, side}`
  (batched over 250 ms).
- `level2`: channel name on the wire is **`l2_data`**; events `{type, product_id, updates:[{side:
  "bid"|"offer", event_time, price_level, new_quantity}]}`. `new_quantity` is the new absolute size,
  `"0"` removes the level.
- Keepalive: server `heartbeats` every second; no client ping is documented/required. (The Exchange
  feed is the better-tested path for the browser app.)

### 7.3 Browser verdict (WebSocket)

Both WS endpoints are directly browser-usable without auth or CORS restrictions. Prefer the Exchange
feed because its public channels are broader (public `level2_batch`, `matches`, `ticker`).

---

## 8. Rate limits and documented limitations

| Topic | Limit | Source |
| :-- | :-- | :-- |
| Exchange REST, public | **10 req/s per IP, bursts to 15** (lazy-fill token bucket) | [Exchange Rate Limits Overview](https://docs.cdp.coinbase.com/exchange/introduction/rate-limits-overview.md) |
| Exchange REST, private | 15 req/s per profile, bursts 30 | same |
| Exchange WS | 8 requests/s per IP, bursts 20; **100 client messages/s per IP** | same page / [WS rate limits](https://docs.cdp.coinbase.com/exchange/websocket-feed/rate-limits.md) |
| Exchange candles | 300 buckets per ranged request; server default window was 350 rows; no data for empty buckets; docs say do not poll frequently | [Get product candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles.md) |
| Exchange trades | `limit` up to 1000; cursor via `cb-after`/`cb-before` | [Get product trades](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-trades.md) |
| Advanced Trade candles | `start`/`end` required, `limit` max 350 | [Get Public Product Candles](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/public/get-public-product-candles.md) |
| WS require subscribe | Exchange feed disconnects if no `subscribe` within 5 s | [WS overview](https://docs.cdp.coinbase.com/exchange/websocket-feed/overview.md) |

Other limitations: no native 3m/30m/2h/4h/8h/12h/3d/1w/1M candles on Exchange; no candles channel on
Exchange WS; no funding/mark/index/OI for spot; no quote-volume field on Exchange; historical candles
may skip empty buckets.

---

## 9. Known pitfalls

1. **Symbol format** is `BASE-QUOTE` with a dash (`BTC-USD`). Base `BTC` not `XBT`. Always uppercase.
2. **Trades `side` is the maker side** (docs explicitly). `buy` = down-tick. Invert for taker-side.
3. **Candle row order is `[time, low, high, open, close, volume]`** — low before high. Easy bug.
4. **Candle timestamps are seconds**, not ms. WS `time`/`ticker.time` are RFC3339 strings (ns).
5. **Granularity codes are seconds** (`60`, not `"1m"`), and only six are accepted on Exchange.
6. **Omitted `start` OR `end` silently disables the whole range** — the server ignores both and
   returns its default window. Pass both.
7. **Ranged requests are capped at 300 candles** (`400` otherwise); un-ranged default returned 350
   rows — never assume a fixed page size, always check the returned array length for `hasMore`.
8. **Advanced Trade REST has no CORS header** → browser-blocked even though it is "public".
9. **`level2_batch` is acknowledged as channel `level2_50`** and `ticker_batch` as `ticker_1000` in
   the `subscriptions` message. Do not match ack names literally.
10. **`level2` (WS) and `full` order-entry channels require authentication**; use public
    `level2_batch` instead for book snapshots + deltas.
11. **Product `status`**: 847 products but only 499 `online` incl. many `delisted`; filter.
12. **`min_market_funds` is the notional minimum for limit orders**, not a base-size minimum; the old
    base min/max fields no longer exist.
13. **Quote volume must be derived** (`volume × price`); Advanced Trade's
    `approximate_quote_24h_volume` is the only ready-made value.
14. There is **no candles channel on Exchange WS** — aggregate live bars from `matches`/`ticker`.
15. Advanced Trade WS `candles` is always 5-minute buckets regardless of any `granularity` you send.

---

## 10. Captured fixtures

All under [`tests/fixtures/providers/coinbase/`](../../tests/fixtures/providers/coinbase/); each file
has `_meta.source`, `_meta.capturedAt` (ISO, 2026-11-25), the request `Origin`, the observed CORS
value, and a note. Arrays are trimmed to ≤ 2 records, field shapes preserved.

| File | What it is |
| :-- | :-- |
| `products.json` | `/products`, two online USD products (BTC-USD, ETH-USD) |
| `product-btc-usd.json` | `/products/BTC-USD` |
| `candles-btc-usd-60s.json` | default-window 1m candles (2 rows) |
| `candles-btc-usd-60s-ranged.json` | explicit start/end 1m candles (2 rows) |
| `stats-btc-usd.json` | `/stats` |
| `ticker-btc-usd.json` | `/ticker` |
| `trades-btc-usd.json` | `/trades?limit=2` |
| `book-btc-usd-level2.json` | `/book?level=2`, 2 levels/side + sequence/time |
| `advanced-trade-products.json` | AT `/market/products` (CORS-blocked) |
| `advanced-trade-candles-btc-usd.json` | AT candles (2 buckets) |
| `advanced-trade-market-trades-btc-usd.json` | AT `/ticker` (recent trades + best bid/ask) |
| `advanced-trade-product-book-btc-usd.json` | AT `/product_book` |
| `ws-subscriptions.json`, `ws-ticker.json`, `ws-last-match.json`, `ws-match.json`, `ws-book-snapshot.json`, `ws-book-l2update.json`, `ws-heartbeat.json` | Exchange WS frames |
| `advanced-trade-ws-subscriptions.json`, `advanced-trade-ws-ticker.json`, `advanced-trade-ws-candles.json`, `advanced-trade-ws-market-trades.json` | Advanced Trade WS frames |

---

## 11. Sources

Live probes: `api.exchange.coinbase.com` and `api.coinbase.com` (2026-11-25 19:10–19:20 UTC).
Docs consulted:
[Exchange rate limits](https://docs.cdp.coinbase.com/exchange/introduction/rate-limits-overview.md),
[Exchange WS overview](https://docs.cdp.coinbase.com/exchange/websocket-feed/overview.md),
[Exchange WS channels](https://docs.cdp.coinbase.com/exchange/websocket-feed/channels.md),
[Exchange WS best practices](https://docs.cdp.coinbase.com/exchange/websocket-feed/best-practices.md),
[Get products](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-all-known-trading-pairs.md),
[Get product candles](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-candles.md),
[Get product stats](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-stats.md),
[Get product trades](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-trades.md),
[Get product book](https://docs.cdp.coinbase.com/api-reference/exchange-api/rest-api/products/get-product-book.md),
[Advanced Trade candles](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/rest-api/public/get-public-product-candles.md),
[Advanced Trade candlestick WS](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/websocket/candles.md),
[Advanced Trade heartbeats](https://docs.cdp.coinbase.com/api-reference/advanced-trade-api/websocket/heartbeats.md).
