# Crypto.com Exchange — public spot + perpetual/futures market data (v1)

Verified live on **2026-11-25** (Europe/Berlin, ~20:10–20:25) against
`https://api.crypto.com/exchange/v1` and `wss://stream.crypto.com/exchange/v1/market`, with
10 s timeouts and `Origin: http://127.0.0.1:4174`, plus a real Chromium 1243 page (Playwright)
served from `http://127.0.0.1:4174`. All samples are real captures; trimmed copies live in
`tests/fixtures/providers/cryptocom/`.

Official docs: <https://exchange-developer.crypto.com/exchange/v1/docs/api/rest-introduction>
(per-method pages, e.g. `/docs/api/rest/public-get-candlestick`). REST responses are
`{id:-1, method:"public/<name>", code:0, result:{...}}`; errors are `{code:<reasonCode>, message}`
or HTTP 404 `{status:404, error:"Not Found", path:...}`.

## 1. Symbols and instrument discovery

Native symbol formats:

- Spot: `BTC_USDT` (underscore), `ETH_USDT`, `CRO_USDT`, …
- Perpetual: `BTCUSD-PERP`, `ETHUSD-PERP` — **inverse** (base `BTC`, quote `USD`), contract size
  1, quantity/volume in base units, 100× max leverage.
- Dated future: `BTCUSD-261127`, `BTCUSD-261225` (`BTCUSD-<YYMMDD>`), expiry in
  `expiry_timestamp_ms`.

`GET https://api.crypto.com/exchange/v1/public/get-instruments` → `{id:-1,
method:"public/get-instruments", code:0, result:{data:[968 instruments]}}` (539 KB). Real samples:

```json
{"symbol":"BTC_USDT","inst_type":"CCY_PAIR","display_name":"BTC/USDT","base_ccy":"BTC",
 "quote_ccy":"USDT","quote_decimals":2,"quantity_decimals":5,
 "price_tick_size":"0.01","qty_tick_size":"0.00001","max_leverage":"50","tradable":true,
 "expiry_timestamp_ms":0,"beta_product":false,"product_type":"DIGITAL_CURRENCIES",
 "margin_buy_enabled":true,"margin_sell_enabled":true}
{"symbol":"BTCUSD-PERP","inst_type":"PERPETUAL_SWAP","display_name":"BTCUSD Perpetual",
 "base_ccy":"BTC","quote_ccy":"USD","quote_decimals":1,"quantity_decimals":4,
 "price_tick_size":"0.1","qty_tick_size":"0.0001","max_leverage":"100","tradable":true,
 "expiry_timestamp_ms":0,"beta_product":false,"underlying_symbol":"BTCUSD-INDEX",
 "contract_size":"1","product_type":"DIGITAL_CURRENCIES",
 "margin_buy_enabled":false,"margin_sell_enabled":false}
{"symbol":"BTCUSD-261127","inst_type":"FUTURE","display_name":"BTCUSD Futures 20261127",
 "base_ccy":"BTC","quote_ccy":"USD","quote_decimals":1,"quantity_decimals":4,
 "price_tick_size":"0.1","qty_tick_size":"0.0001","max_leverage":"100","tradable":true,
 "expiry_timestamp_ms":1795766400000,"underlying_symbol":"BTCUSD-INDEX","contract_size":"1"}
```

`inst_type` values observed: `CCY_PAIR`, `PERPETUAL_SWAP`, `FUTURE` (other docs list event/equity
types; filter to these three). Field mapping for Heartchart `Instrument`: `symbol`, `base_ccy`,
`quote_ccy`, `tickSize = Number(price_tick_size)`, `stepSize = Number(qty_tick_size)`,
`contractSize = 1` (quantities are already base units for these instruments), `maxLeverage`,
`fundingIntervalHours` = 8? **No funding interval field is exposed** in `/public/get-instruments`
or `/public/get-valuations`; the docs describe funding as settled **hourly** (see §5). Expiry
`expiry_timestamp_ms` for `FUTURE`, `0` for spot/perpetual. Rate: 1 call returns the full 968
instruments (~540 KB).

