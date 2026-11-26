# Hyperliquid HIP-3 (Builder-Deployed Perpetual DEXs) — Verified Mechanics

**Status:** verified by live probes against `https://api.hyperliquid.xyz/info` and `wss://api.hyperliquid.xyz/ws`
**Capture window:** 2026-11-25, ~19:15–19:35 UTC (all samples are real live captures)
**Fixtures:** `tests/fixtures/providers/hyperliquid-hip3/*.json`
**Existing Heartchart provider compatibility:** the current provider calls
`POST /info {"type":"metaAndAssetCtxs"}` and `{"type":"candleSnapshot",...}`. HIP-3 is **additive**:
the same endpoints work, you just add `"dex":"<name>"` and use namespaced coins (`xyz:TSLA`).
`wss://api.hyperliquid.xyz/ws` is unchanged.

---

## 1. Discovery — `{"type":"perpDexs"}`

`POST https://api.hyperliquid.xyz/info` with body `{"type":"perpDexs"}` →
HTTP 200, **11-element array**: `[null, {...}, {...}, ..., {...}]`.

**`perpDexs[0]` is `null` and represents the main perp DEX.** Entries `1..10` are the
builder-deployed HIP-3 DEXs. **The array order defines `perp_dex_index`** (main = 0, first deployed
DEX = 1, …) which is required for the asset-id formula (§4).

### 1.1 Current full list (captured live, trimmed metadata)

| `perp_dex_index` | `name` (namespace) | `fullName` | `deployer` | `oracleUpdater` | `feeRecipient` | markets (live/total) |
|---|---|---|---|---|---|---|
| 0 | *(null = main)* | Main perp DEX | — | — | — | 235 (main `meta`) |
| 1 | **xyz** | XYZ | `0x88806a71d74ad0a510b350545c9ae490912f0888` | null | `0x83ffcfb1f2ad843c474b2e28df86c721cb869d3a` | **125 / 150** |
| 2 | **flx** | Felix Exchange | `0x2fab552502a6d45920d5741a2f3ebf4c35536352` | `0x94757f8dcb4bf73b850195660e959d1105cfedd5` | `0xe2872b5ae7dcbba40cc4510d08c8bbea95b42d43` | 0 / 16 |
| 3 | **vntl** | Ventuals | `0x8888888192a4a0593c13532ba48449fc24c3beda` | null | `0x5afe865300895b96d20132a8d9fa8e7829334b52` | 0 / 15 |
| 4 | **hyna** | HyENA | `0x53e655101ea361537124ef814ad4e654b54d0637` | `0xaab93501e78f5105e265a1eafda10ce6530de17e` | null | 0 / 25 |
| 5 | **km** | Markets by Kinetiq | `0x71f0019cc7fa79e4f42587fb7b9a817d8d2429ec` | null | `0xbcd4071d023bf2aae484d724c130b5af6f0ca0d2` | 0 / 23 |
| 6 | **abcd** | ABCDEx | `0x372c7f69d0ecc14f73f89bd8a7dfb41bdf29857c` | null | null | 0 / 1 |
| 7 | **cash** | dreamcash | `0xffa8198c62adb1e811629bd54c9b646d726deef7` | null | `0xaa7f0d3da989dae8fd166345a3ce21509f8c8bb4` | 0 / 17 |
| 8 | **para** | Paragon | `0x8888888c43cbb7e1c4132542e46831bffd866ed3` | `0x8888888c43cbb7e1c4132542e46831bffd866ed3` | `0x1770f43c71b8b2977771b73ca4c4cbe0c20412ed` | **33 / 40** |
| 9 | **mkts** | Markets By Kinetiq | `0x71f0019cc7fa79e4f42587fb7b9a817d8d2429ec` | null | `0xbcd4071d023bf2aae484d724c130b5af6f0ca0d2` | 1 / 24 |
| 10 | **io** | EntropyIO | `0x320c8988e3d1b5198f335802d7bfd2728a8fcac6` | `0x94757f8dcb4bf73b850195660e959d1105cfedd5` | null | **19 / 26** |

