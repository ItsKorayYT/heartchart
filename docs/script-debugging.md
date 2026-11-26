# Script inspector

Open **Inspect** in the editor. Enter an index or leave the field blank to select the most recent supplied candle, then choose **Run inspector**. Inspection executes the current source with the active instance’s overrides when the source matches, otherwise with the declared defaults.

The inspector shows top-level variable and input values, confirmation state, missing samples, compilation and execution duration, work and sample accounting, and requested candle availability at the selected candle. Compile caching reports zero compilation time on a cache hit. The source diagnostic’s **Go to** button focuses the corresponding position in CodeMirror.

`debug.log(message, value=na)` records a diagnostic. The **Stateful Breakout Counter** example logs its running count. The console retains the latest 80 entries at or before the selected bar, and reports up to 100 named bindings. Runtime diagnostics include the statement’s source location. The editor receives only candles revealed by the chart or replay cursor.
