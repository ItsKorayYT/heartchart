# Traditional market-data providers — implementation-ready reference

Research date: **2026-11-25** (Europe/Berlin). Everything below was checked on that date; vendor
terms and coverage change often, so re-check the quoted URLs before shipping.

Method

- Official documentation and official terms pages were fetched and quoted with URLs.
- Live, unauthenticated probes were made with `curl.exe` from a normal consumer network in
  Europe/Berlin. Every response used below is recorded with its exact status line, the
  `Origin: https://heartchart.example` request header (to expose CORS behaviour) and, where
  relevant, the verbatim JSON body. Captured samples live in `tests/fixtures/providers/`.
- No account was registered, no key was purchased, no CORS proxy or undocumented endpoint was
  used. The only "key" used is the publicly documented `apikey=demo` / `api_token=demo`
  sandbox credential.
- "CORS evidence" means: the response to a GET that carried an `Origin` header (or the OPTIONS
  preflight) contained `Access-Control-Allow-Origin`. Without ACAO a browser `fetch()` fails
  even when the HTTP status is 200 — that distinction is the whole reason this document exists.

Summary matrix

| Provider | Key needed | Free tier | Browser-direct (CORS) | Verdict |
| --- | --- | --- | --- | --- |
| Twelve Data | Yes for prices (`apikey=demo` is a documented sandbox key); **no** for catalogues | 8 credits/min, 800/day (Basic) | **Yes** — ACAO `*`, preflight 204 | Usable in-browser with the user's own key; catalogues usable keyless |
| EODHD | Yes (`api_token`); `demo` token for 6 symbols | Demo token only | **No** — ACAO absent | Server-side only |
| Nasdaq Data Link | Yes (free account) | Partly; many free datasets retired | No (Imperva block page) | Do not use |
| J-Quants (JPX) | Yes (email+password → token) | Free plan, 2y history, 12-week delay | Technically yes (ACAO `*`) but auth flow is not browser-safe | Server-side only |
| gettex / Börse München | No key — but licence-restricted file service | MiFID II delayed files, private use only | **No** — no ACAO on the file host | Legally and technically disabled for public deployment (see `gettex.md`) |
| Alpha Vantage / Finnhub / FMP / Marketstack / Polygon | Yes | Small free tiers | Yes (ACAO `*` / origin echo) | Optional user-key providers |
| Tiingo | Yes | Small | No (no ACAO) | Server-side only |
| Stooq | No | — | No (no ACAO) | Undocumented, do not treat as an API |

---

## 1. Twelve Data — https://twelvedata.com/docs

Priority #1 because it is the only provider in this list that is simultaneously documented,
keyless-readable for reference data and CORS-open for price data.

### Base URL and authentication

- Base: `https://api.twelvedata.com` (all endpoints are `GET`).
- Auth: `apikey` **query parameter** (`?apikey=...` or `Authorization: apikey ...`). There is no
  header-only scheme documented; the query parameter is what the docs and examples use.
- **Is a key mandatory?** For price data: yes. For the reference/catalogue endpoints: no — see
  the probe table below.

Exact 401 body when `apikey` is missing (`tests/fixtures/providers/twelvedata/error-missing-apikey-401.json`):

```json
{"code":401,"message":"**apikey** parameter is incorrect or not specified. You can get your free API key instantly following this link: https://twelvedata.com/pricing. If you believe that everything is correct, you can contact us at https://twelvedata.com/contact/customer","status":"error"}
```

Status line: `HTTP/2 401`, `content-type: application/json; charset=utf-8`,
`access-control-allow-origin: *`.

### The documented `demo` key

Twelve Data publishes a shared sandbox key. Official support article
<https://support.twelvedata.com/en/articles/5335783-trial> says verbatim:

> _In most cases `apikey=demo` parameter will be sufficient for **trial symbols**._

and in the same article gives the WebSocket form `wss://ws.twelvedata.com/v1/quotes/price?apikey=YOUR_API_KEY`.
The trial symbols are the instruments listed on <https://twelvedata.com/exchanges>; live probing
confirms `AAPL`, `AAPL:NASDAQ` and `EUR/USD` work, while `TSLA` and `7203` are rejected:

```json
{"code":401,"message":"The 'demo' API key is only used for initial familiarity. To become a full user, you can request your own API key at https://twelvedata.com/pricing. It is absolutely free, and it’s yours for a lifetime. It only takes 10 seconds to obtain your own API key!","status":"error"}
```

So `demo` is a real, documented credential class — but it is **not** a licence to serve arbitrary
symbols, and it is rate-limited like a free key.

### Live probe results (2026-11-25, `curl.exe`, Origin header sent)

