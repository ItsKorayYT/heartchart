# Changelog

## Unreleased

### Android and mobile

- The bottom bar now has five destinations with equal touch targets. More opens a sheet for Screener, Paper Trading, Backtesting, Journal and Settings.
- Timeframe, chart type and chart action menus stay visible above the scrolling toolbar. They reposition when the visible screen changes.
- Android now uses the Heartchart mark for adaptive, round and legacy launcher icons, the splash screen and notifications. The adaptive foreground fits inside the 66 dp safe circle.
- Android notifications specify their icon when sent. This avoids a startup crash in builds that supplied an unsupported global notification configuration.

### Charts

- Auto Fit follows the active pane’s price axis. Vertical panning or price-axis scaling switches to manual mode. Horizontal scrolling and time zoom preserve the current mode.
- Incoming candles preserve manual scaling, including when a market’s displayed precision changes. Resetting the chart restores automatic scaling.

### Verification

- Added mouse and touch regression tests for mobile navigation, toolbar menus, price-axis gestures, streaming candles, workspace restoration and independent chart panes.

## [2.1.2](https://github.com/ItsKorayYT/heartchart/releases/tag/v2.1.2) — 2026-11-29

- Added Linux packages for x64 and ARM64 alongside Windows and Android builds.
- Expanded drawing tools and improved chart-type switching.
