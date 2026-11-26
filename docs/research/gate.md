# Gate (Gate.io) public market data — API reference (verified 2026-11-25)

Scope: Gate **APIv4 public REST** (`https://api.gateio.ws/api/v4`) and **public WebSocket**
(spot: `wss://api.gateio.ws/ws/v4/`, USDT futures: `wss://fx-ws.gateio.ws/v4/ws/usdt`) for **spot**
and **USDT-margined perpetual futures** (`/futures/usdt/*`). No API keys.

Verified live on **2026-11-25** (UTC ~19:15–19:30). Samples in `tests/fixtures/providers/gate/`.

---

## 1. Base URLs, CORS verdict, browser usability

| API | URL |
| --- | --- |
| REST base | `https://api.gateio.ws/api/v4` |
| REST futures-only alternative | `https://fx-api.gateio.ws/api/v4` |
| Spot public WS | `wss://api.gateio.ws/ws/v4/` |
| USDT perp public WS | `wss://fx-ws.gateio.ws/v4/ws/usdt` |

**Important:** futures WS channels (`futures.*`) are **rejected on `wss://api.gateio.ws/ws/v4/`**
(`error code 2 "Unknown channel futures.candlesticks"`, verified). Futures must use the dedicated
`fx-ws.gateio.ws` host. `wss://fx-ws.gateio.ws/v4/ws` (no path suffix) is the BTC-contract endpoint.

**CORS probe method:** each REST URL requested with `Origin: http://127.0.0.1:4174`.

| Endpoint | ACAO | Browser-usable |
| --- | --- | --- |
| `GET /spot/currency_pairs` | `*` | yes |
| `GET /spot/currency_pairs/{pair}` | `*` | yes |
| `GET /spot/candlesticks` | `*` | yes |
| `GET /spot/tickers` | `*` | yes |
| `GET /spot/trades` | `*` | yes |
| `GET /spot/order_book` | `*` | yes |
| `GET /futures/usdt/contracts` | `*` | yes |
| `GET /futures/usdt/candlesticks` | `*` | yes |
| `GET /futures/usdt/tickers` | `*` | yes |
| `GET /futures/usdt/trades` | `*` | yes |
| `GET /futures/usdt/order_book` | `*` | yes |
| `GET /futures/usdt/funding_rate` | `*` | yes |
| `GET /futures/usdt/contract_stats` | `*` | yes |

**Verdict: fully browser-usable from `http://127.0.0.1:4174` (and any origin), ACAO `*`, no credentials.**

---

## 2. Symbol format (critical)

| Market | Native REST/WS symbol | Identity to store |
| --- | --- | --- |
| Spot | `BTC_USDT` (underscore) | `gate:spot:BTC_USDT` |
| USDT perpetual | `BTC_USDT` (same string, different namespace) | `gate:perp:BTC_USDT` |

Futures contract names are `BASE_QUOTE` (`BTC_USDT`, `ETH_USDT`); spot currency-pair ids are also
`BASE_QUOTE`. A handful of futures contracts are quoted in USDT but named differently (e.g.
`BTC_USDT`, `1000PEPE_USDT`, `SHIB_USDT`) — keep the native `name`/`id` verbatim. Gate also lists
`BTC_USD`-style delivery contracts under `/futures/btc/*`; the scope here is `/futures/usdt/*` where
`name` is the perpetual.

REST param names differ by market: spot uses `currency_pair=BTC_USDT`, futures uses `contract=BTC_USDT`.

---

## 3. Instrument discovery

### 3.1 Spot

`GET https://api.gateio.ws/api/v4/spot/currency_pairs` (all; **2136** pairs on 2026-11-25) or
`GET https://api.gateio.ws/api/v4/spot/currency_pairs/BTC_USDT` (one).
Fixture: `tests/fixtures/providers/gate/spot-currency-pairs.json`.

