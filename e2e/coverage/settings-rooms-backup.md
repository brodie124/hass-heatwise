# Coverage: settings, rooms, setup states, backup (package p6)

Screens: S-05 Settings, S-06 Room management, S-08 Setup and empty states, S-09 Backup. Simulated thermostats only;
nothing here is hardware verification. Instance `hw-bt-p6`, port 8134.

Every journey drives the UI and then asserts the server through the documented WebSocket commands (`heatwise/rooms/*`,
`settings/get`, `export`, `suggestions/list`, `schedules/get`) and Home Assistant itself (entity states, the entity
registry, the config entry, the Store file on disk). Nothing mocks Heatwise's WebSocket answers.

## Specs → IDs

| Spec | Journey | Projects | IDs |
|---|---|---|---|
| `settings.spec.ts` | Admin sees the MVP sections, room policies, the dot badge and count; Tado fallback route does not exist | all 9 | FR-521, FR-522, FR-113, FR-124, IR-13, IR-25 |
| | Non-admin and read-only users see only General + the admin note; admin routes explain themselves | all 9 | FR-521, FR-102, IR-13, IR-14, NAV-03 |
| | General: versions match `heatwise/info`, theme kept on the device, sign-out confirmation | all 9 | FR-533, FR-004, FR-508, IR-11 |
| | Household defaults: valid save (frost, boost, default policy) read back with `settings/get` and after reload | all 9 | FR-011, FR-012, FR-241, FR-215, FR-218, IR-25 |
| | Out-of-range input: inline errors, no `settings/set` frame sent (WebSocket frames observed), server unchanged | all 9 | FR-012, FR-241, IR-25 |
| | Server `invalid_setting` (another admin lowered `temp_max`) shown, form kept, nothing saved | all 9 | FR-012, FR-011 |
| | Tado lease: modes and dependent fields, interval/jitter rules inline, valid save, row value on the index | all 9 | FR-227, FR-228, FR-229, FR-012, IR-25 |
| | Room settings: override policy save, revision conflict ("changed elsewhere", Show latest, retry) | all 9 | FR-218, FR-101, FR-012, IR-14 |
| `rooms.spec.ts` | Create from a no-area prompt (Garage): pre-filled editor, room + climate entity exist, prompt and badge count follow | all 9 | FR-124, FR-113, FR-114, FR-101, FR-109, FR-542 |
| | Add room: empty/duplicate (case-insensitive) name, no zone, the integration's own entities are not offered, then create with a sensor | all 9 | FR-101, FR-103, FR-104, FR-523 |
| | Edit: rename, profile, primary write mode, sensors, zone removal persist (server) and after reload | all 9 | FR-101, FR-104, FR-106, FR-107, FR-108, FR-523 |
| | Delete → archived → Restore: confirmation (Cancel then Delete), entities removed from HA and the registry, archived view, restore keeps the **UUID**, the **entity unique_ids and entity ids** and the zones | all 9 | FR-101, FR-110, FR-111, FR-522, IR-11 |
| | Restore with a name clash, and with a thermostat that moved to another room (zones dropped, room disabled, reported) | all 9 | FR-111, FR-103, FR-104, FR-101 |
| | Split Lounge: validation, confirmation text, new room with moved zone + humidity sensor, schedule and settings copied, both climate entities in HA | all 9 | FR-125, FR-542, FR-101, FR-109, IR-11 |
| | Reorder with Move up/down (keyboard activation): server order, announcement, reload, Home follows | all 9 | FR-101, FR-522, IR-22 |
| | Revision conflict in the editor: Keep editing, Reload, Overwrite | all 9 | FR-101, FR-012, IR-11 |
| | Prompts: Choose room…, Ignore (persists, `ignored_count`), a thermostat added to HA at runtime (template climate helper, appears live), area assigned in HA re-evaluates it to "New thermostat in Study", accept | all 9 | FR-113, FR-114, FR-115, FR-124, FR-542 |
| `setup.spec.ts` | No rooms: admin (hint, Import from areas, Create room, prompts row) and non-admin texts; Import from areas creates 3 rooms with their zones/sensors/entities | all 9 | FR-528, FR-007, FR-008, FR-016, FR-124, FR-542, IR-13 |
| | Not loaded (config entry disabled in HA): setup screen, config-flow link opens, **recovers by itself** after re-enabling | all 9 | FR-528, FR-006, NAV-01 |
| | Not loaded, known non-admin: "ask an administrator", no button | all 9 | FR-528, IR-13 |
| | Entry removed (DELETE config entry): same screen, `not_loaded` on the commands | desktop-light, m360-light | FR-528, FR-006, NAV-01 |
| | Corrupt Store (file corrupted while HA is stopped): data-reset banner by role, nothing re-seeded from areas, **rebuild from the JSON export** with the same UUIDs/entities, dismissing clears the notice | desktop-light, m360-light | FR-805, FR-528, FR-802, FR-111, R-3, R-4, IR-11 |
| `backup.spec.ts` | Export: file name `heatwise-export-<date>.json`, `application/json` blob, equals `heatwise/export`, shape and exclusions of 10, no secrets/user ids, archived rooms only on request, plain-words exclusion list | all 9 | FR-801, FR-536, FR-803, IM-9 |
| | Import dry run: preview summary, `server state` identical before/after (rooms incl. archived, settings, export, config revision), also after Cancel | all 9 | FR-536, FR-802, FR-803, IM-4, IM-8 |
| | Secrets/runtime parts in a hand-edited file: warning, never stored (Store file checked) | all 9 | IM-3, IM-9, FR-803, FR-801 |
| | Re-mapping: all missing devices listed, confirm waits for every choice, map to a candidate / skip, room without zones imported disabled, entity in HA | all 9 | FR-802, IM-5, IM-10 |
| | Replace: confirmation (Cancel keeps everything), then rooms, schedule, settings, entity ids exactly as the file; removed room's entity gone, new room's entity present | all 9 | FR-802, FR-803, FR-517, IM-6, IM-8, IR-11 |
| | Merge: update by UUID, add new, others untouched, schedule updated, summary | all 9 | FR-802, FR-803, IM-6, IM-10 |
| | Invalid files: not JSON, not an object, over 1 MB, newer `format_version`, invalid schedule - messages, nothing changed | all 9 | FR-802, FR-804, IM-2, IM-3, IM-4 |

