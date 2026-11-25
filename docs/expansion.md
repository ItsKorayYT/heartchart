# Heartchart analysis tools

## Historical bar replay

Open **Replay** in the chart toolbar or search for it in the command palette. Click a finished candle in any pane, or enter a date and time in your browser's local timezone. The cursor displays UTC and represents the instant through which candles have finished.

Play, pause, step through individual candles, adjust playback speed, or restart at the original cursor. The pane used to start replay drives the clock. Other panes reveal their own candles when they finish by that same cursor. Drawings and chart tools remain available. Exit to resume live updates.

The chart and indicators receive only completed candles through the cursor. The live market summary, tickers, order book, trades, and countdown are hidden while replay is active. Replay uses the exchange's available candle history and can fall back to cached history. Playback pauses when the next available window contains no completed candle.
