# KuCoin — public spot + USDT-M futures market data

Verified live on **2026-11-25** (Europe/Berlin, ~20:10–20:25) with `Invoke-WebRequest`/Node
`fetch` (10 s timeouts, `Origin: http://127.0.0.1:4174`) and a real Chromium 1243 page
(Playwright) served from `http://127.0.0.1:4174`. All response bodies below are real
captured samples (trimmed copies live in `tests/fixtures/providers/kucoin/`).

Two completely different KuCoin API generations exist today and they behave differently
in a browser:

| Generation | REST host | Public WS | Browser usable? |
| --- | --- | --- | --- |
| Classic (docs "Classic REST", this document's main target) | `https://api.kucoin.com` (spot), `https://api-futures.kucoin.com` (futures) | `wss://ws-api-spot.kucoin.com/`, `wss://ws-api-futures.kucoin.com/` — **token required** | **No** — REST has no CORS headers and the bullet-token POST is CORS-blocked |
| UTA V2 (new, "Unified Trading Account", `/api/ua/v2/market/*`) | same `https://api.kucoin.com` | `wss://x-push-spot.kucoin.com`, `wss://x-push-futures.kucoin.com` — **no token for public channels** | REST **no**, public WS **yes** (verified in Chromium; frames arrive as binary JSON) |

Official docs: <https://www.kucoin.com/docs-new> (`Classic REST` and `UTA REST V2` sections;
the old `/docs` site is superseded).

## 1. Symbols and instrument discovery

Native symbol formats:

- Spot: `BTC-USDT` (hyphen, quote `USDT`). ETH quote also `BTC`, etc.
- Futures: `XBTUSDTM` where `XBT` = BTC, `USDT` = margin/settle asset, suffix `M` = perpetual
  (`USDT-M`, linear, `isInverse: false`, `isQuanto: true`). 1 contract = `multiplier`
  = **0.001 BTC** for `XBTUSDTM`, `lotSize: 1`.
- Futures index symbols: `.KXBTUSDT`, premium `.XBTUSDTMFPI8H` (not tradable).

### Spot — all symbols

`GET https://api.kucoin.com/api/v1/symbols` → `{ code: "200000", data: [970 instruments] }`.
Each record (real sample, `BTC-USDT`):

```json
{"symbol":"BTC-USDT","name":"BTC-USDT","baseCurrency":"BTC","quoteCurrency":"USDT",
 "feeCurrency":"USDT","market":"USDS","baseMinSize":"0.00001","quoteMinSize":"0.1",
 "baseMaxSize":"10000000000","quoteMaxSize":"99999999","baseIncrement":"0.00000001",
 "quoteIncrement":"0.000001","priceIncrement":"0.1","priceLimitRate":"0.01",
 "minFunds":"0.1","isMarginEnabled":true,"enableTrading":true,"st":false, ...}
```

Field mapping for Heartchart `Instrument`: `symbol`, `base = baseCurrency`,
`quote = quoteCurrency`, `tickSize = Number(priceIncrement)`,
`stepSize = Number(baseIncrement)`, `pricePrecision` from `priceIncrement` decimals,
`sizePrecision` from `baseIncrement` decimals, `contractSize = 1`.
Single symbol variant: `GET https://api.kucoin.com/api/v1/symbols/BTC-USDT` → `data` object.
Discovery is one request (622 KB); there is no pagination.

### Futures — active contracts

`GET https://api-futures.kucoin.com/api/v1/contracts/active` → `{ code, data: [730 contracts] }`.
`GET https://api-futures.kucoin.com/api/v1/contracts/XBTUSDTM` → single contract (real sample):

