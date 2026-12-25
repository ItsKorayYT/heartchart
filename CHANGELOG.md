# Changelog

## [2.1.5](https://github.com/ItsKorayYT/heartchart/releases/tag/v2.1.5) — 2026-12-25

- **Smoother brush.** Freehand strokes have rounded ends and no longer show an editing handle at every point. New strokes default to 3 px. Existing strokes keep their saved thickness.
- **Keep drawing.** The brush stays active between strokes and through undo and redo. Select it again, press Escape, tap Cancel or choose another tool to stop.
- **Development builds.** Incremental checks, cached web assets and targeted Windows and Android builds reduce repeated work and disk writes. Worker limits reduce memory use on 16 GB machines.

## [2.1.4](https://github.com/ItsKorayYT/heartchart/releases/tag/v2.1.4) — 2026-12-22

- **Integrated GitHub auto-updater.** Windows x64, Linux AppImage and Android check for signed releases every 24 hours. Settings → Updates offers manual checks, release notes, optional automatic downloads, progress, skip and reminder controls. Installation requires confirmation.
- **Touchpad-style crosshair.** Tap to place the cursor, drag from anywhere to move it relative to its current position and tap to dismiss. Reposition your finger without losing the selected candle.
- **Price-axis fix.** Switching instruments, exchanges or timeframes clears stale gestures and pending scale changes. Vertical drags start from the newly displayed range, independently in each pane.
- **Linux AppImage.** The x86_64 AppImage joins the Windows x64 installer and standalone executable and the universal Android APK.

Install this first updater-enabled release manually. The Android production certificate is unchanged from v2.1.3. Windows updates use the installer even if you launched a standalone copy.

## [2.1.3](https://github.com/ItsKorayYT/heartchart/releases/tag/v2.1.3) — 2026-12-20

### Distribution

- Android now uses a dedicated release certificate. The v2.1.2 debug APK cannot be updated in place. Export a backup outside the app before removing it, then restore the backup after installing v2.1.3.
- This release includes a universal APK for ARM64 and x86-64 and unsigned Windows x64 installer and standalone builds.
- Linux packaging and launch checks now cover x64 and ARM64 in the desktop workflows. Linux downloads remain available from v2.1.2.

### Android and mobile

- The bottom bar now has five destinations with equal touch targets. More opens a sheet for Screener, Paper Trading, Backtesting, Journal and Settings.
- Timeframe, chart type and chart action menus stay visible above the scrolling toolbar. They reposition when the visible screen changes.
- Android now uses the Heartchart mark for adaptive, round and legacy launcher icons, the splash screen and notifications. The adaptive foreground fits inside the 66 dp safe circle.
- Android notifications specify their icon when sent. Removing an unsupported global notification configuration fixes a startup crash in interim builds. Release builds keep the notification drawable during resource shrinking.

### Charts

- Auto Fit follows the active pane’s price axis. Vertical panning or price-axis scaling switches to manual mode. Horizontal scrolling and time zoom preserve the current mode.
- Incoming candles preserve manual scaling, including when a market’s displayed precision changes. Resetting the chart restores automatic scaling.

### Verification

- Added mouse and touch regression tests for mobile navigation, toolbar menus, price-axis gestures, streaming candles, workspace restoration and independent chart panes.

## [2.1.2](https://github.com/ItsKorayYT/heartchart/releases/tag/v2.1.2) — 2026-11-29

- Added Linux packages for x64 and ARM64 alongside Windows and Android builds.
- Expanded drawing tools and improved chart-type switching.