**Namespace list (10):** `xyz, flx, vntl, hyna, km, abcd, cash, para, mkts, io`
**Total HIP-3 markets: 337; currently live (not delisted): 178.**
Only **xyz (125), para (33), io (19)** and **mkts (1)** have live markets at capture time;
`flx, vntl, hyna, km, abcd, cash` are **fully delisted** (all `isDelisted: true`, ctx
`funding: "0.0"`, `openInterest: "0.0"`, `midPx: null`). Do not hard-code the deployer list —
re-read `perpDexs` and filter `isDelisted`.

### 1.2 Deployer metadata object — all keys observed

```jsonc
{
  "name": "xyz",
  "fullName": "XYZ",
  "deployer": "0x88806a71d74ad0a510b350545c9ae490912f0888",
  "oracleUpdater": null,
  "feeRecipient": "0x83ffcfb1f2ad843c474b2e28df86c721cb869d3a",
  "assetToStreamingOiCap": [["xyz:AAOI","25000000.0"], ["xyz:AAPL","200000000.0"], …],   // 141 entries for xyz
  "subDeployers": [ … ],                                                                 // 11 entries for xyz
  "assetToFundingMultiplier": [["xyz:AAOI","0.5"], …],                                    // 141 entries for xyz
  "assetToFundingInterestRate": [["xyz:EUR","0.0"],["xyz:GBP","0.0"],["xyz:JPY","0.0"],["xyz:KRW","0.0"]],
  "assetToFundingClamp": []                                                               // 0 for xyz; 3 for para, 1 for mkts
}
```

Per-DEX entry counts captured: xyz caps 141 / mult 141 / interest 4; flx 15/15/0; vntl 15/15/0;
hyna 24/3/0; km 22/0/22; abcd 0/0/0; cash 15/17/1; para 34/34/0 (clamp 3); mkts 5/0/5 (clamp 1);
io 19/22/0.
`assetToStreamingOiCap` is the **streaming (live) OI cap per coin**; `perpDexLimits` returns the same
numbers plus DEX total caps (§8.3).

---

## 2. `{"type":"meta","dex":"<name>"}`

```jsonc
POST /info  {"type":"meta","dex":"xyz"}
```
Response shape is **identical to main** — `{ "universe": [...], "marginTables": [...],
"collateralToken": <int> }`. Only the coin names and per-asset fields differ.

```jsonc
{
  "universe": [
    {"szDecimals":4,"name":"xyz:XYZ100","maxLeverage":30,"marginTableId":30,
     "growthMode":"enabled","lastFeeScaleChangeTime":"2025-11-23T17:37:10.033211662","deployerFeeScale":"1.0"},
    {"szDecimals":3,"name":"xyz:TSLA","maxLeverage":10,"marginTableId":10, …},
    {"szDecimals":3,"name":"xyz:NVDA","maxLeverage":10,"marginTableId":10, …}
  ],
  "marginTables": [[50, {"description":"","marginTiers":[{"lowerBound":"0.0","maxLeverage":50}]}], …],
  "collateralToken": 360
}
```

### 2.1 ⚠️ `dex` semantics — "main" is NOT valid

- `"dex"` **defaults to the empty string / omitted**, which means the *first* perp DEX (main).
- Sending `{"type":"meta","dex":"main"}` returns **HTTP 500 with body `null`** (same for
  `metaAndAssetCtxs`). There is no `"main"` namespace. **To query the main DEX, omit `dex`.**
- To query a HIP-3 DEX, `dex` must be the exact lowercase `name` from `perpDexs` (`"xyz"`).

### 2.2 Universe-entry fields observed (live)

| field | meaning | notes |
|---|---|---|
| `name` | **fully-qualified** coin, `{dex}:{coin}` | already namespaced in the response; main DEX has no prefix (`"BTC"`) |
| `szDecimals` | quantity decimals for order sizing | same semantics as main |
| `maxLeverage` | max leverage for the asset | ties to `marginTableId` |
| `marginTableId` | key into `marginTables` | |
| `onlyIsolated` | bool, **per-asset** | `true` ⇒ isolated-only market |
| `marginMode` | `"strictIsolated"` / `"noCross"` | `strictIsolated` = margin cannot be removed; `noCross` = only isolated |
| `isDelisted` | bool | delisted markets still appear in `meta` with zeroed ctx |
| `growthMode` | `"enabled"` etc. | HIP-3-only field observed on xyz/km/cash/mkts/io |
| `lastFeeScaleChangeTime`, `deployerFeeScale` | deployer fee scaling | HIP-3-only; live schema differs from docs (`lastGrowthModeChangeTime` in docs vs `lastFeeScaleChangeTime` live) |

