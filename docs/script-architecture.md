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

Each active scripted pane owns a worker. Superseded or cancelled requests terminate the active worker. A completed worker retains up to 32 compiled scripts and reuses identical instructions within each executable. The host sends only the changed suffix of candles when it can establish an unchanged object prefix. Pointwise scripts with history references reevaluate the needed tail while retaining previous outputs. SMA, EMA, WMA, RMA, RSI, ATR, MACD, Bollinger Bands, standard deviation, variance, extrema, sums, VWAP, OBV, crosses, change and ROC can resume from an immutable confirmed prefix. A provisional replacement reuses the confirmed checkpoint and rolls back provisional work. Unsupported kernels or changed historical prefixes use batch evaluation. Typed arrays carry plots, alerts and intents. The chart does not recreate its KLineCharts instance after a script change.

Replay evaluates only completed candles revealed at the current cursor. A restart changes the stream identity and clears worker history eligibility and alert state. Replay results never enter the live alert publisher. The host labels provisional chart output. Backtests use completed candles and the existing paper engine.

Market requests extend the explicit context with canonical instrument/timeframe snapshots. The compiler schedules the expression graph in that context, and the runtime aligns samples by publication time before returning them to the primary graph. Nested requests are rejected. [Request semantics](script-requests.md)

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

The table above records the Script 1.0 baseline. With Script 1.1 on the same Node version, the corresponding EMA, multi-indicator and strategy benchmarks measured 0.67 ms, 20.91 ms and 212.92 ms. Pointwise incremental replacement measured 0.32 ms and editor recompilation measured 0.18 ms. The strategy measurements vary with simulator workload.

The 1.1 streaming benchmark replaces the provisional candle of an eight-output script using EMA, MACD, Bollinger Bands, RSI, ATR, highest, VWAP and OBV. These means measure the warm execution kernel with a known unchanged prefix.

| Candles | Provisional replacement | Full evaluation |
| ---: | ---: | ---: |
| 5,000 | 0.015 ms | 10.02 ms |
| 20,000 | 0.026 ms | 46.79 ms |
| 50,000 | 0.025 ms | 115.19 ms |

After the Advanced Charting integration the same benchmark measured 0.0137 /
0.0127 / 0.0125 ms for provisional replacement and 4.57 / 22.15 / 91.58 ms for a
full evaluation; the EMA strategy with simulation measured 164.3 ms on 50,000
bars and editor recompilation 0.13 ms. The integrated numbers are recorded in
`docs/final-integration-report.md`.

The same benchmark measured 118 ms for a 16-candidate search on 2,000 bars and 158 ms for four walk-forward windows with 16 candidates each. These are single-process figures. The browser runs the search independently of the chart thread.

The Chrome inspector fixture measured 29.8 ms elapsed for the first worker reply, including 2.9 ms compiling and 2.1 ms executing. A repeat measured 6.3 ms elapsed, including 1.6 ms executing and a compilation cache hit. The remaining 24.8 ms and 4.7 ms include message transfer, scheduling and other worker overhead.

Run `npm exec -- vitest bench --run tests/bench/script.bench.ts tests/bench/script-expansion.bench.ts`. The four-pane Chrome fixture rendered eight scripts in 788 ms with about 360 candles per pane. The recorded frame intervals were 6.9 ms median and 7.1 ms at the 95th percentile. The browser fixtures write screenshots and timings under `.qa`.
