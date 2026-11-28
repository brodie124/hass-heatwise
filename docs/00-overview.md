# 00 – Overview

**Summary.** Heatwise replaces the official Tado app and Tado cloud for day-to-day heating control. Home Assistant (HA) becomes the brain: a single custom integration, installed through HACS (the HA Marketplace from 2026.11), runs schedules, overrides, presence/away, window handling and preheat, and talks to Tado V3+ radiator thermostats locally through HA's HomeKit Controller. The integration serves its own deliberately simple, Tado-like web app (a standalone PWA at `/heatwise/`), and a thin Kotlin Android wrapper adds background geofencing, a Quick Settings tile, a widget and notifications. Tado keeps boiler control and a fallback schedule, and a lease pattern hands control back to Tado if HA disappears. This document owns the vision, goals, non-goals, user roles, delivery phases and the **glossary**. Everything else is defined in the documents listed below and only summarised here.

**Related documents**

- [01 – Requirements](01-requirements.md) – FR/NFR list, priorities, phases, traceability
- [02 – Architecture](02-architecture.md) – components and end-to-end data flows
- [03 – Tado app analysis](03-tado-app-analysis.md) – what is copied, adapted or dropped from the Tado app
- [04 – HA integration](04-ha-integration.md) – packaging, config flow, Store schema, WebSocket commands, entities
- [05 – Web UI](05-web-ui.md) – screens, interaction rules, PWA and service worker
- [06 – Android app](06-android-app.md) – wrapper, geofencing, pairing, distribution
- [07 – Auth and networking](07-auth-and-networking.md) – public exposure, Authentik, webhook HMAC, threat model
- [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) – HomeKit Controller setup, Tado app settings, limitations
- [09 – Control logic](09-control-logic.md) – schedules, overrides, external changes, lease, presence, window, preheat, reconciliation
- [10 – Resilience and backup](10-resilience-and-backup.md) – failure modes, backup and restore
- [11 – Updates and versioning](11-updates-and-versioning.md) – releases, versions, migrations, compatibility handshake
- [Architecture decision records](adr/) and [Open questions](open-questions.md)

---

## Vision

Heating in a Tado V3+ home should keep working, simply and predictably, without the Tado app, the Tado cloud or a subscription, and without anyone needing to understand Home Assistant.

