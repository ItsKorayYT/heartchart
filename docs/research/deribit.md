# Deribit — public perpetuals + futures market data (JSON-RPC v2)

Verified live on **2026-11-25** (Europe/Berlin, ~20:10–20:25) against
`https://www.deribit.com/api/v2` and `wss://www.deribit.com/ws/api/v2`, with 10 s timeouts and
`Origin: http://127.0.0.1:4174`, plus a real Chromium 1243 page (Playwright) served from
`http://127.0.0.1:4174`. All samples are real captures; trimmed copies live in
`tests/fixtures/providers/deribit/`.

Official docs: <https://docs.deribit.com/> (OpenAPI index: `https://docs.deribit.com/specifications/deribit_openapi.json`;
AsyncAPI: `.../deribit_asyncapi.json`). REST is JSON-RPC over HTTP **GET** query params
(`https://www.deribit.com/api/v2/public/<method>?a=b`) or a JSON-RPC POST body; both work.
Responses are `{jsonrpc:"2.0", result, usIn, usOut, usDiff, testnet:false}` (error:
`{error:{code,message,data}}`).

## 1. Symbols and instrument discovery

Native symbols: `BTC-PERPETUAL` (perpetual), `BTC-26NOV26` / `BTC-27NOV26` / `BTC-25DEC26`
(dated futures; `BTC-<DDMMMYY>` style), `BTC-…` options use `BTC-26NOV26-…-C/P`. Quote is `USD`;
settlement/contract currency is `BTC` for the "reversed" (inverse) contracts.

`GET https://www.deribit.com/api/v2/public/get_instruments?currency=BTC&kind=future`

- **`kind=perpetual` is invalid today** (`400`, `{"error":{"code":-32602,"message":"Invalid params"}}`).
  Perpetuals are `kind=future` with `settlement_period:"perpetual"` and a sentinel
  `expiration_timestamp: 32503708800000`. Valid kind values: `future, option, spot, future_combo,
  option_combo` (perpetuals included in `future`).
- Real sample (trimmed) — perpetual then `BTC-26NOV26`:

```json
{"instrument_name":"BTC-PERPETUAL","kind":"future","instrument_type":"reversed",
 "settlement_period":"perpetual","base_currency":"BTC","quote_currency":"USD",
 "settlement_currency":"BTC","counter_currency":"USD","price_index":"btc_usd",
 "tick_size":0.5,"min_trade_amount":10,"contract_size":10,"max_leverage":50,
 "is_active":true,"state":"open","expiration_timestamp":32503708800000,
 "creation_timestamp":1534242287000,"instrument_id":210838,"future_type":"reversed",
 "maker_commission":0.00015,"taker_commission":0.00035,"block_trade_commission":0.00025,
 "tick_size_steps":[],"lot_size":1,...}
{"instrument_name":"BTC-26NOV26","kind":"future","settlement_period":"day",
 "instrument_type":"reversed","tick_size":2.5,"min_trade_amount":10,"contract_size":10,
 "max_leverage":25,"is_active":true,"state":"open","expiration_timestamp":1795680000000,...}
```

Field mapping for Heartchart `Instrument`: `symbol = instrument_name`, `base = base_currency`,
`quote = quote_currency`, `tickSize = tick_size`, `stepSize = 1 contract` (`lot_size`),
`contractSize = contract_size` = **10 USD per contract** (reverse/inverse contracts: contract
value is 10 USD, quantity is quoted in USD; `amount` fields are USD not BTC),
`maxLeverage = max_leverage`, expiry `expiration_timestamp` (ms) for dated futures (null/perpetual
sentinel for `BTC-PERPETUAL`), funding interval **8 h** (see §5).
`GET .../public/get_expirations?currency=BTC&kind=future` → `{btc:{future:["26NOV26",...,"PERPETUAL"]}}`.
Discovery is one request (`0.5 MB` for `kind=option`; `~11 KB` for BTC futures).
Note: `public/get_instruments` is rate-limited to **1 request/s, burst 50**; Deribit asks
clients to use WS `instrument.state.*` instead of polling.

## 2. Candles (native — TradingView chart data)