```json
{"symbol":"XBTUSDTM","displaySymbol":"XBTUSDTM","rootSymbol":"USDT","type":"FFWCSX",
 "firstOpenDate":1585555200000,"expireDate":null,"settleDate":null,
 "baseCurrency":"XBT","displayBaseCurrency":"XBT","quoteCurrency":"USDT","settleCurrency":"USDT",
 "maxOrderQty":1000000,"marketMaxOrderQty":1000000,"maxPrice":1000000,
 "lotSize":1,"tickSize":0.1,"indexPriceTickSize":0.01,"multiplier":0.001,
 "initialMargin":0.008,"maintainMargin":0.004,"maxRiskLimit":250000,"minRiskLimit":250000,
 "maxLeverage":50, "status":"Open", "fundingFeeRate":0.0001,
 "fundingRateGranularity":28800000, "currentFundingRateGranularity":28800000,
 "nextFundingRateTime":..., "nextFundingRateDateTime":..., "period":1,
 "openInterest":..., "turnoverOf24h":..., "volumeOf24h":...,
 "markPrice":..., "indexPrice":..., "lastTradePrice":...,
 "indexSymbol":".KXBTUSDT","fundingBaseSymbol":".XBTINT8H","fundingQuoteSymbol":".USDTINT8H",
 "settlementSymbol":"","isDeleverage":true,"isQuanto":true,"isInverse":false,
 "markMethod":"FairPrice","fairMethod":"FundingRate", "sourceExchanges":[...], ...}
```

Mapping: `base = baseCurrency` (`XBT` → display `BTC`), `quote = quoteCurrency`,
`tickSize = tickSize` (0.1), `stepSize = lotSize` (1 contract), `contractSize = multiplier`
(0.001 BTC), `maxLeverage`, `fundingIntervalHours = fundingRateGranularity / 3_600_000`
= **8 h**, expiry `expireDate` (null for perpetual). The full contract object is ~60 fields,
including live `openInterest` (in contracts), `volumeOf24h`, `turnoverOf24h`, `markPrice`,
`indexPrice`, `lastTradePrice` — so a single discovery response already yields 24 h stats
and OI for futures.

## 2. Candles (native)

### Spot klines

`GET https://api.kucoin.com/api/v1/market/candles?symbol=BTC-USDT&type=1hour[&startAt=<sec>&endAt=<sec>]`

- `type` codes: `1min, 3min, 5min, 15min, 30min, 1hour, 2hour, 4hour, 6hour, 8hour, 12hour,
  1day, 1week, 1month` (documented; `1min/1hour` verified live).
- **Max 1 500 rows per request** (verified: 2 000-minute range returned exactly 1 500 rows).
- `startAt`/`endAt` are **Unix seconds** (not ms), optional, default = latest 1 500.
- Response rows are **newest-first** (descending) and are **tuples**, not objects:
  `[startSec, open, close, high, low, volumeBase, turnoverQuote]` — note spot order is
  **O, C, H, L** (verified: `["1795280400","60058.4","60074.9","60333.5","59960.1","86.97967361",
  "5232019.808211737"]`).
- Paginate by requesting `endAt = oldestReturnedStart - 1`. History is deep (years).

### Futures klines

`GET https://api-futures.kucoin.com/api/v1/kline/query?symbol=XBTUSDTM&granularity=60[&from=<ms>&to=<ms>]`

- `granularity` in **minutes**: `1, 5, 15, 30, 60, 120, 240, 480, 720, 1440, 10080`
  (1m,5m,15m,30m,1h,2h,4h,8h,12h,1d,1w; no 6h/3d).
- **Max 500 rows per request** (docs; verified 24 rows for a 24 h range at granularity 60).
- `from`/`to` in **milliseconds**, optional; both omitted → latest 500 rows.
- Rows are **oldest-first** ascending tuples:
  `[startMs, open, high, low, close, volumeLots, turnoverUSDT]` — futures order is **O, H, L, C**
  (opposite spot ordering; verified).
- Rows can be missing for intervals with no trades.

## 3. Market stats / tickers