**On `onlyIsolated`:** in these live captures there is **no top-level `onlyIsolated` on the `meta`
response** (I checked all 10 DEXs; top-level keys are only `universe`, `marginTables`,
`collateralToken`). Isolation info is **per universe entry**. This matters: code must read
`universe[i].onlyIsolated` / `.marginMode`, not `meta.onlyIsolated`.

---

## 3. `{"type":"metaAndAssetCtxs","dex":"<name>"}`

```jsonc
POST /info  {"type":"metaAndAssetCtxs","dex":"xyz"}
```
Returns a **2-element array**: `[ meta, [assetCtx, ...] ]` where `assetCtxs[i]` aligns with
`meta.universe[i]` **by array index**. Identical contract to the main DEX.

**`ctx` fields are byte-for-byte the same key set as main:**
`funding, openInterest, prevDayPx, dayNtlVlm, premium, oraclePx, markPx, midPx, impactPxs, dayBaseVlm`.

```jsonc
"funding":"0.0000068064", "openInterest":"2348140.8659999995", "prevDayPx":"152.97",
"dayNtlVlm":"467834762.7862200141", "premium":"0.0004677015", "oraclePx":"147.53",
"markPx":"147.6", "midPx":"147.595", "impactPxs":["147.59","147.608"],
"dayBaseVlm":"3182413.5659999982"
```

All numeric values are **strings** — parse with `parseFloat`/`Number`, keep `null`s
(`premium`, `midPx`, `impactPxs` are `null` for delisted/illiquid markets).

---

## 4. Market identity — namespaced coins and asset IDs

- **Canonical market id = the `name` in `meta.universe`**, always `"{dex}:{coin}"` for HIP-3
  (`xyz:TSLA`, `para:ANSEM`, `io:PRL`). Main DEX names have no prefix (`BTC`).
- Always key maps by the **full namespaced string**. `TSLA` and `xyz:TSLA` are different markets
  (and the same ticker can exist on several DEXs — e.g. `xyz:NVDA`, `flx:NVDA`, `cash:NVDA`,
  `km:AAPL`, `io:AAPL`).
- **`index_in_meta`** = position of the coin in `meta.universe` for that DEX (0-based).
- **Asset ID formula (order placement only):**
  `asset = 100000 + perp_dex_index * 10000 + index_in_meta`
  where `perp_dex_index` is the coin's DEX position in the `perpDexs` array (main = 0).
  Verified: `xyz` is `perpDexs[1]` ⇒ `perp_dex_index = 1`; `xyz:NVDA` is `universe[2]` ⇒
  `asset = 100000 + 1*10000 + 2 = 110002`; `xyz:EUR` is `universe[25]` ⇒ `110025`.
- Discovery is a **two-step** process:
  1. `{"type":"perpDexs"}` → namespace list (keep array order ⇒ index).
  2. per DEX: `{"type":"meta","dex":name}` and/or `{"type":"metaAndAssetCtxs","dex":name}`.
  Alternatively `{"type":"allPerpMetas"}` returns `[meta, ctxs]` pairs for **all** DEXs in one call
  (11 pairs = main + 10; ~90 KB) — good for a single-call catalogue refresh.

---

## 5. Candles — `{"type":"candleSnapshot","req":{...}}`

```jsonc
POST /info
{"type":"candleSnapshot","req":{
  "coin":"xyz:NVDA","interval":"1h",
  "startTime": 1795590000000, "endTime": 1795636799999
}}
```
→ array of candle objects (not tuples):
```jsonc
[{"t":1795590000000,"T":1795593599999,"s":"xyz:NVDA","i":"1h",
  "o":"151.54","c":"149.87","h":"151.65","l":"148.0","v":"177442.496","n":10690}, …]
```
`t` open ms, `T` close ms, `s` namespaced coin echo, `i` interval, `o/c/h/l/v` strings, `n` trade count.
Intervals follow Hyperliquid conventions (`1m,3m,5m,15m,30m,1h,2h,4h,8h,12h,1d,3d,1w,1M`).

### 5.1 History limits vs main DEX

- **Per-request cap is 5000 candles — identical to main.** A 1-year 1h request returns exactly
  `5000` rows for `xyz:NVDA` **and** exactly `5000` for `BTC` (both ending 2026-11-25T19:00Z).
