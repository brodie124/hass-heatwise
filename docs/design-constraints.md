# Design constraints

**Summary.** These are the foundational design constraints Heatwise was built against. They were fixed before detailed design started, and every requirement in [01 – Requirements](01-requirements.md) traces back to one of them. Where research or later design work changed a constraint, the amendment is recorded in [open-questions.md](open-questions.md) and the owning document states the current rule; the text below is the original constraint, kept so the trace stays readable. The assumptions in the second half were checked during research; their status is collected in [01 – Assumption status](01-requirements.md#assumption-status).

**Related documents:** [00 – Overview](00-overview.md) · [01 – Requirements](01-requirements.md) · [ADR index](adr/README.md) · [Open questions](open-questions.md)

## Context

Heatwise targets households with Tado V3+ smart radiator thermostats and the Tado Internet Bridge that want to stop depending on the Tado app and cloud for day-to-day control:

- **Home Assistant is the brain**: schedules, presence/away logic, overrides, window handling and preheat all run inside HA, so heating works when phones are off or offline.
- **A Tado-like UI**: simple and focused, deliberately not styled like HA's frontend.
- **An Android app**, mainly for background geofencing, built as a thin wrapper around the bundled web UI plus a few native extras.
- **Isolated, easy installation**: one install, one short setup, no chain of manual steps or dependencies on other custom components.

Tado devices are reached locally through HA's HomeKit Controller integration. The reference deployment exposes HA publicly, with login through Authentik and the community OIDC integration.

## Constraints

<a id="dc-1"></a>
### DC-1 – Packaging and installation

- A single custom integration installed through HACS. An HA add-on was rejected because add-ons only work on HA OS / Supervised installs.
- No dependencies on other custom components (Scheduler, Better Thermostat, Versatile Thermostat and similar). Scheduling, overrides, presence, window detection and preheat live inside the integration.
- Config flow only, no YAML.
- All integration data (rooms, schedules, paired devices, settings) in one HA `Store` file under `.storage/`, so uninstalling is clean and HA backups include everything.
- HA entities are exposed for power users (per-room climate, away switch, mode select, per-phone presence), but the product never requires users to touch them.
- The README carries a "My Home Assistant" badge that opens the repository in HACS.

<a id="dc-2"></a>
### DC-2 – Setup and room management

- A minimal setup wizard: create the config entry and optionally import rooms from HA areas (each area with a climate entity becomes a suggested room, its sensors pre-filled). One click accepts the suggestions.
- All later configuration happens in the bundled app through WebSocket commands the integration registers. Configuration changes need an HA admin; other household members can control heating but not restructure it.
- Room changes apply at runtime without reloading the integration.
- New-device detection: when a new climate entity appears in an area, the app offers to add it to a room, optionally with an HA Repairs issue.
- Stable identity: each room has a UUID, and entity `unique_id`s derive from it, never from names.
- Soft delete: deleting a room removes its entities but archives its schedule so it can be restored.
- Integration-wide settings may live in an options flow or in the app; the trade-off is documented and one is recommended.

<a id="dc-3"></a>
### DC-3 – Web UI

- The integration serves its own static web app (own HTML, CSS, JS and web manifest), installable as a standalone PWA with its own name and icon and no HA chrome.
- Authentication uses HA's standard OAuth flow through `home-assistant-js-websocket`.
- An HA sidebar panel links to the same app for discoverability.
- Tado-style simplicity:
  - Home screen: the list of rooms, each with a large current temperature, a small target temperature and a heating indicator.
  - Room detail: one large dial. A change becomes a manual override that ends at the next schedule block, with a prominent "Resume schedule" button.
  - Global state at the top: Home / Away / Off.
  - Schedule editor: a per-day bar of heating periods (gaps are Off), with "copy to other days".
  - Advanced options (preheat, window detection, override policy) live in settings.
- When HA is unreachable, the UI shows last-known values read-only behind a clear banner.
- Phasing: MVP = rooms, overrides, schedules; then away mode and geofencing; then window detection and preheat; then extras.

<a id="dc-4"></a>
### DC-4 – Feature scope

Replicated from Tado: rooms dashboard, schedules, geofencing/away mode, open-window handling, boost and manual override with "until next block" semantics, preheat (learning each room's heating rate from HA history), and history charts.

Backlog improvements: fully local control with no subscription, weather awareness, energy-price awareness, per-person comfort profiles, guest mode.

Out of scope given the hardware (see [DC-8](#dc-8)): external room sensors driving the valves, boiler control by HA, OpenTherm, device-side schedule sync for non-Tado valves.

<a id="dc-5"></a>
### DC-5 – Android app

- A Kotlin app with a WebView wrapper around the bundled web UI. A Trusted Web Activity was rejected because it needs Digital Asset Links on the origin. Capacitor is a possible alternative.
- Native features:
  - Geofencing with two rings: a wide "approaching" ring (about 2–5 km, configurable) that triggers preheat, and a tight "home" ring. Only enter/exit transitions are sent, never continuous location, with a dwell delay on exit against GPS jitter.
  - Event delivery through WorkManager with queue and retry. Every event carries a timestamp so the integration can discard stale events. Control commands are never queued: dropping one is safer than applying it late.
  - A Quick Settings tile, a home-screen widget and notifications (for example a "set on the device" notice with a Resume action).
- Pairing by QR code: the web UI shows a QR code with the HA base URL and a per-device webhook ID and secret. No tokens are typed. The integration creates a presence entity per phone.
- Paired devices are listed in settings and can be revoked one at a time.
- Distribution through GitHub Releases and Obtainium; no Play Store requirement.
- A version handshake on start tells the user to update the app or the integration if they are incompatible.

<a id="dc-6"></a>
### DC-6 – Networking and authentication

- HA is publicly reachable. A WireGuard-only setup was rejected as the primary path because phones are often off the VPN, which breaks geofence delivery. The app still needs only a base URL and a webhook secret, so it does not depend on how HA is reached.
- Authentik provides login through the community `auth_oidc` integration. Authentik is involved only at login; standard HA access and refresh tokens keep working.
- Webhooks (geofence events) work without an interactive login, with per-device HMAC signing on top of the webhook ID. Any reverse-proxy forward-auth in front of HA must bypass `/api/webhook/*`.
- One local HA admin account remains as a break-glass login, so an Authentik outage only blocks new logins.

<a id="dc-7"></a>
### DC-7 – Updates, versioning and migrations

- A HACS update replaces the integration and the bundled UI together.
- A versioned service-worker cache lets the PWA and WebView pick up a new UI on the next load.
- `Store` versioning and config-entry versioning with migration hooks; users never have to delete and re-create the integration after an update.
- The APK changes rarely; the version handshake handles mismatches.

<a id="dc-8"></a>
### DC-8 – Hardware: Tado via HomeKit Controller

- Tado V3+ devices are controlled locally via HA's HomeKit Controller through the Tado Internet Bridge. The bridge pairs with only one HomeKit controller, so it must be removed from Apple Home first.
- Boiler control stays with Tado; HA never switches the boiler.
- Failsafe: Tado keeps a basic schedule of its own. Tado treats every setpoint written over HomeKit as a manual override, so when HA is gone Tado eventually reverts to its own schedule (see the lease pattern, [DC-9](#dc-9)).
- Write only at transitions (block changes, overrides, presence changes, lease renewals), never in a tight loop.
- External temperature sensors are not supported: HomeKit cannot feed a reading to the valve, and nudging setpoints would fight Tado's control loop. Users use Tado's temperature offset instead.
- Window detection sets a zone to Off from contact sensors; Tado's own open-window detection should then be disabled.
- An optional, opt-in Tado cloud schedule mirror pushes the fallback schedule after schedule edits only, because the API is rate-limited for non-subscribers. Setting the fallback schedule in the Tado app is an acceptable alternative.
- A hardware-agnostic core: the integration depends only on standard HA `climate` entities (plus optional sensors), so Tado X or other brands can follow.

<a id="dc-9"></a>
### DC-9 – Control logic: overrides and physical changes

- Detecting external changes (valve dial, Tado app, Apple Home, anything not from the integration):
  - Track the last setpoint commanded per zone and when; a matching update within a short window is an echo.
  - Use HA context IDs: the integration's service calls use contexts it creates; device-originated changes arrive with a different, user-less context.
  - Debounce dial turns (about 10 s after the last update) before deciding the final value.
- Default policy: an external change is a manual override until the next block, shown as "Manual – set on device" with Resume.
- Per-room policies: until next block (default), fixed duration, until resumed, or always revert.
- Lease pattern to keep the Tado failsafe:
  1. In the Tado app, set the default manual-control duration to a timer (for example 2 hours).
  2. While HA is online, the integration re-sends each zone's target about every 90 minutes.
  3. If HA dies, Tado reverts to its own schedule within about 2 hours.
  - Fallback if Tado does not apply its timer to HomeKit changes: align Tado's block boundaries with the integration's.
- Post-outage reconciliation: at startup, compare each zone with the expected schedule state before writing anything; a mismatch is a manual override until the next block.

<a id="dc-10"></a>
### DC-10 – Resilience and backup

- While HA is offline, Tado devices hold their last setpoint and later fall back to Tado's schedule. Presence, window handling, preheat and app control are lost during the outage.
- Recommended: an external uptime monitor on separate hardware, HA on an SSD rather than an SD card, a small UPS, automatic restart.
- HA's standard backups include the `Store` file; encrypted off-site backups are recommended. The app offers JSON export/import of rooms and schedules.
- Household members are told that the physical valve controls always work.

## Assumptions verified during research

Each assumption below was checked during research and recorded as `Verified`, `Contradicted` or `Unverified` with a source. [01 – Assumption status](01-requirements.md#assumption-status) shows where each status is recorded.

| ID | Assumption to verify |
|---|---|
| <a id="a-1"></a>A-1 | Which entities and attributes HomeKit Controller exposes for Tado V3+ zones (HVAC modes, current and target temperature, humidity, battery, valve position). |
| <a id="a-2"></a>A-2 | Whether Tado hot water is exposed over HomeKit. |
| <a id="a-3"></a>A-3 | Whether Tado's manual-control default duration applies to HomeKit-originated changes as well as dial changes (critical for the lease pattern). |
| <a id="a-4"></a>A-4 | How Tado devices behave when the bridge loses internet or HA disappears (on-device vs cloud schedule, offline mode). |
| <a id="a-5"></a>A-5 | Tado REST API rate limits with and without Auto-Assist, and what the free tier includes. |
| <a id="a-6"></a>A-6 | Tado X: Matter support in HA and how its entities compare to V3+ over HomeKit. |
| <a id="a-7"></a>A-7 | HA developer APIs: `Store` and config-entry versioning, options flow, admin-checked WebSocket commands, static files and panels, runtime entities, registry events, Repairs, webhooks, contexts, recorder/statistics. |
| <a id="a-8"></a>A-8 | HA's OAuth flow for a client served from HA itself, and `home-assistant-js-websocket` usage. |
| <a id="a-9"></a>A-9 | The community `auth_oidc` integration: repository, install method, maturity, Authentik setup, effect on existing tokens, the Companion app and webhooks. |
| <a id="a-10"></a>A-10 | Android: geofencing limits, background-location permission flow, WorkManager constraints, WebView session persistence, Quick Settings tile and widget APIs, Obtainium requirements. |
| <a id="a-11"></a>A-11 | HACS requirements for a custom integration that ships frontend assets. |
