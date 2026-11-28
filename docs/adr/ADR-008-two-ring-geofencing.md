# ADR-008: Two-ring geofencing with timestamped enter/exit events, no queued commands

- **Status:** Accepted (2026-11-21) — flagged, see [OQ-054](../open-questions.md#oq-054): Exit-dwell implementation
- **Amended 2026-11-21:** Google Play services is required for geofencing, with no fallback provider ([OQ-035](../open-questions.md#oq-035)); approach ring default 5 km, configurable 2–20 km ([OQ-036](../open-questions.md#oq-036))
- **Design constraint:** [DC-5](../design-constraints.md#dc-5)
- **Related documents:** [06 – Geofencing design](../06-android-app.md#geofencing-design) · [06 – Geofence event payload](../06-android-app.md#geofence-event-payload) · [06 – Event queue](../06-android-app.md#event-queue) · [06 – Permissions](../06-android-app.md#permissions) · [09 – Presence and away](../09-control-logic.md#presence-and-away) · [09 – Preheat](../09-control-logic.md#preheat) · [04 – Entities](../04-ha-integration.md#entities) · [ADR-009](ADR-009-qr-pairing-webhook-hmac.md)

## Context

Away mode and preheat-on-approach need to know when household members leave and come home. That must work while the phone is in a pocket, often off Wi-Fi and off VPN ([ADR-010](ADR-010-public-exposure-authentik.md)). It must not leak continuous location. Events can be delayed by Doze and network loss. A late "arrived" event must not trigger preheat hours later, and a delayed temperature command must never be applied late.

## Decision

- The Android app **must** use Android's Geofencing API (Google Play services `GeofencingClient`) with **two rings** around home. The **approach ring** is wide (default **5 km**, configurable **2–20 km**, [OQ-036](../open-questions.md#oq-036)) and triggers preheat. The **home ring** is tight and decides home/away.
- **Google Play services is required** for geofencing ([OQ-035](../open-questions.md#oq-035)). Without it the app still works (web UI, manual control, tile, widget), but geofencing is unavailable and the app says so ("Geofencing needs Google Play services"). No second geofencing provider is specified; phones without Play services (including microG) are unsupported for geofencing.
- The app **must** send only **transition events** (enter/exit per ring), never continuous location. Each event carries the time the transition happened ([06 – Geofence event payload](../06-android-app.md#geofence-event-payload)).
- A **dwell delay** **must** be applied to home-ring exits before they are reported, to suppress GPS jitter.
- Events **must** be delivered through a WorkManager queue with retry to the per-device signed webhook ([ADR-009](ADR-009-qr-pairing-webhook-hmac.md)). The integration **must** record but not act on **stale events** older than the acceptance threshold. [09 – Presence and away](../09-control-logic.md#presence-and-away) owns the thresholds.
- **Control commands** (temperature changes, boost, away toggles from tile, widget or notification) **must never** be queued or retried later. They are sent immediately, and a failure is shown to the user.
- The integration exposes one `device_tracker` per paired phone (assignable to an HA `person`, [ADR-019](ADR-019-entities-optional-power-user-surface.md)) and keeps an internal home/approaching/away/unknown state.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Continuous location reporting | Constraint: never continuous location ([DC-5](../design-constraints.md#dc-5)). Also a privacy and battery cost. |
| HA Companion app zones for presence | Requires a second app and its separate login (device-code flow under `auth_oidc`). The Companion app uses Google's location service for zones, and its minimal (no Play services) flavor has no location presence, so it has the same Play dependency. Verified ([source](https://companion.home-assistant.io/docs/core/location/), accessed 2026-11-21); ([source](https://developers.home-assistant.io/docs/android/app_flavors), accessed 2026-11-21). It provides no staleness semantics. Users **may** still feed Companion trackers into HA `person`s on their own. |
| Single home ring only | Gives no early signal for preheat on approach ([DC-4](../design-constraints.md#dc-4) replicates Tado's preheat). |
| Queue control commands with retry | Dropping a command is safer than applying it late ([DC-5](../design-constraints.md#dc-5)). |
| Fallback provider without Play services (AOSP `LocationManager.addProximityAlert`) | Decided ([OQ-035](../open-questions.md#oq-035)): not shipped. Research: background checks are throttled to about one per 30 min by default, too slow for home exits. Verified ([source](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/location/injector/SystemSettingsHelper.java), accessed 2026-11-21). |
| Wi-Fi/SSID-based presence | Only detects arrival at the door, which is too late for preheat. Exit detection is unreliable when Wi-Fi sleeps. |

## Consequences

**Positive**
- Minimal data leaves the phone: ring ID, enter/exit and timestamps.
- Server-side staleness makes delivery delays safe. WorkManager persists work and retries with exponential backoff. Verified ([source](https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work), accessed 2026-11-21).
- Two fences are far below the 100-per-app limit. Verified ([source](https://developer.android.com/develop/sensors-and-location/location/geofencing), accessed 2026-11-21).

**Negative**
- Needs `ACCESS_FINE_LOCATION` plus background location ("Allow all the time") granted separately in Settings. Geofences are lost on reboot, app data clear and `GEOFENCE_NOT_AVAILABLE`, and must be re-registered. Verified ([source](https://developer.android.com/develop/sensors-and-location/location/geofencing), accessed 2026-11-21).
- Google recommends a minimum radius of 100–150 m, so the home ring should default to about 200 m. Verified (recommendation basis) ([source](https://developer.android.com/develop/sensors-and-location/location/geofencing), accessed 2026-11-21).
- Delivery latency is unbounded under Doze and low standby buckets. Verified ([source](https://developer.android.com/training/monitoring-device-state/doze-standby), accessed 2026-11-21).
- Phones without Google Play services (including microG and other de-Googled setups) get no geofencing; they can still use the web UI and manual control.
- Device-dependent geofencing behaviour (OEM battery and location policies, re-registration) is tested on one non-Pixel OEM phone only; Pixel and Samsung phones are an untested, documented gap ([OQ-049](../open-questions.md#oq-049), [06 – Re-registration triggers](../06-android-app.md#re-registration-triggers)).

## Research flags

> **Decided ([OQ-035](../open-questions.md#oq-035), 2026-11-21):** Google Play services is required for geofencing; without it the app works but says "Geofencing needs Google Play services", and no degraded AOSP provider is shipped. Basis: `GeofencingClient` is part of Play services, and microG lists Geofencing as "None". Verified ([source](https://github.com/microg/GmsCore/wiki/Implementation-Status), accessed 2026-11-21).

> **Decided ([OQ-036](../open-questions.md#oq-036), 2026-11-21):** The approach ring defaults to 5 km and is configurable 2–20 km, because geofence alerts can take up to about 6 min ([source](https://developer.android.com/develop/sensors-and-location/location/geofencing), accessed 2026-11-21); approach-triggered preheat is best effort ([09 – Preheat](../09-control-logic.md#preheat)).

> **Flag ([OQ-054](../open-questions.md#oq-054): Exit-dwell implementation):** The Geofencing API has `ENTER`, `EXIT` and `DWELL` transitions, but loitering delay applies only to DWELL (inside). There is **no native exit dwell**. Verified ([source](https://developers.google.com/android/reference/com/google/android/gms/location/Geofence.Builder), accessed 2026-11-21). **Recommendation:** implement dwell client-side as a larger exit fence (hysteresis) plus delayed confirmation through unique delayed work that is cancelled on re-entry. Send both the exit time and the confirmation time. Doze may lengthen the effective dwell, which is acceptable because a late "away" is safer than a false one ([06 – Geofencing design](../06-android-app.md#geofencing-design)).