- **Earliest available HIP-3 data is the market's listing date (~Nov 2025), not 3 years**:
  `xyz:NVDA` 1d from 3 years back returns 379 daily candles with oldest `2025-11-12`;
  `hyna:BTC` (delisted) oldest `2025-12-03`. Main DEX 1d history goes back much further.
  ⇒ HIP-3 candle history is **not truncated by a different rule**, it is simply younger
  (DEX launch) and shares the 5000-row cap; paginate with `startTime`/`endTime`.
- `{"type":"candle","req":{...}}` is **not valid** → HTTP 422
  `Failed to deserialize the JSON body into the target type`. Use `candleSnapshot` only.

---

## 6. Funding for HIP-3

- **Funding interval is HOURLY (1h) for HIP-3, same as the main DEX.** Verified from
  `fundingHistory` time deltas: every delta = `3,600,000 ms` for both `xyz:NVDA` and `BTC`
  (24 rows/24 h), and for `xyz:EUR` (12 rows/12 h). The `funding` value in `ctx` is that hourly rate.
- **`fundingHistory` accepts namespaced coins:**
  ```jsonc
  POST /info {"type":"fundingHistory","coin":"xyz:NVDA","startTime": <ms>}
  → [{"coin":"xyz:NVDA","fundingRate":"0.00000625","premium":"0.0003202642","time":1795550400018}, …]
  ```
  Same shape as main (`{"coin":"BTC","fundingRate":…}`). This is the HIP-3 funding-history source.
- **Funding configuration is per-deployer** and visible in `perpDexs`:
  `assetToFundingMultiplier` (e.g. `0.5` for most xyz assets), `assetToFundingInterestRate`
  (non-empty only for FX on xyz: `xyz:EUR/GBP/JPY/KRW → "0.0"`; 22 entries on `km`),
  `assetToFundingClamp` (3 entries on `para`, 1 on `mkts`). **Funding behaviour differs per DEX/
  asset; don't assume the main-DEX default multiplier of 1.0.**
- **`predictedFundings` is main-DEX only** (docs: "only supported for the first perp dex"). Do not
  use it for HIP-3.
- `perpAnnotation`/`perpCategories` are unrelated to funding but useful for labelling (see §9).
- Example live per-asset funding: `xyz:NVDA 0.0000068`, `xyz:EUR 0.0`, `xyz:JPY -0.0000092`,
  `xyz:NATGAS -0.0000011`, `para:ANSEM -0.0004850`.

---

## 7. Open interest for HIP-3

- **Current OI:** `ctx.openInterest` from `metaAndAssetCtxs` (string, base units), and the WS
  `activeAssetCtx` channel (§8). Same field/units as main.
- **OI history:** `status/deriv/{sym}/hist` is a *Bitfinex* thing; on Hyperliquid use
  `ctx` snapshots you persist yourself, or `fundingHistory` for funding only. There is no public
  Hyperliquid `oiHistory` info type. (Persist `openInterest` yourself.)
- **OI caps:** `perpDexs[*].assetToStreamingOiCap` per coin **and** `{"type":"perpDexLimits","dex":name}`
  → `{totalOiCap, oiSzCapPerPerp, maxTransferNtl, coinToOiCap:[["xyz:AAOI","25000000.0"],…]}`.
  Live for xyz: `totalOiCap 10000000000.0`, `oiSzCapPerPerp 20000000000.0`,
  `maxTransferNtl 3000000000.0`, `coinToOiCap` 141 entries (`xyz:CL 1000000000.0`, `xyz:AAPL 200000000.0`).
- `{"type":"perpsAtOpenInterestCap","dex":"xyz"}` → `[]` (none at cap at capture time). Use it to
  detect markets that can no longer accept new OI.
- `{"type":"perpDexStatus","dex":"xyz"}` → `{"totalNetDeposit":"1098412058.5851299763"}` (DEX-level
  collateral TVL; useful for a "DEX health" UI).

---

## 8. Live WebSocket — `wss://api.hyperliquid.xyz/ws`

Subscribe with **namespaced coins**; everything else is the existing Hyperliquid WS protocol.

