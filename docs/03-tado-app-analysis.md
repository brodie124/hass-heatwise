# 03 – Tado App Analysis

**Summary.** This document analyses the official tado° app, feature by feature, as used with **Tado V3+** radiator thermostats and the **Internet Bridge**, and notes where **Tado X** differs. For each feature it records what the feature does, which UX patterns Heatwise should copy, where the feature lands in Heatwise (with links to the owning document), what is dropped or changed and why, and which Tado subscription tier the feature needs. It opens with a summary mapping table that assigns every feature a decision (keep / adapt / drop) and a delivery phase that follows [DC-3](design-constraints.md#dc-3)/[DC-4](design-constraints.md#dc-4): **MVP** = rooms, overrides, schedules; **P2** = away and geofencing; **P3** = window detection and preheat; **Backlog** = extras and improvements; **Out of scope** = excluded by the hardware decisions in [DC-8](design-constraints.md#dc-8). This document owns only the analysis and mapping. Behaviour is defined in the linked owning documents, mainly [09 – Control logic](09-control-logic.md) and [05 – Web UI](05-web-ui.md). Tado settings the user must configure are owned by [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings).

**Related documents**

- [00 – Overview (glossary)](00-overview.md#glossary)
- [01 – Requirements](01-requirements.md)
- [04 – HA integration](04-ha-integration.md)
- [05 – Web UI](05-web-ui.md)
- [06 – Android app](06-android-app.md)
- [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md)
- [09 – Control logic](09-control-logic.md)
- [10 – Resilience and backup](10-resilience-and-backup.md)
- Research notes: [Tado app & product](research/tado-app.md), [HomeKit Controller & Tado hardware](research/homekit-tado.md)

---

## Scope and method

- **Product analysed:** the tado° app for V3+ with the Internet Bridge. Its bottom tabs are **Home**, **Settings** and **More**. Verified ([Tado: getting started](https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app), accessed 2026-11-21).
- **Evidence:** all facts come from the research notes [research/tado-app.md](research/tado-app.md) and [research/homekit-tado.md](research/homekit-tado.md). Status markers follow the project convention (Verified / Contradicted / Unverified). Community sources are marked *secondary*.
- **Tiers:** *Free* = the app without a subscription. *Auto-Assist* = Tado's V3+ subscription. *AI Assist* = the Tado X subscription that replaces Auto-Assist on Tado X. Verified ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21; [Tado press release](https://www.tado.com/en/press/from-automation-to-intelligence-tadodeg-turns-15-years-of-data-into-ai-powered-heating-savings), search excerpt, accessed 2026-11-21).
- **Hardware boundary:** Heatwise reaches Tado devices only through HA's HomeKit Controller ([DC-8](design-constraints.md#dc-8)). Anything HomeKit does not expose either stays in the Tado app or is dropped. The capability list is owned by [08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities).
- **Decision vocabulary:** *Keep* = copy the feature and its UX closely. *Adapt* = provide the outcome with a different mechanism. *Drop* = not provided by Heatwise. Where the feature still matters it stays in the Tado app.

## Feature mapping summary

| # | Tado feature | Decision | Phase | Owning doc(s) | Tado tier |
|---|---|---|---|---|---|
| 1 | [Home screen / rooms list](#1-home-screen-and-rooms-list) | Keep | MVP | [05 Screens](05-web-ui.md#screens) | Free |
| 2 | [Quick Actions (home-wide)](#2-quick-actions) | Adapt | MVP (Off, Resume all), P2 (Away), P3 (window) | [05 Screens](05-web-ui.md#screens), [09 Override semantics](09-control-logic.md#override-semantics) | Free; "Switch to Auto" needs Auto-Assist |
| 3 | [Room detail and manual control](#3-room-detail-and-manual-control) | Keep | MVP | [05 Screens](05-web-ui.md#screens), [09 Override semantics](09-control-logic.md#override-semantics) | Free |
| 4 | [Manual-control termination options](#4-manual-control-termination-options) | Adapt (the per-room policy is the default end for every change; per-change duration picker in room detail) | MVP | [09 Override policies](09-control-logic.md#override-policies) | Free |
| 5 | [Boost](#5-boost) | Adapt (per room and home-wide) | MVP (per-room, app); P2 (Android tile, home-wide); Backlog (home-wide in web UI) | [09 Override semantics](09-control-logic.md#override-semantics), [06 Native extras](06-android-app.md#native-extras) | Free |
| 6 | [Resume schedule](#6-resume-schedule) | Keep | MVP | [09 Override semantics](09-control-logic.md#override-semantics), [05 Interaction rules](05-web-ui.md#interaction-rules) | Free |
| 7 | [Smart Schedule editor](#7-smart-schedule-editor) | Adapt | MVP (copy to rooms: Backlog) | [09 Schedule model](09-control-logic.md#schedule-model), [05 Screens](05-web-ui.md#screens) | Free |
| 8a | [Manual Home/Away](#8-homeaway-geofencing-and-preheat-before-arrival) | Keep | P2 | [09 Presence and away](09-control-logic.md#presence-and-away) | Free |
| 8b | [Automatic geofencing](#8-homeaway-geofencing-and-preheat-before-arrival) | Adapt (two rings, Android app) | P2 | [09 Presence and away](09-control-logic.md#presence-and-away), [06 Geofencing design](06-android-app.md#geofencing-design) | Auto-Assist |
| 8c | [Per-room minimum away temperature](#8-homeaway-geofencing-and-preheat-before-arrival) | Adapt (global default + per-room value) | P2 | [09 Presence and away](09-control-logic.md#presence-and-away), [04 Integration-wide settings](04-ha-integration.md#integration-wide-settings) | Free |
| 8d | [Preheat Before Arrival](#8-homeaway-geofencing-and-preheat-before-arrival) | Adapt (arrival lift on the approach ring + learned rate) | P2 (arrival lift), P3 (learned early start) | [09 Preheat](09-control-logic.md#preheat) | Auto-Assist |
| 8e | [Per-block geofencing switch](#8-homeaway-geofencing-and-preheat-before-arrival) | Adapt | Backlog | [09 Schedule model](09-control-logic.md#schedule-model) | Free |
| 9 | [Early Start](#9-early-start) | Adapt (learned preheat) | P3 | [09 Preheat](09-control-logic.md#preheat) | Free |
| 10 | [Open Window Detection](#10-open-window-detection) | Adapt (contact sensors; Tado's own detection stays on until P3 ships, [OQ-050](open-questions.md#oq-050)) | P3 | [09 Window handling](09-control-logic.md#window-handling) | Detection free; automatic action Auto-Assist |
| 11 | [Temperature offset / measuring device](#11-temperature-offset-and-measuring-device) | Drop (stays in Tado app) | n/a (user configures in Tado) | [08 Tado app settings](08-hardware-tado-homekit.md#tado-app-settings) | Free |
| 12 | [Child lock](#12-child-lock) | Drop (the hardware Child Lock stays in the Tado app; its interaction with HomeKit is the required test HV-14; no software lock) | n/a (user configures in Tado) | [08 Tado app settings](08-hardware-tado-homekit.md#tado-app-settings) | Free |
| 13 | [Frost protection / Off](#13-frost-protection-and-off) | Keep | MVP | [09 Effective target computation](09-control-logic.md#effective-target-computation) | Free |
| 14 | [History / Climate Report](#14-history-climate-report) | Keep | Backlog (charts); statistics sensors MVP | [05 Screens](05-web-ui.md#screens), [04 Statistics sensors](04-ha-integration.md#statistics-sensors-p10) | 1 day free; 13 months Auto-Assist |
| 15 | [Energy IQ, Savings, Cost Simulator](#15-energy-iq-savings-and-reports) | Drop (energy-price awareness in Backlog) | Backlog | [01 Requirements](01-requirements.md) (9xx) | Full Energy IQ: Auto-Assist |
| 16 | [Care & Protect](#16-care--protect) | Drop (alert idea in Backlog) | Backlog | [01 Requirements](01-requirements.md) (9xx) | Basic free; enhanced Auto-Assist |
| 17 | [Auto-Assist bundle](#17-auto-assist) | Drop (its outcomes are provided locally, no subscription) | n/a | — | Auto-Assist |
| 18 | [Hot water](#18-hot-water) | Drop (stays in Tado app) | Out of scope | [08 Limitations](08-hardware-tado-homekit.md#limitations) | Free |
| 19 | [Multi-user / home sharing](#19-multi-user-and-home-sharing) | Adapt (HA users: admin configures, others control) | MVP | [04 WebSocket commands](04-ha-integration.md#websocket-commands), [07 Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc) | Free; multiple homes Auto-Assist |
| 20 | [Notifications](#20-notifications) | Adapt (Android notifications) | P2 (presence, set on device), P3 (window) | [06 Native extras](06-android-app.md#native-extras) | Free (signed-in home only) |
| 21 | [Offline Smart Schedule](#21-offline-smart-schedule) | Keep in Tado (failsafe dependency) | n/a | [08 Limitations](08-hardware-tado-homekit.md#limitations), [10 Failure modes](10-resilience-and-backup.md#failure-modes) | Free |
| 22 | [Appearance settings](#22-settings-and-appearance) | Adapt | Backlog | [05 Screens](05-web-ui.md#screens) | Free |
| 23 | [Multiple homes, flow temperature optimisation, Smart AC, Air Comfort](#23-features-not-carried-over) | Drop | Out of scope | — | Mixed |

---

## Feature analysis

### 1. Home screen and rooms list

- ***What it does:*** The top of the Home tab holds Quick Actions ([§2](#2-quick-actions)). Below them is a list of room tiles. Each tile shows the **current temperature (large)**, the **target temperature (small)** and humidity, which can be hidden under Appearance. The tile colour shows the state: energy-saving, higher temperature, or off/frost protection. Below the rooms are *Skills* tiles (Air Comfort, Geofencing, Energy IQ, Care & Protect), which the user can reorder or hide. Verified ([Tado: getting started](https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app), accessed 2026-11-21).
- ***UX patterns worth copying:***
  - Large current temperature with a small target. This is exactly [DC-3](design-constraints.md#dc-3).
  - Colour encodes state, so the tile needs little text.
  - One tap from tile to room detail.
- ***Maps to in Heatwise:*** the rooms list in [05 – Screens](05-web-ui.md#screens): large current temperature, small target, heating indicator. Room data comes from the room model in [04 – Store schema](04-ha-integration.md#store-schema). The heating indicator uses `hvac_action`, which HomeKit exposes ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)).
- ***Dropped / changed and why:***
  - Skills tiles are dropped. [DC-3](design-constraints.md#dc-3) limits the home screen to the list of rooms.
  - Humidity on tiles is not in [DC-3](design-constraints.md#dc-3). It may be offered as an Appearance option in the Backlog ([§22](#22-settings-and-appearance)).
  - Global Home/Away/Off sits at the top instead of Tado's mix of Quick Actions ([DC-3](design-constraints.md#dc-3)).
- ***Tado subscription tier:*** Free.

### 2. Quick Actions

- ***What it does:*** Home-wide buttons above the room list. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
  - **Boost Heating**: see [§5](#5-boost).
  - **Turn OFF**: all rooms go to frost protection until *Resume Schedule* or a manual change.
  - **Resume Schedule**: every room goes back to its Smart Schedule.
  - **Switch to Home / Away** (free tier) or **Switch to Auto** (Auto-Assist).
  - **Turn heating off** for each room with a detected open window (free tier). Also Verified ([Tado: Open Window Detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), accessed 2026-11-21).
  - The buttons are **contextual**. For example, "Switch to Away" appears only when the home state doesn't match where people are, and "Resume Schedule" only when some room is off-schedule.
- ***UX patterns worth copying:*** contextual actions that appear only when they apply. This keeps the home screen calm and still makes the corrective action one tap away.
- ***Maps to in Heatwise:***
  - Turn OFF → global mode **Off** ([glossary](00-overview.md#glossary), [09 – Effective target computation](09-control-logic.md#effective-target-computation)). MVP.
  - Resume Schedule → a "Resume all" action, shown only while at least one room has an override ([09 – Override semantics](09-control-logic.md#override-semantics), [05 – Screens](05-web-ui.md#screens)). MVP.
  - Switch to Home / Away → global mode **Home/Away** ([09 – Presence and away](09-control-logic.md#presence-and-away)). P2.
  - "Turn heating off" for an open window → not needed, because Heatwise acts automatically on contact sensors ([§10](#10-open-window-detection)). P3.
- ***Dropped / changed and why:*** "Switch to Auto" is dropped. Heatwise presence is always automatic when phones are paired, and a manual Home/Away choice is an explicit global mode. How a manual choice interacts with automatic presence is defined in [09 – Presence and away](09-control-logic.md#presence-and-away).
- ***Tado subscription tier:*** Free, except "Switch to Auto" (Auto-Assist).

### 3. Room detail and manual control

- ***What it does:*** Verified ([Tado: app manual change](https://support.tado.com/en/articles/3405566-can-i-adjust-the-temperature-manually-on-my-app-how-long-does-this-manual-change-stay-active), accessed 2026-11-21; [Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21).
  - The user drags a vertical **slider** and lets go. This creates *Manual Control*.
  - A **pencil icon** opens a horizontal slider to choose this change's duration ([§4](#4-manual-control-termination-options)).
  - The room screen also opens the room's Smart Schedule, its Climate Report and the duration editor ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21).
  - While the room is in Manual Control, the app offers cancelling it, which resumes the schedule.
  - Changes made on the device (dial) follow the room's default duration ([§4](#4-manual-control-termination-options)).
- ***UX patterns worth copying:***
  - One big control per room.
  - Release-to-commit: the value is sent when the user lets go, not while dragging. This also fits the rule in [DC-8](design-constraints.md#dc-8) to write only at transitions.
  - The duration is a default chosen in settings, not a question asked on every change, with an optional per-change choice next to the control.
  - A visible manual-control state with a one-tap cancel.
- ***Maps to in Heatwise:*** the room-detail dial in [05 – Screens](05-web-ui.md#screens) and [05 – Interaction rules](05-web-ui.md#interaction-rules). Every change in the app becomes a manual override that ends as the room's override policy says, unless the user picks another end in the duration picker, with a prominent "Resume schedule" button ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025))). Semantics are in [09 – Override semantics](09-control-logic.md#override-semantics). The integration writes the room's target to every zone of the room, because HomeKit exposes one climate entity per Tado device ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)).
- ***Dropped / changed and why:*** Tado's pencil-icon duration slider becomes a small duration picker under the dial, pre-set to the room's policy ([§4](#4-manual-control-termination-options)). Device-originated changes are not Tado's "Manual Control on tado° device" in Heatwise. The integration detects them as external changes and applies the room's override policy ([09 – External-change detection](09-control-logic.md#external-change-detection)).
- ***Tado subscription tier:*** Free.

### 4. Manual-control termination options

- ***What it does:***
  - Each Tado room has a default **"Manual Control on tado° device"** duration under *Settings > Rooms & Devices > room*. It applies to dial and smart-home changes. The options are:
    - **Until next automatic change**: lasts until the next block with a *different* temperature, or until Home/Away switches. Early Start does not trigger with this option.
    - **Timer**: Smart Schedule and geofencing are ignored until the timer ends.
    - **Until you resume schedule**: lasts until it is ended on the device or cancelled in the app.
    - Verified ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21).
  - In the app, each change can pick its own duration: Timer (up to **12 h**), Until next time block, or Until you resume schedule. Verified ([Tado: app manual change](https://support.tado.com/en/articles/3405566-can-i-adjust-the-temperature-manually-on-my-app-how-long-does-this-manual-change-stay-active), accessed 2026-11-21).
  - Tado X has the same three options under the same path. Verified ([Tado X: manual change](https://help.tado.com/en/articles/9230283-can-i-adjust-my-heating-manually-on-my-tado-x-devices-how-long-does-a-manual-change-stay-active), accessed 2026-11-21).
- ***UX patterns worth copying:*** a small, fixed set of named end conditions, configured per room as the default, with the same three choices offered per change in the app.
- ***Maps to in Heatwise:*** per-room override policies: *until next block* (default), *fixed duration*, *until resumed* ([DC-9](design-constraints.md#dc-9)). The room policy is the default end condition for every manual change, whether made in the app, through an entity or outside Heatwise (dial, Tado app, other HA users) ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025))). These are defined in [09 – Override policies](09-control-logic.md#override-policies) and set in advanced settings ([05 – Screens](05-web-ui.md#screens)).
- ***Dropped / changed and why:***
  - Heatwise's *until next block* ends at the next boundary where the scheduled target changes, like Tado's "Until next automatic change", because a boundary that keeps the same temperature would otherwise end an override with no visible effect ([09 – End conditions](09-control-logic.md#end-conditions)).
  - A per-change duration picker is in **MVP**: room detail offers "Until next schedule change", "For …" (a slider from 5 min to 12 h, 5–720 min, matching Tado's 12 h timer limit) and "Until I resume", pre-set to the room policy ([05 – S-02 Room detail](05-web-ui.md#s-02-room-detail)).
  - The Tado-side setting is reused for a different purpose. In Heatwise it is the **lease** timer, set to Timer = 2 h ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings), [09 – Lease pattern](09-control-logic.md#lease-pattern)).
- ***Tado subscription tier:*** Free.

### 5. Boost

- ***What it does:*** **Boost Heating** is a home-wide Quick Action. All heating rooms go to "the maximum temperature" for **30 min**. Pressing it again restarts the 30 min. Rooms then return to schedule. Hot water and Smart AC rooms are not affected. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
  - V3+ has no per-room boost in the app. Community requests exist. Unverified (secondary, search excerpt only: [Tado community: Boost individual room](https://community.tado.com/en-gb/discussion/8776/boost-individual-room), accessed 2026-11-21).
- ***UX patterns worth copying:*** one tap, a fixed short duration, pressing again restarts, and an automatic return to schedule.
- ***Maps to in Heatwise:*** **boost** ([glossary](00-overview.md#glossary)) is an override with a fixed duration and a high target ([09 – Override semantics](09-control-logic.md#override-semantics)). Entry points:
  - the room-detail screen ([05 – Screens](05-web-ui.md#screens)), per-room boost, MVP;
  - a home-wide "Boost all" action: on the Android Quick Settings tile in P2 ([06 – Native extras](06-android-app.md#native-extras)); in the web UI in the Backlog ([05 – Phasing](05-web-ui.md#phasing)), as decided below.
- ***Dropped / changed and why:***
  - Heatwise adds a **per-room** boost, which Tado V3+ lacks.
  - The boost target and duration should be configurable, with defaults of 30 min and the device maximum (25 °C via HomeKit; see [08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)).

> **Decided ([OQ-031](open-questions.md#oq-031), 2026-11-21):** both boost scopes as proposed: per-room boost (room detail, MVP) and home-wide boost (Android tile in P2; web UI action in the Backlog), with defaults of 30 min and 25 °C, configurable in integration-wide settings ([09 – Boost](09-control-logic.md#boost)).

- ***Tado subscription tier:*** Free.

### 6. Resume schedule

- ***What it does:*** the room screen offers cancelling Manual Control, which resumes the Smart Schedule. Home-wide, the *Resume Schedule* Quick Action resumes every room. Verified ([Tado: app manual change](https://support.tado.com/en/articles/3405566-can-i-adjust-the-temperature-manually-on-my-app-how-long-does-this-manual-change-stay-active), accessed 2026-11-21; [Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
- ***UX patterns worth copying:*** Resume is prominent only while an override exists. A home-wide variant appears when any room is off-schedule.
- ***Maps to in Heatwise:*** **Resume schedule** ([glossary](00-overview.md#glossary)) cancels the override, and the room follows its scheduled target ([09 – Override semantics](09-control-logic.md#override-semantics)). It appears on room detail, as "Resume all" on the home screen, and as an action on the Android "set on device" notification ([06 – Native extras](06-android-app.md#native-extras)).
- ***Dropped / changed and why:*** in Heatwise, "Resume" always means the **integration's** schedule. HomeKit has no Auto mode, so the integration cannot hand a zone back to Tado's own schedule. Tado's schedule only resumes when the lease expires ([08 – Limitations](08-hardware-tado-homekit.md#limitations)).
- ***Tado subscription tier:*** Free.

### 7. Smart Schedule editor

- ***What it does:*** Verified ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21) unless marked otherwise.
  - **Block model:** each room has **Home** and **Away** tabs. Each day is a 24-hour bar from 00:00 to 24:00, and the start of the first block and end of the last are fixed. *Add time block* sets a start and end, and overlapping blocks are adjusted or deleted automatically. Each block is either **heating off** (frost protection, 5 °C) or **on** with a target temperature. The **minimum block length is 15 min**, and a day must have at least one block.
  - **Day groupings:** Mon–Sun, Mon–Fri + Sat + Sun, or each day separately. That all three timetables are stored and can be switched between is Unverified (secondary, search excerpt only).
  - **Copy:** day to day (copy icon, then paste; paste works across groupings and cannot be undone), and room to room (replaces the target rooms' schedules; heating rooms only).
  - **Per-block Geofencing switch** under *Advanced Settings*, on by default. When off, the block runs whatever the Home/Away state. Verified ([Tado: block geofencing switch](https://support.tado.com/en/articles/3477795-what-does-the-geofencing-switch-do-for-a-time-block-in-my-smart-schedule), accessed 2026-11-21).
  - **Temperature step:** not documented ("scroll to adjust"). Unverified. Over HomeKit the target range is 5–25 °C with `minStep` 0.1 ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)).
  - **Schedule settings (gear icon):** Early Start on/off ([§9](#9-early-start)).
- ***UX patterns worth copying:***
  - A full-day strip with fixed ends, so a day can never have gaps.
  - Automatic overlap resolution instead of validation errors.
  - A 15-minute minimum block and grid.
  - Copy day to other days ([DC-3](design-constraints.md#dc-3)), and day-group presets (all days / weekdays + weekend / each day) as an editing shortcut.
  - Off as a block type.
- ***Maps to in Heatwise:*** the per-day block-strip editor in [05 – Screens](05-web-ui.md#screens). The semantics (blocks covering 00:00–24:00, Off blocks, granularity) are in [09 – Schedule model](09-control-logic.md#schedule-model), and storage is in [04 – Store schema](04-ha-integration.md#store-schema). MVP.
- ***Dropped / changed and why:***
  - **No separate Away schedule.** Away is a global-mode modifier with per-room away temperatures ([§8](#8-homeaway-geofencing-and-preheat-before-arrival), [09 – Presence and away](09-control-logic.md#presence-and-away)). This keeps one schedule per room, as defined in the [glossary](00-overview.md#glossary).
  - **Off blocks** are kept. They are written as HomeKit Off by default, or as a frost setpoint per `general.off_strategy` ([09 – Write rules](09-control-logic.md#off-writes)), with an explicit Heat before every later setpoint because of the Tado Off-state revert ([08 – Limitations](08-hardware-tado-homekit.md#limitations)). Tado's own fallback schedule uses blocks at the frost protection temperature (`general.frost_protection_temp`, default 10 °C) instead of Off ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings), [OQ-009](open-questions.md#oq-009)).
  - **Copy to other rooms** moves to the Backlog. It is useful, but [DC-3](design-constraints.md#dc-3) asks only for copy to other days.
  - **Per-block geofencing switch** (block ignores Away) moves to the Backlog. Its use case, a cleaner or children without phones, is real but post-P2.
  - Tado's fallback schedule still uses Tado's editor. The user sets it by hand or through the optional schedule mirror ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)), and enters the same schedule in Heatwise as the room's fallback schedule so Tado reverts can be recognised ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)).

> **Decided ([OQ-030](open-questions.md#oq-030), 2026-11-21):** block boundaries lie on a 15-minute grid with a 15-minute minimum block length ([09 – Validation rules](09-control-logic.md#validation-rules), SCH-4), so Heatwise schedules can be reproduced in Tado's editor, which enforces the same 15-minute minimum.

- ***Tado subscription tier:*** Free.

### 8. Home/Away, geofencing and Preheat Before Arrival

- ***What it does:***
  - **Home/Away state** is shared by the whole home ("last person leaves / first arrives"). Verified ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21).
  - **Free tier:** geofencing is advisory. "Switch to Home/Away" Quick Action buttons appear when the state doesn't match where people are, and a manual choice holds until changed. **Auto-Assist:** Home/Away switches automatically. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
  - **Per-room Minimum Away Temperature** is set on the room schedule's Away tab. It is the lowest the room may fall to in Away mode. Verified ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21).
  - **Preheat Before Arrival** (Auto-Assist, V3+) has three levels. *Eco* reaches the target only after arrival. *Balance* is a compromise. *Comfort* reaches the target shortly before arrival. With Preheat off, the minimum away temperature is held until Home mode. A manual Home/Away choice suspends automatic geofencing and Preheat until the user switches back to Auto. Verified ([Tado: Preheat Before Arrival](https://help.tado.com/en/articles/12381323-what-is-preheat-before-arrival), search excerpt, accessed 2026-11-21; [Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21).
  - Geofencing uses **one radius** for both directions, reportedly about 400 m by default. Unverified (secondary, search excerpt only: [Tado community: Geofencing radius](https://community.tado.com/en-gb/discussion/17467/geofencing-radius), accessed 2026-11-21).
- ***UX patterns worth copying:***
  - One home state for everyone.
  - Preheat aggressiveness as a three-level named choice (Eco / Balance / Comfort) rather than raw numbers.
  - A contextual prompt when the state looks wrong.
  - A per-block "ignore away" switch.
- ***Maps to in Heatwise:***
  - Global mode Home/Away and house presence derived from all paired phones: [09 – Presence and away](09-control-logic.md#presence-and-away). P2.
  - Geofencing in the Android app with two **rings**: [06 – Geofencing design](06-android-app.md#geofencing-design). P2.
  - Per-room away temperature, with an integration-wide default ([04 – Integration-wide settings](04-ha-integration.md#integration-wide-settings)). P2.
  - Approach ring: a fresh approach event lifts a presence-set Away so rooms return to their schedule before arrival (the **arrival lift**, [09 – Approach-triggered preheat](09-control-logic.md#approach-triggered-preheat)). P2.
  - Learned early start before block boundaries, including blocks that start while someone is approaching: [09 – Preheat](09-control-logic.md#preheat). P3. The Eco/Balance/Comfort control is the UX model for its aggressiveness; it scales the block-preheat lead time, not the arrival lift ([09 – Preheat level](09-control-logic.md#preheat-level-ui)).
- ***Dropped / changed and why:***
  - Tado's single radius becomes two rings ([DC-5](design-constraints.md#dc-5)). The approach ring gives preheat without Tado's arrival prediction.
  - Presence is automatic for free, because it runs locally in HA, which is one of the improvements over Tado listed in [DC-4](design-constraints.md#dc-4).
  - Tado's own geofencing must not act on the fallback schedule ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)).
- ***Tado subscription tier:*** manual Home/Away and minimum away temperature: Free. Automatic geofencing and Preheat Before Arrival: Auto-Assist (V3+) / AI Assist (Tado X).

### 9. Early Start

- ***What it does:*** starts heating before a block so the room reaches the target at the block start. Tado says it is "designed for slow heating systems" and radiators usually don't need it. It is turned on or off in the Smart Schedule settings (gear icon). Verified ([Tado: Early Start](https://support.tado.com/en/articles/3478195-why-does-my-tado-start-heating-before-the-time-i-have-set-in-the-smart-schedule), accessed 2026-11-21). Reports that it starts far too early are Unverified (secondary, search excerpt only).
- ***UX patterns worth copying:*** a single per-room on/off switch, with the timing worked out automatically.
- ***Maps to in Heatwise:*** **preheat (early start)** before block boundaries, using a per-room **heating rate** learned incrementally from observed heating episodes and bootstrapped from HA recorder history ([09 – Preheat](09-control-logic.md#preheat)). P3. The setting sits in advanced room settings ([05 – Screens](05-web-ui.md#screens)).
- ***Dropped / changed and why:*** Tado's Early Start acts only on Tado's own schedule, which runs only as the fallback. It should be **off** in the Tado app ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)). Heatwise learns the rate from its own observed heating episodes (bootstrapped once from HA history) instead of using Tado's opaque algorithm. Readings flagged as reconnect glitches must be excluded from learning ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)).
- ***Tado subscription tier:*** no subscription mentioned. Verified, Medium ([Tado: Early Start](https://support.tado.com/en/articles/3478195-why-does-my-tado-start-heating-before-the-time-i-have-set-in-the-smart-schedule), accessed 2026-11-21).

### 10. Open Window Detection

- ***What it does:*** detects "sudden changes in temperature or humidity" on the room's Measuring Device. Verified ([Tado: Open Window Detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), accessed 2026-11-21).
  - It is turned on or off **per room** under *Settings > Open Window Detection*.
  - The shut-off lasts **15 min** by default and can be changed (range not stated).
  - The user can cancel the shut-off in the app or by turning the dial. After a shut-off, detection is blocked for 15 min.
  - There is no notification if the room is Off or the home is Away.
  - Free tier: notification plus a "Turn Heating OFF" Quick Action. Auto-Assist: automatic shut-off.
- ***UX patterns worth copying:*** a per-room on/off switch, a configurable shut-off duration, cancel by touching the dial, a lock-out after a shut-off, and no notifications when heating is already off.
- ***Maps to in Heatwise:*** the **window open state** driven by contact sensors, which sets the room's zones Off ([DC-8](design-constraints.md#dc-8)): [09 – Window handling](09-control-logic.md#window-handling). P3. The "window open, heating paused" notification is in [06 – Native extras](06-android-app.md#native-extras).
- ***Dropped / changed and why:*** Tado's temperature-drop heuristic is replaced by contact sensors. HomeKit exposes no open-window state, and humidity arrives only in roughly 5 % steps ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)), so a local heuristic would be weak. Tado's own detection therefore **stays on until Heatwise's window handling (P3) ships** and is switched off per room then ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings), [OQ-050](open-questions.md#oq-050)). Until then (MVP and P2), a Tado window shut-off reaches Heatwise as a device change and is handled like any external change: the room's override policy applies and the room shows "Manual – set on device" ([09 – External-change detection](09-control-logic.md#external-change-detection)), unless the hardware test (HV-17 in [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)) shows it can be recognised reliably. The Tado-originated-change rules are not extended to cover it, because it cannot be reliably attributed to Tado ([OQ-010](open-questions.md#oq-010)).
- ***Tado subscription tier:*** detection and notification: Free. Automatic shut-off: Auto-Assist.

### 11. Temperature offset and measuring device

- ***What it does:*** *Settings > Rooms & Devices > room > Temperature Offset* (up/down arrows, then confirm) adjusts the reading of the room's **Measuring Device**. The same menu chooses which device measures the room. Range and step are not documented (Unverified). Verified ([Tado: temperature offset](https://support.tado.com/en/articles/3405606-i-think-that-the-real-inside-temperature-is-higher-lower-than-what-tado-is-showing-what-can-i-do), accessed 2026-11-21).
- ***UX patterns worth copying:*** none needed in Heatwise.
- ***Maps to in Heatwise:*** a Tado app setting the user configures ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)). It is the substitute for external sensors ([DC-8](design-constraints.md#dc-8), [ADR-014](adr/ADR-014-no-external-temperature-sensors.md)). Because the target setup uses it, the offset test (HV-16 in [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)) is required ([OQ-050](open-questions.md#oq-050)).
- ***Dropped / changed and why:*** HomeKit does not expose the offset, and `CurrentTemperature` is read-only, so Heatwise cannot set it ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)). External sensors driving valves are out of scope ([DC-4](design-constraints.md#dc-4)).
- ***Tado subscription tier:*** Free.

### 12. Child lock

- ***What it does:*** *Settings > Rooms & Devices > thermostat > Child Lock*, per Smart Radiator Thermostat. The device ignores dial changes, while the schedule and Home/Away still work. Verified ([Tado: Child Lock](https://support.tado.com/en/articles/4849684-what-is-child-lock), accessed 2026-11-21). If the device cannot connect, the lock is removed by taking the head off the radiator. Verified ([Tado: deactivate Child Lock](https://support.tado.com/en/articles/4849690-how-can-i-deactivate-child-lock-when-the-smart-radiator-thermostat-can-t-connect-to-the-app), search excerpt, accessed 2026-11-21).
- ***UX patterns worth copying:*** none needed in Heatwise.
- ***Maps to in Heatwise:*** nothing. The hardware Child Lock stays in the Tado app, as a setting the user may enable per device ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)). Because the target setup uses it, its interaction with HomeKit writes is a **required** test (HV-14, [OQ-050](open-questions.md#oq-050)).
- ***Dropped / changed and why:*** Heatwise cannot set the hardware lock, because it is not exposed via HomeKit. A software lock that reverts dial changes is not provided: it was dropped so that physical valve controls always work ([DC-10](design-constraints.md#dc-10), [OQ-026](open-questions.md#oq-026)). Whether the hardware lock also blocks HomeKit writes is Unverified and is tested in the required test HV-14 ([08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)).
- ***Tado subscription tier:*** Free.

### 13. Frost protection and Off

- ***What it does:*** an Off block or the *Turn OFF* Quick Action holds the room at frost protection, **5 °C**. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21; [Tado: frost protection](https://support.tado.com/en/articles/3403597-how-does-frost-protection-work), accessed 2026-11-21).
- ***UX patterns worth copying:*** call it "Off" in the UI and keep frost protection implicit. Use a distinct tile colour for Off.
- ***Maps to in Heatwise:*** global mode **Off**, Off blocks and the window open state all produce an Off effective target ([09 – Effective target computation](09-control-logic.md#effective-target-computation)). MVP. A HomeKit Off is a manual Off at Tado's 5 °C frost-protection floor ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)). Separately, Heatwise has its own configurable frost protection temperature (`general.frost_protection_temp`, default 10 °C): the floor for every numeric target and the value used where Off cannot be written, for example in the Tado fallback schedule or when Off is written as a frost setpoint ([OQ-009](open-questions.md#oq-009)).
- ***Dropped / changed and why:*** leaving Off needs an explicit Heat command because of the Tado Off-state revert ([08 – Limitations](08-hardware-tado-homekit.md#limitations)). This affects [09 – Write rules](09-control-logic.md#write-rules).
- ***Tado subscription tier:*** Free.

### 14. History (Climate Report)

- ***What it does:*** Verified ([Tado: history](https://support.tado.com/en/articles/5086312-where-can-i-find-a-history-of-my-heating-or-cooling-activity), search excerpt, accessed 2026-11-21).
  - A per-room chart of room temperature, outside temperature and weather, and **heat request** (wavy-line levels, grey shading).
  - Colour bands: **green** = Away, **light grey** = Manual Control, **dark grey** = offline, **black** = open window. Gaps in the curve show connectivity problems.
  - Tap, hold and slide to inspect values.
  - History depth is **1 day** on the free tier and **13 months** with Auto-Assist. Verified ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21).
- ***UX patterns worth copying:*** coloured mode bands behind the temperature curve (away, override, offline, window open), heating-demand shading, visible gaps for missing data, and scrub-to-inspect.
- ***Maps to in Heatwise:*** a per-room history chart of current temperature, effective target and heating periods (from `hvac_action`), read from HA recorder/statistics ([05 – Screens](05-web-ui.md#screens); requirements in the 7xx range of [01 – Requirements](01-requirements.md)). History depth follows the user's recorder settings, with no subscription.
- ***Dropped / changed and why:*** HomeKit exposes no valve position or heating power, so the heat-request *levels* become an on/off heating band from `hvac_action`. What "heating" means on Tado (valve open or boiler call) is Unverified ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)). The outside-temperature overlay is optional (it would need a weather entity) and goes with the weather-awareness Backlog item.

> **Decided ([OQ-008](open-questions.md#oq-008), 2026-11-21):** history charts stay **Backlog** with priority *Should*, first among the extras; the three per-room statistics sensors ship in **MVP** so long-term statistics accumulate before the charts arrive ([04 – Statistics sensors](04-ha-integration.md#statistics-sensors-p10)).

- ***Tado subscription tier:*** 1 day Free; 13 months Auto-Assist.

### 15. Energy IQ, Savings and reports

- ***What it does:***
  - **Energy IQ** estimates consumption and cost from meter readings or bills and tariffs. Verified ([Tado: Energy IQ](https://support.tado.com/en/articles/6185879), search excerpt, accessed 2026-11-21; [Tado: consumption data](https://help.tado.com/en/articles/7188026-how-do-i-add-my-consumption-data-for-energy-iq), search excerpt, accessed 2026-11-21).
  - All users get a monthly **Savings** summary: hours in Away via geofencing and hours at energy-saving schedule temperatures. Verified ([Tado: getting started](https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app), accessed 2026-11-21).
  - A **Cost Simulator** estimates savings from lowering a room's temperature. Unverified (search excerpt only).
- ***UX patterns worth copying:*** a monthly summary told as plain statements ("X hours in Away") rather than raw numbers.
- ***Maps to in Heatwise:*** nothing in MVP–P3. The **energy-price awareness** improvement ([DC-4](design-constraints.md#dc-4)) is a Backlog item. A simple "hours in Away / hours below comfort" summary from recorder data is a possible Backlog idea ([01 – Requirements](01-requirements.md), 9xx).
- ***Dropped / changed and why:*** Heatwise has no consumption data. The boiler stays with Tado ([DC-8](design-constraints.md#dc-8)), and HomeKit exposes no heating power.
- ***Tado subscription tier:*** Savings summary Free; full Energy IQ Auto-Assist (V3+) / AI Assist (Tado X).

### 16. Care & Protect

- ***What it does:*** monitors heating behaviour and alerts if the system isn't heating as expected. Auto-Assist adds Self Fix Guides and heating activity by day, week, month and year. Verified, Medium ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21).
- ***UX patterns worth copying:*** proactive "something is wrong" alerts in plain language.
- ***Maps to in Heatwise:*** Backlog ideas:
  - "Room not reaching target" alert from HA history, comparing the effective target, current temperature and `hvac_action` over time.
  - "Zone unavailable" alert from entity availability.
- ***Dropped / changed and why:*** battery and low-battery alerts, which Tado shows in the app, **cannot** be provided from HomeKit, because the Tado accessory exposes no battery data ([08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities)).

> **Decided ([OQ-045](open-questions.md#oq-045), 2026-11-21):** battery status is out of scope, because Tado V3+ battery state is not exposed via HomeKit Controller (Verified, [HA #160136 diagnostics](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21); household members rely on the Tado app's low-battery indication. An optional user-mapped battery sensor stays a Backlog *Could*, and Heatwise must never require one ([DC-1](design-constraints.md#dc-1), [DC-8](design-constraints.md#dc-8)).

- ***Tado subscription tier:*** basic alerts Free; enhanced Auto-Assist.

### 17. Auto-Assist

- ***What it does:*** Tado's V3+ subscription. It adds automatic geofencing, Preheat Before Arrival, automatic open-window shut-off, 13 months of history, full Energy IQ, enhanced Care & Protect, multiple homes, flow temperature optimisation, and a REST API quota of 20,000/day instead of 100/day. Verified ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21; [Tado: REST API limitation](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), accessed 2026-11-21). Pricing includes a one-off 5-year pass. Unverified (search excerpt only: [Tado shop: 5-year pass](https://shop.tado.com/en/products/auto-assist-5-year-pass), accessed 2026-11-21).
- ***UX patterns worth copying:*** none specific.
- ***Maps to in Heatwise:*** the outcomes users pay for are provided locally with no subscription: automatic presence (P2), preheat (P3), automatic window handling (P3), and history limited only by the recorder (Backlog). This is the improvement in [DC-4](design-constraints.md#dc-4): fully local control with no subscription.
- ***Dropped / changed and why:*** the subscription itself is irrelevant to Heatwise. The one remaining dependency is the optional schedule mirror ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)), which must work within the free tier's 100 requests/day ([glossary: schedule mirror](00-overview.md#glossary)). The limits were announced in 2025 with a ramp-down that was still in progress in late 2026, and which requests count is Unverified ([08 – Cloud-only features](08-hardware-tado-homekit.md#cloud-only-features)).
- ***Tado subscription tier:*** Auto-Assist (V3+). On Tado X, **AI Assist** replaces it and adds Adaptive Heating and Holiday Mode ([§Tado X differences](#tado-x-differences)).

### 18. Hot water

- ***What it does:*** Verified ([Tado: hot water schedule](https://support.tado.com/en/articles/3387223), search excerpt, accessed 2026-11-21) unless marked otherwise.
  - A **Hot Water** tile with its own Smart Schedule (Home/Away tabs and blocks).
  - Most systems are on/off only. Some support a temperature per block, depending on the boiler connection.
  - Boost does not apply to hot water. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
- ***UX patterns worth copying:*** none needed.
- ***Maps to in Heatwise:*** nothing. Hot water stays entirely in the Tado app ([08 – Limitations](08-hardware-tado-homekit.md#limitations)).
- ***Dropped / changed and why:*** hot water is **not exposed via HomeKit**. Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21; [HA #37093](https://github.com/home-assistant/core/issues/37093), accessed 2026-11-21). It is reachable only through Tado's cloud API. Hot water schedules are reported not to run offline. Unverified (secondary, search excerpt only: [Tado community: offline schedule](https://community.tado.com/en-gb/discussion/23792/v3-users-can-now-request-offline-schedule), accessed 2026-11-21).

> **Decided ([OQ-046](open-questions.md#oq-046), 2026-11-21):** hot water is **Out of scope** and stays in the Tado app, because HomeKit does not expose it and the only path, the rate-limited cloud API, would add a cloud dependency the design constraints avoid. Revisit only if future hardware exposes hot water locally.

- ***Tado subscription tier:*** Free.

### 19. Multi-user and home sharing

- ***What it does:*** the person who creates the home is its single **Admin**. The Admin invites users by email (*Settings > People*), revokes access and can transfer the Admin role. Regular users view and control. Only the Admin can buy Auto-Assist. Verified, Medium ([Tado: user roles](https://help.tado.com/en/articles/14121259-what-user-roles-can-be-assigned-in-my-tado-home), search excerpt, accessed 2026-11-21; [Tado: inviting users](https://support.tado.com/en/articles/3436237), search excerpt, accessed 2026-11-21). Auto-Assist allows staying signed in to up to five homes. Verified ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21).
- ***UX patterns worth copying:*** two roles only, configure vs. control. Everyone shares one home state.
- ***Maps to in Heatwise:*** HA users. HA admins may restructure (rooms, schedules, settings), and non-admins may control ([DC-2](design-constraints.md#dc-2)). Enforced by the admin checks in [04 – WebSocket commands](04-ha-integration.md#websocket-commands). Login goes through Authentik ([07 – Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc)). Per-person presence comes from each **paired device** ([06 – Pairing](06-android-app.md#pairing)). MVP for roles; P2 for per-person presence.
- ***Dropped / changed and why:*** invitations and user management are HA's and Authentik's job, not Heatwise's. Schedule editing and phone pairing are admin-only ([OQ-003](open-questions.md#oq-003)); household schedule editing and own-phone pairing are Backlog items. The permissions are in the WebSocket permission table in [04 – WebSocket commands](04-ha-integration.md#websocket-commands).
- ***Tado subscription tier:*** Free. Multiple homes: Auto-Assist.

### 20. Notifications

- ***What it does:*** *Settings > Notifications* selects alerts. Documented alerts include open window (free tier), geofencing state prompts and low battery. Without Auto-Assist, notifications work only for the signed-in home. Verified ([Tado: getting started](https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app), accessed 2026-11-21; [Tado: Open Window Detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), accessed 2026-11-21). The full current list of toggles is not documented (Unverified).
- ***UX patterns worth copying:*** each notification carries the corrective action as a button (for example "Turn Heating OFF").
- ***Maps to in Heatwise:*** Android notifications ([06 – Native extras](06-android-app.md#native-extras)):
  - "Living room set to 24° on the device" with a **Resume** action. P2, shipping with the Android app.
  - "Window open, heating paused". P3.
  - Presence-related notifications. P2.
- ***Dropped / changed and why:*** low-battery alerts are not possible ([§16](#16-care--protect)). Heatwise adds an alert for "changed on the device", for which no Tado equivalent was found (Unverified).
- ***Tado subscription tier:*** Free (signed-in home only); all homes with Auto-Assist.

### 21. Offline Smart Schedule

- ***What it does:*** V3+ Smart Thermostats and Smart Radiator Thermostats can store the schedule on the device and keep following it if the connection is lost. Availability depends on region and hardware revision, and the rollout is ongoing. Only the room's **Measuring Device** runs it. Verified ([Tado: internet lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21; [Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21).
  - Devices in Manual Control switch to it only if the duration is **Timer** or **Until next time block**. With *Until you resume schedule* they keep the last manual temperature.
  - Manual changes made while offline are lost on reconnect.
  - V3+ owners reportedly had to request activation. Unverified (secondary, search excerpt only: [Tado community: offline schedule](https://community.tado.com/en-gb/discussion/23792/v3-users-can-now-request-offline-schedule), accessed 2026-11-21).
- ***UX patterns worth copying:*** none for the UI. It is a resilience property.
- ***Maps to in Heatwise:*** part of the Tado failsafe that Heatwise relies on. Its interaction with the lease and the "internet down, HA up" case is in [08 – Limitations](08-hardware-tado-homekit.md#limitations) and [10 – Failure modes](10-resilience-and-backup.md#failure-modes).
- ***Dropped / changed and why:*** not replicated, and it stays a Tado feature. It supports the choice of a **Timer** lease ([DC-9](design-constraints.md#dc-9)).
- ***Tado subscription tier:*** Free (hardware and region dependent).

### 22. Settings and appearance

- ***What it does:*** Tado settings group *Rooms & Devices*, *Home details*, *People*, *Skills*, *Notifications* and *Appearance* (System / Dark / Light; humidity on tiles). Verified ([Tado: getting started](https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app), accessed 2026-11-21).
- ***UX patterns worth copying:*** advanced options are kept out of the main screens ([DC-3](design-constraints.md#dc-3)). The theme follows the system.
- ***Maps to in Heatwise:*** the settings screens in [05 – Screens](05-web-ui.md#screens). The theme (follow the system's light/dark preference) and humidity on tiles are Backlog options unless [05](05-web-ui.md#screens) includes them earlier.
- ***Dropped / changed and why:*** device installation, Matter connections and Tado skills stay in the Tado app.
- ***Tado subscription tier:*** Free.

### 23. Features not carried over

| Feature | Why dropped | Tier |
|---|---|---|
| Multiple homes | One HA instance controls one home. | Auto-Assist |
| Flow temperature optimisation | Boiler control stays with Tado; HA never touches the boiler ([DC-4](design-constraints.md#dc-4), [DC-8](design-constraints.md#dc-8)). Verified as an Auto-Assist feature ([Tado: What is Auto-Assist?](https://support.tado.com/en/articles/3387221-what-is-auto-assist), accessed 2026-11-21). | Auto-Assist |
| Smart AC / cooling | Out of the hardware scope (heating-only radiator thermostats). | — |
| Air Comfort skill tile | Not researched in detail (Unverified). Humidity is available per zone via HomeKit, so a comfort indicator could become a Backlog idea. | — |

## Tado X differences

| Topic | Tado X behaviour | Effect on Heatwise | Status |
|---|---|---|---|
| Manual-control options | Same three options under the same path. | None. | Verified ([Tado X: manual change](https://help.tado.com/en/articles/9230283-can-i-adjust-my-heating-manually-on-my-tado-x-devices-how-long-does-a-manual-change-stay-active), accessed 2026-11-21) |
| Subscription | **AI Assist** replaces Auto-Assist. It adds Adaptive Heating (learned heat-up and cool-down per room), Preheat Before Arrival, Energy IQ and Holiday Mode. | None. Holiday Mode is close to the guest/away Backlog ideas. | Verified, Medium-High ([Tado press release](https://www.tado.com/en/press/from-automation-to-intelligence-tadodeg-turns-15-years-of-data-into-ai-powered-heating-savings), search excerpt, accessed 2026-11-21) |
| Per-device boost | A device Quick Action button can be assigned *Boost Heating* (30 min) per device. | Supports per-room boost ([§5](#5-boost)). | Unverified (search excerpt only: [Tado X help](https://help.tado.com/en/articles/16785173), accessed 2026-11-21) |
| Offline operation | Devices store the schedule locally and can run without internet. | Similar failsafe to V3+. | Verified ([Tado X: offline](https://help.tado.com/en/articles/9405303-how-can-i-install-and-operate-my-tado-x-devices-without-an-internet-connection), search excerpt, accessed 2026-11-21) |
| Local control path | Matter over Thread with multi-admin instead of a single-controller HomeKit bridge. | Covered in [08 – Future hardware](08-hardware-tado-homekit.md#future-hardware). | Verified ([Tado X: Matter](https://help.tado.com/en/articles/10264759-how-can-i-set-up-my-tado-x-devices-in-a-matter-app), accessed 2026-11-21) |
| Child lock | Reportedly re-engages when the display goes idle. | None. | Unverified (search excerpt only) |

## UX principles carried into Heatwise

These patterns recur above. [05 – Web UI](05-web-ui.md#interaction-rules) should treat them as design inputs:

1. **One primary control per screen.** The rooms list shows temperatures, room detail shows the dial, and everything else goes in settings.
2. **Release-to-commit.** Values are sent when the user lets go of the control, never while dragging.
3. **Contextual actions.** Resume, Resume all, and Away prompts appear only when they apply.
4. **Defaults over questions.** No duration is asked on a change: every change follows the room's policy by default, and a small picker beside the dial lets the user choose another end ([OQ-025](open-questions.md#oq-025)).
5. **Colour encodes state.** The tile colour shows heating, saving, off or override at a glance.
6. **Named levels over numbers.** Preheat aggressiveness is a three-level choice (Eco / Balance / Comfort).
7. **History shows context.** Mode bands (away, override, window open, offline) sit behind the temperature curve.
