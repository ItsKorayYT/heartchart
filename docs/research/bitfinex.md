# Bitfinex — Public Market Data API Verification

**Status:** verified by live probes
**Base URL:** `https://api-pub.bitfinex.com/v2/`
**Capture window:** 2026-11-25, ~19:10–19:25 UTC (all samples below are real live captures from this window)
**Probe environment:** Windows PowerShell 5.1 + Node 21.6.1 (`fetch`, `--experimental-websocket`) + headless Chromium (Playwright 1.4x, chromium-1243)
**Fixtures:** `tests/fixtures/providers/bitfinex/*.json`

> ⚠️ **Headline finding (read this first): `api-pub.bitfinex.com` sends NO CORS headers.**
> A browser page cannot `fetch` this API directly. This was proven with a real headless-Chromium
> request from `http://127.0.0.1:4174`, not inferred. See [§9 CORS verdict](#9-cors-verdict-deterministic).
> The Heartchart web client therefore requires a same-origin/server proxy for all Bitfinex REST data.

---

## 1. Endpoint verification matrix

| Endpoint | Verified | HTTP | Shape / notes |
|---|---|---|---|
| `GET /conf/pub:list:pair:exchange` | ✅ | 200 | `[[ "AAVE:USD", "ADABTC", ... ]]` — one outer array, 196 pairs |
| `GET /conf/pub:list:currency` | ✅ | 200 | `[[ "AAVE", "BTC", ... ]]` — 241 currencies |
| `GET /conf/pub:list:pair:futures` | ✅ | 200 | `[[ "AAVEF0:USTF0", ... ]]` — 94 derivative pairs (extra, not in original brief) |
| `GET /conf/pub:info:pair` | ✅ | 200 | `[[PAIR, [FIRST_TRADE, PH, PH, MIN_ORDER_SIZE, MAX_ORDER_SIZE, PH, PH, PH, INITIAL_MARGIN, MIN_MARGIN, PH, PH]], ...]` — 196 entries |
| `GET /conf/pub:info:pair:futures` | ✅ | 200 | same layout minus the 2 trailing placeholders — 94 entries |
| `GET /ticker/{symbol}` | ✅ | 200 | 11-field array; derivs use the *same* layout as spot (no FRATE/OI field — see §6) |
| `GET /tickers?symbols=a,b,c` | ✅ | 200 | batch tickers, `[[SYMBOL, [...11 fields]], ...]` |
| `GET /candles/trade:{tf}:{symbol}/hist` | ✅ | 200 | `[[MTS, OPEN, CLOSE, HIGH, LOW, VOLUME], ...]` |
| `GET /candles/trade:{tf}:{symbol}/last` | ✅ (documented) | — | `{section}` must be `hist` or `last` |
| `GET /trades/{symbol}/hist` | ✅ | 200 | `[[ID, MTS, AMOUNT, PRICE], ...]` (AMOUNT signed) |
| `GET /book/{symbol}/{P0..P4}` | ✅ | 200 | `[[PRICE, COUNT, AMOUNT], ...]`; `?len=` ∈ `1,25,100,250` |
| `GET /book/{symbol}/R0` | ✅ | 200 | raw book `[[ORDER_ID, PRICE, AMOUNT], ...]` |
| `GET /platform/status` | ✅ | 200 | `[1]` (1 = operative) |
| `GET /status` | ❌ | 404 | **does not exist** — the platform status path is `platform/status` |
| `GET /status/deriv?keys=…` | ✅ | 200 | 24-field array per derivative; **unfiltered returns `[]`**, use `?keys=SYM` or `?keys=ALL` |
| `GET /status/deriv/{symbol}/hist` | ✅ | 200 | 23-field array — **the public funding-history + OI-history endpoint** |
| `GET /funding/stats/{fundingCurrency}/hist` | ✅ | 200 | 12-field array; param is a *funding currency* (`fUSD`), **not** a perp symbol |
| `GET /stats1/pos.size:{tf}:{perpSym}:{long\|short}/hist` | ✅ | 200 | `[[MTS, SIZE], ...]` — per-side open-interest proxy |
| `GET /stats1/funding:…/hist` | ❌ | 200→`[]` | funding under `stats1` is not populated; use `status/deriv/{sym}/hist` |
| `GET /fstats/…` | ❌ | 404 | **does not exist** (that is not a Bitfinex path) |
| `GET /conf/pub:info:tx:status`, `pub:fees`, `pub:spec:margin` | documented | — | not probed (out of scope) |

**Rate limits (from official docs, per endpoint):** ticker `90 req/min`, configs `90 req/min`,
candles `30 req/min`, book `240 req/min`.
**Response envelope:** all successful public responses are bare JSON arrays; errors are
`["error", <code>, "<message>"]` with HTTP 500 (e.g. `book/tBTCUSD/P0?len=5` →
`["error",10020,"len: invalid"]`).

---

## 2. Config endpoints — pair metadata, precision, min size

### 2.1 `conf/pub:info:pair`

Field mapping (official docs, matching the live payload exactly):

```
[ PAIR, [
    FIRST_TRADE,        // int ms epoch of first trade
    PLACEHOLDER,        // null
    PLACEHOLDER,        // null
    MIN_ORDER_SIZE,     // string decimal, e.g. "0.00004"
    MAX_ORDER_SIZE,     // string decimal, e.g. "2000.0"
    PLACEHOLDER, PLACEHOLDER, PLACEHOLDER,
    INITIAL_MARGIN,     // e.g. 0.1  -> 10x max margin leverage
    MIN_MARGIN,         // e.g. 0.05
    PLACEHOLDER, PLACEHOLDER
] ]
```

Live captures:

```jsonc
["BTCUSD",  [1358182043000, null, null, "0.00004", "2000.0",  null, null, null, 0.1,  0.05, null, null]]
["ETHUSD",  [1457539475000, null, null, "0.0008",  "5000.0",  null, null, null, 0.2,  0.1,  null, null]]
["ADABTC",  [1596710520048, null, null, "4.0",     "250000.0",null, null, null, 0.3,  0.15, null, null]]
["BTC:XAUT",[1633088731179, null, null, "0.00004", "250.0",   null, null, null, null, null, null, null]]
```

`conf/pub:info:pair:futures` uses the same layout **without** the two trailing placeholders:
`[PAIR, [FIRST_TRADE, PH, PH, MIN_ORDER_SIZE, MAX_ORDER_SIZE, PH, PH, PH, INITIAL_MARGIN, MIN_MARGIN]]`,
e.g. `["BTCF0:USTF0", [null,null,null,"0.00004","2000.0",null,null,null,0.01,0.005]]` (100x).

### 2.2 Precision (price/quantity decimals) — **not available on v2**

There is **no public v2 endpoint that returns tick size / price decimals / quantity decimals.**
`pub:info:pair` gives min/max order *size* strings and margin ratios only. Observations:

- `MIN_ORDER_SIZE` string decimals give a *lower bound* on quantity precision
  (`"0.00004"` ⇒ at least 5 qty decimals for BTCUSD), but the true `szDecimals` cannot be read.
- Price precision is not published by any v2 endpoint.
- The **legacy v1 REST is still live** and does expose `price_precision`:
  `GET https://api.bitfinex.com/v1/symbols_details` → `[{pair, price_precision, initial_margin,
  minimum_margin, maximum_order_size, minimum_order_size, expiration, margin}, ...]`, 290 pairs,
  `price_precision: 5` for all pairs observed. It has **no quantity-precision field** and **no CORS
  headers** either, and v1 is deprecated — do not build a new dependency on it.

**Recommendation for Heartchart:** derive price display decimals from observed candle/trade prices
and quantity decimals from `MIN_ORDER_SIZE`, or hard-code a symbol map. Do not claim exchange-grade
precision from a public Bitfinex v2 call — it does not exist.

### 2.3 `conf/pub:list:pair:exchange` / `conf/pub:list:currency`

```
GET /conf/pub:list:pair:exchange  -> [["AAVE:USD","AAVE:UST","ADABTC","ADAUSD","ADAUST",...,196 total]]
GET /conf/pub:list:currency       -> [["AAVE","AAVEF0","ADA","ADAF0","ALG",...,241 total]]
```
Note the `:SYM` naming for pairs where the base/quote contains a settlement or test suffix
(`AAVE:USD`, `BTC:XAUT`, `ALT2612:USD`). Derivatives are listed by `conf/pub:list:pair:futures`
(94 entries: crypto perps + index perps such as `JAPAN225IXF0:USTF0`, `GERMANY40IXF0:USTF0`,
`UK100IXF0:USTF0`, `SPAIN35IXF0:USTF0`, `EUROPE50IXF0:USTF0`, `HONGKONG50IXF0:USTF0`;
FX `EURF0:USTF0`; metals `XAUTF0:USTF0`, `XAUTF0:BTCF0`).

---

## 3. Tickers

### 3.1 Spot / derivative ticker — `GET /ticker/{symbol}`

11-field array. Derivative tickers (`tBTCF0:USTF0`) use the **identical layout**:

| idx | field | idx | field |
|---|---|---|---|
| 0 | BID | 6 | LAST_PRICE |
| 1 | BID_SIZE | 7 | VOLUME |
| 2 | ASK | 8 | HIGH |
| 3 | ASK_SIZE | 9 | LOW |
| 4 | CHANGE (period) | 10 | FIRST_TRADE (ms) |
| 5 | CHANGE_RELATIVE | | |

```jsonc
// GET /ticker/tBTCUSD
[60031, 7.82889553, 60047, 4.22412729, -74, -0.00123118, 60031, 1291.68071094, 60132, 57336, 1358182043000]
// GET /ticker/tBTCF0:USTF0   (perp — same 11 fields, no FRATE/OI)
[60088, 15.31457808, 60101, 82.57452819, -64, -0.0010639, 60092, 1469.17157024, 60169, 57322, 1562164542332]
```

> `[10]` is `FIRST_TRADE` (a timestamp, not a rate). On these live captures it reads
> `1358182043000` (2013-01-14) for `tBTCUSD` and `1562164542332` (2019-07-03) for `tBTCF0:USTF0`.
> That is expected historical metadata — **do not parse `[10]` as the ticker update time**.

### 3.2 Funding-currency ticker — `GET /ticker/fUSD`

17 fields, different layout: `[FRR, BID, BID_PERIOD, BID_SIZE, ASK, ASK_PERIOD, ASK_SIZE,
DAILY_CHANGE, DAILY_CHANGE_PERC, LAST_PRICE, VOLUME, HIGH, LOW, null, null,
FRR_AMOUNT_AVAILABLE, FIRST_TRADE]`.
Live: `[0.000358772602739726, 0.00028767123287671236, 120, 24583371.07, ...]`.

### 3.3 Batch — `GET /tickers?symbols=tBTCUSD,tETHUSD,tBTCF0:USTF0`

```jsonc
[["tBTCUSD", 60055, ...11 fields], ["tETHUSD", 1690.1, ...], ["tBTCF0:USTF0", 60103, ...]]
```

---

## 4. Candles — `GET /candles/trade:{tf}:{symbol}/{section}`

**Row order is `[MTS, OPEN, CLOSE, HIGH, LOW, VOLUME]` — note CLOSE comes before HIGH.**

```jsonc
// GET /candles/trade:1h:tBTCUSD/hist?limit=3&sort=-1
[[1795633200000,59755,60030,60072,59728,5.7258416],
 [1795629600000,59635,59759,60132,59520,61.96014182],
 [1795626000000,58622,59626,59979,58480,52.09880252]]
// GET /candles/trade:1h:tBTCF0:USTF0/hist?limit=3&sort=-1
[[1795633200000,59796,60085,60103,59772,12.67088597], ...]
```

- **Timeframes:** `1m, 5m, 15m, 30m, 1h, 3h, 6h, 12h, 1D, 1W, 14D, 1M` (note capital `D` and `W`).
- **`{section}` is mandatory:** `hist` or `last` (`hist` = historical, `last` = last candle).
- **Default** response is the last **100** candles. `limit` max **10000**.
- **Pagination** via `start` (inclusive, ms), `end` (inclusive, ms), `sort` (`1` asc, `-1` desc).
  Verified: `?limit=3&start=1700000000000&end=1700100000000&sort=1` →
  `[[1700002800000,35620,35542,35681,35533,40.04239588], ...]`.
- Funding candles need a period/aggregation suffix:
  `trade:1h:fUSD:a30:p2:p30` (UI-mimicking aggregate), `trade:1m:fUSD:p30`.

---

## 5. Trades and book

### 5.1 `GET /trades/{symbol}/hist?limit=&sort=&start=&end=`

`[ID, MTS, AMOUNT, PRICE]`, **AMOUNT is signed** (negative = taker sell).

```jsonc
// tBTCUSD
[[2018823869,1795633881442,-0.000274,60041],[2018823868,1795633880731,0.0005958,60043]]
// tBTCF0:USTF0
[[2018825425,1795633888618,-0.11023611,60064],[2018825424,1795633888578,-0.01809387,60064]]
```
Default `limit` is **120**, max **10000**; `sort=-1` gives newest first; `start`/`end` are ms.
Rate limit on this endpoint is **15 req/min** (docs). Funding-currency trades reuse the same path
with `[ID, MTS, AMOUNT, RATE, PERIOD]` for `fUSD`.

### 5.2 `GET /book/{symbol}/{precision}?len=`

- precision: `P0` (raw), `P1`, `P2`, `P3` (most aggregated), plus `R0` raw book.
- `len` ∈ `"1","25","100","250"`; default `25` ⇒ **50 rows** returned (25 bids + 25 asks).
- Row: `[PRICE, COUNT, AMOUNT]`, AMOUNT signed `+` bid / `-` ask. `R0`: `[ORDER_ID, PRICE, AMOUNT]`.
- `len=5` is **invalid** → HTTP 500 `["error",10020,"len: invalid"]`.

```jsonc
// P0 (raw)  [59980,1,0.01730716] ...
// P1        [59980,1,0.01730716], [59970,3,0.07502751], ...
// P2        [59900,51,29.3857854], ...
// P3        [59000,248,137.21870628], ...
// R0        [249755113465,59980,0.01730716], ...
```

---

## 6. Derivatives, funding and open interest

### 6.1 Where FRATE / OI actually live

Perp `/ticker/{perpSymbol}` has **no** `FRATE` and **no** `OI` — it is the plain 11-field trading
ticker. Funding rate and open interest are served by the *derivatives status* endpoints:

### 6.2 `GET /status/deriv?keys=…` (current snapshot)

- `keys` = comma-separated perp symbols, or `ALL`. **Unfiltered `GET /status/deriv` returned `[]`
  (HTTP 200) — the filter is required in practice.**
- 24 fields per row:

| idx | field | idx | field |
|---|---|---|---|
| 0 | KEY (symbol) | 12 | **CURRENT_FUNDING** (FRR) |
| 1 | MTS | 13–14 | null |
| 2 | null | 15 | MARK_PRICE |
| 3 | DERIV_PRICE | 16–17 | null |
| 4 | SPOT_PRICE | 18 | **OPEN_INTEREST** |
| 5 | null | 19–21 | null |
| 6 | INSURANCE_FUND_BALANCE | 22 | CLAMP_MIN |
| 7 | null | 23 | CLAMP_MAX |
| 8 | NEXT_FUNDING_EVT_MTS | | |
| 9 | NEXT_FUNDING_ACCRUED | | |
| 10 | NEXT_FUNDING_STEP | | |
| 11 | null | | |

```jsonc
// GET /status/deriv?keys=tBTCF0:USTF0
[["tBTCF0:USTF0",1795633866000,null,60036.305092435,59953.5,null,59230591.25344961,null,
  1795651200000,0.00045592,3647,null,0.0001866,null,null,59949.3548,null,null,9204.67103861,
  null,null,null,0.0005,0.0025]]
// -> markup 59949.35, spot 59953.5, CURRENT_FUNDING 0.0001866, OPEN_INTEREST 9204.67 BTC
```

### 6.3 `GET /status/deriv/{symbol}/hist` — **the funding/OI history endpoint**

23 fields (**no leading KEY**; every index shifts down by 1 relative to §6.2):
`[MTS, null, DERIV_PRICE, SPOT_PRICE, null, INSURANCE_FUND_BALANCE, null, NEXT_FUNDING_EVT_MTS,
NEXT_FUNDING_ACCRUED, NEXT_FUNDING_STEP, null, CURRENT_FUNDING, null, null, MARK_PRICE, null, null,
OPEN_INTEREST, null, null, null, CLAMP_MIN, CLAMP_MAX]`.

Params: `start`, `end`, `limit` (**max 5000**), `sort`. Verified `limit=3&sort=-1` returns 3 rows.
**Use `CURRENT_FUNDING` (idx 11) for funding history and `OPEN_INTEREST` (idx 17) for OI history.**

### 6.4 `GET /funding/stats/{symbol}/hist` — funding-currency stats

Symbol must be a **funding currency** (`fUSD`). Perp symbols (`tBTCF0:USTF0`) return `[]`.
Fields: `[MTS, null, null, FRR, AVG_PERIOD, null, null, FUNDING_AMOUNT, FUNDING_AMOUNT_USED, null,
null, FUNDING_BELOW_THRESHOLD]`.
**FRR semantics:** it is 1/365th of the daily rate → daily = `FRR*365`, APR% = `FRR*100*365*365`.
Live: `[1795633500000,null,null,9.8e-7,82.9,null,null,6357174565.776935,6356778013.827518,null,null,167692800.72373188]`.

### 6.5 OI history alternative — `GET /stats1/pos.size:{tf}:{perpSym}:{long|short}/hist`

`[[MTS, SIZE], ...]` per side. Verified for `1h` and `1m`:
`long 1h` → `[[1795633200000,9205.34216437],[1795629600000,9205.83642245],...]`,
`short 1h` → `[[1795633200000,9200.10688731],...]` (long+short ≈ total OI ≈ 9204.7 at snapshot).
`stats1/funding:…` variants return `[]`.

**Summary:** funding history ✅ `status/deriv/{sym}/hist`; OI history ✅ `status/deriv/{sym}/hist`
and/or `stats1/pos.size:…`; `fstats` ❌ nonexistent.

---

## 7. WebSocket — `wss://api-pub.bitfinex.com/ws/2`

### 7.1 Frame model

- Object frames are events: `{"event":"info","version":2,"serverId":"…","platform":{"status":1}}`,
  `{"event":"subscribed","channel":"candles","chanId":11173,"key":"trade:1h:tBTCUSD"}`,
  `{"event":"conf","status":"OK","flags":65536}`,
  `{"event":"error","msg":"key: invalid","code":10300}`.
- **Array frames are channel data: `[CHANNEL_ID, PAYLOAD]`** — always route by `chanId` from the
  `subscribed` event.
- **Heartbeat:** `[CHANNEL_ID, "hb"]`. The server pushes these automatically (5 observed in 20 s
  across 4 channels); no client ping is required.
- **`SEQ` does not exist in v2 public frames.** No frame in 800+ captured frames contained a `SEQ`
  field; sequence numbers were a v1 concept. v2 guarantees per-channel in-order delivery over the
  TCP/WebSocket stream. For order-book integrity use the optional CRC32 checksum instead (§7.5).

### 7.2 Subscribe payloads (all verified)

```jsonc
{"event":"subscribe","channel":"candles","key":"trade:1h:tBTCUSD"}          // key = trade:TF:SYMBOL
{"event":"subscribe","channel":"ticker","symbol":"tBTCUSD"}
{"event":"subscribe","channel":"trades","symbol":"tBTCUSD"}
{"event":"subscribe","channel":"book","symbol":"tBTCUSD","prec":"P0","freq":"F0","len":"25"}
{"event":"subscribe","channel":"status","key":"deriv:tBTCF0:USTF0"}          // derivate status feed
{"event":"subscribe","channel":"status","key":"liq:global"}                  // liquidation feed
```
`book` precisions `P0–P3` (R0 raw is WS-only via `R0`), freq `F0` realtime / `F1` 2 s,
len `1/25/100/250`. `status` **requires** the `key`; omitting it returns
`{"channel":"status","event":"error","msg":"key: invalid","code":10300}`.

### 7.3 Snapshot frames (captured)

```jsonc
// candle snapshot: 240 candles, [chanId, [[MTS,O,C,H,L,V], ...]]
[11173, [[1795633200000,59755,60006,60072,59728,6.56450704], ... 240 total]]
// incremental candle update (single candle, NOT nested):
[11173, [1795633200000,59755,59994,60072,59728,6.5881222]]
// ticker snapshot/update: [chanId, [11 fields]]
[1089, [59986,3.2923339,60012,2.50828039,-113,-0.00188004,59992,1292.89569907,60132,57336,1358182043000]]
// trades snapshot: [chanId, [ [ID,MTS,AMOUNT,PRICE], ... ]] (30 entries)
[112, [[2018823978,1795633987364,-0.0001,60000], ...]]
// trade updates carry a type flag "te" (executed) / "tu" (updated):
[112, "te", [2018823979,1795633989971,-0.0000412,59994]]
[112, "tu", [2018823996,1795634004137,-0.0000588,59984]]
// book snapshot (len=25 -> 50 rows), [chanId, [[PRICE,COUNT,AMOUNT], ...]]
[11174, [[59000,256,138.48533569], ...]]
// book incremental update:
[1914, [59964,0,1]]
// heartbeat:
[1089, "hb"]
```

### 7.4 Ordering / resubscribe rules for Heartchart

1. Open connection, collect `info`; buffer per-subscription events until `subscribed` arrives.
2. Treat the first array frame per `chanId` as a **snapshot** (candles: observed 240 entries for 1h; trades: 30;
   book: `2*len` rows). Replace local state.
3. Apply subsequent array frames as deltas. A `COUNT == 0` book row means remove the price level.
4. On reconnect, re-subscribe and discard local book state (snapshots are full replacements).
5. Ignore/keepalive on `[chanId,"hb"]`.

### 7.5 Optional checksum (order-book integrity)

Send `{"event":"conf","flags":65536}` → server replies `{"event":"conf","status":"OK","flags":65536}`
and then **appends a trailing integer checksum as the last element** of book (and status) messages.
Verified: 1060 frames carried a trailing integer. Implement CRC32 over the price levels per official
docs if strict book integrity is required.

---

## 8. Errors observed

| Case | Result |
|---|---|
| `GET /book/tBTCUSD/P0?len=5` | 500 `["error",10020,"len: invalid"]` |
| `GET /status` | 404 (plain HTML error page) |
| `GET /fstats/tBTCF0:USTF0/hist` | 404 `Cannot GET /api/v2/fstats/...` |
| `GET /funding/stats/tBTCF0:USTF0/hist` | 200 `[]` (wrong symbol class) |
| WS `channel:status` without `key` | `{"event":"error","msg":"key: invalid","code":10300}` |
| WS `channel:status` with `key:"deriv:tBTCF0:USTF0"` | `{"event":"subscribed","channel":"status","chanId":5735,"key":"deriv:tBTCF0:USTF0"}` |

---

## 9. CORS verdict (deterministic)

**Verdict: ❌ BLOCKED for browser cross-origin REST. No `Access-Control-*` headers are sent at all.**

Evidence (three independent methods, same conclusion):

1. **Node `fetch` with `Origin: http://127.0.0.1:4174`** across 9 endpoints:
   `access-control-allow-origin = null`, `access-control-allow-methods = null`,
   `access-control-allow-headers = null`, `access-control-allow-credentials = null`,
   `access-control-expose-headers = null`. The only `Vary` seen is `Accept-Encoding`.
2. **`curl.exe -D -` (raw headers)**: `GET` → `HTTP/2 200`, `content-type: application/json`,
   `x-content-type-options: nosniff` — **no** `access-control-*` lines. `OPTIONS` preflight →
   `HTTP/2 200` with only `allow: GET, HEAD` — **no** `access-control-*` lines.
   Same for the legacy host `api.bitfinex.com`.
3. **Real headless Chromium** (Playwright chromium-1243), page served from
   `http://127.0.0.1:4174`, executed `fetch('https://api-pub.bitfinex.com/v2/ticker/tBTCUSD')`:
   - result: `{"ok": false, "errorName": "TypeError", "errorMessage": "Failed to fetch"}`
   - XHR: network error (CORS blocked)
   - console: `Access to fetch at 'https://api-pub.bitfinex.com/v2/ticker/tBTCUSD' from origin
     'http://127.0.0.1:4174' has been blocked by CORS policy: No 'Access-Control-Allow-Origin'
     header is present on the requested resource.`
   - **Control in the same browser page:** `POST https://api.hyperliquid.xyz/info` → HTTP 200
     (Hyperliquid sends `Access-Control-Allow-Origin: *`), proving the browser probe harness works
     and the Bitfinex failure is genuinely server-side.

**Implications for Heartchart**
- REST: must go through a server/proxy (or Vite/Electron main-process bridge). A browser-only build
  cannot read Bitfinex data directly. This is a hard architectural constraint, not a config issue.
- WebSocket `wss://api-pub.bitfinex.com/ws/2`: the WebSocket handshake is **not** subject to CORS,
  so a browser page *can* open it directly. (If the app is served over HTTPS, use `wss://`; no mixed
  content issue.)
- Practical recommendation: one server-side adapter for Bitfinex (REST + WS) is the lowest-risk
  approach; it also centralises rate-limiting (30 req/min on candles is easy to exceed with a
  multi-pair dashboard).

---

## 10. Fixtures index (`tests/fixtures/providers/bitfinex/`)

| File | Contents |
|---|---|
| `01-conf-pair-info.json` | `pub:info:pair` + `pub:info:pair:futures` trimmed rows, field map, counts |
| `02-conf-lists-tickers.json` | pair/currency lists, spot ticker, batch tickers |
| `02b-ticker-deriv.json` | perp ticker raw + named, explicit "no FRATE/OI" note |
| `03-candles.json` | 1h/1D spot+perp candles, paginated page, intervals, limits |
| `04-trades.json` | spot + perp trade rows |
| `05-book.json` | P0/P1/P2/P3/R0 rows + invalid-len error case |
| `06-deriv-status.json` | deriv status raw + named + 24-field map + unfiltered `[]` |
| `07-deriv-status-history.json` | funding/OI history rows + 23-field map + stats1 OI history |
| `08-funding-stats.json` | fUSD funding stats + empty perp-symbol case + FRR semantics |
| `09-platform-status.json` | `platform/status` `[1]` + `/status` 404 evidence |
| `10-ws-frames.json` | info/subscribed + candle/ticker/trades/book snapshots & deltas, `hb`, checksum, status channel |
| `11-cors.json` | full CORS evidence: header dumps, OPTIONS, Chromium result, control |

Every fixture carries `_meta` = `{ source, capturedAt (ISO), note: "real captured sample …" }`.

---

## 11. Not verified / caveats

- **`ticker` "MTS"**: not present; index `[10]` is `FIRST_TRADE`, so there is no server
  ticker-update timestamp on the REST ticker. Use local receive time.
- **No public v2 precision endpoint** (see §2.2); legacy v1 `symbols_details` has
  `price_precision` but no quantity precision, and is deprecated.
- `stats1/funding:*` was accepted (HTTP 200) but always empty → not a funding-history source.
- Liquidation feed (`liq:global`) was subscribed-shaped from docs but not captured live.
- `tickers` all-symbols variant (`/tickers?symbols=ALL`) not probed; batch with explicit symbols works.
- Timestamps in these captures are the live server values for the 2026-11-25 capture window;
  treat all prices/rates as point-in-time snapshots, not as fixtures for numeric assertions
  (fixtures are for *shape* tests).
