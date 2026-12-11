# Heatwise design system — Simple (iOS-style)

The rules for building the Heatwise redesign. If you're implementing any Heatwise screen, follow this file. Exact values are in `tokens.json`, next to this file.

## Where things are in this artifact

| File (under `project/`) | What it is |
|---|---|
| `design-system/README.md` | This file: principles, components, behaviour, copy rules |
| `design-system/tokens.json` | Every colour, type style, size, spacing, radius and step value |
| `DesignSystem.dc.html` | Visual reference sheet of the tokens and components |
| `Home.dc.html` | **Reference screen**: landing page (mode switch, room cards) |
| `HomeEdge.dc.html` | Same Home screen with every room-card state: manual sources, presence, unavailable, stale, pending, Resume all |
| `Room.dc.html` | **Reference screen**: one room (dial, override, Boost, link to schedule) |
| `Simple.dc.html` | **Reference screen**: room schedule, Repeat = Different each day (day chips, periods list) |
| `ScheduleWeekdays.dc.html` | **Reference screen**: schedule, Repeat = Weekdays & weekend |
| `ScheduleEveryDay.dc.html` | **Reference screen**: schedule, Repeat = Same every day (no day picker) |
| `SimpleEdit.dc.html` | Same schedule screen with the period edit sheet open |

The reference screens are interactive prototypes. Each `.dc.html` file holds HTML with inline styles, plus a `class Component` script whose `renderVals()` holds the state logic. If this README and a screen disagree, the screen's markup wins for layout and this README wins for rules.

Navigation: Home → (tap a room card) → Room → (tap the Schedule row) → Schedule. The Schedule screen shows one of three views depending on the room's Repeat type. Back goes up one level, and its label is the previous screen's title.

## Principles

1. **Native iOS patterns first.** Use a large title, text buttons in the nav bar, grouped inset lists, segmented controls, bottom sheets, action sheets and alerts. Don't invent a control when iOS already has one.
2. **One thing at a time.** Show one room, or one day of a schedule. Put details behind a tap, in a sheet.
3. **Say it in words; colour is a hint.** Always show the number and the state ("Heating to 22.5°"). Never rely on colour or an icon alone.
4. **Warm means heating.** Coral and warm surfaces are only for things that are actively heating, plus the accent on tappable text. Anything that isn't heating stays neutral.
5. **Flat and quiet.** Use no gradients, glows, emoji or left-border cards. Depth comes from three surface steps: canvas, then surface, then raised.
6. **Dark first, light supported.** Dark is the reference. Settings offers System / Light / Dark; `tokens.json › themes.light` swaps the colour values only.

## Colour roles

| Role | Token | Hex |
|---|---|---|
| Screen | `background.canvas` | #14120F |
| Lists, cards, track | `background.surface` | #211E1A |
| Sheet | `background.sheet` | #1C1A17 |
| Inside sheet, menus, alerts | `background.raised` | #2A2723 |
| Heating card or button | `background.heating` + 1px inset `separator.heating` | #34221B / #4A2C21 |
| Tappable text, switch on | `accent.action` | #E8896C |
| Heating lead and flame | `accent.heatingText` | #F0A085 |
| Manual / Boost chip | `accent.manual` on `background.manual` | #EBC46A / #3A3326 |
| Destructive | `accent.destructive` | #FF7B6B |
| Humidity icon | `accent.humidity` | #7FB3E0 |
| Text | primary / secondary / tertiary / caption / disabled | #F2EEE8 / #C9C2B8 / #A39C92 / #8E877E / #5C564F |

