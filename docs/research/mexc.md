# MEXC public market data — API reference (verified 2026-11-25)

Scope: MEXC **spot** (`https://api.mexc.com/api/v3`), MEXC **USDT perpetual futures**
(`https://contract.mexc.com/api/v1`), and public WebSocket (spot: `wss://wbs-api.mexc.com/ws`,
futures: `wss://contract.mexc.com/edge`) for spot and USDT-margined perpetuals. No API keys.

Verified live on **2026-11-25** (UTC ~19:15–19:30). Samples in `tests/fixtures/providers/mexc/`.

> **Headline: MEXC REST is not browser-usable from a localhost dev origin.**
> `api.mexc.com` never returns `access-control-allow-origin`; `contract.mexc.com` only echoes an
> allowlist of MEXC-owned origins. From `http://127.0.0.1:4174` the browser blocks both. Also note
> MEXC **spot WS market data is protobuf-binary only** (see §9), which requires a protobuf decoder.

---

## 1. Base URLs, CORS verdict, browser usability

| API | URL |
| --- | --- |
| Spot REST base | `https://api.mexc.com/api/v3` |
| USDT perp REST base | `https://contract.mexc.com/api/v1/contract` |
| Spot public WS | `wss://wbs-api.mexc.com/ws` (old `wss://wbs.mexc.com/ws` still handshakes but channels are blocked) |
| USDT perp public WS | `wss://contract.mexc.com/edge` |

**CORS probe method:** each REST URL requested with `Origin: http://127.0.0.1:4174`.

| Endpoint | ACAO for `http://127.0.0.1:4174` | Browser-usable |
| --- | --- | --- |
| `GET https://api.mexc.com/api/v3/exchangeInfo` | **absent** | **no** |
| `GET https://api.mexc.com/api/v3/klines` | **absent** | **no** |
| `GET https://api.mexc.com/api/v3/ticker/24hr` | **absent** | **no** |
| `GET https://api.mexc.com/api/v3/trades` | **absent** | **no** |
| `GET https://api.mexc.com/api/v3/depth` | **absent** | **no** |
| `GET https://api.mexc.com/api/v3/ticker/bookTicker` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/detail` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/kline/BTC_USDT` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/ticker` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/deals/BTC_USDT` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/depth/BTC_USDT` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/funding_rate/BTC_USDT` | **absent** | **no** |
| `GET https://contract.mexc.com/api/v1/contract/funding_rate/history` | **absent** | **no** |

Evidence collected:

* `api.mexc.com`: response headers contain only `access-control-expose-headers: x-cache`
  (an Akamai edge detail) — **no ACAO, no `allow-methods`, no allow-headers**. An `OPTIONS` preflight
  with `Origin: http://127.0.0.1:4174` returns **HTTP 403**.
* `contract.mexc.com`: sends `access-control-allow-credentials: true`,
  `access-control-allow-methods: POST, DELETE, PUT, GET, OPTIONS` and a long allow-headers list, and
  echoes `access-control-allow-origin: <origin>` **only for allowlisted origins**:
  `Origin: https://www.mexc.com` → `access-control-allow-origin: https://www.mexc.com`;
  `Origin: https://futures.mexc.com` → echoed;
  `Origin: http://localhost:5173`, `http://127.0.0.1:4174`, `https://example.com` → **no ACAO**.
* Because ACAO is absent (and `allow-credentials: true` forbids `*`), a browser `fetch()` from the
  Heartchart dev origin fails the CORS check for every probed endpoint.

**Verdict: browser-blocked from `http://127.0.0.1:4174` (and any non-MEXC origin).** A server-side
proxy or a packaged (non-browser) transport is required for MEXC, or MEXC must be marked unavailable in
the browser-only build. Note WS is unaffected by CORS (WebSocket is not subject to it).

---

## 2. Symbol format (critical)

| Market | Native REST symbol | WS symbol | Identity to store |
| --- | --- | --- | --- |
| Spot | `BTCUSDT` (no separator) | `BTCUSDT` (uppercase) | `mexc:spot:BTCUSDT` |
| USDT perpetual | `BTC_USDT` (**underscore**) | `BTC_USDT` | `mexc:perp:BTC_USDT` |

