# Heartchart Script integration

| Interface | Contract |
| --- | --- |
| `Pane.scripts` in `desk.ts` | Optional list of independently configured instances. Existing workspaces without it still load. Source is embedded with its version in each instance. |
| `ChartFeed.dataChanged` in `chart-data.ts` | Optional callback after an accepted chart history or candle update. The script layer reads the feed’s raw candles and applies the replay cutoff. |
| `ChartView.scriptData()` | Editor snapshot of the raw history, confirmation boundary, instrument and available analytics. |
| `ChartFeed.rawBars()` | Stable normalized candle references for script inputs, independent of chart transformations. |
| `BacktestOptions.scriptRequested`, `tradeFrom` | Confirmed external data and the earliest eligible execution candle after warmup. |
| `BacktestControl.series` | Optional run-scoped visual indicator cache for research. |
| `StrategyConfig.shortEntry`, `shortExit`, `reversal` | Independent derivative conditions and next-open reversal policy. |
| `strategyResearch`, `strategyResearchSetup` | Validated local research results and candidate settings included in backups. |
| `hcs:` indicator IDs | Script-owned indicator IDs and saved pane height keys. Built-in indicator reconciliation ignores this namespace. Script styling and rendering are in `src/lib/script/chart.ts`. |
| `AlertEvent.condition === "script"` | Uses existing alert delivery and history, with pinned version, instance, rule and candle identifiers. Rule settings live on the chart instance. |
| `BacktestOptions.script` | Optional pinned strategy source and input settings. The engine translates the runtime’s intent flags into the same pending entry/exit mechanism used by the visual builder. |
| `BacktestResult.script` | Stores the exact source, version, runtime, input overrides, capital, fees, slippage and currency. It survives saving and JSON export. |
| `scriptLibrary`, `scriptDrafts`, `scriptTemplates`, `indicatorTemplateScripts` | Validated local preferences included in Heartchart backups. Indicator templates keep a script settings sidecar for compatibility with older templates. Applying a template creates fresh instance IDs and requires alerts to be enabled explicitly. |

The script worker and editor are lazy-loaded. Chart integrations use the normal KLineCharts pane APIs. Script legends offer visibility and settings, while the Indicators dialog links to the script library. Loaded profiles, drawings, chart transformations, and exchange providers retain their existing data paths.

## Chart source policy on transformed representations

Heartchart keeps raw market observations and generated display observations
strictly separate. **Heartchart Script always reads raw market candles**
(`ChartFeed.rawBars()`); it never reads the displayed transformed series, and
there is no transformed-source scripting mode. This is an explicit policy, not a
silent default:

- A script's inputs (`open/high/low/close/volume`), history references,
  multi-timeframe and external requests are all raw market observations.
- Script plots, alerts, drawings and strategy intents are timestamp-aligned to
  the raw candle they were evaluated at.
- Paper fills, backtest fills and every simulated execution price are raw market
  observations (`ChartView` reports the raw `Candle` from `ChartFeed.latest()`).
  No simulated order can ever execute at a Heikin Ashi, Renko, range, Kagi or
  Point & Figure value.
- A replay cursor filters the raw history before the script runtime sees it.
  Generated display observations are derived from that same filtered history, so
  neither layer can observe a future candle.

| Representation | Scripts | Reason |
| --- | --- | --- |
| Candles, hollow, OHLC, line, area, baseline, step, high-low | Yes, raw source | X axis preserves source candle timestamps |
| Heikin Ashi | Yes, raw source | Heikin Ashi preserves source timestamps, so raw-source plots align with the x axis; displayed prices are never executed against |
| Renko, range bars, Kagi, Point & Figure | Disabled, with a visible chart note | The x axis is observation order and generated timestamps are synthetic; a timestamp-aligned script plot would be misplaced |

When a pane's chart type cannot run scripts, the chart header states
"Scripts disabled on this chart type" and explains why; the saved script is not
deleted and runs normally on a time-based chart. Strategy Tester always loads
raw provider candles through `ExchangeHub`, independently of the pane's chart
type, so a Heikin Ashi or Renko pane can display a backtest or live strategy that
executes on raw prices.

Alerts are edge-triggered and deduplicated per rule and candle. Opening a chart, returning from replay, or reconnecting primes a fresh baseline from the latest evaluation. History priming does not emit a notification. Visible, connected, ready charts supply live alerts during the session. A hidden script remains eligible if one of its alerts is enabled.

The parallel charting worktree can independently edit `App.svelte`, `ChartView.svelte`, `chart-data.ts`, `chart-tools.ts`, and `StudyMenu.svelte`. Preserve the post-update hook and the script-owned indicator ID namespace when reconciling those files. Feed normalized untransformed candles into the script layer if the charting branch adds alternate price transformations. Keep both sets of pane-management hooks and preserve the existing replay cutoff. Keep simulated execution tied to the raw history source. Strategy orchestration adds the pending reversal and warmup gate in `src/lib/backtest/engine.ts`. `PaperEngine` and its fill, margin and liquidation interfaces are unchanged.

The CodeMirror editor is MIT licensed. The shipped language has its own grammar and execution model. [CodeMirror reference](https://codemirror.net/docs/ref/)