## 2. Candles (native) — endpoint renamed

**Important:** `GET /public/get-candles` is **gone** (HTTP 404 `{"status":404,"error":"Not
Found","path":"/v1/public/get-candles"}`); the current endpoint is **`/public/get-candlestick`**
(no `-s`). Likewise `timeframe=M1` from old integrations is invalid — the enum below is lowercase
`m`/`h` (except `D`).

`GET https://api.crypto.com/exchange/v1/public/get-candlestick?instrument_name=BTC_USDT&timeframe=1m&count=25[&start_ts=<ms>&end_ts=<ms>]`

- `timeframe` ∈ **`1m, 5m, 15m, 30m, 1h, 2h, 4h, 12h, 1D, 7D, 14D, 1M`** (default `1m`;
  `1m`, `1h`, `1D` verified live). No `6h`, no `1w`.
- `count` default **25**; `start_ts`/`end_ts` are **Unix milliseconds**; default window `1 day ago`
  → now.
- **Hard cap: 300 candles per response** (verified: `count=5000` over an 800-day `1D` window and
  over a 30-day `1h` window both returned exactly **300** rows, the newest 300 in the range).
  The cap is not stated in the docs; treat 300 as the page size.
- Response `result = {instrument_name:"BTC_USDT", interval:"1m", data:[{...}]}`, **object records
  with string numbers**, oldest-first:

```json
{"o":"59924.07","h":"59930.45","l":"59856.18","c":"59870.30","v":"2.44159","t":1795633680000}
```

(`t` = bar open time, ms; `v` = volume in base units.) Paginate backwards with
`end_ts = oldest.t - 1`. History depth was not fully probed; a 400-day 1D window was accepted
(returned the latest 300 days).

## 3. Market stats / tickers

`GET https://api.crypto.com/exchange/v1/public/get-tickers?instrument_name=BTC_USDT` (omit
`instrument_name` for all instruments; repeated `instrument_name` query params are rejected with
`{"code":40004,"message":"Invalid instrument_name"}`). `result.data` records use short keys:

```json
{"i":"BTC_USDT","h":"60114.51","l":"57293.83","a":"59996.98","v":"3874.9286",
 "vv":"228171302.79","c":"0.0013","b":"59990.33","k":"59990.34","oi":"0","t":1795633922104}
{"i":"BTCUSD-PERP","h":"60042.6","l":"57212.0","a":"59923.7","v":"7610.6349",
 "vv":"448368745.16","c":"0.0012","b":"59917.9","k":"59923.7","oi":"6090.7041","t":1795633922421}
```

- `a` = **last trade price**, `h`/`l` = 24 h high/low, `c` = 24 h change (fraction, not %),
  `b`/`k` = best bid/ask, `v` = 24 h base volume, `vv` = 24 h quote (USD) volume,
  `oi` = open interest (base units; `"0"` for spot), `t` = publish time ms.
- **Mark/index price and funding rate are not in the ticker.** Use `/public/get-valuations`
  (per-minute series) or the WS `mark.` channel:
  `GET /public/get-valuations?instrument_name=BTCUSD-PERP&valuation_type=mark_price&count=3`
  → `result:{instrument_name:"BTCUSD-PERP", data:[{v:"59921.5", t:1795633926000}, ...]}`;
  `valuation_type=index_price` returns the index series (`instrument_name:"BTCUSD-INDEX"`).
- 24 h stats only need this one call for all instruments (one big array; no pagination).

## 4. Recent trades and order book

- Trades: `GET https://api.crypto.com/exchange/v1/public/get-trades?instrument_name=BTC_USDT&count=5`
  → `result.data` newest-first:
  ```json
  {"d":"1795633923575621672","t":1795633923575,"tn":1795633923575621600,
   "q":"0.06000","p":"59989.15","s":"buy","i":"BTC_USDT","m":"4611686018699699824"}
  ```
  `d` = trade id (string, ns), `t` = ms, `tn` = ns, `p`/`q` = price/quantity, `s` = side
  (`buy`/`sell`, REST lowercase), `i` = instrument, `m` = match id. `count` max 100 (docs);
  time range via `start_ts`/`end_ts` (ms).