| Field | Meaning | Mapping |
| --- | --- | --- |
| `id` | `BTC_USDT` | `symbol` |
| `base` / `quote` | `BTC` / `USDT` | `base` / `quote` |
| `base_name` / `quote_name` | display names | `name` |
| `precision` | quote price decimals (`1`) | `pricePrecision`; **tickSize = 10^-precision** |
| `amount_precision` | base amount decimals (`6`) | `sizePrecision`; **stepSize = 10^-amount_precision** |
| `min_base_amount` / `min_quote_amount` | min sizes (`0.000001` / `3`) | min size / `minNotional` |
| `max_base_amount` / `max_quote_amount` | caps | optional |
| `trade_status` | `tradable` / `untradable` | tradable check |
| `type` | `normal` | instrument kind |
| `fee` | taker fee % (`0.2`) | optional |
| `sell_start`, `buy_start` | unix sec listing times | optional |
| `trade_url`, `st_tag`, `up_rate`, `down_rate`, `slippage`, `market_order_max_stock`, `market_order_max_money`, `delisting_time` | misc | ignore (delisting_time = delisting marker) |

No `tickSize`/`stepSize` field — derive from `precision` / `amount_precision`.

### 3.2 USDT perpetual

`GET https://api.gateio.ws/api/v4/futures/usdt/contracts` (all) or
`GET https://api.gateio.ws/api/v4/futures/usdt/contracts/BTC_USDT` (one).
Fixture: `tests/fixtures/providers/gate/futures-contracts.json`.

| Field | Meaning | Mapping |
| --- | --- | --- |
| `name` | `BTC_USDT` | `symbol` |
| `type` | `direct` (perpetual) | perp |
| `status` | `trading` (also `delisted`, `prelaunch`, …) | tradable check |
| `in_delisting` | bool | delisting warning |
| `quanto_multiplier` | **base units per contract** (`"0.0001"`) | `contractSize` |
| `order_price_round` | **tick size** (`"0.1"`) | `tickSize` |
| `mark_price_round` | mark-price rounding | optional |
| `order_size_min` / `order_size_max` / `orders_limit` | contract qty bounds (in contracts) | min size / max |
| `leverage_min` / `leverage_max` | `"1"` / `"200"` | `maxLeverage` |
| `cross_leverage_default` | default cross leverage | optional |
| `funding_rate` | current funding rate (decimal) | `fundingRate` |
| `funding_rate_indicative` | next predicted funding | optional |
| `funding_interval` | **seconds** (`28800`) | `fundingIntervalHours = /3600` |
| `funding_next_apply` | next funding **unix seconds** | `nextFundingAt` |
| `funding_offset`, `funding_cap_ratio`, `funding_rate_limit`, `funding_impact_value` | funding config | optional |
| `mark_price`, `index_price`, `last_price` | prices | mark / index |
| `position_size` | open interest in **contracts** | OI (contracts) |
| `trade_size`, `trade_id`, `orderbook_id` | rolling stats | optional |
| `maintenance_rate`, `risk_limit_base/step/max`, `interest_rate` | risk config | optional |
| `maker_fee_rate`, `taker_fee_rate` | fees | optional |
| `create_time`, `launch_time`, `config_change_time` | unix sec | contract age |
| `is_pre_market`, `enable_bonus`, `enable_credit`, `enable_decimal`, `ref_discount_rate`, `ref_rebate_rate`, `market_order_slip_ratio`, `market_order_size_max`, `contract_type`, `voucher_leverage`, `enable_circuit_breaker`, `short_users`, `long_users` | misc | ignore |

Perpetual → no expiry field. OI notional = `position_size × quanto_multiplier × mark_price`.

---

## 4. Candles

Time unit: spot = **seconds as strings**; futures = **seconds as number**. Both return rows
**ascending by time** (oldest first). `from`/`to` are unix seconds and are the way to page backwards
(`to` = end of the requested window).

### 4.1 Spot candlesticks

`GET https://api.gateio.ws/api/v4/spot/candlesticks?currency_pair=BTC_USDT&interval=1m&limit=1000`

| Param | Notes |
| --- | --- |
| `currency_pair` | `BTC_USDT` (required) |
| `interval` | see mapping (default `30m`) |
| `limit` | default 100, **max 1000** (verified `limit=1000` → 1000 rows) |
| `from`, `to` | unix **seconds**, optional window |

Row (`data[]` is an array-of-arrays in this order):
`[ tSeconds, quoteVolume, close, high, low, open, baseVolume, windowClosed("true"|"false") ]`
— **note the order is not OHLC-first**. Fixture: `gate/spot-candlesticks.json`.

### 4.2 Futures candlesticks

`GET https://api.gateio.ws/api/v4/futures/usdt/candlesticks?contract=BTC_USDT&interval=1m&limit=2000`