`GET https://www.deribit.com/api/v2/public/get_tradingview_chart_data?instrument_name=BTC-PERPETUAL&start_timestamp=<ms>&end_timestamp=<ms>&resolution=60`

- `resolution` (minutes or daily): **`1, 3, 5, 10, 15, 30, 60, 120, 180, 360, 720, 1D, D`**.
  `240` is **not** valid (verified `400 Invalid params`).
- `start_timestamp`/`end_timestamp` are **milliseconds**; both required.
- Response is a struct of **parallel arrays**, oldest-first:

```json
{"jsonrpc":"2.0","result":{"status":"ok",
 "ticks":[1795626000000,1795629600000,1795633200000],
 "open":[58544,59555,59666.5],"high":[59892,60055.5,59984.5],
 "low":[58381.5,59420,59633.5],"close":[59541.5,59666,59915],
 "volume":[1830.33748591,872.17297076,199.35648934],
 "cost":[108512930,52066880,11927620]}}
```

- **No documented per-request row cap**: a 3-day 1-minute request returned **4 321 bars** in one
  response (~291 KB) and a 100-day 1D request 100+ bars; BTC-PERPETUAL daily data is available
  **more than 5 years back** (verified a range ~2 000 days ago). Use `ticks` as the bar open time
  (ms, epoch), `volume` in base currency (BTC), `cost` in quote (USD). Paginate by time windows
  (`end_timestamp = firstTick - 1`).
- `status` can be `"ok"` or `"no_data"` (empty arrays). Block/Block-RFQ trades are excluded.

## 3. Stats / tickers

`GET https://www.deribit.com/api/v2/public/ticker?instrument_name=BTC-PERPETUAL` (real sample,
trimmed): `result = {timestamp(ms), state:"open", stats:{high, low, price_change, volume(base),
volume_usd, volume_realtime, volume_notional, ...}, index_price, instrument_name, last_price,
settlement_price, min_price, max_price, open_interest, mark_price, interest_value,
best_ask_price, best_bid_price, best_ask_amount, best_bid_amount, current_funding, funding_8h,
estimated_delivery_price}`.

- `open_interest` is in **USD** notional (e.g. `826087700` ≈ 826 M USD; contracts = OI/10 for
  inverse contracts).
- `funding_8h` = the current 8-hour funding rate applied at the next settlement;
  `current_funding` = the continuously-accruing interest rate just charged to positions.
- `interest_value` = USD interest per contract per hour (for PnL on inverse contracts).
- Full 24 h stats per instrument also via `public/get_book_summary_by_instrument?instrument_name=…`
  (`{high, low, last, instrument_name, bid_price, ask_price, open_interest, mark_price,
  current_funding, funding_8h, estimated_delivery_price, price_change, volume, volume_usd,
  creation_timestamp, mid_price, ...}`). `public/get_book_summary_by_currency?currency=BTC&kind=perpetual`
  **is invalid** (`400`); use `kind=future` or the per-instrument call.
- Index price: `GET .../public/get_index_price?index_name=btc_usd` → `{estimated_delivery_price, index_price}`.

## 4. Recent trades and order book

- Trades: `GET .../public/get_last_trades_by_instrument?instrument_name=BTC-PERPETUAL&count=5`
  → `{result:{trades:[{timestamp(ms), price, direction:"sell", index_price, instrument_name,
  trade_seq, amount, mark_price, tick_direction, starbase_match_id, trade_id, contracts,
  starbase_timestamp(ns)}], has_more:true}}`.
  For inverse contracts `amount` is **USD** and `contracts = amount / contract_size` (10).
  `direction` is the taker side (`buy`/`sell`). Time-ranged variants:
  `get_last_trades_by_instrument_and_time` (count 1–1000, `start_timestamp`/`end_timestamp`).
- Order book: `GET .../public/get_order_book?instrument_name=BTC-PERPETUAL&depth=20`
  → `result` = ticker-like market state plus `{bids:[[price, amountUSD]], asks:[[price,
  amountUSD]]}` and `change_id` (book sequence), `timestamp`. `depth` max 10 000; use 1–100 for
  UI. `get_order_book_by_instrument_id` equivalent exists.