- Order book: `GET https://api.crypto.com/exchange/v1/public/get-book?instrument_name=BTC_USDT&depth=10`
  → `result = {instrument_name, depth, data:[{bids:[[price, qty, orderCount], ...],
  asks:[[...], ...], t, tt}]}`; `depth` ∈ {10, 50} (docs). Real sample levels:
  `bids:[["59989.14","0.02643","4"],...]`, `t` = ms timestamp, `tt` = transaction time ms.
  For perps the same endpoint with `instrument_name=BTCUSD-PERP` works.

## 5. Funding history (perpetuals)

`GET https://api.crypto.com/exchange/v1/public/get-valuations?instrument_name=BTCUSD-PERP&valuation_type=<type>&count=<n>[&start_ts=<ms>&end_ts=<ms>]`

Valid `valuation_type` values (verified): **`index_price`, `mark_price`, `funding_hist`,
`funding_rate`, `estimated_funding_rate`**. Invalid (400 `{"code":40004,"message":"Invalid
valuation_type"}`): `funding_interval`, `open_interest`. `count` default 25; `start_ts` default
30 days ago for `funding_hist`, 1 day ago for other types.

- `funding_hist` — **hourly settled** funding rates (real, newest-first):
  `[{"v":"0.00000196","t":1795633200000},{"v":"0.00000196","t":1795629600000}]`
  (timestamps are 3 600 000 ms apart → hourly settlements).
- `funding_rate` — per-minute series of the current hourly funding rate that will settle at the
  end of each hour of the current 4-hour interval: `[{"v":"0.00000196","t":…}]`.
- `estimated_funding_rate` — per-minute estimate for the next interval:
  `[{"v":"0.000021212","t":1795634339000}, ...]`.
- Docs also expose the WS `funding.{instrument}` channel, described as "fixed hourly rate".
  Practical summary for Heartchart: Crypto.com perpetual funding works like an hourly series;
  there is no explicit funding-interval field/endpoint, and no `next_funding_time` in REST — use
  `estimatedfunding`/`funding` WS channels or the last `funding_hist` timestamp + 1 h.
  (Historical docs described a 4-hour interval settlement window; current captures show hourly
  `funding_hist` points.)

## 6. Open interest — current only, **no history endpoint**

- Current OI: ticker field `oi` (base units; perp `6090.7041` BTC ≈ 366 M USD) and WS
  `ticker.{instrument}` frames (`oi`).
- `GET /public/get-oi` → **404** (`/v1/public/get-oi` not found); `get-valuations` with
  `valuation_type=open_interest` → **400 `40004 Invalid valuation_type`**. There is **no public
  OI history endpoint** at this time — OI chart support must be marked unavailable (or collected
  client-side from live ticker frames).
- OI in USD ≈ `oi * price` for `BTCUSD-PERP` (inverse, 1 unit = 1 USD notional per contract size
  in the API).

## 7. WebSocket

URL: **`wss://stream.crypto.com/exchange/v1/market`** (public market data; no auth). JSON
commands, one response per channel. Verified from a real Chromium page (WS is not CORS-restricted;
connection and ticker subscription worked).

Subscribe:

```json
{"id":1,"method":"subscribe","params":{"channels":[
  "ticker.BTC_USDT","trade.BTC_USDT","book.BTC_USDT.10","candlestick.1m.BTC_USDT"]}}
{"id":2,"method":"subscribe","params":{"channels":["funding.BTCUSD-PERP","mark.BTCUSD-PERP"]}}
```

Ack per channel (the first ack of each channel carries a snapshot in `result.data`; later frames
repeat the same envelope with `"id":-1`):

