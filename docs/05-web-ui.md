# 05 – Web UI

## Summary

This document specifies the **web UI**: the static, Tado-like web app that the integration serves at `/heatwise/` and that runs in two hosts: a browser or installed PWA, and the Android app's WebView. The HA sidebar panel is link-only: it shows an "Open Heatwise" button that opens `/heatwise/` in a new browser tab and never embeds the app ([OQ-005](open-questions.md#oq-005)). It defines every screen, with text wireframes, the URL routes and navigation, the interaction rules (debounce, optimistic updates, steps and limits, permissions, accessibility, visual direction), the UI states (loading, stale, reconnecting, unreachable with cached read-only data, signed out, version mismatch, and the per-room states), how the UI authenticates against HA with `home-assistant-js-websocket`, the PWA manifest, the mandatory service worker scoped to `/heatwise/`, which WebSocket commands each screen uses, and phasing. The UI is a **thin client**. All control logic, effective-target computation and persistence live in the integration ([04](04-ha-integration.md), [09](09-control-logic.md)). The UI renders server state, sends user intents, and never computes heating behaviour itself. [DC-3](design-constraints.md#dc-3) is the governing decision ([ADR-006](adr/ADR-006-bundled-pwa-and-panel.md)).

## Related documents

- [00 – Overview](00-overview.md#glossary): glossary. Terms such as *room*, *zone*, *block*, *override*, *effective target*, *global mode* and *paired device* are used exactly as defined there.
- [01 – Requirements](01-requirements.md): FR-5xx (web UI) and FR-7xx (history) trace to this document.
- [02 – Architecture](02-architecture.md): UI ↔ integration data flow.
- [03 – Tado app analysis](03-tado-app-analysis.md#ux-principles-carried-into-heatwise): UX patterns carried into this UI.
- [04 – HA integration](04-ha-integration.md): [WebSocket commands](04-ha-integration.md#websocket-commands) (authoritative names, parameters and permissions), [Store schema](04-ha-integration.md#store-schema), [Entities](04-ha-integration.md#entities), [Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel), [API version endpoint](04-ha-integration.md#api-version-endpoint), [New-device detection](04-ha-integration.md#new-device-detection).
- [06 – Android app](06-android-app.md): [Wrapper architecture](06-android-app.md#wrapper-architecture), [Pairing](06-android-app.md#pairing) (QR payload), [Native extras](06-android-app.md#native-extras).
- [07 – Auth and networking](07-auth-and-networking.md): owns all security facts ([Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc), [Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle), [Threat model](07-auth-and-networking.md#threat-model)).
- [09 – Control logic](09-control-logic.md): [Schedule model](09-control-logic.md#schedule-model), [Override semantics](09-control-logic.md#override-semantics), [Override policies](09-control-logic.md#override-policies), [Effective target computation](09-control-logic.md#effective-target-computation), [Presence and away](09-control-logic.md#presence-and-away), [Window handling](09-control-logic.md#window-handling), [Preheat](09-control-logic.md#preheat).
- [10 – Resilience and backup](10-resilience-and-backup.md): [JSON export format](10-resilience-and-backup.md#json-export-format), [Failure modes](10-resilience-and-backup.md#failure-modes).
- [11 – Updates and versioning](11-updates-and-versioning.md): [API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake), [UI cache updates](11-updates-and-versioning.md#ui-cache-updates).
- Research: [auth.md](research/auth.md) (item 8), [ha-internals.md](research/ha-internals.md) (static paths, panels, service workers, recorder), [tado-app.md](research/tado-app.md) (feature catalogue), [android.md](research/android.md) (WebView).

---

## Design principles

These principles come from [DC-3](design-constraints.md#dc-3) and the [Tado UX principles](03-tado-app-analysis.md#ux-principles-carried-into-heatwise). Every screen must follow them.

1. **One primary control per screen.** The home screen shows temperatures, room detail shows the dial, and everything else is in Settings.
2. **Release-to-commit.** A value is sent when the user lets go, never while dragging ([Interaction rules](#interaction-rules) IR-02).
3. **Contextual actions.** Resume, Resume all and prompts appear only when they apply.
4. **Defaults over questions.** Every override ends by default as the room's [override policy](09-control-logic.md#override-policies) says, whether it was made in the app, through an entity or on the device ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025))). Room detail offers a small duration picker pre-set to that default, but the end is never asked as a question on every change (S-02, IR-26).
5. **Colour encodes state, but never alone.** Every colour has a matching icon or text.
6. **The server is the source of truth.** The UI shows what the integration reports, including the *reason* for the effective target. It must not recompute schedules, overrides or away logic.
7. **Not HA styling.** The UI must not use HA frontend components, HA themes or HA CSS variables ([DC-3](design-constraints.md#dc-3)).

---

## Screens

Screen IDs (`S-xx`) are used in [Navigation](#navigation), [Data flow](#data-flow) and [Phasing](#phasing). Wireframes are text sketches. Proportions are indicative only.

### S-01 Home

**Purpose:** see every room at a glance and set the global mode.

**Visual reference:** [docs/design/redesign/](design/redesign/README.md) (`Home.html`, `HomeEdge.html`) is the visual and behaviour reference for S-01 to S-03 and the sheets; this document wins where the two differ on behaviour. Dark is the default theme and light is supported (see [Visual direction](#visual-direction)).

**Content ([DC-3](design-constraints.md#dc-3)):**

- A **large title** "Home" with the **settings icon** on the same row. For admins the icon carries a red dot when there are pending prompts (new thermostats, data reset).
- **Global mode control** under the title: a three-segment control **Home | Away | Off** ([global mode](00-overview.md#glossary)). In MVP only **Home | Off** are shown. The **Away** segment appears in P2 ([Phasing](#phasing)). A one-line caption under the control says where the current state came from (for example "Everyone is away"). The text comes from the server ([09 – Presence and away](09-control-logic.md#presence-and-away)). **"Use automatic"** (13/600, accent colour, 44 px hit area, caption row at least 32 px tall) sits at the right of the caption row exactly while the caption says "Set manually" and the user may control. It sends `heatwise/mode/auto`, which ends the manual hold ([FR-312](03-functional-requirements.md)) and hands the mode back to presence; the control pulses until the server answers, the caption then reads "Automatic, follows who's home", and a failure shows an error toast and leaves the manual caption.
- A **"N rooms on manual" row with Resume all**, shown between the mode control and the list **only from 2 manual rooms**. With exactly one manual room the row is not shown, because that room's own card already carries Resume schedule ([03 §6](03-tado-app-analysis.md#6-resume-schedule)).
- **Room list**: one **room card** per active room, in the admin-defined order, the whole card linking to S-02. A card has three rows:
  1. the room name, then chips (never wrapping; the name truncates), then a chevron;
  2. the **current temperature, large** (one decimal place, or an en dash if unknown), in the primary colour when the room has a target and the tertiary colour when it is off;
  3. the **status line**: an optional flame or warning icon, a bold **lead** and a muted rest ("Heating to 22.5° until 22:00", "Set to 21.5° until 22:00", "Boosting until 13:45", "Heating off", "Off while everyone's away"), with the humidity (droplet and value, no label) right-aligned when a humidity source exists.
- **Chips** after the name replace the old single status glyph. A **Manual** chip (amber, hand icon) says how the manual state arose: *Manual* (set in the app), *Manual on device*, *Found on device*, *Manual in HA*; *Boost* is the same amber chip with a double chevron. A neutral **presence chip** (house icon) reads *Arriving* or *Away*. Manual is shown by the chip, never as words in the status line.
- **A warm card** (heating surface, flame, "Heating to …") appears **only while the room is heating**: the server says it heats and the current temperature is below the target.
- **Manual rooms** get a full-width **Resume schedule** row below the link (one tap, no confirmation).
- One **banner slot** for connection banners and admin notices ([UI states](#ui-states), ST-02).

Humidity on the card is the small droplet value only. Battery, history sparklines and weather are **not** shown.

**Room-card states** (from the server's room state; the first applicable row wins; the full reason is on S-02):

| State | Card shows | Accessible text |
|---|---|---|
| All zones unavailable | en dash for the temperature, amber warning icon, bold **Unavailable** and muted "since 09:12"; no humidity, no chips | "Thermostat not responding" |
| Disabled room | muted "Disabled" status | the same |
| Global Off | "Heating off" in the tertiary colour, no chips | the same |
| Pending change (a command in flight, or a zone's write state is pending) | pulsing coral dot, bold **Setting to 21.0°**, muted "waiting for the thermostat"; the pulse stops under reduced motion | "Setting to 21°, waiting for the thermostat" |
| Stale reading | the current temperature in the tertiary colour; the humidity slot shows an amber clock and "14 min old" | "14 minutes old" |
| Window open (P3) | status "Window open, heating paused" | "Window open, heating paused" |
| Manual (app, device, found on device, HA) | amber Manual chip and its status line | "Manual", "Manual on device", "Found on device", "Manual in HA" |
| Boost | amber Boost chip, "Boosting until 13:45", warm | "Boost" |
| Presence | neutral Arriving or Away chip | "Arriving", "Away" |
| Preheating (P3) | status "Preheating for 07:00" | "Preheating" |
| Following schedule | status line only | the target text |

> **Decided ([OQ-029](open-questions.md#oq-029), 2026-11-21; restyled with the 2026 redesign):** exactly these additions to [DC-3](design-constraints.md#dc-3)'s "Nothing else" home screen were accepted, and nothing more: (1) status chips and a status line on every card (replacing the single status glyph); (2) a contextual Resume row, now "N rooms on manual / Resume all" from **2** manual rooms, plus Resume schedule on each manual card; (3) a settings icon with an admin alert dot; (4) one connection banner slot, which also shows the other UI-state banners (ST-02); (5) a one-line caption under the global control (P2); (6) admin notices, such as the data-reset banner (S-08), shown in the banner slot of (4).

**Wireframe (MVP + P2, connected):**

```
┌────────────────────────────────────────┐
│ Home                                 ⚙ │  ← large title, settings (dot = alert)
│ ┌──────────┬──────────┬──────────┐     │
│ │  ● Home  │   Away   │   Off    │     │  ← global mode
│ └──────────┴──────────┴──────────┘     │
│ Set manually                           │  ← caption + "Use automatic" at the right
│ ✋ 2 rooms on manual      Resume all   │  ← only from 2 manual rooms
│ ┌────────────────────────────────────┐ │
│ │ Living room  [✋ Manual]         › │ │
│ │ 20.8°                              │ │  ← large current temperature
│ │ 🔥 Heating to 23° until 22:00  💧48│ │  ← warm card while heating
│ │ ────────────────────────────────── │ │
│ │ Resume schedule                    │ │  ← manual rooms only
│ └────────────────────────────────────┘ │
│ ┌────────────────────────────────────┐ │
│ │ Bedroom                          › │ │
│ │ 18.1°                              │ │
│ │ Set to 18° until 06:30             │ │
│ └────────────────────────────────────┘ │
│ ┌────────────────────────────────────┐ │
│ │ Office                           › │ │
│ │ –                                  │ │
│ │ ⚠ Unavailable since 09:12          │ │
│ └────────────────────────────────────┘ │
└────────────────────────────────────────┘
```

Tap a card → S-02 Room detail. Long-press has no function (it is reserved for the Backlog). Choosing **Off** shows a "Heating off" toast with Undo for 8 s (IR-10).

### S-02 Room detail

**Purpose:** change one room's temperature with one control.

**Visual reference:** `Room.html` in [docs/design/redesign/](design/redesign/README.md).

**Content:**

- Nav bar: a back link labelled with the previous screen's title ("Home"), the room name as the title, and for admins a gear icon (→ S-05b Room settings).
- **One large 270° dial** showing the effective target. The dial is the only primary control: a real slider (`role=slider`, value text, arrow keys step 0.5 °C). It runs from the room's minimum to maximum (IR-05); dragging to the start of the arc gives **Off**. The centre shows a small label ("Set to" or "Boost"), the target large, and "21.6° now" with the humidity (droplet and value) when a humidity source exists. Two **− / +** buttons sit in the bottom gap of the arc (IR-03, accessibility).
- **Status line** under the dial, from server state, in the same shape as the Home card: a chip (Manual, Boost, presence), a flame while heating, a bold lead and a muted rest. Manual is shown by the chip only. For example:
  - "Heating to 23° until 22:00" or "Set to 21° until 22:00" while following the schedule or manual;
  - the chip says where a manual state came from: *Manual*, *Manual on device* ([external change](09-control-logic.md#external-change-detection), [DC-9](design-constraints.md#dc-9)), *Found on device* ([reconciliation](09-control-logic.md#reconciliation), always until the next block), *Manual in HA*;
  - "Boosting until 13:44";
  - "Window open, heating paused" (P3); "Off while everyone's away" (P2); "Preheating for 07:00" (P3);
  - "Unavailable since 09:12" (all zones; the dial is disabled), or a partial note "1 of 2 thermostats not responding".
- **"Keep this until"** row (the *duration picker*, formerly the "ends" chip): **shown only while the room is overridden** (manual). Its value shows the current end, and it opens a bottom sheet with one **slider** (product decision 2026-12-11: slider instead of the list of choices). The slider runs from 5 min to 12 h (5-minute steps to 1 h, 15-minute steps to 3 h, 30-minute steps to 12 h), then *Next schedule change*, then *I change it* (until resumed) at the far right. A readout above it names the choice ("2 h 30 min", "Next schedule change", "I change it") with "Until 15:44" above; the slider's value text says the same for screen readers. **Apply** closes the sheet with the chosen end; **Cancel**, the scrim, Escape and Back close it unchanged. The row then shows "For 2 h 30 min" and the status line "until 15:44". The rules are in IR-26. The row is hidden while Boost is active (Boost keeps its own duration) and whenever the dial is disabled.
- **Resume schedule** action row, shown **only** while an override or boost is active ([DC-3](design-constraints.md#dc-3)). One tap, no confirmation.
- **Boost** button (one tap starts a boost with the household's boost duration and target). While boosting it reads **Stop boost** with "28 min left" beside it, counting down, and has the warm surface; tapping it stops the boost. Its semantics are in [09 – Boost](09-control-logic.md#boost).
- A **Schedule** navigation row (→ S-03) and a **History** row (→ S-04, Backlog).

**Semantics:** any dial change creates a **manual override**. It ends as chosen in "Keep this until", or, when that is left at its default, as the room's override policy says ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025)); [09 – Override semantics](09-control-logic.md#override-semantics)). The UI sends only the intent ("set target X" or "set Off", plus `end` when the user picked a non-default end) and displays the end condition the server returns. Dialling back to the scheduled value still creates an override; the UI must not silently convert it into a resume ([09](09-control-logic.md#override-semantics) defines that).

> **Decided ([OQ-025](open-questions.md#oq-025), 2026-11-21):** the room's override policy is the default end condition for app, entity and external overrides, and room detail gets a per-change end picker in MVP that sends the optional `end` on `heatwise/rooms/override/set`. [DC-3](design-constraints.md#dc-3) was amended accordingly.
>
> **Decided (2026 redesign):** "Keep this until" is shown only while the room is overridden. A room that follows its schedule has no end to choose, and the first change uses the room's policy. **"Use automatic" is not offered** anywhere: a manual room is returned to its schedule with Resume schedule, and the global mode has no backend command to return to presence.

**Wireframe:**

```
┌────────────────────────────────────────┐
│ ‹ Home          Living room          ⚙ │
│              ╭───────────╮             │
│          ╭───┘  Set to   └───╮         │
│          │       23.0°        │        │  ← dial (270° arc), slider
│          │   20.8° now  💧48  │        │
│          ╰───╮   −   +   ╭───╯         │
│              ╰───────────╯             │
│   [✋ Manual]  Set to 23° until 22:00   │
│ ┌────────────────────────────────────┐ │
│ │ Keep this until        Until 22:00 ⌄│ │  ← only while overridden
│ ├────────────────────────────────────┤ │
│ │ Resume schedule                    │ │  ← only while overridden
│ └────────────────────────────────────┘ │
│ ┌────────────────────────────────────┐ │
│ │ ⇈ Boost                            │ │  ← "Stop boost   28 min left" while on
│ └────────────────────────────────────┘ │
│ ┌────────────────────────────────────┐ │
│ │ Schedule                         › │ │
│ └────────────────────────────────────┘ │
└────────────────────────────────────────┘
```

### S-03 Schedule editor

**Purpose:** edit a room's weekly [schedule](00-overview.md#glossary) as heating **periods** on a 24-hour bar ([DC-3](design-constraints.md#dc-3)).

**Visual reference:** `ScheduleDifferentEachDay.html`, `ScheduleWeekdays.html`, `ScheduleEveryDay.html` and `PeriodEditSheet.html` in [docs/design/redesign/](design/redesign/README.md).

**Model (decided, 2026 redesign):**

- A **period** is a span of heating: start, end, temperature and "Only when someone's home". Between periods the room is **Off**. The UI never shows Off blocks.
- **Off is the gap between periods.** The server's schedule model has no gaps ([09 – Schedule model](09-control-logic.md#schedule-model)), so Off is **stored as off blocks**: when saving, the UI converts each gap into an explicit off block, and when loading it drops the off blocks and shows the gaps. The UI computes no heating behaviour from this; it only maps between the two representations.
- **New periods default to "Only when someone's home" on** (`respect_presence` true), the same default as the server's (SCH-8). Turning it off keeps the period heating while everyone is away.
- **Repeat is a view derived from the days**, not stored data. The schedule stores seven days. The UI shows **Same every day** when all seven match, **Weekdays and weekend** when Monday to Friday match and Saturday and Sunday match, and **Different each day** otherwise. Choosing a Repeat view never loses data on its own; editing a group (one weekday stands for all five) writes to every day of the group, which makes days that "currently differ" match.

**Content:**

- Nav bar: a back link labelled with the room name, the title "Schedule", an **Undo** icon button and **Save** (enabled only while there are unsaved changes). Every edit, including a drag on the bar, is one undo step; Save clears the history.
- A **Repeat** control choosing the view: *Same every day*, *Weekdays and weekend* or *Different each day*. Each view shows the controls below for the day or group being edited:
  - **Different each day**: seven round day chips (M T W T F S S, today marked);
  - **Weekdays and weekend**: a two-segment control (Weekdays Mon–Fri, Weekend Sat–Sun);
  - **Same every day**: no picker.
- The **24-hour bar** (00–24 axis, a "now" line on today) shows the day's periods as band-coloured segments (Frost, Eco, Comfort, Warm, each with its number in the list). Gaps are shown as the empty track.
  - **Tap a period** to select it: it gets a ring and two **drag handles** (`role=slider`, arrow keys move 15 min). Dragging a handle moves that edge in 15-minute steps and stops at the neighbouring periods and at a 15-minute length.
  - **Tap an empty part of the bar** to add a 2-hour period at 19° centred where you tapped (it fits itself into the gap).
  - A caption under the axis explains what to do, or shows the selected range with an **Edit period** button.
- The **periods list**: one two-line row per period (band dot, "07:30 – 22:00", the duration, "When home" with a house icon when it follows presence, the temperature, a chevron), then an **Add heating period** action row (2 h at 19° in the largest gap) and, in *Different each day*, **Copy Monday to other days**. There is no footer sentence about the heating total (the bar already shows the gaps); the only footer is "These days currently differ. Editing here makes them all match." when a Weekdays/Weekend/Every day group's days differ. There is no week overview: the day chips (or the Weekdays/Weekend control) are how you switch day.
- **Period sheet** (tap a period row, or Edit period): value with round − and + (temperature, IR-04/IR-05), a times group (start and end steppers, 15-minute steps, the keyboard-accessible alternative to dragging), the **"Only when someone's home"** switch with a short caption giving the away behaviour ("16° when everyone's away.", "Turns off when everyone's away." when no away temperature is set, or "21° even when everyone's away." once the switch is off), then actions: **Split at** (a − time + stepper, at least 15 min from either end, defaulting to the midpoint, and a Split button), **Merge with previous** and **Merge with next** (shown only when there is a neighbour; the merged period keeps this period's temperature and presence setting; never merged silently, because the server's normalisation is owned by [09](09-control-logic.md#schedule-model)) and **Delete period** (last). There is **no Off toggle**: to turn a stretch off, delete the period or shorten it. Changes apply live; **Done** closes the sheet, there is no Cancel.
- **Copy sheet** (Different each day): three shortcut pills (*Weekdays*, *Weekend*, *All days*), the seven days as round checkboxes (the source day ticked and labelled "Copying from") and a **Copy to N days** button, disabled ("Choose days") until a day is picked. Copying replaces the target days' periods in the draft.
- **Undo toasts:** after *Delete period* or *Copy to N days* a toast ("Period deleted", "Copied to 3 days") with an **Undo** button shows for 5 s.
- **Draft and save:** edits apply to a local draft. **Save** sends the whole schedule in one command. Back with unsaved changes opens the **Discard changes?** alert (IR-11; safe action on the left, Discard on the right). Saving shows a short confirmation.
- **Validation:** the editor enforces the rules of [09 – Schedule model](09-control-logic.md#schedule-model) while editing (grid, minimum period length, temperature range, at most 24 blocks a day, counting off blocks) so that an invalid schedule cannot be built. Server-side validation is authoritative. A server rejection (`invalid_schedule` with its violations) is shown next to the affected day, and the draft is kept. The schedule grid is **15 minutes**, a constant in [04 – `settings` object](04-ha-integration.md#settings-object); the minimum length is defined in [09 – Validation rules](09-control-logic.md#validation-rules).
- **Concurrent edits:** `heatwise/schedules/set` is sent with `expected_revision` (the revision the draft was loaded from). If the schedule changed on the server while the draft was open, the command fails with `revision_conflict` ([04 – Conventions](04-ha-integration.md#conventions)). The UI then shows "This schedule was changed elsewhere" with *Reload* and *Overwrite* choices.
- **Effect of saving on an active override:** shown as the server reports it. Whether an edit ends an active override is a 09 rule.
- **Permissions:** non-admins see the schedule **read-only** (no handles, no Save, no sheets). Schedule edits are configuration and need an HA admin ([DC-2](design-constraints.md#dc-2)). In Tado, too, regular users control the home while only the Admin manages it ([Tado: user roles](https://help.tado.com/en/articles/14121259-what-user-roles-can-be-assigned-in-my-tado-home), search excerpt, Verified Medium, accessed 2026-11-21). Schedule editing is admin-only ([OQ-003](open-questions.md#oq-003); [04 – Permissions](04-ha-integration.md#permissions)); household schedule editing is a Backlog item (FR-912).

**Wireframe (Different each day, a period selected):**

```
┌────────────────────────────────────────┐
│ ‹ Living room   Schedule      ↶  Save  │
│ Repeat  Different each day ⌄           │
│  (M) (T) (W) (T) (F) (S) (S)           │
│  ░░░░░▓▓▓▓▓▓▓▓▓▓▓░░░░▒▒▒▒▒░░           │  ← 24-hour bar, handles on the selection
│  00    06    12    18    24            │
│  07:30 – 22:00             Edit period │
│ ┌────────────────────────────────────┐ │
│ │ ● 07:30 – 22:00              21.0° ›│ │
│ │   14 h 30 min · When home          │ │
│ ├────────────────────────────────────┤ │
│ │ Add heating period                 │ │
│ │ Copy Monday to other days          │ │
│ └────────────────────────────────────┘ │
└────────────────────────────────────────┘
```

### S-04 History

**Purpose:** show how a room behaved: temperature, target and heating periods ([DC-4](design-constraints.md#dc-4)).

**Phase:** Backlog (*Should*, first among the extras), aligned with [03 §14](03-tado-app-analysis.md#14-history-climate-report) and the decision below. The per-room statistics sensors it reads for long ranges ship in MVP.

**Content:**

- Range selector: **24 h · 7 days · 30 days · 1 year**.
- One chart per room, time on the x axis:
  - **current temperature** (line, gaps where data is missing, never interpolated across gaps);
  - **effective target** (step line; Off shown as a gap at the bottom band);
  - **heating periods** (shaded band under the curve while the room reported heating);
  - **mode bands** behind the curve: override, away, window open, unavailable, following Tado's colour-band idea ([03 §14](03-tado-app-analysis.md#14-history-climate-report)). Bands are drawn only when the needed state is recorded on the integration's entities ([04 – Entities](04-ha-integration.md#entities)). Otherwise they are omitted, never guessed.
- Scrub (press and drag, or arrow keys) shows a tooltip with time, temperature, target and state.

**Data sources:**

| Range | Source | Notes |
|---|---|---|
| ≤ the recorder's raw-history window (default 10 days) | `history/history_during_period` on the room's entities | Raw state changes. History results are filtered by the user's read permission. Verified ([history websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/history/websocket_api.py), accessed 2026-11-21). The default `purge_keep_days` is 10. Verified ([recorder `__init__.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py), accessed 2026-11-21). |
| Longer | `recorder/statistics_during_period` with `period: hour` (mean/min/max) on per-room statistics sensors | Climate entities have **no long-term statistics**. Verified ([climate component](https://github.com/home-assistant/core/tree/dev/homeassistant/components/climate), accessed 2026-11-21). Hourly statistics are never purged. Verified ([purge.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/purge.py), accessed 2026-11-21). The statistics read command is not admin-only. Verified ([recorder websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/websocket_api.py), accessed 2026-11-21). Heating shows as hourly duty cycle (mean of the heating-active sensor), not exact periods. |

- The UI must choose the source per range: 24 h and 7 days use raw history; 30 days and 1 year use statistics. If statistics sensors do not exist, the 30-day and 1-year ranges are hidden.
- The UI must resolve entity IDs from the integration's room data (`unique_id`-based, [04 – Entities](04-ha-integration.md#entities)). It must never hard-code or derive entity IDs from names.
- If the recorder is not loaded, S-04 shows "History is not available because the Home Assistant recorder is off."

> **Decided ([OQ-008](open-questions.md#oq-008), 2026-11-21):** the three per-room statistics sensors ship in MVP ([04 – Statistics sensors](04-ha-integration.md#statistics-sensors-p10)), so long-term statistics accumulate before S-04 exists; the charts themselves stay Backlog, first among the extras. S-04 still hides long ranges when the sensors are missing.

**Wireframe:**

```
┌────────────────────────────────────────┐
│ ←  Living room · History               │
│ [24 h] [7 d] [30 d] [1 y]              │
│ 23°┤      ┌──────┐          ┌───       │  ← target (step)
│ 21°┤  ╱‾‾‾╲    ╱‾‾‾╲     ╱‾‾          │  ← temperature
│ 19°┤ ╱     ╲__╱     ╲___╱              │
│ 17°┤▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁▁  │
│    │███  ██      ███     ██            │  ← heating band
│    │   ▒▒▒▒ override    ░░ window      │  ← mode bands
│    00   04   08   12   16   20   24    │
│  ◆ 14:20 · 20.6° · target 21° · heating│  ← scrub tooltip
└────────────────────────────────────────┘
```

### S-05 Settings

**Purpose:** hold everything that is not daily control ([DC-3](design-constraints.md#dc-3) puts advanced options in settings).

**Structure and visibility:**

| Section | Content | Visible to | Phase |
|---|---|---|---|
| S-05a General | Theme (System / Light / Dark), "About" (UI version, integration version, API version, HA URL), Sign out | Everyone | MVP |
| S-05b Room settings (one per room) | Override policy, one of *Until next schedule change* (default), *For …* with its duration, *Until I resume*; it is the default end for app, entity and device changes and the default of the S-02 duration picker ([09](09-control-logic.md#override-policies), [OQ-025](open-questions.md#oq-025)); away temperature (P2; [09](09-control-logic.md#presence-and-away)); window detection: contact sensors, open delay, enable (P3; [09](09-control-logic.md#window-handling)); preheat: on/off and level *Eco / Balance / Comfort* (P3; [09](09-control-logic.md#preheat), model from [03 §8](03-tado-app-analysis.md#8-homeaway-geofencing-and-preheat-before-arrival)) | Admin edit; non-admin hidden | MVP (policy), P2, P3 |
| S-05b › Tado fallback schedule (one per room, Tado rooms only) | A copy of the room's Tado fallback Smart Schedule, edited with the S-03 editor and saved with `heatwise/schedules/set` and `kind = fallback` ([04 – `schedules` map](04-ha-integration.md#schedules-map)). Blocks are numeric only: the editor offers no Off and suggests the **frost protection temperature** (`general.frost_protection_temp`, default 10 °C, [OQ-009](open-questions.md#oq-009)) for off periods, because Tado's fallback must not contain Off blocks (the server rejects `"off"`). Help text, per [08 – Tado app settings, item 2](08-hardware-tado-homekit.md#tado-app-settings): keep it identical to the schedule in the Tado app and update it whenever that changes; when the lease mode is `aligned`, the Tado fallback's block boundaries **must be exactly the same** as the Heatwise schedule's, and the editor warns about every boundary that differs. Used only to recognise Tado-originated changes ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15)); Heatwise never executes it | Admin | MVP |
| S-05c Household defaults | [Integration-wide settings](04-ha-integration.md#integration-wide-settings) (stored in the Store, edited here): frost protection temperature (`general.frost_protection_temp`, default 10 °C, range 5–12 °C; [OQ-009](open-questions.md#oq-009)), default away temperature (P2), boost target and duration, default override policy for new rooms, and the default action allow-list for new phones (P2) | Admin | MVP / P2 |
| S-05e Tado manual-control timer | A short intro explains that Tado ends every Heatwise temperature after the timer set in the Tado app, that Heatwise re-sends before then to keep control, and that Tado returns to its own schedule if Home Assistant stops. "How Heatwise keeps control" (lease mode: *Re-send the same temperature (recommended)* = `renew_same` default, *Briefly nudge, then restore* = `renew_nudge`, *Match the Tado schedule (no re-sends)* = `aligned`, *Off (not using Tado)* = `disabled`, non-Tado hardware only; each with a one-line hint) and its timing: *Timer set in the Tado app* (must equal the Tado app's *Manual Control on the tado° device* Timer), *Re-send every*, *Random spread between thermostats*, nudge size, *Delay after a schedule change* and *Warn after this many failed re-sends*, all from `lease.*` in [04 – `settings` object](04-ha-integration.md#settings-object); semantics in [09 – Lease pattern](09-control-logic.md#lease-pattern). Shows a warning that the Timer must match [08 – Tado app settings, item 1](08-hardware-tado-homekit.md#tado-app-settings) and, in `aligned` mode, that every room's Tado fallback schedule must have identical boundaries | Admin | MVP |
| S-05d Presence | **Participants** checklist of HA `person` entities (from `heatwise/presence/candidates`, name and current state shown), **approach zone** select (HA zones except `zone.home`, plus "none"), **auto mode** toggle (`presence.auto_mode`), **approach timeout** (`presence.approach_timeout_min`, 10–240 min). Shows the current house presence. Ring centre, radii, hysteresis, exit dwell and device/pairing settings are **deferred** with the phone-webhook source ([ADR-021](adr/ADR-021-ha-person-presence-source.md), [06 – Ring configuration delivery](06-android-app.md#ring-configuration-delivery)) ([04 – `settings` object](04-ha-integration.md#settings-object)) | Admin | P2 |
| S-06 Room management | See below | Admin | MVP |
| S-07 Paired devices | See below | Admin only ([OQ-003](open-questions.md#oq-003), [04 – Permissions](04-ha-integration.md#permissions)) | P2 |
| S-09 Backup | Export / import | Admin | MVP |
| Tado schedule mirror | Opt-in toggle and status ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)) | Admin | Backlog |

- Admin-only sections **must be hidden** for non-admins, not shown disabled. Non-admins see one line: "More settings are available to Home Assistant administrators."
- Hiding is cosmetic. The integration enforces permissions (`require_admin`). If a command still fails with `unauthorized`, the UI shows "You need to be a Home Assistant administrator to do this" and refreshes its role flags. `@require_admin` raises `Unauthorized`, which reaches the client as error code `unauthorized`. Verified ([websocket_api decorators.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/decorators.py), accessed 2026-11-21).
- The UI gets the user's role flags (`is_admin`, and `can_control` for HA read-only users) from the integration's state payload ([04 – WebSocket commands](04-ha-integration.md#websocket-commands)). It must not read HA frontend internals for this. HA read-only users see every control disabled with "View only".

**Wireframe (admin):**

```
┌────────────────────────────────────────┐
│ ←  Settings                            │
│ GENERAL                                │
│   Appearance               System  ›   │
│   About                    v1.4.0  ›   │
│ MANUAL CHANGES PER ROOM                │
│   How long a temperature you set by    │
│   hand lasts in each room.             │
│   Living room              Manual: next block › │
│   Bedroom                  Manual: until resumed › │
│ ROOMS AND THERMOSTATS                  │
│   Manage rooms                   • 1   ›   │  ← badge: new thermostat
│     (no badge: "Add, rename, split or archive rooms") │
│ HOUSEHOLD                              │
│   Defaults (frost, away, boost)    ›   │
│   Tado manual-control timer            │
│     Re-sends the same temperature  ›   │
│   Presence                         ›   │  (P2)
│   Paired phones               2    ›   │  (P2)
│   Backup (export / import)         ›   │
│ ───────────────────────────────────── │
│   Sign out                             │
└────────────────────────────────────────┘
```

### S-06 Room management (admin)

**Purpose:** create, edit, split, delete and restore rooms; assign zones and sensors; handle new-thermostat prompts ([DC-2](design-constraints.md#dc-2)).

**Content:**

- **Prompts** at the top, one card per suggestion from [new-device detection](04-ha-integration.md#new-device-detection): "**New thermostat in Bedroom: add to a room?**" with actions *Add to "Bedroom"* (when a room was created from that area), *Choose room…*, *New room*, *Ignore*. A thermostat with **no HA area** (suggestion `area_id` null, [04 – Evaluation](04-ha-integration.md#evaluation)) gets the card "**New thermostat: Study TRV**" (the device name) with *Create room "Study TRV"* (opens the room editor pre-filled with that name and the thermostat as its zone), *Choose room…* and *Ignore*. Handling a prompt in the app also resolves the matching Repairs issue, if any ([04 – Repairs](04-ha-integration.md#repairs)).
- **Active rooms**: reorderable list (drag handle, plus "Move up/down" for keyboard and screen-reader users). Each row: name, number of zones, warning icon when a zone is unavailable.
- **Archived rooms**: soft-deleted rooms with the date of deletion and the date the archive expires ([ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md); retention defined in [04 – Store schema](04-ha-integration.md#store-schema)). Action: *Restore*.
- **Room editor** (create/edit):
  - Name (required, unique within active rooms, case-insensitive).
  - HA area (optional; used only as a source of suggestions, see [glossary: area](00-overview.md#glossary)).
  - **Zones**: multi-select of `climate` entities, grouped by HA area. Entities already in another room are shown disabled with "In Living room". The integration's own room climate entities are never offered. A room must have at least one zone.
  - **Sensors** (optional): a **display temperature sensor**, a humidity source, and window/door contact sensors (P3), picked from `heatwise/entities/candidates`. The display temperature sensor (`sensors.temperature`, [04 – `rooms` map](04-ha-integration.md#rooms-map)) replaces the zones' mean as the room's shown current temperature, statistics and preheat input ([09 – Room temperature source](09-control-logic.md#room-temperature-source)). It is **never** a control input: valves are never driven from it ([ADR-014](adr/ADR-014-no-external-temperature-sensors.md); [DC-8](design-constraints.md#dc-8)), and the picker says so ("Shown on screen only; thermostats still regulate with their own sensor").
  - Save applies at runtime, without an integration reload ([04 – Runtime room changes](04-ha-integration.md#runtime-room-changes)).
- **Delete**: confirmation dialog: "Delete Bedroom? Its entities are removed and its schedule is archived for N days. You can restore it until <date>." (N from 04). Actions *Delete* (destructive style) and *Cancel*.
- **Import from areas** (also used in setup, S-08): lists HA areas that contain climate entities and are not yet rooms, each pre-filled with zones and sensors. Each row names the area and the **device names** of its thermostats ("Upstairs – Bedroom Thermostat, Bedroom TRV, Study TRV"), as in the config flow ([04 – Steps](04-ha-integration.md#steps)). The list shows the hint "One area per heating room; levels such as Upstairs belong in HA floors. If an area covers several rooms, untick it and create those rooms here." One click accepts all; each suggestion can be unticked.
- **Split room** (room editor action, admin): moves part of a room into a new room, for example when an area covered several rooms. The admin picks the zones and sensors to move (at least one zone; at least one zone must stay), names the new room, and confirms; the new room takes a **copy** of the source room's schedule and settings (override policy, away temperature, presence, window and preheat settings, Tado fallback schedule). Confirmation text: "Move 2 thermostats to the new room Study? It starts with a copy of the schedule and settings of Upstairs." The app runs `heatwise/rooms/update` on the source room, then `heatwise/rooms/create`; it checks the name before starting, and if the create fails it offers *Retry* and *Undo* (zones back to the source room) ([04 – Operations](04-ha-integration.md#operations)). The new room starts with no override; a moved thermostat that differs from the copied schedule shows "Manual – found on device" until the next block ([09 – Reconciliation](09-control-logic.md#reconciliation)).

**Wireframe (room editor):**

```
┌────────────────────────────────────────┐
│ ←  Edit room                    [Save] │
│ Name      [ Bedroom                 ]  │
│ Area      [ Bedroom              ▾ ]   │
│ THERMOSTATS (zones)                    │
│  ☑ Bedroom radiator left               │
│  ☑ Bedroom radiator right              │
│  ☐ Landing radiator     (Landing)      │
│  ⊘ Lounge radiator      In Living room │
│ SENSORS                                │
│  Temperature (display only) [ none ▾ ] │
│  Humidity   [ Bedroom radiator left ▾ ]│
│  Windows    [ + Add contact sensor ]   │  (P3)
│ ─────────────────────────────────────  │
│  [ Split room ]      [ Delete room ]   │
└────────────────────────────────────────┘
```

### S-07 Paired devices (admin)

**Purpose:** pair phones by QR code, list them, rename and revoke them ([DC-5](design-constraints.md#dc-5)).

**Visibility:** admin only. Admins see and manage every device; pairing, re-pairing and revoking are admin-only ([OQ-003](open-questions.md#oq-003); [07 – Who may pair](07-auth-and-networking.md#who-may-pair), [04 – Permissions](04-ha-integration.md#permissions)). Non-admins do not see S-07. Letting household members pair their own phones is a Backlog item.

**List:** one row per [paired device](00-overview.md#glossary): name, owner (HA user), reported device label (for example "Pixel 9"), presence (home / approaching / away), time of the last accepted event, Android app version if reported, and a warning if the device has not been heard from for a long time (threshold from 04/09). Row actions: *Rename*, *Re-pair* ([06 – Re-pairing](06-android-app.md#re-pairing)), *Revoke*; for admins also *Native actions* (edit the device's action allow-list; default: all three, [07 NA-1](07-auth-and-networking.md#native-tile-and-widget-actions-if-adopted)).

**Pairing flow (S-07a):**

1. The admin taps **Pair a phone**, enters a device name and selects the **owner**: the HA user the phone belongs to (default: the pairing admin). The owner's presence entity is created for the device, and native actions from the phone run as the owner, with the owner's permissions ([07 – Who may pair](07-auth-and-networking.md#who-may-pair)).
2. The UI calls `heatwise/devices/pair/start` with the name and `owner_user_id` ([04 – Paired devices](04-ha-integration.md#paired-devices)). The integration returns the QR payload (schema owned by [06 – QR content](06-android-app.md#qr-content)) and its expiry (10 minutes). An owner who is not an active HA user is rejected with `invalid_owner`.
3. The UI renders the QR code **locally** (no external QR service, no network request containing the payload) at a size that scans from about 30 cm, with a countdown and a *Cancel* button. A **Show as text** option reveals the same payload as text with a *Copy* button, for phones that cannot scan and for pairing the phone that runs this page ("Paste pairing text" in the app, [06 – QR content](06-android-app.md#qr-content)). The text is under the same memory-only rules as the QR.
4. The UI listens for `device` events on `heatwise/subscribe` ([04 – Subscription events](04-ha-integration.md#subscription-events)). After scanning, the app confirms the pairing on its own; the user does nothing on this screen. The UI follows the device state ([OQ-043](open-questions.md#oq-043), [07 – Confirmation](07-auth-and-networking.md#confirmation)):
   - **`confirming`** (the app's confirmation was accepted and the app received its long-term key): the QR and the text disappear, and the screen shows "Confirming… Anna's phone".
   - **`active`** (the app's first request with its new key arrived): the UI shows the device's self-reported label for verification ([07 PS-5](07-auth-and-networking.md#display-and-expiry)): "Paired: Anna's phone – reported as **Pixel 9**. Is this the phone you just scanned?" with *Yes* and *No, revoke*. *No, revoke* revokes the device at once with "revoke and forget" ([07 – Revocation](07-auth-and-networking.md#revocation)). A short note says "The pairing code no longer works now that the phone is paired."
   - **Expiry** (no confirmation, or `confirming` that never became `active`, within the 10-minute pairing window): the device is discarded and the UI shows "QR code expired" with *Try again*.
   
   If a second phone tries the same code after the first confirmed, the integration rejects it and raises an admin notice (shown in the S-01 banner slot); the device must then be re-paired.

**Security rules for the QR screen** (facts and lifecycle owned by [07](07-auth-and-networking.md#pairing-secret-lifecycle)):

- The QR payload contains a short-lived pairing key. It stops working once the phone is active, but until then it is a secret. The UI must keep it in memory only. It must never be written to localStorage, IndexedDB, the service-worker cache, logs or analytics, and it must be cleared from the DOM on success, expiry, cancel or navigation away. The QR and the text appear only after an explicit "Pair a phone" action ([07 PS-1](07-auth-and-networking.md#display-and-expiry)). *Copy* places the text on the clipboard only on the user's tap.
- The QR screen should warn "Only show this to the phone you are pairing. Do not screenshot or share it."
- The screen must not be reachable through a cached or offline state ([UI states](#ui-states)). Pairing requires a live connection.
- A phone cannot scan its own screen. To pair the phone that runs the app, the user opens this screen on that phone, chooses *Show as text*, copies it and pastes it into the app's native pairing screen ([06 – Pairing this phone](06-android-app.md#pairing-this-phone)). Inside the Android wrapper, S-07 shows a **Pair this phone** item that opens that native screen through the bridge; the payload never crosses the bridge.

**Revoke:** confirmation dialog: "Revoke Anna's phone? It will stop reporting presence immediately and must be paired again to work. This cannot be undone." A checkbox "Lost or stolen: forget it immediately (the phone is not told it was removed)" selects "revoke and forget" ([07 – Revocation](07-auth-and-networking.md#revocation)). Actions *Revoke* (destructive) and *Cancel*.

**Wireframe (QR):**

```
┌────────────────────────────────────────┐
│ ←  Pair a phone                        │
│   Open Heatwise on the phone and      │
│   choose "Scan pairing code".          │
│          ┌──────────────────┐          │
│          │ ▄▄▄ ▄ ▄▄  ▄▄▄    │          │
│          │ █ █ ▀▄█▀  █ █    │          │
│          │ ▀▀▀ █ ▄▀  ▀▀▀    │          │
│          └──────────────────┘          │
│   Anna's phone · owner: Anna           │
│   Expires in 4:32      [Show as text]  │
│   ⚠ Only show this to the phone you    │
│     are pairing.                       │
│            [ Cancel ]                  │
└────────────────────────────────────────┘
```

### S-08 Setup and empty states

| Situation | Who | What the UI shows |
|---|---|---|
| Integration not set up or not loaded (the `heatwise/*` commands are unknown or return the integration's "not loaded" error, [04](04-ha-integration.md#websocket-commands)) | Admin | "Heatwise is not set up in Home Assistant yet." with a button using the My Home Assistant `config_flow_start` link for domain `heatwise` (Verified as a redirect: [my.home-assistant.io redirect.json](https://github.com/home-assistant/my.home-assistant.io/blob/main/redirect.json), accessed 2026-11-21). |
| Same | Non-admin | "Heatwise is not set up yet. Ask a Home Assistant administrator." |
| Home Assistant is (re)starting and Heatwise has not answered yet (see the **Starting** state) | Everyone | A centred loading screen: a spinner, "Heatwise is starting…" and "This usually takes a few seconds." No banner and no set-up button. The app appears by itself as soon as Heatwise answers. |
| No rooms | Admin | "Add your first room" with *Import from areas* (suggestions pre-filled, labels list the thermostats' device names, one click accepts all, [04 – Config flow](04-ha-integration.md#config-flow)) and *Create room*, with the hint "One Home Assistant area per heating room; levels such as Upstairs belong in HA floors. If an area covers several rooms, untick it and create those rooms yourself" ([08 – Tado app settings, item 13](08-hardware-tado-homekit.md#tado-app-settings)). Thermostats without an area appear as "New thermostat: <device name>" prompts (S-06). |
| No rooms | Non-admin | "No rooms yet. Ask a Home Assistant administrator to add them." |
| Room with no schedule yet | Admin | The schedule is created by the integration with a default (09). The UI never shows an empty schedule. |
| Store data was reset after corruption (the integration reports it, [04 – Store schema](04-ha-integration.md#store-schema)) | Admin | Persistent banner on S-01: "Your Heatwise data was reset. Restore from a Home Assistant backup or a JSON export." → S-09 and [10 – Restore](10-resilience-and-backup.md#restore). Non-admins see "Heating setup is being repaired". |
| No paired phones (P2) | Admin | S-07 shows "No phones paired. Pair a phone to enable automatic Home/Away." |
| History unavailable | Anyone | See S-04. |

### S-09 Export and import (admin)

- **Export:** "Download backup" requests the export document from the integration and saves it as `heatwise-export-YYYY-MM-DD.json`. The format, and what it includes and excludes (for example, whether paired-device secrets are excluded), is owned by [10 – JSON export format](10-resilience-and-backup.md#json-export-format). The screen must state in plain words what is not included.
- **Import:** "Restore from file" opens a file picker (`.json`). The UI then shows a **preview** produced by the integration (dry run): rooms to create, update or leave, schedules affected, and any validation errors. The mode (merge or replace) and its semantics come from 10. The user confirms with a destructive-style button ("Replace rooms and schedules"). The result is reported, and rooms appear at runtime.
- In the Android WebView, the file picker requires the wrapper to implement `WebChromeClient.onShowFileChooser`; by default "WebView will cancel all file requests". Verified ([WebChromeClient](https://developer.android.com/reference/android/webkit/WebChromeClient), accessed 2026-11-21). Saving a client-generated file in the WebView also needs wrapper support (Unverified: download handling for in-page generated files was not researched). Both are owned by [06 – Native extras](06-android-app.md#native-extras).

---

## Navigation

### Navigation map

```mermaid
flowchart TD
    Boot([App start]) --> Auth{Signed in?}
    Auth -- no --> Login[HA login /auth/authorize → auth_oidc → Authentik]
    Login --> Home
    Auth -- yes --> Home[S-01 Home]
    Home --> Room[S-02 Room detail]
    Room --> Sched[S-03 Schedule editor]
    Room --> Hist[S-04 History]
    Room -- admin --> RoomSet[S-05b Room settings]
    Home --> Settings[S-05 Settings]
    Settings --> General[S-05a General / About]
    Settings -- admin --> RoomSet
    Settings -- admin --> Defaults[S-05c Household defaults]
    Settings -- admin --> Lease[S-05e Tado manual-control timer]
    RoomSet --> Fallback[S-05b Tado fallback schedule]
    Settings -- admin, P2 --> Presence[S-05d Presence]
    Settings -- admin --> Mgmt[S-06 Room management]
    Mgmt --> Editor[S-06 Room editor]
    Editor --> Split[S-06 Split room]
    Settings -- admin, P2 --> Devices[S-07 Paired devices]
    Devices --> Pair[S-07a Pair a phone QR]
    Settings -- admin --> Backup[S-09 Export / import]
    Home -. empty / not set up .-> Setup[S-08 Setup states]
```

### URL routes

All routes live under `/heatwise/`. The integration serves `index.html` for every path under `/heatwise/` that is not a static file, through a catch-all `HomeAssistantView` ([04 – Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel)). aiohttp resolves the longest path prefix first, so this view wins over HA's frontend `IndexView`. Verified ([aiohttp web_urldispatcher.py](https://github.com/aio-libs/aiohttp/blob/master/aiohttp/web_urldispatcher.py), [frontend `__init__.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py), accessed 2026-11-21). The UI therefore uses **path-based routing** (History API), not hash routing.

| Route | Screen | Notes |
|---|---|---|
| `/heatwise/` | S-01 Home | `start_url` of the PWA |
| `/heatwise/room/<uuid>` | S-02 Room detail | `<uuid>` is the room UUID ([ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md)); stable across renames, safe for bookmarks, widgets and notifications |
| `/heatwise/room/<uuid>/schedule` | S-03 Schedule | One screen; the Repeat view and the day shown are local state. The optional `?day=mon…sun` only chooses the day whose group is shown when the screen first loads (an unknown value is ignored; later changes add no history entry) |
| `/heatwise/room/<uuid>/history` | S-04 History | Optional `?range=24h|7d|30d|1y` |
| `/heatwise/settings` | S-05 Settings | |
| `/heatwise/settings/general` | S-05a | |
| `/heatwise/settings/room/<uuid>` | S-05b | Admin |
| `/heatwise/settings/room/<uuid>/fallback` | S-05b Tado fallback schedule | Admin; optional `?day=mon…sun` |
| `/heatwise/settings/defaults` | S-05c | Admin |
| `/heatwise/settings/lease` | S-05e | Admin |
| `/heatwise/settings/presence` | S-05d | Admin, P2 |
| `/heatwise/settings/rooms` | S-06 list | Admin |
| `/heatwise/settings/rooms/new` | S-06 editor | Admin |
| `/heatwise/settings/rooms/<uuid>` | S-06 editor | Admin; also used for archived rooms (restore view) |
| `/heatwise/settings/rooms/<uuid>/split` | S-06 Split room | Admin; active rooms only |
| `/heatwise/settings/devices` | S-07 | Admin, P2 |
| `/heatwise/settings/devices/pair` | S-07a | Admin, P2; never restored from history or cache (see below) |
| `/heatwise/settings/backup` | S-09 | Admin |

**Route rules:**

- **NAV-01** Unknown routes must show "Page not found" with a link to Home. They must not redirect silently.
- **NAV-02** An unknown room UUID shows "This room no longer exists" with a link to Home. An archived room shows "Bedroom was deleted" and, for admins, *Restore*.
- **NAV-03** Admin routes opened by a non-admin show "Only Home Assistant administrators can open this page" with a link to Home.
- **NAV-04** The OAuth callback parameters (`auth_callback`, `code`, `state`) must be removed from the URL with `history.replaceState` once the code is exchanged, because the library does not remove them. Verified ([home-assistant-js-websocket auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts), accessed 2026-11-21).
- **NAV-05** Opening `/heatwise/settings/devices/pair` directly (reload, back/forward, restored tab) must not resume an old pairing session. It shows the start of the pairing flow.
- **NAV-06** Routes must not contain personal data or secrets (privacy rule; room UUIDs are not personal data).

### Back behaviour

- **NAV-07** The header back arrow goes to the **logical parent** (Room detail → Home; Schedule → Room detail; Settings sub-page → Settings). When the user arrived by in-app navigation it uses `history.back()`, so the browser history stays consistent. When the user arrived by deep link (no in-app history), it replaces the current entry with the parent.
- **NAV-08** Sheets and dialogs (period sheet, confirmations, day picker) push a history entry so that the browser, PWA or Android **Back** closes the sheet instead of leaving the screen.
- **NAV-09** Back from S-03 with unsaved changes triggers the "Discard changes?" dialog. The same guard must run on `beforeunload` for a reload or tab close. With the redesigned screen the nav-bar back arrow is a link to the room only while the draft is clean; with unsaved changes it opens the dialog, and **Discard restores the saved schedule and stays on the screen** (the design prototype does not navigate after Discard, `design-spec.md` open point 3), after which the arrow leaves. The router guard still asks for any other way out (browser Back, a link).
- **NAV-10** Switching history ranges uses `replaceState`, not new history entries. Switching the day, the Repeat view or the selected period on S-03 is local state and adds no history entry; tapping a day chip selects that day or group on the same screen. (Retired with the redesign: the day-editor history entry. The `?day=` deep link stays and only sets the day shown on first load.)
- **NAV-11** After login, the pages of the OAuth round trip (`/auth/authorize`, Authentik, `/auth/oidc/*`) remain in the browser's history. Back from Home must not re-enter the login. The UI cannot remove those entries. In the Android wrapper the OAuth round trip runs in the browser, not the WebView ([WA-1](#android-webview)), so this applies only to standalone mode; as a safeguard, [06 – Wrapper architecture](06-android-app.md#wrapper-architecture) should clear WebView history once `/heatwise/` has loaded after a login, and should map system Back to WebView history (and close the app at Home).

### Host-specific navigation

| Host | Behaviour |
|---|---|
| Browser tab | Normal browser navigation. |
| Installed PWA (`display: standalone`) | No browser chrome, so the in-app back arrow (NAV-07) is the main way back on desktop. Android system Back follows history. |
| HA sidebar panel (link-only) | Not a host of the app. The panel at `/heatwise-panel` (it must not be `heatwise`) shows only an "Open Heatwise" button that opens `/heatwise/` in a new browser tab, where normal browser navigation applies. No app routes are mapped into the panel ([Sidebar panel (link-only)](#sidebar-panel-link-only), [OQ-005](open-questions.md#oq-005)). |
| Android WebView | See [Authentication in the UI](#authentication-in-the-ui) and [06 – Wrapper architecture](06-android-app.md#wrapper-architecture). Notifications and widgets deep-link to `/heatwise/room/<uuid>`. Links to other origins (for example the My Home Assistant link) open in the system browser. |

---

## Interaction rules

Rules are numbered (`IR-xx`) so requirements and tests can cite them. All numeric thresholds in the IR-, ST-, SW- and TC- rules and in the UI states table (debounce and timeout values, stale and reconnect thresholds, cache ages, start-up time) are **design proposals**, not design constraints, and may be tuned.

### Control and commands

- **IR-01 Thin client.** The UI must send intents (set override target, set Off, resume, boost, set global mode) and render the room state returned by the integration. It must not compute the effective target, the end of an override, or away/window/preheat effects ([09 – Effective target computation](09-control-logic.md#effective-target-computation)).
- **IR-02 Release-to-commit on the dial.** While dragging, the dial shows the candidate value locally and sends nothing. The command is sent on pointer release.
- **IR-03 Debounce discrete steps.** Taps on − / +, keyboard arrows and mouse-wheel steps are coalesced. The command is sent **1.0 s after the last step** (latest value wins). This keeps writes at transitions only ([DC-8](design-constraints.md#dc-8)) and mirrors the device-side debounce idea in [09 – External-change detection](09-control-logic.md#external-change-detection).
- **IR-04 Temperature step.** The step is **0.5 °C**, a constant of the integration ([04 – Conventions](04-ha-integration.md#conventions)). When HA uses °F, the dial moves in the converted 0.5 °C steps, rounded for display; the integration rounds every input to 0.5 °C after conversion. HomeKit allows 0.1 °C on Tado, see [08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities). Tado's own app step is Unverified ([03 §7](03-tado-app-analysis.md#7-smart-schedule-editor)).
- **IR-05 Limits.** The dial range for a room is the intersection of its zones' minimum and maximum targets as reported by the integration (5–25 °C for Tado V3+ via HomeKit, see [08](08-hardware-tado-homekit.md#exposed-capabilities)). Below the minimum there is one **Off** detent. Values outside the range cannot be selected.
- **IR-06 Optimistic UI with rollback.** After sending, the UI shows the new value at once with a subtle "sending" indicator. When the server's state for that room arrives after the command's success result, it replaces the optimistic value. If the command fails, times out (10 s) or is rejected with `ERR_CONNECTION_LOST`, the UI **rolls back** to the last server state and shows a toast: "Not sent – Living room is still 21°". The UI must not retry control commands automatically. Dropping a command is safer than applying it late (the same principle as [DC-5](design-constraints.md#dc-5): control commands are never queued).
- **IR-07 One command in flight per room.** A newer value for the same room waits until the previous command resolves, then only the latest value is sent.
- **IR-08 No control while not live.** In the reconnecting, unreachable, stale and signed-out states ([UI states](#ui-states)), all controls (dial, Resume, Boost, global mode, schedule save, admin actions) are disabled. The library itself would hold calls made while disconnected until the reconnect ([home-assistant-js-websocket connection.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/connection.ts), Verified, accessed 2026-11-21). The UI must not rely on that, so that a control command is never applied late.
- **IR-09 Contextual actions only.** Resume schedule appears only while a room is overridden. Resume all appears only from 2 manual rooms. "Keep this until" appears only while the room is overridden. Boost shows its remaining time while active. "Use automatic" appears only beside the "Set manually" caption (`heatwise/mode/auto`).
- **IR-10 Global Off has undo, not a confirmation.** Choosing Off applies at once and shows a "Heating off" toast with Undo for 8 s. Undo restores the previous global mode. Away and Home apply without confirmation.
- **IR-26 "Keep this until" (S-02).** The picker never interrupts a change: release-to-commit (IR-02) and debouncing (IR-03) are unchanged, and a change is sent with whatever end the chip shows at that moment.
  - The row is shown only while an override is active, and shows that override's end. Before the first change the end is the room's override policy and is not shown.
  - When the chip is at the room's default, the UI omits `end` on `heatwise/rooms/override/set`, so the server applies the room policy. Otherwise it sends `end` = `{type, duration_min}` with `type` `until_next_block`, `fixed_duration` or `until_resumed`, and `duration_min` (5–720) only for `fixed_duration` ([04 – WebSocket commands](04-ha-integration.md#websocket-commands)).
  - Choosing a different end while an override is active re-sends the current target with the new `end`, under the same rules as any other change (IR-06, IR-07); the result is an app override, labelled "Manual", even if the previous one came from the device. Choosing an end with no active override only sets the end for the next change.
  - The slider covers 5 to 720 min on the stops above, so values outside that range cannot be entered; it is a native range input (arrows step one stop, Page keys five, Home is 5 min, End is *I change it*) with a 44 px touch target. A current length that is not a stop starts on the nearest stop.
  - The picker does not apply to boost, Resume schedule, Resume all or global mode.

### Confirmation and destructive actions

- **IR-11** These actions require a confirmation dialog that names the object and the consequence: delete room, revoke a paired device, import in replace mode, discard unsaved schedule changes, sign out. The destructive button uses the destructive style and is never the default focus.
- **IR-12** Reversible actions (resume, boost, global mode, override) never ask for confirmation.

### Permissions

- **IR-13** Non-admins get control only: dial (with "Keep this until"), Resume, Boost, global mode, and read-only views of schedules and room information. Schedule editing and phone pairing are admin-only ([OQ-003](open-questions.md#oq-003)). Admin-only entries are hidden (S-05). HA read-only users see controls disabled with "View only".
- **IR-14** The server is the enforcement point. The UI handles `unauthorized` as described in S-05 and never retries.

### Units, locale and time

- **IR-15 Units.** Temperatures are shown in HA's configured unit system, as reported by the integration. The UI does not convert stored values itself unless 04 sends a unit with every value.
- **IR-16 Time zone.** Schedule times, block boundaries and override end times are **HA wall-clock times** in HA's configured time zone, as reported by the integration. They must not be converted to the device's time zone. If the device time zone differs, S-02 and S-03 show a small note "Times shown in Home Assistant's time zone (Europe/Berlin)".
- **IR-17 Time format.** 12/24-hour format and the first day of the week follow the browser locale. Durations use short forms ("1 h 30 min").
- **IR-18 Language.** English in MVP. All user-facing strings must be externalised so translations can be added. Room, zone and device names are user data and are never translated.

### Accessibility

- **IR-19 Contrast.** Text must have at least 4.5:1 contrast against its background (3:1 for large text and for icons and control boundaries), in both light and dark themes, aligned with WCAG 2.2 AA (a design standard chosen here; not covered by the research notes).
- **IR-20 Touch targets.** Every interactive element must be at least 44 × 44 CSS px (design system v1.1; was 48), including − / +, the period handles on the day bar (enlarged invisible hit area), and dialog buttons.
- **IR-21 Screen readers.** The dial is a slider with an accessible name ("Living room target temperature") and a value text ("23 degrees, manual until 22:00"). Status glyphs carry the labels in the S-01 table. Heating indicators announce "heating". Toasts and banners use polite live regions; the "Home Assistant unreachable" banner uses an assertive one once.
- **IR-22 Keyboard.** All functions are reachable by keyboard: arrow keys change the dial by one step (debounced per IR-03), Page Up/Down by 1 °C, Home/End to minimum/maximum; the period handles on the day bar are moved with arrow keys in 15-minute steps; focus is visible and trapped in dialogs.
- **IR-23 Not by colour alone.** Every state shown by colour also has an icon or text. The selected segment of a segmented control and the pressed day chip are the exception the redesign leaves open: the design shows them only as an inverse fill (a luminance change, with `aria-checked` / `aria-pressed` for assistive technology) and adds no icon, weight or border (open design item, `e2e/coverage/a11y.md` A11Y-OPEN-9).
- **IR-23a Page transitions.** Navigating to a deeper route (by url segment count, e.g. Home → Room → Schedule) pushes: the new page slides in from the right over the old one, which shifts left underneath (about 330 ms, iOS-like ease). Going back is the exact reverse. Siblings of equal depth do not animate unless the browser history (`popstate`) signals a back. Pages are opaque and never overlap translucently. First load, query-only changes and browsers without View Transitions do not animate.
- **IR-24 Reduced motion.** With `prefers-reduced-motion: reduce`, the dial, sheets and page transitions do not animate, and the heating indicator does not pulse.
- **IR-25 Text scaling.** Layouts must work at 200 % text size without loss of content (tiles wrap; the dial value stays inside the dial).

### Visual direction

- **Visual reference:** the "Simple (iOS-style)" design system v1.1 in [docs/design/redesign/](design/redesign/README.md) (`README.md` rules, `tokens.json` values, `design-spec.md` screen analysis, `screens/*.html` reference screens). It supersedes the colour table below for values; the table keeps the meaning of each token. Dark is the default theme and light is supported, selected in S-05a (System, Light, Dark); `tokens.json` `themes.light` swaps colour values only.
- **Tado-like simplicity, deliberately not HA styling** ([DC-3](design-constraints.md#dc-3)): large numerals, generous whitespace, one accent colour per state, rounded tiles, no cards-within-cards, no HA iconography or theme variables. A small, self-contained icon set is bundled.
- **Colour semantics** (defined as design tokens, each with a light and a dark value):

| Token | Meaning | Light direction | Used on |
|---|---|---|---|
| `heat` | Room is actively heating | warm orange/amber | flame icon, heating band, tile accent |
| `cool` | Lower (saving) targets | cool teal/blue | schedule blocks at the low end of the scale, Away |
| `comfort` | Higher targets | warm red-orange | schedule blocks at the high end of the scale |
| `off` | Off / frost protection | neutral grey | Off target, Off blocks, global Off |
| `manual` | Override active | distinct violet or ink accent | Manual chip, Resume button |
| `alert` | Window open, unavailable, errors | amber/red with icon | glyphs, banners |
| `stale` | Data not live | desaturated, reduced opacity | all values in stale/unreachable states |

- Schedule periods use four temperature bands (Frost, Eco, Comfort, Warm) on the day bar, and every period also shows its number. Warm surfaces mean "heating" only.
- **Light and dark themes** follow the system preference by default (`prefers-color-scheme`). A manual override is stored per device (S-05a). Both themes must meet IR-19.

---

## UI states

### Connection and session states

```mermaid
stateDiagram-v2
    [*] --> Booting
    Booting --> SignedOut: no tokens (standalone) / signed_in false (WebView)
    Booting --> Connecting: tokens found (standalone) / signed_in true (WebView)
    SignedOut --> Connecting: login completed
    Connecting --> Loading: socket authenticated
    Connecting --> Unreachable: ERR_CANNOT_CONNECT / timeout / non-auth refresh error
    Connecting --> SignedOut: ERR_INVALID_AUTH
    Loading --> Connected: initial heatwise/subscribe snapshot received
    Loading --> NotSetUp: integration not loaded / unknown command, no sign that it is starting
    Loading --> Starting: integration not loaded and HA is starting or the entry is loading
    Starting --> Loading: integration answers
    Starting --> NotSetUp: HA running and no (enabled) entry, or grace period over
    Loading --> VersionMismatch: integration_version ≠ UI build version (version endpoint) or ui_version_mismatch
    Connected --> Stale: no message or ping reply for 90 s
    Stale --> Connected: ping reply / fresh snapshot
    Connected --> Reconnecting: socket disconnected
    Stale --> Reconnecting: socket disconnected
    Reconnecting --> Loading: reconnected (resubscribe + fresh snapshot)
    Reconnecting --> Unreachable: still disconnected after 15 s
    Unreachable --> Loading: reconnected
    Reconnecting --> SignedOut: reconnect-error with ERR_INVALID_AUTH
    Connected --> VersionMismatch: integration_version ≠ UI build version after reconnect (version endpoint or ui_version_mismatch)
    NotSetUp --> Loading: integration loaded
```

| State | Entered when | What the user sees | Controls | Exit |
|---|---|---|---|---|
| **Booting** | Page load | Splash with the app icon (≤ 300 ms; skipped if the cached snapshot is available, which is shown dimmed instead) | None | Tokens checked |
| **Loading** | Socket authenticated, waiting for the first snapshot | Cached snapshot dimmed with a thin progress bar, or skeleton tiles when there is no cache | Disabled | Snapshot received |
| **Connected** | Live snapshot received; subscription active | Normal UI | Enabled (per role) | Disconnect, stale, version change |
| **Stale** | Socket appears open but no message or ping reply for **90 s** (the library has no keepalive, so the UI sends `ping` every **30 s** while the page is visible; Verified that the library has no keepalive: [connection.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/connection.ts), accessed 2026-11-21). Also entered on returning to a page that was hidden for > 60 s, until a fresh snapshot arrives | Values dimmed, banner "Updating…" | Disabled | Ping reply or fresh snapshot |
| **Reconnecting** | `disconnected` event; the library reconnects with a delay of `min(tries,5)` seconds and resubscribes. Verified ([connection.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/connection.ts), accessed 2026-11-21) | For the first **3 s** nothing changes (avoids flicker); then a slim "Reconnecting…" banner and dimmed values | Disabled | `ready` → Loading; 15 s → Unreachable |
| **Unreachable** | Initial connect fails, or reconnecting for > 15 s, or a token refresh fails with a non-auth error (network/5xx is not `ERR_INVALID_AUTH`; Verified: [auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts), accessed 2026-11-21) | Persistent banner **"Home Assistant unreachable"** with "Last updated 14:32" (or "2 days ago") and *Retry*; last-known values **read-only**, dimmed ([DC-3](design-constraints.md#dc-3)) | Disabled | Reconnect succeeds |
| **Starting** | Same trigger as NotSetUp (version endpoint 404, or `heatwise/subscribe` fails with `not_loaded` / `unknown_command`), **and** there is good reason to believe Heatwise is on its way (rules below) | Calm loading screen (spinner, "Heatwise is starting…", "This usually takes a few seconds."), `role="status"`, no banner, no set-up button | Disabled | Integration answers → Loading; or the rules below say not set up |
| **NotSetUp** | Same trigger, and Heatwise really looks not set up | S-08 setup state ("Heatwise is not set up in Home Assistant yet." with the set-up button, or the ask-an-administrator text) and "If Home Assistant has just started, this page checks again every few seconds."; no banner | Disabled | Integration loaded (retry every 10 s) |
| **SignedOut** | No tokens, or `ERR_INVALID_AUTH` on connect, refresh (HTTP 400/403) or reconnect | First launch: redirect to login automatically. After an auth error: "You were signed out" screen with *Sign in* (no automatic redirect, to avoid redirect loops when the identity provider is down) | None | Login |
| **VersionMismatch** | The UI's embedded build version differs from `integration_version` from `GET /api/heatwise/version`, or `heatwise/subscribe` fails with `ui_version_mismatch` ([11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates); `api_version` is **not** used for this check) | Three sub-cases. **UI older, update available:** "Updating Heatwise…", then an automatic reload into the new service-worker version (once, SW-10). **UI newer (restart pending):** banner "Restart Home Assistant to finish updating Heatwise". **UI older, update could not be fetched:** banner "Reload to update" with a *Reload* button. The rules are owned by 11 ([UI/integration skew before restart](11-updates-and-versioning.md#uiintegration-skew-before-restart)) | Read-only | Reload / HA restart / versions match |

**Starting vs NotSetUp.** The UI cannot ask Heatwise (it is the thing that does not answer), so it asks Home Assistant, strongest signal first: (1) the websocket `get_config` result's `state` is not `RUNNING` (`NOT_RUNNING`, `STARTING`, `STOPPING`, ...) → Starting; (2) HA is running: `heatwise` is already in `get_config` `components`, or, for an administrator, `config_entries/get` (domain `heatwise`) has an enabled entry in state `not_loaded`, `setup_in_progress` or `setup_retry` → Starting; no entry, or only a disabled one → NotSetUp; (3) when `config_entries/get` is refused (non-admin): if this browser has seen Heatwise load before (a flag in `localStorage`, written when the version handshake succeeds) and Heatwise has been unavailable for less than **2 minutes** → Starting, otherwise NotSetUp. Starting retries every 2.5 s, NotSetUp every 10 s; both are re-decided on every attempt.

**State rules:**

- **ST-01** `ERR_INVALID_AUTH` is the **only** cause of the SignedOut state. `ERR_CANNOT_CONNECT`, `ERR_CONNECTION_LOST`, timeouts, HTTP 5xx and network errors during refresh must lead to Reconnecting or Unreachable and **must never** clear tokens or sign the user out ([research: auth item 8.2](research/auth.md)). This matters because HA can be down for minutes during updates, and a logout would force a new Authentik login for every household member.
- **ST-02** Banners stack in this priority, and only the highest is shown: SignedOut > VersionMismatch > Unreachable > NotSetUp > Reconnecting > Stale > data-reset banner.
- **ST-03** In every non-Connected state, timestamps of the shown data are visible ("Last updated …").
- **ST-04** When the page becomes visible again (visibility change, app resume in the WebView), the UI checks the connection at once: it sends a ping and, if the socket is closed, lets the library reconnect.

### Offline cache of last-known state

| Aspect | Rule |
|---|---|
| What is cached | The latest `heatwise/subscribe` snapshot reduced to display data: global mode, rooms (UUID, name, order, current temperature, effective target, heating flag, status/reason, override end), the schedules last fetched with `heatwise/schedules/get` (for read-only viewing), user role flags, units and time zone, integration and API version, `hassUrl`, the HA user ID, and the time the snapshot was received. |
| What is never cached | Tokens (they live only under the token key), QR pairing payloads and any secret, export files, history data, entity lists for pickers. |
| Where | **IndexedDB**, database `heatwise`, store `snapshot`, one record. If IndexedDB is unavailable, localStorage key `heating.snapshot` may be used. The record carries a `schema` number; a record with an unknown schema is discarded. |
| When written | On every Connected snapshot or delta, throttled to at most once every 10 s, and when the page is hidden. |
| When shown | In Booting/Loading (dimmed) and in Unreachable (read-only). |
| Maximum age shown | Values up to **7 days** old are shown with their age. Older snapshots are not shown; the UI shows only the banner and "No recent data". |
| Isolation | The snapshot is shown only if its `hassUrl` and HA user ID match the current session. |
| Deletion | On sign-out, on a user change, and when the schema changes. |

### Per-room states

The integration reports each room's state and the reason for its effective target ([04 – WebSocket commands](04-ha-integration.md#websocket-commands), [09 – Effective target computation](09-control-logic.md#effective-target-computation)). The UI maps them as follows. The table defines presentation only.

| Room state | Home tile (S-01) | Room detail (S-02) | Controls | Phase |
|---|---|---|---|---|
| Following schedule | Target, no glyph | "Following schedule · 21° until 22:00, then 18°" | Dial, Boost | MVP |
| Off block / global Off | "Off", `off` colour | "Off until 06:30" / "Heating is off for the whole home" | Off block: dial (creates an override). Global Off: the dial stays enabled and creates an override for that room ([09 D1](09-control-logic.md#decisions-and-rationale)) | MVP |
| Manual override (app) | Manual chip | "Manual · <end condition>" + Resume (the end chosen in "Keep this until", or the room policy, [OQ-025](open-questions.md#oq-025)) | Dial, Resume, Boost | MVP |
| Manual – set in Home Assistant (`manual_in_ha`) | ✋ glyph | "**Manual – set in Home Assistant** · <end condition per room policy>" + Resume | Dial, Resume, Boost | MVP |
| Manual – set on device (`manual_on_device`) | ✋+dial glyph | "**Manual – set on device** · <end condition per room policy>" + Resume | Dial, Resume, Boost | MVP |
| Manual – found on device (`manual_found_on_device`) | ✋+dial glyph | "**Manual – found on device** · until <next block>" + Resume | Dial, Resume, Boost | MVP |
| Boost | ⇈ glyph | "Boost · 24 min left" + Resume | Dial (replaces boost with a manual override), Resume | MVP |
| Away | Away target in the readout, "Away" chip in the header row (no second temperature; the tile keeps its size), global control shows Away | "Away · 16°" | Dial (override per 09), Boost | P2 |
| Arriving (reason `arriving`) | Scheduled target, "Arriving" chip in the header row, no glyph | "Someone is on the way home · following schedule" | Dial, Boost | P2 |
| Raised to frost protection (reason `frost_floor`) | Target, no glyph | "Raised to frost protection (10°)" (the configured `general.frost_protection_temp`, default 10 °C, [OQ-009](open-questions.md#oq-009)) | Dial, Boost | MVP |
| Room disabled (reason `disabled`) | Tile greyed, "Disabled" | "This room is disabled" (admins: link to S-06) | All disabled | MVP |
| Preheating | clock+flame glyph, heating indicator | "Preheating for 07:00 (21°)" | Dial, Boost | P3 |
| Window open | window glyph, "Off" | "Window open · heating paused" (and when it closes: "Heating resumes when the window is closed") | Dial disabled with explanation (behaviour owned by [09 – Window handling](09-control-logic.md#window-handling)) | P3 |
| Zone(s) unavailable | All: unavailable glyph, tile greyed, last value or "—". Some: no glyph | All: "Thermostat not responding". Some: "1 of 2 thermostats not responding" | All: dial disabled. Some: enabled | MVP |
| Reading stale | Current temperature dimmed | "Last reading 1 h ago" when the newest reading is older than 60 min | Unchanged | MVP |

---

## Authentication in the UI

All security facts and the threat model are owned by [07 – Auth and networking](07-auth-and-networking.md). This section defines the client behaviour.

### Standalone (browser and installed PWA)

The UI uses `home-assistant-js-websocket` `getAuth()` and `createConnection()` ([DC-3](design-constraints.md#dc-3)).

| Parameter / behaviour | Value | Status |
|---|---|---|
| `hassUrl` | The page origin | — |
| `clientId` | `<origin>/heatwise/` (explicit, so the session is distinguishable from the HA frontend's, whose `clientId` is the origin plus `/`) | HA accepts any `client_id` URL whose `redirect_uri` has the same scheme, host and port, without fetching anything. Verified ([indieauth.py](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/indieauth.py), accessed 2026-11-21) |
| `redirectUrl` | `<origin>/heatwise/` (the library adds `auth_callback=1`) | Verified ([auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts), accessed 2026-11-21) |
| `limitHassInstance` | **`true`** (rejects callbacks whose `hassUrl`/`clientId` do not match; protects against the fake-WS-server issue CVE-2023-41896) | Verified ([auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts); [GHSA-cr83-q7r2-7f5q](https://github.com/home-assistant/core/security/advisories/GHSA-cr83-q7r2-7f5q), accessed 2026-11-21) |
| `saveTokens` / `loadTokens` | Own localStorage key **`heatwise.tokens`**. The UI must never read, write or revoke HA's `hassTokens` | HA's frontend stores tokens under `hassTokens` on the same origin. Verified ([token_storage.ts](https://github.com/home-assistant/frontend/blob/dev/src/common/auth/token_storage.ts), accessed 2026-11-21) |
| PKCE | Used automatically: the library uses S256 PKCE when HA advertises it at `/.well-known/oauth-authorization-server` and `crypto.subtle` is available | Verified ([auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts), accessed 2026-11-21) |
| Token refresh | The library refreshes the access token before connecting when it has expired | Verified ([socket.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/socket.ts), accessed 2026-11-21) |
| Token lifetimes, PKCE support, rotation, revocation | Security facts owned by [07 – HA OAuth for the web UI](07-auth-and-networking.md#ha-oauth-for-the-web-ui) | See 07 |
| Refresh errors | HTTP 400/403 → `ERR_INVALID_AUTH` (SignedOut); anything else → generic error (Unreachable; ST-01) | Verified ([auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts), accessed 2026-11-21) |

**Login sequence:**

```mermaid
sequenceDiagram
    participant UI as Web UI (/heatwise/)
    participant HA as HA /auth/authorize
    participant OIDC as auth_oidc
    participant AK as Authentik
    UI->>HA: top-level navigation (client_id=/heatwise/, PKCE)
    HA->>OIDC: patched authorize page redirects (non-mobile client)
    Note over OIDC: welcome page ("Login with Authentik" + "other" link),<br/>skipped only if default_redirect: true (07 recommends false)
    OIDC->>AK: OIDC login (top-level)
    AK-->>OIDC: callback /auth/oidc/callback
    OIDC-->>HA: finish → authorize?skip_oidc_redirect=true
    HA-->>UI: redirect /heatwise/?auth_callback=1&code=…&state=…
    UI->>HA: POST /auth/token (code + verifier)
    UI->>UI: save under heatwise.tokens, replaceState (NAV-04)
    UI->>HA: WebSocket auth → heatwise/subscribe
```

- `auth_oidc` treats only `client_id`s starting with `https://home-assistant.io/` as mobile, so the UI takes the desktop path: `auth_oidc`'s welcome page (or, with `default_redirect: true`, a direct redirect to Authentik; [07 – HA-side configuration](07-auth-and-networking.md#ha-side-configuration) recommends `false`), then Authentik and back into HA's normal OAuth flow. Verified from source, Medium-High ([welcome.py](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/welcome.py), [injected_auth_page.py](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/injected_auth_page.py), accessed 2026-11-21). v1.1.1 "restores login for external OAuth2 apps". Verified ([hass-oidc-auth releases](https://github.com/christiaangoossens/hass-oidc-auth/releases), accessed 2026-11-21). Not tested end-to-end.
- **AUTH-01** Login must always be a **top-level navigation**. It must never run inside an iframe; the app is never framed (the sidebar panel is link-only, [OQ-005](open-questions.md#oq-005)). Authentik is reported to send `X-Frame-Options: DENY`. Unverified, secondary ([goauthentik/authentik#9712](https://github.com/goauthentik/authentik/issues/9712), search snippet only, accessed 2026-11-21).
- **AUTH-02** In an installed PWA, the login pages are outside the `/heatwise/` scope. Browsers typically show out-of-scope pages in an in-app browser view and return to the app at the `redirect_uri` (Unverified, see [research: auth 8.5](research/auth.md)). This must be tested on Android Chrome and desktop Chrome/Edge.
- **AUTH-03** `auth_oidc` binds its login state to the client IP. A phone that switches between Wi-Fi and mobile data during a login may need to retry. Verified from source, Medium ([provider.py](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/provider.py), accessed 2026-11-21). The signed-out screen should say "If sign-in fails, try again on a stable connection."
- **AUTH-04 Break-glass.** With 07's recommended `default_redirect: false`, the `auth_oidc` welcome page's "other" link is the break-glass path: it leads to the local login, and HA's auth code then returns to `/heatwise/` ([07 – Break-glass access](07-auth-and-networking.md#break-glass-access)). The signed-out screen says so in a short hint ("Authentik down? Choose the other login option on the next page."). If `default_redirect: true` is configured, the UI's "Sign in with a local Home Assistant account" link builds the authorize URL itself and appends `skip_oidc_redirect=true`. Verified that this parameter skips the redirect ([welcome.py](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/welcome.py), accessed 2026-11-21). Whether `getAuth` can be made to use such a URL is Unverified. Opening `/?skip_oidc_redirect=true` is **not** a fallback: it signs in to the HA frontend only, and the app's next authorize request would still redirect to the unavailable Authentik.
- **AUTH-05 Sign-out.** Settings → Sign out (after confirmation, IR-11) calls `auth.revoke()`, which POSTs `/auth/revoke` and clears the saved tokens (Verified, [auth.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts), accessed 2026-11-21). It then deletes the snapshot cache and shows the SignedOut screen. Revoking a refresh token also revokes the access tokens issued from it. Verified ([HA auth API docs](https://contributors.home-assistant.io/core/internals/auth-api/), accessed 2026-11-21). Signing out does **not** end the Authentik session (no front- or back-channel logout), so the next sign-in may complete without a password prompt. Verified ([auth_oidc FAQ](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md), accessed 2026-11-21). The confirmation text must say so.
- **AUTH-06** A sign-out in one tab is noticed in other tabs through the `storage` event on `heatwise.tokens`. They switch to SignedOut without revoking again.
- **AUTH-07** The UI must not render user-controlled strings (room, zone, device, person names) as HTML. Same-origin XSS anywhere on the HA origin can read the tokens of every app on that origin ([07 – Threat model](07-auth-and-networking.md#threat-model)).

<a id="sidebar-panel-embedded-mode"></a>

### Sidebar panel (link-only)

The sidebar panel is **not a host** of the app. It is a sidebar panel that only links to the same app, as [DC-3](design-constraints.md#dc-3) requires ([OQ-005](open-questions.md#oq-005)).

- **Registration.** A minimal `panel_custom` element registered at `url_path` `heatwise-panel`, never `heatwise`, because HA's `IndexView` serves the HA frontend for any path whose first segment is a panel `url_path`. Verified ([frontend `__init__.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py), accessed 2026-11-21). The registration parameters are owned by [04 – Sidebar panel](04-ha-integration.md#sidebar-panel).
- **Content.** One short explanation (for example "Heatwise opens in its own tab.") and one **Open Heatwise** button. Nothing else: no room data, no controls, no status.
- **Link.** The button opens `/heatwise/` in a **new browser tab** (user gesture, without giving the new tab a reference back to the HA tab). The app there runs its standalone auth ([Standalone](#standalone-browser-and-installed-pwa)): if `heatwise.tokens` already exist on the origin, it connects without a login; otherwise it starts the normal top-level login (AUTH-01).
- **What the panel never does.** It never embeds or frames the app, never uses `hass.connection`, never runs a login and never frames Authentik. It registers no service worker, caches nothing and stores no tokens. It needs no role flags; the app applies them after it opens (S-05).
- **Styling.** Self-contained, following [Visual direction](#visual-direction); no HA frontend components or theme variables (TC-01).
- How HA's own Companion app handles the new-tab link was not researched (Unverified). The Heatwise Android app does not use the panel: its WebView loads `/heatwise/` directly ([Android WebView](#android-webview)).

> **Decided ([OQ-005](open-questions.md#oq-005), 2026-11-22):** the sidebar panel is link-only. It shows an "Open Heatwise" button that opens `/heatwise/` in a new browser tab, and never embeds the app, never uses `hass.connection` and never frames Authentik. The former embedded mode (`panel_custom` variant A and iframe variant B) is dropped, so the web UI has two hosts: the browser/installed PWA and the Android WebView.

### Android WebView

The Android app loads `<base URL>/heatwise/` in a WebView ([06 – Wrapper architecture](06-android-app.md#wrapper-architecture)). The UI does **not** run the standalone OAuth flow there: the app signs in to HA in the real browser (Auth Tab) and keeps the refresh token in native code ([06 – Login in the browser](06-android-app.md#login-in-the-browser), [07 – Android app login](07-auth-and-networking.md#android-app-login-browser-login), [OQ-038](open-questions.md#oq-038)). Requirements on the UI and on the wrapper:

- **WA-1 Wrapper auth mode.** When the bridge is present, the UI obtains access tokens only through the bridge message `get_external_auth` and passes them to `home-assistant-js-websocket` as an external-auth object. It keeps them in JavaScript memory only, **never** stores tokens in `localStorage`, and **never** navigates to `/auth/authorize` (the wrapper intercepts that path and starts the native login). A reply `signed_in: false` leads to the SignedOut state; *Sign in* asks native code to start the browser login. Sign-out sends `revoke_external_auth`.
- **WA-2** ST-01 still applies: only `ERR_INVALID_AUTH` or a `signed_in: false` reply leads to SignedOut. A failed native refresh caused by the network leads to Reconnecting or Unreachable.
- JavaScript and DOM storage must be enabled; both are off by default. DOM storage is still needed for the offline snapshot and UI preferences. Verified ([WebSettings](https://developer.android.com/reference/android/webkit/WebSettings), accessed 2026-11-21).
- The WebView keeps only the paired HA origin; Authentik is never loaded in the WebView ([06 – Navigation policy](06-android-app.md#navigation-policy)). This also avoids Google's block on embedded-WebView sign-in when Authentik federates to Google. Verified ([Google Developers Blog](https://developers.googleblog.com/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/), accessed 2026-11-21). Passkeys work because the login runs in the browser.
- The UI must never receive the webhook keys, the pairing key or the HA refresh token. Any native bridge must be origin-restricted (`WebViewCompat.addWebMessageListener` with allowed origins rather than `addJavascriptInterface`, which injects into every frame). Verified ([WebViewCompat](https://developer.android.com/reference/androidx/webkit/WebViewCompat); [GHSA-7jp2-p2fw-mgvf](https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf), accessed 2026-11-21).
- The UI detects the wrapper only through that bridge (feature detection), not by user-agent sniffing. In the wrapper it hides "Install app" hints and may show native-backed items defined by 06 (for example "Pair this phone", which opens the native pairing screen, [06 – Pairing this phone](06-android-app.md#pairing-this-phone)).
- When the bridge's `app_info` reports an app range that is incompatible with the integration's `api_version` ([11 – The JS bridge uses the same rule](11-updates-and-versioning.md#the-js-bridge-uses-the-same-rule)), the UI hides native-backed items and shows the same "Update the app" / "Update the integration" message as the native side.
- Service workers are supported in WebView (`ServiceWorkerController`, API 24+). Verified ([ServiceWorkerController](https://developer.android.com/reference/android/webkit/ServiceWorkerController), accessed 2026-11-21). Full cache-behaviour parity with Chrome is Unverified, so the UI must work correctly (only slower) without its service worker.

---

## PWA manifest

The manifest is a static, unauthenticated file at `/heatwise/manifest.webmanifest`, served without long cache headers ([04 – Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel)). Static paths in HA do not require auth. Verified ([http static.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/static.py), accessed 2026-11-21). Because no credentials are needed, `<link rel="manifest">` must not use `crossorigin="use-credentials"`; that attribute is only needed when the manifest requires credentials. Verified ([MDN: Web app manifests](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest), accessed 2026-11-21).

**Example:**

```json
{
  "id": "/heatwise/",
  "name": "Heatwise",
  "short_name": "Heatwise",
  "description": "Heating control for Home Assistant",
  "start_url": "/heatwise/",
  "scope": "/heatwise/",
  "display": "standalone",
  "orientation": "any",
  "background_color": "#F4F1EC",
  "theme_color": "#F4F1EC",
  "lang": "en",
  "categories": ["utilities", "lifestyle"],
  "icons": [
    { "src": "/heatwise/icons/icon-192.png", "sizes": "192x192", "type": "image/png", "purpose": "any" },
    { "src": "/heatwise/icons/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "any" },
    { "src": "/heatwise/icons/icon-maskable-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" },
    { "src": "/heatwise/icons/icon.svg", "sizes": "any", "type": "image/svg+xml", "purpose": "any" }
  ],
  "shortcuts": [
    { "name": "Rooms", "url": "/heatwise/" }
  ]
}
```

**Manifest rules:**

- **PWA-01** `id`, `start_url` and `scope` must be `/heatwise/`, so the app's identity and scope never include HA's frontend at `/`.
- **PWA-02** The name is **Heatwise** ([OQ-001](open-questions.md#oq-001)). It is the product name, never "Home Assistant", and icons are the project's own ([DC-3](design-constraints.md#dc-3)).
- **PWA-03** `theme_color` in the manifest is the light value. `index.html` sets `<meta name="theme-color">` twice with `media="(prefers-color-scheme: light)"` and `"(prefers-color-scheme: dark)"`, and the UI updates it when the user overrides the theme.
- **PWA-04** iOS and iPadOS are not supported ([OQ-047](open-questions.md#oq-047)), so `index.html` carries no iOS-specific home-screen tags. Supported targets are Android (Chrome and the Android app's WebView) and desktop browsers.
- **PWA-05** The manifest must not contain secrets, the HA URL, or anything user-specific, because it is unauthenticated.
- **PWA-06** The specific effects of individual manifest members (`id`, `shortcuts`, `purpose: maskable`) on each platform were not researched (Unverified). They are low risk; validate on the target platforms.

**Install behaviour:**

| Platform | Behaviour | Status |
|---|---|---|
| Android Chrome | Installable from the browser menu ("Install app" / "Add to Home screen"); opens standalone at `start_url`. The UI may offer an in-app install hint once, on S-05a only (never on S-01, to respect "Nothing else") | Unverified (install criteria not researched) |
| Desktop Chrome / Edge | Installable from the address-bar install icon; opens in its own window | Unverified |
| iPhone / iPad | Not supported ([OQ-047](open-questions.md#oq-047)); no iOS-specific behaviour is designed or tested | — |
| Android app | Not a PWA install; the WebView wrapper ([06](06-android-app.md#wrapper-architecture)) | — |

> **Decided ([OQ-047](open-questions.md#oq-047), 2026-11-21):** iOS is not supported. The PWA targets Android and desktop browsers only; iOS is listed as out of scope in [00 – Non-goals](00-overview.md#non-goals).

---

## Service worker

### Why it is mandatory

HA's frontend registers its own service worker with scope `/`, so once a browser has opened the HA UI, that worker intercepts `/heatwise/*`: navigations are network-first with a fallback to the **HA shell** on errors, and other same-origin files are stale-while-revalidate for 24 h. Verified ([service-worker.ts](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), [register-service-worker.ts](https://github.com/home-assistant/frontend/blob/dev/src/util/register-service-worker.ts), [service-worker-navigation.ts](https://github.com/home-assistant/frontend/blob/dev/src/util/service-worker-navigation.ts), accessed 2026-11-21). The registration with the **most specific scope** controls a page. Verified ([MDN: ServiceWorkerContainer.register()](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register), accessed 2026-11-21). The app **must** therefore register its own worker at `/heatwise/sw.js` with scope `/heatwise/` ([DC-7](design-constraints.md#dc-7)). Without it, users could see a day-old UI after an update, or the HA shell instead of the app while HA restarts.

The very first visit to `/heatwise/` in a browser that already has HA's worker is still handled by HA's worker (ours is not installed yet). That one load can show stale assets or, during an HA restart, the HA shell. This is accepted.

### Rules

- **SW-01 Registration.** `index.html` registers `/heatwise/sw.js` with scope `/heatwise/` in both hosts (browser/PWA and WebView). The link-only sidebar panel registers no worker. `sw.js`, `index.html` and the manifest are served without long-lived caching ([04](04-ha-integration.md#static-ui-serving-and-panel)), following HA's own guidance not to cache HTML and service-worker files. Verified ([HA HTTP integration docs](https://www.home-assistant.io/integrations/http/), accessed 2026-11-21).
- **SW-02 Versioned cache name.** The cache name is `heatwise-ui-<integration_version>-<build_id>` (for example `heatwise-ui-1.4.0-3f9c2a`). The build ID is a content hash of the app shell, so a rebuilt UI with the same integration version still gets a new cache. Versioning rules are owned by [11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates); this document owns the mechanics.
- **SW-03 Precache the app shell.** On `install`, the worker precaches `index.html`, all hashed JS/CSS assets, the icon set, fonts (bundled, never from a CDN) and the manifest. The shell must be **complete**: the app must not lazy-load code chunks at runtime (no lazy Angular routes, [ADR-020](adr/ADR-020-angular-web-ui.md)), so a page left open across an update never requests a chunk that the new version deleted.
- **SW-04 Strategies by request type.**

| Request | Strategy |
|---|---|
| Navigations within `/heatwise/` | **Network-first** with a 4 s timeout; on failure or timeout, the precached `index.html` (offline shell) |
| Hashed assets `/heatwise/assets/*` | Cache-first (immutable; names change with content) |
| Manifest and icons | Stale-while-revalidate within the current cache |
| `/heatwise/sw.js` | Never handled by the worker (the browser fetches it for update checks) |
| `/api/*` (including `/api/heatwise/version` and `/api/websocket`), `/auth/*`, `/.well-known/*`, `/auth/oidc/*` | **Not intercepted**: the worker must not call `respondWith`, so these go straight to the network and are never cached |
| Any other origin (Authentik, My Home Assistant) | Not intercepted |
| Anything else on the origin outside `/heatwise/` | Not intercepted |

  A controlled page's subresource requests reach the worker whatever their URL, so the bypass for `/api/`, `/auth/` and other paths must be explicit, not assumed from the scope.
- **SW-05 Never cache auth or live data.** Token responses, the WebSocket, the version endpoint, history and statistics responses, and export files must never be stored in Cache Storage. HA's token endpoint already sends `Cache-Control: no-store`. Verified ([HA auth `__init__.py`](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/__init__.py), accessed 2026-11-21). The offline view of data uses the IndexedDB snapshot ([UI states](#offline-cache-of-last-known-state)), not the HTTP cache.
- **SW-06 Update detection.** The browser checks `sw.js` on navigations. The UI also calls `registration.update()` when it becomes visible after more than 1 h and after every successful reconnect (an HA restart is the moment a HACS/Marketplace update takes effect).
- **SW-07 Activation (`skipWaiting` policy).** A new worker calls `skipWaiting()` at the end of `install`, so it becomes active immediately and controls the **next load** ([DC-7](design-constraints.md#dc-7)). It does **not** call `clients.claim()`, so pages that are already open keep running their fully loaded old version (SW-03 makes that safe).
- **SW-08 Cleanup.** On `activate`, the worker deletes every cache whose name starts with `heatwise-ui-` and is not its own. It never touches caches it did not create (HA's caches use other names).
- **SW-09 "Updated" toast.** Open pages listen for `controllerchange`. When a new version takes over, they show a non-blocking toast "Heatwise was updated · Reload". Reload is deferred if the schedule editor has unsaved changes. After a load, if the running UI version differs from the last version stored in localStorage (`heating.lastVersion`), the UI shows "Updated to 1.4.0" once.
- **SW-10 Forced update.** If the UI's build version differs from `integration_version` ([11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates), rule 5), the UI calls `registration.update()`, waits for the new worker to activate (at most 10 s), and reloads once (guarded by a sessionStorage flag to avoid reload loops). If the versions still differ, it shows the matching VersionMismatch banner instead: "Restart Home Assistant…" when the UI is newer, "Reload to update" when the UI is older and the update could not be fetched.
- **SW-11 Offline read-only.** With HA unreachable, the cached shell starts, reads the IndexedDB snapshot and shows the Unreachable state. The app must start offline in under 2 s on a mid-range phone when the shell is cached.
- **SW-12 Kill switch.** If a release ships a broken worker, the next `sw.js` must be able to unregister itself and delete its caches. 11 defines when to use it.

> **Decided ([OQ-023](open-questions.md#oq-023), 2026-11-21):** the read-only "Restart Home Assistant to finish updating Heatwise" state is the handling of the gap between an update and the HA restart, when the new UI may be served while the old integration code runs (Verified that updates need a restart: [Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). The UI compares `integration_version` with its build version on every (re)connect and treats `ui_version_mismatch` the same way (SW-10, VersionMismatch; rules in [11 – UI/integration skew before restart](11-updates-and-versioning.md#uiintegration-skew-before-restart), server guard in [04 – UI version guard](04-ha-integration.md#ui-version-guard)).

---

## Data flow

The command catalogue (names, parameters, results, errors, permissions) is owned by [04 – WebSocket commands](04-ha-integration.md#websocket-commands). The names below follow the `heatwise/<resource>/<verb>` pattern and are indicative; where 04 differs, 04 wins. "Admin" marks commands that require `require_admin`.

### Connection lifecycle

1. `GET /api/heatwise/version` (unauthenticated) before and after every connect: compare `integration_version` with the UI's embedded build version ([11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates)). `api_version` covers only the Android/webhook contract and is not used here.
2. WebSocket auth: with the saved tokens (standalone) or with an access token from the bridge (WebView, WA-1).
3. `heatwise/subscribe` with `ui_version` = the embedded build version (subscription, resubscribed by the library after reconnects): an initial snapshot, then pushed updates. Error `ui_version_mismatch` ([04 – UI version guard](04-ha-integration.md#ui-version-guard)) → VersionMismatch. The UI expects it to carry global mode, rooms with display state and reason, user role flags, units and time zone, the count of pending prompts for admins, and a data-reset flag.
4. A ping every 30 s while visible, sent with the library's manual `conn.ping()` (the library has no keepalive of its own; Verified, [connection.ts](https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/connection.ts), accessed 2026-11-21).

### Per screen

| Screen | Reads | Writes / actions |
|---|---|---|
| S-01 Home | `heatwise/subscribe` | `heatwise/mode/set` (global mode; any user), `heatwise/mode/auto` (Use automatic; any user), `heatwise/overrides/resume_all` (Resume all; any user) |
| S-02 Room detail | `heatwise/subscribe` (room slice) | `heatwise/rooms/override/set` (target or Off; optional `end` from "Keep this until", IR-26), `heatwise/rooms/override/resume`, `heatwise/rooms/boost/start` (any user) |
| S-03 Schedule | `heatwise/schedules/get` | `heatwise/schedules/set` (Admin; whole schedule; with `expected_revision`, `revision_conflict` on a concurrent change) |
| S-04 History | Room entity IDs from the snapshot; HA `history/history_during_period` and `recorder/statistics_during_period` (Verified to exist and be readable by non-admins: [history websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/history/websocket_api.py), [recorder websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/websocket_api.py), accessed 2026-11-21) | None |
| S-05a General | Snapshot (versions) | Sign out (HTTP `/auth/revoke` via the library) |
| S-05b Room settings | `heatwise/rooms/get`; `heatwise/schedules/get` with `kind = fallback` | `heatwise/rooms/update` (policy, away temperature, window sensors, preheat); `heatwise/schedules/set` with `kind = fallback` (Tado fallback schedule) (Admin) |
| S-05c Defaults / S-05d Presence / S-05e Tado manual-control timer | `heatwise/settings/get` | `heatwise/settings/set` (Admin) |
| S-06 Room management | `heatwise/rooms/list` (including archived), `heatwise/entities/candidates` (climate entities and sensors with areas, assignment), `heatwise/suggestions/list` (new-thermostat prompts, area import) | `heatwise/rooms/create`, `heatwise/rooms/update`, `heatwise/rooms/delete` (soft), `heatwise/rooms/restore`, `heatwise/rooms/reorder`, `heatwise/suggestions/accept`, `heatwise/suggestions/dismiss` (Admin); Split room = `heatwise/rooms/update` on the source room, then `heatwise/rooms/create` (and `heatwise/rooms/update` / `heatwise/schedules/set` with `kind = fallback` on the new room where needed, [04 – Operations](04-ha-integration.md#operations)) |
| S-07 Paired devices | `heatwise/devices/list` | `heatwise/devices/pair/start` (`name`, `owner_user_id`; returns the QR payload and expiry), `heatwise/devices/pair/cancel`, `heatwise/devices/rename`, `heatwise/devices/revoke`, `heatwise/devices/update` (allow-list, owner) (all Admin). Pairing progress arrives as `device` events on `heatwise/subscribe` ([04 – Subscription events](04-ha-integration.md#subscription-events)) |
| S-08 Setup | Error from `heatwise/subscribe` | Area import via S-06 commands |
| S-09 Backup | — | `heatwise/export` (returns the document), `heatwise/import` with a dry-run/preview step, then a confirmed import (Admin) |

**Data-flow rules:**

- **DF-01** The UI must not subscribe to all HA entity states (`subscribe_entities`). It uses the integration's own subscription, which keeps traffic small and avoids depending on entity IDs.
- **DF-02** Lists for pickers (`heatwise/entities/candidates`) are loaded when the editor opens, not kept in the snapshot.
- **DF-03** All admin commands are also checked on the server. The UI never sends a command it knows the user cannot perform.
- **DF-04** History queries are limited to one room and the selected range, with `minimal_response`/`no_attributes` where the needed values allow it, to keep responses small.

---

## Phasing

Phases follow [DC-3](design-constraints.md#dc-3) (MVP = rooms, overrides, schedules → P2 away/geofencing → P3 window/preheat → extras) and the requirement phases in [01](01-requirements.md).

| Element | MVP | P2 | P3 | Backlog |
|---|---|---|---|---|
| S-01 Home: room tiles, heating indicator, Home/Off control, Resume all, status glyphs (manual, set on device, boost, unavailable) | ✓ | | | |
| S-01: Away segment, automatic-away caption | | ✓ | | |
| S-01: window and preheat glyphs | | | ✓ | |
| S-02 Room detail: dial, duration picker ([OQ-025](open-questions.md#oq-025)), Resume, per-room Boost, status line | ✓ | | | |
| S-03 Schedule editor: Repeat views, day bar with drag handles, periods list, period sheet (split/merge/delete), copy to other days, undo | ✓ | | | |
| S-03: copy to other rooms, per-block "ignore away" | | | | ✓ ([03 §7](03-tado-app-analysis.md#7-smart-schedule-editor)) |
| S-04 History (charts; the statistics sensors it reads ship in MVP, [OQ-008](open-questions.md#oq-008)) | | | | ✓ (*Should*, first extra; [03 §14](03-tado-app-analysis.md#14-history-climate-report)) |
| S-05a General, S-05b override policy, S-05c boost and policy defaults | ✓ | | | |
| S-05b/c away temperatures, S-05d Presence | | ✓ | | |
| S-05b window detection, preheat (Eco/Balance/Comfort) | | | ✓ | |
| S-06 Room management, new-thermostat prompts (including thermostats without an area), area import, split room | ✓ | | | |
| S-07 Paired devices and QR pairing | | ✓ (ships with the Android app) | | |
| S-08 Setup and empty states | ✓ | | | |
| S-09 Export / import | ✓ | | | |
| S-05b Tado fallback schedule, S-05e Tado manual-control timer | ✓ | | | |
| Tado schedule mirror settings ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)) | | | | ✓ |
| Humidity on tiles (appearance option), home-wide Boost all | | | | ✓ |
| Auth (standalone, WebView), PWA manifest, service worker, offline snapshot, all UI states | ✓ | | | |
| Sidebar panel: link-only "Open Heatwise" button ([OQ-005](open-questions.md#oq-005)) | ✓ | | | |

Note: boost scope is decided ([OQ-031](open-questions.md#oq-031)). Per-room boost is MVP (S-02); "Boost all" is **Backlog** in the web UI, which keeps S-01 to the elements in its decision above, and **P2** on the Android Quick Settings tile ([06 – Quick Settings tile](06-android-app.md#quick-settings-tile)). Semantics: [09 – Boost](09-control-logic.md#boost).

---

## Technical constraints

> **Decided (2026-11-22):** the web UI is an **Angular** application built with the Angular CLI (client-side rendering only, eager routes, hand-written service worker, link-only panel not in Angular). The 150 KB size limit is dropped ([ADR-020](adr/ADR-020-angular-web-ui.md)). The component library is not decided yet.

The Angular app must meet these constraints:

- **TC-01 No HA frontend dependency.** The UI must not import HA frontend components, styles or theme variables ([DC-3](design-constraints.md#dc-3)). Its only HA-specific runtime dependency is `home-assistant-js-websocket`.
- **TC-02 Bundle size.** No fixed limit (decided 2026-11-22; the earlier 150 KB limit is dropped). The production build is optimised, and the offline start target (SW-11) still applies. Chart (S-04) and QR (S-07) libraries are part of the precached shell (SW-03), so they must still be bundled and must not load from elsewhere (TC-03).
- **TC-03 No third-party network requests.** No CDNs, web fonts from third parties, analytics or external QR/chart services. Everything is served from `/heatwise/`. This keeps the app working offline and keeps household data and pairing secrets on the HA origin.
- **TC-04 Static build.** The build produces static files that ship inside `custom_components/heatwise/` and are served by the integration ([04 – Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel)). No server-side rendering, no Node runtime on HA.
- **TC-05 Safe rendering.** Text from users or HA (names) is always inserted as text, never as HTML (AUTH-07). In Angular this means interpolation or text bindings only, never `[innerHTML]` or `bypassSecurityTrust…` for such text ([ADR-020](adr/ADR-020-angular-web-ui.md)). A strict Content Security Policy should be set if 04 can serve `index.html` with custom headers (whether static paths allow this is Unverified; [research: auth threat model](research/auth.md)). The policy must fit Angular's needs: `autoCsp` hashes for inline scripts, plus a per-request style nonce or `'unsafe-inline'` in `style-src` ([ADR-020](adr/ADR-020-angular-web-ui.md)).
- **TC-06 Browser support.** Current desktop Chrome/Edge/Firefox/Safari, Chrome on Android and the Android System WebView. iOS and iPadOS are not supported ([OQ-047](open-questions.md#oq-047)). No legacy-browser build.
- **TC-07 Two hosts from the same bundle.** One build serves the browser/PWA and the Android WebView. The mode is chosen at start-up by detecting the Android bridge (WA-1). The link-only sidebar panel is a separate minimal element, not the app bundle ([Sidebar panel (link-only)](#sidebar-panel-link-only), [OQ-005](open-questions.md#oq-005)).
