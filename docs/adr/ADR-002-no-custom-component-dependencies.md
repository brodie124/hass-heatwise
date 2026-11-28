# ADR-002: Self-contained logic, no dependencies on other custom components

- **Status:** Accepted (2026-11-21)
- **Design constraint:** [DC-1](../design-constraints.md#dc-1)
- **Related documents:** [04 – Packaging](../04-ha-integration.md#packaging) · [09 – Schedule model](../09-control-logic.md#schedule-model) · [09 – Override semantics](../09-control-logic.md#override-semantics) · [09 – Presence and away](../09-control-logic.md#presence-and-away) · [09 – Window handling](../09-control-logic.md#window-handling) · [09 – Preheat](../09-control-logic.md#preheat) · [ADR-001](ADR-001-hacs-custom-integration.md) · [ADR-011](ADR-011-tado-via-homekit-controller.md)

## Context

The HA community already has custom components that cover parts of this problem. Scheduler (with its card) handles time-based schedules. Better Thermostat and Versatile Thermostat add window handling, presence and calibration on top of climate entities. Building on them would cut implementation work. The main goal of [DC-1](../design-constraints.md#dc-1), though, is "one install, one short setup, no chain of manual steps or dependencies on other custom components". Every extra component adds its own install, its own configuration, its own release cadence and its own breaking changes.

## Decision

- Heatwise **must not** require any other custom component, whether from HACS/Marketplace or installed manually. Scheduling, overrides, presence, window detection and preheat logic **must** be implemented inside the `heatwise` integration.
- Heatwise **may** depend on **HA core** integrations. These include `http`, `frontend`, `panel_custom`, `websocket_api` and `webhook` as `dependencies` (the authoritative list is the manifest in [04 – Packaging](../04-ha-integration.md#manifestjson)), and `recorder`, `history`, `cloud` and `person` as optional `after_dependencies` (see [04 – Packaging](../04-ha-integration.md#packaging)).
- The integration **should** declare no third-party Python `requirements`. HMAC, UUIDs and JSON come from the standard library.
- Zones are controlled only through standard HA `climate` services and states. No vendor-specific component is required ([ADR-011](ADR-011-tado-via-homekit-controller.md)).
- The reference deployment uses the community `auth_oidc` integration ([ADR-010](ADR-010-public-exposure-authentik.md)). That is a property of **the HA instance**, not a dependency of Heatwise. The integration **must** work the same way with or without it.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Depend on Scheduler (component + card) for schedules | No dependencies on other custom components ([DC-1](../design-constraints.md#dc-1)). Its schedule model would not carry Heatwise's block/override/lease semantics. |
| Wrap Better Thermostat or Versatile Thermostat for window, presence and calibration | Same reason. Both add their own climate entities and control loops. That would conflict with the write-only-at-transitions rule and the Tado lease ([ADR-012](ADR-012-lease-pattern.md)), and calibration-style setpoint nudging is ruled out by [ADR-014](ADR-014-no-external-temperature-sensors.md). |
| HA core helpers (schedule helper, automations, `input_*`) assembled by a blueprint | This splits state across many helpers instead of one Store ([ADR-003](ADR-003-config-flow-and-single-store.md)), needs manual setup steps, and cannot provide the bundled UI or per-room override policies. |
| Optional plug-ins (use another component if present) | Doubles the test matrix, and a user could still hit breakage from the other component's updates. Not needed for the MVP. |

## Consequences

**Positive**
- One install and one update channel. A breaking change in another custom component cannot break heating.
- The single Store holds all data, so backup, restore and JSON export cover everything ([ADR-003](ADR-003-config-flow-and-single-store.md)).
- Behaviour is fully specified in [09 – Control logic](../09-control-logic.md) and is testable as one unit.

**Negative**
- More code to write and maintain: schedule engine, override policies, presence aggregation, window state machine and preheat learning.
- HA core APIs change too. Core deprecates APIs used by custom integrations for 12 months and announces them on the developer blog. Verified ([source](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). The project must test against HA betas.
- Power users cannot swap in their favourite thermostat component for one part of the logic. The exposed entities ([04 – Entities](../04-ha-integration.md#entities), [ADR-019](ADR-019-entities-optional-power-user-surface.md)) are the integration surface for their own automations.

**Follow-ups**
- Keep `requirements` empty unless a strong reason appears. A new requirement needs its own ADR.
- Optional HA core integrations (`recorder`, `cloud`) **must** be feature-detected before use. The `recorder` can be disabled, so history-dependent features must degrade gracefully. This is design guidance from research ([ha-internals](../research/ha-internals.md)).

## Research flags

None. Research found no conflict with this decision.