- Public `get_book_summary_by_instrument` returns OI + 24 h stats (see §3).

## 5. Funding history (perpetuals)

- `GET .../public/get_funding_rate_history?instrument_name=BTC-PERPETUAL&start_timestamp=<ms>&end_timestamp=<ms>`
  → ascending **hourly** records:
  ```json
  {"timestamp":1795550400000,"index_price":59602.94,
   "interest_8h":7.082244456261556e-7,"interest_1h":0,"prev_index_price":59805.64}
  ```
  A 24 h window returned 24 hourly points. Deribit publishes hourly funding-rate observations;
  actual funding is settled every **8 hours** — use `interest_8h` (8 h rate) for the funding
  chart and `interest_1h` for the hourly accrual. History depth is long (paginate by time).
- `GET .../public/get_funding_rate_value?instrument_name=…&start_timestamp=<ms>&end_timestamp=<ms>`
  → single number (the 8 h funding rate over that window, real sample `0.0000033907937423131576`).
- `GET .../public/get_funding_chart_data?instrument_name=…&length=…` returns chart points (docs).
- Basis/interest value history: `get_mark_price_history` is **options-only** (futures/perps return
  an empty list) — use candles for mark-price history.

## 6. Open interest history — **not available**

There is **no** public open-interest history endpoint in the current JSON-RPC API (checked all
187 documented paths; funding history, mark history, delivery/settlement history exist, OI history
does not). Current OI is available in ticker / order book / book summary only (`open_interest`,
USD). OI chart support for Deribit must be marked unavailable (or accumulated client-side from
live `ticker.*` frames).

## 7. WebSocket

- URL: **`wss://www.deribit.com/ws/api/v2`** (production). JSON-RPC 2.0, no auth needed for
  public data. Verified from a real Chromium page (CORS does not apply to WS; the page connects
  and receives `subscription` frames).
- Subscribe (one message can carry up to **500 channels**):
  ```json
  {"jsonrpc":"2.0","id":2,"method":"public/subscribe",
   "params":{"channels":["ticker.BTC-PERPETUAL.100ms","book.BTC-PERPETUAL.none.10.100ms",
                          "trades.BTC-PERPETUAL.100ms","chart.trades.BTC-PERPETUAL.1"]}}
  ```
  Ack: `{"jsonrpc":"2.0","id":2,"result":["trades.BTC-PERPETUAL.100ms",
  "ticker.BTC-PERPETUAL.100ms","chart.trades.BTC-PERPETUAL.1",
  "book.BTC-PERPETUAL.none.10.100ms"],...}` (order not guaranteed).
- **Raw channels require an authenticated connection** in 2026. Unauthenticated subscribe to
  `ticker.BTC-PERPETUAL.raw` / `book.BTC-PERPETUAL.raw` / `trades.BTC-PERPETUAL.raw` fails with
  `{"error":{"code":13778,"message":"raw_subscriptions_not_available_for_unauthorized"}}`.
  Browser-safe (unauthenticated) real-time channels are the **aggregated** ones:
  `ticker.{instrument}.100ms`, `book.{instrument}.none.{depth}.100ms`,
  `trades.{instrument}.100ms`, plus `chart.trades.{instrument}.{resolution}` (verified with `.1`).
  Other valid forms: `book.{instrument}.{group}.{depth}.{interval}` (`group` e.g. `none`,
  `1`, `2`; `interval` `100ms`/`agg2`), `trades.{kind}.{currency}.{interval}`,
  `instrument.state.{kind}.{currency}`, `incremental_ticker.*`, `perpetual.{instrument}.{interval}`.
