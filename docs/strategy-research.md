# Strategy research

Open **Research** in Strategy Tester after loading the chosen market, timeframe and range. Research works with the visual rules or a pinned Heartchart Script strategy. **Mean Reversion Research** supplies a numeric lookback and boolean trend filter. The built-in strategies are illustrative.

## Optimization

1. Choose the candidate search method and ranking objectives.
2. Add visual-builder parameters or script inputs. Enter explicit comma-separated candidates, or clear numeric candidates to use minimum, maximum and step. Boolean inputs offer both values.
3. Set a minimum closed-trade count and worker concurrency. Run the search, save the setup or result, and apply a selected row to the current tester.

Grid search evaluates every combination within the work budget. Seeded random search samples unique combinations from the same parameter space. The first completed trial provides a measured workload estimate. Up to four workers can evaluate independent candidates. Each worker receives the same historical snapshot once and reuses compatible visual indicator series within a search. Cancellation terminates active workers and aborts obsolete request loads.

Combined ranking uses equal-weight ordinal points across selected metrics. Invalid candidates and candidates with too few trades or no defined chosen metric are excluded by default. Infinity represents a genuine no-loss or no-drawdown denominator with a positive numerator. Unavailable metrics display as missing. The sensitivity heatmap shows the return of the highest-ranked candidate for each pair on the first two selected axes.

Results store summaries and parameters. Apply a candidate and run it in the builder for a detailed report with trade records. JSON export contains settings, exact script source and revision where applicable, native runtime and engine version, and a SHA-256 identity of the supplied candle, funding and requested-market snapshots. Moving to a different venue, timeframe or refreshed history can change the result.

## Walk-forward

Enable **Walk-forward testing** and select rolling or expanding training. For an example setup, use the **Mean Reversion Research** strategy with a reasonable history span, candidate lookbacks of 10, 20 and 30, both trend-filter values, 120 training candles and 60 unseen candles. The optimizer fits each training window, freezes a winner, and tests it only on the next disjoint window. Research reuses prior context for warmup. No execution occurs before the test boundary.

Each window starts flat and closes its positions at its end with the simulator’s end-of-data rule. The next window uses the prior ending equity. A window with no qualified candidate is shown as skipped. The report shows training and unseen returns by window, a count of windows that selected each parameter value, and a combined out-of-sample equity curve with net return, drawdown and trade count. Walk-forward efficiency is shown only for equal-length rolling windows with positive aggregate training return.

Searching many combinations can overfit historical data. Out-of-sample results depend on selected windows, data coverage, costs and the simulation’s documented candle approximations.

## Bidirectional simulation

The visual builder exposes separate long and short entry and exit groups, plus a reversal policy on derivative markets. Legacy **Both** configurations retain their long-only behavior until short rules are supplied. Scripts can use `reversal="reverse"` in the declaration and pass `side=direction.short` or `side=direction.long` to a close statement. A close with no side applies to the current position.

With reversal enabled, an unambiguous opposite entry at a signal close schedules a reduce-only close and then an opposite entry at the next eligible open. The engine releases collateral from the close before sizing the second entry. The second order can fail, leaving the account flat. Fees and slippage apply independently to both fills. A same-bar conflict has no entry decision. One net position per execution market remains the model. Spot execution remains long-only.
