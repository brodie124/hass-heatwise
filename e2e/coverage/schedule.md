# S-03 Schedule editor: browser e2e coverage (package p5, redesigned in p7)

Simulated Home Assistant 2026.11.2 only (no Tado hardware): nothing here counts as hardware verification.
Instance `hw-bt-p5` (port 8133). Specs in `e2e/tests/schedule/`, page objects in `e2e/pages/schedule/`, fixture in
`e2e/fixtures/schedule.ts` (`serverSchedule`: seeds a known week through the real `heatwise/schedules/set`, reads the
stored schedule back with `schedules/get`, the room state with `state/get`, restores the original afterwards).
Nothing in Heatwise's WebSocket is mocked; the one "server rejection" test gets a real `invalid_schedule` from Home
Assistant (see below).

## Spec to IDs

All specs run in all nine projects (desktop-light/dark, m360/m390/m412 light/dark, text200) unless noted.

| Spec | Test | IDs |
|---|---|---|
| `navigation.spec.ts` | Repeat follows from the days: Same every day, Weekdays & weekend, Different each day | S-03, FR-518 |
| | Choosing a Repeat view is view-only: nothing becomes unsaved | S-03, 05 § S-03 Repeat |
| | The week overview lists seven days; a row opens that day without a history entry | S-03, NAV-10, FR-518 |
| | A day without periods is flagged "No heating" | S-03, FR-518 |
| | Switching days adds no history entry; Browser Back after picking a day leaves the schedule in one step | NAV-10, S-03 |
| | Browser Back closes the period sheet; the copy sheet | NAV-08, FR-518, FR-519 |
| | Back arrow after a deep link replaces the entry with the room | NAV-07, S-03 |
| | Back arrow after in-app navigation uses `history.back` | NAV-07, S-03 |
| | A non-admin gets the read-only schedule (no handles, disabled periods, no gaps, no Add period, Save or Copy) | IR-13, FR-208, P4, S-03 |
| `day-editor.spec.ts` | Dragging a handle snaps to 15 minutes and stops at the neighbours; saved schedule read back | FR-518, SCH-3, SCH-4, IR-20 |
| | The arrow keys move a handle in 15-minute steps and stop at its neighbours | IR-22, FR-518, SCH-3 |
| | 00:00 and 24:00 are fixed: the first start and the last end cannot be moved | FR-518, SCH-2 |
| | Tapping a period selects it and "Edit period" opens its sheet | FR-518, S-03, NAV-08 |
| | A gap on the bar adds a 2-hour period at 19 degrees; "Add heating period" fills the largest gap | FR-518, S-03 |
| | Split at adds a boundary; neighbours stay separate until a Merge row is pressed; saved | FR-518, SCH-7, S-03 |
| | Delete period leaves a gap that is stored as an off block; the toast Undo restores it | FR-518, SCH-2, S-03 |
| | Period sheet: - / + and the start and end steppers edit the draft; there is no Off toggle | FR-518, IR-04, IR-05, SCH-5, SCH-6 |
| | The temperature stepper stops at the room range | IR-04, IR-05, SCH-5 |
| | Copy to Weekdays / Weekend / All days replaces those days in the draft; Save stores exactly those days | FR-519, S-03 |
| | A copy can be undone until the schedule is saved | FR-519, S-03 |
| `split-control.spec.ts` | Split at names the time, steps by 15 minutes and splits there | issue 4, FR-518, IR-16, SCH-4 |
| | The split time cannot get closer than 15 minutes to either end | issue 4, SCH-3, SCH-4 |
| | A full day (24 periods) offers no more splits | SCH-1, FR-518, issue 4 |
| `presence-block.spec.ts` | Turning "Only when someone's home" off persists as an ignores-presence period | FR-518, SCH-8 |
| | A new period defaults to "Only when someone's home" on | FR-518, SCH-8, 05 § S-03 |
| `save.spec.ts` | Save stores the whole schedule once and confirms it | FR-518, FR-519, SCH-1 |
| | Editing the current period moves the zone `climate` target in HA | FR-518, FR-231, 09 Schedule edits |
| | An `until_resumed` override survives a schedule edit; resuming applies it | 09 Schedule edits, 09 Override semantics |
| `conflict-and-discard.spec.ts` | Two tabs: Reload (server untouched); Overwrite (server stores the second draft, revision +1) | 04 revision_conflict, FR-518 |
| | Server change under an open draft: Keep editing, banner, Resolve | 04 revision_conflict |
| | Back arrow asks "Discard changes?"; Discard leaves, nothing saved; Keep editing stays | NAV-09, IR-11, FR-520 |
| | Back arrow, Keep editing, back arrow again, Discard | NAV-07, NAV-09, IR-11 |
| | Browser Back, Discard leaves; Keep editing stays | NAV-08, NAV-09, IR-11, FR-520 |
| | Undo takes back the unsaved edit and Save is disabled again | FR-519, FR-520 |
| | Closing the tab raises `beforeunload` | NAV-09, IR-11 |
| `invalid-schedule.spec.ts` | Real `invalid_schedule` (SCH-5) flagged "Has a problem" in the week overview, draft kept, fix and save | FR-520, 04 invalid_schedule, SCH-5 |
| `layout.spec.ts` | Week view fits, no sideways scroll | IR-25, IR-19, issue 1 |
| | Day bar fits; handles never leave the viewport | IR-25, IR-22, issue 1 |
| | A period row shows its range and temperature whole | IR-23, IR-25, issue 1 |
| | Period sheet fits; **Split is aligned with its stepper** (bounding boxes) | issue 5, IR-20, IR-25 |
| | Copy-to sheet fits | IR-25, IR-20, issue 1 |

