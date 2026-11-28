# ADR-019: HA entities as an optional power-user surface

- **Status:** Accepted (2026-11-21). [OQ-008](../open-questions.md#oq-008) (statistics sensors) decided on 2026-11-21.
- **Amended 2026-11-21:** a setpoint or mode written to the room climate entity now ends as the room's override policy says, instead of always at the next block ([DC-3](../design-constraints.md#dc-3), amended, [OQ-025](../open-questions.md#oq-025)); the three statistics sensors ship in MVP ([OQ-008](../open-questions.md#oq-008)).
- **Design constraint:** [DC-1](../design-constraints.md#dc-1), [DC-2](../design-constraints.md#dc-2)
- **Related documents:** [04 – Entities](../04-ha-integration.md#entities) · [04 – Entity catalogue](../04-ha-integration.md#entity-catalogue) · [04 – Room climate entity (proxy semantics)](../04-ha-integration.md#room-climate-entity-proxy-semantics) · [04 – Statistics sensors](../04-ha-integration.md#statistics-sensors-p10) · [04 – Phone presence entity](../04-ha-integration.md#phone-presence-entity-p9) · [04 – Runtime room changes](../04-ha-integration.md#runtime-room-changes) · [09 – Override semantics](../09-control-logic.md#override-semantics) · [11 – Version numbering](../11-updates-and-versioning.md#version-numbering) · [ADR-004](ADR-004-configuration-via-app-websocket.md) · [ADR-005](ADR-005-stable-uuid-identity-and-soft-delete.md) · [ADR-009](ADR-009-qr-pairing-webhook-hmac.md) · [ADR-013](ADR-013-external-change-detection.md)

## Context

Heatwise is used through its own app ([ADR-006](ADR-006-bundled-pwa-and-panel.md)), and its configuration lives in that app ([ADR-004](ADR-004-configuration-via-app-websocket.md)). HA power users still expect an integration to show up as entities: to build automations ("set Away when the alarm is armed"), to put a room on a dashboard, to link a phone's presence to an HA `person`, and to chart history. Household members, on the other hand, must never need to understand HA. Entities also have their own HA rules: identity through `unique_id`, naming through devices, and long-term statistics only for some entity types.

## Decision

- Heatwise **must** "expose HA entities as a convenience for power users (per-room climate entity, away switch, mode select, per-phone presence entity), but the product must not require users to touch them" ([DC-1](../design-constraints.md#dc-1)). No feature, setup step or recovery procedure may depend on a user creating automations, helpers or dashboards, or on reading or writing an entity. The web UI reads state only through `heatwise/subscribe`, and the Android app talks only to its webhook and the version endpoint.
- Entity `unique_id`s **must** derive from the stable UUIDs only ([DC-2](../design-constraints.md#dc-2), [ADR-005](ADR-005-stable-uuid-identity-and-soft-delete.md)): `<room_uuid>` and `<room_uuid>_<key>` for room entities, `<instance_id>_<key>` for global entities, and `<device_uuid>` (or `<device_uuid>_<key>`) for paired-phone entities. They never derive from names, areas or entity IDs, and never change.
- The entity set is the one in [04 – Entity catalogue](../04-ha-integration.md#entity-catalogue), grouped under one service device per room, one hub device and one device per paired phone:
  - per room: the **room climate entity**; the statistics sensors room temperature, effective target and heating demand (MVP, decided, see below); room humidity (disabled by default); override active; heating; window open state (P3);
  - global: the **mode select** (Home/Away/Off) and the **away switch** (P2); house presence (optional, disabled by default);
  - per paired phone: the **presence entity** (`device_tracker`, P2, [ADR-009](ADR-009-qr-pairing-webhook-hmac.md)) and an approaching sensor (disabled by default).
- The room climate entity is a **proxy** for the room, not a zone. Writes to it never reach the zones directly; they become engine commands with the caller's context ([04 – Room climate entity](../04-ha-integration.md#room-climate-entity-proxy-semantics)). A setpoint or mode written to it becomes an override (`source = entity`) that **ends as the room's override policy says**, with no per-change end ([ADR-013](ADR-013-external-change-detection.md), [DC-3](../design-constraints.md#dc-3), amended ([OQ-025](../open-questions.md#oq-025))); `auto` means Resume schedule, and the boost preset starts a boost. Selecting a mode on the mode select or toggling the away switch equals the app's global-mode command.
- Entity service calls follow the same permission tiers as the app's control commands: any non-read-only user may control, nobody can restructure through entities ([04 – Permissions](../04-ha-integration.md#permissions)).
- Entities are added, removed and restored at runtime without reloading the integration; soft-deleting a room removes its entities and device, and restoring it re-creates them with the same `unique_id`s ([04 – Runtime room changes](../04-ha-integration.md#runtime-room-changes)).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| No entities at all (app only) | Entities are to be exposed for power users ([DC-1](../design-constraints.md#dc-1)). Also loses automations, dashboards, `person` linking and long-term statistics for history charts. |
| Entities as the primary UI or configuration surface (configuration through `select`/`number`/`input_*` entities, control only through HA dashboards) | The product must not require users to touch entities, and configuration happens in the bundled app ([DC-1](../design-constraints.md#dc-1), [DC-2](../design-constraints.md#dc-2)). Spreads configuration across entities, breaks the single Store ([ADR-003](ADR-003-config-flow-and-single-store.md)) and is hard to validate ([ADR-004](ADR-004-configuration-via-app-websocket.md)). |
| Room entities that write zones directly (thin wrappers over each zone) | Bypasses override semantics, echo tracking and the lease, so an entity write would look like an external change and could fight the engine. |
| Name- or entity-ID-based `unique_id`s | Identity derives from UUIDs ([DC-2](../design-constraints.md#dc-2)). HA also forbids `unique_id`s derived from names. Verified ([source](https://contributors.home-assistant.io/docs/entity_registry_index), accessed 2026-11-21). |

## Consequences

**Positive**
- Power users get standard building blocks: a climate entity per room, a mode select, an away switch and a phone tracker that can be linked to an HA `person`. Verified that `person` accepts any `device_tracker` entity ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/person/__init__.py), accessed 2026-11-21).
- Because writes are proxied into engine commands, automations and the app produce the same overrides, labels and logbook attribution.
- Statistics sensors give history charts beyond the 10-day raw history (see below).

**Negative**
- The entity set and `unique_id` scheme become a public contract: removing an entity or changing its meaning requires a MAJOR integration release ([11 – Integration SemVer](../11-updates-and-versioning.md#integration-semver)).
- Climate entities have **no long-term statistics**, so charts need extra sensors (three per room). Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py), accessed 2026-11-21).
- The room climate entity has no name of its own (`name=None`), so it cannot get its own area; the room's area is set on the room device. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21).
- Recorded attributes cost database space, so extra state attributes are kept small ([04 – Room climate entity](../04-ha-integration.md#room-climate-entity-proxy-semantics)).
- Power users can still write the underlying zone entities directly; such writes are external changes (label "Manual – set in Home Assistant" or "Manual – set on device") and also follow the room's override policy ([ADR-013](ADR-013-external-change-detection.md)).

## Research flags

> **Decided ([OQ-008](../open-questions.md#oq-008), 2026-11-21):** the three per-room statistics sensors ship in MVP, enabled by default behind `general.statistics_sensors`; history charts stay Backlog, first among the extras ([04 – Statistics sensors](../04-ha-integration.md#statistics-sensors-p10)).

Background (research): [DC-4](../design-constraints.md#dc-4) wants history charts from the recorder and statistics, and history charts are Backlog. Climate entities get no long-term statistics, raw history is kept for 10 days by default, and statistics accumulate only from the moment a sensor with a `state_class` exists. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py), accessed 2026-11-21); ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py), accessed 2026-11-21). Shipping the sensors (room temperature, effective target, heating demand, all `state_class: measurement`) in MVP means the data exists when charts arrive.
