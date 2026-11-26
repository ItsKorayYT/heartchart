# Available market data

**European Central Bank Data Portal** is the admitted production provider.
It provides daily bilateral EUR reference rates through the ECB’s public
SDMX endpoint. The reference rate is quoted in units of the other currency
per euro. The publisher usually releases rates around 16:00 Central European
time on TARGET working days. Series are discovered from recent official
observations, and history begins with the first available observation for
each currency. Heartchart presents the dates and values as published with
ECB attribution. [ECB reference rates](https://www.ecb.europa.eu/stats/policy_and_exchange_rates/euro_reference_exchange_rates/html/index.en.html).

Use the market picker to view pairs and the chart’s range controls to inspect
reference history. Rates are informational. Reference charts have no candle
OHLC, trade volume, order flow, execution venue, intraday quotes or order book.
Those data requirements also limit candle indicators, alerts, replay and
synthetic comparisons for the current data source.

Legacy workspaces retain markets, drawings, watchlists, alert history and
synthetic definitions from retired providers. An unavailable pane identifies
the saved market and offers market selection. Replacements are explicit.

See [the provider audit](provider-audit.md) for decisions about every former feed,
additional coverage researched and the admission evidence. See
[the historical integration record](global-markets-integration.md) for the
multi-provider architecture and metadata.