Pitfall: MEXC uses **different** conventions per market type — spot has no underscore and futures
always has `_`. Futures REST paths take the contract as a **path segment**
(`/contract/kline/BTC_USDT`), while futures WS sends it inside `param.symbol`.

---

## 3. Instrument discovery

### 3.1 Spot

`GET https://api.mexc.com/api/v3/exchangeInfo` (all) or `?symbol=BTCUSDT` (one).
Response: `{ timezone?, serverTime, rateLimits?, exchangeFilters?, symbols: [ ... ] }`.
Fixture: `tests/fixtures/providers/mexc/spot-exchange-info.json`.

Per-symbol fields observed:

| Field | Meaning | Mapping |
| --- | --- | --- |
| `symbol` | `BTCUSDT` | `symbol` |
| `baseAsset` / `quoteAsset` | `BTC` / `USDT` | `base` / `quote` |
| `status` | `"1"` = trading (MEXC spot status codes: 1 online, 2 pause, 3 offline) | tradable check |
| `isSpotTradingAllowed` | bool | tradable check |
| `quotePrecision` / `quoteAssetPrecision` | quote decimals (`2`) | `pricePrecision`; **tickSize = 10^-quotePrecision** |
| `baseAssetPrecision` | base decimals (`8`) | informational |
| `baseSizePrecision` | base step as string (`"0.000001"`) | **stepSize** |
| `quoteAmountPrecision`, `quoteAmountPrecisionMarket` | min quote amount precision | optional |
| `maxQuoteAmount`, `maxQuoteAmountMarket` | order cap | optional |
| `permissions` | `["SPOT"]` | market type |
| `orderTypes` | `["LIMIT","MARKET","LIMIT_MAKER"]` | optional |
| `filters` | currently only `PERCENT_PRICE_BY_SIDE` (`bidMultiplierUp`, `askMultiplierDown`) — **no PRICE_FILTER / LOT_SIZE** | derive tick/step as above |
| `makerCommission` / `takerCommission` | fees | optional |
| `fullName`, `contractAddress`, `conceptPlateIds`, `conceptPlates`, `firstOpenTime`, `tradeSideType`, `st` | misc | ignore |

### 3.2 USDT perpetual

`GET https://contract.mexc.com/api/v1/contract/detail` (all; **1180** contracts) or `?symbol=BTC_USDT`.
Response: `{ success, code, data: [ ... ] }`.
Fixture: `tests/fixtures/providers/mexc/futures-detail.json`.

| Field | Meaning | Mapping |
| --- | --- | --- |
| `symbol` | `BTC_USDT` | `symbol` |
| `baseCoin` / `quoteCoin` / `settleCoin` | `BTC` / `USDT` / `USDT` | `base` / `quote` |
| `contractSize` | **base units per contract** (`0.0001`) | `contractSize` |
| `priceUnit` | **tick size** (`0.1`) | `tickSize` |
| `priceScale` / `volScale` / `amountScale` | decimals | `pricePrecision` etc. |
| `volUnit` / `minVol` / `maxVol` | contract qty step/bounds | `stepSize` (= `volUnit`), min/max |
| `maxLeverage` | `500` (symbol-level cap incl. tiering) | `maxLeverage` |
| `regularMaxLeverage` / `countryConfigContractMaxLeverage` | `200` | practical UI cap |
| `minLeverage` | `1` | optional |
| `state` | `0` enabled, `1` delivery, `2` completed, `3` offline, `4` pause | tradable when `0` |
| `apiAllowed` | bool | API usability flag |
| `futureType` | `1` perpetual | perp |
| `positionOpenType` | `3` both (1 isolated, 2 cross) | optional |
| `maintenanceMarginRate`, `initialMarginRate`, `riskBaseVol`, `riskIncrVol`, `riskIncrMmr`, `riskIncrImr`, `riskLevelLimit`, `riskLimitType`, `riskLimitCustom[]` (`level,maxVol,mmr,imr,maxLeverage`), `riskLimitMode` | risk tiers | optional |
| `priceCoefficientVariation`, `indexOrigin[]`, `bidLimitPriceRate`, `askLimitPriceRate`, `marketOrderPriceLimitRate1/2`, `marketOrderMaxLevel`, `triggerProtect`, `takerFeeRate`, `makerFeeRate`, `maxNumOrders`, `limitMaxVol`, `depthStepList`, `createTime`, `openingTime`, `conceptPlate`, `tagIdList`, `preMarket`, `isNew`, `isHot`, `isHidden`, `displayName`, `displayNameEn`, `fn`, `id`, `vid`, `baseCoinId`, `baseCoinIconUrl`, `appraisal`, `showAppraisalCountdown`, `automaticDelivery`, `threshold`, `feeRateMode`, `leverageFeeRates`, `tieredFeeRates`, `type`, `stopOnlyFair`, `typeLabel`, `feeRateType`, `tempMaxLeverageLimited`, `isMaxLeverage`, `isZeroFeeRate`, `isZeroFeeSymbol` | misc | ignore |

