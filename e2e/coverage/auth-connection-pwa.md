# Coverage: auth, connection states, service worker, PWA (package p3)

Simulated thermostats only; nothing here is hardware verification (HV-01..HV-17 need real Tado hardware).
Real Chromium with real service-worker support (the in-app browser could not register workers, so SW behaviour had never
been verified in a browser before this package). Instance `hw-bt-p3` on port 8131.

## Specs → IDs

Projects: "all 9" = desktop-light/dark, m360/m390/m412 light/dark, text200. "2" = `desktop-light` + `m360-light`
(reason in the last section).

| Spec | Test (short) | Projects | IDs |
|---|---|---|---|
| `tests/auth-connection/sign-in-and-out.spec.ts` | First sign-in through HA's login page with the app's own client; OAuth params stripped via `replaceState`, no history entry; tokens under `heatwise.tokens` for `<origin>/heatwise/`, `hassTokens` untouched; HA lists the refresh token | all 9 | AUTH-01, FR-504, FR-505, NAV-04, FR-534, NAV-11 |
| | Reload after sign-in stays signed in, code not replayed | all 9 | NAV-04, AUTH-01 |
| | Sign-out: dialog text (Authentik session stays), Cancel keeps session, confirm revokes the token at HA, wipes `heatwise.tokens` and the IndexedDB snapshot, shows "You were signed out", reload does not redirect | all 9 | AUTH-05, FR-508, IR-11, ST-01 |
| | Sign in again from the signed-out screen (top-level login, new tokens) | all 9 | AUTH-01, AUTH-05, FR-505 |
| | Two tabs, one context: sign-out in tab 1 → tab 2 shows "You signed out in another tab." with no redirect, refresh token revoked once | all 9 | AUTH-06, AUTH-05, FR-508 |
| `tests/auth-connection/auth-errors.spec.ts` | Refresh token deleted at HA while the app is open → SignedOut, no automatic redirect, tokens cleared, reload stays | all 9 | ST-01, FR-506, AUTH-05, 05 SignedOut |
| | Callback URL with a code the app never requested → params cleaned, ends signed out, no loop | all 9 | NAV-04, AUTH-01, FR-504 |
| | App framed by a same-origin page never navigates the frame to the login; server sends `X-Frame-Options: SAMEORIGIN` | all 9 | AUTH-01, FR-505, NFR-513 |
| `tests/auth-connection/permissions-and-routes.spec.ts` | Non-admin Settings hide the admin sections (admin sees them) | all 9 | IR-13, FR-521, FR-529 |
| | Non-admin opening each of 5 admin routes sees the "No access" page ("Administrators only" + the rule text) with a link Home (no silent redirect) | all 9 | NAV-03, IR-13, FR-534 |
| | Server rejects `heatwise/settings/set` from a non-admin with `unauthorized` | all 9 | IR-14, NFR-011 |
| | Unknown route → "Page not found" + link Home; unknown room UUID → "This room no longer exists" | all 9 | NAV-01, NAV-02, FR-534 |
| | Non-admin can control Study (dial enabled); `system-read-only` user sees "View only" and a disabled dial | all 9 | IR-13, FR-529 |
| `tests/auth-connection/connection-states.spec.ts` | HA stopped mid-session: Reconnecting (after the silent period) → Unreachable with Last updated + Retry; values stay, dimmed, dial disabled; Retry while down keeps tokens; HA started → recovers with no reload, dial works and a new target reaches `climate.study_thermostat` | 2 | ST-01, ST-02, ST-03, FR-506, FR-524, FR-526, IR-08 |
| | Returning from the background (>60 s) while HA is frozen (`docker pause`) → Stale "Updating…" + Last updated, dial disabled; HA thawed → Connected | 2 | ST-04, FR-527, FR-526, IR-08, ST-03 |
| | Returning from the background with a healthy connection settles on Connected | 2 | ST-04, FR-527 |
| | Heatwise config entry disabled in HA → NotSetUp (setup text, no banner, no starting screen); entry enabled → app recovers by itself | 2 | 05 NotSetUp, FR-528, IR-08 |
| `tests/auth-connection/version-mismatch.spec.ts` | **Real skew, UI older**: runtime `manifest.json` version 1.0.1 + HA restart while the app is open → "Updating Heatwise…", then "Reload to update" + Reload, dial disabled, no reload when nothing to fetch; new worker + Reload button → at most one more forced-update reload, `heatwise.reloadedFor`=1.0.1, no loop over 12 s; server guard: endpoint answered "1.0.0" by a route mock, real server 1.0.1 → `ui_version_mismatch` refused, banner, no room data | 2 | 11 rules 5-7, SW-10, FR-814, FR-815, FR-526 |
| | **Real skew, UI newer**: manifest 0.9.0 + restart → "Updating Heatwise…" then "Restart Home Assistant to finish updating Heatwise", read-only, no reload in 12 s | 2 | 11 skew before restart, OQ-023, SW-10, FR-814, FR-526 |
| `tests/auth-connection/shell-layout.spec.ts` | Layout guard (no sideways scroll, nothing outside the viewport, no clipped or mid-word-broken text, ≥48 px targets): signed-out screen; not-found + administrators-only; version banners (version endpoint route-mocked, extra fast route); Unreachable banner with cached rooms (WebSocket refused: network cut); update toasts; sign-out dialog | all 9 | AUTH-03, AUTH-04, NAV-01, NAV-03, 11 skew, SW-10, FR-524, ST-03, SW-09, IR-11, NFR-505, NFR-502, IR-25, UX issue 1 |
| `tests/pwa/manifest-and-install.spec.ts` | Manifest id/start_url/scope `/heatwise/`, name Heatwise, standalone, `no-cache`, no secrets | all 9 | PWA-01, PWA-02, PWA-05, FR-502, NFR-513 |
| | Every icon loads with the declared type and natural size; maskable 192/512 exist | all 9 | PWA-02, FR-502 |
| | index.html: manifest link without `crossorigin`, light+dark theme-color, no `apple-*` tags, `<base href="/heatwise/">` | all 9 | PWA-03, PWA-04, FR-502 |
| | Chromium (CDP `Page.getInstallabilityErrors`, `getAppManifest`, `getAppId`): no installability errors | all 9 | FR-502, PWA-01, SW-01, FR-503 |
| `tests/pwa/service-worker.spec.ts` | One registration, scope `/heatwise/`, script `/heatwise/sw.js`, nothing waiting; the registering page is NOT controlled (no `clients.claim`), the next load is | all 9 | SW-01, SW-07, FR-503 |
| | Cache name `heatwise-ui-1.0.0-<8 hex>` equals the name embedded in the served worker | all 9 | SW-02, 11 rule 1 |
| | Precache = index + manifest + every icon + every JS/CSS asset of the served build, equal to `PRECACHE_URLS`; everything `index.html` references is in it; no third-party URL in the shell | all 9 | SW-03, FR-503, TC-02, TC-03 |
| | Shell/asset/navigation come from the worker (`fromServiceWorker()`), `/api/heatwise/version`, `/.well-known/…`, `/auth/token` come from the network; no `/api`, `/auth`, `/.well-known` entry in any cache; version endpoint `no-store` | all 9 | SW-04, SW-05, NFR-512, NFR-013 |
| | New build (runtime `sw.js` changed) + page back from >1 h hidden → app asks for the update (SW-06), new worker activates at once, "Heatwise was updated" + Reload, running page not reloaded, old and stale `heatwise-ui-*` caches deleted, foreign cache kept, Reload loads the new worker | all 9 | SW-06, SW-07, SW-08, SW-09, FR-813, FR-814, FR-816, 11 rules 3-4 |
| | "Updated to 1.0.0" once after a version change | all 9 | SW-09, FR-816 |
| | `sw.js`, `index.html`, manifest, deep link `no-cache`; hashed asset long max-age; missing asset 404 | all 9 | SW-01, 11 rule 2 |
| `tests/pwa/offline-start.spec.ts` | HA container stopped, controlled page with a cached snapshot, app reloaded: (1) black-holed network: cached rooms from the worker within its 4 s navigation timeout + start-up; (2) failing connection (`setOffline`, HA still stopped): cached shell + rooms + "Home Assistant unreachable" **in under 2 s, measured in the browser**; then dial disabled, still signed in, deep link starts, HA started → recovers | 2 | SW-11, SW-04, NFR-510, FR-524, FR-525, 11 rule 8, ST-01 |
| `tests/pwa/kill-switch-and-privacy.spec.ts` | Kill-switch worker built by `node scripts/build-ui.mjs --kill-switch --root <temp root>` served as `sw.js`: deletes every `heatwise-ui-*` cache, unregisters itself, open page not reloaded; app works without a worker; restoring the normal worker registers and caches again | all 9 | SW-12, FR-503, FR-816, 11 rule 3 |
| | No request of the page or its worker to another host while using Home, a room, Settings, an unknown route | all 9 | TC-03, NFR-509 |

