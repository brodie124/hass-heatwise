# Browser e2e coverage: index and totals

Playwright (Chromium) against a disposable Home Assistant 2026.11.2 with the Heatwise integration and **simulated** thermostats
(`generic_thermostat`; no Tado hardware, so nothing here is hardware verification: HV-01..HV-17 need real Tado hardware). Container mode
(the Playwright image) is the mode that counts. Harness and commands: `e2e/README.md`.

## Group coverage files

| Group (folder) | Package | Coverage file | What it covers |
|---|---|---|---|
| `tests/smoke`, `tests/harness` | p1 | [harness.md](harness.md) | sign in through HA's login page, set a target; the harness self-tests (roles, seed, HA helpers, container control, runtime `www/`, `env:reset` from the runner) |
| `tests/auth-connection`, `tests/pwa` | p3 | [auth-connection-pwa.md](auth-connection-pwa.md) | OAuth, sign-out, roles and routes (NAV, IR-13/14), connection states (ST-01..04), version skew (SW-10), service worker (SW-01..12), PWA (PWA-01..05), shell layout |
| `tests/home-room` | p4 | [home-room.md](home-room.md) | S-01 Home (tiles, tones, global mode, Resume all) and S-02 Room detail (dial, duration picker, boost, pending, layout) |
| `tests/schedule` | p5 | [schedule.md](schedule.md) | S-03 schedule editor: strips, day editor, "Split at HH:MM", block and copy sheets, save, conflict, discard guard, layout |
| `tests/settings-rooms-backup` | p6 | [settings-rooms-backup.md](settings-rooms-backup.md) | S-05 settings, S-06 room management, S-08 setup / empty states, S-09 export / import |
| `tests/presence` | p5 (geofencing) | [presence.md](presence.md) | S-01 Home Away mode and caption, S-05b/c/d away temperatures and the Presence page, driven by two seeded HA persons and an approach zone |
| `tests/ha` | p7 | [ha.md](ha.md) | Home Assistant's own frontend: config flow, Repairs, sidebar panel, entities, write budget |
| `tests/a11y` | p8 | [a11y.md](a11y.md) | axe on every screen and state, keyboard, 44 px targets, contrast, reduced motion, 200 % text, screen-reader names, not-by-colour, toasts |
| `tests/visual` | p9 | [visual.md](visual.md) | `toHaveScreenshot` baselines of every screen and key state in all nine projects |
| (all groups) | p9 | [BUGS.md](BUGS.md) | every bug and open finding of the run, and the design / doc changes needed |
| (all groups) | p9 | [spec-ids.md](spec-ids.md) | generated table: spec file -> number of tests, projects, IDs cited in the test names |
| (evidence) | p1, p9 | [../evidence/six-issues.md](../evidence/six-issues.md) | before / after pictures of the six UX issues |

Traceability: the "E2E specs" column of `TRACEABILITY.md` (root, backend rows) and `frontend/TRACEABILITY.md` (UI rows) lists, per
requirement or rule ID, the specs whose test names cite it (`npm run coverage:index -- --write` regenerates both and `spec-ids.md`).
Every test name cites the IDs it covers (the run rule), so the table can be derived and cannot drift from the specs.

## Spec -> IDs

The merged table is [spec-ids.md](spec-ids.md) (one row per spec file: tests, projects, IDs). Per-test detail (Given / When / Then and the
IDs per test) is in each group's coverage file above.

## Totals

* 51 spec files, 294 test definitions: a11y 66, auth-connection 26, ha 29, harness 6, home-room 55, pwa 14, schedule 42, settings-rooms-backup 29, smoke 1, visual 26 (a `for` over the 15 screens or over keyboard cases expands one definition into several tests per project, which is why a project runs 316 to 374 tests).
* Test runs per project (a run = one test in one project): see the table below. `tests/ha` runs in two projects, `tests/harness` in one, some
  tests of other groups run in two (below), everything else in all nine.

## Final run (container mode, nine projects)

Final run: every folder in every project with the final code, `env:reset` before each folder, three instances in parallel
(`npm run test:matrix`), after the fixes listed in [BUGS.md](BUGS.md). Runtime is the Playwright runtime summed over the folders of a
project (three instances were running at once, so single-instance times are shorter).

| Project | passed | skipped | failed | runtime |
|---|---|---|---|---|
| desktop-light | 374 | 0 | 0 | 59.6 min (10 folders) |
| desktop-dark | 315 | 14 | 1 | 22.3 min (8 folders) |
| m360-light | 359 | 3 | 0 | 38.8 min (9 folders) |
| m360-dark | 316 | 14 | 0 | 21.9 min (8 folders) |
| m390-light | 316 | 14 | 0 | 22.0 min (8 folders) |
| m390-dark | 316 | 14 | 0 | 22.3 min (8 folders) |
| m412-light | 316 | 14 | 0 | 21.9 min (8 folders) |
| m412-dark | 316 | 14 | 0 | 21.9 min (8 folders) |
| text200 | 316 | 14 | 0 | 19.1 min (8 folders) |
| **total** | **2944** | **101** | **1** | **250 min of test time** |