The redesign (design system v1.1) replaced the old drag strip, the boundary handles, the "Split at" marker, the block sheet's Off toggle and
the day-editor history entry (the `?day=` deep link stays, see "The ?day= deep link opens on that day"); the tests for those were rewritten for the day bar, the period sheet and the Repeat views, or removed with the behaviour
(the `hoverSplitAt`, `splitAt`, `splitControl`, `splitMarker`, `readout` and `allDaysButton` stubs are gone from the page object).

Unit specs (Vitest, beside the code, see `frontend/TRACEABILITY.md` "Redesign"): `split-control.spec.ts` (split time and 24-period cap),
`sheet-layout.spec.ts` (kit rows and action bars in the period and copy sheets), `sheets.spec.ts`, `strips.spec.ts` (day bar), and under
`model/` the `periods`, `schedule-model` specs (periods from blocks, Off as gap, Repeat views).

## Server-side rejection: how it is produced (no mocking)

The editor cannot build an invalid schedule, so a rejection needs a real change underneath an open draft. While the
draft has a 24 °C block (valid at the time), `heatwise/settings/set` lowers `general.temp_max` (and `boost_temp`, which
must stay inside the range) to 20 °C. Home Assistant then answers the Save with `invalid_schedule`
(`{day: mon, index: 1, rule: SCH-5}`). Settings are restored in `finally`. No WS frame rewrite was needed.

## Bugs found and fixed in my files

| # | Symptom | Cause | Fix | Guard |
|---|---|---|---|---|
| 1 | Issue 4: "Add a block boundary here": "here" unclear, pointer-only (`aria-hidden`, `tabindex=-1`) | The add zone computed the time from the click and showed nothing | Control named "Split at HH:MM" + a marker on the strip at that exact time (follows the pointer, snapped; keyboard focus shows it too); Left/Right/Page/Home/End change the time, Enter adds; a live region announces; described by a hint | `split-control.spec.ts` (unit), `split-control.spec.ts` (e2e: marker centre vs `xOf(time)` within 1 px, name, resulting boundary on screen and in HA) |
| 2 | The editor let a day grow to 25 blocks, which the server rejects (SCH-1: 1 to 24 blocks) | `splitPoints` had no limit | `MAX_BLOCKS_PER_DAY`; a full day offers no split anywhere (strip control disabled with the reason, block sheet select disabled) | unit specs + e2e "A full day offers no more splits and 24 blocks are accepted" |
| 3 | Issue 5: Split button not aligned with the "Split at" select | one-off flex row with `align-items: flex-end` | `hw-field-action-row` + `hw-sheet-action-bar` (also in the copy sheet) | `layout.spec.ts` bounding boxes (see KIT-BUG-1) |
| 4 | Issue 1: day chips overflow by 18 px at 200 % text | 7 labels in a segmented control cannot fit | wrapping grid of `hw-chip` toggles (`repeat(auto-fit, minmax(4.5rem, 1fr))`), pressed chip shows a check | layout e2e (text200) + unit |
| 5 | Issue 1: the time flag (`.readout`) clipped at the strip ends (`translateX(-50%)`) | centred on the boundary regardless of its width | the flag shifts by its own percentage (`translateX(-<p>%)`) and has `max-width: 100%` | layout e2e (flag inside the viewport at 00:15 and 23:45, boundary and split flags) + unit |
| 6 | Issue 1: block labels cut off (nowrap, 60-minute threshold is about 14 px at 360 px) | a minutes threshold ignores the real width and font size | container queries per block / segment hide the label when it cannot fit (works at 200 % text); the accessible name stays | layout e2e "label only when it fits" + unit |

