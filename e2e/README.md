# Heatwise browser e2e (Playwright)

Browser-level tests of the bundled Angular PWA (`/heatwise/`) against a **real, disposable Home Assistant 2026.11.2**
container with the integration installed and simulated thermostats. Simulated only: no Tado hardware, so nothing here
counts as hardware verification (HV-01..HV-17 need real Tado hardware).

```
 e2e/ (this folder)                         dev/e2e/ (environment)
 ├─ playwright.config.ts   projects          ├─ docker-compose.yml     HA + `runner` (Playwright) services
 ├─ fixtures/  core fixtures + options       ├─ config-template/       configuration.yaml (thermostats, sensors)
 ├─ pages/     page objects                  └─ .runtime/<name>/       git-ignored runtime state per instance
 ├─ lib/       HA REST/WS/Docker/bootstrap       ├─ config/            mounted as HA's /config (+ COPY of the integration, www/)
 ├─ scripts/   env:up / reset / down / run       ├─ snapshot/          pristine post-bootstrap copy of config/
 ├─ runner/    container entrypoint + port fwd   └─ instance.env       generated credentials (never printed)
 ├─ tests/<group>/  specs   evidence/  screenshots
 └─ coverage/<group>.md  what each group covers, bugs found
```

## Quick start

Needs Docker Desktop (or Docker on Linux) and Node >= 22 (developed on 26). From `e2e/`:

```powershell
npm ci
npx playwright install chromium     # only for native runs (test:e2e:native / test:e2e:ui)
npm run env:up                      # build UI, start + bootstrap HA, snapshot (about 1-2 min incl. the UI build, ~1 min without)
npm run test:e2e                    # container (default): reproducible screenshots
npm run env:reset                   # back to the pristine seed (~35 s)
npm run env:down                    # remove containers, network, volumes, runtime folder
```

| Command | What it does |
|---|---|
| `npm run env:up [-- --skip-build] [-- --keep-on-fail]` | Optionally builds the UI (`frontend` `npm ci` if needed, `npm run build`, `node scripts/build-ui.mjs`), prepares the runtime folder, starts HA, onboards it, creates users/areas/entry, snapshots, leaves it running. A failed bootstrap tears itself down unless `--keep-on-fail`. |
| `npm run env:reset` | Restores the snapshot (see *Reset*) and waits until Heatwise is loaded again. |
| `npm run env:down [-- --keep-runtime]` | `docker compose down --volumes --remove-orphans` for the instance + removes the runtime folder. Idempotent, safe after a failed run. |
| `npm run test:e2e [-- <args>]` | Playwright **in the official Playwright container**, e.g. `-- --project=m360-light`, `-- tests/smoke`. |
| `npm run test:e2e:native [-- <args>]` | Same on the host's Chromium (debugging; screenshot assertions are skipped). |
| `npm run test:e2e:ui` | Native UI mode / trace viewer. `npm run test:e2e:ui:container` serves UI mode from the container on `http://localhost:8080`. |
| `npm run test:visual [-- <args>]` | The visual baselines (`tests/visual`, `toHaveScreenshot`) in the container, all nine projects. See *Visual baselines*. |
| `npm run test:visual:update` | Rewrites the changed baselines in the container (review the diff, commit). |
| `npm run test:visual:native` / `test:visual:update:native` | The same against your own `win32`/`darwin` baselines (git-ignored; never the proof). |
| `npm run test:matrix -- [--projects a,b] [--folders x,y] [--reset]` | The whole suite folder by folder and project by project (one Playwright call each, optional `env:reset` before each), one result line per call. How the full run is done within a 10-minute tool timeout. |
| `npm run evidence` / `npm run evidence:after` | Reset, then capture the "before" / "after" screenshots into `evidence/<set>/<project>/` (container only). `evidence/six-issues.md` pairs them per UX issue. |
| `npm run coverage:index [-- --write]` | Derives spec -> IDs from the test names; `--write` refreshes `coverage/spec-ids.md` and the "E2E specs" column of `TRACEABILITY.md` and `frontend/TRACEABILITY.md`. |
| `npm run typecheck` | `tsc --noEmit` over the whole folder. |
| `npx playwright show-report playwright-report/<instance-name>` | Open the HTML report / traces of a run. |

