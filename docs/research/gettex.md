# gettex / Bayerische Börse AG — data availability, licensing, and the Munich labelling rule

Research date: **2026-11-25**. All quotes below are from official gettex / Börse München pages
fetched on that date; the two hosts were also probed live (file downloads, CORS headers, CSV schema).

> **Not legal advice.** This is an engineering research note. The German versions of the exchange
> rules are the binding ones — the gettex regulations page says so explicitly: _"These translated
> documents are provided for your convenience. Only the German versions are binding."_
> (<https://www.gettex.de/en/trading/regulations/>)

---

## 1. Who is who (this is the part that gets mislabelled)

Bayerische Börse AG ("BBAG") operates **two distinct market segments** that are often collapsed into
one brand by third-party sites. The ISO 10383 MIC registry (downloaded from
<https://www.iso20022.org/sites/default/files/ISO10383_MIC/ISO10383_MIC.csv> on 2026-11-25)
settles it:

| MIC | Operating MIC | Official ISO name | Country | City | Status |
| --- | --- | --- | --- | --- | --- |
| `XMUN` | `XMUN` | BOERSE MUENCHEN | DE | MUENCHEN | ACTIVE |
| `MUNA` | `XMUN` | BOERSE MUENCHEN - REGULIERTER MARKT | DE | MUENCHEN | ACTIVE |
| `MUNB` | `XMUN` | BOERSE MUENCHEN - FREIVERKEHR | DE | MUENCHEN | ACTIVE |
| `MUNC` | `XMUN` | BOERSE MUENCHEN - GETTEX - REGULIERTER MARKT | DE | MUENCHEN | ACTIVE |
| `MUND` | `XMUN` | BOERSE MUENCHEN - GETTEX - FREIVERKEHR | DE | MUENCHEN | ACTIVE |

Read that table carefully:

- **gettex = MUNC (Regulated Market / Regulierter Markt) + MUND (Regulated Unofficial Market /
  Freiverkehr).**
- **Börse München floor = XMUN, with segment MICs MUNA (Regulated Market) and MUNB (Freiverkehr).**
- Both share the operating MIC `XMUN`, but they are **different trading venues with different rule
  books, different hours and — critically for us — different delayed-data file services and
  different real-time licensing paths.**

### Labelling rules that must not be broken

1. A print from `MUNC`/`MUND` is a **gettex** print. Label it `gettex` (optionally
   "gettex – Regulierter Markt" for MUNC / "gettex – Freiverkehr" for MUND). Do **not** label it
   "Börse München" or "Munich Stock Exchange".
2. A print from `MUNA`/`MUNB`/`XMUN` is a **Börse München** print, not gettex.
3. The two file services are separate and their files are **not interchangeable**: the gettex files
   are published under `.../MUNC-MUND/...` and contain only MUNC/MUND rows; the Börse München files
   are published under `.../MUNA-MUNB/...` and contain only MUNA/MUNB rows.
4. Never merge them into one "Munich" series, and never re-label a Xetra/Frankfurt/Tradegate price
   as a Munich or gettex price just because the instrument is also listed in Munich.
5. The holiday calendar is shared: gettex publishes one calendar titled
   "Trading calendar 2027 gettex / Börse München"
   (`https://www.gettex.de/fileadmin/pdfs_auf_contentseiten/Trading_calendar_2027_gettex_boerse_muenchen.pdf`,
   linked from <https://www.gettex.de/en/trading/trading-calendar/>). Even though the calendar is
   shared, the venue label on each print must still follow rules 1–2.

---

## 2. Is there an official public API?

**No.** No official gettex or Börse München REST/WebSocket/FIX API is published for public use. The
official digital data channels are:

| Channel | What it is | Public? |
| --- | --- | --- |
| **MiFID II delayed data file service** | 15-minute-delayed pre-trade and post-trade CSV files, refreshed every 15 minutes, 24 h retention | Free download, but **private use only** (see §3) |
| **Realtime price data (KDV)** | Bilateral "Kursdatenvermarktungsvertrag" between BBAG and a vendor/redistributor | Contract required |
| **Partner vendors** | Existing commercial redistributors carrying gettex realtime | Consumer pays the vendor |
| **Website (gettex.de / boerse-muenchen.de)** | Human-facing price pages, instrument search | Website only — scraping it is not a documented API and not licensed as one |

The official pages that state this:

- <https://www.gettex.de/en/trading/delayed-data/> (delayed files + KDV paragraph)
- <https://www.gettex.de/en/trading/delayed-data/pretrade-data/> and `/posttrade-data/` (file lists)
- <https://www.gettex.de/handel/delayed-data/> (German original, binding)
- <https://www.boerse-muenchen.de/handel-support/kursdaten-delayed-data/> (Börse München's own
  delayed files + the statement that price marketing moved to Deutsche Börse AG)
- <https://www.gettex.de/en/about-gettex/faqs/> (hours, vendor list, market maker)
- <https://www.gettex.de/en/trading/regulations/> (rule books, "only German binding")

---

## 3. MiFID II delayed data — exact terms

### 3.1 What the official page says (English, verbatim highlights)

From <https://www.gettex.de/en/trading/delayed-data/>:

> Bayerische Börse AG ("BBAG") provides vendors with gettex price data (pre- and post-trade data) in
> real time and free of charge—without any direct fees from the gettex Exchange—based on a bilateral
> price data distribution agreement ("Realtime Price Data").

> Due to regulatory requirements, trading venues in the European Union are obliged to provide
> delayed pre- and post-trade data free of charge. BBAG makes this data available 15 minutes after
> its initial publication ("Delayed Data") in accordance with Art. 13 of Regulation (EU) No.
> 600/2014 and all relevant Commission Delegated Regulations (EU) as well as the guidelines of the
> European Securities and Markets Authority ("ESMA") on market data obligations under MiFID
> II/MiFIR. For gettex, this data is provided at the links below as a file service for download for
> the Regulated Market (MUNC) and the Regulated Unofficial Market (MUND). The data is provided free
> of charge with a maximum delay of 15 minutes and remains available for at least 24 hours. **The
> time stamps are displayed in UTC (Universal Time Coordinated).** The files contain the data for the
> respective MIC of the last 24 hours.

**Rights of use (verbatim, and this is the blocker):**

> The use of the delayed data published by BBAG via this website is only permitted to a person
> ("user") if the following criteria are met:
>
> - The User is a natural person and uses the delayed data exclusively for his/her private purposes.
> - The User may not disclose the delayed data to third parties.
> - The User may not use the delayed data for the commercial benefit of third parties.

> By downloading the file, the user confirms the conditions set out in this disclaimer.

The German original (binding) adds the timezone worked example:
_"Die Anzeige der Zeitstempel erfolgt in UTC, also eine Stunde (Winterzeit) bzw. zwei Stunden
(Sommerzeit) vor der deutschen Zeit."_ — i.e. file timestamps are UTC, which is CET−1 in winter and
CEST−2 in summer. Any conversion to Europe/Berlin must be explicit.

### 3.2 File service mechanics (observed live, 2026-11-25)

- Host: `https://erdk.bayerische-boerse.de:8000` (nginx/1.26.3, HSTS enabled, **non-standard port
  8000**, `Content-Type: application/octet-stream`).
- gettex path pattern:
  - pre-trade: `https://erdk.bayerische-boerse.de:8000/delayed-data/MUNC-MUND/pretrade/pretrade.YYYYMMDD.HH.MM.<munc|mund>.csv.gz`
  - post-trade: `https://erdk.bayerische-boerse.de:8000/delayed-data/MUNC-MUND/posttrade/posttrade.YYYYMMDD.HH.MM.<munc|mund>.csv.gz`
- Börse München (floor) path pattern (different MIC pair, different pages):
  - `https://erdk.bayerische-boerse.de:8000/delayed-data/MUNA-MUNB/posttrade/posttrade.YYYYMMDD.HH.MM.<muna|munb>.csv.gz`
- Cadence: a new pair of files every 15 minutes; the listing page carried **136 `.csv.gz` links**
  for the trailing 24 h window.
- Size observed: one pre-trade MUNC file = 18,353 bytes gzipped / 1,129 CSV rows; one post-trade MUNC
  file = 69 rows.
- Headers observed on `HEAD` (with `Origin` sent): `HTTP/1.1 200`, `Server: nginx/1.26.3`,
  `Content-Type: application/octet-stream`, `Content-Length`, `Last-Modified`, `ETag`,
  `Accept-Ranges: bytes`, `Strict-Transport-Security`. **No `Access-Control-Allow-Origin` of any
  kind.**
- Because the host sends no CORS header, a browser `fetch()` of these files is blocked. They are
  only reachable from a server/CLI/first-party desktop context.
- No instrument metadata is included in the files — only the ISIN. There is **no name, no WKN, no
  symbol, no currency-per-instrument lookup** in the payload. Any UI needs a separate ISIN→identity
  mapping (e.g. from a licensed reference-data provider) to be useful.

### 3.3 CSV schema (observed, headerless)

Pre-trade (`pretrade.*.munc.csv.gz`), first bytes of the file:

```
DE0008404005,19:00:01.147201,EUR,457.3,100,457.9,100
LI0013873901,19:00:01.250084,EUR,5131.02,10,5207.98,10
```

Column order (deduced from the payload, no header row present):
`ISIN, time(UTC HH:MM:SS.ffffff), currency, bid_price, bid_size, ask_price, ask_size`.

Post-trade (`posttrade.*.munc.csv.gz`):

```
DE0007030009,19:00:27.921873,EUR,741.8,10
DE0007030009,19:01:43.206521,EUR,742.3,1
```

Column order: `ISIN, time(UTC), currency, price, volume`. Only the time of day is present; the
session date comes from the filename.

Instrument universe (gettex, September 2026 figures from the FAQ,
<https://www.gettex.de/en/about-gettex/faqs/>): >1,000,000 instruments — 8,700 shares (incl. 8,000
international), 16,700 bonds, 8,500 funds, 3,800 ETPs incl. crypto, plus ~970,000 certificates
(BNP Paribas, Goldman Sachs, UniCredit onemarkets, HSBC).

---

## 4. Realtime data — the "KDV" route

Verbatim from the same page:

> Bayerische Börse AG ("BBAG") provides vendors with gettex price data (pre- and post-trade data) in
> real time and **free of charge—without any direct fees from the gettex Exchange**—based on a
> bilateral price data distribution agreement ("Realtime Price Data").

> Alternatively, in collaboration with selected data service providers, we offer the option to
> conveniently access gettex price data through existing services for an attractive service fee.
> Within this framework, private individuals can also access the price data.

Interpretation: there are no licence *fees* charged by gettex for realtime redistribution, but there
**is** a contract (KDV) that must be signed, and a vendor must implement MiFID II market-data
obligations (attribution, data-quality, audit). "Free" describes the fee schedule, not the paperwork.

The official contact for this is **`marketdata@gettex.de`** (the address is Cloudflare-obfuscated in
the page source as `…/cdn-cgi/l/email-protection#…`; decoded from both the EN and DE pages, both yield
`marketdata@gettex.de`). The page says: _"Gerne unterstützen wir dich dabei, die passende Lösung zu
identifizieren. Bei Interesse freuen wir uns über deine Nachricht an: marketdata@gettex.de."_

If you do **not** want a KDV, the only legitimate way to get realtime gettex prices is to consume one
of the licensed partner vendors. The FAQ (<https://www.gettex.de/en/about-gettex/faqs/>, section
"Where can I find realtime gettex prices free of charge?") lists, verbatim:

- Public-finance/portal sites: ariva.de, baha.com, bavest.co, boerse-express.com, divizend.com,
  finanzen.at, finanzen.net, finanzfluss.de, finanztreff.de, justETF.com, onvista.de, parqet.com,
  stock3.com, traderfox.de, tradingview.com, wallstreet-online.de
- **Vendors:** baha.com (WebStation), bloomberg.com, factset.com, infrontfinance.com, refinitiv.com,
  six-group.com, tick-ts.de
- **Service provider for fintechs and market participants:** qbees.de

Those are the _legitimate_ paths for a third party that does not want its own KDV. Note that none of
them is a public API for us; using one of those websites programmatically would be scraping.

### Börse München (XMUN floor) realtime — different path

From <https://www.boerse-muenchen.de/handel-support/kursdaten-delayed-data/> (German, official):

> Die Kursvermarktung der Börse München ist auf die Deutsche Börse AG übertragen worden. Kursdaten
> (Vor- und Nachhandelsdaten) können realtime im Rahmen des sog. Regionalbörsenpaketes über die
> Deutsche Börse AG bezogen werden.
> Weitere Informationen zur allgemeinen Kursvermarktung durch die Deutsche Börse AG (Market Data +
> Services) finden Sie hier.

So: **Börse München floor realtime is licensed through Deutsche Börse AG's "Regionalbörsenpaket"**,
not through gettex's KDV. The page also states that the RCB ("reasonable commercial basis")
publication is available there (MiFID II Art. 13 / RCB transparency). If a future task needs XMUN
floor data, the counterparty is Deutsche Börse Market Data + Services, not BBAG gettex.

---

## 5. Exact steps to obtain a data distribution agreement

Two different agreements, depending on which market segment you need. Both start from the official
pages; the concrete sequence below is the one the official text describes plus the standard MiFID II
market-data onboarding, and each step is marked with its source of truth.

**A. gettex realtime redistribution (KDV with BBAG)**

1. Write to **marketdata@gettex.de** describing: the data (pre-trade and/or post-trade; realtime or
   delayed), the venue (MUNC Regulated Market and/or MUND Freiverkehr), whether it is display,
   non-display, derived data, or redistribution, the audience (public site, registered users,
   paying customers, internal), and the delivery format. Source: the delayed-data page invites
   exactly this contact for a "passende Lösung".
2. BBAG sends the bilateral **Kursdatenvermarktungsvertrag (KDV)**. Expect scope: data set(s), MIC(s),
   latency (realtime/delayed), usage class (display/non-display/derived/redistribution), fees (the
   page states no direct gettex fees for realtime, but the contract governs), attribution and
   branding, confidentiality, term/termination, audit.
3. Sign the KDV. Only after signature is realtime gettex data licensed to you; the delayed files stay
   under the private-use-only terms regardless (§3).
4. Implement MiFID II/ESMA market-data obligations: correct venue attribution (gettex / MIC),
   timestamp discipline (UTC in, convert explicitly), no misleading real-time labelling of delayed
   data, and record-keeping/audit cooperation.
5. If you want a shortcut, contract a listed vendor (§4) instead of signing a KDV yourself.

**B. Börse München (XMUN) floor realtime**

1. Contact **Deutsche Börse AG, Market Data + Services** (per the Börse München Kursdaten page above)
   and ask for the **Regionalbörsenpaket** covering Börse München.
2. Sign the Deutsche Börse market-data agreement; the MiFID II obligations are analogous.
3. Do not label this data as gettex.

**C. Delayed data for a private individual (no agreement)**

1. No contract is needed **only** if the user is a natural person, uses the files exclusively for
   private purposes, does not disclose them to third parties, and does not use them for the
   commercial benefit of third parties (§3.1).
2. Downloading a file is itself the act of accepting the disclaimer ("By downloading the file, the
   user confirms the conditions set out in this disclaimer").
3. This is precisely the case a **public deployment is not**: served traffic is disclosure to third
   parties.

---

## 6. What must remain disabled for public deployment

Concrete, enforceable rules for the Heartchart codebase and its deployments:

1. **No ingestion of gettex/Börse München delayed files in any publicly reachable build** —
   `delayed-data/MUNC-MUND/*`, `delayed-data/MUNA-MUNB/*` on `erdk.bayerische-boerse.de:8000`. The
   licence allows one natural person's private use; serving it to visitors breaches the "may not
   disclose the delayed data to third parties" clause. This is a licence gate, not a "we'll add CORS
   later" gate.
2. **No committed copies of the files or their rows.** Do not add the actual CSV/GZ payloads to
   `tests/fixtures/`. Documenting the schema (as §3.3 does) is fine; redistributing captures is not.
3. **No "gettex" or "Börse München" live-price provider adapter** in the shipped provider registry
   until a signed KDV (gettex) or DBAG agreement (XMUN) exists. Keep it as a disabled, feature-flagged
   adapter with a comment pointing at this document.
4. **No realtime gettex quotes via partner-vendor websites** (ariva, onvista, tradingview, …) —
   fetching those pages is scraping, not an API, and is outside both their terms and gettex's.
5. **No default-on venue preset that says "Munich"** while sourcing Xetra/Frankfurt/Tradegate
   prices. If a Munich instrument is shown but the price comes from Xetra, say Xetra.
6. **Label the delay honestly** where gettex data is ever shown under a private/local mode: "15 min
   delayed, private use only, not for redistribution", with the UTC timestamp converted explicitly.
7. Keep the "private/local mode only" check next to any future gettex code path so a public build
   cannot accidentally enable it (e.g. `if (!isPrivateBuild) throw new Error('gettex data is
   private-use only — see docs/research/gettex.md')`).

---

## 7. Trading hours and calendar (official, for the registry)

- gettex, all shares/ETPs/funds/bonds: **Mon–Fri 07:30–23:00 Europe/Berlin**. Certificates:
  **Mon–Fri 08:00–22:00**. Sources: site footer on every page ("Tradingtime Mo-Fr: 7:30-23 h;
  Certificates 8:00-22 h") and <https://www.gettex.de/en/about-gettex/faqs/> ("What are the trading
  hours? Monday to Friday 7:30 am to 11 pm for all shares, ETPs, funds and bonds; Monday to Friday
  8:00 am to 10 pm for certificates.").
- Börse München (XMUN floor): the official site footer states **Mon–Fri 08:00–22:00**
  ("Handelszeit Mo-Fr: 8-22 Uhr", <https://www.boerse-muenchen.de/>). Note the 1.5 h difference from
  gettex — another reason not to merge the venues.
- Non-trading days 2026/2027, from
  <https://www.gettex.de/en/trading/trading-calendar/>: 24.12.2026, 25.12.2026, 31.12.2026,
  01.01.2027, 26.03.2027 (Good Friday), 29.03.2027 (Easter Monday), 24.12.2027, 31.12.2027, plus the
  "Jahresschlussbörse" announcement for 30.12.2026. PDF calendar:
  <https://www.gettex.de/fileadmin/pdfs_auf_contentseiten/Trading_calendar_2027_gettex_boerse_muenchen.pdf>.
- Timezone: `Europe/Berlin` (CET UTC+1 winter / CEST UTC+2 summer). File timestamps are **UTC**.

---

## 8. Bottom line

- gettex has **no public API**. It has a free, legally-private-use-only, 15-minute-delayed **file
  service** and a **contract-based** realtime distribution path (KDV, marketdata@gettex.de).
- The file host sends **no CORS headers**, so browser-direct access is impossible anyway; the legal
  restriction is the binding one.
- **Börse München (XMUN/MUNA/MUNB) and gettex (MUNC/MUND) are different venues.** Data from one must
  never be labelled as the other; the delayed file services, realtime licensing paths and even
  trading hours differ.
- For public deployment: **disabled, full stop**, until a signed agreement exists — and then still
  with correct venue labelling.