Funding interval is fixed at **8 h** (`collectCycle: 8`) and comes from the funding endpoints, not from
`detail`. Perpetuals have no expiry.

---

## 4. Candles

### 4.1 Spot klines

`GET https://api.mexc.com/api/v3/klines?symbol=BTCUSDT&interval=1m&limit=500`
Optional `startTime` / `endTime` (ms). Response is a bare **array of arrays**.
Fixture: `tests/fixtures/providers/mexc/spot-klines.json`.

Row: `[ openTimeMs, open, high, low, close, volumeBase, closeTimeMs, quoteVolume ]`
(8 fields; no trade count, no taker volumes). Rows are **ascending**.

**`limit` max is 500, not 1000**: `limit=500` → 500, `limit=600` → 500, `limit=1000` → 500
(verified). Default 500.

### 4.2 USDT perpetual klines

`GET https://contract.mexc.com/api/v1/contract/kline/BTC_USDT?interval=Min1&start=…&end=…&limit=2000`
Optional `start`/`end` are **unix seconds**. Response:
`{ success, code, data: { time:[sec], open:[], close:[], high:[], low:[], vol:[contracts], amount:[quote], realOpen:[], realClose:[], realHigh:[], realLow:[] } }`
— **parallel arrays**, not array-of-rows. `real*` are the "fair/last" price variants.
Fixture: `tests/fixtures/providers/mexc/futures-kline.json`.

* **Max 2000 rows per request** (verified `limit=2000` → 2000). If `start`/`end` select more than
  2000 rows, only 2000 are returned; with neither param the newest 2000 rows are returned.
* `limit` is accepted as an extension (verified `limit=2` → 2 rows) even though the official parameter
  table lists only `start`/`end`.
* Rows are **ascending** (oldest first) when using `limit`/window.
* Result timestamps are **seconds**.

### 4.3 Interval code mapping (exact)

Spot REST (`interval`):

| Heartchart | MEXC spot code | Verified |
| --- | --- | --- |
| 1m | `1m` | yes |
| 5m | `5m` | yes |
| 15m | `15m` | yes |
| 30m | `30m` | yes |
| 1h | `60m` — `1h` is **invalid** (`code -1121 Invalid interval.`) | yes |
| 4h | `4h` | yes |
| 1d | `1d` | yes |
| 1w | `1W` (lowercase `1w` invalid) | yes |
| 1M | `1M` | yes |

Perp REST and perp WS (`interval`) use the `Min/Hour/Day/Week/Month` vocabulary:

| Heartchart | MEXC futures code | Verified |
| --- | --- | --- |
| 1m | `Min1` | yes |
| 5m | `Min5` | yes |
| 15m | `Min15` | yes |
| 30m | `Min30` | yes |
| 1h | `Min60` | yes |
| 4h | `Hour4` | yes |
| 8h | `Hour8` | yes |
| 1d | `Day1` | yes |
| 1w | `Week1` | yes |
| 1M | `Month1` | yes |

Lowercase (`1m`) is rejected on futures with `code 600 Parameter error`.
**Spot WS klines use the futures vocabulary too** (`spot@public.kline.v3.api.pb@BTCUSDT@Min1`), not the
spot REST codes — a third mapping table is required.

History depth: spot REST serves full listed history (page with `startTime`/`endTime`, 500 rows/request);
futures serves up to 2000 rows/request and pages with `start`/`end` (seconds).

---

## 5. Market stats / tickers

### 5.1 Spot 24h ticker