## Findings fixed in fix round 1 (shared files, approved)

| ID | Where | Symptom | Cause | Fix | Guard |
|---|---|---|---|---|---|
| KIT-BUG-1 | `shared/ui/field-action-row` | The action button sat 2 px above the select's control box on wide layouts (stacked layouts were exact) | `hw-form-field`'s subgrid has `row-gap: var(--hw-space-1)` while `.row` had `row-gap: 0`: the 4 px difference was added as 2 px margin to the subgrid's items only, not to the action | `.row { row-gap: var(--hw-space-1); }` | `layout.spec.ts` Split alignment (desktop projects); unit: `layout-primitives.spec.ts` "gives the row the same row gap as the field" |
| NAV-BUG-1 | `shared/ui/overlay` (+ `app.config.ts`) | On the schedule opened by deep link, back arrow, "Discard changes?", **Discard**: the screen did not change | The guard runs while the router's navigation is pending and opens a dialog (a history entry). Closing it pops that entry with `history.back()`. The popstate reached the router, which treated it as a new navigation, **cancelled the pending one** (`switchMap`) and skipped itself (same URL). Debugged with a log of `pushState`/`replaceState`/`popstate` in the browser | `OverlayHistoryService` hides the pop of its own entry from the router (`stopImmediatePropagation` while `_suppressed > 0`). Listeners on the window run in registration order (also with the capture flag, in this Chromium), so the service is built **first** by an app initializer, before the router registers its listener | `conflict-and-discard.spec.ts` (back arrow, Discard; back arrow, Keep editing, back arrow, Discard); unit `overlay-history.service.spec.ts` (own pop hidden from other listeners, the user's Back not), `app.config.spec.ts` (initializer order) |
| NAV-BUG-2 | same | Browser Back with edits, **Keep editing**: the dialog opened a second time | Same cause: the pop of the dialog's entry (the browser had already moved to the previous URL) was seen by the router as a navigation to that URL, which ran the guard again | same fix | `conflict-and-discard.spec.ts` (browser Back, Keep editing) |
| NAV-BUG-3 | `core/navigation`, `app.config.ts` | NAV-07: after Room, Schedule (in-app), the back arrow replaced the entry instead of `history.back()` | `NavigationService` counts navigations from its constructor, but was first injected by the page header of the target page, after that navigation had started, so `_depth` stayed 0 | an app initializer injects it before the router starts | `navigation.spec.ts` (in-app back arrow); unit `app.config.spec.ts` |

Known limit of the guard dialog after a browser Back (not changed): the browser has already moved to the previous entry when
the dialog opens, so pushing the dialog's entry drops the forward entry; after Keep editing the router puts the schedule URL
back on the previous slot. The user stays on the screen with the draft; the entry in front of it is the one before the
previous page. Not tested (the e2e journey checks URL, draft and dialog); a fix would need the guard to step forward
before it opens the dialog.

## Open findings

