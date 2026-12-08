# Heatwise web UI (frontend)

Angular 22 workspace for the Heatwise web UI served by the integration at `/heatwise/` (docs: `docs/05-web-ui.md`,
`docs/adr/ADR-020-angular-web-ui.md`). Client-side rendering only, eager routes only, no `@angular/service-worker`
(the service worker is hand-written in `frontend/static/`), no component library other than `@angular/cdk`, and
`home-assistant-js-websocket` as the only HA runtime dependency (TC-01, TC-03, NFR-507, NFR-515).

## Commands (run from `frontend/`)

| Command | What it does |
|---|---|
| `npm ci` | Install dependencies |
| `npm run lint` | `ng lint` (angular-eslint, typescript-eslint type-checked, `@stylistic` house layout rules) then `prettier --check` on `.html` / `.less` |
| `npm run format` | `eslint . --fix` then `prettier --write` (run before lint; review the diff) |
| `npm test` | `ng test --watch=false` (Vitest through the Angular unit-test builder) |
| `npm run build` | Production build into `dist/heatwise/browser/` (`<base href="/heatwise/">`; `scripts/build-ui.mjs` moves the hashed files under `assets/`) |
| `npm start` | Dev server (no HA behind it: the first launch redirects to `/auth/authorize`) |

`package.json` `version` and `src/app/core/version.ts` (`UI_VERSION`) stay at the placeholder `0.0.0-dev`;
`scripts/build-ui.mjs` replaces it in the bundle with the (stamped) manifest version (`node scripts/check-versions.mjs`). Critical-CSS inlining is off, so the built `index.html` has no inline handlers
(the shell's CSP forbids inline scripts, 04 § Static UI serving). Nothing is put in `public/`: icons and the manifest
live in `frontend/static/`.

## Folder structure

```
src/
  index.html            base href, manifest + icon links, two theme-color metas (PWA-03), no iOS tags
  styles/               _tokens.less (design tokens, light + dark), _base.less, main.less
  app/
    app.component.*     shell: banner slot, routed screen (dimmed when not live), toast host, session screens
    app.config.ts       providers + app initializers (theme, auth init, connection start)
    app.routes.ts       composes the per-feature route files; catch-all last
    core/               app-wide services (no UI): auth, connection, api, state, cache, ui-state, theme, pwa,
                        navigation, guards, strings, format, platform, testing (fixtures)
    shared/ui/          the shared UI kit (see below); import from '.../shared/ui' only
    shell/              banner slot, signed-out screen, splash
    features/<group>/   one folder per screen package: home, room, schedule, settings, rooms, backup, setup,
                        errors (not-found, no-access: owned by p3)
```

Feature page folders are `features/<group>/<name>-page/<name>-page.component.ts`, with a `<group>.routes.ts` per group.
Screen packages replace the body of their placeholders and keep the route, selector and class name.

## Route map and placeholder components

| Route | Screen | File (under `src/app/features/`) | Class | Guard |
|---|---|---|---|---|
| `/` | S-01 Home | `home/home-page/home-page.component.ts` | `HomePageComponent` | |
| `/room/:id` | S-02 Room detail | `room/room-detail-page/room-detail-page.component.ts` | `RoomDetailPageComponent` | |
| `/room/:id/schedule` | S-03 Schedule editor | `schedule/schedule-page/schedule-page.component.ts` | `SchedulePageComponent` | unsaved changes |
| `/settings` | S-05 Settings | `settings/settings-page/settings-page.component.ts` | `SettingsPageComponent` | |
| `/settings/general` | S-05a General | `settings/settings-general-page/settings-general-page.component.ts` | `SettingsGeneralPageComponent` | |
| `/settings/room/:id` | S-05b Room settings | `settings/room-settings-page/room-settings-page.component.ts` | `RoomSettingsPageComponent` | admin |
| `/settings/defaults` | S-05c Household defaults | `settings/household-defaults-page/household-defaults-page.component.ts` | `HouseholdDefaultsPageComponent` | admin |
| `/settings/lease` | S-05e Tado manual-control timer | `settings/lease-settings-page/lease-settings-page.component.ts` | `LeaseSettingsPageComponent` | admin |
| `/settings/rooms` | S-06 Room management | `rooms/room-management-page/room-management-page.component.ts` | `RoomManagementPageComponent` | admin |
| `/settings/rooms/new` | S-06 Room editor (create) | `rooms/room-editor-new-page/room-editor-new-page.component.ts` | `RoomEditorNewPageComponent` | admin, unsaved changes |
| `/settings/rooms/:id` | S-06 Room editor (edit / archived) | `rooms/room-editor-page/room-editor-page.component.ts` | `RoomEditorPageComponent` | admin, unsaved changes |
| `/settings/rooms/:id/split` | S-06 Split room | `rooms/split-room-page/split-room-page.component.ts` | `SplitRoomPageComponent` | admin |
| `/settings/backup` | S-09 Export / import | `backup/backup-page/backup-page.component.ts` | `BackupPageComponent` | admin |
| `/no-access` | NAV-03 target of the admin guard | `errors/no-access-page/no-access-page.component.ts` | `NoAccessPageComponent` | |
| `**` | NAV-01 Page not found | `errors/not-found-page/not-found-page.component.ts` | `NotFoundPageComponent` | |

S-08 states have no route: `features/setup/not-set-up/not-set-up.component.ts` (`NotSetUpComponent`, rendered by the
shell in place of the routed screen while the UI state is NotSetUp) and `features/setup/no-rooms/no-rooms.component.ts`
(`NoRoomsComponent`, for the Home empty state). The P2/Backlog routes (history, fallback editor, presence, devices)
are not part of the table.

A route parameter binds to the component through `input<string>()` named `id` (`withComponentInputBinding`).
`APP_PATHS` (`core/navigation/app-paths.ts`) builds every URL. Routes carry only room UUIDs (NAV-06). Route titles are
read from `EN_STRINGS` when the route table is built.

## Using the pieces from a screen

### Strings (IR-18, FR-531)

One mechanism: typed objects in `core/strings/en/<section>.ts` (one file per area), assembled in `en/en.ts`, read through
the `STRINGS` token. Strings with parameters are functions.

```ts
protected readonly s = inject(STRINGS);          // template: {{ s.room.title }}  {{ s.errors.notSent(name, value) }}
```

Add keys to your own section file (`home.ts`, `room.ts`, ...); the kit owns `kit.ts`, shared text is in `common.ts`,
`errors.ts` has `forCode(code)`. A translation is another object of the same `Strings` type provided for the token.
Room, zone and device names are user data: bind them by interpolation only, never as HTML (AUTH-07, TC-05).

### API service (`core/api/heatwise-api.service.ts`)

Every method returns `Promise<ApiResult<T>>` (`{ ok: true, value } | { ok: false, error: { code, message, data } }`) and
never throws. Writes are refused with `not_live` unless the UI state is Connected (IR-08); reads need a connection.

```ts
const result = await this._api.setScheduleAsync(roomId, days, schedule.revision);
if (result.ok) { ... return; }
if (isRevisionConflict(result.error)) { const current = conflictCurrent<Schedule>(result.error); ... }
else if (isInvalidSchedule(result.error)) { const violations = scheduleViolations(result.error); ... }
else if (isUnauthorized(result.error)) { toast(this.s.errors.unauthorized); }
```

Methods: `getInfoAsync`, `getStateAsync`, `listRoomsAsync`, `getRoomAsync`, `createRoomAsync`, `updateRoomAsync`,
`deleteRoomAsync`, `restoreRoomAsync`, `purgeRoomAsync`, `reorderRoomsAsync`, `getEntityCandidatesAsync`,
`getScheduleAsync`, `setScheduleAsync`, `copyScheduleDaysAsync`, `setOverrideAsync`, `resumeRoomAsync`,
`resumeAllAsync`, `startBoostAsync`, `setModeAsync`, `getSettingsAsync`, `setSettingsAsync`, `ackNoticeAsync`,
`listSuggestionsAsync`, `acceptSuggestionAsync`, `dismissSuggestionAsync`, `rescanSuggestionsAsync`, `exportAsync`,
`importDryRunAsync`, `importAsync`. Not wrapped: P2/Backlog commands (`devices/*`, `events/list`, `boost/start_all`,
`schedules/copy_to_rooms`) and `schedules/set` with `kind=fallback` (`phase_disabled`). `heatwise/subscribe` belongs
to `ConnectionService`. Never `subscribe_entities` (DF-01). Models are in `core/api/models/`; error codes and helpers
in `core/api/api-error.ts`.

### State store (`core/state/heatwise-store.ts`)

Signals filled from the `heatwise/subscribe` snapshot and its `room_state` / `global_state` / `config` /
`suggestions` / `notice` events (or from the offline cache, `source() === 'cache'`): `rooms`, `orderedRooms`,
`global`, `user`, `isAdmin`, `canControl`, `unit`, `timeZone`, `integrationVersion`, `pendingSuggestions`,
`dataReset`, `notices`, `lastNotice`, `configChange` (refetch what `what` / `ids` name), `hasOverride`,
`roomsWithOverride`, `receivedAt`, `source`, `roomById(id)`. The store never computes targets or ends (IR-01).

### Optimistic commands (`core/state/room-command.service.ts`, IR-06 / IR-07 / FR-515)

```ts
await this._commands.submit(room.room_id, {
  optimistic: target,                                         // shown at once via optimisticValue(roomId)
  send: () => this._api.setOverrideAsync(room.room_id, target, end),
  onRollback: error => this._toast.show({ message: this.s.errors.notSent(room.name, value), tone: 'alert' }),
});
```

One command in flight per room, a newer value replaces any waiting one, rollback on failure, `ERR_CONNECTION_LOST`
or after 10 s, never an automatic retry. The result's `room_state` replaces the optimistic value in the store.
Template reads: `commands.optimisticValue<number>(id)`, `commands.isSending(id)`. Debounce (IR-03) and the dial
are the screens' job.

### UI state and banners (`core/ui-state/`)

`UiStateService.state()` is one of `booting | loading | connected | stale | reconnecting | unreachable | not-set-up |
signed-out | version-mismatch`. `controlsLive()` is true only when Connected: use it to disable every control
(IR-08, FR-526). `isDimmed()` drives the dimmed look. `BannerService.banner()` picks the single banner by ST-02
priority; the shell renders it in the one banner slot. Screens do not render connection banners.

### Connection, auth, cache, service worker

`ConnectionService` (started by an app initializer) runs: auth init -> `GET /api/heatwise/version` -> compare
`integration_version` with `UI_VERSION` (`version-guard.ts`) -> `heatwise/subscribe` with `ui_version`
(`resubscribe: false`; after every reconnect the version check runs first) -> ping every 30 s while visible, visibility
re-check (ST-04), reconnect handling. `AuthService` implements AUTH-01..07 (own token key `heatwise.tokens`,
`limitHassInstance`, NAV-04 cleanup, cross-tab sign-out) and the external-auth seam for the P2 Android WebView
(`core/auth/external-auth.ts`: interface, feature detection, in-memory tokens). Sign out with
`ConnectionService.signOutAsync()` after `DialogService.confirmAsync` (IR-11, text in `s.auth`).
`SnapshotCacheService` keeps the display snapshot in IndexedDB (`heatwise` / `snapshot`), isolated by HA URL and user.
`ServiceWorkerService` registers `/heatwise/sw.js` (scope `/heatwise/`), checks for updates (SW-06), shows the
"updated" toast (SW-09) and runs the forced update (SW-10).

### Unsaved changes, guards, navigation

- `UnsavedChangesService.setDirty(key, dirty)`: an editor reports its draft state. It defers the "updated" reload
  (SW-09) and the forced reload (11 rule 5), and arms the `beforeunload` prompt (NAV-09).
- `unsavedChangesGuard` (`canDeactivate`): the component exposes `unsavedChangesKey`; the guard asks "Discard changes?"
  with the destructive confirm. Already wired on the schedule and room-editor routes.
- `adminGuard` (`canActivate`): waits for the role, sends non-admins to `/no-access` (NAV-03). The server enforces.
- `NavigationService.goBackAsync(parentUrl)` (NAV-07, used by `hw-page-header`) and `replaceQueryParamsAsync(params)`
  for day / range switches without history entries (NAV-10).
- `OverlayHistoryService` (kit): dialogs and sheets push one history entry so Back closes them (NAV-08). Await
  `closedAsync(ref)` before navigating after closing one.

### Theme

Tokens (`--hw-*`) in `src/styles/_tokens.less`: seven state colours `heat cool comfort off manual alert stale` plus
`-soft` tints, neutrals, typography, spacing, radii, `--hw-tap: 48px`. Light is the default; dark follows the system or
`data-theme` on `<html>`. `ThemeService.setPreference('system' | 'light' | 'dark')` stores the per-device choice and
updates the theme-color metas. `temperatureScaleColor(target, min, max)` gives the cool-to-comfort scale for schedule
blocks. Contrast (text, soft tints, dimmed values, schedule blocks, graphics) is asserted by `theme-contrast.spec.ts`;
`--hw-stale-opacity` is 0.85 because dimmed muted text must stay at 4.5:1, and a dimmed screen is dimmed once
(`.hw-dimmed-root`, `_base.less`). Never use HA styles or variables (TC-01).

### Shared UI kit (`src/app/shared/ui/`, import from `shared/ui`)

Screens reuse these and never rebuild them. Selectors are `hw-*`.

- Display: `hw-icon` (37 stroke icons, `IconName`), `hw-spinner`, `hw-progress-bar`, `hw-skeleton`, `hw-empty-state`, `hw-chip`, `hw-tile`,
  `hw-list-row`, `hw-banner`.
- Actions: `hw-button` (primary / secondary / text / danger, `icon`, `loading`), `hw-icon-button` (required `label`),
  `hw-link-button` (a real `<a>` that looks like a button, for "go to <page>" such as the NAV-01 / NAV-03 Home link),
  `hw-file-button` (opens the file picker, emits the `File`).
- Inputs (all work with reactive forms `formControl`): `hw-toggle`, `hw-checkbox`, `hw-segmented-control`,
  `hw-select` (CDK listbox), `hw-text-field` (text / number), `hw-form-field` (label, hint, error slot with
  `control`, `errors`, `serverError`, plus the `hwFormControl` directive), `hw-stepper` (− / value / + with a polite value text).
- Layout: `hw-page-header` (`heading`, `subtitle`, `backUrl`, trailing actions), `hw-sheet-header`.
- Services: `ToastService.show({ message, tone, action, durationMs })` (the shell hosts `hw-toast-host`),
  `DialogService.open(...)` / `confirmAsync({ title, message, confirmLabel, destructive })` (destructive confirms
  never take the initial focus, IR-11), `BottomSheetService.open(...)`, `OverlayHistoryService`.
- Not in the kit (screen packages own them): dial, duration picker, schedule strips.

Accessibility rules the kit already follows and screens must keep: 48 px targets, visible focus, labels on icon-only
controls, state never by colour alone (icon or text), polite live regions (assertive once for "unreachable").

## Conventions

House style follows the project's Angular conventions (signals, `inject()` into `private readonly _x`, `@if` / `@for`, 2 spaces,
single quotes, 120 columns, unbraced lone `if` on the next line, array literals one element per line). ESLint enforces
what it can (`npm run format` applies it). Selector prefix `hw`. No `any`, no floating promises. Never `[innerHTML]`
or a security-bypass call; no lazy routes; no CDN or third-party requests.

