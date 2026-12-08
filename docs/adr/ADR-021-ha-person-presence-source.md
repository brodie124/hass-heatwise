# ADR-021: HA person entities as the first presence source

- **Status:** Accepted (2026-12-08)
- **Design constraint:** [DC-4](../design-constraints.md#dc-4) (replicate geofencing / away mode)
- **Related documents:** [ADR-008](ADR-008-two-ring-geofencing.md) · [04 – `settings` object](../04-ha-integration.md#settings-object) · [09 – Home Assistant person source](../09-control-logic.md#home-assistant-person-source) · [09 – Presence and away](../09-control-logic.md#presence-and-away) · [05 – S-05d Presence](../05-web-ui.md) · FR-330 to FR-333

## Context

[ADR-008](ADR-008-two-ring-geofencing.md) specifies presence from the Android app's two geofence rings, delivered by signed webhooks ([ADR-009](ADR-009-qr-pairing-webhook-hmac.md)). That needs the app, pairing, HMAC verification, event ordering and staleness handling before any presence works. Home Assistant already tracks people: `person` entities combine the household's device trackers (Companion app, router, Bluetooth) into one state, and zones define places. The owner decided to ship geofencing from that data first.

## Decision

- Presence comes from a **pluggable per-participant source**, selected by `presence.source`. The only value is **`ha_person`**. Everything downstream of the per-participant state is source-independent.
- **Participants** are admin-chosen `person.*` entities (`presence.participants`, unique, at most 20). Their existence is not checked at save time: entities may be offline at startup.
- **Mapping** of a person's HA state to a participant state:
  - `home` → `home`.
  - Inside the admin-chosen **approach zone** (`presence.approach_zone`, any `zone.*` except `zone.home`) after having been away → `approaching`, until the person reaches `home`, leaves the zone, or `presence.approach_timeout_min` (default 60, 10–240) elapses; then `away`.
  - `not_home`, or any other zone → `away`.
  - `unknown`, `unavailable` or a missing entity → `unknown`, excluded from house presence.
- **Reused unchanged:** house aggregation (FR-310), `presence.auto_mode` (FR-311), the manual hold (FR-312), the arrival lift (FR-313) and the away target (`away_temp` / `general.away_temp_default`, FR-302, FR-303, with the frost floor of FR-241).
- **Phone webhooks are deferred, not rejected.** [ADR-008](ADR-008-two-ring-geofencing.md), [ADR-009](ADR-009-qr-pairing-webhook-hmac.md) and FR-305 to FR-309, FR-314 to FR-329 stay as the specification of a later second source. Their settings (`presence.rings.*`, `presence.phone_stale_h`, `presence.approach_max_age_min`, `presence.event_max_age_h`) are not part of Store 1.2.
- **Storage:** Store 1.1 → 1.2 adds `general.away_temp_default` and the `presence` group with defaults; it never overrides a stored value. A new admin WebSocket command `heatwise/presence/candidates` lists persons and zones for the settings screen ([04](../04-ha-integration.md)). `api_version` (Android contract) is unchanged.

## Alternatives considered

| Alternative | Why not now |
|---|---|
| Phone-webhook rings first (ADR-008) | Largest surface (app, pairing, HMAC, staleness); nothing works until all of it does. Deferred. |
| Per-device trackers instead of `person` | A `person` already merges several trackers and is what HA users manage. |
| Validate that participants exist on save | Entities can be offline or not yet loaded at startup; a hard check would make valid configuration unsavable. |

## Consequences

**Positive**
- Geofencing works with no Heatwise app and no new secrets or endpoints.
- No event timing or staleness logic: HA state is the truth, the approach timeout is the only timer.

**Negative**
- Accuracy and latency depend on the user's HA location setup (Companion app update frequency, zone radii).
- No exit dwell or ring tuning; those stay with the deferred webhook source.