**Contrast rule:** only use `text.caption` (#8E877E) on canvas, sheet or surface. On raised, heating or manual surfaces it falls below 4.5:1, so use `text.tertiary` (#A39C92) there. Text that is disabled or purely decorative may use `text.disabled`.

**Temperature bands** colour heating periods in the schedule only: Frost ≤12° #7FB3E0 · Eco 12.5–18° #EBC46A · Comfort 18.5–21.5° #E8896C · Warm ≥22° #EE6B5C. Each period still shows its number.

## Type

- **Font:** the system font (SF Pro on iOS). Inter is only the web fallback.
- **Numbers:** every time, temperature and percentage uses tabular numerals.
- **Large title:** 34/700, letter-spacing −0.02em. One per screen, inset 20.
- **Display:** 64/300 for the dial target. 56/300 for the current temperature on a card and in the sheet.
- **Text sizes:**
  - Headline: 17/600.
  - Body: 17/400.
  - Callout: 15. The status line's lead is 15/600.
  - Footnote: 13/400 with line-height 1.4.
  - Section header: 13, uppercase, letter-spacing 0.04em, colour `caption`, inset 32.

## Layout

- **Screen:** 390 × 844 reference (iPhone). Respect safe areas; there are no fake status bars.
- **Insets:**
  - Cards and lists: 16 from the screen edge.
  - Titles: 20.
  - Section headers and footers: 32.
  - Row content: 16 inside the row.
- **Spacing:** 12 between cards, 20 between sections, 24 before a big block.
- **Touch targets:** at least 44 × 44, always.
- **Rows:** 50 standard, 52 in sheets, 56 for two-line rows.
- **Radii:**
  - 12: lists and buttons.
  - 16: room cards and the sheet's top corners.
  - 14: menus and alerts.
  - 10 and 8: segmented track and thumb.
  - Full: pills and chips.

## Components

Each item names the reference file to copy it from.

### Nav bar (all screens)
- 44 tall.
- **Left:** a back chevron plus the previous screen's title as a text link, in `accent.action`, 17.
- **Right:** a text action (Save) or an icon button (settings).
- **Save** is 17/600. It is `accent.action` when there are unsaved changes, and `text.disabled` (and disabled) when there aren't.

### Large title row (Home)
The title sits on the left and the settings icon button on the right of the same row. A red dot (`accent.destructive`, 9px, with a 2px canvas ring) on the icon means there is an alert.

### Segmented control
- **Track:** `surface`, radius 10, 2px padding.
- **Thumb:** radius 8, 36 tall.
- **Primary** (a global state such as Home / Away / Off): the selected thumb is `inverse` with `onInverse` text.
- **Secondary** (a filter or choice such as Weekdays / Weekend): the selected thumb is `selected` with `primary` text. Unselected labels are `secondary` (Home) or `tertiary` (Schedule).
- Under a primary control, add a 13pt caption saying where the state came from ("Set manually"), with an optional text action ("Use automatic").

### Room card (`Home.dc.html`)
- **Shape:** `surface`, radius 16, padding 14/16/16. The whole card is a link to the Room screen.
- **Row 1:** the room name (headline), an optional **Manual** chip, then a chevron.
- **Row 2:** the current temperature at 56/300. It is `primary` when the room has a target and `tertiary` when it's off.
- **Row 3:** the **status line**, with humidity right-aligned.
- **When heating:** the card switches to `background.heating` with the 1px inset `separator.heating`.
- **Manual rooms** get a full-width **Resume schedule** row (`accent.action`, 48 tall, top divider) below the link.

### Status line (Home cards, Room screen)
One line in this order: [Manual or Boost chip] [flame, if heating] **lead** + muted rest.

| State | Lead (bold 600) | Lead colour | Rest |
|---|---|---|---|
| Heating | Heating to 22.5° | `heatingText` | until 22:00 |
| At target | Set to 21.5° | `primary` | until 22:00 |
| Boost | Boosting | `heatingText` | until 13:45 |
| Off / away | Heating off · Off · Off while everyone's away | `tertiary` | (none, or until …) |

The rest is `caption`, or `tertiary` on heating surfaces. Manual is shown only by the chip, never as words in the line. Don't use bullets or middots to join the parts.

### Chip
26 tall, padding 0 10, pill radius, 13/600, with a 14px icon and a gap of 5. There's one variant: Manual (hand icon) / Boost, in `accent.manual` on `background.manual`.

### Humidity
A 12–13px droplet outline in `accent.humidity`, then the value (for example 48%) in `tertiary`. Keep it small and right-aligned, or after the current temperature, and don't add the word "humidity" next to it. Its screen-reader label is "48 percent humidity".

### Dial (`Room.dc.html`)
- **Shape:** 270px. A 270° arc open at the bottom, stroke 14, round caps.
- **Track and arc:** the track is `surface`. The value arc is `accent.action` when heating and `secondary` when not, and hidden when off.
- **Knob:** radius 13, `inverse` fill with a 3px canvas ring. Dragging it sets the target.
- **Range:** 5–25 in 0.5 steps. Dragging to the start of the arc gives **Off**.
- **Centre:** a small label ("Set to" / "Boost"), the target at 64/300 (`heatingText` when heating, `tertiary` for Off), then "21.6° now" plus humidity.
- **Fine steps:** − and + sit in the bottom gap of the arc as 44px icon buttons with no background, coloured `tertiary`.
- **Accessibility:** it must be a real slider: `role=slider` with value text, and the arrow keys step 0.5.

### Grouped list row
- `surface`, radius 12, height 50, padding 0 16, body 17, with a `separator.onSurface` divider between rows.
- **Navigation row:** an optional 20px tertiary icon, the label, the value in `tertiary`, then a chevron in `disabled`.
- **Menu row:** label, value, then an up/down chevron. Tapping opens a popover or an action sheet.
- **Action row:** the label alone in `accent.action` (Add heating period, Resume schedule).
- **Destructive row:** the label in `accent.destructive`, kept in its own group at the bottom.
- **Footer:** 13pt `caption`, inset 32, explaining the section (for the schedule list, only "These days currently differ. Editing here makes them all match.").

### Two-line period row (`Simple.dc.html`)
Height 56. A 10px band-colour dot, then the time range in body (07:30 – 22:00), with the duration underneath in footnote and an optional house icon + "When home". The temperature is on the right in headline, then a chevron.

### Day picker
- **Each day:** 7 round chips (48) showing M T W T F S S. The selected one is `inverse`, and a 4px coral dot marks today.
- **Weekdays & weekend:** a secondary segmented control, "Weekdays Mon–Fri" / "Weekend Sat–Sun".
- **Same every day:** no picker.

Never abbreviate to "Wkday/Wkend".

### 24-hour bar
40 tall, `surface` track, radius 10. Each heating period is a band-coloured segment with radius 6, and the selected one has a 2px inset `inverse` ring. A 2px `primary` line marks now on today. Axis labels 00 06 12 18 24 sit below it at 12pt in `caption`.

### Bottom sheet (`SimpleEdit.dc.html`)
- **Shape:** background `sheet`, top radius 16, padding 8/16/34, with a 36×5 grabber.
- **Header:** title centred, **Done** on the right (`accent.action`, 600). Changes apply live, so there's no Cancel.
- **Content order:** big value with round − and + (56, `raised`) → a times group → a settings group (switch) with a footnote caption → an actions group (Split in two, then Delete period last).
- **Dismissing:** tapping the scrim closes it.

### Switch
51×31. The track is `switchOn` / `switchOff`, with a 27px white knob. The whole row is the control (`role=switch`). The caption under the group says what happens in the current state.

### Action sheet and popover menu
- **Action sheet:** a `raised` group whose title line is 13pt `tertiary`, then items 56 tall with a coral ✓ on the current one and an optional value on the right, then a separate **Cancel** group. Use it for choices.
- **Popover menu:** 270 wide, radius 14, shadow `elevation.menu`, over `scrimLight`. It anchors under its row, and each item is a label plus a sub-line.

### Alert
270 wide, `raised`, radius 14, centred. The title is headline, the message 13pt `secondary`, and the two buttons sit side by side: the safe action on the left in `accent.action`, the destructive one on the right in `accent.destructive` at 600.

### Buttons
- **Secondary full-width** (Boost): 50 tall, radius 12, `surface`, 17/600, icon and label centred. When active it uses the heating surface, `heatingText` and a 1px heating inset, and its label flips ("Stop boost").
- **Round icon:** 56, `surface` (on canvas) or `raised` (in a sheet).

### Room-card states (`HomeEdge.dc.html`)
Name row chips sit after the name, which truncates with an ellipsis; chips never wrap.
- **Manual source** (amber Manual chip, label says where it came from): *Manual* (set in the app) · *Manual on device* (set on the thermostat) · *Found on device* (a change the app detected on the thermostat) · *Manual in HA* (set in Home Assistant).
- **Presence chip** (neutral: `background.chipNeutral`, `text.secondary`, house icon): *Arriving* (someone is heading home) or *Away*.
- **Unavailable:** current temperature becomes an en dash in `tertiary`; the status line is an amber warning icon plus amber bold **Unavailable** and muted " since 09:12". No humidity, no chips.
- **Stale reading:** the current temperature turns `tertiary`, and the humidity slot is replaced by an amber clock icon plus "14 min old" (13/600).
- **Pending change:** a pulsing 8px coral dot, then bold **Setting to 21.0°** and muted " waiting for the thermostat". The pulse stops when reduced motion is on.
- **Resume all:** when 2 or more rooms are manual, a row above the cards reads "N rooms on manual" (with the hand icon) and has a **Resume all** text button. Each manual card still has its own Resume schedule.

### Undo
- **Schedule:** an Undo icon button sits in the nav bar to the left of Save (`accent.action` when there is something to undo, `disabled` otherwise). Every edit, including a drag on the bar, is one step. Save clears the history.
- **Toast:** after Delete period or Copy to days, a toast appears above the bottom edge (`raised`, radius 14, 50 tall, menu shadow): the message on the left ("Period deleted", "Copied to 3 days") and an **Undo** text button on the right. It hides after 5 s.
- **Home:** choosing **Off** shows a "Heating off" toast with Undo for 8 s, which puts the previous mode back.

### Day bar editing (`Simple.dc.html`)
- Tap a period on the 24-hour bar to select it: it gets a 2px `inverse` ring and two drag handles (8×32 `inverse` pills with a canvas ring, 32 wide hit area, `role=slider`, arrow keys move 15 min).
- Dragging a handle moves that edge in 15-minute steps, stopping at the neighbouring periods and at 15 min length.
- Tap an empty part of the bar to add a 2-hour period at 19° centred where you tapped (it fits itself into the gap).
- Under the axis, a 13pt caption explains what to do, or shows the selected range with an **Edit period** text button that opens the sheet.

### Week overview (removed)
Removed by product decision 2026-12-11; the section described below no longer exists.

A "This week" section below the periods list: one 44-tall row per day with the day name (bold for today), a 10px mini bar with the band colours, and an amber flag on the right when something needs attention (**No heating**, or **Differs** when a day no longer matches its Weekdays/Weekend/Every day group). Rows in the group being edited get the `raised` background. Tapping a row opens that day (or its group). A legend of the bands in use sits under the card.

### Copy day to other days (Each day only)
A **Copy Monday to other days** action row under Add heating period opens a sheet: Cancel on the left, title in the middle; three shortcut pills (Weekdays, Weekend, All days; selected = `inverse`); a list of all seven days as round checkboxes (the source day is ticked, greyed and labelled "Copying from"); and a full-width coral **Copy to N days** button, disabled ("Choose days") until something is picked.

### Period sheet additions
- **Split at:** one row with the label, a − time + stepper (15-min steps, at least 15 min from either end, defaulting to the midpoint) and a coral **Split** text button.
- **Merge with previous / Merge with next:** shown only when there is a neighbouring period. The right-hand hint shows the merged range. The merged period keeps this period's temperature and presence setting.
- Order in the actions group: Split at, Merge rows, Delete period (last).

### Override length and Boost (`Room.dc.html`)
- **Changed 2026-12-11 (product decision): the "Keep this until" sheet uses a slider instead of the list of choices** (5 min to 12 h, then Next schedule change, then I change it; readout above, Apply and Cancel below). The list and the Custom stepper described in the design are replaced. The row value and status line wording are unchanged ("For 2 h 30 min", "until 15:44").
- While boosting, the Boost button reads **Stop boost** with "28 min left" in 15/400 `tertiary` beside it. It counts down; the status line still says "Boosting until 13:44". Boost length comes from Settings (30 min by default).

## Behaviour rules

- **Presence:** Home / Away / Off is global, on Home. Away turns off any period set to "Only when someone's home". Off turns everything off.
- **Manual override:** any change to a room's target (dial, −, +) makes it **Manual** and shows "Keep this until" (Next schedule change · For 1 hour · For 2 hours · I change it) plus **Resume schedule**. Manual is shown with the chip, both on the Room screen and on the Home card.
- **Boost:** 25° for 30 minutes. The chip reads "Boost", the button reads "Stop boost", and the surface is warm.
- **Heating** means current temperature < target. That's the only thing that turns surfaces warm or shows the flame.
- **Off in saved data:** the UI never shows Off blocks; Off is the gap between periods. If the backend stores explicit off blocks, convert gaps to off blocks when saving and drop them when loading.
- **Schedule editing:**
  - **Repeat:** Same every day · Weekdays & weekend · Different each day.
  - **Off:** there are no "off" blocks. Off is simply the gap between periods.
  - **Periods:** each one has start, end, temperature, "Only when someone's home", Split in two (at the midpoint, rounded to 15 min) and Delete. Add heating period puts 2 h at 19° into the largest gap.
  - **Editing a group** that has different days ("These days currently differ") makes them all match.
  - **Saving:** Save is enabled only when something has changed. Back with unsaved changes opens the Discard alert.
- **Steps:** temperature 0.5°, between 5° and 25°, and below 5° is Off. Times move in 15-minute steps.

## Copy

- **No bullets or middots** to join parts of a line; use a comma or a separate line.

- **Case:** sentence case everywhere ("Add heating period", "Resume schedule").
- **Times:** 24-hour clock with a colon (07:30, 22:00). Ranges use an en dash with spaces: "07:30 – 22:00".
- **Temperatures:** one decimal and a degree sign, no "C" (21.5°). Durations look like "14 h 30 min".
- **Words:** spell days out in full ("Weekdays", "Weekend", "Monday") or use single letters in the day chips. Never "Wkday".
- **Tone:** plain verbs: "Heating to", "Set to", "Off while everyone's away", "Turns off when everyone's away".
- **Punctuation:** curly apostrophes (’).

## Icons

Use 2px-stroke line icons with round caps and joins, in `currentColor`. Set: back chevron, row chevron, up/down chevron, settings gear, plus, minus, close, house, hand (manual), flame (filled, heating), droplet (humidity), clock (schedule), double-chevron up (boost). Icons are decorative (`aria-hidden`), and icon-only buttons need an `aria-label`. Don't use emoji.

## Accessibility checklist

- Every text colour pairing is at least 4.5:1 (see the contrast rule).
- Use real buttons, links, switches and sliders, not clickable divs.
- Every touch target is at least 44 px.
- Anything conveyed by colour also exists as text: the "Heating to" wording, the Manual chip and temperature numbers.
- The dial is operable by keyboard and screen reader (`role=slider`, `aria-valuetext`).
