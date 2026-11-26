# Advanced Charting — Integration Guide

> **Status: integrated.** This document was written while the feature lived on
> an isolated branch and is retained as the branch-era integration guide. The
> branch was merged into `master` at commit `2b92e6b` (three-way merge from
> shared checkpoint `6b4f108`), with `src/lib/chart-data.ts` and
> `src/ui/ChartView.svelte` resolved by hand. The canonical preview is port
> **4173**; see `docs/final-integration-report.md` for the final state.

## 1. Branch and worktree

| Item | Value |
| --- | --- |
| Canonical checkout | `C:/Users/koray/Documents/heartchart` (master, Sol / Heartchart Script, port 4173) |
| Isolated worktree | `C:/Users/koray/Documents/heartchart-charting` |
| Branch | `feature/advanced-charting` |
| Checkpoint | `6b4f1083063dd24b3028ca36fad29e57e34b134b` |
| Preview | `http://127.0.0.1:4176` (production preview, `npm run preview -- --host 127.0.0.1 --port 4176 --strictPort`) |
| Git binary | `C:/Users/koray/scoop/apps/git/current/cmd/git.exe` (Windows Git; not MSYS2) |
| Node | portable `%LOCALAPPDATA%/heartchart-tools/node-v22.23.5-win-x64` (system Node untouched) |

The worktree was created with:

```powershell
& 'C:/Users/koray/scoop/apps/git/current/cmd/git.exe' worktree add `
  -b feature/advanced-charting 'C:/Users/koray/Documents/heartchart-charting' `
  6b4f1083063dd24b3028ca36fad29e57e34b134b
```

The canonical checkout was never switched, merged, rebased or committed. The
pre-existing untracked `NUL` file was not touched.

## 2. Commits

```text
b3fb3bc Add advanced chart types, comparison overlays, volume profiles, footprint and depth
666bf7e Add Fibonacci, Gann, pitchfork, regression, anchored and freehand drawing tools
f34c08b Document independent adversarial trading engine review
04bf907 Harden advanced chart interactions, memoize overlays and preserve raw CSV exports
cf4f25d Run large chart transformations in a cancellable Web Worker
295199d Keep legacy Area chart mode label compatible
ba661e8 Fix observation-order axis and Kagi/Point & Figure capabilities
```

Documentation and final verification follow in separate commits. The branch is
linear on top of `6b4f108`; no merge or rebase onto `master` was performed.

## 3. New module boundaries

```
src/lib/charting/
  types.ts                 chart types, settings, capabilities, transform results
  transforms.ts            Heikin Ashi, Renko, range, Kagi, P&F, ATR, pipeline
  transform-async.ts       cancellable Web Worker client with sync fallback
  transform.worker.ts      worker entry point
  settings.ts              sanitisation and chart-type options
  comparison.ts            comparison normalisation, alignment, domains
  profiles.ts              sessions, anchored, developing levels, trade profiles
  trade-tape.ts            reference-counted bounded trade tape
  footprint.ts             footprint aggregation and imbalances
  order-flow-analytics.ts  delta/CVD/divergence/rolling flow
  depth.ts                 depth curves and bounded heatmap history
```

```
src/ui/charting/
  CustomSeries.svelte      Kagi / P&F / baseline / step / high-low renderer
  ComparisonOverlay.svelte comparison lines and legend
  ComparisonSettings.svelte comparison manager
  ProfilesLayer.svelte     session / anchored / trade profile layer
  FootprintOverlay.svelte  footprint canvas
  OrderFlowPanel.svelte    order-flow analytics dialog
  DepthPanel.svelte        depth/heatmap Sidebar tab
```

Public integration contracts:

* `ChartingSettings` + `TransformResult` + `ChartCapabilities`
  (`src/lib/charting/types.ts`) — the only chart representation types shared
  with the UI;
* `transformCandles()` / `chartingKey()` — pure data adapters;
* `ComparisonSpec` / `normalizeComparison()` — comparison adapters;
* `ProfileSuite` / `parseProfileSuite()` — profile settings;
* `TradeTape` / `observeTape()` — order-flow data access;
* `FootprintSettings` / `buildFootprint()`;
* `DepthSettings` / `DepthHistory`.

None of these modules import the indicator registry, the exchange providers or
the trading engine. Provider APIs are consumed only through `ExchangeHub`.

## 4. Shared files modified