```jsonc
{"method":"subscribe","subscription":{"type":"candle","coin":"xyz:NVDA","interval":"1h"}}
{"method":"subscribe","subscription":{"type":"l2Book","coin":"xyz:NVDA"}}
{"method":"subscribe","subscription":{"type":"trades","coin":"xyz:NVDA"}}
{"method":"subscribe","subscription":{"type":"activeAssetCtx","coin":"xyz:NVDA"}}
{"method":"ping"}
```

Ack: `{"channel":"subscriptionResponse","data":{"method":"subscribe","subscription":{…}}}`

Captured frames (25 s session, 113 messages):

```jsonc
// candle (incremental current bar)
{"channel":"candle","data":{"t":1795633200000,"T":1795636799999,"s":"xyz:NVDA","i":"1h",
 "o":"147.88","c":"147.59","h":"148.62","l":"147.43","v":"24394.178","n":1836}}
// l2Book (full snapshot each push; levels = [bids[], asks[]] of {px,sz,n})
{"channel":"l2Book","data":{"coin":"xyz:NVDA","time":1795634083307,
 "levels":[[{"px":"147.59","sz":"82.5","n":9}, …20],[{"px":"147.6","sz":"54.654","n":2}, …20]]}}
// trades (batch of trade objects)
{"channel":"trades","data":[{"coin":"xyz:NVDA","side":"B","px":"147.49","sz":"6.83",
 "time":1795634069314,"hash":"0x…","tid":228848791196699,"users":["0x…","0x…"]}, …]}
// activeAssetCtx — exactly the REST ctx (funding/OI/markPx live)
{"channel":"activeAssetCtx","data":{"coin":"xyz:NVDA","ctx":{"funding":"0.0000068064",
 "openInterest":"2348140.8659999995","prevDayPx":"152.97","dayNtlVlm":"467834762.786…",
 "premium":"0.0004677015","oraclePx":"147.53","markPx":"147.6","midPx":"147.595",
 "impactPxs":["147.59","147.608"],"dayBaseVlm":"3182413.5659999982"}}}
// pong
{"channel":"pong"}
```

Observed in 25 s: `activeAssetCtx` 50 msgs (both `xyz:NVDA` and `BTC` — this channel is very chatty,
~0.7–1 s cadence), `trades` 28, `candle` 25, `l2Book` 3, `pong` 1.
**Heartbeat is application-level `ping`/`pong`** — there are no server-pushed `hb` frames (unlike
Bitfinex). Send `{"method":"ping"}` periodically (docs recommend ~30 s) and expect
`{"channel":"pong"}`. `activeAssetCtx` works for HIP-3 coins identically to main.

Note: `wss://api.hyperliquid.xyz/ws` **is browser-legal** — Hyperliquid sends
`Access-Control-Allow-Origin: *` and answers `OPTIONS` with `ACAO:* / ACAM:* / ACAH:*`, so the
browser can also POST `/info` directly (proven with the same Chromium probe used for the Bitfinex
CORS test).

---

## 9. Asset-class coverage — which DEXs carry equity / commodity / index / FX

Authoritative classification comes from the API, not guesses:
`{"type":"perpCategories"}` → `[[coin,"category"], …]` and
`{"type":"perpAnnotation","coin":"<namespaced>"}` → `{category, description, displayName, keywords}`.
Categories observed (241 annotated coins): **stocks 162, indices 27, commodities 24, crypto 12,
preipo 6, fx 5 (+1 `km:EUR` cased `FX`), rates 3, stock 1 (casing variant)**.

**Note the casing inconsistency:** `fx` vs `FX`, `stock` vs `stocks` both exist — normalise
case-insensitively.

### 9.1 Category → DEX map (from `perpCategories`)

| Class | DEXs carrying it | Live examples |
|---|---|---|
| **Equities (`stocks`)** | `xyz`, `para`, `io`, `flx`, `km`, `mkts`, `cash` | `xyz:NVDA`, `xyz:TSLA`, `xyz:AAPL` |
| **Commodities** | `xyz`, `flx`, `km`, `vntl` | `xyz:GOLD`, `xyz:CL` (WTI), `xyz:SILVER`, `xyz:NATGAS` |
| **Indices** | `xyz`, `flx`, `km`, `mkts`, `vntl` | `xyz:SP500`, `xyz:XYZ100`, `xyz:KR200`, `xyz:VIX`, `para:BTCD` |
| **FX (`fx`)** | `xyz` (5: DXY, EUR, GBP, JPY, KRW), `km` (EUR) | `xyz:EUR` (EURUSD), `xyz:GBP` (GBPUSD), `xyz:JPY` (USDJPY) |
| **Crypto** | `para`, `io`, `flx` | `para:ANSEM`, `io:PRL`, `para:DRV` |
| **Pre-IPO** | `io`, `vntl`, `xyz` | `io:OAI`, `io:ANTH`, `vntl:SPACEX`, `xyz:OURA` |
| **Rates** | `para` | `para:10Y`, `para:2Y`, `para:30Y` |