| Need | Spot endpoint | Futures endpoint |
| --- | --- | --- |
| 24 h stats | `GET /api/v1/market/stats?symbol=BTC-USDT` | contract fields `volumeOf24h`, `turnoverOf24h`, `highPrice`, `lowPrice`, `priceChg`, `priceChgPct` (from `/contracts/{symbol}`) |
| Last / BBO | `GET /api/v1/market/orderbook/level1?symbol=BTC-USDT` | `GET /api-futures.kucoin.com/api/v1/ticker?symbol=XBTUSDTM` |
| Mark / index | — | `GET /api-futures.kucoin.com/api/v1/mark-price/XBTUSDTM/current` |
| Funding | — | see §5 |
| OI | — | see §6 |

Spot 24 h stats (real sample): `{time: 1795633884425, symbol, buy, sell, changeRate, changePrice,
high, low, vol (base), volValue (quote), last, averagePrice, takerFeeRate, makerFeeRate, ...}`.
Spot BBO (real): `{time, sequence, price, size, bestBid, bestBidSize, bestAsk, bestAskSize}`.

Futures ticker (real): `{sequence, symbol, side, size, tradeId, price, bestBidPrice, bestBidSize,
bestAskPrice, bestAskSize, ts}` — **`ts` is epoch nanoseconds** (e.g. `1795633888515000000`).
Mark price (real): `{symbol, granularity:1000, timePoint(ms), value, indexPrice}`.
Platform-wide futures 24 h turnover: `GET https://api-futures.kucoin.com/api/v1/trade-statistics`
→ `{code, data:{turnoverOf24h}}` (single number, not per symbol).

## 4. Recent trades and order book

### Trades

- Spot: `GET https://api.kucoin.com/api/v1/market/histories?symbol=BTC-USDT` → last 100 trades,
  newest first: `{"sequence":"25479014037078028","tradeId":"25479014037078028","price":"59970.5",
  "size":"0.00001942","side":"sell","time":1795633872709000000}`. `side` = taker side
  (`buy`/`sell`), `time` = **ns**.
- Futures: `GET https://api-futures.kucoin.com/api/v1/trade/history?symbol=XBTUSDTM` → last 100:
  `{"sequence":1957414852535,"contractId":101,"tradeId":"1957414852535","makerOrderId":"...",
  "takerOrderId":"...","ts":1795633888515000000,"size":1,"price":"59976.5","side":"sell"}`.
  `size` in **contracts**; `ts` in ns.

### Order book

- Spot: `GET https://api.kucoin.com/api/v1/market/orderbook/level2_20?symbol=BTC-USDT`
  (also `level2_100`, `level2` for full). `{time(ms), sequence, bids:[[price,size]], asks:[[price,size]]}`.
- Futures: `GET https://api-futures.kucoin.com/api/v1/level2/snapshot?symbol=XBTUSDTM`
  → `{sequence, symbol, bids:[[price,sizeContracts]], asks:[...], ts(ns)}`; full book is 1 000 levels/side.
  Depth-limited variants: `/api/v1/level2/depth20`, `/depth100`.

## 5. Funding (futures)

- Current: `GET https://api-futures.kucoin.com/api/v1/funding-rate/XBTUSDTM/current` (real):
  `{symbol:".XBTUSDTMFPI8H", granularity:28800000, timePoint(ms), value:0.0001,
  dailyInterestRate:0.0003, fundingRateCap:0.003, fundingRateFloor:-0.003, period:1,
  fundingTime:1795651200000, lastTimeFundingRate:0.000031}` — `granularity` is the 8 h interval
  in ms; `fundingTime` = next settlement (ms).
- History: `GET https://api-futures.kucoin.com/api/v1/contract/funding-rates?symbol=XBTUSDTM&from=<ms>&to=<ms>`
  (`from`/`to` required; 7-day window returned **21 rows**, one per 8 h settlement, ascending):
  `{"symbol":"XBTUSDTM","fundingRate":0.000031,"timepoint":1795622400000}`.
  The old narrow-window request (2 h) returned `data: null`, so request a window that contains
  at least one settlement time.

## 6. Open interest (futures)