`GET https://api.mexc.com/api/v3/ticker/24hr?symbol=BTCUSDT` (without `symbol`: all symbols, large).
Fixture: `tests/fixtures/providers/mexc/spot-ticker-24hr.json`.

| Stat | Field |
| --- | --- |
| last | `lastPrice` |
| 24h high / low | `highPrice` / `lowPrice` |
| 24h base / quote volume | `volume` / `quoteVolume` |
| 24h change | `priceChange`, `priceChangePercent` (decimal ratio, `-0.0011`) |
| prev close / open | `prevClosePrice`, `openPrice` |
| bid/ask + sizes | `bidPrice`, `bidQty`, `askPrice`, `askQty` |
| window | `openTime`, `closeTime` (ms) |
| trade count | `count` (null in the observed sample) |

Best bid/ask only: `GET /api/v3/ticker/bookTicker?symbol=BTCUSDT` → `{symbol,bidPrice,bidQty,askPrice,askQty}`.
Spot has no mark/index/funding.

### 5.2 USDT perpetual ticker

`GET https://contract.mexc.com/api/v1/contract/ticker?symbol=BTC_USDT` (all contracts when omitted).
Fixture: `tests/fixtures/providers/mexc/futures-ticker.json`.

| Stat | Field |
| --- | --- |
| last | `lastPrice` |
| mark (fair) price | `fairPrice` |
| index price | `indexPrice` |
| funding rate | `fundingRate` |
| next funding | not in ticker — `GET /contract/funding_rate/{symbol}` → `nextSettleTime` (ms) |
| 24h high / low | `high24Price` / `lower24Price` |
| 24h volume | `volume24` (contracts), `amount24` (quote) |
| 24h change | `riseFallRate` (ratio), `riseFallValue` |
| open interest | `holdVol` (**contracts**) |
| bid/ask | `bid1`, `ask1` (+ `maxBidPrice`, `minAskPrice` price bands) |
| timestamp | `timestamp` (ms) |
| extras | `contractId`, `riseFallRates{zone,r,v,r7,r30,r90,r180,r365}`, `riseFallRatesOfTimezone[]` |

OI notional = `holdVol × contractSize × fairPrice` (`contractSize` from `/contract/detail`, 0.0001 BTC).
Extra current-only price endpoints: `/contract/index_price/{symbol}` (`indexPrice`),
`/contract/fair_price/{symbol}` (`fairPrice`).

---

## 6. Recent trades

### Spot
`GET https://api.mexc.com/api/v3/trades?symbol=BTCUSDT&limit=100`
Row: `{ id: null, price, qty, quoteQty, time (ms), isBuyerMaker, isBestMatch, tradeType: "BID"|"ASK", isRpi }`.
Side: `tradeType: "BID"` = taker **buy**, `"ASK"` = taker **sell** (consistent with `isBuyerMaker`).
`id` is null on this endpoint (no trade id available). Fixture: `mexc/spot-trades.json`.

### USDT perpetual
`GET https://contract.mexc.com/api/v1/contract/deals/BTC_USDT?limit=100` (**max 100**, verified).
Row: `{ p: price, v: volumeInContracts, T: 1|2, O: 1|2|3, M: 1|2, t: ms, i: tradeId(string), cts: ms string }`.

* `T` = trade direction: **1 = buy, 2 = sell**
* `O` = position effect: 1 open, 2 close, 3 no change
* `M` = self-trade flag: 1 yes, 2 no
* `t` = trade time (ms), `i` = trade id, `cts` = matching-engine timestamp

**JSON pitfall:** each record contains both `T` and `t`. Most parsers keep them distinct, but
case-insensitive deserializers (e.g. older PowerShell `ConvertFrom-Json`, some `System.Text.Json`
defaults) throw "duplicate key" errors — normalize keys or use a case-sensitive parser.
Fixture: `mexc/futures-deals.json`.

---

## 7. Order book

### Spot
`GET https://api.mexc.com/api/v3/depth?symbol=BTCUSDT&limit=100`
Response: `{ lastUpdateId, bids: [["price","qty"]], asks: [...], timestamp (ms) }`.
`limit` tiers per docs up to 5000 (verified 5). Fixture: `mexc/spot-depth.json`.

