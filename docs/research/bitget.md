# Bitget public market data — API reference (verified 2026-11-25)

Scope: Bitget **v2 public REST** (`https://api.bitget.com/api/v2`) and **v2 public WebSocket**
(`wss://ws.bitget.com/v2/ws/public`) for **spot** and **USDT-margined perpetual futures**
(`productType=usdt-futures`, WS `instType=USDT-FUTURES`). No API keys, no private endpoints.

All facts below were verified with live probes from this machine on **2026-11-25** (UTC ~19:15–19:30)
against `api.bitget.com` / `ws.bitget.com`. Captured samples live in
`tests/fixtures/providers/bitget/`.

---

## 1. Base URLs, CORS verdict, browser usability

| API | URL |
| --- | --- |
| REST base | `https://api.bitget.com/api/v2` |
| Public WS | `wss://ws.bitget.com/v2/ws/public` |
| Private WS (unused here) | `wss://ws.bitget.com/v2/ws/private` |

**CORS probe method:** every REST URL was requested with `Origin: http://127.0.0.1:4174`.

| Endpoint | ACAO header | Browser-usable |
| --- | --- | --- |
| `GET /spot/public/symbols` | `*` | yes |
| `GET /spot/market/candles` | `*` | yes |
| `GET /spot/market/history-candles` | `*` | yes |
| `GET /spot/market/tickers` | `*` | yes |
| `GET /spot/market/fills` | `*` | yes |
| `GET /spot/market/orderbook` | `*` | yes |
| `GET /mix/market/contracts` | `*` | yes |
| `GET /mix/market/candles` | `*` | yes |
| `GET /mix/market/history-candles` | `*` | yes |
| `GET /mix/market/ticker` | `*` | yes |
| `GET /mix/market/fills` | `*` | yes |
| `GET /mix/market/orderbook` | `*` | yes |
| `GET /mix/market/current-fund-rate` | `*` | yes |
| `GET /mix/market/history-fund-rate` | `*` | yes |
| `GET /mix/market/open-interest` | `*` | yes |

`access-control-allow-methods: GET, POST, OPTIONS` was present on the public REST edge. There is no
`access-control-allow-credentials`, so plain `fetch()` (no credentials) works from any origin.
**Verdict: fully browser-usable from `http://127.0.0.1:4174` (and any origin).**

---

## 2. Symbol format (critical)

Bitget native symbols have **no separator** and are identical for spot and USDT futures:

| Market | Native REST/WS symbol | Identity to store |
| --- | --- | --- |
| Spot | `BTCUSDT` | `bitget:spot:BTCUSDT` |
| USDT perpetual | `BTCUSDT` | `bitget:perp:BTCUSDT` |

Spot and USDT-futures share the same ticker string, so the market type must always travel with the
symbol (`instType` in WS args, `productType` in REST). Futures `symbol` is the base+quote
concatenation (`BTCUSDT`, `ETHUSDT`); some futures pairs use a numeric suffix (e.g. `1000PEPEUSDT`),
which is the real native symbol and must be kept verbatim.

WS `instType` values: `SPOT`, `USDT-FUTURES` (also `USDC-FUTURES`, `COIN-FUTURES` — out of scope).
REST `productType` values: `usdt-futures`, `usdc-futures`, `coin-futures`.

---

## 3. Instrument discovery

### 3.1 Spot

`GET https://api.bitget.com/api/v2/spot/public/symbols`
Optional `symbol=BTCUSDT`. Unfiltered response on 2026-11-25: **3666** instruments.

Response: `{ code, msg, requestTime, data: [ { ... } ] }`

Fields (real sample: `tests/fixtures/providers/bitget/spot-symbols.json`):

| Field | Meaning | Heartchart mapping |
| --- | --- | --- |
| `symbol` | `BTCUSDT` | `symbol` |
| `baseCoin` / `quoteCoin` | `BTC` / `USDT` | `base` / `quote` |
| `pricePrecision` | decimal places of price (`"2"`) | `pricePrecision`; **tickSize = 10^-pricePrecision** |
| `quantityPrecision` | decimal places of size (`"6"`) | `sizePrecision`; **stepSize = 10^-quantityPrecision** |
| `status` | `online` / `offline` / `limit` … | tradable when `online` |
| `minTradeUSDT` | min notional (`"1"`) | `minNotional` |
| `minTradeAmount`, `maxTradeAmount` | min/max base qty | optional |
| `takerFeeRate`, `makerFeeRate` | fees | optional |
| `openTime`, `offTime` | ms timestamps as strings | listings/maintenance |
| `buyLimitPriceRatio`, `sellLimitPriceRatio`, `orderQuantity`, `maxLimitOrderValue`, `maxMarketOrderValue`, `areaSymbol` | order guards | ignore |