Mobile layout (UX issue 1) is guarded **inside every journey** with `expectCleanLayout` (`pages/settings-rooms-backup/layout.ts`):
no horizontal scroll, every control inside the viewport, no clipped content, short words never broken mid-word, no text squeezed
into a column. It runs at each screen state (index, general, defaults incl. errors/fixed duration/server rejection, lease in
three modes, room settings, manage rooms with prompts and with an archived room, editor new/edit/primary, split, choose-room
sheet, import-areas sheet, delete/split/conflict/replace confirmations, backup idle/preview/remap/result/refused, setup states,
data reset). No `toHaveScreenshot` baselines (the final package adds them).

Tests limited to two projects (desktop-light, m360-light), `test.skip` with the reason in the test:
* **Entry removed** and **Data reset** restart or remove the integration and need `env:reset` afterwards (about 40 s + 60 s). The
  same screens are covered in every project by the "not loaded" and "no rooms" journeys.

State between tests: each test gets a `world` fixture (`fixtures/settings-rooms-backup.ts`) that restores the server after the
test: diff restore through documented commands (purge strays, restore archived rooms, put room fields/order/schedules/settings
back, make dismissed thermostats suggestable again by an area round-trip), then an import of the baseline export, then
`env:reset`. Tests that restart HA or remove the entry call `world.requireHardReset()`.

## Bugs found

### BUG-P6-01 — an archived room opened from Manage rooms shows "Room not found" (fixed)
* **Symptom**: `/heatwise/settings/rooms/<uuid>` of an archived room (05 URL routes: "also used for archived rooms (restore view)", NAV-02)
  showed "Room not found / This room no longer exists" instead of the restore view with *Restore*.
