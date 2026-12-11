# Coverage: S-01 Home and S-02 Room detail (package p4)

Simulated home only (no Tado hardware): nothing here counts as hardware verification (HV-01..HV-17 need real Tado hardware).
Specs: `e2e/tests/home-room/`, page objects `e2e/pages/home-room/`, fixture `e2e/fixtures/home-room.ts`.
Every journey drives the UI and asserts the screen **and** what Home Assistant really holds (`climate.*` zone entities
through `ha.rest`, Heatwise state through `ha.ws`). The only thing ever done to Heatwise's WebSocket is a passthrough tap
(`pages/home-room/ws-tap.ts`): it records the commands the page sends, can queue the server's frames behind a command
(delaying frames, nothing rewritten), drop a command frame (a lost frame) or cut the connection. Home Assistant is
simulated through its own APIs (input_number sliders, thermostat changes, `makeUnavailable`).

Fixture `world` (auto, every test): before and after each test the home is put back to global mode Home, no override,
every room on its schedule and written to its zones, rooms at 21 °C (not heating).

## Specs and the IDs they cover

| Spec | Journeys | IDs |
|---|---|---|
| `home-tiles.spec.ts` | card per state (design system v1.1): following the schedule (no chip, large current temperature, status line "Set to X until HH:MM", accessible name "Room, 21.0 degrees, status. Open room"), heating (warm card, flame, "Heating to"), manual override (Manual chip, "Resume schedule for <room>" row), boost (Boost chip, "Boosting until"), room off ("Off", thermostat off), thermostat unavailable (all zones: warning, "Unavailable since", dimmed; some zones: none), multi-zone Lounge (every zone written), tado_homekit Bathroom, reading stale (muted current temperature, how old), room disabled ("Disabled"), entity-originated change (HA user sets a thermostat: after the debounce the "Manual on device" / "Manual in HA" chip, override `external`, until next block) | FR-510, FR-516, FR-211, FR-221..223, FR-236, OV-5, IR-01, IR-21, IR-23, TC-05, 05 § S-01 glyph table, 05 § Per-room states, 09 External-change detection |
| `home-controls.spec.ts` | global Off with the 8 s Undo ("Heating off" toast; every thermostat incl. both Lounge zones off, Undo brings them back); the toast expires after 8 s; global Off clears overrides and Undo restores only the mode; **Use automatic** (shown only under the "Set manually" caption) returns the mode to presence and the caption becomes "Automatic, follows who’s home"; the "N rooms on manual" row with **Resume all only from 2 manual rooms** (one manual room has only its own Resume schedule), resumes all, HA back on the schedule; non-admin controls (mode, dial, Resume) and reaches HA; read-only user sees everything disabled; controls disabled while the connection is not live | FR-214, FR-217, FR-312, FR-517, FR-526, FR-529, IR-08, IR-09, IR-10, IR-12, IR-13 |
| `room-dial.spec.ts` | pointer drag shows a candidate and sends nothing until release (one command, 0.5 step, HA target = shown value); drag to the arc ends = Off / maximum; keyboard (arrows 0.5, Page Up/Down 1 °C, Home, End, Off by Home+Down) with the frames counted; rapid − / + taps give ONE command 1.0 s after the last tap and HA sees only the final value; multi-zone Lounge (all zones, Off all zones); tado_homekit Bathroom; one command in flight per room (newer values wait, only the latest is sent); controls disabled when not live and key presses send nothing; entity-originated change on S-02 | FR-513, FR-515, FR-211, FR-203, FR-236, FR-241, FR-221..223, FR-516, IR-02..IR-08, IR-22, OV-5 |
| `room-actions.spec.ts` | "Keep this until" (shown only while overridden): next schedule change / 1 h / 2 h / 3 h / 45 min (slider, moved by keyboard, then Apply) / I change it each give the override that `end` (frame, Heatwise `override.end_type`/`ends_at`, status line, HA target), the target is changed first and the end chosen afterwards, choosing another end re-sends the target; the row is hidden while following the schedule and during a boost; **Boost**: "Boost for 30 min" becomes "Stop boost N min left" (one boost command only, Stop boost resumes the schedule, no Resume schedule while boosting), available again after Resume / a target change, multi-zone boost, household duration label; Resume schedule one tap, no confirmation; unavailable (all / some zones) on S-02 | FR-212, FR-214, FR-215, FR-240, IR-09, IR-12, IR-26, NFR-506, 09 Boost, 05 Per-room states |
| `boost-expiry.spec.ts` | **Boost (issue 2)** when the boost runs out by itself (5-minute household duration): the control is available again, the room is back on its schedule and the thermostat follows. Own file so it sorts first, see SERVER-OBS-1 | FR-215, 09 Boost (ends_at reached), issue 2 |
| `pending.spec.ts` | **pending state** for setpoint, Off, Boost, Resume, a new end, global mode, Resume all: the dial shows "Applying..." with `aria-busy` and its tone, the Home card shows the pulsing dot and "Setting to X, waiting for the thermostat" while the reply is delayed (only that card), the mode control pulses; all settle on the confirmed state; reduced motion (the dial's spinner and the card's dot do not animate, the label stays); timeout rollback after 10 s for target, Boost, Resume and mode with the "Not sent – …" toast and Home Assistant untouched | FR-515, IR-06, IR-10, IR-23, IR-24 |
| `layout.spec.ts` | **mobile layout (issue 1)** in every project: Home (busiest state, long room name, one grid for the cards), Room detail (dial, − / + inside the dial's open gap and ≥ 44 px, value inside the dial, readings, humidity, partial outage note, Resume + Boost + Schedule on one grid), Room detail while boosting with a long name, the "Keep this until" sheet (slider, Apply and Cancel), the pending style; probes: no sideways scroll, nothing beyond the viewport, no clipped text, no word broken mid-word, ≥ 44 px targets | IR-20, IR-25, issue 1 |

## Bugs found

| ID | Symptom | Cause | Fix | Guarding test |
|---|---|---|---|---|
| Issue 2 | "Boost 30 min" could be pressed repeatedly; each press restarted the boost | the button was only disabled by connection state | the control is disabled while a boost is active (`isBoost`) and shows "Boost · NN min left" from the server's `ends_at` (`boostLeft`); available again when the room state shows no boost (resume, end, replaced by a manual change); the server still restarts a repeated `boost/start` (unchanged) | unit `room-detail-page.component.spec.ts` (Boost while a boost runs: 8 tests); e2e `room-actions.spec.ts` "Boost is disabled…", "…after Resume", "…after the target is changed", "…restarted from outside", "…ends on its own" |
| Issue 6 | no visible "in flight" state; mode control used a local `_pendingMode` | pending primitives not wired | every `RoomCommandService.submit` passes `pendingTone` (`pendingToneForTarget`: Off → off, other targets, boost, new end → manual, Resume → neutral); tile `[pending]`, dial `hwPending`, mode control and Resume all row `hwPending`; the mode control uses `ModeCommandService` | unit specs (home, room detail, dial); e2e `pending.spec.ts` |
| Issue 3 | tile showed the target on a separate line; tone differed between tile and dial (heating + manual: tile manual, dial heat; Off override: dial manual) | two mappings | tile uses `<hw-temperature-readout>`; one `roomTone()` (disabled → stale, all zones unavailable → alert, heating → heat, target Off → off, manual/boost → manual, else neutral) for tile and dial | unit `room-status.spec.ts`, home and room-detail specs; e2e `home-tiles.spec.ts` |
| Issue 1 | at 200 % text the dial value wrapped and spilled, − / + overlapped the arc (BUG-H-01), the tile numeral wrapped mid-number, "Resume all" / "Schedule" broke words | fixed-size arc vs rem text; rem paddings on a 360 px row | dial: − / + beside the dial only while there is room (container query), else below it; value scales with the dial (`cqw`); tile numeral scales with the tile; Resume all and Schedule rows are `hw-bleed`; pages use `.hw-page .hw-stack` | e2e `layout.spec.ts` (all 9 projects) |

BUG-H-01 (harness) is fixed for these two screens by the layout work above and guarded by `layout.spec.ts`; the other screens named
in it belong to other packages.

## Findings that are not bugs (so nobody re-investigates)

* Dial minimum 5 °C, frost floor 10 °C (FR-241): choosing 5 writes 10 to the thermostats and the dial then shows 10 with status "Manual" (the override keeps its own target; `reason` becomes `frost_floor` only without an override). Covered in `room-dial.spec.ts`.
* Global Off then Undo restores the mode only; overrides cleared by Off do not come back (09 § Global mode transitions). Covered.
* A heating room on manual or boost shows the **heat** tint (heating wins over manual), with the Manual / Boost glyph still shown: one accent per state, same as the dial.
* The focus ring of a focused dial takes the outline, so under reduced motion the dashed pending outline is replaced by the focus ring while the dial has keyboard focus; the "Sending…" label stays visible. Tested with the dial blurred.
* A toast pauses its 8 s countdown while the pointer rests on it (kit behaviour, WCAG 2.2.1). On a narrow screen the Undo toast appears under the pointer that just chose Off, so the 8 s toast journey moves the pointer away first.
* Reading ages: a tile says "Last reading 1 h ago" once the newest sensor update is older than 60 min, and a sensor only gets a new timestamp when its value changes, so `World.reset` writes every simulated sensor twice.
* Docs 05 § S-02 still says "tapping Boost again restarts it"; the design decision of this package (issue 2) overrides it for the UI. Not edited (docs are not ours).

## KIT-BUG entries (kit is out of scope for this wave)

* **KIT-BUG-01 (fixed in p8; guard: `frontend/src/app/shared/ui/kit-text-size.spec.ts` "gives every segment the full 44 px target", `e2e/tests/a11y/targets.spec.ts`, and `.segment` is no longer exempt in `pages/home-room/layout.ts`)** `shared/ui/segmented-control`: a segment is `calc(var(--hw-tap) - 4px)` = 44 px high (the group around it is 56 px). IR-20 asks for 48 × 48. Seen on Home (Home | Off) and in the duration sheet. Suggested fix: `min-height: var(--hw-tap)` on `.segment` (reduce the group padding). The layout probe exempts `.segment` from the 48 px rule until this is fixed.
* **KIT-BUG-02 (fixed in p8; guard: `kit-text-size.spec.ts` "wraps the segments onto rows instead of breaking a label inside its word", `e2e/tests/a11y/text-scale.spec.ts`, and the broken-word exemption is gone from `pages/home-room/layout.ts`)** `shared/ui/segmented-control`: at 200 % text on a 360 px phone the segment label breaks inside the word ("Ho/m/e") because the check icon, the gap and the paddings (all rem) leave about 40 px for the text. Repro: `text200` project, home screen. Suggested fix: hide the check icon or stack the segments below ~26 rem of control width; keep the label on one line. The broken-word probe exempts `.segment`.
* **KIT-NOTE** `hw-temperature-readout` redeclares `--hw-readout-current-size` on its `:host`, so the property cannot be inherited from a parent; set it on the `hw-temperature-readout` element itself (done in `room-tile.component.less`).
* **KIT-NOTE (list row and segmented control fixed in p8, see KIT-BUG-02 and a11y.md)** `hw-list-row` and the segmented control use rem paddings, so at 200 % text on 360 px the text column is narrow; Home and Room detail use `.hw-bleed` for the two list rows to give them width.

## SERVER findings (candidates; the server is out of scope and was not changed)

* **SERVER-OBS-1** (by design, worth a design review): automatic writes (an override or boost that ends by itself, a schedule boundary) are *deferred* once a zone has had `writes.max_per_zone_per_hour` writes (default 20) in the last hour (`engine/writer.py` `_try_defer`, zone `write_state: "deferred"`). Heatwise then reports "following schedule" while the thermostat still holds the old target, for up to an hour. Seen after the boost tests: room on schedule (17 °C), thermostat at the boost target 25 °C, `zones[0].write_state = deferred`. The UI does not show `write_state`. User-initiated commands are never deferred. The budget is in memory: `npm run env:reset` clears it. The suite brings a zone that is out of sync back with a user-initiated set-and-resume (`World.syncZones`), and the boost-expiry journey runs first on a freshly reset Home Assistant.
* **SERVER-BUG-1 (candidate, needs a server maintainer)**: a user command for a room reaches only the zones usable at that moment; a zone inside its post-reconnect settle window (`detection.settle_s`) is only marked `dirty` and written later as an *automatic* write, so it falls under the same hourly budget. Repro (budget used up by earlier writes): make one Lounge thermostat unavailable, restore it, set an override on the Lounge within 10 s: the other zone gets the target, the restored zone stays at its old target with `write_state: deferred`. Impact: a user's target silently not applied on one valve of a multi-zone room. The e2e world waits out the settle window after it restores a zone (`World.makeUnavailable`), so the suite does not depend on it.

HARNESS-BUG: none found. Harness notes: Home Assistant coalesces several WebSocket messages into one JSON array frame,
so a tap on the socket must split arrays (`ws-tap.ts` does); `page.context().setOffline()` does not drop an open WebSocket, the tap's
`dropConnection()` does.

## Tests limited to fewer projects

| Test | Projects | Why |
|---|---|---|
| "Controls are disabled while the connection is not live" (Home and Room detail) | desktop-light, m360-light | connection state, viewport-independent |
| "Timeout rolls back…" (4 × 10 s command timeouts) | desktop-light, m360-light | viewport-independent, 45 s |
| "Boost is available again when the boost ends on its own" (`boost-expiry.spec.ts`) | desktop-light | real 5-minute wait (minimum boost duration), viewport-independent; run on a freshly reset Home Assistant (SERVER-OBS-1) |

All other tests run in all nine projects.

## Not covered here (and why)

* Off block / frost-floor reason without an override: needs a schedule edit (schedule editor package).
* Window open, preheat, Away, arriving: P2/P3.
* Device-originated (user-less context) external changes (`manual_on_device`): Home Assistant's REST API always carries a user context; covered by unit tests only.
* Screenshot baselines: the final package.

## Suite runtime

Final run, container mode, all nine projects, one worker: **540 tests, 511 passed, 29 skipped by design (the three limited tests above), 0 failed, 1.1 h** (about 8 s per test: every test resets the world afterwards, and the settle wait after a restored thermostat adds 12 s). The boost-expiry journey adds a real 5 minutes in desktop-light. Run it on a freshly reset Home Assistant (`npm run env:reset`, SERVER-OBS-1). Per project: about 8 min.

Unit suite: 878 tests (69 files) pass; the home, room-detail, dial and room-status specs gained the boost, pending, tone and readout tests.