### USDT perpetual
`GET https://contract.mexc.com/api/v1/contract/depth/BTC_USDT?limit=50`
Response: `{ cts, asks: [[price, volInContracts, orderCount]], bids: [...], version, timestamp (ms) }`.
Third array element = number of orders at that level. `version` is the book sequence number used to
stitch WS incremental depth. Fixture: `mexc/futures-depth.json`.
Snapshot helper: `GET /contract/depth_commits/{symbol}/{limit}` returns the last N depth snapshots
(each `{asks,bids,version}`); `limit` up to 1000.

---

## 8. Derivatives: funding, open interest

| Data | Endpoint | Notes |
| --- | --- | --- |
| Current funding | `GET /api/v1/contract/funding_rate/BTC_USDT` | `{ symbol, fundingRate, maxFundingRate: 0.0018, minFundingRate: -0.0018, collectCycle: 8 (hours), nextSettleTime (ms), timestamp (ms), idxPrice, fairPrice, fundingType }` |
| Funding history | `GET /api/v1/contract/funding_rate/history?symbol=BTC_USDT&page_num=1&page_size=100` | `{ pageSize, totalCount, totalPage, currentPage, resultList: [ { symbol, fundingRate, settleTime (ms), collectCycle, fundingType } ] }`; `page_size` **max 100** (verified); newest first |
| Open interest (current) | `GET /api/v1/contract/ticker?symbol=BTC_USDT` → `holdVol` (contracts); `/contract/detail` (`contractSize`) for conversion | OI notional = `holdVol × contractSize × fairPrice` |
| OI history | **not available** | Probed `/contract/open_interest/{symbol}`, `/contract/open_interest?symbol=…`, `/contract/open_interest/history`, `/contract/oi/{symbol}`, `/contract/contract_stats` → all **HTTP 404**. The official futures "Market endpoints" list has no OI-history endpoint. `/contract/risk_reverse/*` is the insurance fund, not OI. |
| Expiry / multiplier | `/contract/detail` | perpetual (`futureType: 1`), no expiry, `contractSize` 0.0001 BTC, funding every 8 h |

Fixtures: `mexc/futures-funding-current.json`, `mexc/futures-funding-history.json`,
`mexc/futures-index-price.json`, `mexc/futures-fair-price.json`.

**Capability summary (perp):** funding history ✅, OI current only ✅ (no OI history — poll snapshots).

---

## 9. WebSocket

### 9.1 Spot WS (`wss://wbs-api.mexc.com/ws`) — **protobuf binary data**

Control frames are JSON; **all market-data frames are protobuf binary** (`PushDataV3ApiWrapper`).
Non-`.pb` channel names are rejected: every JSON channel we tried
(`spot@public.deals.v3.api@BTCUSDT`, `spot@public.kline.v3.api@BTCUSDT@Min1`,
`spot@public.bookTicker.v3.api@BTCUSDT`, `spot@public.limit.depth.v3.api@BTCUSDT@5`,
`spot@public.miniTicker.v3.api@BTCUSDT`, and the `spot@public.aggre.deals.v3.api@100ms@…` variants)
returned `"Not Subscribed successfully! … Reason： Blocked!"` — on both `wbs-api.mexc.com` and the
legacy `wbs.mexc.com` host. Only `.pb` channel names are accepted (verified).

Documented connection rules:

* connection is valid for at most **24 hours**, reconnect yourself
* no valid subscription → server disconnects after **30 s**; subscription OK but no data flow →
  disconnect after **1 min**
* **max 30 subscriptions per connection**
* symbols must be uppercase

Subscribe / unsubscribe / ping:

```json
{"method":"SUBSCRIPTION","params":["spot@public.aggre.deals.v3.api.pb@100ms@BTCUSDT"]}
{"method":"UNSUBSCRIPTION","params":["spot@public.aggre.deals.v3.api.pb@100ms@BTCUSDT"]}
{"method":"PING"}
```
ACK: `{"id":0,"code":0,"msg":"spot@public.aggre.deals.v3.api.pb@100ms@BTCUSDT"}` (success) or
`{"id":0,"code":0,"msg":"Not Subscribed successfully! … Reason： Blocked!"}`.
Ping response (verified): `{"id":0,"code":0,"msg":"PONG"}`.

Channels (uppercase symbol):