| ID | Where | Symptom | Cause (as far as found) | Suggested fix | Test |
|---|---|---|---|---|---|
| KIT-BUG-1b (fixed in p8; guard: `layout-primitives.spec.ts` "hw-select and hw-text-field are the field themselves", `tests/schedule/layout.spec.ts` Split alignment; the local `display: contents` workaround is removed) | `shared/ui/select`, README § 4 | README example (`hw-form-field` around `hw-select`) renders two labels; `hw-select` already is a field, and as a child of the row its host is a plain block so the subgrid does not reach its field | `hw-select`'s `:host` is `display: block` | local workaround kept: `hw-field-action-row hw-select { display: contents }` in `block-sheet.component.less`; better: `hw-select`/`hw-text-field` `:host { display: var(--hw-field-host-display, block) }` and a README example with `hw-select` directly in the row | `layout.spec.ts` Split alignment |
| KIT-BUG-2 (fixed in p8; guard: `toast.component.spec.ts` "a toast that appears under a resting pointer ... is not held", `e2e/tests/a11y/toasts.spec.ts` "A pointer resting under a new toast does not hold it") | `shared/ui/toast` | At 200 % text a toast covers header and toolbar controls (Undo, day chips) for its 5 s, and hovering it pauses the timer, so a pointer resting where it appears keeps it for ever | toast placement and hover-pause | place the toast clear of the toolbar, or do not pause on hover at that size | the copy/undo tests move the pointer away (`waitForToastsGone`) |
| UX-1 | `boundary-strip` | At 360 px a block shorter than about 7 h cannot be tapped on the strip, and two boundaries less than 48 px (about 3 h) apart shadow each other (the later handle covers the earlier handle's centre) | IR-20 48 px hit areas on a 328 px strip with a 15-minute grid | the Blocks list under the strip reaches every block (used by the tests); suggestion: shrink a handle's hit area to half the distance to its neighbours (min 24 px) | `day-editor.spec.ts` tap and drag tests use the wide block / far boundary and say why |

No SERVER-BUG and no HARNESS-BUG against the integration was found. Two harness notes: the runner cannot delete
`e2e/test-results/<name>` while a Windows shell (or the file pane) has it open, so remove it from the host first;
`env:reset` restores the snapshot's UI copy, so a rebuilt UI needs `env:up` again (or copying `www/` into both
`config/` and `snapshot/` as this package did between runs).

## Projects and runtime

All journeys run in all nine projects. Nothing is limited to fewer projects: none restarts or stops Home Assistant.

## Results (container mode, all nine projects)

Fix round 1 final run: `tests/schedule` + `tests/smoke`, all nine projects: **405 passed, 0 failed** (18 minutes, one worker). That is the
44 schedule tests x 9 = 396 runs plus 9 smoke runs. Nothing was skipped, weakened or deleted. (Before the round: 358 pass, 38 red from
NAV-BUG-1/2/3 and KIT-BUG-1, now all fixed above.)

The earlier intermittent miss of "Saving an edit to the current block moves the zone target" had a cause, found with the instance
at night: a fresh instance carries a startup-reconciled override ("manual found on device", until the next block) that keeps the zone
at its target whatever the schedule says. The first test to need the schedule to drive the zone failed whenever that override was still
active. The test now resumes the override and waits for it to clear; the assertion is unchanged. Not a missed engine write.

Further observations while testing (no test is red because of them):

- Toasts (KIT-BUG-2, `shared/ui/toast`): at 200 % text a toast covers header and toolbar controls (Undo, day chips) for its 5 s, and
  hovering it pauses the timer, so a pointer resting on the spot where the toast appears keeps it for ever. The tests move the pointer away.
- Stepper after the room range changed (a block above the new maximum): the first Lower step clamps to the new maximum at once.
  Reasonable; the invalid-schedule test is written for it.
- Rapid key presses on a boundary can outrun change detection (the strip reads its input before the parent has re-rendered), so the
  e2e keyboard tests assert the value after every key. Human key repeat is slower; not treated as a bug.

Suite runtime: about 18 minutes for 405 runs in one instance (workers: 1); the longest are `A copy can be undone` (14 s: three
toast time-outs) and the override journey (about 10 s).

Checks at the end: `npm run format`, `npm run lint`, `npm test` (72 files, 866 tests), `npm run build`; repo root
`node scripts/build-ui.mjs`, `node scripts/check-versions.mjs`, `node --test scripts/test/` (89 tests) pass; `npm run typecheck` in `e2e/` passes.