These are the files most likely to conflict with Heartchart Script work. The
list is deliberately explicit.

| File | Change | Conflict risk |
| --- | --- | --- |
| `src/App.svelte` | Chart type menu, Compare/Flow buttons, comparison/profile/anchor/flow modal wiring, replay guard, sync guard, per-pane settings | **High** — toolbar, modals, replay and ChartView props |
| `src/ui/ChartView.svelte` | `charting`/`comparisons`/`profiles`/`footprint` props, series listener, custom renderers, capability gating, context menu additions | **High** — chart lifecycle and legend |
| `src/ui/ChartSettings.svelte` | New Chart type section and props | **High** — settings UI |
| `src/lib/desk.ts` | `Pane.charting`, `Pane.comparisons`, `Pane.profiles`, `Pane.footprint`, validation | **High** — workspace persistence |
| `src/lib/chart-data.ts` | Transformed feed path, bounded raw history, synthetic x labels, series listener | **High** — chart data adapter |
| `src/lib/chart-tools.ts` | Chart-type-aware styles, candle type/colors, hidden native candles for custom renderers | **Medium** — shared indicator/chart styles |
| `src/lib/studies.ts` | New drawing tool names | **Low** — additive |
| `src/lib/drawings.ts` | New overlay templates and drawing-mode support | **Medium** — drawing engine |
| `src/ui/DrawingTools.svelte` | New tool fly-outs | **Low** |
| `src/ui/ProfileSettings.svelte` | Session/anchored/trade/footprint settings | **Medium** — existing profile UI |
| `src/ui/Sidebar.svelte` | Depth tab and shared book subscription | **Medium** — sidebar tabs |
| `src/style.css` | Advanced menu, comparison legend, mobile toolbar | **Low** |

Files **not** touched: all `src/lib/exchanges/**` providers, `src/lib/trading/**`,
`src/lib/backtest/**`, `docs/paper-trading.md`, and existing indicator
calculation files.

## 5. Recommended integration strategy

1. Merge/cherry-pick in commit order (charting/analysis, drawings, review,
   docs).
2. Resolve `App.svelte`/`ChartView.svelte` conflicts by keeping both sides'
   props; the charting code is additive and capability-gated, so Heartchart
   Script's chart/data additions can remain.
3. In `desk.ts`, keep the optional fields and parsers. Old saved desks without
   them remain valid; no migration is required.
4. In `chart-data.ts`, preserve the original raw feed path for
   non-transformed types; the transformed path is only activated when
   `ChartingSettings.type` is one of the transformed types. **Resolved:** the
   merge keeps one raw history array (50,000 bars for scripts) that
   transformations read through a bounded 10,000-bar tail, plus both the script
   post-update hook and the charting series listener. `displayRows` no longer
   overwrites the raw array.
5. Keep the indicator source policy explicit. Do not silently route raw
   execution prices through transformed bars or vice versa.
6. Re-run the integration tests below after resolving conflicts.

## 6. Known overlaps with Heartchart Script

* Both efforts may add toolbar controls and chart settings groups. Keep the
  grouped `Chart type` section separate from script controls.
* Both may touch `ChartView`'s legend/tooltip and `ChartFeed`. Prefer the
  `ChartCapabilities`/`TransformResult` boundary and avoid duplicating raw
  series state.
* Script indicators should declare whether they read raw or displayed series.
  Kagi/P&F disable indicators entirely; Renko/range disable volume studies.
* Script-driven drawings and anchored profiles must go through `DrawingBook`
  and `Pane.profiles` rather than creating parallel persistence keys.
* Workspace snapshots must preserve instrument identities exactly; comparison
  specs use full `MarketKey`s and are validated by `parseComparisons()`.
* The replay guard in `App.svelte` blocks non-time transformed charts. Script
  replay facilities should keep the same capability check.

## 7. Verification commands

```powershell
$env:PATH = "$env:LOCALAPPDATA\heartchart-tools\node-v22.23.5-win-x64;$env:PATH"
cd C:/Users/koray/Documents/heartchart-charting

npm run check
npm test
npm run build
$env:PW_PORT = '4176'
npx playwright test
```

Focused new suites:

```powershell
npx vitest run tests/unit/chart-transforms.test.ts tests/unit/comparison.test.ts `
  tests/unit/profiles.test.ts tests/unit/footprint.test.ts tests/unit/depth-heatmap.test.ts `
  tests/unit/charting-performance.test.ts
npx playwright test tests/browser/advanced-charting.spec.ts `
  tests/browser/advanced-analysis.spec.ts tests/browser/advanced-drawings.spec.ts `
  tests/browser/charting-performance.spec.ts
```

## 8. Measured results (development workstation)

Unit/benchmark (`tests/unit/charting-performance.test.ts`):

| Operation | Result |
| --- | ---: |
| Heikin Ashi 5,000 / 20,000 bars | 6.3 / 12.3 ms |
| Renko 5,000 / 20,000 bars | 5.1 / 13.8 ms |
| Range bars 5,000 / 20,000 bars | 1.8 / 7.2 ms |
| Kagi 5,000 / 20,000 bars | 1.9 / 4.3 ms |
| Point & Figure 5,000 / 20,000 bars | 3.2 / 14.5 ms |
| Visible-range profile (1,500 × 36) | 1.1 ms |
| Session profiles (20,000 hourly / 833 sessions) | 22.2 ms |
| Trade-level profile (20,000 trades × 40 bins) | 6.1 ms |
| Footprint (20,000 trades, 1h) | 11.8 ms |
| Comparison normalization (5,000 bars) | 2.0 ms |
| Book heatmap (240 × 80) | 12.2 ms |

Browser (`tests/browser/charting-performance.spec.ts`, Chrome, live data):

| Scenario | Result |
| --- | ---: |
| Four-chart workspace ready (all four OHLC values) | 1,280 ms |
| Chart type switch (fetch + transform) | 255 ms |
| Used JS heap after four charts | 15–17 MiB |
| Mobile (390 × 844) chart type switch | 128–161 ms |

Heap figures are approximate browser measurements; they are not a memory
guarantee. No benchmark was allowed to fail silently: the unit benchmark
asserts output sanity and records both duration and heap delta.

## 9. Test coverage added

| File | Tests |
| --- | ---: |
| `chart-transforms.test.ts` | 17 |
| `comparison.test.ts` | 6 |
| `profiles.test.ts` | 8 |
| `footprint.test.ts` | 10 |
| `depth-heatmap.test.ts` | 5 |
| `charting-performance.test.ts` | 3 |
| **New unit total** | **49** |
| `advanced-charting.spec.ts` | 1 |
| `advanced-analysis.spec.ts` | 1 |
| `advanced-drawings.spec.ts` | 1 |
| `charting-performance.spec.ts` | 1 |
| `mobile-charting.spec.ts` | 1 |
| **New browser total** | **5** |

Existing 475 unit tests and 43 Playwright tests are preserved. Final counts are
reported in the branch summary after the complete verification run.

## 11. Final verification (2026-11-26)

| Check | Result |
| --- | --- |
| `npm run check` | 0 errors, 0 warnings |
| `npm test` | **524 passed** in 39 files (475 existing + 49 new) |
| `npm run build` | passed (production `dist/`) |
| `npx playwright test --retries=1` | **48 passed** in 4.6 min |
| Preview `http://127.0.0.1:4176` | HTTP 200 |
| Canonical checkout | not switched/merged/committed; only pre-existing `NUL` and Sol's own `src/lib/script/**` changes |

The suite uses live market data. Without retries, full-suite runs produced
44–46/48 because a transient Hyperliquid discovery failure left a pane on
"Connecting" with no OHLC element; every such test passed immediately when
rerun individually, and the final one-retry run passed 48/48. No charting,
comparison, profile, footprint, depth or drawing test failed for an assertion
in any run.

## 12. Known limitations / blockers

* Historical trade tapes and historical order-book snapshots are not available
  from the providers; footprint/heatmap are live-accumulated and labelled.
* Renko/range/Kagi/P&F are close-derived; they are not tick-accurate.
* Forward paging is disabled for transformed representations to avoid
  re-anchoring confirmed history.
* Kagi/P&F disable indicators, volume studies and drawings; the x-axis is
  observation order (`#n`) rather than elapsed time.
* Heikin Ashi/Renko/range use the displayed transformed series for studies; raw
  execution prices remain separate.
* Four-chart mobile layout remains dense; the single-chart mobile layout and
  the horizontally scrollable toolbar are the supported small-screen
  experience.
* PNG export excludes the separate canvas analytics layers; the in-app
  screenshot path is used for those layers.