| Folder | desktop-light | desktop-dark | m360-light | m360-dark | m390-light | m390-dark | m412-light | m412-dark | text200 |
|---|---|---|---|---|---|---|---|---|---|
| a11y | 112/0/0 | 111/1/0 | 111/1/0 | 111/1/0 | 111/1/0 | 111/1/0 | 111/1/0 | 111/1/0 | 111/1/0 |
| auth-connection | 30/0/0 | 24/6/0 | 30/0/0 | 24/6/0 | 24/6/0 | 24/6/0 | 24/6/0 | 24/6/0 | 24/6/0 |
| ha | 38/0/0 | - | 31/1/0 | - | - | - | - | - | - |
| harness | 6/0/0 | - | - | - | - | - | - | - | - |
| home-room | 60/0/0 | 56/4/0 | 59/1/0 | 56/4/0 | 56/4/0 | 56/4/0 | 56/4/0 | 56/4/0 | 56/4/0 |
| pwa | 14/0/0 | 13/1/0 | 14/0/0 | 13/1/0 | 13/1/0 | 13/1/0 | 13/1/0 | 13/1/0 | 13/1/0 |
| schedule | 44/0/0 | 44/0/0 | 44/0/0 | 44/0/0 | 44/0/0 | 44/0/0 | 44/0/0 | 44/0/0 | 44/0/0 |
| settings-rooms-backup | 29/0/0 | 27/2/0 | 29/0/0 | 27/2/0 | 27/2/0 | 27/2/0 | 27/2/0 | 27/2/0 | 27/2/0 |
| smoke | 1/0/0 | 1/0/0 | 1/0/0 | 1/0/0 | 1/0/0 | 1/0/0 | 1/0/0 | 1/0/0 | 1/0/0 |
| visual | 40/0/0 | 39/0/1 | 40/0/0 | 40/0/0 | 40/0/0 | 40/0/0 | 40/0/0 | 40/0/0 | 40/0/0 |

**The one failure of this pass** (desktop-dark, visual, "Confirm dialog: Sign out", 34 pixels): the baseline showed `localhost:8124` (the About
URL) behind the dialog's scrim, and the instance that ran it was on port 8125. Cause in e2e code, not the product: every picture now rewrites
the instance port in text nodes before it is taken (`fixtures/visual.ts`). After the fix the visual suite ran twice more in all nine projects on two
different instances (8124 and 8125, at the same time): **360 passed, 0 failed, no diff, both runs** (18.1 and 18.3 min with two instances busy).
The table above is the pass as it ran; with that test fixed desktop-dark is 316 passed, 14 skipped, 0 failed like the other dark projects.

Before this pass the same suite was run once per project with earlier code; every failure found there is in [BUGS.md](BUGS.md) (BUG-P9-01,
BUG-P9-02 and the e2e fixes TEST-P9-1..4) and the affected folders were run again in this final pass.


Cells of the second table are passed / skipped / failed. The skips are the stated limits below (an annotation with the reason is on every
one), nothing was skipped, `.fixme`d, weakened or deleted to get a pass. Visual baselines: two consecutive full runs of `npm run test:visual`
in all nine projects, no diff (360 passed each, 13.8 and 14.6 min with a second instance running); see `visual.md`.

## Tests that run in fewer projects (and why)

| Tests | Projects | Why |
|---|---|---|
| `tests/ha/*` (6 specs) | desktop-light, m360-light | Home Assistant's own frontend is not Heatwise's UI: the dark scheme and the other widths add nothing Heatwise owns (desktop-light = HA's sidebar layout, m360-light = its narrow layout). Two real-time Repairs tests run in desktop-light only |
| `tests/harness/environment.spec.ts` | desktop-light | harness self-tests (container restarts, `env:reset`, `www/` edits) are viewport independent |
| `auth-connection/connection-states` (outage tests), `version-mismatch` (restart tests), `pwa/offline-start` | desktop-light, m360-light | they stop, freeze or restart the shared Home Assistant (a restart is about 70 s) and are viewport independent; the visual layout of the states they produce is asserted in all nine by `shell-layout.spec.ts` and the visual baselines through cheaper routes |
| `home-room`: "Controls are disabled while the connection is not live", "Timeout rolls back…" (4 x 10 s) | desktop-light, m360-light | connection state, viewport independent, 45 s |
| `home-room/boost-expiry.spec.ts` | desktop-light | a real 5-minute wait (the minimum boost), viewport independent; runs first on a freshly reset Home Assistant (SERVER-OBS-1) |
| `a11y/contrast.spec.ts` token contrast | desktop-light | reads the token file, nothing viewport or scheme specific |
| `settings-rooms-backup`: the two journeys that restart Home Assistant (Heatwise not loaded with automatic recovery, the corrupt-Store data reset) | desktop-light, m360-light | a restart is about 70 s and viewport independent; the rest of the folder runs in all nine |

Where the 14 skips of a dark / phone / text200 project come from: a11y 1 (token contrast), auth-connection 6 (outage, version restart), home-room 4
(connection-state controls, 10 s timeouts), pwa 1 (offline start), settings-rooms-backup 2 (the restart journeys). `desktop-light` runs all of them
(0 skipped, 374 passed); `m360-light` runs all but three (token contrast, the 5-minute boost expiry, and one real-time Repairs test: 359 passed, 3 skipped).

## Limits

* Chromium only: no WebKit / iOS (PWA-04, TC-06; iOS is not supported, OOS-21), no Firefox. Android Chrome is emulated by the phone
  viewports (`isMobile`, `hasTouch`), not run.
* No Android WebView / external-auth mode (WA-1, WA-2), no installed-PWA window (AUTH-02), P2 / P3 features are not in this build.
* Simulated `generic_thermostat` zones: lease / echo behaviour of the Tado HomeKit device is not exercised (HV-01..HV-17 need real Tado hardware).
* The CI job (`.github/workflows/e2e.yml`, one job per project) has not been executed.
* Screenshots are compared only in the container; the committed baselines are `linux` only.
