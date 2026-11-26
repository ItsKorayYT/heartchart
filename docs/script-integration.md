# Heartchart Script integration

| Interface | Contract |
| --- | --- |
| `Pane.scripts` in `desk.ts` | Optional list of independently configured instances. Existing workspaces without it still load. Source is embedded with its version in each instance. |
| `ChartFeed.dataChanged` in `chart-data.ts` | Optional callback after an accepted chart history or candle update. The script layer reads KLineCharts candles after the update and applies the replay cutoff. |
| `ChartView.scriptData()` | Editor preview snapshot of the visible history, confirmation boundary, instrument and available analytics. |
| `hcs:` indicator IDs | Script-owned indicator IDs and saved pane height keys. Built-in indicator reconciliation ignores this namespace. Script styling and rendering are in `src/lib/script/chart.ts`. |
| `AlertEvent.condition === "script"` | Uses existing alert delivery and history, with pinned version, instance, rule and candle identifiers. Rule settings live on the chart instance. |
| `BacktestOptions.script` | Optional pinned strategy source and input settings. The engine translates the runtime’s intent flags into the same pending entry/exit mechanism used by the visual builder. |
| `BacktestResult.script` | Stores the exact source, version, runtime, input overrides, capital, fees, slippage and currency. It survives saving and JSON export. |
| `scriptLibrary`, `scriptDrafts`, `scriptTemplates`, `indicatorTemplateScripts` | Validated local preferences included in Heartchart backups. Indicator templates keep a script settings sidecar for compatibility with older templates. Applying a template creates fresh instance IDs and requires alerts to be enabled explicitly. |

The script worker and editor are lazy-loaded. Chart integrations use the normal KLineCharts pane APIs. Script legends offer visibility and settings, while the Indicators dialog links to the script library. Loaded profiles, drawings, chart transformations, and exchange providers retain their existing data paths.

Alerts are edge-triggered and deduplicated per rule and candle. Opening a chart, returning from replay, or reconnecting primes a fresh baseline from the latest evaluation. History priming does not emit a notification. Visible, connected, ready charts supply live alerts during the session. A hidden script remains eligible if one of its alerts is enabled.

The parallel charting worktree can independently edit `App.svelte`, `ChartView.svelte`, `chart-data.ts`, `chart-tools.ts`, and `StudyMenu.svelte`. Preserve the post-update hook and the script-owned indicator ID namespace when reconciling those files. Feed normalized untransformed candles into the script layer if the charting branch adds alternate price transformations. Keep both sets of pane-management hooks and preserve the existing replay cutoff. No provider changes are required.

The CodeMirror editor is MIT licensed. The shipped language has its own grammar and execution model. [CodeMirror reference](https://codemirror.net/docs/ref/)
