# Exchange registry — MIC, country, currency, time zone, sessions, holiday sources

Research date: **2026-11-25**. Compiled for Heartchart's traditional-markets expansion.

## How this table was built (and how far to trust each column)

- **MIC / operating MIC / country / city** — authoritative: ISO 10383 MIC registry CSV,
  <https://www.iso20022.org/sites/default/files/ISO10383_MIC/ISO10383_MIC.csv> (downloaded
  2026-11-25, 2,893 rows; the site also publishes `ISO10383_MIC_Annexes_November2026.pdf`). Only
  `STATUS = ACTIVE` codes are used as primary; expired/segment codes are noted where relevant
  (e.g. `PINX` is **EXPIRED**, gettex uses `MUND`/`MUNC`, Tradegate's operating MIC is `TGAT`).
- **Currency** — the trading currency of the main equity board (ISO 4217), not the currency of
  every segment (e.g. Xetra has non-EUR listings; London has GBX-quoted pence for many lines —
  LSE quotes are in **GBp/pence**, i.e. GBP×0.01, which is a classic 100× bug).
- **IANA time zone** — from the official exchange page or the Twelve Data `/exchanges` catalogue
  (`{"code":"XMUN","timezone":"Europe/Berlin"}`), cross-checked against the exchange's own hours page.
- **Regular session hours** — quoted in **local exchange time**, with the UTC offset in both the
  standard and the daylight-saving period. Sessions marked `(std)` are the conventional,
  widely-documented hours; they were not re-derived from an official page in this pass and must be
  confirmed against the holiday-source link before being treated as authoritative. Sessions marked
  `[V]` were read from an official page during this research.
- **Holiday source** — the official calendar to consult. Where the URL was verified reachable on
  2026-11-25 the reference is prefixed `[ok]`; `[blocked]` means the host returned 403/405/503 to an
  automated HEAD (the page exists but requires a normal browser session); `[root]` means only the
  official site root could be verified in this pass. **Never hard-code holiday dates from this
  document** — fetch the referenced calendar at build/refresh time.
- DST: US, Canada, UK, EU, Australia, New Zealand observe DST; Japan, China, Korea, Taiwan,
  Singapore, India, Saudi Arabia, South Africa, Brazil (since 2019) do not. "UTC offset" below is
  written `standard/DST`.

---

## Master registry

### United States

| Venue | MIC (operating) | Country | Currency | IANA tz | Regular session (local) | UTC offset std/DST | Typical pre/post | Holiday source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| NASDAQ (Global Select/Global/Capital) | `XNAS` (`XNGS`, `XNMS`, `XNCM` segments) | US | USD | America/New_York | 09:30–16:00 | −5/−4 | pre 04:00–09:30, post 16:00–20:00 | [ok] https://www.nasdaqtrader.com/Trader.aspx?id=MarketHours |
| NYSE | `XNYS` | US | USD | America/New_York | 09:30–16:00 | −5/−4 | pre 04:00–09:30, post 16:00–20:00 | [ok] https://www.nyse.com/markets/hours-calendars |
| NYSE Arca | `ARCX` (op. `XNYS`) | US | USD | America/New_York | 09:30–16:00 | −5/−4 | pre 04:00–09:30, post 16:00–20:00 | [ok] https://www.nyse.com/markets/hours-calendars |
| NYSE American | `XASE` (op. `XNYS`) | US | USD | America/New_York | 09:30–16:00 | −5/−4 | pre 04:00–09:30, post 16:00–20:00 | [ok] https://www.nyse.com/markets/hours-calendars |
| Cboe (BZX / C1 / C2 / EDGX equities) | `XCBO` (`BATS` = Cboe BZX) | US | USD | America/New_York | 09:30–16:00 | −5/−4 | pre 04:00–09:30, post 16:00–20:00 | [ok] https://www.cboe.com/about/hours/ |
| Cboe options (C1/C2) | `XCBO` | US | USD | America/New_York | 09:30–16:15 | −5/−4 | GTH/settlement rules per class | [ok] https://www.cboe.com/about/hours/ |
| OTC Markets (OTC Link ATS) | `OTCM` (`OTCQ` OTCQX, `OTCB` OTCQB, `PSGM` Grey, `EXPM` Expert — note `PINX` is **EXPIRED**) | US | USD | America/New_York | 09:30–16:00 (std) | −5/−4 | extended quoting 04:00–20:00 (venue-defined) | [ok] https://www.otcmarkets.com/ |

Notes: US extended-hours sessions are venue/broker-dependent; only 09:30–16:00 is the "official"
session for OHLCV and for daily bar boundaries. `PINX` (OTC Pink) has been superseded — use `OTCM`
with the segment MICs `OTCQ`/`OTCB`/`PSGM`.

### Germany (gettex and the regional exchanges are *not* interchangeable — see `gettex.md`)

| Venue | MIC (operating) | Country | Currency | IANA tz | Regular session (local) | UTC offset std/DST | Typical pre/post | Holiday source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| gettex – Regulated Market | `MUNC` (op. `XMUN`) | DE | EUR | Europe/Berlin | 07:30–23:00 | +1/+2 | no separate pre/post; certificates 08:00–22:00 | [ok] https://www.gettex.de/en/trading/trading-calendar/ |
| gettex – Regulated Unofficial Market (Freiverkehr) | `MUND` (op. `XMUN`) | DE | EUR | Europe/Berlin | 07:30–23:00 | +1/+2 | certificates 08:00–22:00 | [ok] https://www.gettex.de/en/trading/trading-calendar/ |
| Börse München (floor) | `XMUN` (`MUNA` Reg. Markt, `MUNB` Freiverkehr) | DE | EUR | Europe/Berlin | 08:00–22:00 [V] | +1/+2 | — | [ok] https://www.boerse-muenchen.de/handelskalender/ |
| Xetra | `XETR` (`XETA` Reg. Markt, `XETB` Freiverkehr, `XETS` Scale, plus off-book `XETU`/`XETV`/`XETW`) | DE | EUR | Europe/Berlin | 09:00–17:30 continuous; pre-trading 08:00–09:00, post 17:30–20:00 (std) | +1/+2 | as stated | [ok] https://www.xetra.com/xetra-en/trading/trading-calendar-and-trading-hours |
| Börse Frankfurt (floor) | `XFRA` (`FRAA` Reg. Markt, `FRAB` Freiverkehr) | DE | EUR | Europe/Berlin | 09:00–17:30 (std) | +1/+2 | — | [ok] https://www.boerse-frankfurt.de/en/trading-calendar |
| Tradegate (legally "Tradegate Berlin Stock Exchange") | `TGAT` (segments `XGAT` Freiverkehr, `XGRM` Reg. Markt) | DE | EUR | Europe/Berlin | 08:00–22:00 (std) | +1/+2 | — | [root] https://www.tradegate.de/ |
| Börse Stuttgart | `XSTU` | DE | EUR | Europe/Berlin | 08:00–22:00 (std) | +1/+2 | — | [blocked] https://www.boerse-stuttgart.de/ |
| Börse Berlin | `XBER` | DE | EUR | Europe/Berlin | 08:00–22:00 (std) | +1/+2 | — | [blocked] https://www.boerse-berlin.de/ |
| Börse Hamburg (BÖAG) | `XHAM` | DE | EUR | Europe/Berlin | 08:00–20:00 (std) | +1/+2 | bonds 08:00–17:30 → 22:00 from 2026-10-01 [V] | [ok] https://www.boersenag.de/ |
| Börse Hannover (BÖAG) | `XHAN` | DE | EUR | Europe/Berlin | 08:00–20:00 (std) | +1/+2 | bonds 08:00–17:30 → 22:00 from 2026-10-01 [V] | [ok] https://www.boersenag.de/ |
| Börse Düsseldorf | `XDUS` | DE | EUR | Europe/Berlin | 08:00–20:00 (std) | +1/+2 | — | [blocked] https://www.boerse-duesseldorf.de/ |

Notes: German regional venues all share the same non-trading days (24.12, 25.12, 31.12, Easter
cluster, 01.01, plus the annual "Jahresschlussbörse" announcement). gettex publishes the shared
gettex/Börse München PDF calendar
(<https://www.gettex.de/fileadmin/pdfs_auf_contentseiten/Trading_calendar_2027_gettex_boerse_muenchen.pdf>).
Tradegate is MIC `TGAT` with **Berlin** as its ISO city — do not infer "Frankfurt" from the brand.

### United Kingdom, Ireland, Switzerland, Nordics

| Venue | MIC (operating) | Country | Currency | IANA tz | Regular session (local) | UTC offset std/DST | Typical pre/post | Holiday source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| London Stock Exchange | `XLON` | GB | GBP (many lines quoted in **GBp/pence**) | Europe/London | 08:00–16:30 continuous; opening auction 07:50–08:00, closing auction 16:30–16:35 (std) | +0/+1 | post 16:35–17:00 | [root] https://www.londonstockexchange.com/ |
| SIX Swiss Exchange | `XSWX` | CH | CHF | Europe/Zurich | 09:00–17:20 continuous; closing auction 17:20–17:30 (std) | +1/+2 | pre-opening from 07:15 | [root] https://www.six-group.com/ |
| Nasdaq Stockholm | `XSTO` | SE | SEK | Europe/Stockholm | 09:00–17:30 (std) | +1/+2 | — | [ok] https://www.nasdaqomxnordic.com/about_us/trading_hours |
| Nasdaq Copenhagen | `XCSE` | DK | DKK | Europe/Copenhagen | 09:00–17:00 (std) | +1/+2 | — | [ok] https://www.nasdaqomxnordic.com/about_us/trading_hours |
| Nasdaq Helsinki | `XHEL` | FI | EUR | Europe/Helsinki | 10:00–18:30 (std) | +2/+3 | — | [ok] https://www.nasdaqomxnordic.com/about_us/trading_hours |
| Euronext Oslo | `XOSL` | NO | NOK | Europe/Oslo | 09:00–16:30 (std) | +1/+2 | — | [ok] https://www.euronext.com/en/trade/trading-hours-holidays |

### Euronext continental cash markets

All Euronext cash markets share one clock: continuous 09:00–17:30 CET, opening auction at 09:00,
closing auction 17:30–17:35, pre-opening from 07:15, post-trading after the close (std). Holiday
calendar (single page for all markets): [ok] <https://www.euronext.com/en/trade/trading-hours-holidays>.

| Venue | MIC | Country | Currency | IANA tz | Session (local) | UTC offset std/DST |
| --- | --- | --- | --- | --- | --- | --- |
| Euronext Paris | `XPAR` | FR | EUR | Europe/Paris | 09:00–17:30 | +1/+2 |
| Euronext Amsterdam | `XAMS` | NL | EUR | Europe/Amsterdam | 09:00–17:30 | +1/+2 |
| Euronext Brussels | `XBRU` | BE | EUR | Europe/Brussels | 09:00–17:30 | +1/+2 |
| Euronext Lisbon | `XLIS` | PT | EUR | Europe/Lisbon | 08:00–16:30 **local Lisbon** (= 09:00–17:30 CET) | +0/+1 |
| Euronext Milan | `XMIL` | IT | EUR | Europe/Rome | 09:00–17:30 | +1/+2 |
| Euronext Oslo | `XOSL` | NO | NOK | Europe/Oslo | 09:00–16:30 | +1/+2 |

**Lisbon trap**: Portugal is on `Europe/Lisbon` (UTC+0/+1), one hour behind CET. The Euronext clock
is CET, so Lisbon's local hours are 08:00–16:30 local while Paris is 09:00–17:30 local. Store the
IANA zone, never a fixed offset.

### Rest of Europe

| Venue | MIC (operating) | Country | Currency | IANA tz | Regular session (local) | UTC offset std/DST | Typical pre/post | Holiday source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Wiener Börse | `XWBO` | AT | EUR | Europe/Vienna | 09:00–17:35 (continuous 09:00–17:30 + closing auction) (std) | +1/+2 | pre-trading from 08:00 | [ok] https://www.wienerborse.at/handel/handelsinformationen/handelszeiten/ |
| Bolsa de Madrid (BME) | `XMAD` (op. `BMEX`) | ES | EUR | Europe/Madrid | 09:00–17:30 (std) | +1/+2 | — | [blocked] https://www.bolsasymercados.es/ |
| Warsaw Stock Exchange (GPW) | `XWAR` | PL | PLN | Europe/Warsaw | 09:00–17:05 (continuous 09:00–17:00 + closing auction) (std) | +1/+2 | pre-opening 08:00 | [blocked] https://www.gpw.pl/ |

### Asia–Pacific

| Venue | MIC (operating) | Country | Currency | IANA tz | Regular session (local) | UTC offset std/DST | Typical pre/post | Holiday source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Tokyo Stock Exchange (JPX) | `XJPX` | JP | JPY | Asia/Tokyo | 09:00–11:30, 12:30–15:30 (std; close extended to 15:30) | +9 | — | [ok] https://www.jpx.co.jp/english/corporate/about-jpx/calendar/ |
| Hong Kong Stock Exchange | `XHKG` | HK | HKD | Asia/Hong_Kong | 09:30–12:00, 13:00–16:00 + closing auction 16:00–16:10 (std) | +8 | — | [blocked] https://www.hkex.com.hk/ |
| Shanghai Stock Exchange | `XSHG` | CN | CNY | Asia/Shanghai | 09:30–11:30, 13:00–15:00 (std) | +8 | — | [ok] https://www.sse.com.cn/ |
| Shenzhen Stock Exchange | `XSHE` | CN | CNY | Asia/Shanghai | 09:30–11:30, 13:00–15:00 (std) | +8 | — | [ok] https://www.szse.cn/ |
| Korea Exchange (KOSPI) | `XKRX` | KR | KRW | Asia/Seoul | 09:00–15:30 (std) | +9 | — | [ok] https://global.krx.co.kr/ |
| Korea Exchange (KOSDAQ) | `XKOS` (op. `XKRX`) | KR | KRW | Asia/Seoul | 09:00–15:30 (std) | +9 | — | [ok] https://global.krx.co.kr/ |
| Taiwan Stock Exchange | `XTAI` | TW | TWD | Asia/Taipei | 09:00–13:30 (std) | +8 | — | [ok] https://www.twse.com.tw/en/trading/holidaySchedule |
| Taipei Exchange (TPEx) | `ROCO` | TW | TWD | Asia/Taipei | 09:00–13:30 (std) | +8 | — | [ok] https://www.twse.com.tw/en/trading/holidaySchedule (TWSE calendar is the market-wide reference; verify TPEx separately) |
| Singapore Exchange | `XSES` | SG | SGD | Asia/Singapore | 09:00–12:00, 13:00–17:00 + closing auction 17:00–17:06 (std) | +8 | — | [blocked] https://www.sgx.com/ |
| National Stock Exchange of India | `XNSE` | IN | INR | Asia/Kolkata | 09:15–15:30 (std) | +5:30 (no DST) | — | [blocked] https://www.nseindia.com/ |
| BSE Ltd (India) | `XBOM` | IN | INR | Asia/Kolkata | 09:15–15:30 (std) | +5:30 (no DST) | — | [ok] https://www.bseindia.com/ |
| Australian Securities Exchange | `XASX` | AU | AUD | Australia/Sydney | 10:00–16:00 continuous + closing auction 16:00–16:10 (std) | +10/+11 | pre-open 07:00–10:00 (auction phases) | [ok] https://www.asx.com.au/about/trading-hours.htm |
| NZX | `XNZE` | NZ | NZD | Pacific/Auckland | 10:00–16:45 continuous (std) | +12/+13 | enquiry state 17:30–08:30 | [ok] https://www.nzx.com/learning/issuer-participant-resources/nzx-trading/anatomy-of-a-trading-day |

### Americas (non-US), Africa, Middle East

| Venue | MIC (operating) | Country | Currency | IANA tz | Regular session (local) | UTC offset std/DST | Typical pre/post | Holiday source |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Toronto Stock Exchange | `XTSE` | CA | CAD | America/Toronto | 09:30–16:00 (std) | −5/−4 | early close 13:00 on half-days | [ok] https://www.tsx.com/trading/calendars-and-trading-hours/calendar |
| TSX Venture Exchange | `XTSX` | CA | CAD | America/Toronto | 09:30–16:00 (std) | −5/−4 | early close 13:00 on half-days | [ok] https://www.tsx.com/trading/calendars-and-trading-hours/calendar |
| B3 (Brasil, Bolsa, Balcão) | `BVMF` | BR | BRL | America/Sao_Paulo | 10:00–17:00 (std) | −3 (no DST) | after-market 17:00–18:00 | [ok] https://www.b3.com.br/en_us/ |
| Johannesburg Stock Exchange | `XJSE` | ZA | ZAR | Africa/Johannesburg | 09:00–17:00 (std) | +2 (no DST) | — | [blocked] https://www.jse.co.za/ |
| Saudi Exchange (Tadawul) | `XSAU` | SA | SAR | Asia/Riyadh | 10:00–15:00, Sunday–Thursday (std) | +3 (no DST) | — | [blocked] https://www.saudiexchange.sa/ |

**Saudi weekday trap**: the Saudi Exchange trades **Sun–Thu**, not Mon–Fri. Any generic
"weekdays" filter will be wrong for `XSAU`. Confirm in the official calendar before enabling.

---

## Cross-cutting rules the implementation must respect

1. **Trade in UTC internally, render in the venue's IANA zone.** The registry gives the IANA zone;
   never store a fixed UTC offset. Lisbon (`Europe/Lisbon`) vs Paris (`Europe/Paris`) is the classic
   one-hour mismatch; Europe/Berlin vs UTC is the gettex delayed-file trap (timestamps are UTC,
   CET−1 in winter, CEST−2 in summer — see `gettex.md`).
2. **Half-days are real.** US markets close at 13:00 ET the day after Thanksgiving and on Christmas
   Eve/New Year's Eve in some years; TSX closes 13:00; Euronext has "Half Day Trading" rows; German
   venues add a "Jahresschlussbörse". A session-hours engine that only knows the regular session
   will mis-place daily bars on those dates. Use the referenced official calendar, and keep a
   per-year override table.
3. **"Extended hours" are not one market.** Pre/post sessions are broker- and venue-specific, are
   thin, and their prints must be kept out of the regular-session OHLCV or explicitly flagged.
4. **Same MIC family, different venue.** `MUNC/MUND` (gettex) vs `MUNA/MUNB` (Börse München) vs
   `XMUN` (floor); `XETR` vs `XFRA` both in Frankfurt; `TGAT` branded Tradegate but located in
   Berlin per ISO. Store the segment MIC alongside the operating MIC.
5. **Currency ≠ quote unit.** LSE pence (GBp), and some venues quote in minor units or per-lot
   prices. Normalise to major units only at display time, keeping the raw quote unit.
6. **Holiday calendar refresh is a build step, not a constant.** The `[ok]`/`[blocked]`/`[root]`
   markers say where to look; none of these pages should be fetched from the browser at runtime
   (most block cross-origin requests), so bake a yearly calendar from them under review.

---

## Holiday-source index (same references, one line each)

| Ref | Source | Status on 2026-11-25 |
| --- | --- | --- |
| US-NYSE | https://www.nyse.com/markets/hours-calendars | 200 |
| US-NASDAQ | https://www.nasdaqtrader.com/Trader.aspx?id=MarketHours | 200 |
| US-CBOE | https://www.cboe.com/about/hours/ | 200 |
| US-OTC | https://www.otcmarkets.com/ | 200 |
| DE-GETTEX | https://www.gettex.de/en/trading/trading-calendar/ | 200 (content read: 2026/2027 non-trading days) |
| DE-MUENCHEN | https://www.boerse-muenchen.de/handelskalender/ | 200 (content read: hours + calendar) |
| DE-XETRA | https://www.xetra.com/xetra-en/trading/trading-calendar-and-trading-hours | 200 |
| DE-FRANKFURT | https://www.boerse-frankfurt.de/en/trading-calendar | 308 (redirect, exists) |
| DE-BOERSE-AG (Hamburg/Hannover) | https://www.boersenag.de/ | 200 (bond-hours change read) |
| DE-STUTTGART | https://www.boerse-stuttgart.de/ | 403 to HEAD (exists, browser-only) |
| DE-BERLIN | https://www.boerse-berlin.de/ | 405 to HEAD (exists, browser-only) |
| DE-DUESSELDORF | https://www.boerse-duesseldorf.de/ | connection blocked from this network |
| DE-TRADEGATE | https://www.tradegate.de/ | root not verified; handelszeiten.php returned a 16-byte body |
| UK-LSE | https://www.londonstockexchange.com/ | 200 (root only; deep trading-hours links tested → 404) |
| EU-EURONEXT | https://www.euronext.com/en/trade/trading-hours-holidays | 200 |
| CH-SIX | https://www.six-group.com/ | root only; two deeper trading-hours URLs tested → 404 |
| NORDIC-NASDAQ | https://www.nasdaqomxnordic.com/about_us/trading_hours | 200 |
| AT-VIENNA | https://www.wienerborse.at/handel/handelsinformationen/handelszeiten/ | 200 |
| ES-BME | https://www.bolsasymercados.es/ | 405 to HEAD (exists) |
| PL-GPW | https://www.gpw.pl/ | connection failure from this network |
| JP-JPX | https://www.jpx.co.jp/english/corporate/about-jpx/calendar/ | 200 |
| HK-HKEX | https://www.hkex.com.hk/ | 503 to HEAD (rate-limited; page exists) |
| CN-SSE | https://www.sse.com.cn/ | 200 |
| CN-SZSE | https://www.szse.cn/ | 200 |
| KR-KRX | https://global.krx.co.kr/ | 200 |
| TW-TWSE | https://www.twse.com.tw/en/trading/holidaySchedule | 200 |
| SG-SGX | https://www.sgx.com/ | 403 to HEAD (exists) |
| IN-NSE | https://www.nseindia.com/ | 403 to HEAD (exists) |
| IN-BSE | https://www.bseindia.com/ | 200 |
| CA-TSX | https://www.tsx.com/trading/calendars-and-trading-hours/calendar | 200 |
| AU-ASX | https://www.asx.com.au/about/trading-hours.htm | 200 |
| NZ-NZX | https://www.nzx.com/learning/issuer-participant-resources/nzx-trading/anatomy-of-a-trading-day | 200 |
| BR-B3 | https://www.b3.com.br/en_us/ | 200 |
| ZA-JSE | https://www.jse.co.za/ | 403 to HEAD (exists) |
| SA-TADAWUL | https://www.saudiexchange.sa/ | 403 to HEAD (exists) |
| Fallback (multi-market, used/linked by gettex) | https://www.finanzen.net/feiertage/ | 403 to HEAD (exists) |

Where a deep link 404'd, the table deliberately falls back to the operator's root rather than
inventing a path: open the root, use the site's "trading hours"/"holidays" navigation, and record the
final URL here when found. This is a known open task, not an oversight.