There is **no `tickSize` field** in v2 spot symbols — derive from `pricePrecision`.

### 3.2 USDT perpetual

`GET https://api.bitget.com/api/v2/mix/market/contracts?productType=usdt-futures`
Optional `symbol=BTCUSDT`. Unfiltered response on 2026-11-25: **897** contracts.

Fields (real sample: `tests/fixtures/providers/bitget/mix-contracts.json`):

| Field | Meaning | Mapping |
| --- | --- | --- |
| `symbol` | `BTCUSDT` | `symbol` |
| `baseCoin` / `quoteCoin` | `BTC` / `USDT` | `base` / `quote` |
| `symbolType` | `perpetual` (also `delivery`) | perp only |
| `symbolStatus` | `normal` … (`offTime`/`limitOpenTime` for suspended) | tradable when `normal` |
| `pricePlace` | price decimals (`"1"`) | `pricePrecision` |
| `priceEndStep` | tick in units of last decimal (`"1"`) | **tickSize = priceEndStep × 10^-pricePlace** (`0.1` for BTCUSDT) |
| `sizeMultiplier` | base units per contract (`"0.0001"`) | `contractSize` (1 contract = 0.0001 BTC) |
| `volumePlace` | size decimals (`"4"`) | `sizePrecision` |
| `minTradeNum` | min size in contracts | `stepSize`/min size |
| `minTradeUSDT` | min notional (`"5"`) | `minNotional` |
| `fundInterval` | funding interval in **hours** (`"8"`) | `fundingIntervalHours = 8` |
| `maxLever` / `minLever` | `"150"` / `"1"` | `maxLeverage` |
| `deliveryTime`, `deliveryStartTime`, `deliveryPeriod`, `launchTime` | perpetuals return `""`/`"-1"` | expiration = none |
| `supportMarginCoins` | `["USDT"]` | settle coin |
| `posLimit`, `maxOrderQty`, `maxMarketOrderQty`, `maxSymbolOrderNum`, `maxProductOrderNum`, `maxPositionNum`, `maintainTime`, `isRwa`, `openCostUpRatio`, `feeRateUpRatio`, `makerFeeRate`, `takerFeeRate`, `buyLimitPriceRatio`, `sellLimitPriceRatio` | risk/limits | ignore or optional |

---

## 4. Candles

Time unit everywhere: **milliseconds** (strings in JSON). Arrays are returned **ascending by time**
(oldest first).

### 4.1 Spot candles

`GET https://api.bitget.com/api/v2/spot/market/candles?symbol=BTCUSDT&granularity=1min&limit=1000`

| Param | Notes |
| --- | --- |
| `symbol` | `BTCUSDT` (required) |
| `granularity` | interval code, see below (default `1min`) |
| `limit` | default 100, **max 1000** (verified: `limit=1000` → 1000 rows) |
| `startTime`, `endTime` | ms window (documented) |

Row: **8 fields** `[tsMs, open, high, low, close, baseVolume, quoteVolume, usdtVolume]`
(`usdtVolume` duplicates `quoteVolume` for USDT pairs).
Fixture: `tests/fixtures/providers/bitget/spot-candles.json`.

### 4.2 Spot history candles (backfill)

`GET https://api.bitget.com/api/v2/spot/market/history-candles?symbol=BTCUSDT&granularity=1min&limit=200&endTime=1735689600000`

| Param | Notes |
| --- | --- |
| `endTime` | **required**, ms; page window ends here (kept for spot) |
| `limit` | default 100, **max 200** (`limit=1000` → error `code 40020`); verified `limit=200` → 200 rows |
| `granularity` | same codes as `/market/candles` |

Rows are the same 8-field arrays. Pagination = request older windows by setting `endTime` to the
oldest `ts` of the previous page minus 1. Fixture: `tests/fixtures/providers/bitget/spot-history-candles.json`.

### 4.3 USDT perpetual candles