| Param | Notes |
| --- | --- |
| `contract` | `BTC_USDT` (required) |
| `interval` | see mapping (default `30m`) |
| `limit` | default 100, **max 2000** (verified `limit=2000` → 2000 rows) |
| `from`, `to` | unix seconds |

Row object: `{ t: seconds, v: volumeInContracts (number), sum: quoteNotional (string), o, c, h, l (strings) }`.
Fixture: `gate/futures-candlesticks.json`.

### 4.3 Interval code mapping (exact)

Both spot and futures accept the **same** REST interval tokens:

| Heartchart | Gate code | Verified |
| --- | --- | --- |
| 1s (spot only, per changelog) | `1s` | docs |
| 10s | `10s` | docs |
| 30s | `30s` | docs |
| 1m | `1m` | yes (spot + futures) |
| 5m | `5m` | docs |
| 15m | `15m` | docs |
| 30m | `30m` | docs |
| 1h | `1h` | docs |
| 4h | `4h` | docs |
| 8h | `8h` | docs |
| 1d | `1d` | docs |
| 7d | `7d` | docs |
| 30d | `30d` | yes (spot + futures) |

`1M` is **invalid** on both REST endpoints (verified HTTP 400 `invalid interval`). There is no
native calendar-month interval — map `1M` to `30d` or aggregate client-side.

WS candle channels support a **smaller** set: `10s, 1m, 5m, 15m, 30m, 1h, 4h, 8h, 1d, 7d`
(no `30d`, no `1s` in WS). Docs also list `30d` for REST only.

History depth: not capped by the API; page with `from`/`to` (seconds).

---

## 5. Market stats / tickers

### 5.1 Spot tickers

`GET https://api.gateio.ws/api/v4/spot/tickers?currency_pair=BTC_USDT` (or without param for all).
Fixture: `tests/fixtures/providers/gate/spot-tickers.json`.

| Stat | Field |
| --- | --- |
| last | `last` |
| lowest ask / size | `lowest_ask` / `lowest_size` |
| highest bid / size | `highest_bid` / `highest_size` |
| 24h high / low | `high_24h` / `low_24h` |
| 24h base / quote volume | `base_volume` / `quote_volume` |
| 24h change % | `change_percentage` (percent string, e.g. `"0"`, `"-0.0991"`) |
| pair | `currency_pair` |

No `open`/prev-day price field in spot tickers (derive from `change_percentage`).

### 5.2 USDT perpetual tickers

`GET https://api.gateio.ws/api/v4/futures/usdt/tickers?contract=BTC_USDT` (or without param for all).
Fixture: `gate/futures-tickers.json`.

| Stat | Field |
| --- | --- |
| last | `last` |
| mark price | `mark_price` |
| index price | `index_price` |
| funding rate | `funding_rate` |
| indicative funding | `funding_rate_indicative` |
| next funding | not in REST ticker — use `/futures/usdt/contracts/{contract}` → `funding_next_apply` (unix s) / `funding_interval` (s) |
| 24h high / low | `high_24h` / `low_24h` |
| 24h change | `change_percentage` (percent), `change_price` (quote) |
| 24h volume | `volume_24h` (contracts), `volume_24h_base`, `volume_24h_quote`, `volume_24h_settle` |
| open interest | `total_size` (**contracts**) |
| multiplier | `quanto_multiplier` (`0.0001`) |
| bid/ask + sizes | `highest_bid`, `highest_size`, `lowest_ask`, `lowest_size` |
| contract | `contract` |

OI notional = `total_size × quanto_multiplier × mark_price`.

---

## 6. Recent trades

### Spot
`GET https://api.gateio.ws/api/v4/spot/trades?currency_pair=BTC_USDT&limit=100` (max **1000**, verified).
Row: `{ id, create_time (sec, string), create_time_ms (ms string with decimals), currency_pair, side:
"buy"|"sell", amount (base), price, sequence_id }`.
Fixture: `tests/fixtures/providers/gate/spot-trades.json`.

### USDT perpetual
`GET https://api.gateio.ws/api/v4/futures/usdt/trades?contract=BTC_USDT&limit=100` (max **1000**, verified).
Row: `{ id, contract, create_time (sec float), create_time_ms (sec float incl. ms), size (contracts, **signed**), price }`.
`size` is positive for taker-buy and **negative for taker-sell** — the trade side must be derived from
the sign of `size`; Gate does not return an explicit `side` on futures trades (verified live WS pushes
with `size:-1/-2`).
Fixture: `gate/futures-trades.json`.