| Request | Status | ACAO | Body (abridged) |
| --- | --- | --- | --- |
| `/stocks?symbol=AAPL` | 200 | `*` | 12 cross-listings incl. `mic_code`, `figi_code`, `cfi_code`, `isin:"request_access_via_add_ons"` |
| `/stocks?exchange=NASDAQ&symbol=AAPL` | 200 | `*` | 1 row, `mic_code:"XNGS"` |
| `/stocks?exchange=XMUN&symbol=SAP` | 200 | `*` | 1 row, `exchange:"Munich"`, `mic_code:"XMUN"`, `currency:"EUR"` |
| `/exchanges` | 200 | `*` | 101 exchanges, each `{title,name,code(MIC),country,timezone}` |
| `/etf?symbol=SPY` | 200 | `*` | 6 rows |
| `/forex_pairs?currency_base=EUR&currency_quote=USD` | 200 | `*` | `EUR/USD` |
| `/cryptocurrencies?symbol=BTC/USD` | 200 | `*` | `available_exchanges:["Binance","Bitfinex","Coinbase Pro"]` |
| `/commodities` | 200 | `*` | 32 instruments (`XAU/USD`, `XBR/USD`, …) |
| `/symbol_search?symbol=AAPL` | 200 | `*` | search hits across exchanges |
| `/indices?symbol=SPX` | 200 | `*` | `{"data":[],"count":0,"status":"ok"}` — symbol must be exact |
| `/time_series?symbol=AAPL&interval=1day&outputsize=5` | **401** | `*` | the 401 JSON above |
| `/time_series?...&apikey=demo` | 200 | `*` | full `meta` + `values` |
| `/quote?symbol=AAPL&apikey=demo` | 200 | `*` | quote object incl. `is_market_open`, `fifty_two_week` |
| `/quote?symbol=AAPL:NASDAQ&apikey=demo` | 200 | `*` | proves the `SYMBOL:EXCHANGE` form |

OPTIONS preflight on `/time_series` and `/stocks`:

```
HTTP/2 204
access-control-allow-origin: *
access-control-allow-methods: GET, OPTIONS
access-control-allow-headers: Content-Type, Accept-Encoding, Authorization, Accept, Origin, X-Requested-With, X-CSRF-TOKEN
access-control-allow-credentials: true
```

**CORS verdict: fully browser-capable.** ACAO is a literal `*` (not an origin echo), so any origin
works, including `http://localhost:*` during development. `credentials: true` together with `*` is
technically contradictory per the Fetch spec, but since we never send cookies it does not matter.

### Symbol and exchange formats

- Equities: `AAPL`, `AAPL:NASDAQ`, or `symbol=AAPL&exchange=NASDAQ`. The `exchange` value is a
  Twelve Data *exchange name* (`NASDAQ`, `NYSE`, `XMUN`, `XETR`, `LSE`, `Euronext`, `JPX`, …),
  not necessarily a MIC; the reference payload also returns `mic_code` (`XNGS`, `XMUN`, …).
- FX: `EUR/USD`; crypto: `BTC/USD` with an `exchange` argument where needed.
- Reference endpoints return `figi_code`, `cfi_code`, `isin`, `cusip`. Note that `isin` and
  `cusip` come back as the literal string `"request_access_via_add_ons"` unless the relevant
  add-on is enabled — do not treat that string as an ISIN.
- Exchange catalogue is authoritative for the timezone mapping: `/exchanges` gives
  `{"code":"XMUN","country":"Germany","timezone":"Europe/Berlin"}` etc. Use it to build the
  registry rather than hard-coding.
- Caveat found live: `/exchanges` lists venues that the current plan cannot price (support article
  <https://support.twelvedata.com/en/articles/5332349-commercial-and-personal-usage> says exactly
  this: catalogue visibility ≠ access). So a symbol row from `/stocks` does not imply the plan can
  fetch its `time_series`.

### Intervals

All of the following were accepted by `time_series` with `apikey=demo` on 2026-11-25, and each
returned a valid `meta.interval` echo:

`1min`, `5min`, `15min`, `30min`, `45min`, `1h`, `2h`, `4h`, `1day`, `1week`, `1month`

Intraday bars are keyed to the instrument's exchange timezone (`meta.exchange_timezone`, e.g.
`America/New_York`), daily bars are `YYYY-MM-DD`, and intraday datetimes are
`YYYY-MM-DD HH:MM:SS` in that exchange timezone — **not** UTC and not ISO-8601 with an offset.
This is a conversion trap: parse with the timezone from `meta.exchange_timezone`.