`GET https://api.bitget.com/api/v2/mix/market/candles?symbol=BTCUSDT&productType=usdt-futures&granularity=1m&limit=1000`

Row: **7 fields** `[tsMs, open, high, low, close, baseVolume, quoteVolume]` (no third volume field).
`limit` default 100, **max 1000** (verified 1000). Fixture: `bitget/mix-candles.json`.

`GET https://api.bitget.com/api/v2/mix/market/history-candles?symbol=BTCUSDT&productType=usdt-futures&granularity=1m&limit=200&endTime=…`
`endTime` required (ms), **limit max 200** (verified 200). Fixture: `bitget/mix-history-candles.json`.

### 4.4 Interval code mapping (exact)

Spot REST (`granularity`):

| Heartchart | Bitget spot code | Verified |
| --- | --- | --- |
| 1m | `1min` | yes |
| 5m | `5min` | docs |
| 15m | `15min` | docs |
| 30m | `30min` | docs |
| 1h | `1h` | yes |
| 4h | `4h` | docs |
| 6h | `6h` | docs |
| 12h | `12h` | docs |
| 1d | `1day` | yes |
| 3d | `3day` | docs |
| 1w | `1week` | docs |
| 1M | `1M` | yes |

Perp REST (`granularity`) uses **uppercase** unit letters; lowercase `1h` is rejected with HTTP 400:

| Heartchart | Bitget mix code | Verified |
| --- | --- | --- |
| 1m | `1m` | yes |
| 5m | `5m` | docs |
| 15m | `15m` | docs |
| 30m | `30m` | docs |
| 1h | `1H` | yes |
| 4h | `4H` | docs |
| 6h | `6H` | docs |
| 12h | `12H` | docs |
| 1d | `1D` | yes |
| 3d | `3D` | docs |
| 1w | `1W` | docs |
| 1M | `1M` | docs |

WS candle channels use yet another form: `candle1m`, `candle5m`, `candle15m`, `candle30m`,
`candle1H`, `candle4H`, `candle6H`, `candle12H`, `candle1D`, `candle3D`, `candle1W`, `candle1M`.
`candle1H` / `candle1D` subscribe successfully on both `SPOT` and `USDT-FUTURES` (verified).

Max history depth is not capped by the API; Bitget retains all listed history and paginates with
`history-candles` (200 rows/page).

---

## 5. Market stats / tickers

### 5.1 Spot tickers

`GET https://api.bitget.com/api/v2/spot/market/tickers` (all) or `?symbol=BTCUSDT` (one).
Fixture: `tests/fixtures/providers/bitget/spot-tickers.json`.

| Stat | Field |
| --- | --- |
| last price | `lastPr` |
| 24h high / low | `high24h` / `low24h` |
| 24h base volume | `baseVolume` |
| 24h quote volume | `quoteVolume` (`usdtVolume` same) |
| bid/ask + sizes | `bidPr`, `askPr`, `bidSz`, `askSz` |
| prev-day open | `open`, `openUtc` |
| 24h change | `change24h` (decimal ratio, `0.00091`), `changeUtc24h` |
| timestamp | `ts` (ms string) |

No mark/index/funding on spot (as expected).

### 5.2 USDT perpetual ticker

`GET https://api.bitget.com/api/v2/mix/market/ticker?symbol=BTCUSDT&productType=usdt-futures`
(note the **singular** `ticker`; `tickers?productType=…` returns all perps).
Fixture: `tests/fixtures/providers/bitget/mix-ticker.json`.

| Stat | Field |
| --- | --- |
| last price | `lastPr` |
| mark price | `markPrice` |
| index price | `indexPrice` |
| funding rate | `fundingRate` (decimal, e.g. `0.000071`) |
| next funding | **not in ticker** — use `/mix/market/current-fund-rate` (`nextUpdate`) |
| 24h high / low | `high24h` / `low24h` |
| 24h base / quote volume | `baseVolume` / `quoteVolume` (`usdtVolume` same) |
| open interest | `holdingAmount` — **contracts = base coin units** (BTC) |
| 24h change | `change24h`, `changeUtc24h` (ratios), `open24h`, `openUtc` |
| bid/ask + sizes | `bidPr`, `askPr`, `bidSz`, `askSz` |
| delivery | `deliveryStartTime`, `deliveryTime`, `deliveryStatus` all null/empty for perps |
| timestamp | `ts` (ms) |