* **Cause**: the editor loads the room with `heatwise/rooms/get`, which answers `room_not_found` for an archived room (04: "or archived
  where an active object is required"); the archived view in the editor was therefore unreachable except in unit tests with a mocked `get`.
* **Fix**: `room-editor.component.ts` looks the id up in `heatwise/rooms/list` with `include_archived` (admins only) before calling
  the room missing. Unit tests: 4 in `room-editor.component.spec.ts` (found, in neither list, non-admin, active room in the list).
* **Guard**: `rooms.spec.ts` "Delete archives a room and Restore brings back the same UUID…" opens the archived room and checks the banner.

### BUG-P6-02 — layout broke at 200 % text on every screen of this package (fixed)
* **Symptom** (`evidence/before/text200/05..08`): index rows turned into columns of single letters ("A/p/p/e/a/r…"), the theme and
  restore-mode segmented controls wrapped inside a pill, toggle labels collapsed ("Includ/e/archive/d"), room names in Manage rooms
  were vertical, suggestion-card buttons broke their labels, About values broke ("1.0./0"), the write-mode control broke.
* **Cause**: the kit's rem-based paddings, icons and trailing columns leave about 100 px for text at 200 % on a 360 px phone.
* **Fix** (own files, kit primitives only): index rows show their current value as the second line and carry no leading icon; the
  count of new thermostats is text ("2 new thermostats") next to the dot instead of a badge; theme, restore mode and write mode use
  the kit select; switch labels sit beside the switch and wrap; room rows use a container-query grid (name gets the full row at
  narrow widths, handle and move buttons under it); suggestion actions stack full width in a narrow card; About/summary rows wrap
  term and value; the Download and Choose-file buttons lost their icon (it cost a third of the label width). Existing specs were
  changed only where a control changed (segmented control → select in the general page, backup page and the editor).
* **Guard**: `expectCleanLayout` in every journey, all nine projects.

## Open bugs and observations

### HARNESS-BUG-1 — `env:reset` (`resetInstance()`) cannot run inside the Playwright container and leaves HA stopped (FIXED in p9: `lib/runtime.ts` copies the snapshot directly when `inst.inDocker`; the `hardReset` workaround is a one-line call of `resetInstance()`; guard: `tests/harness/environment.spec.ts` "env:reset restores the snapshot from the runner…")
* **Symptom**: a test that calls `resetInstance()` (the documented way to restore the seed from a test) fails in container mode with
  `Error: spawnSync docker ENOENT` **after** it has stopped HA; every later test then fails with `fetch failed`.
* **Cause**: `lib/runtime.ts` `restoreSnapshot()` → `lib/compose.ts` `inRuntimeContainer()` runs the Docker **CLI** (`docker run … sh -c cp -a`),
  which the runner image does not have (container control elsewhere uses the Engine API).
* **Workaround (own files)**: `hardReset()` in `fixtures/settings-rooms-backup.ts`: natively `resetInstance()`, in the runner (`inst.inDocker`, root,
  repo mounted) `env.stop()`, a plain `rmSync`/`cpSync` of the snapshot over `config/`, `env.start()`.
* **Suggested fix**: make `inRuntimeContainer`/`restoreSnapshot`/`takeSnapshot` do the copy directly when `inst.inDocker` is set.

### STATE-BUG-1 — a re-evaluated prompt is not shown until the list is loaded again (FIXED in p8; guards: `heatwise-store.spec.ts` "counts every suggestions event", `room-management-page.component.spec.ts` "a suggestions event with an unchanged pending_count reloads the open prompts", and `rooms.spec.ts` "Prompts" now asserts the live update without the reload)
* **Symptom**: with Manage rooms open, putting a pending thermostat into an area in Home Assistant changes its suggestion in place
  ("New thermostat: Cellar" → "New thermostat in Study: add to a room?", `add_to_room`, new `target_room_id`). The server does send
  the change (`suggestions` event, `pending_count` unchanged) and `suggestions/list` is right, but the open screen keeps the old prompt
  (its only action, "Create room", would create a new room instead of adding to Study) until it is reloaded or navigated to again.
* **Cause**: `HeatwiseStore.applyEvent` stores only `pending_count`; a `suggestions` event with an unchanged count sets an equal signal
  value, so `RoomManagementPage`'s effect never runs.
* **Suggested fix**: expose a `suggestionsChange` sequence signal like `configChange` (incremented on every `suggestions` event) and let
  the page reload on it.
* **Guard**: `rooms.spec.ts` "Prompts: …" asserts the server state and reloads the list (documented with a comment); the live
  assertion has to be added once the store fix lands.

### KIT-BUG-1 — kit list row, segmented control and toggle do not survive 200 % text on a 360 px phone (list row, segmented control, toggle and button FIXED in p8; guards: `shared/ui/kit-text-size.spec.ts`, `e2e/tests/a11y/text-scale.spec.ts` on every screen)
* `hw-list-row`: leading icon + trailing value/badge + chevron + 2 rem padding leave ~100 px for the text. Suggested fix: below ~24 rem
  of row width stack the value under the text and hide the leading icon, or let the row wrap.
* `hw-segmented-control` with 3 options (and with 2 longer ones) wraps labels inside the pill and breaks words. Suggested fix: stack the
  segments vertically below a container width (like `hw-sheet-action-bar`).
* `hw-toggle`: with projected label text the text column collapses to a few characters ("Room enable/d"). Suggested fix: `min-width: 6rem` on the
  text and `flex-wrap: wrap` on the button.
* `hw-button`: `padding-inline: 1.5rem` (3 rem at 200 %) plus an icon leaves ~130 px for the label ("Downloa/d").
* Worked around locally (see BUG-P6-02); nothing in `shared/ui` was touched.

### KIT-BUG-2 — kit select: the listbox overlay can open outside the viewport at 200 % text (FIXED in p8; guard: `e2e/tests/a11y/text-scale.spec.ts` "Select: the list opens inside the viewport and every option can be clicked", `kit-text-size.spec.ts`)
* **Repro**: `text200`, `/heatwise/settings/rooms/new`, open "Temperature (display only)": the option "Workshop sensor" is reported as
  "outside of the viewport" by Playwright and cannot be clicked. **Suggested fix**: constrain the connected overlay (`maxHeight` to the
  available space and scroll) or fall back to a bottom sheet on narrow screens.
* **Workaround in the tests**: `chooseOption` clicks when the option is on screen and uses the keyboard (IR-22) otherwise.

### KIT-BUG-3 — an alert toast stays over the list and intercepts clicks (desktop) (FIXED in p8: the page reserves the height of the toast stack; guards: `toast.component.spec.ts` "publishes the height of the toast stack", `e2e/tests/a11y/toasts.spec.ts` "A toast that stays leaves the end of the page reachable")
* After "Study could not be restored: another room already uses this name" the toast (no auto-dismiss for alerts) covers the Restore
  button of the next row; a click on the button is intercepted by `.toast` until it is dismissed. The test dismisses the toast first.
  **Suggested fix**: bottom padding equal to the toast stack height on screens with actions near the bottom, or auto-dismiss.

### OBS-P6-01 — import re-mapping offers entity ids, not names
The preview lists the candidates of `remap_required[].candidates` as raw ids (`climate.garage_thermostat`). The UI could resolve names
through `heatwise/entities/candidates`. Not changed (04 leaves the candidate shape open); the test asserts the ids.

### OBS-P6-02 — S-01's Home/Off mode control breaks at 200 % text (package p4) (FIXED in p8 with the segmented control, see home-room KIT-BUG-02)
"Home" is broken mid-word in the global-mode control on Home (visible behind the no-rooms state at `text200`). The S-08 layout checks
are scoped to this package's regions (`hw-no-rooms`, dialogs) so they do not depend on it.

### Not covered
* **Split, step 2 fails** (Retry / Undo): the failure cannot be produced through Home Assistant without racing the integration
  (the name and zone checks run before step 1). Covered by the unit specs of `split-room-page` (380 lines, unchanged).
* **Presence, paired phones, Tado fallback editor**: not part of this build (design decision); the fallback route is asserted to be "Page not found".
* **Real HomeKit/Tado devices**: simulated generic thermostats only; the `tado_homekit` profile is a stored choice here, with no hardware behaviour.

## Suite runtime
Container mode, one instance, 29 journeys: 275 test runs = 9 projects × 29 minus 14 skipped (the two HA-restarting journeys run in desktop-light and m360-light only; 7 projects × 2).
* Full run: **246 passed, 14 skipped, 1 failed in 15 min**. The failure (General at `text200`: a 16 px sideways scroll caused by the unbreakable HA address in About) was fixed (`min-width: 0; max-width: 100%` on the About and summary values) and the settings and backup specs re-run in all nine projects: 135 passed in 3 min.
* The two restart journeys take about 40 s (entry removed) and 70 s (data reset) each, including `env:reset`.
* Native runs (desktop-light, m360-light, m390-dark, m412-light, desktop-dark, text200) were used while developing and passed.