### 9.2 ≥8 real example instruments (live ctx at capture time)

`idx` = `index_in_meta`; funding is the hourly rate; OI is in base units.

| # | exact coin id | display name | class | DEX | idx | markPx | funding (1h) | openInterest | maxLev | szDec | isolated |
|---|---|---|---|---|---|---|---|---|---|---|---|
| 1 | `xyz:NVDA` | NVDA | stocks | xyz | 2 | 147.51 | 0.0000064289 | 2,348,481.60 | 10 | 3 | no |
| 2 | `xyz:INTC` | INTC | stocks | xyz | 5 | 53.841 | 0.0000071285 | 1,111,279.54 | 10 | 2 | no |
| 3 | `xyz:TSLA` | TSLA | stocks | xyz | 1 | 381.39 | 0.00000625 | 112,473.51 | 20 | 3 | no |
| 4 | `xyz:CRCL` | CRCL | stocks | xyz | 18 | 47.909 | 0.00000625 | 969,633.57 | 10 | 3 | no |
| 5 | `xyz:AAPL` | AAPL | stocks | xyz | 9 | 354.45 | -0.0000097325 | 344,314.28 | 20 | 3 | no |
| 6 | `xyz:GOLD` | GOLD | commodities | xyz | 3 | 3554.0 | 0.0000293072 | 71,681.53 | 25 | 4 | no |
| 7 | `xyz:BRENTOIL` | BRENTOIL | commodities | xyz | 49 | 90.25 | 0.00000625 | 1,541,436.28 | 20 | 2 | no |
| 8 | `xyz:CL` | WTIOIL | commodities | xyz | 29 | 83.529 | 0.00000625 | 1,585,871.51 | 20 | 3 | no |
| 9 | `xyz:SILVER` | SILVER | commodities | xyz | 26 | 40.671 | 0.0000301023 | 3,416,075.30 | 25 | 2 | no |
| 10 | `xyz:NATGAS` | NATGAS | commodities | xyz | 31 | 3.6766 | -0.00000107 | 4,469,818.00 | 10 | 1 | **yes** (`noCross`) |
| 11 | `xyz:SP500` | S&P500 | indices | xyz | 52 | 7180.2 | 0.00000625 | 56,938.47 | 50 | 3 | no |
| 12 | `xyz:XYZ100` | XYZ100 | indices | xyz | 0 | 25993.0 | 0.0000166063 | 15,637.34 | 30 | 4 | no |
| 13 | `xyz:KR200` | KR200 | indices | xyz | 42 | 727.9 | 0.00000625 | 1,527.21 | 20 | 4 | **yes** (`noCross`) |
| 14 | `xyz:EUR` | EURUSD | fx | xyz | 25 | 1.099 | 0.0 | **34,502,929.60** | 50 | 1 | **yes** (`noCross`) |
| 15 | `xyz:GBP` | GBPUSD | fx | xyz | 75 | 1.3128 | 0.0 | 412,522.00 | 50 | 0 | **yes** (`noCross`) |
| 16 | `xyz:JPY` | USDJPY | fx | xyz | 24 | 159.05 | -0.0000092339 | 185,355.46 | 50 | 2 | **yes** (`noCross`) |
| 17 | `para:ANSEM` | ANSEM | crypto | para | 25 | 0.018988 | -0.0004849669 | 9,486,304.00 | 3 | 0 | **yes** (`noCross`) |
| 18 | `io:PRL` | PRL | crypto | io | 10 | 2.0959 | 0.0004217721 | 5,341,314.20 | 3 | 1 | **yes** (`noCross`) |
| 19 | `io:ANTH` | ANTH | preipo | io | 1 | 1504.7 | -0.000026239 | 41,189.40 | 15 | 3 | no |
| 20 | `xyz:CXMT` | CXMT | stocks | xyz | 101 | 5.0091 | 0.0006826486 | 3,123,030.00 | 10 | 1 | **yes** (`noCross`) |