There is **no** working OI endpoint on the classic futures host: `GET
api-futures.kucoin.com/api/v1/open-interest` is **404** in 2026. Current OI is embedded in the
contract object (`openInterest`, contracts) and in the current ticker docs, and there is a
dedicated UTA endpoint:

- Realtime / by-symbol: `GET https://api.kucoin.com/api/ua/v2/market/open-interest?symbol=XBTUSDTM`
  → `{code:"200000", data:[{symbol:"XBTUSDTM","openInterest":"5379586",ts:<ms>}]}`
  (up to 10 symbols; omit `symbol` for all futures symbols).
- History: same path with `interval` ∈ `5min,15min,30min,1hour,4hour,1day` + `pageSize` (max 200,
  default 30) + `startAt`/`endAt` (ms). Verified `interval=1day&pageSize=5` →
  `[{"openInterest":"11629181","ts":1795564800000}, ...]`. Historical data starts **2025‑12‑29**;
  retention 7 days for intraday intervals, 70 days for `1day`. Pagination backwards via `endAt`.
  (Legacy UA v1 path `/api/ua/v1/market/open-interest` also responds; prefer `/v2`.)
- OI is in **contracts**; base-asset OI = `openInterest * multiplier` for `XBTUSDTM`.

Mark/index futures klines also exist: classic `kline/query` accepts index symbols
(`symbol=.KXBTUSDT`, `.XBTUSDTMPI`, `.XBTUSDTMPI8H`), and UTA V2 klines add
`klineType=MARK_PRICE|INDEX_PRICE|PREMIUM_INDEX`.

## 7. WebSocket

### 7a. Classic — requires a public bullet token (CORS-blocked for browsers)

1. `POST https://api.kucoin.com/api/v1/bullet-public` (spot) or
   `POST https://api-futures.kucoin.com/api/v1/bullet-public` (futures), no body/params.
   Real response:
   ```json
   {"code":"200000","data":{"token":"2neAiuYv...","instanceServers":[
     {"endpoint":"wss://ws-api-spot.kucoin.com/","encrypt":true,"protocol":"websocket",
      "pingInterval":18000,"pingTimeout":10000}]}}
   ```
   Futures instance server is `wss://ws-api-futures.kucoin.com/`.
2. Connect to `https://<endpoint>?token=<token>&connectId=<unique-id>` (i.e.
   `wss://ws-api-spot.kucoin.com/?token=...&connectId=...`). Server sends
   `{"id":"<connectId>","type":"welcome"}`.
3. Keepalive: send `{"id":"p1","type":"ping","timestamp":<ms>}` every `pingInterval` (18 s)
   → server replies `{"id":"p1","type":"pong","timestamp":<ns>}`. No ping in ~30 s ⇒ disconnect.
4. Subscribe: `{"id":"a1","type":"subscribe","topic":"/market/ticker:BTC-USDT",
   "privateChannel":false,"response":true}` → `{"id":"a1","type":"ack"}`. Errors:
   `{"id":"s3","type":"error","code":404,"data":"topic does not exist"}`.

Verified topic / frame catalogue:

| Topic | Frame (real, trimmed) |
| --- | --- |
| `/market/ticker:BTC-USDT` | `{"topic":"/market/ticker:BTC-USDT","type":"message","subject":"trade.ticker","data":{"bestAsk":"60079.9","bestAskSize":"0.0005","bestBid":"60079.8","bestBidSize":"0.03567456","price":"60067.3","sequence":"41297772961","size":"0.0005","time":1795634210247}}` |
| `/market/candles:BTC-USDT_1hour` | `{"subject":"trade.candles.update","data":{"symbol":"BTC-USDT","candles":["1795633200","59729","60068.2","60068.2","59698.9","35.07870951","2103012.002503818"],"time":1795634210405164237}}` (same O,C,H,L,vol,turnover order as REST; `time` ns) |
| `/market/level2:BTC-USDT` | `{"subject":"trade.l2update","data":{"changes":{"asks":[],"bids":[["58318.7","0.00052291","41297977049"]]},"sequenceStart":41297977048,"sequenceEnd":41297977049,"symbol":"BTC-USDT","time":1795634370850}}` |
| `/market/match:BTC-USDT` | `{"subject":"trade.l3match","data":{"makerOrderId":"...","price":"60122.3","sequence":"25479158899818496","side":"sell","size":"0.07946616","symbol":"BTC-USDT","takerOrderId":"...","time":"1795634371359000000","tradeId":"...","type":"match"}}` |
| `/market/snapshot:BTC-USDT` | `{"subject":"trade.snapshot","data":{"sequence":"41297976994","data":{...24h stats+BBO+board...}}}` |

