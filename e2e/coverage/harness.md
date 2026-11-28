# Coverage: harness (package p1)

Simulated thermostats only; nothing here is hardware verification.

## Specs → IDs

| Spec | Projects | IDs |
|---|---|---|
| `tests/smoke/sign-in-and-set-target.spec.ts` (sign in through HA's login page as admin → home lists the 3 rooms → open Study → raise the dial one keyboard step → UI shows the new target → `climate.study_thermostat` has it) | all 9 | AUTH-01, FR-123, FR-211, FR-105, IR-01, IR-03, IR-04, IR-06 |
| `tests/harness/environment.spec.ts` roles | `desktop-light` | FR-102, IR-13 |
| … seed (rooms, Lounge 2 zones, Bathroom `tado_homekit`, suggestions, Repairs) | `desktop-light` | FR-007, FR-104, FR-107, FR-124 |
| … HA helpers (move temperature, make unavailable, window contact) | `desktop-light` | FR-108, FR-118 |
| … container stop/start/restart keeps an override | `desktop-light` | FR-213 |
| … runtime `www/` copy edited, repo untouched | `desktop-light` | SW-01, SW-05 |
| `evidence/capture.spec.ts` (was `before.spec.ts` in p1; screenshots only, not a baseline; `$HW_EVIDENCE_SET` = `before` / `after`) | 8 evidence projects + `text200` | S-01, S-02, S-03, S-05..S-08 |
| `evidence/focus.spec.ts` (p9: the focused states of the six UX issues, `after` set only) | 8 evidence projects + `text200` | S-01, S-02, S-03, FR-510, FR-512, FR-518, IR-06, IR-09, IR-24 |
| `tests/harness/environment.spec.ts` "env:reset restores the snapshot from the runner…" (p9) | `desktop-light` | HARNESS-BUG-1, FR-107 |

Before images: `evidence/before/<project>/{01-home,02-room-detail,03-schedule-week,04-day-editor-block-sheet,05-settings,06-room-management,07-backup,08-setup-empty-state}.png`
for desktop (1280), m360, m390, m412 in light and dark, plus `text200` (IR-25 evidence). Rendered in the Playwright container
on the pristine seed after `env:reset` (rooms follow their schedule; Lounge shows humidity; the admin notice banner is the
`tado_settings_check` Repairs notice).

## Product findings (not fixed here; harness owns no product files)

### BUG-H-01 — IR-25: layout breaks at 200 % text on room detail and elsewhere (open)
* **Symptom** (`evidence/before/text200/*.png`, 360×800): the dial value wraps mid-number (`20.` / `0°`) and spills out of
  the arc; the room-detail content is wider than the viewport (the `−` button is off-screen left, `+` at the edge, the
  screenshot is 420 px wide for a 360 px viewport); the `+`/`−` buttons are covered by the arc so a tap on `+` is
  intercepted (`<svg class="arc"> subtree intercepts pointer events`); the `Schedule` row label breaks mid-word
  (`Sched`/`ule`), `Boost 30 min` wraps; the `Home` segment label overlaps its check icon. IR-25 requires "tiles wrap; the
  dial value stays inside the dial".
* **Repro**: `npm run evidence` and open `evidence/before/text200/02-room-detail.png`, or open `/heatwise/room/<id>` with
  `:root { font-size: 200% }` at 360 px wide.
* **Suspected files**: `frontend/src/app/features/room/temperature-dial/temperature-dial.component.less` (fixed arc size vs
  rem value text), `frontend/src/app/features/room/room-detail-page/room-detail-page.component.less`,
  `frontend/src/app/shared/ui/list-row/*` and `segmented-control/*`.
* **Harness consequence**: the smoke journey changes the target with the dial's arrow keys (IR-22) instead of tapping `+`, so
  the journey still runs in `text200`; the layout bug is **not** hidden, it is open here and in the evidence images.
* **Guarding test**: none yet (belongs to the wave-3 accessibility package); do not mark it fixed without one.

### BUG-H-02 — "Administrators only" page has no level-1 heading (open, low)
* **Symptom**: opening `/heatwise/settings/rooms` as a non-admin shows `heading "Administrators only" [level=2]` and no `<h1>`
  (every other screen has one in its page header). The shared `hw-empty-state` renders the heading as `h2`; the not-found page
  likely behaves the same.
* **Repro**: `tests/harness/environment.spec.ts` "Roles…" opens it as `userPage`; read the page's aria snapshot.
* **Suspected file**: `frontend/src/app/shared/ui/empty-state/*` (heading level) used by `features/errors/no-access-page`.
* **Harness consequence**: `pages/evidence/screens.ts` `RoutePage.ready` waits for a heading of any level.

### BUG-H-03 (candidate, untriaged) — an app override can be lost across a restart that comes right after it (FR-213, FR-232)
* **Observation** (two probes on the same seed, 21:0x UTC): 
  1. Study following its schedule (override `null`, thermostat 20): `heatwise/rooms/override/set` target 22 `until_resumed`,
     stop HA at once, start → override 22 kept, thermostat 22 (as FR-213 requires).
  2. Study carrying a *reconciled* "Manual – found on device" override of 19 (the thermostat was seeded at 19 while the schedule
     said 20): the same command; one second later `state/get` shows the app override 22 but the thermostat still 19 (write
     pending); stop HA at once, start → the app override is gone and Heatwise shows the *reconciled* override 19 again
     ("Manual – found on device").
  FR-213 says overrides persist and survive restarts; FR-232 says a restored override is kept when a zone differs at
  reconciliation. Cause not investigated (Store flush on stop vs. reconciliation replacing the restored override).
* **Repro**: seed a thermostat that differs from its schedule, `env:reset`, then in `tests/harness`-style code call
  `ha.ws.heatwise('rooms/override/set', {room_id, target: 22, end: {type: 'until_resumed'}})`, `container.stop()`,
  `container.start()` and read `heatwise/state/get`.
* **Harness consequence**: the seed starts every room at its schedule target, and the FR-213 harness test waits until the
  thermostat holds the new target before stopping HA (a state, not a sleep). The bug is not guarded by a failing test here.

### OBS-H-04 — no "reconciled" signal; commands in the first minute after a start are held in memory only (FR-233)
* After every HA start a room is "not reconciled" for `detection.settle_s` (default 60 s) and control commands are queued in
  memory and applied afterwards (docs/04, 09). The WS contract exposes no flag for it, and a command given during that window
  does not survive a stop (observed: `override/set` right after `env:reset` returned `override: null`, nothing applied, and
  was lost on the next restart). The harness seeds `detection.settle_s = 10` (documented minimum) and `HaEnv.waitReady()`
  waits the window out after every start. A "reconciled" field on `RoomState` would let tests poll instead.

### OBS-H-05 — generic_thermostat ignores its restored state when `target_temp` is configured
* Harness-side finding: the dev config's `target_temp:` makes the simulated thermostat boot at that value on every HA start,
  so any restart looked like "the device changed while HA was down". The e2e template has no `target_temp`; env:up sets targets
  with `climate.set_temperature` and they survive restarts like a real device's setpoint.

### Notes (expected behaviour)
* The admin notice banner (notice-specific text, e.g. "Check your Tado settings so Heatwise can control your thermostats.") is
  shown on admin screens except Home (the settings-button dot covers it) and the notice's own destination page (the Tado
  notice leads to settings/lease). The `tado_settings_check` Repairs issue exists because the seed has a `tado_homekit`
  zone (docs/04 § Repairs).
* On desktop (1280) the app renders a centred ~640 px column (same layout as a phone); no desktop-specific layout exists in the MVP.
