# Kraken spot & Kraken Derivatives — verified public API reference

**Venues:** Kraken spot (`api.kraken.com`, WS v2) and Kraken Derivatives / Kraken Futures
(`futures.kraken.com`, Derivatives WS v1 + Unified WebSocket).
**Verified:** 2026-11-25, live REST + WebSocket probes. CORS checks sent
`Origin: http://127.0.0.1:4174`. Fixtures in
[`tests/fixtures/providers/kraken/`](../../tests/fixtures/providers/kraken/) and
[`tests/fixtures/providers/kraken-derivatives/`](../../tests/fixtures/providers/kraken-derivatives/).

| Question | Spot | Derivatives |
| :-- | :-- | :-- |
| Browser-usable REST? | **YES for simple GETs** — `Access-Control-Allow-Origin` reflects the request Origin (`http://127.0.0.1:4174`). No wildcard, **no OPTIONS preflight support** (preflight returns 404) | **NO** — `Access-Control-Allow-Origin` is returned **empty** and preflight has no ACAO → browser blocks. Server-side only. |
| Browser-usable WebSocket? | **YES** — `wss://ws.kraken.com/v2`, public, no auth | **YES** — `wss://uws.kraken.com/v2/public` (derivatives, recommended) and legacy `wss://futures.kraken.com/ws/v1` (deprecated 2027-03-01) |
| Native candles | REST `OHLC`: 1m, 5m, 15m, 30m, 1h, 4h, 1d, 1w, 15d (minutes `1,5,15,30,60,240,1440,10080,21600`) | `charts/v1`: 1m, 5m, 15m, 30m, 1h, 4h, 12h, 1d, 1w |
| Funding / OI | n/a (spot) | Hourly funding (absolute + relative rates), current OI in tickers, **no public OI history** |
| Instrument status | `online`, `cancel_only`, `post_only`, `limit_only`, `reduce_only` (AssetPairs `status`) | `suspended`/`tradeable` on instruments + `/instruments/status` (dislocation, extreme volatility) |

---

# Part A — Kraken spot

## A1. Hosts and browser connectivity (CORS)

| Interface | URL |
| :-- | :-- |
| REST public | `https://api.kraken.com/0/public` |
| REST private | `https://api.kraken.com/0/private` (API-Sign; server-side only) |
| WS v2 public | `wss://ws.kraken.com/v2` |
| WS v2 private | `wss://ws-auth.kraken.com/v2` |
| WS v1 (maintained) / beta | `wss://ws.kraken.com` / `wss://beta-ws.kraken.com/v2` |

CORS evidence, `GET https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60` with
`Origin: http://127.0.0.1:4174`:

```
HTTP/2 200
content-type: application/json
vary: Accept-Encoding
vary: origin
access-control-allow-origin: http://127.0.0.1:4174
```

- The ACAO header **reflects any requested Origin** (also verified with `Origin: https://example.com`
  → `access-control-allow-origin: https://example.com`). No `Access-Control-Allow-Credentials`; no
  wildcard.
- `OPTIONS /0/public/OHLC?...` with `Origin` + `Access-Control-Request-Method: GET` returned
  **HTTP 404 with no CORS headers** → a browser preflight fails. Consequence: only **CORS-simple
  GETs** work (no custom request headers, no credentials). Normal `fetch(url)` with no custom headers
  and `Accept: application/json` is fine; adding `X-Whatever` breaks it.
- Public market data is unauthenticated; private endpoints need signed headers and are therefore not
  browser-usable.

### Verdict

Spot REST is usable from a browser for plain GETs; WS v2 is fully usable. If you need custom headers
or credentials, proxy server-side.

## A2. Instrument discovery

### A2.0 Asset version and response keys (important)

Kraken switched to "display" asset names but still defaults to legacy internal names on the public
REST API. The shared `assetVersion` query parameter (only value `1` is supported) controls this on
`/public/AssetPairs`, `/public/Ticker`, `/public/OHLC`, `/public/Trades`, `/public/Depth` (verified
live on all of these):

| Request | Result keys | `base` / `quote` | Notes |
| :-- | :-- | :-- | :-- |
| `/public/AssetPairs` (no params) | `XXBTZUSD` | `XXBT` / `ZUSD` | legacy internal names (default) |
| `/public/AssetPairs?assetVersion=1` | `BTC/USD` | `BTC` / `USD` | display names, matches WS v2 symbols |
| `/public/OHLC?pair=BTC/USD&interval=60` | `BTC/USD` | n/a | passing the display pair also yields display keys (works without `assetVersion`) |
| `/public/Ticker?assetVersion=1&pair=XBTUSD` | `BTC/USD` | n/a | `assetVersion` converts even a legacy `pair` query |

- `altname` and `wsname` are **not** affected by `assetVersion`: `BTC/USD` records still carry
  `altname: XBTUSD` and `wsname: XBT/USD`.
- Result-object keys mirror the requested asset version; you cannot assume `XXBTZUSD`. Always read
  the single non-`last` key: `Object.keys(result).filter(k => k !== 'last')[0]` (or request with
  `assetVersion=1` and use display keys).
- **Recommendation for this project:** send `assetVersion=1` on every public request and key pair
  records by display name (`BTC/USD`, `base: BTC`, `quote: USD`). That aligns REST with WS v2
  (`BTC/USD`) and removes all legacy X/Z-prefix normalisation bugs.

### A2.1 REST `GET /0/public/AssetPairs` (browser-usable)

```
GET https://api.kraken.com/0/public/AssetPairs
GET https://api.kraken.com/0/public/AssetPairs?assetVersion=1
GET https://api.kraken.com/0/public/AssetPairs?pair=XBTUSD,ETHUSD
```

Response: `{ "error": [], "result": { "<KEY>": { ...pair... }, ... } }`, where `<KEY>` is the
legacy canonical id (`XXBTZUSD`) by default or the display pair (`BTC/USD`) with `assetVersion=1`.
Captured 2026-11-25: **1436 pairs** (`online` 1353, `cancel_only` 66, `post_only` 17). Example
`result["BTC/USD"]` with `assetVersion=1` (fixture
`assetpairs-asset-version-1.json`):

