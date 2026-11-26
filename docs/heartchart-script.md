# Heartchart Script

Heartchart Script is a client-side language for custom chart indicators, alert conditions, and simulated trading strategies. A script file uses the `.hcs` extension.

Open **Script** in the chart toolbar or **Heartchart Script** in Indicators. Select **Moving Averages** in Examples, then click **Apply to chart**. The **On chart** tab exposes each applied instance’s inputs, placement, color, alerts, and visibility. The chart legend also opens instance settings.

```hcs
indicator("EMA trend", overlay=true)

length = input.int(21, "Length", min=1, max=500)
source = input.source(close, "Source")
average = ta.ema(source, length)

plot(average, "EMA", color="#a78bfa", width=2)
crossing = ta.crossover(close, average)
plotshape(crossing, "Cross", color="#7bc8a8")
alertcondition(crossing, "Price crossed EMA", "Close is above the EMA.")
```

- **Save** creates a local library version. Applied instances pin the source and input configuration they were applied with. To use edited source, apply the new version and remove the old instance when ready.
- **Details** edits the saved name, tags, and description. Loading a previous version restores it to the editor, where you can save or apply it.
- **Import .hcs** validates source and creates a new library item. **Export .hcs** downloads the current buffer. Use a Heartchart backup to carry versions, settings, instances and saved runs.
- **Reference** lists all callable signatures and market variables. In the editor, use Ctrl+Space for completions, hover a function for its signature, Ctrl+F for search and replace, and Ctrl+Enter to apply. Use Command in place of Ctrl on macOS.
- **On chart** lets you create alerts from a script’s named conditions. Choose confirmed or intrabar timing, recurrence, cooldown, and a message. Triggered events appear in Alert manager. Keep the chart open and connected.
- **Open strategy tester** sends the pinned strategy source and settings to Heartchart’s simulator. Choose a market range, load history, and run the backtest.

The examples include SMA and EMA, RSI, MACD, Bollinger Bands, EMA crossovers, Supertrend, an oscillator, breakout signals, volume, alerts, and an EMA crossover strategy.

Heartchart Script 1.1 adds confirmed timeframe and instrument requests, persistent variables, typed arrays, drawing objects, and a script inspector. Strategy Tester Research supports grid and seeded random optimization and walk-forward analysis.

[Confirmed data requests](script-requests.md) · [State, arrays and drawings](script-state-and-drawings.md) · [Strategy research](strategy-research.md) · [Script inspector](script-debugging.md)

[Language reference](script-language-reference.md) · [Standard library](script-standard-library.md) · [Architecture and limits](script-architecture.md) · [Integration](script-integration.md)