| Channel template | Body field in wrapper | Notes |
| --- | --- | --- |
| `spot@public.aggre.deals.v3.api.pb@(100ms|10ms)@SYMBOL` | `publicAggreDeals` | `{ deals: [{price, quantity, tradeType (1 buy, 2 sell), time, tradeId}], eventType }` |
| `spot@public.aggre.bookTicker.v3.api.pb@(100ms|10ms)@SYMBOL` | `publicAggreBookTicker` | `{ bidPrice, bidQuantity, askPrice, askQuantity, version, lastOrderCreateTime }` |
| `spot@public.bookTicker.batch.v3.api.pb@SYMBOL` | `publicBookTickerBatch` | `{ items: [...], version, lastOrderCreateTime }` |
| `spot@public.limit.depth.v3.api.pb@SYMBOL@LEVEL` | `publicLimitDepths` | `{ asks: [{price, quantity}], bids: [...], eventType, version, lastOrderCreateTime }` |
| `spot@public.aggre.depth.v3.api.pb@(100ms|10ms)@SYMBOL` | `publicAggreDepths` | incremental: `{ asks, bids, eventType, fromVersion, toVersion, lastOrderCreateTime }`; `quantity 0` = delete level |
| `spot@public.kline.v3.api.pb@SYMBOL@INTERVAL` | `publicSpotKline` | `{ interval (Min1…Month1), windowStart (s), openingPrice, closingPrice, highestPrice, lowestPrice, volume, amount, windowEnd (s) }`; pushed every second |
| `spot@public.miniTicker.v3.api@SYMBOL` | `publicMiniTicker` | JSON-era channel definition still in the `.proto`; the `.pb`-less form is currently blocked |

