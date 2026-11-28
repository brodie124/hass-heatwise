# The six UX issues: before and after

Pictures rendered in the Playwright container (Chromium) from the simulated Home Assistant 2026.11.2 (no hardware). Paths are relative to
`e2e/evidence/`. "Before" = `npm run evidence` on the pristine seed before the UI fixes of this run (8 screens per project); "after" = `npm run
evidence:after` on the final UI (the same 8 screens, plus `09`..`14`, the focused states below). Where the before set has no picture of the
state that shows an issue, it says so and the after picture is the evidence. Nothing is compared pixel-for-pixel here (the baselines in
`tests/visual` do that, and `coverage/visual.md` describes them).

All nine projects have both sets: `before/<project>/` and `after/<project>/` for `desktop-light`, `desktop-dark`, `m360-light`, `m360-dark`,
`m390-light`, `m390-dark`, `m412-light`, `m412-dark`, `text200`.

## 1. Mobile layout

| | desktop-light | m360-light | m360-dark / text200 |
|---|---|---|---|
| Home | `before/desktop-light/01-home.png` → `after/desktop-light/01-home.png` | `before/m360-light/01-home.png` → `after/m360-light/01-home.png` | `before/m360-dark/01-home.png` → `after/m360-dark/01-home.png` |
| Room detail | `before/desktop-light/02-room-detail.png` → `after/desktop-light/02-room-detail.png` | `before/m360-light/02-room-detail.png` → `after/m360-light/02-room-detail.png` | `before/text200/02-room-detail.png` → `after/text200/02-room-detail.png` |
| Schedule | `before/desktop-light/03-schedule-week.png` → `after/desktop-light/03-schedule-week.png` | `before/m360-light/03-schedule-week.png` → `after/m360-light/03-schedule-week.png` | `before/text200/03-schedule-week.png` → `after/text200/03-schedule-week.png` |
| Settings, rooms, backup | `before/desktop-light/05-settings.png` … `07-backup.png` → `after/…` | `before/m360-light/05-settings.png` … → `after/…` | `before/text200/05-settings.png` … → `after/…` |

**What changed:** the content now sits on one 16 px page grid (banner, signed-out screen, header, rows), nothing scrolls sideways or breaks
inside a word at 360 / 390 / 412 px or at 200 % text (the before `text200/02-room-detail.png` shows the dial value split as `20.` / `0°`, the − button
off screen and "Sched / ule"; the after picture keeps the value inside the dial with − and + below it and the "Schedule" row whole). The final
visual run also caught and fixed two last cases: the pressed day chip of the schedule editor broke "Mon" into "Mo / n" at 360 px (BUG-P9-01,
see `after/m360-light/04-day-editor-block-sheet.png` and `tests/__screenshots__/linux/m360-light/visual/screens.spec.ts/schedule-day.png`)
and the zone profile select of Edit room broke "thermostat" at 200 % text (BUG-P9-02).

## 2. Boost disabled while active, with the remaining time

* **Before:** absent. The before set only has the room with no boost running; the old behaviour (the button could be pressed again and
  restarted the boost) is described in `coverage/home-room.md`.
* **After:** `after/desktop-light/10-room-boost-active.png`, `after/m360-light/10-room-boost-active.png` (and `after/m360-dark/…`,
  `after/text200/…`); the baseline with a fixed "28 min left" is `tests/__screenshots__/linux/m360-light/visual/room.spec.ts/boost-active.png`.

**What changed:** while a boost runs the Boost button is disabled and reads "Boost · NN min left" (from the server's `ends_at`), the status line says
"Boost · NN min left", the duration picker is hidden, and Resume schedule is offered.

## 3. Tile treatment "B Tint" and the inline, smaller bold target

| | before | after |
|---|---|---|
| desktop-light | `before/desktop-light/01-home.png` | `after/desktop-light/01-home.png`, `after/desktop-light/09-home-tones.png` |
| m360-light | `before/m360-light/01-home.png` | `after/m360-light/01-home.png`, `after/m360-light/09-home-tones.png` |
| m360-dark | `before/m360-dark/01-home.png` | `after/m360-dark/09-home-tones.png` |

**What changed:** the 6 px left accent border is gone; the whole tile is tinted by its state (heat, manual, off; neutral has none) in light and dark, and
the current temperature (large) and the target (smaller, bold) share one baseline instead of the target sitting on its own line. The before home shows
the old border and the stacked target; `09-home-tones.png` shows a heating, a manual and an Off tile side by side (after only: the before seed has no
manual or Off room).

## 4. "Split at HH:MM" marker and its accessibility

* **Before:** absent for the marker itself: the before schedule pictures (`before/m360-light/03-schedule-week.png`,
  `before/m360-light/04-day-editor-block-sheet.png`) predate the control, which was a pointer-only "Add a block boundary here" zone.
* **After:** `after/desktop-light/11-split-marker.png`, `after/m360-light/11-split-marker.png` (pointer at 14:30: the control reads "Split at 14:30" and
  a marker sits at 14:30 on the strip); baseline `tests/__screenshots__/linux/m360-light/visual/schedule.spec.ts/split-marker.png`.

**What changed:** the control is named by the exact time ("Split at 14:30"), a marker on the strip shows where the boundary will go and follows the pointer or the
keyboard focus (snapped to the 15-minute grid), arrows / Page / Home / End change the time, Enter adds it, and a live region announces it (axe clean, keyboard
and screen-reader specs in `tests/a11y` and `tests/schedule/split-control.spec.ts`).

## 5. Split drawer alignment

| | before | after |
|---|---|---|
| m360-light | `before/m360-light/04-day-editor-block-sheet.png` | `after/m360-light/04-day-editor-block-sheet.png`, `after/m360-light/12-block-sheet-split-row.png` |
| desktop-light | `before/desktop-light/04-day-editor-block-sheet.png` | `after/desktop-light/04-day-editor-block-sheet.png`, `after/desktop-light/12-block-sheet-split-row.png` |
| m360-dark | `before/m360-dark/04-day-editor-block-sheet.png` | `after/m360-dark/12-block-sheet-split-row.png` |

**What changed:** the "Split at" select, its hint and the Split button now sit in one field-and-action row (the button lines up with the select; stacked full width on a
phone) and the sheet actions (Done, Delete) are one aligned action bar; before, the Split button floated beside the hint text and Delete / Done were different sizes.

## 6. Pending pulse and its reduced-motion variant

* **Before:** absent (a command in flight had no visible state; the Home | Off control kept a private flag). The before set only has resting screens.
* **After:** `after/desktop-light/13-pending-dial.png` (animated style, first frame of the pulse) and `after/desktop-light/14-pending-dial-reduced-motion.png`;
  the same for `m360-light`, `m360-dark` and `text200`. Baselines: `tests/__screenshots__/linux/m360-light/visual/room.spec.ts/dial-pending.png`,
  `dial-pending-reduced-motion.png` and `home.spec.ts/pending-mode-control*.png`.

**What changed:** while a command waits for the server the dial (and the Home | Off control, Resume all and the tile) shows a pulsing, dulled tint halo and `aria-busy`
(the picture is the first frame of the pulse); with `prefers-reduced-motion: reduce` nothing animates: the style is static (dulled tint, dashed outline and a visible
"Sending…" label, see `14-…`), so the state is never conveyed by motion alone (IR-23, IR-24).