All commands honour `HW_E2E_NAME` (default `heatwise-e2e-ha`) and `HW_E2E_PORT` (default `8124`). Never 8123 /
`heatwise-dev-ha`: the harness refuses them.

### Several instances at once

Every name has its own compose project, container, network, node_modules volume, runtime folder, credentials, results
(`test-results/<name>`, `playwright-report/<name>`) and port, so worktrees (or packages) run in parallel:

```powershell
$env:HW_E2E_NAME = 'heatwise-e2e-s03'; $env:HW_E2E_PORT = '8130'
npm run env:up -- --skip-build; npm run test:e2e -- tests/s03; npm run env:down
```

Within one instance tests run **serially** (`workers: 1`): every journey mutates the same Home Assistant. Parallelism is
by instance, not by worker.

## The simulated home (seed)

`dev/e2e/config-template/configuration.yaml` + `lib/sim-data.ts` (keep in sync; env:up fails when an entity is missing).
Each thermostat is a `generic_thermostat`; its "room temperature" is `input_number.<key>_temp`, its "valve" an
`input_boolean`, its sensor `sensor.<key>_sensor`.

| Area → Heatwise room | Thermostats | Notes |
|---|---|---|
| Lounge | `climate.lounge_left_thermostat`, `climate.lounge_right_thermostat` | the **multi-zone room**; humidity sensor + window contact (`input_boolean.lounge_window_open`) |
| Study | `climate.study_thermostat` | single zone |
| Bathroom | `climate.bathroom_thermostat` | **`tado_homekit` profile**: set in bootstrap with `heatwise/rooms/update` `zones[].profile` (docs/04 rooms map; auto-detection only fires for `homekit_controller` devices, which the simulation does not have) |
| *(no area)* | `climate.garage_thermostat`, `climate.workshop_thermostat` | offered as **new-thermostat suggestions** (FR-124) |

Seed targets: all three rooms' thermostats start at 20 (the default schedule's daytime target 06:30-22:30; the night target is 17),
so rooms begin as "Following schedule" when `env:up`/`env:reset` run in the daytime (outside it Heatwise reconciles them,
FR-231/232). Journeys that need another state set it themselves. The seed also sets `detection.settle_s = 10` (documented
minimum, default 60): after every HA start Heatwise queues control commands in memory until the rooms are reconciled
(FR-233, no WS signal for it), and `HaEnv.waitReady()` (used by `container.restart/start`, `env:reset`) waits that window out.

Users (credentials generated per instance in `dev/e2e/.runtime/<name>/instance.env`, git-ignored, never printed):
`e2e-admin` (HA owner/admin), `e2e-user` (non-admin), `e2e-readonly` (`system-read-only`). HA's three default onboarding
areas (Living Room, Kitchen, Bedroom) exist but hold nothing and are not imported.

## Bootstrap (no human steps)

`lib/bootstrap.ts`, all APIs checked against the HA 2026.11.2 source inside the image: onboarding REST
(`/api/onboarding/users` → `/auth/token` → `core_config`, `analytics`, `integration`), WebSocket
`config/auth/create` + `config/auth_provider/homeassistant/create`, `config/area_registry/create`,
`config/entity_registry/update`, config flow REST (`user`, then `import_areas` with the three area ids), then
`heatwise/rooms/update` for the tado profile and a seed verification (rooms, zones, suggestions). Onboarding makes HA
queue a few cloud integrations (met, radio_browser, ...); offline they just fail harmlessly.

## Reset and teardown

* **Snapshot**: after bootstrap HA is stopped cleanly (flushes `.storage` and the recorder DB), `config/` is copied to
  `snapshot/`, HA is started again.
* **Reset** (`npm run env:reset`, `resetInstance()` from `scripts/env-reset.ts`): stop HA → replace `config/` with the
  snapshot (this also restores the runtime copy of `www/` that service-worker tests edit) → start → wait for
  `RUNNING` + `heatwise/info`. About 35 s (HA restart plus the 13 s settle wait, see below). On the host the copies run as root in a throw-away HA-image container (the files HA wrote are root-owned);
  **inside the Playwright runner** (root, repo bind-mounted, no Docker CLI) the same code copies the files directly, so `resetInstance()` also works from a test
  (HARNESS-BUG-1, guarded by `tests/harness/environment.spec.ts`). Users survive; refresh tokens issued after env:up do not (fixtures sign in anew each time).