Documented parameter surface (docs tree: <https://twelvedata.com/docs/market-data/time-series>):
`symbol`, `interval`, `exchange`, `mic_code`, `country`, `type`, `outputsize`, `start_date`,
`end_date`, `order`, `timezone`, `date`, `format`, `delimiter`, `prepost`, `apikey`. The
parameter tables are client-rendered, so they are cited, not quoted.

### Reference endpoints (all keyless, verified)

`/stocks`, `/etf`, `/funds`, `/bonds`, `/forex_pairs`, `/cryptocurrencies`, `/commodities`,
`/indices`, `/exchanges`, `/symbol_search`, `/cross_listings`, `/earliest_timestamp`.
Doc roots: <https://twelvedata.com/docs/reference-data>, <https://twelvedata.com/docs/asset-catalogs>,
<https://twelvedata.com/docs/discovery/symbol-search>.

Price endpoints (key required): `/time_series`, `/time_series/cross`, `/quote`, `/price`, `/eod`,
`/market_movers`, `/technical_indicators`. Doc roots:
<https://twelvedata.com/docs/market-data>, <https://twelvedata.com/docs/technical-indicators>.

### Free tier and plan gating

From <https://support.twelvedata.com/en/articles/5335783-trial> (verbatim highlights):

- Basic (Free): **"8 API (800 a day) credits + 8 trial WebSocket API credits"**, "Access to
  **real-time data** for all US markets, forex, and cryptocurrencies", trial WebSocket support.
- "API credits are counted per minute on every plan. Only the Basic plan has a daily cap of 800
  API credits, which resets at midnight UTC."
- Grow ($29+/mo): 20+ global markets. Pro ($99+): 70+ markets, pre/post-market US data, batch
  requests; "to get full access to WebSocket, the minimum requirement is the Pro plan (individual)
  or the Venture plan (business)".
- Venture (business, $149+): "external display data usage, real-time US and EU market data,
  delayed AU market data, and additional datasets".
- Ultra ($329+) / Enterprise ($1,099+).

Real-time vs delayed, per exchange/plan — what is verifiable:

- US, FX, crypto: real-time on the free plan (documented, above).
- Non-US venues are progressively unlocked from Grow upward; the exchange detail page carries the
  required-tier badge. Live-fetched `https://twelvedata.com/exchanges/xmun` shows the badges
  **`Grow+`** and **`Venture+`** and lists the endpoint families available (Reference data, Core
  data, Fundamentals, Analysis, Mutual funds, Regulatory) — but the "Sign in to run this sample
  request" gate means the *latency label* itself is rendered after login and could not be read
  statically. Do not assert "XMUN is 15-minute delayed" from this research; assert "XMUN requires
  Grow+ / Venture+ and the latency label must be read from the exchange page after signing in".
- The site banner "Now Live: Cboe Europe real-time data for all major European stocks" is a
  separate add-on; add-ons are managed at <https://twelvedata.com/account/add-ons>.
- ASX is special-cased: internal use needs Pro or Venture **plus** a registration form; public
  display needs a redistribution licence **directly from ASX** (support article quoted above).

### WebSocket

- `wss://ws.twelvedata.com/v1/quotes/price?apikey=YOUR_API_KEY` (documented in the trial article
  and <https://twelvedata.com/docs/websocket>).
- **A key is mandatory**; the key travels in the query string. On Basic you get 8 trial WS credits,
  1 connection and up to 8 symbols; full WebSocket needs Pro (individual) or Venture (business).
- Browser note: WebSocket is not subject to CORS, so a browser client *can* open this socket with
  a user-supplied key. The risk is that the key is visible in the URL to anyone with the device —
  acceptable for a local-first app where the user pastes their own key, not for a shared server.
- Subscribe message shape (from the trial article):
  `{"action":"subscribe","params":{"symbols":"AAPL,MSFT"}}`.

### Licensing / redistribution (terms last updated January 1, 2026)

Sources: <https://twelvedata.com/terms>, <https://support.twelvedata.com/en/articles/5332349-commercial-and-personal-usage>.

- Business plans (Venture, Enterprise, Enterprise+): commercial display + internal usage
  **subject to exchange licensing**. "Price data for regions outside the United States requires
  additional approval for commercial use. Any redistribution of data requires a separate agreement
  with Twelve Data."
- Individual plans (Grow, Pro, Ultra): "intended strictly for personal or internal use", they
  "do not permit redistribution of data" or "commercial display of data to third parties".
- Free/Basic: no commercial use; the terms also forbid using Free Tier data for commercial
  purposes.
- Derived data: computing indicators is allowed if the original data cannot be reconstructed;
  attribution required for public display of derived data (business plans).
- **Implication for Heartchart**: a public, unauthenticated deployment may not ship Twelve Data
  price data under any tier we can reach legally today. A local/self-hosted build where the user
  pastes their own key, with an explicit non-commercial disclaimer, is defensible. Symbol
  catalogues fetched keyless are reference metadata, still Twelve Data's data — display with
  attribution and a "delayed/plan-dependent" label.

### Implementability split

- **Fixture-testable now** (no key, no account): exchange catalogue parsing, symbol search,
  cross-listing resolution, MIC/timezone mapping, 401 error taxonomy, `meta.interval` handling.
- **Live-verifiable with `demo` key**: `time_series` and `quote` for AAPL / EUR-USD-shaped trial
  symbols — enough to prove the candle pipeline end-to-end, not enough to claim general coverage.
- **Needs a user-supplied free key**: any non-trial symbol, intraday history depth beyond the
  trial window, WebSocket streaming.

---

## 2. EODHD — https://eodhd.com/financial-apis/

### Endpoints and auth

- Base: `https://eodhd.com/api/`.
- Auth: `api_token` **query parameter** on every call (`?api_token=...`). Also accepted in the
  path for some endpoints, but the query parameter is what the docs show.
- Endpoints probed today: `/api/eod/{SYMBOL}`, `/api/intraday/{SYMBOL}?interval=5m`,
  `/api/real-time/{SYMBOL}`, `/api/exchanges-list/`, `/api/exchange-symbol-list/{EXCHANGE}`.
- Common parameters: `fmt=json` (also `csv`), `period=d|w|m`, `from`/`to` (`YYYY-MM-DD`),
  `interval=1m|5m|1h|…`.

### `api_token=demo` behaviour (official, then probed)

Official docs state the demo token only serves a handful of tickers
(<https://eodhd.com/financial-apis/wordpress-financial-stocks-crypto-market-data-plugin> and
<https://eodhd.com/financial-academy/fundamental-analysis-examples/how-to-get-symbol-lists-per-stocks-exchange-with-python>):
**AAPL.US, TSLA.US, VTI.US, AMZN.US, BTC-USD, EUR-USD**.

Probes (2026-11-25):

| Request | Status | ACAO | Result |
| --- | --- | --- | --- |
| `/api/eod/AAPL.US?api_token=demo&period=d` | 200 | **absent** | array of `{date,open,high,low,close,adjusted_close,volume}` |
| `/api/intraday/AAPL.US?api_token=demo&interval=5m` | 200 | **absent** | array of `{timestamp,gmtoffset,datetime,open,high,low,close,volume}` |
| `/api/real-time/AAPL.US?api_token=demo` | 200 | **absent** | `{code,timestamp,gmtoffset,open,high,low,close,volume,previousClose,change,change_p}` |
| `/api/exchanges-list/?api_token=demo` | **403** | **absent** | body is the plain word `Forbidden` (`content-type: text/html`) |
| `/api/exchange-symbol-list/US?api_token=demo` | **403** | absent | `Forbidden` |
| `/api/eod/SAP.XETRA?api_token=demo` | **403** | absent | `Forbidden` |

So: the demo token is scoped to (a) a fixed ticker whitelist and (b) price endpoints only. It is
**not** enough to enumerate exchanges — the catalogue needs a real account.

### CORS — the decisive finding

Even with `Origin: https://heartchart.example` sent, EODHD responses carry:

```
access-control-allow-credentials: true
access-control-allow-methods: GET, POST, PUT, DELETE, OPTIONS
access-control-allow-headers: Accept,Authorization,Cache-Control,Content-Type,DNT,If-Modified-Since,Keep-Alive,Origin,User-Agent,X-Requested-With
```

but **no `access-control-allow-origin`**, on both 200 and 403 responses. Browsers therefore block
every direct `fetch()`. EODHD is server-side/proxy-only. (This is not a misconfiguration we can
work around legitimately: sending `api_token` from a browser would also leak the token.)

### Symbol format

`{TICKER}.{EXCHANGE_CODE}`, documented in the official skill reference
<https://github.com/EodHistoricalData/eodhd-claude-skills/blob/main/skills/eodhd-api/references/general/symbol-format.md>:

- `AAPL.US` — US listing (exchange code `US` covers NYSE/NASDAQ/AMEX)
- `SAP.XETRA`, `BMW.XETRA` — Xetra
- `BMW.F` — Frankfurt (`F` is the short code; full codes such as `.XETRA`, `.F`, `.STU`, `.MU`, `.BE`, `.DU`, `.HA`, `.HM`, `.LU`, `.VI`, `.SW`, `.LSE`, `.PA`, `.AS`, `.BR`, `.LS`, `.MI`, `.OL`, `.ST`, `.CO`, `.HE`, `.VI`, `.MC`, `.WA`, `.T`, `.HK`, `.SS`, `.SZ`, `.KS`, `.TW`, `.SI`, `.NS`, `.BO`, `.TO`, `.V`, `.AX`, `.NZ`, `.SA`, `.JO` follow the exchange-code table)
- `BTC-USD.CC` — crypto, `EURUSD.FX` / `EUR-USD.FX` — forex
- The exchange-code table is served by `/api/exchanges-list/` for account holders; the demo token
  cannot fetch it. Treat the list above as *documented examples*, not as a complete mapping.

### Historical vs intraday, and depth

- EOD: full history with `adjusted_close` and `volume`; `period=d|w|m`.
- Intraday: `interval=1m|5m|1h` (1m only for recent window; EODHD documents the exact limit on
  the intraday page — not re-verified today).
- Real-time: `/api/real-time/{SYMBOL}` returns a snapshot with `gmtoffset` (0 for US), i.e. a
  server-side EODHD aggregation — not an exchange real-time feed. EODHD's own footer disclaimer
  (fetched <https://eodhd.com/help/commercial>) says: "We are not using exchanges data feeds for
  the pricing data, we are using OTC, peer to peer trades and trading platforms over 100+ sources,
  we are aggregating our data feeds via VWAP method." That matters for labelling: do not present
  EODHD prices as exchange official.

### Licensing

<https://eodhd.com/help/commercial> (fetched 2026-11-25), verified quotes:

> Any use that is not personal [counts as commercial]. This includes use by companies, use as part
> of a business activity, use on behalf of clients, a fund or another person, use by several
> people, and any display or distribution of the data to others, including in apps, websites and
> products.

> No. Arrange the appropriate licensing before making the service available to others […] The
> change in use, not the first payment from a customer, determines whether a personal plan is
> sufficient.

Personal plan = private display only; commercial redistribution requires a signed licence via
sales@eodhistoricaldata.com or the commercial pricing page <https://eodhd.com/commercial-pricing>.
Governing document: <https://eodhd.com/financial-apis/terms-conditions>.

Observed rate-limit headers on demo traffic: `X-RateLimit-Limit: 1200`, `X-RateLimit-Remaining`
counting down per request. Do not interpret this as the paid-plan quota.

### Implementability split

- **Fixture-testable now**: response shapes for EOD/real-time/intraday from the demo tickers,
  403 error taxonomy, symbol-suffix parsing.
- **Needs a key**: exchange catalogue, per-exchange symbol lists, any non-demo ticker.
- **Server-side only**: all of it, because CORS is closed.

---

## 3. Nasdaq Data Link — https://www.nasdaq.com/products/data/data-link/api

Status checked 2026-11-25. This API family is **degraded and partially retired**; do not build on it.

Evidence:

| Check | Result |
| --- | --- |
| `GET https://data.nasdaq.com/api/v3/datasets/WIKI/AAPL.json` | `HTTP/2 403`, `content-type: text/html`, body = Imperva/Incapsula `Request unsuccessful` block page (no CORS headers) |
| `GET https://data.nasdaq.com/api/v3/datasets.json` | `HTTP/2 403`, same Incapsula block page |
| `GET https://data.nasdaq.com/api/v3/databases.json` | `HTTP/2 410 Gone`, empty body, `allow: GET, HEAD, POST, ...` — endpoint retired |
| `GET https://data.nasdaq.com/` | 200, JavaScript SPA shell ("You need to enable JavaScript to run this app") |
| `GET https://docs.data.nasdaq.com/docs/data-organization` | 200, same SPA shell; the site's own banner states the docs site "will be retired on **August 31 2026**" |

Interpretation:

- Programmatic keyless access is impossible: the edge (Imperva) blocks non-browser clients before
  authentication is even evaluated, and the block page is HTML without CORS.
- The v3 `databases.json` catalogue endpoint now returns **410 Gone**, i.e. the API surface is being
  withdrawn rather than merely gated.
- Free datasets still exist behind a free account (the docs "Free/Premium" column), but many of the
  historically free financial datasets were retired years ago (the `WIKI/PRICES` equity dataset has
  not been maintained since 2018 — widely reported; the API's 403/410 responses here are the
  primary evidence that this route is not viable today).
- Nasdaq's current push is the product page above and "Data Access Tools"; the old `api/v3` shape
  should not be coded against.

**Verdict: not usable for Heartchart. No keyless access, no CORS, endpoints retiring.**

---

## 4. J-Quants (JPX) — https://jpx-jquants.com/ (EN docs: https://jpx.gitbook.io/j-quants-en)

### Auth flow (documented)

1. Register a J-Quants account at <https://jpx-jquants.com/> (email + password).
2. `POST https://api.jquants.com/v1/token/auth_user` with `{"mailaddress": "...","password": "..."}`
   → returns a **refresh token**, valid 1 week.
3. `POST https://api.jquants.com/v1/token/auth_refresh` with `{"refreshToken": "..."}`
   → returns an **ID token**, valid 24 hours.
4. Call data endpoints with `Authorization: Bearer <ID token>` / `x-api-key` (the V2 docs use the
   bearer token; both v1 and v2 hosts exist).

Doc references: <https://jpx.gitbook.io/j-quants-en/api-reference/refreshtoken>;
data-coverage table <https://jpx.gitbook.io/j-quants-en/outline/data-spec>.

### Live probes (keyless)

| Request | Result |
| --- | --- |
| `GET https://api.jquants.com/v1/listed/info` | `403` `{"message":"Forbidden"}` (`ForbiddenException`), no ACAO |
| `GET https://api.jquants.com/v1/token/auth_user` | `403` `{"message":"Forbidden"}` — GET is not the method; POST is |
| `GET https://api.jquants.com/v2/equities/bars/daily?code=72030` | `403` `{"message": "The authentication token is required."}` **with** `access-control-allow-origin: *`, `access-control-allow-headers: *`, `access-control-allow-methods: *` |

So the V2 API is CORS-wide-open (`*`), which means a browser *could* call it given a token. But the
only way to get a token is to POST an email + password to JPX, which cannot be done from a browser
without exposing the user's credentials. **Verdict: server-side only in practice; keyless is not
possible.**

### Plan and coverage

Officially the free plan exists and the data is lagged. Verbatim from JPX's own help page
<https://jpx-jquants.com/en/help/plan#plan-q5>: "Can't I get today's stock price with the free plan?
No. With the free plan, data is delivered with a **12-week delay**." and "The free plan is
available for one year only."

Data-spec table (<https://jpx.gitbook.io/j-quants-en/outline/data-spec>): Free = 2 years of history,
12 weeks delayed; Light = 5 years; Standard = 10 years; Premium = full history since 2008-05-07.
Free rate limit is commonly documented as 5 requests/minute (third-party clients and the
`pyjquants` docs agree; treat as "≈5/min, verify at registration").

Coverage: TSE-listed equities (Prime/Standard/Growth), daily OHLCV (adjusted + unadjusted), listed
instrument info, trading calendar, financial statements/summaries, trading-by-investor-type,
options, index (TOPIX) data. Symbol codes are JPX 5-digit local codes with a check digit in v2
queries (`7203` → `72030`).

### Licensing

J-Quants data is JPX data delivered under JPX's terms (registration required; personal/research
use on the free plan). Redistribution and public display need an agreement with JPX — this was
**not** verified to a specific clause in this pass, so treat "public display = needs JPX agreement"
as an assumption to confirm with JPX before shipping, not as a quoted fact.

### Implementability split

- **Fixture-testable**: auth error taxonomy (`{"message":"Forbidden"}` vs
  `{"message":"The authentication token is required."}`), v2 path shape, CORS `*`.
- **Live-testable only with a J-Quants account** (12-week lag means "today's" candle is never
  available on free anyway) — server-side integration.

---

## 5. gettex / Bayerische Börse AG

Full detail, including the exact licence text, the file-service URLs, the agreement steps and what
must stay disabled, is in **[`gettex.md`](./gettex.md)**. One-line verdict for this file:
gettex offers **no public API**; it offers a MiFID II **delayed file service** (15-minute delay,
24-hour retention, UTC timestamps) that is licensed for **private use by a natural person only**,
served from a host with **no CORS headers**. It cannot be consumed by a public deployment.

---

## 6. Supplementary documented providers

All rows were probed keyless on 2026-11-25 with `Origin: https://heartchart.example`. Free-tier
numbers marked *(docs)* were not re-verified live today; the CORS column **was** verified.

| Provider | Endpoint probed | Keyless result | ACAO | Browser-direct with user key | Free tier *(docs)* | Redistribution |
| --- | --- | --- | --- | --- | --- | --- |
| Alpha Vantage | `https://www.alphavantage.co/query?function=TIME_SERIES_DAILY&symbol=IBM&apikey=demo` | 200 + JSON (`Meta Data`, `Time Series (Daily)`) — the documented `demo` key only works for the IBM example | **`*`** | Yes | 25 req/day *(docs)* | Commercial use needs a licence; free key is for personal use |
| Finnhub | `https://finnhub.io/api/v1/quote?symbol=AAPL` | `401` | **`*`** | Yes | 60 req/min on free *(docs)* | Redistribution prohibited on free tier |
| Financial Modeling Prep | `https://financialmodelingprep.com/api/v3/quote/AAPL` | `401` | **`*`** | Yes (but `/api/v3/*` is the legacy namespace — prefer their current `/stable/*` docs) | 250 req/day *(docs)* | Commercial licence required |
| Marketstack | `https://api.marketstack.com/v1/eod?symbols=AAPL` | `401` | **`*`** | Yes | 100 req/month, EOD only, no intraday *(docs)* | Redistribution prohibited |
| Polygon.io | `https://api.polygon.io/v2/aggs/ticker/AAPL/prev` | `401` | **origin echo** (`Access-Control-Allow-Origin: https://heartchart.example`) | Yes, and the origin echo means it is deliberately built for browser clients | 5 req/min, EOD only *(docs)* | Paid plans for display/redistribution |
| Tiingo | `https://api.tiingo.com/tiingo/daily/aapl` | `403` | **absent** | **No** | 500 req/day, 50 symbols *(docs)* | Commercial licence required |
| Stooq | `https://stooq.com/q/d/l/?s=aapl.us&i=d` | `200` CSV, keyless | **absent** | **No** | — | **No official API documentation exists** — do not depend on it |

Notes

- Alpha Vantage is the only one here that also exposes a working *documented* sandbox key
  (`apikey=demo`), and its CORS is `*`, so it is a viable optional user-key provider.
- Polygon's origin echo is the most browser-friendly CORS behaviour observed, but Polygon is
  explicitly a paid product; the free tier is for evaluation and personal projects.
- Stooq is listed only to close the question: it is a website CSV endpoint, not a documented API,
  and it sends no CORS headers, so it is unusable both legally and technically.
- Row order across providers is not an endorsement. The implementation recommendation in section 9
  explains which ones we can actually ship.

---

## 7. Official exchange data services

Ground rules used below: (a) only official exchange/operator domains are cited; (b) "free keyless
API?" answers only about *documented* API products, not about scraping the website; (c) reachability
was probed where a specific URL is listed; (d) where a venue has no documented API, the answer is
"commercial licensing" — not an invented endpoint.

### Venues with a documented, free, keyless-or-free-tier API

| Venue | Official product | Free? | Key? | Browser (CORS) | Notes |
| --- | --- | --- | --- | --- | --- |
| JPX / TSE | **J-Quants** <https://jpx-jquants.com/> | Free plan (12-week delay, 2y history, 1 year only) | Yes, account + token | CORS `*` on v2, but auth is not browser-safe | See section 4 |
| TWSE (Taiwan) | **TWSE OpenAPI** <https://openapi.twse.com.tw/> | Yes | No | Portal advertises `*`, but the data JSON (`/v1/exchangeReport/STOCK_DAY_AVG_ALL`) returned 200 **without** ACAO when probed with an Origin header | Server-side only in practice; large JSON payloads (4 MB for one report) |
| Nasdaq (US) | **NasdaqTrader symbol directory** `https://www.nasdaqtrader.com/dynamic/SymDir/nasdaqlisted.txt` | Yes | No | 200, `text/plain`, **no ACAO** | Reference data only (symbols, market category, ETF flag) — no prices |
| gettex / Börse München | MiFID II **delayed data file service** (see `gettex.md`) | Yes, but private-use-only licence | No | No ACAO | Legally unusable for public deployment |
| Nasdaq Data Link | see section 3 | Was free | Yes | No | Don't use |

### Venues with no free public API — commercial licensing only

Each row lists the official operator site that must be contacted; none of these was found to expose
a documented, keyless, browser-reachable price API in this pass.

| Venue | Official operator / licensing entry point | Note |
| --- | --- | --- |
| NYSE, NYSE Arca, NYSE American | <https://www.nyse.com/markets/hours-calendars> (hours) + ICE/NYSE market-data licensing | Licensed real-time/delayed feeds |
| Nasdaq (official price feed) | <https://www.nasdaq.com/products/data/data-link/api> | Licensed feeds; NasdaqTrader is reference-only |
| Cboe (BZX/C1/C2/EDGX) | <https://www.cboe.com/about/hours/> | Licensed; free via website only |
| OTC Markets (OTC Link ATS, OTCQX/QB/Pink) | <https://www.otcmarkets.com/> | Quotes via licensed distributors |
| LSE | <https://www.londonstockexchange.com/> | LSEG commercial data |
| Deutsche Börse — Xetra, Frankfurt, and the regional exchanges it markets | <https://www.xetra.com/xetra-en/trading/trading-calendar-and-trading-hours> | "Regionalbörsenpaket" covers German regional venues incl. München (see `gettex.md`) |
| Tradegate | <https://www.tradegate.de/> | Licensed venue data |
| Stuttgart | <https://www.boerse-stuttgart.de/en/trading/trading-hours> | Licensed |
| Berlin | <https://www.boerse-berlin.de/> | Licensed |
| Hamburg / Hannover (BÖAG Börsen AG) | <https://www.boersenag.de/> | Licensed; site documents bond hours (08:00–17:30, extended to 22:00 from 2026-10-01) |
| Düsseldorf | <https://www.boerse-duesseldorf.de/> | Licensed |
| München (XMUN floor) | <https://www.boerse-muenchen.de/> | Price marketing transferred to Deutsche Börse AG (see `gettex.md`) |
| Euronext Paris/Amsterdam/Brussels/Lisbon/Milan/Oslo | <https://www.euronext.com/en/trade/trading-hours-holidays> | Euronext Data Solutions, licensed |
| SIX | <https://www.six-group.com/> | Licensed |
| Nasdaq Stockholm/Copenhagen/Helsinki | <https://www.nasdaqomxnordic.com/about_us/trading_hours> | Licensed |
| Vienna | <https://www.wienerborse.at/handel/handelsinformationen/handelszeiten/> | Licensed |
| Madrid (BME) | <https://www.bolsasymercados.es/> | Licensed |
| Warsaw (GPW) | <https://www.gpw.pl/> | Licensed |
| HKEX | <https://www.hkex.com.hk/> | Licensed |
| SSE / SZSE | <https://www.sse.com.cn/> / <https://www.szse.cn/> | Licensed; CNINFO is the disclosure channel |
| KRX | <https://www.krx.co.kr/> | Licensed (KRX Data Marketplace) |
| SGX | <https://www.sgx.com/> | Licensed |
| NSE / BSE India | <https://www.nseindia.com/> / <https://www.bseindia.com/> | Licensed; bhavcopy archives exist but are not a documented API |
| TSX / TSXV | <https://www.tsx.com/trading/calendars-and-trading-hours/calendar> | TMX Datalinx, licensed |
| ASX | <https://www.asx.com.au/about/trading-hours.htm> | Licensed; Twelve Data itself needs a separate ASX redistribution licence (section 1) |
| NZX | <https://www.nzx.com/learning/issuer-participant-resources/nzx-trading/anatomy-of-a-trading-day> | Licensed |
| B3 | <https://www.b3.com.br/en_us/> | Licensed |
| JSE | <https://www.jse.co.za/> | Licensed |
| Saudi Exchange (Tadawul) | <https://www.saudiexchange.sa/> | Licensed |

Reachability of every URL above was probed with `HEAD` on 2026-11-25. Which ones returned what:

- **HTTP 200**: NYSE, NasdaqTrader, Cboe (`/about/hours/`), OTC Markets, Xetra calendar,
  Börse München, BÖAG (Hamburg/Hannover), Deutsche Börse, Euronext (`/en/trade/trading-hours-holidays`),
  Nasdaq Nordic, Wiener Börse (`/handel/handelsinformationen/handelszeiten/`), JPX calendar, SSE,
  SZSE, BSE India, TSX calendar, ASX (`/about/trading-hours.htm`), NZX trading-day page, KRX
  (`global.krx.co.kr`), B3, TWSE, `finanzen.net/feiertage` is 403.
- **403/405/503 to an automated HEAD but live for a normal browser** (bot protection): HKEX, SGX,
  NSE India, JSE, Saudi Exchange, Madrid (BME), boerse-stuttgart.de, boerse-berlin.de,
  boerse-duesseldorf.de (connection blocked outright), finanzen.net.
- **Operator root verified only** (the guessed deep link 404'd, so navigate from the root): LSE,
  SIX, GPW, Tradegate, boerse-muenchen is fine but `boerse-berlin`/`boerse-duesseldorf` as above.

Several guessed deep links — LSE `/trade/trading-hours`, SIX `/products-services/.../trading-hours.html`,
Euronext `/en/trading-hours-and-holidays`, Wiener Börse `/en/trading/trading-hours/`, JPX
`/english/markets/holidays/`, TSX `/trading/trading-hours-and-holidays`, ASX
`/markets/market-resources/trading-hours`, NZX `/markets/hours`, Cboe `/about/hours/us-options/` —
returned **404** and have been replaced above with the verified variant. Do not re-introduce them.

None of these is an API endpoint: they are licensing and calendar entry points, never request
targets. The exact holiday-calendar deep links that were confirmed are tabulated in
[`exchanges-registry.md`](./exchanges-registry.md#holiday-source-index-same-references-one-line-each).

---

## 8. Consolidated CORS evidence

One table so future maintainers do not have to re-derive it:

| Host | ACAO observed | Preflight | Browser `fetch()` works? |
| --- | --- | --- | --- |
| `api.twelvedata.com` | `*` | `204` + `*` | **Yes** |
| `api.jquants.com` (v2) | `*` | not probed | Yes, if you have a token |
| `www.alphavantage.co` | `*` | not probed | Yes |
| `finnhub.io` | `*` | not probed | Yes |
| `financialmodelingprep.com` | `*` | not probed | Yes |
| `api.marketstack.com` | `*` | not probed | Yes |
| `api.polygon.io` | origin echo | not probed | Yes |
| `eodhd.com` | **absent** | n/a | **No** |
| `api.tiingo.com` | **absent** | n/a | **No** |
| `stooq.com` | **absent** | n/a | **No** |
| `data.nasdaq.com` | **absent** (Imperva HTML) | n/a | **No** |
| `erdk.bayerische-boerse.de:8000` (gettex/munich delayed files) | **absent** | n/a | **No** |
| `openapi.twse.com.tw/v1/...` | **absent** (portal page has `*`) | n/a | **No** (portal ≠ data host) |
| `www.nasdaqtrader.com/dynamic/SymDir/*` | **absent** | n/a | **No** |

---

## 9. Recommendation for Heartchart

1. **Ship-in-browser, user-key**: Twelve Data (prices + streaming) is the only provider here that
   is CORS-open, documented, has a sandbox key, and supports equities/FX/crypto/indices with
   multiple intervals. Design the UI so the key is entered locally, stored in `localStorage`, never
   sent anywhere else, and the app states "personal/non-commercial use; data delayed or
   plan-dependent".
2. **Ship-in-browser, keyless**: Twelve Data's `/exchanges`, `/stocks`, `/symbol_search` can power
   symbol/exchange discovery with **no key at all**. Cache the catalogue in a fixture so the app
   still boots offline.
3. **Server-side only**: EODHD (closed CORS), J-Quants (credential flow), Tiingo, TWSE OpenAPI,
   NasdaqTrader. Worth an optional backend adapter, not a browser one.
4. **Disable**: Nasdaq Data Link, Stooq, and any gettex/Börse München delayed-file ingestion for
   public deployments. The Munich data is free but licensed for a single natural person's private
   use; the public build must ship without it and without the gettex branding.
5. **Label discipline** (see `gettex.md`): never call a XMUN (Börse München floor) print "gettex",
   and never call a MUNC/MUND (gettex) print "Börse München". Both are operated by Bayerische Börse
   AG but they are different market segments with different MICs and different licences.

---

## Appendix — fixture inventory

`tests/fixtures/providers/twelvedata/`

| File | Auth class | What it proves |
| --- | --- | --- |
| `exchanges.json` | keyless (live 200) | 101-entry exchange catalogue, MIC + IANA timezone per venue (trimmed to 12 rows + note) |
| `stocks-AAPL.json` | keyless (live 200) | cross-listing rows with `mic_code`/`figi_code` (trimmed 3 of 12) |
| `stocks-XMUN-SAP.json` | keyless (live 200) | per-exchange symbol lookup, Munich = `XMUN` |
| `time-series-AAPL-1day-demo.json` | `apikey=demo` (live 200) | candle shape, `meta.interval`/`exchange_timezone` |
| `quote-AAPL-NASDAQ-demo.json` | `apikey=demo` (live 200) | quote shape + `SYMBOL:EXCHANGE` addressing |
| `error-missing-apikey-401.json` | keyless (live 401) | verbatim error JSON |
| `error-demo-symbol-restricted-401.json` | `apikey=demo` (live 401) | verbatim "demo key only" error JSON |

`tests/fixtures/providers/eodhd/`

| File | Auth class | What it proves |
| --- | --- | --- |
| `eod-AAPL.US-demo.json` | `api_token=demo` (live 200) | EOD row shape incl. `adjusted_close` |
| `real-time-AAPL.US-demo.json` | `api_token=demo` (live 200) | snapshot quote shape |
| `intraday-AAPL.US-5m-demo.json` | `api_token=demo` (live 200) | 5-minute bar shape |
| `error-exchanges-list-demo-403.json` | `api_token=demo` (live 403) | demo token cannot read the exchange catalogue |
| `error-eod-SAP.XETRA-demo-403.json` | `api_token=demo` (live 403) | demo token is symbol-scoped |

Every fixture carries a `_meta` block with `captured_at_utc`, `request_url`, `http_status`,
`access_control_allow_origin` ("(absent)" where none was sent), `auth` class and a `trimmed` note.