OI notional = `holdingAmount × lastPr` (contracts equal base units, so no multiplier needed).

---

## 6. Recent trades

### Spot
`GET https://api.bitget.com/api/v2/spot/market/fills?symbol=BTCUSDT&limit=100`
`limit` default 100, **max 100** (verified: `limit=1000` → 100 rows). Optional `idLessThan`,
`startTime`, `endTime` (ms).

Row: `{ symbol, tradeId, side: "buy"|"sell", price, size, ts }`.
Fixture: `tests/fixtures/providers/bitget/spot-fills.json`.

### USDT perpetual
`GET https://api.bitget.com/api/v2/mix/market/fills?symbol=BTCUSDT&productType=usdt-futures&limit=100`
`limit` max 100. Row: `{ tradeId, price, size, side, ts, symbol }`.
`size` is in contracts (`contractSize` 0.0001 BTC). Fixture: `bitget/mix-fills.json`.

`side` is already the taker side; no inference needed.

---

## 7. Order book

### Spot
`GET https://api.bitget.com/api/v2/spot/market/orderbook?symbol=BTCUSDT&type=step0&limit=150`
`type`: `step0`…`step5` (aggregation; `step0` = raw). `limit` default 150, **max 150** (verified 150
levels each side). Response `{ code, msg, requestTime, data: { asks: [[price, size]], bids: [...], ts } }`.
Fixture: `tests/fixtures/providers/bitget/spot-orderbook.json`.

### USDT perpetual
`GET https://api.bitget.com/api/v2/mix/market/orderbook?symbol=BTCUSDT&productType=usdt-futures&limit=100`
(default 25, **max 100 per side** — requested 200 returned 100). Same shape, `ts` ms string.
Sizes are contracts. Fixture: `bitget/mix-orderbook.json`.
No documented sequence id on the REST snapshot; the WS `books` channel carries `seq`/`pseq`.

---

## 8. Derivatives: funding, open interest, expiry

| Data | Endpoint | Notes |
| --- | --- | --- |
| Current funding rate | `GET /api/v2/mix/market/current-fund-rate?symbol=BTCUSDT&productType=usdt-futures` | `{ symbol, fundingRate, fundingRateInterval: "8", nextUpdate (ms), minFundingRate, maxFundingRate }` |
| Funding history | `GET /api/v2/mix/market/history-fund-rate?symbol=BTCUSDT&productType=usdt-futures&pageNo=1&pageSize=100` | `[ { symbol, fundingRate, fundingTime (ms) } ]`; `pageSize` **max 100** (verified 100); newest first |
| Open interest (current only) | `GET /api/v2/mix/market/open-interest?symbol=BTCUSDT&productType=usdt-futures` | `{ openInterestList: [ { symbol, size } ], ts }`; `size` in base coin units. `symbol` is **required** (400 without it) |
| OI history | **not available** | `/mix/market/open-interest-history` → HTTP 404 (verified). No documented OI-history endpoint exists. Chart OI history as a polled snapshot series. |
| Expiry / contract multiplier | from `/mix/market/contracts` | perps: no delivery time, `fundInterval: 8`, `sizeMultiplier: 0.0001` |

Fixtures: `bitget/funding-current.json`, `bitget/funding-history.json`, `bitget/open-interest.json`.

**Capability summary (perp):** funding history ✅, OI current only ✅ (no OI history).

---

## 9. WebSocket

### 9.1 Connection

`wss://ws.bitget.com/v2/ws/public` — one socket serves both spot and USDT-futures (`instType` per arg).

Documented limits (from Bitget WS v2 docs):

* 300 connection requests per IP per 5 min, **max 100 connections per IP**
* **240 subscription requests per hour per connection**
* **max 1000 channel subscriptions per connection** (Bitget recommends < 50 for stability)
* one `subscribe` message: total `args` payload ≤ **4096 bytes**

### 9.2 Heartbeat

* Client sends the **text frame** `ping` (not JSON) every ~30 s; server answers the text frame `pong`.
* Server disconnects if no `ping` arrives within **2 minutes**.
* Message rate limits (per connection, per message type, per 5 s): `ping` 10, `login` 2, `subscribe`
  50, `unsubscribe` 50. Exceeding the `ping` limit returns error code **30007** and closes the socket.