* **Teardown** removes the compose project (HA container, network, the runner's node_modules volume) and the runtime
  folder. `env:up` also tears down after a failed bootstrap.

## Container mode (default) and native mode

Design decision: Playwright runs in `mcr.microsoft.com/playwright:v<version>-noble` so rendering is reproducible.
`<version>` is read from the **exact** `@playwright/test` pin in `package.json` (bump it there; the tag follows).

How the container reaches the app with the **same origin** as native (`http://localhost:<port>`):

* the `runner` service (compose profile `runner`, started by `docker compose run`) joins the HA project network;
* `runner/forward.mjs` listens on `127.0.0.1`/`::1:<port>` **inside the runner** and pipes to `ha:8123`. The origin is
  therefore `http://localhost:<port>` in both modes: the OAuth `clientId` is `<origin>/heatwise/` and the service worker
  gets a secure context (localhost counts);
* the whole repo is bind-mounted at `/repo`, so tests read/write the shared runtime folder (`www/` edits, snapshots) and
  results land on the host. `node_modules` is a named volume (Linux binaries; removed by `env:down`);
* `/var/run/docker.sock` is mounted; `lib/docker.ts` talks to the Docker Engine API directly (named pipe on Windows
  natively, the socket in the runner), so tests can **stop/start/restart the HA container** without a Docker CLI. Only
  the instance's own container name is ever controlled.

Snapshot paths include the platform (`__screenshots__/{platform}/{projectName}/...`): container `linux` and native
`win32`/`darwin` never collide. Native runs skip `toHaveScreenshot` unless `HW_E2E_NATIVE_SNAPSHOTS=1`; updating
snapshots outside the container is refused.

## Projects

`desktop-{light,dark}` 1280×800; `m360-*` 360×800, `m390-*` 390×844, `m412-*` 412×915 (`isMobile` + `hasTouch`,
Android-like) each in light and dark `prefers-color-scheme`; `text200` for IR-25.

**IR-25 (200 % text)**: the app sizes all text in `rem` (`frontend/src/styles/_tokens.less`), so the browser's 200 % text
size is a root `font-size: 200%`. The `textScale` project option injects `:root { font-size: 200% !important }` before
the app starts (`fixtures/context.ts`). Page zoom is deliberately not used (it changes the CSS viewport width, a
different requirement). `text200` runs at 360×800 light, where wrapping hurts most. `harness` specs run in
`desktop-light` only.

## Visual baselines

`tests/visual` holds `toHaveScreenshot` baselines of every MVP screen and the key states (40 tests, about 48 pictures per project, in all
nine projects). They are rendered in the Playwright container (**design decision: the default**), committed under
`tests/__screenshots__/linux/<project>/visual/<spec>/<name>.png` (about 2 MB per project) and compared pixel for pixel
(Playwright's default threshold, no retries). What is covered, and how each source of drift is removed (flat all-day schedule, fixed
browser clock, fixed simulated temperatures, masked server-derived times, animations disabled, reduced-motion variants), is in
`coverage/visual.md`.

```powershell
npm run test:visual                         # compare, container, all nine projects
npm run test:visual -- --project=m360-light tests/visual/home.spec.ts
npm run test:visual:update                  # rewrite baselines that changed (container only)
```

* **Updating**: change the UI on purpose, `npm run env:up` (rebuilds the UI), `npm run test:visual:update`, look at the changed images in
  `git diff --stat` / the HTML report (`npx playwright show-report playwright-report/<instance>`: expected / actual / diff), commit them with the change.
  A failing visual test is a UI change: never update a baseline to make a run green without looking at the picture.
* **Native** (`test:visual:native`, `test:visual:update:native`) compares against `tests/__screenshots__/win32|darwin`, which are git-ignored:
  a convenience for debugging on your own machine. Font rendering differs from the container, so native baselines prove nothing.
  Without `--native-snapshots` (the default `test:e2e:native`) screenshot assertions are skipped.
* A first run for a new test writes the missing baseline and fails that test once ("A snapshot doesn't exist, writing actual"); use `test:visual:update`.

## Fixtures and helpers (the core API)

Import `test`/`expect` from `fixtures` (never from `@playwright/test`). `fixtures/index.ts`:

| Fixture | Gives you |
|---|---|
| `env` (worker) | `HaEnv`: `inst`, `credentials(role)`, `login(role)` (fresh tokens), `session(role)`, `restart()`, `waitReady()` |
| `ha` | admin `ha.rest` (`state`, `requireState`, `callService`, `setInputNumber`, `setInputBoolean`, `setClimateTarget`, `makeUnavailable` → restore fn, `states`, `config`), `ha.ws` (`send`, `subscribe`, `heatwise('rooms/list', params)`, `repairsIssues()`, `createUser/Area`, `assignArea`), `ha.as(role)` |
| `container` | `stop()`, `start()`, `restart()` (waits until HA is RUNNING + Heatwise loaded), `waitReady()`, `isRunning()` |
| `runtime` | the runtime **copy** of `www/`: `read/write/remove/exists/list`, `bumpServiceWorker(suffix)` (new UI version for SW update tests). `assets/` changes need `container.restart()`; `sw.js`/`index.html` are served from disk |
| `signInAs(role)` | `Page` in a new context with fresh tokens seeded: the **fast auth path** |
| `adminPage` / `userPage` / `readonlyPage` | `signInAs` for each role, created lazily |
| `page` + `loginPage` | the default signed-out page and HA's own login page object (`openApp()`, `signInAs(role)`): the **real UI sign-in** used by the auth journey |

Auth fast path: HA `/auth/login_flow` + `/auth/token` with `client_id=<origin>/heatwise/`, written to `localStorage`
`heatwise.tokens` through `storageState` (shape = `frontend/src/app/core/auth/token-storage.ts`, `expires` in ms). Every
call is a new login → its own refresh token, so a test that signs out (revokes it) cannot disturb another.

Page objects: `pages/base.page.ts` (`BasePage`: `path`, `ready`, `goto()`, `waitUntilReady()`, `shell`) and
`pages/app-shell.ts` (`AppShell`: `main`, `heading`, `backButton`, `banner(text)` + named banners
(reconnecting/stale/unreachable/admin-notice/data-reset/version/signed-out), `toast(text)`, `loadingBar`,
`waitUntilConnected()`). The UI has no test ids: locators are roles + the externalised English strings.

## Running everything, reports and traces

The whole suite is 294 test definitions (3 046 test runs over the nine projects, 101 of them stated skips; `tests/ha` runs in two projects, `tests/harness`
in one). One instance runs tests serially, so the full run takes hours; split it by project and folder. `npm run test:matrix` does exactly
that, with an `env:reset` before every call (the boost-expiry journey needs a freshly reset Home Assistant: SERVER-OBS-1):

```powershell
npm run test:matrix -- --reset --projects desktop-light,m360-dark          # every folder in those projects
npm run test:matrix -- --reset --folders schedule,pwa --projects text200    # a few folders
npm run test:e2e -- --project=m390-dark tests/home-room                     # a single call
npm run test:e2e -- -g "Boost"                                              # by title (every title cites its IDs: -g "FR-512")
```

Several instances run in parallel (`HW_E2E_NAME` / `HW_E2E_PORT`, see above), e.g. one per half of the projects.

**Final run** (container mode, `npm run test:matrix -- --reset`, three instances in parallel, so single-instance times are somewhat shorter; the full
table by folder is in `coverage/README.md`):

| Project | passed | skipped | failed | runtime (Playwright time, summed over its folders) |
|---|---|---|---|---|
| desktop-light | 374 | 0 | 0 | 59.6 min (10 folders; `tests/ha` alone is about 23 min: real-time Repairs journeys) |
| desktop-dark | 316 | 14 | 0 | 22.3 min |
| m360-light | 359 | 3 | 0 | 38.8 min (runs `tests/ha` too) |
| m360-dark | 316 | 14 | 0 | 21.9 min |
| m390-light / m390-dark | 316 / 316 | 14 / 14 | 0 / 0 | 22.0 / 22.3 min |
| m412-light / m412-dark | 316 / 316 | 14 / 14 | 0 / 0 | 21.9 / 21.9 min |
| text200 | 316 | 14 | 0 | 19.1 min |
| **total** | **2 945** | **101** | **0** | about 250 min of test time |

(The one failure of that pass, a visual baseline that depended on the instance port, was fixed and the visual suite re-run: see `coverage/README.md`.)
The visual suite alone is 40 tests per project, about 14 min for all nine on one instance (13.0-14.6 min measured; two runs in a row, no diff).
The skips are stated limits (outage / restart journeys run in `desktop-light` and `m360-light` only), see `coverage/README.md`.

* **Reports**: every run writes `playwright-report/<instance>/` (HTML) and, for failures, `test-results/<instance>/<test>/` with a trace, the
  screenshot and `error-context.md`. `npx playwright show-report playwright-report/<instance>`, `npx playwright show-trace <trace.zip>`.
  Inside the container the report is a static folder: open it from the host.
* **Filter**: `--project=<name>`, a folder or file path, `-g <title regex>`, `--grep @critical`, `--grep-invert @slow`; tags are `@e2e`, `@critical` / `@edge`, `@visual`, `@slow`.

## Extension pattern (later packages never edit core files)

| What | Where |
|---|---|
| Specs | `e2e/tests/<group>/*.spec.ts` |
| Page objects | `e2e/pages/<group>/*.page.ts`, `extends BasePage` (or compose `AppShell`) |
| Extra fixtures | `e2e/fixtures/<group>.ts`: `export const test = base.extend<...>(...)` with `base` imported from `./index`; re-export `expect` |
| Coverage notes | `e2e/coverage/<group>.md` (spec → IDs, bugs: symptom, cause, fix, guarding test) |

```ts
// e2e/fixtures/s03.ts
import { test as base } from './index';
import { SchedulePage } from '../pages/s03/schedule.page';
export const test = base.extend<{ schedule: SchedulePage }>({
  schedule: async ({ adminPage }, use) => use(new SchedulePage(adminPage)),
});
export { expect } from './index';
```

Rules (the project's Playwright conventions + run rules): every test name cites FR-/NFR-/IR-/rule IDs; Given/When/Then doc block; tags
`@e2e` + one of `@critical`/`@edge` (+ `@visual`, `@slow`); no `waitForTimeout`, no `test.only`, no weakened assertions;
specs use page objects, never raw selectors; tests create/restore their own state (or run `env:reset`).

## Limits and notes

* Docker is required; there is no mocked-backend mode (all tests are `@e2e`).
* `generic_thermostat` is not the Tado HomeKit device: lease/echo behaviour specific to hardware is not exercised.
* `POST /api/states` (used by `makeUnavailable`) writes the state machine only; a `generic_thermostat` overwrites it on
  its next update, so always call the returned restore function or reset.
* On Linux hosts files written by HA/the runner are root-owned; the harness copies/deletes through a helper container
  (on the host) or directly (in the runner), but cleaning `test-results/` may need `sudo`.
* **Chromium only.** No WebKit / iOS (PWA-04, TC-06: iOS is not supported, OOS-21), no Firefox. Android Chrome is emulated by the phone
  viewports (`isMobile`, `hasTouch`), not run; the Android WebView / external-auth mode (WA-1, WA-2) and an installed PWA window (AUTH-02) cannot be driven.
* **No hardware.** Simulated `generic_thermostat` zones only: nothing here is hardware verification (HV-01..HV-17 need real Tado hardware).
* Screenshots are compared only in the container; the `linux` baselines are the only committed ones.
* **CI**: `.github/workflows/e2e.yml` defines the job (build UI → `env:up --skip-build` → `test:e2e` → report → `env:down`).
  It could not be executed in the environment where the harness was built, and the visual suite is part of it (`test:e2e` runs `tests/visual` too, in the container);
  the job is **untested**.
* Product findings made while building the harness are in `coverage/harness.md`.