```json
{"altname":"XBTUSD","wsname":"XBT/USD","aclass_base":"currency","base":"XXBT",
 "aclass_quote":"currency","quote":"ZUSD","lot":"unit","cost_decimals":5,
 "pair_decimals":1,"lot_decimals":8,"lot_multiplier":1,
 "leverage_buy":[2,3,4,5,6,7,8,9,10],"leverage_sell":[2,3,4,5,6,7,8,9,10],
 "fees":[],"fees_maker":[],"fee_volume_currency":"ZUSD","margin_call":80,"margin_stop":40,
 "ordermin":"0.00006","costmin":"0.5","tick_size":"0.1","status":"online",
 "execution_venue":"international","long_position_limit":350,"short_position_limit":250}
```

(Legacy-name record, i.e. default request. With `assetVersion=1` the same record has key
`BTC/USD`, `base: "BTC"`, `quote: "USD"`, `fee_volume_currency: "USD"`, and the unchanged
`altname: "XBTUSD"` / `wsname: "XBT/USD"`.)

| Field | Use |
| :-- | :-- |
| `altname` | REST `pair` value, e.g. `XBTUSD` |
| `wsname` | WS v2 symbol, e.g. `XBT/USD` (v2 **REST for instruments is the exception**: WS v2 uses BTC/USD — see A7) |
| `base`, `quote` | **Legacy asset ids**: `XXBT`, `ZUSD`, `ZEUR`, `XETH`… |
| `pair_decimals` | price decimals; `tick_size` gives the exact price increment |
| `lot_decimals` | quantity decimals; `ordermin`/`costmin` min size/notional |
| `lot_multiplier` | multiplier from lots to base volume (1 for spot) |
| `status` | `online` \| `cancel_only` \| `post_only` \| `limit_only` \| `reduce_only` |
| `leverage_buy/sell` | available margin leverages (empty for non-marginable) |
| `execution_venue` | `international` \| `bitnomial_exchange` |
| `long_position_limit`, `short_position_limit` | margin position caps |
| `fees`, `fees_maker` | **deprecated** since 2026-09-08, always `[]` |

Query params: `pair` (canonical, altname or wsname — the response is always keyed canonically),
`aclass_base` (`currency` \| `tokenized_asset`), `info` (`info`\|`leverage`\|`fees`\|`margin`),
`country_code`, `execution_venue`.

### A2.2 WebSocket `instrument` channel (browser-usable, better for v2)

`wss://ws.kraken.com/v2` → `{"method":"subscribe","params":{"channel":"instrument"}}` returns a
snapshot `{ assets: [...], pairs: [ ... ] }` (1436 pairs captured). Each pair:
`symbol` (`BTC/USD`), `base`, `quote`, `status`, `qty_precision`, `qty_increment`, `price_precision`,
`price_increment`, `tick_size`, `cost_precision`, `cost_min`, `qty_min`, `marginable`, `has_index`,
`ws_display_price_precision`.

### A2.3 Mapping to the project `Instrument`

```ts
{
  key: `kraken:spot:${pairKey}`,        // BTC/USD when using assetVersion=1
  exchange: 'kraken', type: 'spot',
  symbol: pairKey,                      // REST param: BTC/USD (assetVersion=1) — WS v2 symbol too
  apiSymbol: altname,                   // legacy REST form (XBTUSD) for fallback calls
  base: p.base, quote: p.quote,         // BTC / USD with assetVersion=1
  display: pairKey,
  tickSize: Number(tick_size),
  stepSize: 10 ** -lot_decimals,
  pricePrecision: pair_decimals, sizePrecision: lot_decimals,
  contractSize: 1, maxLeverage: max(leverage_buy/leverage_sell) || undefined,
  minNotional: Number(costmin),
  timeframes: ['1m','5m','15m','30m','1h','4h','1d','1w','15d'],
}
```

With `assetVersion=1` the `base`/`quote` are already display names (`BTC`/`USD`), so the legacy
`XXBT`→`BTC` prefix normalisation is unnecessary. If you stay on the default (no `assetVersion`),
strip the legacy prefixes with a known mapping for display only, and key instruments by `altname`
(`XBTUSD`) — but note that `XBT` is Bitcoin and that some canonical ids legitimately begin with X
(e.g. XRP is `XXRP`), so never blanket-strip.

## A3. Native candles — `GET /0/public/OHLC`

```
GET https://api.kraken.com/0/public/OHLC?pair=XBTUSD&interval=60&since=1795000000
```

| Param | Values | Notes |
| :-- | :-- | :-- |
| `pair` | altname/wsname/canonical | required |
| `interval` | **1, 5, 15, 30, 60, 240, 1440, 10080, 21600** (minutes) | default 1. Verified: 120/480/720 → `EGeneral:Invalid arguments` |
| `since` | unix seconds | return entries *after* this time; `last` from the previous response is the cursor |

Interval meaning: 1 = 1m, 5/15/30, 60 = 1h, 240 = 4h, 1440 = 1d, 10080 = 1w, **21600 = 15 days**
(not 6h).

**Response:**

```json
{"error":[],"result":{"XXBTZUSD":[[1795590660,"59244.9","59295.5","59244.9","59284.3","59281.9","0.37616225",154], ...],
 "last":1795633800}}
```

Row = `[timeSeconds, open, high, low, close, vwap, volume(base), tradeCount]`.
(The key shown is the legacy default; with `assetVersion=1` — or `pair=BTC/USD` — the key becomes
`BTC/USD` while the row layout is identical.)

- Timestamps are **seconds**. Rows ascending.
- **The last entry is the current, not-yet-committed candle and is always present.**
- **Max 720 entries per call** (verified: `interval=1` returned 721 rows = 720 completed + current;
  `1440` returned 721). Docs: older data cannot be retrieved regardless of `since`; `since` is for
  incremental refresh, not deep history. Daily history beyond ~720 days is not available from this
  endpoint.
- `last` = cursor (seconds) to pass as the next `since`.

| Project interval | Kraken minutes |
| :-- | :-- |
| 1m | `1` |
| 3m | — |
| 5m | `5` |
| 15m | `15` |
| 30m | `30` |
| 1h | `60` |
| 2h | — |
| 4h | `240` |
| 6h | — |
| 8h | — |
| 12h | — |
| 1d | `1440` |
| 3d | — |
| 1w | `10080` |
| 1M | — (15d = `21600`) |

Candle mapping: `bar(time * 1000, open, high, low, close, volume)` — order is standard OHLC, and
`trades` = count.

## A4. Current price and stats — `GET /0/public/Ticker`

```
GET https://api.kraken.com/0/public/Ticker?pair=XBTUSD
```