### Offline start measurement (SW-11 / NFR-510)

Measured in the browser (`performance.now()` from navigation start, `MutationObserver` on the DOM) and cross-checked with the
runner's wall clock from `page.reload()` to the visible banner. Container runs (Playwright container, Chromium, HA container stopped):

| Network behaviour | Cached rooms visible | "Home Assistant unreachable" banner | Runner wall clock |
|---|---|---|---|
| connection fails at once (`setOffline`, HA stopped) | **29-42 ms** | **29-42 ms** | 49-72 ms |
| HA stopped, host not answering (black hole; container mode) | 3998-4045 ms (the worker's 4 s navigation timeout) | 7.9-9.2 s (WebSocket connect timeout) | 4.0-4.1 s to rooms |
| native Chromium, connection refused | ~25-30 ms | ~25-30 ms | 45 ms |

The < 2 s requirement (SW-11) holds when the connection fails at once; for a black-holed host it is OPEN-P3-01.

## Bugs found

### BUG-P3-01 — forced update (SW-10) can miss a worker that already took over (FIXED)
* **Symptom**: with a newer integration (UI older) and a newer `sw.js` available, SW-10's "update, wait for the new worker to
  activate (≤ 10 s), reload once" sometimes did nothing: the page waited 10 s and showed "Reload to update" although the new
  worker was already active; `heatwise.reloadedFor` stayed unset. Reproduced in the container run of
  `version-mismatch.spec.ts` (in the same step the route-mocked probe, which is timed differently, passed).
* **Cause**: `forceUpdateAsync` waited for a `statechange` to `activated`. The new worker installs while the socket is still
  being set up (`register()` starts the update, the version check comes later), so it can be active (and, for a controlled page,
  already the page's `controller`, `controllerchange` fired) before the wait starts or before `registration.update()` returns.
  No state change is left to wait for.
* **Fix**: `core/pwa/service-worker.service.ts` remembers `controllerchange` and also treats "an active worker that is not the
  page's controller" as activated, checked when the wait starts and again after `update()` returns.
* **Guarding tests**: unit `service-worker.service.spec.ts` ("reloads when the new worker had already activated…", "…already took
  over the page (controllerchange)…", "an active worker that already controls the page is not a new version"); e2e
  `version-mismatch.spec.ts` (the loop-guard step asserts the single forced-update reload and the `heatwise.reloadedFor` flag).

### BUG-P3-02 — toast text squeezed to one letter per line at 200 % text (IR-25) — kit bug, worked around locally (the kit is fixed in p8, the workaround is removed, see KIT-01)
* **Symptom** (360 px, `text200`): "Heatwise was updated · Reload" rendered as a column of single letters; the Reload button
  text wrapped letter by letter (`Reload` split over 6 lines).
* **Cause**: `shared/ui/toast/toast-host.component.less` `.toast` is a non-wrapping flex row (icon + message + action +
  dismiss); at 200 % text the buttons take all the width. The kit's banner already wraps (`flex-wrap`), the toast does not.
* **Fix here (workaround, see KIT-01)**: `app.component.less` lets the toast row wrap (`:host ::ng-deep` on the kit's own
  classes, with a comment to remove it once the kit is fixed).
* **Guarding test**: `shell-layout.spec.ts` "Update toasts fit the viewport" (layout probe's *broken word* check; a mutation
  check with the workaround disabled made it fail with `"Reload" is split over 6 lines`).

### BUG-P3-03 — banner not on the page grid (UX issue 1) (FIXED)
* **Symptom**: the sticky banner spanned the full viewport width (0..360 px, its border cut at the screen edge) while page
  content sits on the 16 px gutter.
* **Fix**: `app.component.less` insets the banner slot by `--hw-gutter` (only while a banner exists).
* **Guarding test**: `shell-layout.spec.ts` banner checks (outside-viewport check) in all projects.

### BUG-P3-04 — signed-out screen hangs at the top of the viewport (UX issue 1) (FIXED)
* **Fix**: `shell/signed-out/signed-out.component.less` centres the screen vertically with the page gutter.
* **Guarding test**: `shell-layout.spec.ts` "Signed-out screen fits the viewport".

### BUG-H-02 (from the harness notes) — error pages have no level-1 heading (FIXED)
* **Fix**: `features/errors/*` render a `hw-page-header` (the page's h1: "Page not found" / "No access"; "Administrators" does not fit one line at 200 % text in an h1, so the h2 under it carries "Administrators only", which `tests/harness` also looks for) and the explanation
  as the empty state's heading.
* **Guarding tests**: unit `features/errors/errors-pages.spec.ts`; e2e `permissions-and-routes.spec.ts` and `shell-layout.spec.ts`
  locate the h1 through `AppShell.heading`.

### OPEN-P3-01 — SW-04 (4 s navigation timeout) vs SW-11 (offline start < 2 s) conflict when Home Assistant does not answer (open, decision needed)
* **Observation** (container mode, HA container stopped; the stopped host does not refuse, it just does not answer, like a
  powered-off machine on a LAN): the page reloads from the worker only after the worker's 4 s network-first timeout: cached rooms
  appear after **4.04 s**, the "Home Assistant unreachable" banner after about **9 s** (WebSocket connect timeout). When the
  connection fails at once (refused, or no network: Playwright `setOffline`) the same start takes **42-72 ms** to banner and rooms
  (native refused connection: ~25-45 ms).
* **Why open**: `docs/05` SW-04 fixes "network-first with a **4 s** timeout" and SW-11 requires "start offline in **under 2 s**
  when the shell is cached". Both cannot hold for a black-holed network. Both numbers are marked "design proposals" in 05, but 05 is
  normative and this package must not pick between them. `frontend/static/sw.js` is unchanged (`NAVIGATION_TIMEOUT_MS = 4000`).
* **Options**: (a) lower the navigation timeout to about 1.5 s (a slow network then also gets the cached shell, which
  is still correct because the shell is complete and versioned); (b) keep 4 s and serve the shell at once when the app's last
  session ended Unreachable (the page tells the worker). 
* **Tests**: `offline-start.spec.ts` asserts the documented mechanism (rooms from the cache within 4 s + start-up, i.e. < 6 s) and
  the SW-11 < 2 s start with a failing connection; the black-hole numbers are printed and attached as test annotations.

### Observed, not in this package's files
* **OBS-P3-01** (home screen, p4): the global-mode segments "Home" / "Off" measure 158×44 px (< 48 px, NFR-502/IR-20) at 360 px.
  Found by the layout probe while it scanned the whole page; the shell tests scope the probe to the banner/toast/dialog.
* **OBS-P3-03** (settings, p6 / list-row kit): at 200 % text the Settings rows are squeezed ("Appearance" one letter per line, the
  "Manage rooms" label reported hidden by Playwright). The role test therefore checks the admin rows with `toBeAttached`.
* **OBS-P3-02** (kit dialog): at 200 % text the confirm dialog is taller than the phone; it scrolls inside itself
  (`overflow: auto`), so both buttons stay reachable. The layout test scrolls them into view. A confirm dialog that keeps its
  action row pinned would be better UX (kit).

## KIT-BUG / HARNESS-BUG / SERVER-BUG

* **KIT-01 (fixed in p8; guard: `shared/ui/toast/toast.component.spec.ts` "the toast row wraps and its message keeps a minimum width", `e2e/tests/a11y/toasts.spec.ts`; the `app.component.less` workaround is deleted)** `shared/ui/toast/toast-host.component.less` — symptom: BUG-P3-02. Repro: dispatch the page's `controllerchange`
  event at 360 px / 200 % text (or show any toast with an action). Suggested fix: `.toast { flex-wrap: wrap }` and
  `.message { flex: 1 1 10rem; min-width: 0 }`. Worked around in `app.component.less` (can be deleted after the kit fix).
* **KIT-02 (fixed in p8; guard: `shared/ui/kit-text-size.spec.ts` "pins the action row to the bottom of the scrolling dialog", `e2e/tests/a11y/text-scale.spec.ts` "Sign-out confirmation: both answers stay reachable")** `shared/ui/dialog` confirm dialog at 200 % text (OBS-P3-02): the action row is now sticky.
* **HARNESS**: none blocking. Notes: (a) `HaFreezer` (docker pause/unpause through `engine()`), `RuntimeGuard`, the
  kill-switch build and the probes are inside this package's fixtures/pages; (b) the core `signInAs` pages share no
  `waitUntilReady` for signed-out states, so `SignedOutPage`/`ErrorPages` were added here.
* **SERVER-BUG**: none found. Verified server behaviour: `Cache-Control: no-cache` on `sw.js`, `index.html`, manifest and deep
  links; `no-store` on `/api/heatwise/version`; long `max-age` on hashed assets; 404 for a missing asset; `X-Frame-Options:
  SAMEORIGIN`; `ui_version_mismatch` on `heatwise/subscribe`.

## Not covered here (and why)

* Sidebar panel `/heatwise-panel` + `static/panel.js` (FR-509): needs the HA frontend session; belongs with the wave-3 HA-side
  package. `scripts/test/panel.test.mjs` covers the file itself.
* An archived room ("<name> was deleted" + Restore, NAV-02 second half): needs a room deleted in HA first; rooms belong to the
  room/settings packages.
* Android WebView / external-auth mode (WA-1, WA-2): no wrapper in this harness.
* AUTH-02 (installed PWA out-of-scope login pages): needs an installed PWA window, which Playwright cannot drive.
* Real `ERR_CONNECTION_LOST` timing of the 3 s silent period is asserted only as "appears within 20 s" (the silent period itself
  is a unit-test concern: `ui-state.service.spec.ts`).

## Tests limited to desktop-light + m360-light

`connection-states`, `version-mismatch` and `offline-start` stop, freeze or restart the shared Home Assistant (a restart is
about 70 s) and are viewport independent; they carry a `test.skip` with that reason in other projects. The visual layout of the
states they produce (banners, Unreachable with cache, toasts, signed-out) is asserted in all 9 projects by
`shell-layout.spec.ts` through cheaper routes (version endpoint answered with another version, refused WebSocket).

## Suite runtime

Container mode (`npm run test:e2e`, one worker, instance `hw-bt-p3`), all measured on the same machine while three other
packages ran their own instances:

* `tests/auth-connection tests/pwa`, all 9 projects: **346 passed, 49 skipped (the stated 2-project limits), 12.4 min**. Of that, the
  restart/stop tests (`connection-states`, `version-mismatch`, `offline-start`) take about 5.5 min per limited project.
* Per project without those: about 20 s for `tests/auth-connection` (+ `pwa`) specs that do not touch the container.
* After the final error-page change the affected specs (`permissions-and-routes`, `shell-layout`, plus `tests/harness` and
  `tests/smoke` of the harness package) were re-run in all projects: 158 passed, 3.4 min.
* Native desktop-light for development: about 1 min without the restart tests.
