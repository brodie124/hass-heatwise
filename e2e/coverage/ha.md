# Coverage: Home Assistant side (package p7)

What Home Assistant's own frontend and APIs show and do for Heatwise: config flow, Repairs, the sidebar panel and the entities,
plus the server findings of wave 2. **Simulated only** (`generic_thermostat`): nothing here is hardware verification
(HV-01..HV-17 need real Tado hardware).

Home Assistant's frontend is not Heatwise's UI, so nothing Heatwise renders is under test and the dark scheme and the other
phone widths would add no coverage: every spec runs in **`desktop-light`** (HA's sidebar layout) and **`m360-light`** (HA's narrow
layout); the reason is in each test's annotation (`projects`) and in `HA_PROJECT_REASON` (`fixtures/ha.ts`). The two real-time
Repairs tests run in `desktop-light` only.

Specs: `e2e/tests/ha/`; page objects: `e2e/pages/ha/` (`ha-frontend.ts` = HA's UI, `support.ts` and `entities.ts` = API helpers);
fixtures: `e2e/fixtures/ha.ts` (`haPage(role, { app })` = a Page signed in to **HA's** frontend, `world.requireHardReset()`).

## Spec → IDs

| Spec | What it covers | IDs |
|---|---|---|
| `config-flow.spec.ts` | Adds Heatwise through Settings → Devices & services → Add integration, both steps: documented texts (prerequisite, floors hint, Tado checklist link, "2 thermostats have no area"), one pre-selected room per area with device names and sensor counts, Submit imports; rooms, zones, sensors, area ids and the two `new_room` suggestions asserted with `heatwise/rooms/list` and `heatwise/suggestions/list`. Deselect one area (its thermostats become `ignored`), deselect all (entry without rooms), nothing in an area (step 2 skipped, six `new_room` suggestions). Second entry refused (`single_instance_allowed`, REST and the UI's "only one configuration" dialog). No options / reconfigure flow. Deleting the entry removes the Store file, entities, devices, Repairs issues and the panel and writes no zone | FR-004..FR-011, FR-016, FR-124, NFR-003, NFR-005 |
| `repairs.spec.ts` | In Settings → Repairs: `tado_settings_check` (checklist, Submit clears it, a new `tado_homekit` zone raises it again); `new_climate_*` in its three texts (no area: *Create room*; existing room's area: *Add to Study*; new area: *Ignore*), only with `general.new_device_repairs_issue`; `zone_missing_*` (*Remove it from the room*, the last zone cannot be removed, *Keep waiting* dismisses); `lease_config_invalid` (via import, clears when settings are fixed); `store_version_unsupported` and `store_migration_failed` (Store file edited while HA is stopped, Heatwise does not load, CRITICAL, texts) | FR-013, FR-015, FR-113..FR-116, FR-118, FR-124, FR-229, FR-821, FR-822 |
| `repairs-unavailable.spec.ts` (`@slow`, real time, desktop-light only) | `zones_unavailable_<room>` (ERROR) for the two rooms whose thermostats are all unavailable for 5 minutes (not for the room that stays up), then `all_zones_unavailable` (CRITICAL) replacing them after another 5 minutes, cleared when a zone returns | FR-233, FR-238, 04 § Repairs |
| `panel.spec.ts` | Sidebar entry "Heatwise" → `/heatwise-panel` for admin, user and read-only (`require_admin` false); explanation + one "Open Heatwise" link (`/heatwise/`, `target=_blank`, `rel=noopener`); the link opens a new tab with `window.opener === null`; a non-admin and a read-only user opened from the panel meet "Only Home Assistant administrators…" on an admin route; `panel.js` served unauthenticated, `no-cache`, no `hass`/storage/service worker | FR-509, OQ-005, IR-13, IR-14, NAV-03 |
| `entities.spec.ts` | Catalogue (22 entities: per room climate, 3 statistics sensors, humidity disabled by default, override + heating binary sensors; one hub `select`; nothing from P2/P3), UUID unique ids and one service device per room in the room's area; climate attributes exactly the documented set and values; HA's **more-info dialog** drives the room (+ target, Mode Off, Mode Auto) and the thermostat receives each write with the admin as context user; every row of the proxy table by service call (`set_temperature`, `set_hvac_mode heat/off/auto`, `turn_on/off`, `set_preset_mode boost/none`) on the two-thermostat Lounge; range and 0.5 step refused (HTTP 400) with nothing written; an **automation and a script** created through HA's config API drive the room (context without a user); non-admin may control (write carries their user id), read-only refused; the global mode `select` in HA's UI: Off clears overrides and boost, room entities read `auto` / `hvac_action off` / target null (the accepted behaviour, docs/04 Room climate entity), statistics sensors `unknown` / 0, every thermostat off, `heat` refused, Home brings the schedule back | FR-119..FR-123, FR-217, FR-237, FR-301, FR-701, NFR-011, NFR-012, NFR-102, NFR-103, NFR-701 |
| `write-budget.spec.ts` | SERVER-BUG-1 journey: budget of 6/h used up by user writes; one Lounge thermostat drops out and returns; the user sets a target inside its settle window; it is written after the settle window | NFR-202, FR-233, FR-239 |

Python (pytest) added: `tests/test_write_writer.py` (3: user write to an unavailable / settling zone stays a user write on reconnect;
an automatic one is still deferred; `discard_pending` clears the flag), `tests/test_repairs_flows.py` (1: switching
`new_device_repairs_issue` at runtime).

## Bugs found

| ID | Symptom | Cause | Fix | Guarding test |
|---|---|---|---|---|
| **SERVER-BUG-1** (from `home-room.md`) | A user's target for a Lounge zone that had just come back from `unavailable` (inside `detection.settle_s`) was silently not applied to that valve once the hourly budget was used up: the other zone took it, the returning one stayed at its old value with `write_state: deferred` | `writer._consider` skipped the zone and only marked it `dirty`; the reconnect comparison (09 § Reconnect rule 2) later wrote it as `reconcile_write`, an **automatic** write, and `_try_defer` defers every non-user job | `ZoneRuntimeState.user_pending` (runtime-only): set when a user-initiated write is skipped because the zone is unavailable or settling; the `reconcile_write` that completes it is user-initiated (09 § Queue: "user-initiated writes are never blocked"); cleared by the next successful write and by `discard_pending` | unit `test_user_write_to_unavailable_zone_stays_user_initiated_on_reconnect`, `test_automatic_write_to_unavailable_zone_is_not_user_pending`, `test_discard_pending_clears_the_user_pending_flag`; e2e `write-budget.spec.ts` (fails without the fix: the returning thermostat stays at 24, the other is at 18) |
| **BUG-HA-1** | Switching `general.new_device_repairs_issue` on (Settings in the app, `heatwise/settings/set`) left the pending new-thermostat suggestions without their Repairs issue until the next HA start or an explicit rescan; switching it off left the issues in place the same way (FR-116 "when enabled, each suggestion should also raise a fixable Repairs issue") | `SuggestionManager._sync_issues` ran at start, after registry events and on rescan, but `HeatwiseCoordinator.settings_changed` did not call it | `SuggestionManager.async_sync_issues()`, called from `settings_changed` when the `general` group changed | unit `test_switching_new_device_repairs_issue_updates_pending_suggestions`; e2e `repairs.spec.ts` "FR-116 FR-124 …" (fails without the fix: no issue after `settings/set`) |

## Open items (nothing was decided)

### OPEN-HA-1 = SERVER-OBS-1: which automatic writes may the hourly budget defer?

Code (`custom_components/heatwise/engine/writer.py:749` `_try_defer`; the module docstring at line 35 says "Automatic = not `user_initiated`") defers **every** non-user write
once a zone has had `writes.max_per_zone_per_hour` writes in the last hour, including a schedule transition, the end of a boost or
override and a reconnect write of a dirty zone. The documents are not clear enough to pick:

* `docs/09-control-logic.md:1043`, § Queue, pacing and budgets (the "Per-zone budget" bullet): "at most `writes.max_per_zone_per_hour` (default 20)
  **automatic** writes per zone per rolling hour. When exceeded, automatic writes **(lease, preheat, re-assert)** are deferred …;
  user-initiated writes are never blocked but count towards the budget". The parenthesis can be read as a definition (only those
  three) or as examples.
* `docs/01-requirements.md:407` (NFR-202) and `docs/04-ha-integration.md:539` (`writes.max_per_zone_per_hour` ("Per-zone automatic write
  budget") say only "automatic".
* `docs/09-control-logic.md:978-991`, § Write rules → When writes happen, lists transitions, boost / override end and "Reconnect of a dirty zone … startup write of a
  missed transition … P15 re-assert" as ordinary triggers and says nothing about deferral for them; the same table calls a lease
  renewal, preheat and re-assert triggers too, so the table does not separate the two groups either.
* No OQ covers it (`docs/open-questions.md`).

Consequence today: with a used-up budget a transition or boost end is deferred for up to an hour and Heatwise reports "following
schedule" while the thermostat still holds the old target (seen in `home-room.md`). Options: (a) leave as is, (b) defer
only lease, preheat and re-assert, so transitions, boost / override ends and reconnect writes always go out, (c) something in between.
Code and docs must then say the same. **If (b) or (c) is chosen:** `_try_defer` takes the reason into account (the `WriteReason` enum
already distinguishes `transition`, `resume`, `reconcile_write`, `lease`, `lease_nudge`, `tado_fallback_reassert`); the existing
tests `test_budget_defers_automatic_but_not_user_writes` would need the new rule.

*UI (the frontend was not touched):* the snapshot carries `zones[].write_state: deferred` (docs/04) but the app does not
show it (docs/05 does not ask for it). If (a) or (c) is kept, a "deferred" hint on the room (or in the room's status line)
would make the silent case visible.

Part of SERVER-OBS-1 that **was** unambiguous and is fixed: a *user's* target must not be dropped (SERVER-BUG-1 above).

### Other notes (not bugs)

* **Repository links in HA's UI.** The "Help" link of every Heatwise dialog and the Documentation link on the integration page point to
  `https://github.com/brodie124/hass-heatwise` and the Tado checklist link to `https://github.com/brodie124/hass-heatwise/blob/main/docs/08-hardware-tado-homekit.md#tado-app-settings`
  (`manifest.json` and `const.py`; these were `<owner>/<repo>` placeholders when the run above was recorded). The config-flow test only checks the path of the checklist link.
* **Entity ids contain the area.** `climate.lounge_lounge` (HA 2026.8 naming), so tests resolve ids through the registry by `unique_id`
  (NFR-103) and never build them from names.
* The `select` offers `home` and `off` only (Away is P2); no `switch`, `device_tracker` or window sensor exists (P2/P3): asserted.
* `climate.set_hvac_mode heat` while the global mode is Off is refused with "Heatwise is switched off: set the Heatwise mode to Home
  first" (HTTP 400); `heat` during an active numeric override is a no-op. Both match `climate.py` and 04; neither is spelled out in the
  documents beyond "heat: override at the current scheduled target if the effective target is Off".

## Not covered here (and why)

| What | Why |
|---|---|
| `write_failing_<entity_id>`, `lease_renewal_failing_<entity_id>` Repairs issues | Need a thermostat that accepts the service call but never reaches the target (3 verification failures) or a failing renewal for ≥ 3 retries (30 s, 2 min, 5 min); a `generic_thermostat` always takes the write. Covered by unit tests (`tests/test_write_writer.py`, `tests/test_lease.py`, `tests/test_repairs.py`) |
| P2/P3 issues (`phone_stale_*`, `app_outdated_*`, `window_sensor_unavailable_*` …), `mirror_reauth` | Not MVP |
| `new_climate_*` "Add to <room>" and "Create room" menu for the *same* suggestion | Both menus are in the test through the add-to-room and new-area variants; "Create room <area>" for an `add_to_room` suggestion ends in `name_conflict` and is a unit test (`tests/test_repairs_flows.py`) |
| NFR-002 (YAML configuration rejected) | Home Assistant logs it and ignores the key; nothing visible in the UI or the APIs |
| Hardware behaviour (lease, echo, HomeKit) | HV-01..HV-17, real hardware |

## HARNESS notes

No harness-core file was edited. Notes for the harness maintainer:

* **HARNESS-NOTE-1: the e2e `configuration.yaml` has `default_config` but no `automation: !include automations.yaml` / `script: !include scripts.yaml`**
  (and the files do not exist), so HA's automation / script editor API (`POST /api/config/automation/config/<id>`) writes a file nobody
  loads. `entities.spec.ts` creates both files, appends the two lines to the **runtime copy** of `configuration.yaml`, restarts Home
  Assistant and hard-resets afterwards. If the template gained these lines (and two empty files), that detour (about 1 minute) goes away.
* **HARNESS-NOTE-2: server changes need a new `env:up`.** The runtime folder holds a *copy* of `custom_components/heatwise`, taken at
  `env:up`; `env:reset` restores the snapshot of that copy. After a Python change run `env:down` and `env:up -- --skip-build`
  (mentioned in the README only implicitly).
* **HARNESS-NOTE-3: `env:reset` in the runner** (HARNESS-BUG-1 in `settings-rooms-backup.md`, FIXED in p9: `hardReset` now just calls `resetInstance()`); it was worked around the same way here
  (`hardReset` in `fixtures/ha.ts`: stop, copy the snapshot over `config/`, start).
* HA's dialogs slot their header, text and buttons as light DOM of the `ha-dialog` host: scoping a locator to `role=dialog` hides them,
  `ha-dialog[open]` has no box of its own (use `toBeAttached`), and a `toContainText` on `body` does not see shadow DOM. The page objects
  encode this (`pages/ha/ha-frontend.ts`).
* The first load of HA's frontend in a fresh browser can take more than 10 s; the helpers wait up to 45 s for a real dialog or the sidebar.
* HA closes the `ha` fixture's WebSocket when the container restarts; tests that restart open `env.session('admin')` again.

## Tests limited to fewer projects

| Test | Projects | Why |
|---|---|---|
| everything in `tests/ha` | desktop-light, m360-light | HA's frontend is not Heatwise's UI, see above |
| `repairs-unavailable.spec.ts` | desktop-light | two real 5-minute waits (the documented minimum of `detection.zones_unavailable_issue_min`), viewport-independent |

## Suite runtime

Container mode, `--project=desktop-light --project=m360-light tests/ha`, one worker.

* First full run: 69 listed, **64 passed, 4 failed, 1 skipped by design** (the real-time test in m360-light), 35 min. The four failures were
  all in m360-light and were HA-UI locators, not product findings: on a narrow screen HA hides the sidebar behind "Sidebar toggle"
  (`PanelPage.revealSidebar`) and its dropdown menu animates (`MoreInfoDialog.choose` dispatches the click). After the fix the
  m360-light `panel` and `entities` specs were re-run: **15 passed**.
* Slowest files: `repairs-unavailable` 10.6 min (two real 5-minute waits), `repairs` about 5.7 min per project (every test ends with a
  hard reset, about 40 s), `entities` 2 min (the automation test restarts HA, 1.2 min).
* Regression groups (desktop-light, container mode, after the server changes): see the line at the very end.
* Unit suite: pytest **1114 passed** (+4 new), `ruff check` and `ruff format --check` clean.

Regression (desktop-light, container mode, fresh reset, server changes in place): `tests/smoke`, `tests/home-room`, `tests/settings-rooms-backup` = **90 passed, 0 failed, 16.2 min**.