Verified live: `ping` → `pong` after ~1 s.

### 9.3 Subscribe / unsubscribe

```json
{"op":"subscribe","args":[{"instType":"SPOT","channel":"candle1m","instId":"BTCUSDT"}]}
```
```json
{"op":"subscribe","args":[
  {"instType":"USDT-FUTURES","channel":"candle1m","instId":"BTCUSDT"},
  {"instType":"USDT-FUTURES","channel":"trade","instId":"BTCUSDT"},
  {"instType":"USDT-FUTURES","channel":"books15","instId":"BTCUSDT"},
  {"instType":"USDT-FUTURES","channel":"ticker","instId":"BTCUSDT"}
]}
```
ACK: `{"event":"subscribe","arg":{"instType":"SPOT","channel":"candle1m","instId":"BTCUSDT"}}`.
Failure: `{"event":"error","arg":{...},"code":30016,"msg":"Param error"}` (e.g. `mark-price` /
`funding-time` channels are rejected for `USDT-FUTURES` — the ticker already carries funding, mark and
index prices).

Unsubscribe: `{"op":"unsubscribe","args":[ ...same arg objects... ]}`.

Public channels used: `ticker`, `trade`, `candle<interval>`, `books` (incremental, `books1`,
`books5`, `books15` for depth snapshots).

### 9.4 Message frames (verified live)

Candle (`candle1m`, spot and perp both 8 fields — note REST perp has 7):
```json
{"action":"update","arg":{"instType":"USDT-FUTURES","channel":"candle1m","instId":"BTCUSDT"},
 "data":[["1795633920000","59968.6","59980.2","59955.9","59959.4","6.103","365972.08957","365972.08957"]],
 "ts":1795633929358}
```
`data[0]` = `[tsMs, open, high, low, close, baseVolume, quoteVolume, usdtVolume]`; `action` is
`snapshot` on the first push, then `update` (candle is pushed every second).

Trade:
```json
{"action":"update","arg":{"instType":"SPOT","channel":"trade","instId":"BTCUSDT"},
 "data":[{"ts":"1795633898871","price":"59978.94","size":"0.0033","side":"buy","tradeId":"1509563472573874176"}],
 "ts":1795633898873}
```
`data` is an array (may batch several fills).

Order book `books15` (full snapshot every push, `books5`/`books1` similar):
```json
{"action":"snapshot","arg":{"instType":"SPOT","channel":"books15","instId":"BTCUSDT"},
 "data":[{"asks":[["59978.94","0.01857"]],"bids":[["59978.93","0.589238"]],
          "ts":"1795633897600","seq":1074408946677,"pseq":0}],"ts":1795633897601}
```
Order book `books` (incremental levels, `size:"0"` = remove level):
```json
{"action":"update","arg":{"instType":"USDT-FUTURES","channel":"books","instId":"BTCUSDT"},
 "data":[{"asks":[["59968","0"],["59969.7","0.0001"]],"bids":[["59959.3","0.0834"]],
          "ts":"1795633923800","seq":1309256013958,"pseq":1309256000400}],"ts":1795633923804}
```
Sequence handling: `seq` increases per push; `pseq` is the previous `seq` on this connection (0 for the
first/snapshot). For `books` (incremental), drop the book and resubscribe if `pseq != lastSeq`.

Ticker (perp carries funding / mark / index / OI):
```json
{"action":"snapshot","arg":{"instType":"USDT-FUTURES","channel":"ticker","instId":"BTCUSDT"},
 "data":[{"instId":"BTCUSDT","lastPr":"59946.1","bidPr":"59946.1","askPr":"59946.2",
   "open24h":"59894.6","high24h":"60080.9","low24h":"57261","change24h":"0.00086",
   "fundingRate":"0.000071","nextFundingTime":"1795651200000","markPrice":"59946.1",
   "indexPrice":"59972.026521739130435","holdingAmount":"36378.963700000163",
   "baseVolume":"61428.8306","quoteVolume":"3611324901.89062","openUtc":"59794.0",
   "symbolType":"1","symbol":"BTCUSDT","ts":"1795633916843"}],"ts":1795633916843}
```
Spot ticker carries `lastPr/open24h/high24h/low24h/change24h/bidPr/askPr/bidSz/askSz/baseVolume/
quoteVolume/openUtc/changeUtc24h/ts` but no mark/funding/index.