- **HA is the brain.** All heating decisions are made inside HA, so the house heats correctly when phones are off, offline or out of battery.
- **Tado is the muscle and the safety net.** Tado devices still measure, actuate valves and call the boiler. Tado's own fallback schedule takes over when HA is gone (see [lease](09-control-logic.md#lease-pattern)).
- **The UI feels like Tado, not like HA.** A household member sees rooms, temperatures and one dial. Advanced options exist but stay out of the way.
- **Installation is one step plus a short wizard.** No YAML, no chain of other custom components, no add-on.
- **The core is hardware-agnostic.** It depends only on standard HA `climate` entities (plus optional sensors), so other valves (for example Tado X via Matter) can be used later.
- **Physical controls always win.** Turning a valve dial is respected as a manual override, never fought ([DC-10](design-constraints.md#dc-10); [09 – Override policies](09-control-logic.md#override-policies), [OQ-026](open-questions.md#oq-026)).

## Goals

Goals are numbered `G-n` so requirements in [01 – Requirements](01-requirements.md) can trace to them. Measures are acceptance targets; where a number depends on unverified hardware behaviour it says so.

1. **G-1 Local daily control.** With the default configuration, every heating action (schedule transitions, overrides, presence, window, preheat) runs inside HA and reaches the valves through HomeKit Controller. *Measure:* zero calls to the Tado cloud in the default configuration; the only cloud feature is the opt-in [schedule mirror](#glossary).
2. **G-2 One install, short setup.** *Measure:* from a working HA with HomeKit Controller zones, a user installs from HACS (the HA Marketplace from 2026.11), adds the integration and has rooms with schedules running in **under 10 minutes**, with **no YAML**, **no other custom components** required by the integration, and a setup wizard of **at most two steps** (create entry, accept suggested rooms).
3. **G-3 Tado-level simplicity.** *Measure:* the home screen shows only global mode and rooms (current temperature, target, heating indicator); a manual override needs **at most two interactions** from the home screen (open room, turn dial); "Resume schedule" is **one tap** from room detail.
4. **G-4 Failsafe preserved.** *Measure:* if HA stops, each zone returns to Tado's fallback schedule within the Tado manual-control timer (target ~2 h) of the last lease renewal. This depends on Tado applying its timer to HomeKit writes, which is not yet proven on hardware (see [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)).
5. **G-5 Write only at transitions.** *Measure:* zone writes happen only at block transitions, overrides, presence/window/preheat changes, reconciliation and lease renewals; in steady state no zone receives more than one renewal per ~90 min. Rules: [09 – Write rules](09-control-logic.md#write-rules).
6. **G-6 Physical changes respected.** *Measure:* a valve-dial change becomes a visible "Manual – set on device" override, per the room's [override policy](09-control-logic.md#override-policies), after the ~10 s debounce plus HA's update latency; the integration never overwrites it before the policy says so.
7. **G-7 Reliable presence without location tracking.** *Measure:* the Android app sends only ring enter/exit [transition events](#glossary); events older than the staleness threshold are recorded but never acted on; control commands are never queued. Rules: [09 – Presence and away](09-control-logic.md#presence-and-away), [06 – Event queue](06-android-app.md#event-queue).
8. **G-8 Safe startup.** *Measure:* after any HA or integration restart, no zone is written before [reconciliation](09-control-logic.md#reconciliation) has compared its actual state with the expected state.
9. **G-9 Painless updates.** *Measure:* no update ever requires deleting and re-creating the integration; the web UI picks up a new version on the next load; an incompatible Android app or integration is reported by name ("update the app" / "update the integration"). Rules: [11 – Updates and versioning](11-updates-and-versioning.md).
10. **G-10 Clean data ownership.** *Measure:* all Heatwise data lives in one Store file (`.storage/heatwise`), is included in HA backups, can be exported/imported as JSON, and is removed when the config entry is deleted.
11. **G-11 Secure public access.** *Measure:* the web UI and Android app work over a public URL with Authentik login via `auth_oidc`; each paired phone has its own revocable webhook with HMAC signing; an Authentik outage blocks only new logins. Rules: [07 – Auth and networking](07-auth-and-networking.md).
12. **G-12 Hardware-agnostic core.** *Measure:* the control logic reads and writes only standard `climate` services and attributes (`hvac_mode`, `temperature`, `current_temperature`, `hvac_action`) and optional `sensor`/`binary_sensor` entities; no code path outside hardware-specific quirk handling references Tado or HomeKit.

## Non-goals

The following are explicitly **not** goals. Requirements must not be written for them except as backlog items where noted.

**Out of scope because of the hardware ([DC-4](design-constraints.md#dc-4), [DC-8](design-constraints.md#dc-8))**

- **External temperature sensors driving the valves.** HomeKit cannot feed a reading to a Tado valve, and nudging setpoints would fight Tado's control loop. Users use Tado's temperature offset instead. See [ADR-014](adr/ADR-014-no-external-temperature-sensors.md).
- **Boiler control by HA.** Tado's receiver keeps deciding calls for heat from room demand. See [ADR-011](adr/ADR-011-tado-via-homekit-controller.md).
- **OpenTherm** or any other boiler modulation.
- **Device-side schedule sync for non-Tado valves.** The only device-side schedule Heatwise may touch is the optional Tado [schedule mirror](adr/ADR-015-optional-tado-cloud-schedule-mirror.md).
- **Tado hot water.** HomeKit does not expose it; it stays in the Tado app (see the flag in [03 – Hot water](03-tado-app-analysis.md#18-hot-water)).

**Out of scope by product decision**

- **No dependency on the Tado cloud for daily control.** The cloud is used only by the opt-in schedule mirror, after schedule edits.
- **No HA add-on.** Add-ons work only on HA OS / Supervised installs. See [ADR-001](adr/ADR-001-hacs-custom-integration.md).
- **No dependency on other custom components** for heating logic (no Scheduler, Better Thermostat, Versatile Thermostat, etc.). See [ADR-002](adr/ADR-002-no-custom-component-dependencies.md). `auth_oidc` is part of the reference *deployment* (login), not a dependency of the integration.
- **No YAML configuration.** See [ADR-003](adr/ADR-003-config-flow-and-single-store.md).
- **No Play Store requirement.** The Android app is distributed through GitHub Releases and Obtainium. See [ADR-018](adr/ADR-018-distribution-github-obtainium.md).
- **No iOS support.** Heatwise supports Android phones (the Android app and Chrome) and desktop browsers; iPhone and iPad are not supported, neither as an app nor as a PWA ([OQ-047](open-questions.md#oq-047), [05 – PWA manifest](05-web-ui.md#pwa-manifest)).
- **No continuous location tracking.** The phone reports ring transitions only.
- **No HA-styled UI.** The web UI deliberately does not reuse HA's frontend look.
- **No queued control commands from the phone.** Late temperature changes are worse than dropped ones.
- **Not a general-purpose climate integration.** Heatwise targets heating with `climate` entities offering Heat/Off and a setpoint; cooling, fan, humidity control and presets are not modelled.

## Users and roles

Heatwise has no user database of its own. It uses HA users and HA's admin flag; who can log in is decided by HA and Authentik ([07 – Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc)). Command permissions are listed per command in [04 – WebSocket commands](04-ha-integration.md#websocket-commands).

| Role | Who | May | May not | Phase |
|---|---|---|---|---|
| **Admin** | HA user with `is_admin` (owner or `system-admin` group). Includes the [break-glass account](#glossary). | Everything a household member may do, plus: run the setup wizard, create/rename/archive/restore rooms, assign zones and sensors, edit schedules, change override policies and integration-wide settings, pair, re-pair and revoke phones, configure the optional schedule mirror, import JSON. | — | MVP |
| **Household member** | Authenticated non-admin HA user (`system-users`). | View all rooms and schedules; set and cancel overrides, including choosing an override's end; boost; Resume schedule; switch global mode Home/Away/Off. | Restructure: rooms, zones, sensors, schedules, policies, settings, phone pairing (see the note below). | MVP |
| **Read-only user** | HA user in `system-read-only`. | View only. Control commands are refused by checking the user's control permission on the room's climate entities, because custom WebSocket commands get no automatic entity permission check. Verified, Medium ([research 7.13](research/ha-internals.md#713-users-and-permissions), [history websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/history/websocket_api.py), accessed 2026-11-21); details in [04 – Permissions](04-ha-integration.md#permissions). | Any control or configuration. | MVP (should) |
| **Paired device** | A phone paired by QR code (not a person). Each paired device has an **owner** (`owner_user_id`): the HA user the phone belongs to, chosen by the admin at pairing and defaulting to the pairing admin. It acts through its signed webhook with the context of that owner. | Send transition events and status checks, and immediate, never-queued native actions from its allow-list (default: boost, global mode, Resume schedule; an admin may restrict it per device), permission-checked as its owner ([OQ-004](open-questions.md#oq-004)). Payloads: [06 – Geofence event payload](06-android-app.md#geofence-event-payload); security rules: [07 – Native tile and widget actions](07-auth-and-networking.md#native-tile-and-widget-actions-if-adopted). | Anything else; it holds no HA token. | P2 |
| **Guest** | A visitor without an HA account. | — (backlog: guest mode, e.g. temporary comfort or a time-limited link). | Everything. | Backlog |

**Pairing and schedules.** Pairing, re-pairing and revoking phones, and **schedule editing**, are **admin-only** ([OQ-003](open-questions.md#oq-003), [04 – Permissions](04-ha-integration.md#permissions)). The admin chooses each phone's owner at pairing. Support for household members pairing their own phones or editing schedules may come later and is **Backlog** (FR-912).

## Delivery phases

Phases follow [DC-3](design-constraints.md#dc-3)/[DC-4](design-constraints.md#dc-4) and are used in the `Phase` column of [01 – Requirements](01-requirements.md). Each phase must be releasable on its own: later phases add behaviour but never change the meaning of earlier data (see [11 – Migration policy](11-updates-and-versioning.md#migration-policy)).

| Phase | Theme | Contents |
|---|---|---|
| **MVP** | Rooms, overrides, schedules | HACS/Marketplace packaging, config flow with optional room import from HA areas, single Store, room registry with UUIDs and soft delete, multi-zone rooms, per-day block schedules with copy to other days, effective-target engine, manual overrides ending per the room's override policy (the default end for app, entity and external changes), boost, Resume schedule, per-room override policies, external-change detection with "Manual – set on device", lease renewals, startup reconciliation, global mode Home/Off (Away arrives in P2), web UI (rooms list, room detail dial with a per-change duration picker, schedule editor, settings, read-only "Home Assistant unreachable" state), standalone PWA and a link-only sidebar panel (an "Open Heatwise" button that opens the app in a new browser tab, [OQ-005](open-questions.md#oq-005)), power-user entities including the three per-room statistics sensors, new-device detection, version endpoint, JSON export/import. |
| **P2** | Away and geofencing | Global mode Away (manual and automatic), Android WebView wrapper, QR pairing and per-device signed webhooks, two-ring geofencing with exit dwell delay, timestamped transition events and stale-event handling, per-phone presence entities, house presence and automatic Away, the approach-ring **arrival lift** (Away stops applying when a phone enters the approach ring, [09 – Approach-triggered preheat](09-control-logic.md#approach-triggered-preheat)), away temperatures, Quick Settings tile, widget, notifications (presence, "set on device" with Resume), paired-device list and revoke, version handshake in the Android app. |
| **P3** | Window and preheat | Window contact sensors set rooms Off and restore them, learned per-room heating rate, early start (learned preheat) before block boundaries, including after an approach-ring arrival, window notifications. Tado's own open-window detection stays on until this window handling ships and is switched off then ([OQ-050](open-questions.md#oq-050), [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)). |
| **Backlog** | Extras and improvements | History charts (first among extras; [03 – History](03-tado-app-analysis.md#14-history-climate-report)), optional Tado cloud schedule mirror, weather awareness, energy-price awareness, per-person comfort profiles, guest mode, appearance settings, copy schedule between rooms, household members pairing their own phones and editing schedules. |

> **Decided ([OQ-008](open-questions.md#oq-008), 2026-11-21):** the three per-room statistics sensors (`state_class: measurement`) ship in **MVP**, because climate entities get no long-term statistics and statistics only accumulate from the moment such sensors exist (Verified, [core `sensor/recorder.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py), accessed 2026-11-21); history charts stay **Backlog**, first among the extras. The sensor set is defined in [04 – Statistics sensors](04-ha-integration.md#statistics-sensors-p10).

## Key constraints

These decisions are fixed by the [design constraints](design-constraints.md) and recorded as ADRs. They are summarised here only so a reader knows where each constraint comes from; the ADR and the owning document are authoritative.

- **Packaging and data.** Heatwise ships as one custom integration installed through HACS (the HA Marketplace from 2026.11), not an add-on ([ADR-001](adr/ADR-001-hacs-custom-integration.md)). HACS is built into HA core as the Marketplace from 2026.11 and uses the same catalog and `hacs.json`. Verified ([HA 2026.11 release](https://www.home-assistant.io/blog/2026/11/04/release-202611/), [Marketplace overview](https://contributors.home-assistant.io/marketplace/), accessed 2026-11-21). The minimum supported HA version is **2026.11.0** ([OQ-006](open-questions.md#oq-006), [04 – Minimum HA version](04-ha-integration.md#minimum-ha-version)). All logic is self-contained, with no dependencies on other custom components ([ADR-002](adr/ADR-002-no-custom-component-dependencies.md)). Setup is config-flow only and all data lives in a single Store file ([ADR-003](adr/ADR-003-config-flow-and-single-store.md)). Store, config entry and API versions evolve through forward migrations, a versioned service-worker cache and a compatibility handshake ([ADR-016](adr/ADR-016-versioning-and-migrations.md), [11](11-updates-and-versioning.md)).
- **Configuration and identity.** After the minimal wizard, all configuration happens in the bundled app through admin-gated WebSocket commands, and integration-wide settings live in the Store rather than an options flow ([ADR-004](adr/ADR-004-configuration-via-app-websocket.md), [04 – Integration-wide settings](04-ha-integration.md#integration-wide-settings)). Rooms have stable UUIDs from which entity `unique_id`s derive; deleting a room archives it for later restore ([ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md)). HA entities (room climate, global mode and away, phone presence, statistics sensors) are exposed as a convenience for power users; the product never requires anyone to touch them ([ADR-019](adr/ADR-019-entities-optional-power-user-surface.md), [04 – Entities](04-ha-integration.md#entities)).
- **User interfaces.** The integration serves its own static PWA at `/heatwise/`, built with Angular ([ADR-020](adr/ADR-020-angular-web-ui.md)), authenticates with HA's OAuth flow via `home-assistant-js-websocket`, and registers a link-only sidebar panel that opens the app in a new browser tab; the app runs in two hosts, the browser/PWA and the Android WebView ([OQ-005](open-questions.md#oq-005), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md), [05](05-web-ui.md)). The Android app is a Kotlin WebView wrapper, not a Trusted Web Activity ([ADR-007](adr/ADR-007-android-webview-wrapper.md)), distributed through GitHub Releases and Obtainium ([ADR-018](adr/ADR-018-distribution-github-obtainium.md)). iOS is not supported ([OQ-047](open-questions.md#oq-047)).
- **Presence and pairing.** Geofencing uses two rings (approach and home), sends only timestamped enter/exit events through a WorkManager queue, and never queues control commands ([ADR-008](adr/ADR-008-two-ring-geofencing.md)). Geofencing requires Google Play services; without it the app still works (UI and manual control) but says that geofencing is unavailable ([OQ-035](open-questions.md#oq-035), [06 – Geofencing design](06-android-app.md#geofencing-design)). Phones pair by QR code and get a per-device webhook with HMAC signing that can be revoked individually ([ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md)); the QR's short-lived pairing key is replaced by a long-term key when the phone confirms, so the QR stops working once the phone is active ([OQ-043](open-questions.md#oq-043)).
- **Networking and authentication.** HA is publicly reachable; Authentik provides login through the community `auth_oidc` integration only at login time, and a local break-glass admin remains ([ADR-010](adr/ADR-010-public-exposure-authentik.md), [07](07-auth-and-networking.md)).
- **Hardware.** Tado V3+ is reached through HA's HomeKit Controller; the boiler stays with Tado; the core depends only on standard `climate` entities ([ADR-011](adr/ADR-011-tado-via-homekit-controller.md), [08](08-hardware-tado-homekit.md)). External temperature sensors never drive valves ([ADR-014](adr/ADR-014-no-external-temperature-sensors.md)). Pushing the fallback schedule to the Tado cloud is optional and opt-in ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)).
- **Control logic.** A lease pattern re-sends targets about every 90 min under a ~2 h Tado manual-control timer to keep Tado's failsafe ([ADR-012](adr/ADR-012-lease-pattern.md)). External changes are detected (echo window, contexts, debounce) and handled by per-room override policies, which are also the default end for app and entity changes ([ADR-013](adr/ADR-013-external-change-detection.md), [OQ-025](open-questions.md#oq-025)). On startup the integration compares before it writes ([ADR-017](adr/ADR-017-reconcile-before-write.md)). All behaviour is specified in [09](09-control-logic.md).
- **Resilience.** When HA is offline, valves hold their last setpoint and later fall back to Tado's schedule; presence, window handling, preheat and app control are lost until HA returns. Prevention (uptime monitor, SSD, UPS, automatic restart) and backups are covered in [10](10-resilience-and-backup.md).

> **Decided ([OQ-014](open-questions.md#oq-014), 2026-11-21):** documents write "HACS (the HA Marketplace from 2026.11)", and the README uses the `marketplace_repository` My-link badge (with `hacs_repository` noted as its legacy alias, [my.home-assistant.io PR #833](https://github.com/home-assistant/my.home-assistant.io/pull/833), accessed 2026-11-21) plus a `config_flow_start?domain=heatwise` badge.

> **Decided ([OQ-012](open-questions.md#oq-012), 2026-11-21):** the "no Play Store requirement" non-goal stays; for Google's developer verification of sideloaded apps (global rollout in 2027) the package name and signing key are registered with a full developer account before the rollout ([06 – Distribution](06-android-app.md#distribution)).

## Glossary

Terms are used with exactly these meanings throughout the documentation. Other documents link here rather than redefining them.

| Term | Definition |
|---|---|
| **Heatwise** | The product name ([OQ-001](open-questions.md#oq-001)). |
| **`heatwise`** | The HA integration domain ([OQ-001](open-questions.md#oq-001)), used in paths (`/heatwise`), WebSocket command types (`heatwise/rooms/create`) and `custom_components/heatwise/`. |
| **Integration** | The Heatwise HA custom integration installed through HACS. It contains all control logic and serves the web UI. |
| **Web UI / app** | The static web application bundled with and served by the integration, installable as a PWA. "The app" in user-facing text means this UI, whether opened in a browser, as a PWA or inside the Android wrapper. |
| **Android app** | The Kotlin WebView wrapper APK that hosts the web UI and adds native features (geofencing, tile, widget, notifications). |
| **Zone** | One controllable heating device as seen by HA: a single HA `climate` entity. For Tado V3+ via HomeKit Controller this is **one entity per Tado device** (each radiator thermostat), not per Tado room ([research](research/homekit-tado.md#item-1--what-homekit-controller-exposes-for-tado-v3-via-the-internet-bridge)), so a room with several valves has several zones. The integration writes setpoints to zones. Not to be confused with a **Tado room** (a room in the Tado app grouping several devices; Tado's cloud API calls it a "zone"), which is always written "Tado room". |
| **Room** | The integration's user-facing unit of control: a named group with a UUID, one or more zones, optional sensors (temperature, humidity, window contacts), one schedule and room-level settings. Usually created from an HA area. |
| **Area** | A standard HA area. Used only as a source for room suggestions and new-device detection; rooms do not depend on areas after creation. Heatwise expects one area per heating room, with levels such as Upstairs in HA floors ([08 – Tado app settings, item 13](08-hardware-tado-homekit.md#tado-app-settings)); a climate entity without an area is suggested as a new room named after its device. |
| **Schedule** | A room's weekly programme: for each day, an ordered list of blocks covering 00:00–24:00. |
| **Block** | A contiguous time interval within a day of a schedule with one target temperature (or Off). A **block boundary** is the start time of a block; reaching one is a **block transition**. |
| **Scheduled target** | The target the schedule prescribes for a room at a given moment, before overrides, away, window or preheat adjustments. |
| **Effective target** | The target the integration actually wants the zone(s) to have at a given moment, after applying all modifiers (global mode, window, override, away, preheat). |
| **Override** | A temporary deviation from the scheduled target for a room. Created by the user in the app or through the room climate entity, by boost, by an external change, or by reconciliation at startup or reconnect ("Manual – found on device"). Overrides from the app, an entity or an external change end per the room's override policy by default; in the app the user may choose another end per change ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025))). Boost has its own fixed duration; reconciled overrides end at the next block ([09 – Override semantics](09-control-logic.md#override-semantics)). Native actions from the Android app do not create plain overrides: they start a boost, resume the schedule or change the global mode. |
| **Manual override** | An override created by a user action (app, entity, or external change). Its end is the room's override policy unless the user chose another end in the app's duration picker ([05 – S-02 Room detail](05-web-ui.md#s-02-room-detail)). "Manual – set on device" is the label for an override created from an external change. |
| **Boost** | A short, user-triggered override to a high target for its own fixed duration (default 30 min at 25 °C); the room's override policy and the duration picker do not apply to it. |
| **External change** | A change of a zone's target or mode that did not originate from the integration (valve dial, Tado app, Apple Home, another HA automation, etc.). |
| **Echo** | A state update reflecting a command the integration itself just sent; not an external change. |
| **Override policy** | Per-room default end condition for manual overrides made in the app, through an entity or by an external change: *until next block* (default), *fixed duration* or *until resumed* ([09 – Override policies](09-control-logic.md#override-policies), [OQ-025](open-questions.md#oq-025)). In the app, the duration picker can choose another end for one change. Boost and reconciled overrides do not use it. |
| **Burst** | A best-effort signal that many zones with the `tado_homekit` profile changed externally at about the same time (for example when the bridge regains internet); for the 3 minutes a burst is declared, external changes are handled as reconciliation rather than per room policy ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15)). |
| **Tado fallback (re-assert)** | A change that Tado itself made (lease lapse, or its fallback schedule taking over) and that the integration recognises and overwrites with the effective target instead of creating an override ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15)). |
| **Hardware profile** | Per-zone setting (`tado_homekit` or `generic`) that selects hardware-specific write quirks and whether the lease applies ([04 – rooms map](04-ha-integration.md#rooms-map), [09 – Hardware profiles](09-control-logic.md#hardware-profiles)). |
| **Resume schedule** | User action that cancels the active override so the room follows its scheduled target again. |
| **Global mode** | House-wide state shown at the top of the UI: **Home**, **Away** or **Off**. |
| **Presence** | Per paired phone (person): home, approaching, away or unknown, derived from geofence events. House presence (home, arriving, away or unknown) is derived from all phones ([09 – House presence](09-control-logic.md#house-presence)). |
| **Ring** | A circular geofence around home. The **approach ring** (wide, default 5 km, configurable 2–20 km, [OQ-036](open-questions.md#oq-036)) triggers preheat; the **home ring** (tight) decides home/away. |
| **Transition event** | An enter or exit event for a ring, sent by the Android app with a timestamp. The only location data the app ever sends. |
| **Dwell delay** | Time a phone must remain outside the home ring before an exit is reported/acted on, to suppress GPS jitter. |
| **Stale event** | A transition event whose timestamp is older than the acceptance threshold when it arrives; it is recorded but not acted on. |
| **Paired device** | A phone paired by QR code, with its own webhook ID, HMAC secret, owner (`owner_user_id`) and presence entity. Can be revoked individually ([07 – Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle)). |
| **Lease** | The Tado manual-override timer (e.g. 2 h) started by each setpoint the integration writes via HomeKit. The integration **renews** the lease by re-sending the current target (~every 90 min) so Tado never reverts while HA is alive. Assumed; must be confirmed by [HV-02/HV-03](08-hardware-tado-homekit.md#hardware-validation-tests). Renewal strategies: [09 – Lease modes](09-control-logic.md#lease-modes). |
| **Fallback schedule** | The schedule stored in Tado's own system that Tado follows when no lease is active (e.g. HA is down). |
| **Schedule mirror** | Optional, opt-in feature that pushes the fallback schedule to Tado's cloud API after schedule edits. |
| **Reconciliation** | Compare-before-write procedure that compares each zone's actual state with the expected state before writing anything; run at startup and on the other triggers in [09 – Reconciliation](09-control-logic.md#reconciliation) (room created, import, reconnect, burst). |
| **Window open state** | A room state in which the integration has turned the zone(s) Off (written per `general.off_strategy`) because a window contact sensor reports open. |
| **Preheat (early start)** | Starting to heat before a block boundary (or on approach) so the room reaches the target on time, using a learned per-room heating rate. |
| **Heating rate** | Learned rate of temperature rise for a room while heating (°C/h), learned incrementally from observed heating episodes and stored in the Store, bootstrapped from HA recorder history (see [preheat](09-control-logic.md#preheat)). |
| **Break-glass account** | A local HA admin account (HA's built-in username/password provider) kept for when Authentik is unavailable. |
| **Store** | HA's `homeassistant.helpers.storage.Store` JSON persistence under `.storage/`. The integration uses exactly one Store file. |
| **Marketplace** | HA's built-in community store, which absorbed HACS in HA 2026.11 and uses the same catalog and `hacs.json`. Documents write "HACS (the HA Marketplace from 2026.11)". |
| **Admin** | An HA user whose `is_admin` flag is true (owner or member of `system-admin`). The only role that may change Heatwise's configuration, edit schedules or pair phones ([OQ-003](open-questions.md#oq-003)). See [Users and roles](#users-and-roles). |
| **Household member** | An authenticated non-admin HA user. Controls heating (overrides, Resume schedule, boost, global mode) but does not restructure it. See [Users and roles](#users-and-roles). |
| **Version handshake** | The compatibility check a client (Android app, cached web UI) makes against `GET /api/heatwise/version` before relying on the integration. Rules: [11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake). |
| **Negotiated API version** | min(Android app `api_version`, integration `api_version`) from the last handshake; every webhook body carries it and uses that version's schema ([11 – Compatibility rule](11-updates-and-versioning.md#compatibility-rule)). |