Rule audits that read the source tree (TC-05, DF-01, TC-03, TC-01, IR-20/24/25, FR-531, no generic controls in
screens, no P2/P3/Backlog UI) live in `src/app/audit/`; the app-level smoke test (real `App`, real router, fake
`home-assistant-js-websocket` connection) is `src/app/app.smoke.spec.ts`. `TRACEABILITY.md` maps every UI-side
requirement and rule to its files and specs.

Tests are Vitest specs next to the code; `describe` / `it` names cite FR- / NFR- / IR- / NAV- IDs of `docs/01` and `docs/05`.
Shared fixtures: `core/testing/fixtures.ts`.

## Spec gaps this package had to decide (see the commit message)

- `04 § Subscription events` names events and payloads but not the wire envelope: `core/state/subscription-events.ts` is the
  single place that parses it (`{ type | event, data }` or the payload next to `type`).
- Error `data` (`violations`, `current`, `integration_version`) is read from `error.data`.
- `RoomSummary` fields in the snapshot are not defined in 04, so snapshot rooms are typed as `RoomState`.
- The JS bridge global name is a design proposal (`heatwiseBridge`) until 06 fixes it.
- FR-507's local-login link is limited to the hint text: whether `getAuth` can use a `skip_oidc_redirect` URL is
  Unverified (05 AUTH-04).