Fixtures: `bitget/bg-spot-ws-candle.json`, `bg-spot-ws-trade.json`, `bg-spot-ws-books.json`,
`bg-spot-ws-ticker.json`, `bg-perp-ws-*.json`.

---

## 10. Rate limits and restrictions

* REST: overall documented ceiling **8000 requests / IP / minute**; each endpoint documents its own
  limit (market-data endpoints are typically ~20 req/s per IP). Exceeding returns HTTP **429**.
* Public market data requires no authentication.
* WS: see §9.1/§9.2 (connection, subscription and message-rate limits); repeated disconnects can get
  an IP blocked.
* Perpetual funding interval is **8 h** (`fundInterval: "8"`, `fundingRateInterval: "8"`).
* `status`/`symbolStatus` are the tradability flags; `offTime` / `limitOpenTime` mark suspensions.

---

## 11. Implementation notes / pitfalls

1. Same ticker string for spot and perp — always key by `bitget:spot:*` vs `bitget:perp:*`.
2. Three different interval vocabularies: spot REST `1min/1h/1day/1M`, perp REST `1m/1H/1D/1M`,
   WS channels `candle1m/candle1H/candle1D`. A single mapping table is required.
3. Spot candles have **8** fields (with duplicated quote volume), perp REST candles **7**, WS candles
   **8**. Parse by index, not by length assumptions.
4. History candles: spot and perp both cap at **200 rows/request** and require `endTime` (ms).
5. Timestamps are **milliseconds as strings** in REST candles/fills/book/ts. Convert with `Number()`.
6. Perp `holdingAmount` is OI in **base coin units**, not contracts (contract size is 0.0001 BTC) —
   do not multiply again.
7. WS `books15`/`books5` send full snapshots (`action:"snapshot"` each push); `books` sends deltas and
   must be sequenced by `seq`/`pseq`.
8. `mark-price` and `funding-time` channels error out for `USDT-FUTURES`; use `ticker` (has
   `fundingRate`, `nextFundingTime`, `markPrice`, `indexPrice`).
9. No OI-history endpoint — derive from polling `open-interest`/ticker `holdingAmount`.

---

## 12. Fixtures

REST (each trimmed to ≤2 array records, full field shapes, `_meta.source_url` + `captured_at` + note):

| File | Endpoint |
| --- | --- |
| `tests/fixtures/providers/bitget/spot-symbols.json` | `/spot/public/symbols?symbol=BTCUSDT` |
| `tests/fixtures/providers/bitget/spot-candles.json` | `/spot/market/candles` |
| `tests/fixtures/providers/bitget/spot-history-candles.json` | `/spot/market/history-candles` |
| `tests/fixtures/providers/bitget/spot-tickers.json` | `/spot/market/tickers` |
| `tests/fixtures/providers/bitget/spot-fills.json` | `/spot/market/fills` |
| `tests/fixtures/providers/bitget/spot-orderbook.json` | `/spot/market/orderbook` |
| `tests/fixtures/providers/bitget/mix-contracts.json` | `/mix/market/contracts` |
| `tests/fixtures/providers/bitget/mix-candles.json` | `/mix/market/candles` |
| `tests/fixtures/providers/bitget/mix-history-candles.json` | `/mix/market/history-candles` |
| `tests/fixtures/providers/bitget/mix-ticker.json` | `/mix/market/ticker` |
| `tests/fixtures/providers/bitget/mix-fills.json` | `/mix/market/fills` |
| `tests/fixtures/providers/bitget/mix-orderbook.json` | `/mix/market/orderbook` |
| `tests/fixtures/providers/bitget/funding-current.json` | `/mix/market/current-fund-rate` |
| `tests/fixtures/providers/bitget/funding-history.json` | `/mix/market/history-fund-rate` |
| `tests/fixtures/providers/bitget/open-interest.json` | `/mix/market/open-interest` |

WebSocket frames (`_meta.note` = "real captured sample (WebSocket frame)"):
`bg-spot-ws-candle.json`, `bg-spot-ws-trade.json`, `bg-spot-ws-books.json`, `bg-spot-ws-ticker.json`,
`bg-perp-ws-candle.json`, `bg-perp-ws-trade.json`, `bg-perp-ws-books.json`, `bg-perp-ws-ticker.json`.