```json
{"id":1,"method":"subscribe","code":0,"result":{"instrument_name":"BTC_USDT",
 "subscription":"ticker.BTC_USDT","channel":"ticker",
 "data":[{"h":"60281.08","l":"57293.83","a":"60236.12","c":"0.0036","b":"60227.34",
          "bs":"0.02634","k":"60227.35","ks":"0.01001","i":"BTC_USDT","v":"3884.8462",
          "vv":"228766916.31","oi":"0","t":1795634261137}]}}
```

Errors: `{"id":2,"method":"subscribe","code":40003,"channel":"markprice.BTCUSD-PERP",
"message":"Unrecognized channel"}`. Observed channel catalogue:

| Channel | Status | Frame |
| --- | --- | --- |
| `ticker.{instrument}` | ✅ | as above; WS ticker adds `bs`/`ks` (bid/ask sizes) vs REST |
| `trade.{instrument}` | ✅ | `result.data:[{d,t,p,q,s:"SELL"/"BUY",i,m}]` (WS side is uppercase, unlike REST) |
| `book.{instrument}.{depth}` | ✅ (`book.BTC_USDT.10`, `book.BTCUSD-PERP.10`) | `channel:"book"`, `depth`, `data:[{asks:[[p,q,orders]], bids:[...], t, tt}]` |
| `candlestick.{timeframe}.{instrument}` | ✅ (`candlestick.1m.BTC_USDT`, `candlestick.1h.BTCUSD-PERP`) | `channel:"candlestick"`, `interval`, `data:[{o,h,l,c,v,t,ut}]` (`ut` = update time ms) |
| `funding.{instrument}` | ✅ | `result.data:[{v:"0.000001960",t:…}]` (hourly funding rate) |
| `mark.{instrument}` | ✅ | `result.data:[{v:"60075.2",t:…}]` (mark price) |
| `markprice.{instrument}` | ❌ | `40003 Unrecognized channel` |
| `index.{instrument}` / `settlement.{instrument}` | ❌ for `BTCUSD-PERP` | `40003 ... "Unsupported instrument"` (these require index/settlement instrument names; use REST `/public/get-valuations` for index price) |
| `estimatedfunding.{instrument}` | documented, not captured | — |

Heartbeat: **server-initiated**. Roughly every 25–30 s the server sends
`{"id":<ms-epoch>,"method":"public/heartbeat","code":0}`; the client must reply within **5 s**:

```json
{"id":<same id>,"method":"public/respond-heartbeat","params":{}}
```

No client-side ping message is required. (Observed heartbeat 25.5 s after connect; docs state
every 30 s, reply within 5 s.)

Rate limits (docs): REST public market data **100 req/s per method per IP**; WS market data
**100 req/s**; user API 150 req/s.

## 8. CORS — verdict: browser-usable (REST and WS verified in Chromium)

Every probed REST endpoint (`get-instruments`, `get-candlestick`, `get-tickers`, `get-book`,
`get-trades`, `get-valuations`) returned with `Origin: http://127.0.0.1:4174`:

```
access-control-allow-origin: http://127.0.0.1:4174   (echoes the caller origin)
access-control-allow-credentials: true
```

HTTP `OPTIONS` preflights are supported implicitly by the same CORS config (no custom request
headers are needed for these GETs). Verified in a real Chromium page:
`fetch('https://api.crypto.com/exchange/v1/public/get-tickers?...')` resolves `type:'cors'`, 200,
and `new WebSocket('wss://stream.crypto.com/exchange/v1/market')` receives subscribe acks and
ticker frames. No proxy needed.

## 9. Captured fixtures

`tests/fixtures/providers/cryptocom/`: `instruments.json`, `candles_1m.json`, `tickers.json`,
`order_book.json`, `trades.json`, `valuations_funding_rate.json`,
`valuations_funding_hist.json`, `valuations_mark_price.json`, `ws_frames.json` (subscribe ack,
ticker/trade/book/candlestick/funding snapshots, server heartbeat + client reply).