(All 20 examples incl. oraclePx/premium/dayNtlVlm: `08-instruments.json`.)

Representative `perpAnnotation` payloads:

```jsonc
{"type":"perpAnnotation","coin":"xyz:NVDA"} →
{"category":"stocks","displayName":"NVDA",
 "description":"NVDA references 1 share of NVIDIA Corporation common stock (Nasdaq: NVDA), quoted in USD. …",
 "keywords":["nvidia","semis"]}

{"type":"perpAnnotation","coin":"xyz:EUR"} →
{"category":"fx","displayName":"EURUSD","description":"EURUSD references the EUR/USD spot exchange rate: U.S. dollars per 1 euro. …"}
{"type":"perpAnnotation","coin":"xyz:CL"} →
{"category":"commodities","displayName":"WTIOIL","description":"WTIOIL references the USD price of 1 barrel of WTI Light Sweet Crude Oil. …"}
{"type":"perpAnnotation","coin":"xyz:SP500"} →
{"category":"indices","displayName":"S&P500","description":"S&P500 references the S&P 500 Index …"}
```

**Important:** `displayName` is the *human* name and often differs from the coin suffix
(`xyz:CL` → `WTIOIL`, `xyz:EUR` → `EURUSD`, `xyz:SP500` → `S&P500`). Use `perpAnnotation.displayName`
for UI labels and the namespaced coin as the stable key.

---

## 10. Exact API templates (copy-paste)

All requests are `POST https://api.hyperliquid.xyz/info` with header
`Content-Type: application/json` (CORS-open, `ACAO: *`).

```jsonc
// 1) DISCOVERY — all deployed DEX namespaces (+ deployer metadata, OI caps, funding config)
{"type":"perpDexs"}

// 1b) catalogue in one call (11 [meta,assetCtxs] pairs: main + 10 HIP-3)
{"type":"allPerpMetas"}

// 2) PER-DEX METADATA (main = OMIT dex; "main" is invalid -> HTTP 500 null)
{"type":"meta","dex":"xyz"}

// 3) LIVE STATS/CTX — markPx, oraclePx, funding, openInterest, dayNtlVlm, premium …
{"type":"metaAndAssetCtxs","dex":"xyz"}

// 4) CANDLES (HIP-3: namespaced coin; 5000-candle cap per request)
{"type":"candleSnapshot","req":{"coin":"xyz:NVDA","interval":"1h",
  "startTime":1795590000000,"endTime":1795636799999}}

// 5) CURRENT MID PRICES for a DEX
{"type":"allMids","dex":"xyz"}          // -> {"xyz:AAOI":"37.011","xyz:AAPL":"354.38", ...}

// 6) FUNDING HISTORY (hourly; accepts namespaced coin)
{"type":"fundingHistory","coin":"xyz:NVDA","startTime":1795550400000}

// 7) OI / RISK LIMITS
{"type":"perpDexLimits","dex":"xyz"}          // {totalOiCap, oiSzCapPerPerp, maxTransferNtl, coinToOiCap[]}
{"type":"perpDexStatus","dex":"xyz"}          // {totalNetDeposit}
{"type":"perpsAtOpenInterestCap","dex":"xyz"} // ["coin", ...]

// 8) LABELLING / CLASSIFICATION
{"type":"perpAnnotation","coin":"xyz:NVDA"}   // {category, description, displayName, keywords}
{"type":"perpCategories"}                     // [[coin, category], ...]
{"type":"perpConciseAnnotations"}             // [[coin, {category, keywords?}], ...]
```

Discovery loop (pseudo-code):

```
dexs   = POST {type:"perpDexs"}           // [null, {name,...}, ...]
for (i, d) of dexs:
    if (!d) continue                      // main, queried with dex omitted
    meta  = POST {type:"meta", dex:d.name}
    ctxs  = POST {type:"metaAndAssetCtxs", dex:d.name}
    for (j, u) of meta.universe:
        marketId = u.name                 // already "dex:coin"
        assetId  = 100000 + i*10000 + j   // orders only
        live     = !u.isDelisted
        stats    = ctxs[1][j]             // markPx, funding, openInterest ...
```