---

## 7. Order book

### Spot
`GET https://api.gateio.ws/api/v4/spot/order_book?currency_pair=BTC_USDT&limit=100&with_id=true`

Response: `{ id, current (ms), update (ms), asks: [[price, amount]], bids: [[price, amount]] }`.
`limit` default 10, **max 300** (verified 50 and 300 levels). `with_id=true` adds the book `id` used for
WS resync (`lastUpdateId` in WS). Fixture: `gate/spot-orderbook.json`.

### USDT perpetual
`GET https://api.gateio.ws/api/v4/futures/usdt/order_book?contract=BTC_USDT&limit=100&with_id=true`

Response: `{ current (sec float), current_us (µs), update, update_us, asks: [{p,s}], bids: [{p,s}] }`,
`s` = size in contracts. `limit` **max 300** (verified 300; `limit=1000` → HTTP 400 `INVALID_PARAM_VALUE`).
Fixture: `gate/futures-orderbook.json`.

Deltas/sequence are only on WS: `futures.order_book_update` carries `U`/`u`; spot
`spot.order_book_update` carries `U`/`u`; REST `id`/`with_id` is the resync base.

---

## 8. Derivatives: funding, open interest

| Data | Endpoint | Notes |
| --- | --- | --- |
| Current funding | `GET /futures/usdt/tickers?contract=BTC_USDT` (`funding_rate`) or `/futures/usdt/contracts/{contract}` (`funding_rate`, `funding_interval`, `funding_next_apply`) | funding happens every 8 h (`28800` s) |
| Funding history | `GET /futures/usdt/funding_rate?contract=BTC_USDT&limit=1000&from=…&to=…` | `[ { r: rate string, t: unix seconds } ]`. `limit` max 1000; **without `from`/`to` only the last ~90 records (≈30 days at 8 h) are returned**; `from`/`to` window is limited to **180 days** (verified error `from time exceeds 180-day limit`) |
| Open interest (current) | `GET /futures/usdt/tickers` → `total_size` (contracts); `/futures/usdt/contracts/{contract}` → `position_size` (contracts) | notional = × `quanto_multiplier` × `mark_price` |
| OI history | `GET /futures/usdt/contract_stats?contract=BTC_USDT&interval=1h&limit=1000` | array of snapshots: `time` (unix s), `open_interest` (contracts), `open_interest_usd`, `mark_price`, `last_funding_rate` plus liquidation/LSR fields (`long_liq_size`, `short_liq_size`, `long_liq_usd`, `short_liq_usd`, `lsr_taker`, `lsr_account`, `top_*`, `long/short_taker_size`, `long_users`, `short_users`). Intervals: 1m…1d; `limit` up to **1000** (verified 1000 rows at `1d`, 997 at `1m`). |
| Expiry/multiplier | `/futures/usdt/contracts` | perpetual, no expiry; multiplier `quanto_multiplier` |

Fixtures: `gate/futures-funding-history.json`, `gate/futures-contract-stats.json`.

**Capability summary (perp):** funding history ✅, OI history ✅ (via `contract_stats`, ~1000 points/request),
mark/index ✅.

---

## 9. WebSocket

### 9.1 Connection & envelope

* Spot: `wss://api.gateio.ws/ws/v4/`
* USDT perp: `wss://fx-ws.gateio.ws/v4/ws/usdt`

Every client frame: `{ "time": <unix seconds>, "channel": "...", "event": "subscribe"|"unsubscribe", "payload": [...] }`
(an optional `id` is echoed back). Server frames:
`{ time, time_ms, channel, event: "subscribe"|"unsubscribe"|"update"|"all", payload?, result, error? }`.
Subscribe ACK: `{ ..., "event":"subscribe", "payload":[...], "result":{"status":"success"} }`; failure:
`{ ..., "error":{"code":2,"message":"Unknown channel …"}, "result":{"status":"fail"} }`.
Payload rules: `futures.candlesticks` → `["1m","BTC_USDT"]`; futures trades/tickers → `["BTC_USDT"]`.

### 9.2 Heartbeat

Application-level ping per socket (no server-imposed cadence, but the SDK pings every ~10 s):