```json
{"error":[],"result":{"XXBTZUSD":{
 "a":["59885.80000","1","1.000"],"b":["59885.70000","1","1.000"],
 "c":["59885.80000","0.00006000"],
 "v":["5518.11600180","6342.44360743"],"p":["58716.04109","58840.42531"],
 "t":[185631,213694],"l":["57210.70000","57210.70000"],
 "h":["60036.10000","60036.10000"],"o":"59741.30000"}}}
```

| Key | Meaning |
| :-- | :-- |
| `a` / `b` | ask / bid `[price, whole-lot volume, lot volume]` |
| `c` | last trade `[price, lot volume]` |
| `v` | volume `[today, 24h]` (base) |
| `p` | VWAP `[today, 24h]` |
| `t` | trade count `[today, 24h]` |
| `l` / `h` | low / high `[today, 24h]` |
| `o` | today's opening price |

There is **no mark price, index price, funding or open interest for spot**. `quoteVolume24h` must be
derived (`v[1] × p[1]` or `v[1] × c[0]`).

> Bulk tip: a bare `GET /0/public/Ticker` returns **1465 entries** (1436 AssetPairs + 29 extra
> venue/index keys suffixed `:BTNL`, e.g. `BTC/USD:BTNL`). If you bulk-load tickers, skip keys
> containing `:` or intersect with the AssetPairs key set. With `assetVersion=1` the keys are
> display names (`BTC/USD`), so joining to AssetPairs is trivial.

### Mapping to `MarketStats`

```ts
{
  price: Number(c[0]), bidPrice: Number(b[0]), askPrice: Number(a[0]),
  high24h: Number(h[1]), low24h: Number(l[1]), prevDayPrice: Number(o),
  changePct: (Number(c[0]) - Number(o)) / Number(o) * 100,
  baseVolume24h: Number(v[1]),
  quoteVolume24h: Number(v[1]) * Number(p[1]),
  updatedAt: Date.now(),
}
```

## A5. Recent trades — `GET /0/public/Trades`

```
GET https://api.kraken.com/0/public/Trades?pair=XBTUSD&count=2&since=1700000000000000000
```

```json
{"error":[],"result":{"XXBTZUSD":[["59888.40000","0.00062617",1795633943.966499,"b","l","",117979727]] ,
 "last":"1795633944574297308"}}
```

Row = `[price, volume(base), timeSeconds(float), buy/sell, market/limit, "", tradeId]`.
`count` max 1000 (default 1000). `last` is a **nanosecond timestamp string** to pass back as `since`
(docs). `buy`/`sell` is the taker side (`b` = buy aggressor, `s` = sell); `m`/`l` distinguishes
maker/limit-type fill.

## A6. Order book snapshot — `GET /0/public/Depth`

```
GET https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=3
```

```json
{"error":[],"result":{"XXBTZUSD":{
 "bids":[["59888.30000","0.003",1795633944], ...],
 "asks":[["59888.40000","0.302",1795633946], ...]}}}
```

Each level = `[price, volume(base), timestampSeconds]`. `count` = max levels per side (1…500,
default 100). No sequence number. This is the only book snapshot for spot (private L3 endpoint
exists but needs auth).

## A7. WebSocket v2 — `wss://ws.kraken.com/v2`

- Public; no auth. Private channels: `wss://ws-auth.kraken.com/v2` with a token from
  `GetWebSocketsToken`.
- Message format is JSON objects with `method`/`params`/`result`; symbols use **`BTC/USD`** form
  (BTC, not XBT).
- On connect the server sends a `status` frame (system/api version + status-page advisories).
- Subscribe / unsubscribe:

```json
{"method":"subscribe","params":{"channel":"ticker","symbol":["BTC/USD"]}}
{"method":"subscribe","params":{"channel":"ohlc","symbol":["BTC/USD"],"interval":5}}
{"method":"subscribe","params":{"channel":"trade","symbol":["BTC/USD"]}}
{"method":"subscribe","params":{"channel":"book","symbol":["BTC/USD"],"depth":10}}
{"method":"subscribe","params":{"channel":"instrument"}}
{"method":"unsubscribe","params":{"channel":"ticker","symbol":["BTC/USD"]}}
```

- Acknowledgement per symbol: `{"method":"subscribe","result":{"channel":"ticker","snapshot":true,"symbol":"BTC/USD"},"success":true,"time_in":"...","time_out":"..."}`.
  Subscribe responses include optional `warnings` (e.g. "timestamp is deprecated, use interval_begin").
- Message envelope for channels: `{"channel":"ticker","type":"snapshot"|"update","data":[{...}]}`
  (some channels add a top-level `timestamp`).
- Observed payloads:

```json
// ticker
{"channel":"ticker","type":"snapshot","data":[{"symbol":"BTC/USD","bid":60110.4,
 "bid_qty":0.00027618,"ask":60110.5,"ask_qty":0.26313283,"last":60115.4,
 "volume":6389.98356581,"vwap":58849.2,"low":57210.7,"high":60183.8,
 "change":221.3,"change_pct":0.37,"trades":214538,
 "timestamp":"2026-11-25T19:18:12.218276Z"}]}
// ohlc (interval = minutes)
{"channel":"ohlc","type":"snapshot","timestamp":"...","data":[{"symbol":"BTC/USD",
 "open":59694.3,"high":59694.3,"low":59562.0,"close":59617.9,"trades":829,
 "volume":16.41809357,"vwap":59618.9,"interval_begin":"2026-11-25T18:25:00Z",
 "interval":5,"timestamp":"2026-11-25T18:30:00Z"}]}
// trade
{"channel":"trade","type":"update","data":[{"symbol":"BTC/USD","side":"sell",
 "price":60110.4,"qty":0.0002,"ord_type":"limit","trade_id":117981097,
 "timestamp":"2026-11-25T19:18:12.499Z"}]}
// book snapshot (checksum over top 10 levels) and update
{"channel":"book","type":"snapshot","data":[{"symbol":"BTC/USD",
 "bids":[{"price":60025.3,"qty":0.36424964}, ...],"asks":[...],
 "checksum":3654816497,"timestamp":"2026-11-25T19:19:34.573629Z"}]}
{"channel":"book","type":"update","data":[{"symbol":"BTC/USD","bids":[],
 "asks":[{"price":60031.6,"qty":0}],"checksum":...,"timestamp":"..."}]}
```

- `book` updates carry a CRC32 `checksum` of the top 10 bids/asks (no sequence numbers); updates must
  be applied in order, `qty` is the new absolute size, `0` removes a level.