`/market/level2Depth5:*` does **not** exist (404). Spot WS topics carry no per-message exchange
sequence across channels; use `sequence`/`sequenceStart`/`sequenceEnd` inside each channel.

Futures classic topics verified: `/contractMarket/ticker:XBTUSDTM` →
`{"subject":"ticker","sn":"...","data":{"symbol":"XBTUSDTM","sequence":1957415955433,"side":"buy",
"size":5,"price":"60142.3","bestBidSize":225,"bestBidPrice":"60142.2","bestAskPrice":"60142.3",
"tradeId":"...","bestAskSize":238,"ts":1795634219922000000}}` (this ticker frame *is* the trade
feed: last trade price/size/side/tradeId); `/contractMarket/level2:XBTUSDTM` (incremental,
`data.change = "price,side,size"`, `sequence`, `timestamp`); `/contractMarket/level2Depth5:XBTUSDTM`
(snapshot `asks`/`bids` [[price, sizeContracts]]); `/contractMarket/candle:1min` (subscribes,
pushes completed candles per interval — no payload within the short probe window because
1-minute candles close once per minute). `/contractMarket/trade:*`, `/contractMarket/match:*`,
`/contractMarket/markPrice:*`, `/contractMarket/fundingRate:*`, `/contractMarket/index:*`,
`/contractMarket/level3:*` all returned `{"type":"error","code":404,"data":"topic does not exist"}`.
The futures WS ping is the same `{"type":"ping"}` → `{"type":"pong"}`.

### 7b. UTA V2 public WebSocket — tokenless (browser-usable)

- Spot & margin: `wss://x-push-spot.kucoin.com`
- Futures: `wss://x-push-futures.kucoin.com`
- No auth/token for public market channels. Connect and read welcome:
  `{"sessionId":"...","message":"welcome","pingInterval":18000}`.
- Subscribe (action/channel style, unlike classic):
  ```json
  {"id":"u1","action":"subscribe","channel":"ticker","symbol":"BTC-USDT","tradeType":"SPOT"}
  {"id":"u2","action":"subscribe","channel":"kline","symbol":"BTC-USDT","tradeType":"SPOT","interval":"1min"}
  {"id":"f1","action":"subscribe","channel":"ticker","symbol":"XBTUSDTM","tradeType":"FUTURES"}
  ```
  Ack: `{"id":"u1","result":true}`. Ping: `{"id":"b2","op":"ping","timestamp":<ms>}` →
  `{"op":"pong","id":"b2","ts":<ns>}`. Other channels: `trade`, `orderbook`, `markPrice`,
  `fundingRate` (see the UTA WebSocket V2 "Public Channels" docs).
- Frames use a short-key envelope: `{"T":"ticker.SPOT","P":<ns>,"d":{...}}`:
  - spot ticker `d`: `{a: ask, A: askSize, b: bid, B: bidSize, l: last, q: lastSize, s: symbol,
    S: lastSide, E: exchange sequence, M: ms timestamp}`
  - futures ticker `d`: same keys (verified on `XBTUSDTM`).
  - kline `d`: `{s, i:"1min", O: openTimeSec, C: closeTimeSec, o, h, l, c, v, a, S: closed}`
  - kline payloads are sent **as WebSocket binary frames containing JSON text** — in a browser
    (`binaryType = 'arraybuffer'`) you must `JSON.parse(new TextDecoder().decode(buf))`.
