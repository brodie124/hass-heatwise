# ADR-014: No external temperature sensors driving valves

- **Status:** Accepted (2026-11-21)
- **Design constraint:** [DC-8](../design-constraints.md#dc-8), [DC-4](../design-constraints.md#dc-4)
- **Related documents:** [08 – Exposed capabilities](../08-hardware-tado-homekit.md#exposed-capabilities) · [08 – Tado app settings](../08-hardware-tado-homekit.md#tado-app-settings) · [08 – Limitations](../08-hardware-tado-homekit.md#limitations) · [09 – Effective target computation](../09-control-logic.md#effective-target-computation) · [09 – Write rules](../09-control-logic.md#write-rules) · [03 – Tado app analysis](../03-tado-app-analysis.md) · [ADR-002](ADR-002-no-custom-component-dependencies.md) · [ADR-011](ADR-011-tado-via-homekit-controller.md)

## Context

A radiator thermostat measures temperature next to the radiator, which can differ from the temperature where people sit. Many HA users put a separate room sensor in charge of the valve, either by feeding its reading to the valve or by "calibrating" the setpoint (raising or lowering it) until the room sensor reads the target. Tado V3+ via HomeKit ([ADR-011](ADR-011-tado-via-homekit-controller.md)) controls its valves with its own internal loop based on its own sensor. Tado offers a per-room **temperature offset** to correct a systematic difference.

## Decision

- Heatwise **must not** use external temperature sensors to drive valves. It **must not** feed readings to devices, and **must not** nudge setpoints to imitate an external sensor.
- Users who see a consistent difference **should** use Tado's own **temperature offset** setting in the Tado app ([08 – Tado app settings](../08-hardware-tado-homekit.md#tado-app-settings)).
- A room's optional temperature/humidity sensors (see the [glossary](../00-overview.md#glossary)) **may** be used for display, statistics and to decide **when** a scheduled target is applied (the preheat lead time, [09 – Room temperature source](../09-control-logic.md#room-temperature-source)), but **never** to change the value written to a zone or to run a closed loop on it. The effective target written to a zone is computed from schedule, overrides, global mode, presence, window and preheat only.
- Features that require external sensors driving valves are **out of scope** ([DC-4](../design-constraints.md#dc-4)).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Feed the external reading to the valve | HomeKit cannot feed a reading to the valve ([DC-8](../design-constraints.md#dc-8)). Research: `CurrentTemperature` is read-only (`pr/ev`) in the Tado accessory map. Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). |
| Setpoint nudging / calibration (as Better Thermostat or Versatile Thermostat do) | Nudging would fight Tado's control loop ([DC-8](../design-constraints.md#dc-8)). It also needs frequent writes, against the write-only-at-transitions rule, and would make echo and external-change detection ([ADR-013](ADR-013-external-change-detection.md)) and the lease ([ADR-012](ADR-012-lease-pattern.md)) ambiguous. Depending on those components also violates [ADR-002](ADR-002-no-custom-component-dependencies.md). |
| Set Tado's offset automatically from the external sensor via the cloud API | HA's cloud `tado` integration has a `set_climate_temperature_offset` service, so this is technically possible. Verified ([source](https://www.home-assistant.io/integrations/tado/), accessed 2026-11-21). It brings back a cloud dependency and spends the non-subscriber quota of 100 requests/day ([source](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), accessed 2026-11-21). Not adopted. It could be considered for the backlog as a separate ADR. |
| Replace valves with models that accept an external sensor | A hardware change. The hardware-agnostic core ([ADR-011](ADR-011-tado-via-homekit-controller.md)) leaves this open, but no device-specific feature is planned. |

## Consequences

**Positive**
- The integration stays a pure scheduler/arbiter over standard `climate` entities, which keeps it simple and portable.
- Tado's control loop, which also decides boiler demand, is not disturbed.
- The temperature offset exists per room in the Tado app. Verified ([source](https://support.tado.com/en/articles/3405606-i-think-that-the-real-inside-temperature-is-higher-lower-than-what-tado-is-showing-what-can-i-do), accessed 2026-11-21).

**Negative**
- Rooms where the valve's reading differs a lot from the room (e.g. near a window) can only be corrected with a fixed offset, not dynamically.
- The offset is **not** exposed via HomeKit. Users must set it in the Tado app, and the integration cannot show or manage it. Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21).
- Some HA users will expect this feature, so docs and the app must explain the limitation ([08 – Limitations](../08-hardware-tado-homekit.md#limitations)).

## Research flags

None. Research confirms the premise of the decision (homekit-tado A10, A11).