```json
{"time":1795634062,"channel":"futures.ping"}
```
→ `{"time":...,"time_ms":...,"channel":"futures.pong","event":"","result":null}` (verified live).
Spot equivalent: `spot.ping` → `spot.pong`. `time` is mandatory in the request envelope.

### 9.3 Spot channels & frames

Channels: `spot.tickers`, `spot.trades`, `spot.book_ticker`, `spot.order_book`, `spot.order_book_update`
(`["BTC_USDT","100ms"]`), `spot.candlesticks`, plus RPI/`_v2` variants.

* Candles (push every **2000 ms**):
```json
{"time":1795634895,"time_ms":1795634895553,"channel":"spot.candlesticks","event":"update",
 "result":{"t":"1795634880","v":"258226.1421205","c":"60184.1","h":"60240.8","l":"60175.2",
           "o":"60240.8","n":"1m_BTC_USDT","a":"4.289536","w":false}}
```
`t` = window start in **seconds (string)**; `v` = quote volume, `a` = **base** amount; `w` = window closed.
* Trades:
```json
{"channel":"spot.trades","event":"update","result":{"id":234323276,"id_market":234323276,
 "create_time":1795633988,"create_time_ms":"1795633988769.929000","side":"sell",
 "currency_pair":"BTC_USDT","amount":"0.263849","price":"59962.2","range":"234323276-234323276",
 "stock":"BTC","money":"USDT","trade_mode":0}}
```
* Tickers:
```json
{"channel":"spot.tickers","event":"update","result":{"currency_pair":"BTC_USDT","last":"59962.2",
 "lowest_ask":"59962.3","highest_bid":"59962.2","change_percentage":"-0.0088",
 "base_volume":"18853.090829","quote_volume":"1111516926.0237714","high_24h":"60101.2","low_24h":"57300.1"}}
```
* Order book (`event:"update"`, **full top-N snapshot each push**, every 100 ms):
```json
{"channel":"spot.order_book","event":"update","result":{"t":1795633988260,
 "lastUpdateId":41882101915,"s":"BTC_USDT","l":"5","bids":[["59962.2","0.000051"]],
 "asks":[["59962.3","0.018451"]]}}
```
`lastUpdateId` matches REST `/spot/order_book` `id`.

Fixtures: `gate/gate-spot-ws-candle.json`, `gate-spot-ws-trade.json`, `gate-spot-ws-book.json`,
`gate-spot-ws-ticker.json`.

### 9.4 USDT futures channels & frames

Channels: `futures.tickers`, `futures.trades`, `futures.book_ticker`, `futures.order_book`,
`futures.order_book_update`, `futures.candlesticks`, `futures.rpi_order_book`.

* Candles — result is an **array**, `v` = contracts, `a` = quote amount, `t` = seconds:
```json
{"channel":"futures.candlesticks","event":"update",
 "result":[{"t":1795633980,"c":"59916.9","h":"59967.5","l":"59910.1","o":"59957.5",
            "a":"1542155.2608","n":"1m_BTC_USDT","w":false,"v":257287}]}
```
* Trades — array, **signed `size`** (negative = sell):
```json
{"channel":"futures.trades","event":"update",
 "result":[{"id":896700795,"size":-1,"create_time":1795634014,"create_time_ms":1795634014007,
            "price":"59915","contract":"BTC_USDT"}]}
```
* Tickers — array with funding/mark/index/OI:
```json
{"channel":"futures.tickers","event":"update","result":[{"contract":"BTC_USDT","last":"59890.3",
 "change_percentage":"-0.0991","total_size":"616450836","volume_24h":"935999486",
 "volume_24h_base":"93599.9486","volume_24h_quote":"5605729000","mark_price":"59893.5",
 "funding_rate":"0.0001","funding_rate_indicative":"0.0001","funding_interval":28800,
 "funding_offset":0,"funding_next_apply":1795651200,"index_price":"59916.87",
 "low_24h":"57265.0","high_24h":"60081.0","price_type":"last","change_from":"24h",
 "change_price":"-59.4","t":1795634041106}]}
```
* Order book — `futures.order_book` is the legacy channel: `event:"all"` = full limited-level snapshot;
`event:"update"` = per-change pushes. Accuracy must be `"0"`; `"100ms"` is **rejected** (verified
`invalid accuracy 100ms`):
```json
{"channel":"futures.order_book","event":"all","result":{"t":1795634032426,"id":134842729619,
 "contract":"BTC_USDT","asks":[{"p":"59899.1","s":539}],"bids":[{"p":"59899","s":13053}],"l":"5"}}
```
* Best bid/offer: `futures.book_ticker` → `result:{t,u,s,b,B,a,A}`.
* Incremental book (recommended): subscribe `futures.order_book_update` with
  `["BTC_USDT","100ms","100"]`; each notification has `U`/`u`; resync from REST
  `/futures/usdt/order_book?...&with_id=true`; sizes are absolute, `s == 0` deletes the level.