Protobuf wrapper (`PushDataV3ApiWrapper`, official schema
<https://github.com/mexcdevelop/websocket-proto>):

| Field # | Name | Notes |
| --- | --- | --- |
| 1 | `channel` (string) | full channel name |
| 3 | `symbol` (string) | e.g. `BTCUSDT` (optional) |
| 4 | `symbolId` (string) | optional |
| 5 | `createTime` (int64) | optional |
| 6 | `sendTime` (int64) | optional |
| oneof `body` | `publicDeals`=301, `publicIncreaseDepths`=302, `publicLimitDepths`=303, `publicBookTicker`=305, `publicSpotKline`=308, `publicMiniTicker`=309, `publicMiniTickers`=310, `publicBookTickerBatch`=311, `publicAggreDepths`=313, `publicAggreDeals`=314, `publicAggreBookTicker`=315 (private 304/306/307) | exactly one is present |

Decoded live samples (hex → JSON) are in
`tests/fixtures/providers/mexc/mexc-spot-ws-deals.json`, `mexc-spot-ws-book-ticker.json`,
`mexc-spot-ws-depth.json`, `mexc-spot-ws-kline.json` (each `_meta.note` says
"protobuf binary decoded to JSON"):

```json
{"channel":"spot@public.aggre.deals.v3.api.pb@100ms@BTCUSDT","symbol":"BTCUSDT",
 "sendTime":1795634923731,
 "publicAggreDeals":{"deals":[{"price":"60204.94","quantity":"0.00507982","tradeType":2,
   "time":1795634923630,"tradeId":"754356847707672576X0_754356847707672577X0"}],
   "eventType":"spot@public.aggre.deals.v3.api.pb@100ms"}}
```
```json
{"channel":"spot@public.kline.v3.api.pb@BTCUSDT@Min1","symbol":"BTCUSDT",
 "symbolId":"2fb942154ef44a4ab2ef98c8afb6a4a7","createTime":1795634928135,
 "publicSpotKline":{"interval":"Min1","windowStart":1795634880,"openingPrice":"60257.13",
   "closingPrice":"60196.26","highestPrice":"60257.13","lowestPrice":"60166.05",
   "volume":"1.35858924","amount":"81775.13","windowEnd":1795634940}}
```

Implementation consequence: a browser build needs a small protobuf decoder (hand-rolled varint walker
for the 4–5 channels above is ~100 lines; no library is required if you only need those fields).

### 9.2 USDT perpetual WS (`wss://contract.mexc.com/edge`) — JSON

Subscribe/unsubscribe per channel:

```json
{"method":"sub.ticker","param":{"symbol":"BTC_USDT"}}
{"method":"sub.deal","param":{"symbol":"BTC_USDT"}}
{"method":"sub.kline","param":{"symbol":"BTC_USDT","interval":"Min1"}}
{"method":"sub.depth","param":{"symbol":"BTC_USDT"}}                 // incremental, compress=true by default
{"method":"sub.depth.full","param":{"symbol":"BTC_USDT","limit":5}}   // limit 5|10|20
{"method":"unsub.ticker","param":{"symbol":"BTC_USDT"}}
```
ACK: `{"channel":"rs.sub.ticker","data":"success","ts":…}`;
failure: `{"channel":"rs.error","data":"Contract doesn't exist!","ts":…}`.
Note: `sub.trade` is **not** a valid channel (silently ignored); trades use **`sub.deal`**.

Ping: `{"method":"ping"}` → `{"channel":"pong","data":1795634166967}` (verified).
Server disconnects if no ping arrives within **1 minute**; docs recommend pinging every 10–20 s.

Channels: `sub.tickers` (`push.tickers`, all contracts), `sub.ticker` (`push.ticker`),
`sub.deal` (`push.deal`), `sub.depth` (`push.depth`), `sub.depth.full`, `sub.kline` (`push.kline`),
`sub.funding.rate` (`push.funding.rate`), `sub.index.price`, `sub.fair.price`
(+ private `personal.*`). No documented per-connection subscription cap for public channels.

Frame shapes (verified live):

* Ticker (`push.ticker`, once per second):
```json
{"symbol":"BTC_USDT","channel":"push.ticker","ts":1795634152852,
 "data":{"symbol":"BTC_USDT","lastPrice":60013.7,"riseFallRate":0.0291,"fairPrice":60010.6,
   "indexPrice":60035.3,"volume24":673101087,"amount24":3966032275.15306,
   "maxBidPrice":66038.8,"minAskPrice":54031.7,"lower24Price":57261.7,"high24Price":60085.4,
   "timestamp":1795634152852,"bid1":60009.3,"ask1":60009.4,"holdVol":485934157,
   "riseFallValue":1699.6,"fundingRate":0.000091,"zone":"UTC+8",
   "riseFallRates":[0.0291,-0.0488,-0.2535,-0.2523,-0.1865,-0.3097],
   "riseFallRatesOfTimezone":[0.0027,0.0035,0.0291]}}
```
* Deals (`push.deal`, array):
```json
{"channel":"push.deal","symbol":"BTC_USDT","ts":1795634177764,
 "data":[{"p":59967.9,"v":220,"T":1,"O":3,"M":2,"t":1795634177764,"i":"17167672839","cts":"1795634177764"}]}
```
* Kline (`push.kline`): `data:{symbol, interval, t (window start, seconds), o, c, h, l, a (quote amount), q (contracts volume), ro, rc, rh, rl (real prices)}`
```json
{"symbol":"BTC_USDT","channel":"push.kline","ts":1795634155999,
 "data":{"symbol":"BTC_USDT","interval":"Min1","t":1795634100,"o":59896.6,"c":60004,
   "h":60042.7,"l":59896.6,"a":5954062.33732,"q":992904,"ro":59896.7,"rc":60004,
   "rh":60042.7,"rl":59896.7}}
```
* Depth (`push.depth`, **incremental**): `data:{cts, asks:[[price, volContracts, orderCount]], bids:[...], version, begin, end}`.
  Every new event's `version` must equal the previous `version + 1`; `vol == 0` → remove the level;
  resync from REST `/contract/depth/{symbol}` or `/contract/depth_commits/{symbol}/{n}`.
* Funding (`push.funding.rate`): `data:{rate, symbol}`; index (`push.index.price`) / fair
  (`push.fair.price`): `data:{price, symbol}`.

JSON WS fixtures for MEXC futures: not captured as files (frames are shown above); the REST fixtures
use the same field vocabulary.

---

## 10. Rate limits and restrictions

* **Spot REST (IP-weighted): 300 weight per 10 s shared across IP-weighted endpoints** (UID-weighted
  endpoints use 500 weight / 10 s). Each endpoint documents its own weight. Exceeding returns HTTP 429,
  and repeated abuse leads to an IP ban (2 minutes to 3 days).
* **Futures REST: 20 requests / 2 s per IP** for most market-data endpoints
  (`ping`, `detail`-adjacent and private endpoints vary; `/contract/detail` is documented at
  **1 request / 5 s**, so cache the contract list).
* Public market data needs no authentication.
* Spot REST is rate-limited per IP; there is no `Origin` allowlisting issue server-side (only CORS).
* Futures funding is 8-hourly (`collectCycle: 8`).
* Futures `state`/`apiAllowed` and spot `status`/`isSpotTradingAllowed` gate tradability.

---

## 11. Implementation notes / pitfalls

1. **CORS blocker** (§1): every REST endpoint fails from `http://127.0.0.1:4174`. Needs a proxy or a
   non-browser transport; do not ship a browser-only MEXC provider without one.
2. Symbol conventions differ: spot `BTCUSDT`, futures `BTC_USDT`. Key by `mexc:spot:BTCUSDT` /
   `mexc:perp:BTC_USDT`.
3. **Three interval vocabularies**: spot REST (`1m…60m…1W…1M`), futures REST + futures WS + **spot WS**
   (`Min1…Min60, Hour4/Hour8, Day1, Week1, Month1`).
4. Spot REST klines are capped at **500 rows** even when `limit=1000` is requested.
5. Futures klines are **parallel arrays** with **second** timestamps; spot klines are row arrays with
   **millisecond** timestamps. Do not share one parser.
6. Futures trades have no `side` field: derive from `T` (1 buy / 2 sell). Records contain both `T` and
   `t` — watch case-insensitive JSON parsers.
7. Spot WS is **protobuf only** in 2026; JSON channels are blocked. Decode `PushDataV3ApiWrapper`.
8. Futures WS trade channel is `sub.deal`, not `sub.trade`.
9. **No OI history** on MEXC; OI exists only as a current snapshot (`holdVol` in ticker / WS ticker).
10. Futures WS depth is incremental with strict `version + 1` sequencing; 0 volume deletes a level.

---

## 12. Fixtures

| File | Endpoint |
| --- | --- |
| `tests/fixtures/providers/mexc/spot-exchange-info.json` | `/api/v3/exchangeInfo?symbol=BTCUSDT` |
| `tests/fixtures/providers/mexc/spot-klines.json` | `/api/v3/klines` |
| `tests/fixtures/providers/mexc/spot-ticker-24hr.json` | `/api/v3/ticker/24hr` |
| `tests/fixtures/providers/mexc/spot-trades.json` | `/api/v3/trades` |
| `tests/fixtures/providers/mexc/spot-depth.json` | `/api/v3/depth` |
| `tests/fixtures/providers/mexc/spot-book-ticker.json` | `/api/v3/ticker/bookTicker` |
| `tests/fixtures/providers/mexc/futures-detail.json` | `/contract/detail` |
| `tests/fixtures/providers/mexc/futures-kline.json` | `/contract/kline/BTC_USDT` |
| `tests/fixtures/providers/mexc/futures-ticker.json` | `/contract/ticker` |
| `tests/fixtures/providers/mexc/futures-deals.json` | `/contract/deals/BTC_USDT` |
| `tests/fixtures/providers/mexc/futures-depth.json` | `/contract/depth/BTC_USDT` |
| `tests/fixtures/providers/mexc/futures-funding-current.json` | `/contract/funding_rate/BTC_USDT` |
| `tests/fixtures/providers/mexc/futures-funding-history.json` | `/contract/funding_rate/history` |
| `tests/fixtures/providers/mexc/futures-index-price.json` | `/contract/index_price/BTC_USDT` |
| `tests/fixtures/providers/mexc/futures-fair-price.json` | `/contract/fair_price/BTC_USDT` |
| `tests/fixtures/providers/mexc/mexc-spot-ws-deals.json` | spot WS deal frame, protobuf-decoded |
| `tests/fixtures/providers/mexc/mexc-spot-ws-book-ticker.json` | spot WS bookTicker frame, protobuf-decoded |
| `tests/fixtures/providers/mexc/mexc-spot-ws-depth.json` | spot WS partial depth frame, protobuf-decoded |
| `tests/fixtures/providers/mexc/mexc-spot-ws-kline.json` | spot WS kline frame, protobuf-decoded |