- Verified live from a real Chromium page: both spot and futures hosts opened and delivered
  ticker frames after subscribing; the classic host without token instead replies
  `{"type":"error","code":401,"data":"token is invalid"}` and closes with code 1000/`Bye`.

## 8. Rate limits

Classic public REST (per IP, Public pool, VIP0 = 2 000 requests / 30 s): every response carries
`gw-ratelimit-limit`, `gw-ratelimit-remaining`, `gw-ratelimit-reset` (ms). Endpoint weights are
listed in the docs (e.g. klines weight 3, UTA ticker weight 15, UTA OI weight 10). HTTP 429 with
`code 429000` on exhaustion. Public WebSocket: ≤ 800 concurrent connections per IP, ≤ 100
client→server messages per 10 s per connection, ≤ 100 topics per subscribe request, spot ≤ 400
topics per connection (futures unlimited).

## 9. CORS — verdict: NOT browser-usable (except the UTA V2 public WS)

Probed with `Origin: http://127.0.0.1:4174` on every endpoint above. **No response contained any
`access-control-*` header** (only `cf-cache-status`, `content-type`, `server`). Details:

| Probe | Result |
| --- | --- |
| `GET https://api.kucoin.com/api/v1/symbols/BTC-USDT` + Origin | HTTP 200, **no ACAO** |
| `POST https://api.kucoin.com/api/v1/bullet-public` + Origin | HTTP 200 with token body, **no ACAO** |
| `OPTIONS https://api.kucoin.com/api/v1/bullet-public` (Origin + `Access-Control-Request-Method: POST`, `Access-Control-Request-Headers: content-type`) | HTTP 200, `content-type: text/plain`, **no ACAO, no allow-methods, no allow-headers** |
| `OPTIONS https://api-futures.kucoin.com/api/v1/bullet-public` | same: HTTP 200, no CORS headers |
| UTA v2 REST (`/api/ua/v2/market/ticker`, `/kline`, `/open-interest`) + Origin | HTTP 200, **no ACAO** |
| Chromium fetch: KuCoin spot symbol GET, bullet token POST, UTA v2 ticker GET | all `TypeError: Failed to fetch` (CORS) |
| Chromium WebSocket: `wss://x-push-spot.kucoin.com` + `wss://x-push-futures.kucoin.com` | **works**, welcome + subscribe ack + ticker frames (binary JSON) |
| Chromium WebSocket: classic `wss://ws-api-spot.kucoin.com/` without token | connects, then `{"type":"error","code":401,"data":"token is invalid"}`, close 1000 "Bye" |

Consequence for Heartchart: a browser-only integration **cannot** use KuCoin REST (instruments,
candles, stats, trades, book, funding/OI history) and cannot use the classic token-based WS. The
only KuCoin path available directly from the browser is the UTA V2 public WS for live streams;
everything historical needs a proxy, or KuCoin should be marked browser-unsupported.

## 10. Captured fixtures

`tests/fixtures/providers/kucoin/`: `spot_symbols.json`, `spot_symbol.json`,
`spot_candles_1hour.json`, `spot_stats_24h.json`, `spot_ticker_level1.json`,
`spot_orderbook_20.json`, `spot_trades.json`, `spot_ws_bullet_public.json`,
`spot_ws_frames.json`, `futures_contracts_active.json`, `futures_contract.json`,
`futures_candles_1hour.json`, `futures_ticker.json`, `futures_orderbook_snapshot.json`,
`futures_trades.json`, `futures_funding_current.json`, `futures_funding_history.json`,
`futures_open_interest_history_1day.json`, `futures_mark_price.json`,
`futures_ws_bullet_public.json`, `futures_ws_frames.json`, `uta_v2_ws_spot_frames.json`.
