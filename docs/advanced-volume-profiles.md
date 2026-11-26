# Advanced Volume Profiles

The existing Visible Range and Fixed Range profiles remain unchanged and
continue to use `calculateVolumeProfile()` in `src/lib/volume-profile.ts`. The
advanced layer adds session profiles, anchored profiles and an explicit
trade-level calculation mode in `src/lib/charting/profiles.ts`, rendered by
`src/ui/charting/ProfilesLayer.svelte`.

## 1. Accuracy contract

Heartchart exposes two distinct methods and never mixes their labels:

### Estimated candle profile (default)

* Uses OHLCV candles.
* Each candle's volume is spread **uniformly across its low-high range**.
* Label: `Estimated OHLCV distribution: each candle volume is spread uniformly
  across its low-high range. This is not traded volume at price.`
* It never invents aggressor-side volume and never infers buy/sell splits from
  ordinary candle volume.

### Trade-level profile

* Uses actual trade price/quantity observations from the shared live trade tape.
* Aggregates each observation into a price bin.
* Retains buy/sell/unknown aggressor quantities separately.
* Shows coverage start/end and observation count; coverage is explicitly
  **partial** because most exchanges do not expose complete historical trade
  tapes.
* It never fills missing history from candles.

Candle-level `buyVolume` is **not** used to place aggressor volume at price
levels because it does not establish the prices at which those trades occurred.

## 2. Session Volume Profile

Supported periods: daily, weekly, monthly. Session boundaries use
`sessionCalendar()` (`src/lib/session-studies.ts`) with:

* `zone`: exchange-local, UTC, browser-local or a named IANA zone;
* `startMinutes`: optional boundary after midnight (e.g. 570 = 09:30);
* `period`: day / week / month.

Grouping semantics:

* A candle belongs to the session in which it **starts**.
* A bar spanning a boundary is not split; this is documented on the profile
  label and is the only reliable choice without intrabar volume.
* Missing bars do not create synthetic volume; profiles for sessions with no
  volume stay empty.

Settings: bins (4–200), value area percentage (1–100), opacity, histogram width,
colour/value-area/POC colours, number of historical sessions, extended levels,
developing POC/VA and visibility. Session profiles are calculated per session
using the same uniform-allocation algorithm as the existing profile.

Rendering:

* current session histogram at its session start (right-aligned width);
* up to `history` completed sessions behind it at 55% opacity;
* optional extended POC/VAH/VAL lines for completed sessions;
* optional developing POC/VAH/VAL lines for the active session;
* POC solid, VAH/VAL dashed, labels with values.

## 3. Anchored Volume Profile

An anchored profile starts at a user-selected bar/timestamp and extends to the
latest available bar (or the replay cursor):

* create from the chart context menu (`Anchor volume profile here`) or from the
  profile dialog (`Add at latest bar`);
* multiple profiles per pane;
* anchor repositioning via a datetime-local field;
* custom bins, value area, width, opacity, colours, visibility and deletion;
* local persistence per pane (`Pane.profiles.anchored`);
* developing POC/VA lines use only bars from the anchor up to each timestamp;
* during replay the profile stops at `ReplayCursor.through` — later bars are
  never included.

The calculation is the same estimated candle allocation. Trade-level anchored
profiles are not implemented; the trade method uses the visible range because
trade tapes have their own live coverage window.

## 4. Point of Control and Value Area

`valueArea()` performs the standard expansion:

1. find the bin with maximum volume (POC, first maximum wins on ties);
2. include it;
3. repeatedly add the larger of the adjacent lower/upper bin until the included
   volume reaches `area%` of total volume;
4. VAH/VAL are the outer edges of the included contiguous range.

Returned fields: `point`, `from`, `to`, `total`, `poc`, `vah`, `val`, and the bin
array. The result is deterministic for a given input and percentage.

## 5. Developing POC/VA correctness

`developingLevels(bars, bins, area, maxSteps)`:

* for each sampled timestamp it recomputes the profile from
  `bars[0..i]` **only**;
* no completed-session POC is applied backwards;
* the bin grid is derived from the prefix, never from the final session range;
* sampling (`maxSteps`, default 400) only reduces draw cost; each sample still
  uses every observation up to its timestamp;
* the final sample is always the latest bar.

The test `never retroactively applies a completed session profile to developing
levels` compares early developing levels with the independently computed prefix
profile.

## 6. Rendering and performance

The layer draws on a canvas above the chart, using `convertToPixel` for price
mapping. It is debounced at 140 ms and recalculates only when the data,
settings, visibility, replay cursor or trade revision changes.

Measured with the deterministic fixture in
`tests/unit/charting-performance.test.ts`:

| Operation | Measurement |
| --- | ---: |
| Visible-range profile, 1,500 bars × 36 bins | 1.1 ms |
| Session profiles, 20,000 hourly bars / 833 sessions | 22.2 ms |
| Trade-level profile, 20,000 trades × 40 bins | 6.1 ms |
| Developing POC/VA, 1,000 bars sampled to 240 steps | ~16 ms (separate benchmark) |

These are single-run wall-clock measurements on the development workstation;
they are not production guarantees.

## 7. Persistence and limitations

* Settings are validated by `parseProfileSuite()` and stored in
  `Pane.profiles`; old workspaces without the field are valid.
* Anchored profiles are capped at 12 per pane; bins/opacity/area are bounded.
* Session profiles are estimated candle distributions, not trade-level
  distributions.
* Bars crossing a session boundary are assigned to the session in which they
  started.
* Exchange-local session boundaries depend on the instrument timezone metadata;
  when it is absent, UTC is used and labelled.
* Trade-level coverage is partial and cannot be reconstructed for periods before
  the shared tape subscribed.