- Keepalive: application-level ping `{"method":"ping"}` → `{"method":"pong","time_in":"...","time_out":"..."}`.
  Server closes idle connections after ~1 minute; send a ping at least every 60 seconds. `heartbeat`
  frames are auto-sent (~1 s) only while otherwise idle; there is no heartbeat subscription.
- `trade_id` is a sequential integer in v2 (v1 had none).
- Browser: usable (no auth/CORS on WS).
- Rate behaviour: Cloudflare allows ~150 connection attempts per IP per rolling 10 minutes; exceeding
  it bans the IP for 10 minutes (docs). No published per-connection channel cap for public channels.

## A8. Rate limits (spot)

- No explicit public req/s figure is published in the current docs. What is documented:
  - [Historical data guide](https://docs.kraken.com/exchange/guides/general/historical-data.md):
    "Kraken's public REST endpoints provide historical market data without authentication" but are
    IP rate-limited; recommended safe delays: **OHLC 1 s**, **Trades 1–2 s**, **Depth 1 s** between
    calls.
  - Private REST: per-API-key call counter, tiered (Starter max 15, Intermediate 20, Pro 20; decays
    0.33/0.5/1 per second) — [REST rate limits](https://docs.kraken.com/exchange/guides/rest/ratelimits.md).
    Public market-data calls are throttled per IP instead and are independent of this API-key counter.
  - Trading-engine limits are separate and only matter for order entry.
- Observed on 2026-11-25: a burst of ~15 public requests in a few seconds produced
  `{"error":["EGeneral:Too many requests"]}`; requests spaced ~1 s all succeeded. Treat the public
  budget as **≈1 request/second per IP** for OHLC/Trades/Depth and add backoff on
  `EGeneral:Too many requests`.
- WS: at least one subscribe; connection closed after ~1 min without messages/pings; Cloudflare
  reconnect cap ~150 attempts/10 min per IP.

## A9. Known pitfalls (spot)

1. **Two naming systems:** default REST keys/fields are legacy (`XXBTZUSD`, `base: XXBT`,
   `quote: ZUSD`, `XBTUSD`), while WS v2 uses `BTC/USD`. **Fix: send `assetVersion=1`** (verified on
   AssetPairs/Ticker/OHLC/Trades/Depth) to get `BTC/USD` + `BTC`/`USD` from REST too, and read the
   result key dynamically — never assume `XXBTZUSD`. Watch out that the `pair` you pass changes the
   result key form (`XBTUSD` → `XXBTZUSD`; `BTC/USD` → `BTC/USD`).
2. **WS v2 symbol form is `BTC/USD`, never `XBT/USD`.** Subscribing with the AssetPairs `wsname`
   (`XBT/USD`) is rejected: `{"error":"Currency pair not supported XBT/USD","method":"subscribe","success":false}`
   (verified). `wsname` stays `XBT/USD` even for `assetVersion=1` records, so take WS symbols from the
   WS `instrument` channel `symbol` field or from `assetVersion=1` result keys.
3. **OHLC row order is `[time, open, high, low, close, vwap, volume, count]`** (standard, unlike
   Coinbase) and timestamps are **seconds**.
4. **OHLC depth is hard-capped at 720 completed bars** (721 rows incl. current) — `since` pages
   forward, not into the past.
5. **Interval codes are minutes**, and `21600` means **15 days** (not 6 hours). No 2h/3h/6h/8h/12h/3d.
6. **Ticker arrays are `[today, 24h]`** — index `[1]` is the 24h value; `o` is today's open.
7. **Trades `last` cursor is a nanosecond string**, while OHLC cursor is seconds. Types differ.
8. **Book updates use CRC32 checksums, not sequence numbers**; apply in order and re-snapshot on
   mismatch.
9. **CORS preflight is not supported** — don't attach custom headers or credentials to browser
   requests; plain GET only.
10. `fees`/`fees_maker` in AssetPairs are deprecated and always `[]` since 2026-09-08 — do not use
    them for fee display.
11. Not all 1436 pairs are tradable normally (`cancel_only` 66, `post_only` 17) — filter `status`.
12. Spot has **no mark price, funding rate or open interest** fields anywhere public.

## A10. Fixtures (spot)

| File | Is |
| :-- | :-- |
| `assetpairs.json` | 2 canonical pair records (XXBTZUSD, XETHZUSD), legacy default naming |
| `assetpairs-asset-version-1.json` | 2 pair records with `assetVersion=1` (BTC/USD, ETH/USD; display names) |
| `tickers-asset-version-1.json` | 2 bulk-ticker records with `assetVersion=1` |
| `ohlc-btc-usd-1m.json` | 2 OHLC rows + `last` (legacy key XXBTZUSD) |
| `ticker-btc-usd.json` | ticker payload |
| `trades-btc-usd.json` | 2 trades + `last` cursor |
| `depth-btc-usd.json` | 2 levels/side |
| `ws-status.json`, `ws-subscriptions.json`, `ws-ticker.json`, `ws-ohlc.json`, `ws-book-snapshot.json`, `ws-book-update.json`, `ws-trade.json`, `ws-instrument.json` | WS v2 frames |

---

# Part B — Kraken Derivatives (Kraken Futures)

## B1. Hosts and browser connectivity (CORS)

| Interface | URL |
| :-- | :-- |
| REST (all v3 endpoints) | `https://futures.kraken.com/derivatives/api/v3` |
| Candles (charts v1) | `https://futures.kraken.com/api/charts/v1` |
| Legacy WS v1 (deprecated **2027-03-01**) | `wss://futures.kraken.com/ws/v1` |
| Unified WS public (recommended) | `wss://uws.kraken.com/v2/public` |
| Unified WS private | `wss://uws.kraken.com/v2/private` |

CORS evidence, `GET https://futures.kraken.com/derivatives/api/v3/tickers` with
`Origin: http://127.0.0.1:4174`:

```
HTTP/2 200
access-control-allow-credentials: true
access-control-allow-origin:          <- present but EMPTY
vary: Origin
```

`OPTIONS` preflight returns `204` with no `Access-Control-Allow-Origin` at all. An empty ACAO is not
a valid allow decision, so **browsers block every futures REST call**. Same for
`https://futures.kraken.com/api/charts/v1/...`.

### Verdict

Derivatives REST = **server-side only**. Derivatives WebSocket = **browser-usable** (WS is not
CORS-restricted): prefer the Unified WebSocket.

## B2. Instrument discovery

### B2.1 `GET /derivatives/api/v3/instruments` (server-side only)

```
GET https://futures.kraken.com/derivatives/api/v3/instruments
GET https://futures.kraken.com/derivatives/api/v3/instruments?contractType=flexible_futures&expired=false
```

Response: `{"result":"success","serverTime":"...","instruments":[...]}`.
Captured 2026-11-25: **206 instruments, all `type: "flexible_futures"`** — the contract family was
consolidated. Symbol families:

| Prefix | `tag` (from tickers) | Type | Example |
| :-- | :-- | :-- | :-- |
| `PF_` | `perpetual` | perpetual | `PF_XBTUSD` (BTC perp), `PF_ETHUSD` |
| `FF_<ASSET>USD_YYMMDD` | `week` / `month` / `quarter` / `semiannual` | dated future | `FF_XBTUSD_261127` (expires 2026-11-27), `FF_XBTUSD_261225`, `FF_XBTUSD_270326`, `FF_XBTUSD_270625` |

Per-instrument fields (all captured for `PF_XBTUSD` / `FF_XBTUSD_261127`):

| Field | Meaning |
| :-- | :-- |
| `symbol` | Native symbol (`PF_XBTUSD`). |
| `type` | `flexible_futures` (also `futures_inverse`, `futures_vanilla`, `options` exist in schema but none listed). |
| `tickSize` | Price tick, e.g. `1` (USD). |
| `contractSize` | `1`; sizes/volumes are quoted in **base-asset units** (verified: `vol24h × vwap24h ≈ volumeQuote`). |
| `contractValueTradePrecision` | Size precision decimals (`4`). |
| `tradeable` | Always true for listed markets (also true for expired ones). |
| `suspended` | Hard trading stop. |
| `isExpired` | True for expired (only with `expired=true`). |
| `lastTradingTime` | **Dated futures only** — expiry (e.g. `2026-11-27T08:00:00Z`). |
| `base`, `quote`, `pair` | `BTC` / `USD` / `BTC:USD`. |
| `fundingRateCoefficient` | `8` for perps (semantics undocumented in the current OpenAPI; do not treat as an interval). |
| `maxRelativeFundingRate`, `minRelativeFundingRate` | Funding-rate caps for perps. |
| `marginLevels` | Professional margin schedule: `[{numNonContractUnits, initialMargin, maintenanceMargin}]`; `initialMargin: 0.01` → 100× max leverage. |
| `retailMarginLevels`, `marginSchedules` | Retail/per-platform schedules (may be stricter). |
| `maxPositionSize` | Max contracts (base units) per position. |
| `maxOpenInterestUsd`, `maxOpenInterestShare` | OI caps when configured. |
| `openingDate`, `isin`, `category`, `tags`, `tradfi`, `mtf`, `impactMidSize`, `postOnly`, `platformsPermitted`, `countriesBanned` | Metadata. |
| `feeScheduleUid` | **Deprecated** since 2026-06-22 (fees moved to Kraken fee service). |

**Max leverage:** no `maxLeverage` field exists on the instrument. Derive
`maxLeverage = round(1 / marginLevels[0].initialMargin)` (→ 100 for `PF_XBTUSD`) or read the
`leverage` field from the WS v1 ticker (`"100x"`).

### B2.2 Instrument status

```
GET /derivatives/api/v3/instruments/status
GET /derivatives/api/v3/instruments/PF_XBTUSD/status
```

```json
{"result":"success","serverTime":"...","instrumentStatus":[
 {"tradeable":"PF_XBTUSD","experiencingDislocation":false,"priceDislocationDirection":null,
  "experiencingExtremeVolatility":false,"extremeVolatilityInitialMarginMultiplier":1}]}
```

Use this (plus `suspended`/`tradeable`/`isExpired`) for a tradable filter.

### B2.3 Mapping to the project `Instrument`

```ts
{
  key: `kraken-derivatives:perp:${symbol}`,   // or a 'futures' type for FF_*
  exchange: 'kraken-derivatives',
  type: symbol.startsWith('PF_') ? 'perp' : 'futures',  // project type union currently lacks 'futures'
  symbol,                                    // PF_XBTUSD / FF_XBTUSD_261127
  base, quote, display: pair,                // BTC:USD → BTC/USD
  tickSize: tickSize,
  stepSize: 10 ** -contractValueTradePrecision,   // 1e-4
  contractSize: 1,                           // sizes already in base units
  pricePrecision: decimals(tickSize),
  sizePrecision: contractValueTradePrecision,
  maxLeverage: 1 / marginLevels[0].initialMargin,  // 100; WS ticker also gives "100x"
  fundingIntervalHours: 1,                   // verified hourly funding
  timeframes: ['1m','5m','15m','30m','1h','4h','12h','1d','1w'],
  expiryMs: lastTradingTime ? Date.parse(lastTradingTime) : undefined,
}
```

Dated futures (`FF_*`) need a `futures` market type (or should be filtered out if the app only models
spot/perp). They are separately listed instruments with a real expiry, not a funding-bearing perp.

## B3. Native candles — `GET /api/charts/v1/{tick_type}/{symbol}/{resolution}` (server-side only)

> The old `GET /derivatives/api/v3/charts` endpoint is **gone** (404 `NOT_FOUND` on 2026-11-25).
> The live path is the separate `charts/v1` API. `GET /derivatives/api/v4/charts` returns the list
> `["mark","spot","trade"]` of types.

```
GET https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1h
GET https://futures.kraken.com/api/charts/v1/mark/PF_XBTUSD/1h
GET https://futures.kraken.com/api/charts/v1/spot/PF_XBTUSD/1h
GET https://futures.kraken.com/api/charts/v1/trade/PF_XBTUSD/1h?from=1794000000&to=1795633000
```

- `tick_type`: `trade` | `mark` | `spot` (all three verified 200; `mark`/`spot` have `volume: "0"`).
- `resolution` (verified): `1m`, `5m`, `15m`, `30m`, `1h`, `4h`, `12h`, `1d`/`1D`, `1w`/`1W`
  (case-insensitive; `1M` is parsed as `1m` — there is **no monthly** candle).
  Rejected with `400`: `2h`, `6h`, `8h`, `3d`.
- `from` / `to` are **unix seconds** (optional). Response candle `time` is **milliseconds**.
- Response:

```json
{"candles":[{"time":1788436800000,"open":"77906","high":"78765","low":"77855",
 "close":"78623","volume":"542.8827"}, ...],"more_candles":false}
```

  Prices/volume are **strings**. Candles ascending by time.
- **Max 2000 candles per request** (verified: 1m and 1h both returned exactly 2000; 1d returned all
  1709 available). `more_candles` was `false` in every probe including 2000-row pages whose window
  start was clamped — **do not rely on it**; paginate with `to` = first candle time (seconds) − 1.
- History depth: 1m ≈ 33 h, 1h ≈ 83 days per page; paginate back to platform start. 1d history
  begins 2022-03-23 (`1707`+ rows), i.e. the flexible-futures launch.

| Project interval | Charts resolution |
| :-- | :-- |
| 1m / 5m / 15m / 30m | `1m` `5m` `15m` `30m` |
| 1h / 4h / 12h | `1h` `4h` `12h` |
| 1d / 1w | `1d` / `1w` |
| 3m, 2h, 6h, 8h, 3d, 1M | — aggregate client-side |

Mapping: `bar(Number(c.time), Number(c.open), Number(c.high), Number(c.low), Number(c.close), Number(c.volume))`
(time already ms).

## B4. Current price and market statistics

### B4.1 `GET /derivatives/api/v3/tickers` / `/tickers/{symbol}` (server-side only)

```
GET https://futures.kraken.com/derivatives/api/v3/tickers
GET https://futures.kraken.com/derivatives/api/v3/tickers?symbol=PF_XBTUSD
GET https://futures.kraken.com/derivatives/api/v3/tickers/PF_XBTUSD
```

Captured `PF_XBTUSD` (perpetual):

```json
{"symbol":"PF_XBTUSD","last":60027,"lastTime":"2026-11-25T19:20:11.644Z","lastSize":0.0123,
 "tag":"perpetual","pair":"XBT:USD","markPrice":60026.23868254816,
 "bid":60037,"bidSize":0.2836,"ask":60038,"askSize":0.025,
 "vol24h":9854.9153,"volumeQuote":580014908.1752,"openInterest":2053.0321,
 "open24h":59912,"high24h":60199,"low24h":57216,"vwap24h":58855.3925141498,
 "fundingRate":0.6595682943701032,"fundingRatePrediction":0.508765321155,
 "relativeFundingRate":0.0000110558916667,"relativeFundingRatePrediction":0.0000084695,
 "suspended":false,"indexPrice":60019.79,"postOnly":false,"change24h":0.19}
```

- `last` / `bid` / `ask` / `markPrice` / `indexPrice` in USD; `vol24h` base units (**BTC**),
  `volumeQuote` USD, `openInterest` base units (BTC).
- Dated futures omit the `funding*` fields; they still have mark/index/volume/OI.
- **Funding semantics:** `fundingRate` is the **absolute** rate in quote currency (USD per unit);
  `relativeFundingRate` is the fraction to display (≈ `fundingRate / indexPrice`). Multiply
  `relativeFundingRate` by 100 for a percentage. The REST ticker does **not** include the next
  funding time — that is only in the WebSocket feeds (`next_funding_rate_time`), and the historical
  series is hourly.
- **No open-interest history endpoint** exists publicly; only the current `openInterest`.

### B4.2 Mapping to `MarketStats`

```ts
{
  price: last, markPrice, indexPrice, oraclePrice: indexPrice,
  bidPrice: bid, askPrice: ask,
  high24h, low24h, prevDayPrice: open24h, changePct: change24h,
  baseVolume24h: vol24h, quoteVolume24h: volumeQuote,
  openInterest,                 // base units -> openInterestContracts
  openInterestValue: openInterest * indexPrice,
  fundingRate: relativeFundingRate,     // fraction
  fundingIntervalHours: 1,
  nextFundingAt: <from WS next_funding_rate_time>,
  updatedAt: Date.parse(lastTime),
}
```

## B5. Recent trades — `GET /derivatives/api/v3/history`

```
GET https://futures.kraken.com/derivatives/api/v3/history?symbol=PF_XBTUSD&lastTime=2026-11-25T19:00:00Z
```

```json
{"result":"success","history":[
 {"time":"2026-11-25T19:12:16.689Z","trade_id":100,"price":59890,"size":0.0001,
  "side":"sell","type":"fill","uid":"1b9d1946-...","sequence_id":"112170072"}]}
```

- Returns the **most recent 100 trades**, newest first; `lastTime` pages backwards.
- Depth: ~7 days or to the last trading-engine restart (docs), whichever is sooner.
- `side` is the taker side (`buy`/`sell`); `size` base units; `price` USD; `time` ISO.
- No REST "recent trades" endpoint other than `/history`.

## B6. Order book snapshot — `GET /derivatives/api/v3/orderbook`

```
GET https://futures.kraken.com/derivatives/api/v3/orderbook?symbol=PF_XBTUSD
```

```json
{"result":"success","serverTime":"...","orderBook":{
 "bids":[[60102,0.0313], ...],"asks":[[60103,0.0158], ...]}}
```

- Returns the **entire non-cumulative book**; there is **no depth parameter** (a `depth=5` query is
  ignored — captured 1091 bids / 1508 asks, ~43 KB for BTC perp). Trim client-side.
- No timestamp per level; use `serverTime`.
- WS `book_snapshot`/`book` deliver snapshots plus sequenced deltas (see B8).

## B7. Funding rate history (and open interest)

```
GET https://futures.kraken.com/derivatives/api/v3/historical-funding-rates?symbol=PF_XBTUSD
```

```json
{"result":"success","serverTime":"2026-11-25T19:13:44Z","rates":[
 {"timestamp":"2025-11-19T09:00:00Z","fundingRate":1.0705935085308323,
  "relativeFundingRate":0.000011712968055556},
 {"timestamp":"2026-11-25T19:00:00Z","fundingRate":0.6595682943701032,
  "relativeFundingRate":0.000011055891666667}]}
```

- **One year of hourly rates returned in a single unauthenticated call** (8910 consecutive hourly
  observations on 2026-11-25, ~1 MB), sorted ascending by `timestamp`.
- **The docs example path `/derivatives/api/v3/historicalfundingrates` (no hyphens) returns 404.**
  Use the hyphenated `/historical-funding-rates` path above.
- Only `symbol` accepted (perps only; dated futures return an error).
- **Funding interval = 1 hour.** Verified two ways: consecutive hourly timestamps in this endpoint and
  `next_funding_rate_time` from WS landing on the next whole hour (`2026-11-25T20:00:00Z` from
  ~19:2x). `fundingRateCoefficient` (value 8) is present but undocumented — do not infer the interval
  from it.
- **Open interest history: not available** via public REST or WS. OI is snapshot-only in tickers.

## B8. WebSocket

### B8.1 Legacy Derivatives WebSocket v1 — `wss://futures.kraken.com/ws/v1`

> Deprecated; existing integrations work until **1 March 2027**. New/browser integrations should use
> the Unified WebSocket. Public market-data feeds need no auth (private feeds use a signed
> challenge).

Subscribe / unsubscribe:

```json
{"event":"subscribe","feed":"ticker","product_ids":["PF_XBTUSD"]}
{"event":"subscribe","feed":"trade","product_ids":["PF_XBTUSD"]}
{"event":"subscribe","feed":"book","product_ids":["PF_XBTUSD"]}
{"event":"unsubscribe","feed":"ticker","product_ids":["PF_XBTUSD"]}
```

Frames verified:

```json
{"event":"info","version":1}
{"event":"subscribed","feed":"ticker","product_ids":["PF_XBTUSD"]}
{"time":1795634235126,"product_id":"PF_XBTUSD",
 "funding_rate":0.6595682943701032,"funding_rate_prediction":1.427687986815,
 "relative_funding_rate":0.000011055891666667,"relative_funding_rate_prediction":0.0000238005,
 "next_funding_rate_time":1795636800000,"leverage":"100x","premium":0.0,"feed":"ticker",
 "bid":60066.0,"ask":60067.0,"bid_size":0.133,"ask_size":0.371,"volume":9833.1083,
 "dtm":0,"index":60054.09,"last":60052.0,"change":0.18,"suspended":false,
 "tag":"perpetual","pair":"XBT:USD","openInterest":2043.8857,
 "markPrice":59900.51747634612,"maturityTime":0,"post_only":false,
 "volumeQuote":575890430.8697,"open":59895.0,"high":60038.0,"low":57216.0}
{"feed":"trade_snapshot","product_id":"PF_XBTUSD","trades":[{"product_id":"PF_XBTUSD",
 "feed":"trade","uid":"...","side":"sell","type":"fill","time":1795633993159,
 "qty":0.0116,"price":59904.0,"seq":133470}]}
{"feed":"book_snapshot","product_id":"PF_XBTUSD","timestamp":1795634292910,
 "seq":69876691,"tickSize":null,"bids":[{"price":60102,"qty":0.0313}, ...],
 "asks":[{"price":60103,"qty":0.0158}, ...]}
{"feed":"book","product_id":"PF_XBTUSD","timestamp":..., "seq":..., "bids":[...],"asks":[...]}
{"event":"unsubscribed","feed":"ticker","product_ids":["PF_XBTUSD"]}
```

- Timestamps are **milliseconds**, `next_funding_rate_time` is ms, `maturityTime` is ms (0 for perps).
- `seq` on trade/book frames is a per-product sequence; gaps mean missed deltas.
- `leverage` gives the market max leverage (`"100x"`).
- Keepalive: **protocol-level WebSocket ping**, not JSON. Sending `{"event":"ping"}` returns
  `{"event":"alert","message":"Bad websocket message"}` (verified). The docs say "send a ping at
  least every 60 seconds". Browsers cannot send protocol ping frames manually; rely on continuous
  market data or use the Unified WS (JSON ping) in the browser.
- Errors/unknown messages arrive as `{"event":"alert","message":"..."}`.

### B8.2 Unified WebSocket — `wss://uws.kraken.com/v2/public` (recommended, browser-usable)

- v2 message format (`method`/`params`/`channel`) shared with spot WS v2. **Public channels need no
  auth**; private/trading use a Kraken WebSocket token from `GetWebSocketsToken` (not a Derivatives
  API key).
- Derivatives are supported today; **spot on UWS is planned for Q1 2027**, so keep using
  `wss://ws.kraken.com/v2` for spot.
- Subscribe (note `asset_class: "derivatives"` is required):

```json
{"method":"subscribe","params":{"channel":"ticker","asset_class":"derivatives","symbol":["PF_XBTUSD"]}}
{"method":"subscribe","params":{"channel":"trade","asset_class":"derivatives","symbol":["PF_XBTUSD"]}}
{"method":"subscribe","params":{"channel":"book","asset_class":"derivatives","symbol":["PF_XBTUSD"]}}
{"method":"subscribe","params":{"channel":"ohlc","asset_class":"derivatives","symbol":["PF_XBTUSD"],"interval":5}}
```

- Frames (captured):

```json
{"channel":"ticker","type":"snapshot","data":[{"symbol":"PF_XBTUSD",
 "timestamp":"2026-11-25T19:18:13.000002365Z","volume":9849.3932,
 "volume_quote":579682974.8419,"suspended":false,"bid":60102,"ask":60103,"last":60120,
 "low":57216,"high":60199,"open":59900,"mark":60127,"index":60122,"premium":-0.0326,
 "bid_qty":0.0002,"ask_qty":0.0703,"vwap":58854.689123579716,"change":220,
 "change_pct":0.37,"open_interest":2052.2063,"funding_rate":0.6595682943701032,
 "funding_rate_prediction":1.185650166555,"relative_funding_rate":0.000011055891666667,
 "relative_funding_rate_prediction":0.00001970775,"trades":253650,
 "next_funding_rate_time":"2026-11-25T20:00:00.000000000Z"}]}
```

- Channels for derivatives: `ticker`, `trade`, `book`, `ohlc`, `instrument`, `status`, `heartbeat`
  (plus private `executions`, `positions`, `balances`, `ledgers`, `margin`, trading channels).
- Keepalive: JSON ping `{"method":"ping"}` → `{"method":"pong",...}` at least every 60 s (same as
  spot v2). Book updates carry CRC32 checksums.
- Migration mapping from v1: `book`→`book`, `ticker`→`ticker`, `trade`→`trade`,
  `heartbeat`→`heartbeat`, `open_orders`/`fills`→`executions`.

## B9. Rate limits (derivatives)

Source: [Derivatives rate limits](https://docs.kraken.com/exchange/guides/futures/ratelimits.md).

- **Public endpoints have no cost and do not count against a budget** (explicit in docs). The budget
  applies to `/derivatives` private/trading endpoints: **500 cost units per 10 seconds**; trading
  costs 10 per send/edit/cancel, `accounts`/`openpositions`/`fills`(no cursor)/`openorders` cost 2,
  etc. Overruns return `{"result":"error","error":"apiLimitExceeded"}`.
- `/history` endpoints use a separate pool: **100 tokens, replenished 100 per 10 minutes**.
- WebSocket: **100 concurrent connections**, **100 requests per second** per connection (limit values
  subject to change).
- Practical: still throttle public polling (charts/tickers) to ~1 req/s per IP; capture showed no
  cost tracking but shared infrastructure/Cloudflare throttles exist.

## B10. Known pitfalls (derivatives)

1. **The API changed shape in 2026.** The live instrument list is now all `type:
   "flexible_futures"` with symbols `PF_*` (perps) and `FF_*_YYMMDD` (dated). Old examples using
   `PI_XBTUSD` / `FI_*` no longer resolve (`marketUnavailable`). Always discover symbols from
   `/instruments`.
2. **`GET /derivatives/api/v3/charts` is 404.** Candles live at
   `https://futures.kraken.com/api/charts/v1/{trade|mark|spot}/{symbol}/{resolution}` only.
3. **Funding history path is hyphenated**: `/historical-funding-rates`. The docs example
   `/historicalfundingrates` returns 404.
4. **Symbols use `XBT`, not `BTC`** (`PF_XBTUSD`, pair `XBT:USD`), while the docs schema example says
   `PF_BTCUSD` — trust `/instruments`.
5. **Candle `time` is milliseconds, but `from`/`to` params are seconds.** Easy 1000× bug.
6. **Funding is hourly**, not 8-hourly; and `fundingRate` is the **absolute** USD rate while
   `relativeFundingRate` is the fraction. Display `relativeFundingRate * 100`. Next funding time only
   comes from WS (`next_funding_rate_time`).
7. **No next-funding / OI history in REST.** OI history is unavailable publicly; OI is snapshot-only.
8. **Orderbook has no depth parameter** and returns the entire book — trim client-side and avoid
   polling it per frame.
9. **`/history` only returns 100 trades** (~7 days / since engine restart).
10. **CORS is broken for browser use** — ACAO is present but empty; proxy REST server-side.
11. **Legacy WS v1 uses protocol-level pings** — a JSON `{"event":"ping"}` is rejected with
    `{"event":"alert","message":"Bad websocket message"}`. Browsers should use UWS.
12. Dated futures (`FF_*`) are real expiring contracts (`lastTradingTime`, `tag` week/month/quarter/
    semiannual); do not model them as perpetuals with funding.
13. `contractSize` is `1` and `vol24h`/`openInterest`/sizes are already in **base units** (BTC) —
    don't multiply by a contract multiplier.
14. The current `marginLevels` are the professional schedule; retail depends on platform
    (`marginSchedules`) and can be much lower leverage.

## B11. Fixtures (derivatives)

| File | Is |
| :-- | :-- |
| `instruments.json` | PF_XBTUSD + FF_XBTUSD_261127 full instrument objects (nested arrays trimmed) |
| `tickers.json` | one perp (funding fields) + one dated future |
| `ticker-pf-xbtusd.json` | single-ticker endpoint payload |
| `charts-trade-1h.json`, `charts-mark-1h.json` | 2 candle objects + `more_candles` |
| `orderbook-pf-xbtusd.json` | full-book response trimmed to 2 levels/side |
| `history-pf-xbtusd.json` | 2 trades |
| `historical-funding-rates-pf-xbtusd.json` | 2 hourly funding rates |
| `instrument-status.json` | 2 status records |
| `ws-v1-info.json`, `ws-v1-subscribed-ticker.json`, `ws-v1-ticker.json`, `ws-v1-trade-snapshot.json`, `ws-v1-book-snapshot.json`, `ws-v1-book-update.json` | legacy WS v1 frames |
| `uws-status.json`, `uws-subscriptions.json`, `uws-ticker-pf-xbtusd.json`, `uws-trade-pf-xbtusd.json` | Unified WS frames (derivatives) |

---

# Part C — quick mapping summary

| Project type | Kraken spot | Kraken derivatives |
| :-- | :-- | :-- |
| `Instrument.symbol` | `BTC/USD` with `assetVersion=1` (legacy default: `altname` `XBTUSD`; WS v2: `BTC/USD`) | `symbol` (`PF_XBTUSD`) |
| `tickSize` | `tick_size` | `tickSize` |
| `stepSize` | `10^-lot_decimals` | `10^-contractValueTradePrecision` |
| `contractSize` | 1 | 1 (sizes in base units) |
| `maxLeverage` | max(`leverage_buy`) | `1 / marginLevels[0].initialMargin` (100) or WS `leverage` |
| `fundingIntervalHours` | — | 1 |
| `expiry` | — | `lastTradingTime` on `FF_*` |
| `MarketStats.price` | `c[0]` | `last` |
| 24h base volume | `v[1]` | `vol24h` |
| 24h quote volume | `v[1] × p[1]` (derived) | `volumeQuote` |
| `fundingRate` | — | `relativeFundingRate` (fraction) |
| OI | — | `openInterest` (base units) |
| `Candle` row | `[t,o,h,l,c,vwap,vol,count]` seconds | `{time ms,o,h,l,c,v}` strings |
| `Trade.side` | taker (`b`/`s`) | taker (`buy`/`sell`) |
| `OrderBook` | `Depth` `[price,vol,ts]` ≤500/side | full book `[price,qty]`, trim |
| Live candles | WS `ohlc` channel | WS UWS `ohlc` channel / v1 (none) |
| Live book | WS `book` (checksum) | WS `book` (`seq` in v1, checksum in UWS) |

# Sources

Live probes on 2026-11-25 19:10–19:22 UTC against `api.kraken.com`, `ws.kraken.com`,
`futures.kraken.com`, `uws.kraken.com`. Docs consulted:
[REST rate limits](https://docs.kraken.com/exchange/guides/rest/ratelimits.md),
[Historical data](https://docs.kraken.com/exchange/guides/general/historical-data.md),
[Spot WS overview](https://docs.kraken.com/exchange/guides/websockets/introduction.md),
[Spot WS v2 channels](https://docs.kraken.com/exchange/api-reference/spot-websocket-v2/ticker.md),
[Derivatives REST](https://docs.kraken.com/openapi/futures-rest.yaml),
[Derivatives rate limits](https://docs.kraken.com/exchange/guides/futures/ratelimits.md),
[Derivatives WebSocket (deprecation)](https://docs.kraken.com/exchange/guides/futures/websockets.md),
[Unified WebSocket](https://docs.kraken.com/exchange/api-reference/unified-websocket.md),
[Spot OpenAPI](https://docs.kraken.com/openapi/spot-rest.yaml).