---

## 11. Docs

- HIP-3 builder-deployed perps (HIP spec):
  https://hyperliquid.gitbook.io/hyperliquid-docs/hyperliquid-improvement-proposals-hips/hip-3-builder-deployed-perpetuals
- Info endpoint → perpetuals (perpDexs / meta / metaAndAssetCtxs / fundingHistory / perpDexLimits / perpAnnotation):
  https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/info-endpoint/perpetuals
- Asset IDs (`asset = 100000 + perp_dex_index*10000 + index_in_meta`):
  https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/asset-ids
- HIP-3 deployer actions:
  https://hyperliquid.gitbook.io/hyperliquid-docs/for-developers/api/hip-3-deployer-actions-1
- Docs are GitBook: append `.md` to any page for a clean Markdown version, index at
  https://hyperliquid.gitbook.io/hyperliquid-docs/llms.txt

---

## 12. Fixtures index (`tests/fixtures/providers/hyperliquid-hip3/`)

| File | Contents |
|---|---|
| `01-perp-dexs.json` | live `perpDexs` trimmed: 11 entries, 10 namespaces, deployer table, full `xyz` metadata object, asset-id formula |
| `02-meta-xyz.json` | `meta dex:"xyz"` trimmed: universe selection, `onlyIsolated`/`marginMode`/`isDelisted`, field keys, marginTables |
| `03-meta-and-asset-ctxs-xyz.json` | `[meta, ctxs]` alignment sample + ctx key list |
| `04-candle-snapshot.json` | `xyz:NVDA` 1h candles, 1d sample, history depth, main-DEX comparison, invalid `{"type":"candle"}` 422 |
| `05-funding-history.json` | hourly `fundingHistory` for `xyz:NVDA` + `BTC` |
| `06-perp-annotations.json` | `perpAnnotation` samples for NVDA/EUR/GBP/JPY/GOLD/CL/SP500/ANSEM |
| `07-perp-categories.json` | category counts + indices/commodities/fx/preipo/rates lists, casing variants |
| `08-instruments.json` | live per-DEX counts + 20 example instruments with full ctx |
| `09-ws-frames.json` | WS subscribe payloads + `subscriptionResponse`/`candle`/`l2Book`/`trades`/`activeAssetCtx`/`pong` frames |
| `10-limits-status.json` | `perpDexLimits`, `perpDexStatus`, `perpsAtOpenInterestCap`, `allPerpMetas` |

Every fixture carries `_meta` = `{ source, capturedAt (ISO), note: "real captured sample …" }`.

---

## 13. Caveats / gotchas for the provider

1. **`dex:"main"` is invalid** (HTTP 500 `null`). Omit `dex` for main. This is the single most
   likely bug when extending an existing provider.
2. **`perpDexs[0]` is `null`** — don't `.map(d => d.name)` without filtering, and remember the
   array index *is* `perp_dex_index`.
3. **Most deployed DEXs are fully delisted** at capture time (flx, vntl, hyna, km, abcd, cash).
   Filter `isDelisted`; show only 178 live markets, not 337.
4. **Delisted markets still return ctx** but with `funding:"0.0"`, `openInterest:"0.0"`,
   `midPx:null`, `impactPxs:null` — reject them from quoting/UI.
5. **`onlyIsolated` is per-asset**, not top-level (docs examples show it in universe entries too).
   Also `marginMode: "strictIsolated" | "noCross"`.
6. **All numbers are strings.** `null` appears for premium/midPx/impactPxs on illiquid markets.
7. **Same ticker, multiple DEXs** — always key by namespaced coin, never by bare symbol.
8. **HIP-3 history starts ~Nov 2025** and is capped at 5000 candles/request (same cap as main).
9. **`predictedFundings` is main-DEX-only**; use `fundingHistory` (hourly) for HIP-3 funding history.
10. **Docs vs live schema drift:** docs show `lastGrowthModeChangeTime`; live returns
    `lastFeeScaleChangeTime` + `deployerFeeScale`. Read defensively.
11. **WS `activeAssetCtx` is very chatty** (~1 msg/s per subscribed coin, ×2 coins = 50 msgs/25 s).
    For a dashboard with many HIP-3 markets, prefer REST polling of `metaAndAssetCtxs` for cold
    markets and WS only for visible ones.