- Frame shapes (real captures):
  - `ticker.{instr}.100ms`: `{"method":"subscription","params":{"channel":"ticker.BTC-PERPETUAL.100ms",
    "data":{"timestamp":1795634245125,"state":"open","stats":{...},"index_price":60082.81,
    "instrument_name":"BTC-PERPETUAL","last_price":...,"mark_price":...,"open_interest":826087700,
    "current_funding":...,"funding_8h":...,"best_bid_price":...,"best_ask_price":...}}}`
  - `book.{instr}.none.10.100ms`: `{"params":{"channel":"book.BTC-PERPETUAL.none.10.100ms",
    "data":{"timestamp":...,"change_id":184530070699,"instrument_name":"BTC-PERPETUAL",
    "bids":[[60107,15680],...],"asks":[[60107.5,7910],...]}}}` — snapshots every 100 ms;
    `change_id`/`prev_change_id` detect gaps (grouped channels send full snapshots, so resync is
    simply replacing levels). Amounts are USD for inverse contracts.
  - `trades.{instr}.100ms`: `{"params":{"channel":"trades.BTC-PERPETUAL.100ms","data":[{trade},
    {trade}]}}` with the same trade fields as REST (`timestamp`, `price`, `amount` USD,
    `contracts`, `direction`, `trade_seq`, `trade_id`, `index_price`, `mark_price`).
  - `chart.trades.{instr}.{res}`: `{"params":{"channel":"chart.trades.BTC-PERPETUAL.1",
    "data":{"close":60114.5,"high":60125,"low":60054.5,"open":60109,"tick":1795634220000,
    "cost":652900,"volume":10.8664164}}}` — `tick` = bar open time ms.
- Heartbeat: send `{"jsonrpc":"2.0","id":1,"method":"public/set_heartbeat","params":{"interval":10}}`
  → `{"result":"ok"}`. Every ~interval seconds the server sends
  `{"jsonrpc":"2.0","method":"heartbeat","params":{"type":"test_request"}}` (no id); the client
  must reply `{"jsonrpc":"2.0","method":"public/test"}` → server responds
  `{"jsonrpc":"2.0","result":{"version":"1.2.26"},...}`. Reply within a few seconds or the
  connection is dropped. Sequence fields for gap detection: `change_id`/`prev_change_id` (book),
  `trade_seq`/`trade_id` (trades), `ticker.data.timestamp`.

## 8. Rate limits

Credit-based, documented at <https://docs.deribit.com/articles/rate-limits>:

- Default non-matching (market-data) request: cost **500 credits**, max pool **50 000 credits**,
  refill **20 req/s**, burst 100 → effectively ~20 req/s sustained.
- `public/get_instruments`: cost 10 000, pool 500 000 → **1 req/s sustained, burst 50**.
- `public/ticker` + `public/get_order_book` (+`get_order_book_by_instrument_id`): shared pool,
  **5 req/s sustained, burst 25**.
- `public/subscribe` / `private/subscribe`: cost 3 000, pool 30 000 → ~3.3 req/s, burst 10.
- Unauthenticated public traffic is limited **per IP**; exceeding returns `code 10028
  too_many_requests` and may terminate the session. Prefer WS over REST polling (docs).
- WS `public/get_instruments` is limited to 1 request / 10 s (burst 5) per Deribit changelog.

## 9. CORS — verdict: browser-usable (REST and WS verified in Chromium)

Probing with `Origin: http://127.0.0.1:4174` returns:

```
access-control-allow-origin: http://127.0.0.1:4174      (echoes arbitrary origin)
access-control-allow-methods: GET, POST, OPTIONS
access-control-allow-headers: Authorization,User-Agent,Range,X-Requested-With,Content-Type,Partner
```
(no `access-control-allow-credentials`; GET is a simple request anyway.) Verified in a real
Chromium page: `fetch('https://www.deribit.com/api/v2/public/ticker?...')` resolves
`type: 'cors'`, HTTP 200, and `new WebSocket('wss://www.deribit.com/ws/api/v2')` subscribes and
receives ticker frames. A `GET` request from a browser to `www.deribit.com` is enough — no proxy
needed.

## 10. Captured fixtures

`tests/fixtures/providers/deribit/`: `instruments_perpetual_and_future.json`,
`candles_1hour.json`, `ticker.json`, `order_book_20.json`, `trades.json`,
`funding_rate_history.json`, `funding_rate_value.json`, `book_summary.json`, `ws_frames.json`
(includes set_heartbeat ack, subscribe ack, ticker/book/trades/chart frames and the heartbeat
test_request exchange).
