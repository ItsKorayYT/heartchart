# Heartchart Script architecture

The lexer and bounded parser in `src/lib/script/syntax.ts` build source-located AST nodes. `compiler.ts` resolves immutable lexical bindings, expands expression helpers, validates types and arguments, and interns repeated pure instructions. `runtime.ts` evaluates the instructions over supplied candles and returns typed plot, alert and intent arrays. `ta.ts` uses shared Heartchart backtest and chart math where applicable.

Script source belongs to the language parser. It cannot select arbitrary object properties, call JavaScript functions or use browser, storage, DOM, clipboard, filesystem, network or account capabilities. All calls and fields come from explicit registries. Host code reads preferences, loads market data, renders results, and delivers user-configured notifications outside the language. Imported `.hcs` files and backup records are validated.

| Limit | Value |
| --- | --- |
| Source | 32,768 characters and 512 characters per string |
| Lexer | 4,096 tokens |
| AST | 400 nodes and 48 levels of syntax nesting |
| Helper expansion | 24 nested calls and 3,200 expression visits |
| Compiled instructions | 800 |
| Candle batch | 50,000 bars per evaluation |
| Evaluation work | 35,000,000 estimated operations, with explicit charges for wider CCI and pivot scans |
| Memory | 6,000,000 indexed sample slots per evaluation and a separate worker output batch limit |
| Time | 8 seconds inside the script runtime, monitored at instruction boundaries |
| Worker timeout | 9.5 seconds for a chart/editor worker batch |

Each active scripted pane owns a worker. Superseded or cancelled requests terminate the active worker. A completed worker retains up to 32 compiled scripts and reuses identical instructions within each executable. The host sends only the changed suffix of candles when it can establish an unchanged object prefix. Pointwise scripts with history references reevaluate the needed tail while retaining previous outputs. Technical-analysis functions still evaluate the current loaded history in a worker. Typed arrays carry plots, alerts and intents. The chart does not recreate its KLineCharts instance after a script change.

Replay evaluates only completed candles revealed at the current cursor. A restart changes the stream identity and clears worker history eligibility and alert state. Replay results never enter the live alert publisher. The host labels provisional chart output. Backtests use completed candles and the existing paper engine.

Future multi-timeframe and multi-instrument work can extend the explicit market context, keyed by stream identity and timestamp. Historical alignment and shared feed ownership belong in the host adapter before any additional market series reaches the runtime.

## Performance measurements

Local Windows measurements using Node 22.23.5 and deterministic synthetic candles. The runtime measurements exclude rendering and worker message transfer. The strategy measurement includes the existing paper simulator.

| Workload | Mean |
| --- | ---: |
| EMA, 5,000 candles | 0.87 ms |
| MACD, Bollinger Bands, RSI, ATR and regression, 20,000 candles | 25.28 ms |
| EMA strategy with simulation, 50,000 candles | 377.13 ms |
| Pointwise provisional update, 50,000 candles, full evaluation | 103.74 ms |
| Same update with incremental evaluation | 0.27 ms |
| Compile the EMA crossover indicator | 0.14 ms |

Run the benchmark with npm exec -- vitest bench --run tests/bench/script.bench.ts. The four-pane Playwright fixture additionally measures time to visible plots and frame cadence with two scripts per pane. It writes the metrics and desktop, mobile and grid screenshots under .qa.