Fixtures: `gate/gate-futures-ws-candle.json`, `gate-futures-ws-trade.json`, `gate-futures-ws-book.json`,
`gate-futures-ws-ticker.json`.

---

## 10. Rate limits and restrictions

* **All public endpoints: 200 requests / 10 s / endpoint / IP** (official "Frequency limit rule" and
  verified via response headers `x-gate-ratelimit-limit: 200`, `x-gate-ratelimit-requests-remain`,
  `x-gate-ratelimit-reset-timestamp`).
* Authenticated/private endpoints have separate per-UID limits (out of scope).
* Public market data needs no auth.
* Funding history query window is capped at 180 days; funding is 8-hourly.
* Some spot pairs are `untradable` (`trade_status`) and futures may be `in_delisting` /
  `status != trading`.

---

## 11. Implementation notes / pitfalls

1. Native symbols use `_`: `BTC_USDT` for both markets; key by `gate:spot:BTC_USDT` /
   `gate:perp:BTC_USDT`.
2. Interval token `1M` does not exist — use `30d` or aggregate locally; WS has no `30d`/`1s`.
3. Spot candle rows are ordered `[t, quoteVol, close, high, low, open, baseVol, closed]` — a naive
   OHLC parse gets high/low/open wrong. Futures candles are objects with named fields.
4. Spot candles are ascending and timestamps are **string seconds**; futures timestamps are **number
   seconds**. No milliseconds in candles (`create_time_ms` exists only for trades).
5. Futures trades have no `side` — sign of `size` carries it (REST and WS).
6. Futures WS needs the dedicated `fx-ws.gateio.ws/v4/ws/usdt` host; the spot WS host rejects
   `futures.*` channels.
7. `order_book` WS spot gives full snapshots (easy); futures `futures.order_book` accuracy must be `"0"`
   (use `futures.order_book_update` for deltas with `U`/`u`).
8. OI is in **contracts**; convert with `quanto_multiplier` (`0.0001` BTC/contract for `BTC_USDT`).
9. Funding history needs explicit `from`/`to` to go beyond ~30 days back (max 180-day window).
10. `src`-side note: Gate's REST `change_percentage` is a percent string, not a ratio.

---

## 12. Fixtures

| File | Endpoint |
| --- | --- |
| `tests/fixtures/providers/gate/spot-currency-pairs.json` | `/spot/currency_pairs/BTC_USDT` |
| `tests/fixtures/providers/gate/spot-candlesticks.json` | `/spot/candlesticks` |
| `tests/fixtures/providers/gate/spot-tickers.json` | `/spot/tickers` |
| `tests/fixtures/providers/gate/spot-trades.json` | `/spot/trades` |
| `tests/fixtures/providers/gate/spot-orderbook.json` | `/spot/order_book` |
| `tests/fixtures/providers/gate/futures-contracts.json` | `/futures/usdt/contracts` |
| `tests/fixtures/providers/gate/futures-candlesticks.json` | `/futures/usdt/candlesticks` |
| `tests/fixtures/providers/gate/futures-tickers.json` | `/futures/usdt/tickers` |
| `tests/fixtures/providers/gate/futures-trades.json` | `/futures/usdt/trades` |
| `tests/fixtures/providers/gate/futures-orderbook.json` | `/futures/usdt/order_book` |
| `tests/fixtures/providers/gate/futures-funding-history.json` | `/futures/usdt/funding_rate` |
| `tests/fixtures/providers/gate/futures-contract-stats.json` | `/futures/usdt/contract_stats` |

WebSocket frames: `gate-spot-ws-candle.json`, `gate-spot-ws-trade.json`, `gate-spot-ws-book.json`,
`gate-spot-ws-ticker.json`, `gate-futures-ws-candle.json`, `gate-futures-ws-trade.json`,
`gate-futures-ws-book.json`, `gate-futures-ws-ticker.json`.
