# Visual baselines (package p9)

`toHaveScreenshot` baselines of every MVP screen and the key states, in all nine projects (desktop 1280×800, m360, m390, m412, each in
light and dark, and `text200` = 360×800 at 200 % text, IR-25). Simulated Home Assistant 2026.11.2 only; nothing here is hardware
verification. Specs in `e2e/tests/visual/`, fixture `e2e/fixtures/visual.ts`, baselines in
`e2e/tests/__screenshots__/linux/<project>/visual/<spec>/<name>.png` (committed). Rendered in the Playwright container
(`mcr.microsoft.com/playwright:v1.65.0-noble`, Chromium): **design decision, the container is the default**. A native run
(`npm run test:visual:native`) compares against your own `win32` / `darwin` baselines (git-ignored), never against the committed
`linux` ones, and is never the proof.

```powershell
npm run test:visual                       # compare, container (default), all nine projects
npm run test:visual -- --project=m360-light
npm run test:visual:update                # (re)write changed baselines in the container; review the diff, then commit
npm run test:visual:native                # your machine's own baselines (HW_E2E_NATIVE_SNAPSHOTS=1)
npm run test:visual:update:native
```

## What is covered (40 tests per project, about 48 pictures)

| Spec | Pictures | IDs |
|---|---|---|
| `screens.spec.ts` | the 15 routes: Home, Room detail, Schedule week, Schedule day, Settings, Settings as non-admin, General, Household defaults, Tado lease, Room settings, Manage rooms (with the two new-thermostat prompts), New room, Edit room, Split room, Backup | S-01, S-02, S-03, S-05a..e, S-06, S-09; FR-510, FR-512, FR-518, FR-521, FR-522, FR-523, FR-529, FR-532, FR-533, FR-536, FR-542 |
| `home.spec.ts` | tiles heat + manual + off with "Resume all"; boost + alert + disabled; global Off; the Home / Off control pending (animated first frame and the reduced-motion variant) | S-01, FR-510, FR-516, FR-517, IR-06, IR-09, IR-23, IR-24, NFR-504 |
| `room.spec.ts` | dial heating, manual, Off, thermostat not responding; **Boost active** (disabled, "Boost · 28 min left"); duration picker sheet; dial pending (animated first frame and reduced motion) | S-02, FR-512, FR-516, FR-541, IR-05, IR-09, IR-23, IR-24, IR-26 |
| `schedule.spec.ts` | day bar with a selected period; period sheet with the split row; unsaved changes after a split; Repeat views; Copy to sheet | S-03, FR-518, FR-519, FR-520, IR-16, IR-20, IR-21 |
| `states.spec.ts` | signed out; not found / administrators only / room gone; view-only (read-only user); no rooms (admin, import-from-areas sheet, non-admin); not set up (admin); starting (non-admin who used the app before); Unreachable banner over dimmed cached rooms; **Stale** "Updating…" banner; "Reload to update" and "Restart Home Assistant…" banners; update toasts; confirm dialog (Sign out) | S-08, AUTH-03, AUTH-04, NAV-01..03, ST-03, ST-04, SW-09, SW-10, FR-517, FR-524, FR-527, FR-528, FR-529, FR-534 |

Not pictured (by design): the dark/light switch itself (each colour scheme is its own project), P2/P3 screens, HA's own frontend
(`tests/ha` asserts that through state and text, not pixels).

## How the pictures are made deterministic

| What drifts | What the suite does |
|---|---|
| time of day on the server decides the scheduled target (20 °C from 06:30 to 22:30, else 17 °C), "until 22:30, then 17°", the current block | the worker fixture `flatWeek` (auto, worker scope) gives every room ONE all-day block at 20 °C for the visual run and puts the original schedules back at the end. The schedule tests set their own five-block week with `look.standardWeek()` |
| the browser's clock and weekday (today in the week overview, "Last updated", relative text) | `page.clock.setFixedTime(2026-01-14T12:00Z)` (a Wednesday, 12:00 in Europe/London); timers keep running, so the app's own timeouts and the WebSocket still work |
| text derived from a server timestamp ("until Tue 0:00", "Until 13:05") | masked with a flat colour (`mask`, the status line and the end chip) |
| "Boost · NN min left" (issue 2 must stay visible) | the page clock is set to `ends_at − 28 min` (`look.nowFor`), so the text is "28 min left" in every run |
| simulated temperatures, humidity, valves | fixed through `ha.rest` (`look.neutral()`: Lounge 20.5, Study 21, Bathroom 21.5, humidity 45) and the scene helpers of the a11y fixtures (cold room → valve on) |
| CSS animations (the pending pulse) | `animations: 'disabled'` in every `toHaveScreenshot` (infinite animations are reset to their first frame); the reduced-motion variant is a second picture with `emulateMedia({ reducedMotion: 'reduce' })` |
| webfonts, hover, caret | `document.fonts.ready`, the pointer is parked at (0, 0), caret hidden, `scale: 'css'`, `deviceScaleFactor: 1` |
| container vs host rendering | pictures are only compared in the container; `{platform}` keeps `linux` and native baselines apart |

Pictures are viewport or full page: pages that scroll use `full: true`, so the long Settings pages and `text200` stay readable
and small (about 2 MB per project, 20 MB in all).

## Stability proof

See "Results" in `e2e/README.md` and `coverage/README.md`: two consecutive `npm run test:visual` runs in all nine projects, no
diff, no retries.

## Finding

* **BUG-P9-01** (fixed, `BUGS.md`): the baseline of "Schedule day" at 360 px showed the pressed day chip broken into "Mo / n". Fixed
  in `schedule-page.component.less` (wrapping flex row), guarded by `sheet-layout.spec.ts`; the baseline shows the fix.
