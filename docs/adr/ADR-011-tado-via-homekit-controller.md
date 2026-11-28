# ADR-011: Tado via HomeKit Controller, boiler stays with Tado, hardware-agnostic core

- **Status:** Accepted (2026-11-21) — flagged, see [OQ-017](../open-questions.md#oq-017): Multi-device rooms (one climate entity per Tado device); [OQ-009](../open-questions.md#oq-009): Tado Off-state revert
- **Amended 2026-11-21:** "Resume" always means Heatwise's schedule, and the uninstall consequence is documented ([OQ-032](../open-questions.md#oq-032))
- **Amended 2026-11-22:** the fallback schedule's former Off blocks use the frost protection temperature (default 10 °C, [OQ-009](../open-questions.md#oq-009)); Tado's open-window detection stays on until Heatwise window handling (P3) ships ([OQ-050](../open-questions.md#oq-050)); HomeKit re-pairing after a restore to new hardware is treated as possibly required ([OQ-044](../open-questions.md#oq-044))
- **Design constraint:** [DC-8](../design-constraints.md#dc-8)
- **Related documents:** [08 – HomeKit Controller setup](../08-hardware-tado-homekit.md#homekit-controller-setup) · [08 – Exposed capabilities](../08-hardware-tado-homekit.md#exposed-capabilities) · [08 – Tado app settings](../08-hardware-tado-homekit.md#tado-app-settings) · [08 – Limitations](../08-hardware-tado-homekit.md#limitations) · [08 – Future hardware](../08-hardware-tado-homekit.md#future-hardware) · [09 – Write rules](../09-control-logic.md#write-rules) · [09 – Window handling](../09-control-logic.md#window-handling) · [ADR-012](ADR-012-lease-pattern.md) · [ADR-014](ADR-014-no-external-temperature-sensors.md)

## Context

The target households have Tado V3+ radiator thermostats and an Internet Bridge, and want day-to-day control without the Tado app or cloud. HA can reach Tado either through the cloud (HA's `tado` integration, rate-limited) or locally through the bridge's HomeKit interface (HA's `homekit_controller`). The boiler is wired to Tado's receiver/extension kit, which calls for heat based on room demand. Future hardware (Tado X over Matter, or other brands) should not need a rewrite.

## Decision

- Tado V3+ devices **must** be controlled locally through HA's **HomeKit Controller** via the Tado Internet Bridge. The bridge pairs with only one HomeKit controller, so it **must** be removed from Apple Home first ([08 – HomeKit Controller setup](../08-hardware-tado-homekit.md#homekit-controller-setup)).
- **Boiler control stays with Tado.** HA never switches the boiler.
- Tado keeps its own **fallback schedule**. Every HomeKit setpoint is a Tado manual override, so Tado eventually reverts when HA is gone ([ADR-012](ADR-012-lease-pattern.md)).
- The integration **must** write only at transitions (block changes, overrides, presence changes, lease renewals), never in a tight loop ([09 – Write rules](../09-control-logic.md#write-rules)).
- Window detection sets a zone to Off from contact sensors. Tado's own open-window detection **should** be disabled when Heatwise window handling (P3) is enabled ([08 – Tado app settings](../08-hardware-tado-homekit.md#tado-app-settings)). Until then it stays on, and a Tado window shut-off is handled as an external change under the room policy; the Tado-originated-change rules are not extended to cover it ([OQ-050](../open-questions.md#oq-050)).
- The core **must** depend only on standard HA `climate` entities (plus optional sensors). Tado-specific behaviour is confined to documented hardware quirks.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| HA's cloud `tado` integration | Cloud-dependent, polls every 5 min, and non-subscribers are limited to 100 REST requests/day, which is far below the default polling. Verified ([source](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), accessed 2026-11-21); ([source](https://www.home-assistant.io/integrations/tado/), accessed 2026-11-21). It does offer schedule resume (`auto`), battery state and hot water, which HomeKit lacks. Users **may** run it alongside, but Heatwise must not depend on it. |
| Community cloud integrations (e.g. `tado_ce`) | Still cloud- and quota-bound, and violates [ADR-002](ADR-002-no-custom-component-dependencies.md). |
| Keep Apple Home and bridge to HA | Research: the V3+ bridge pairs with one HomeKit controller only. Verified ([source](https://www.home-assistant.io/integrations/homekit_controller/), accessed 2026-11-21). |
| HA controls the boiler | Out of scope; boiler control stays with Tado ([DC-4](../design-constraints.md#dc-4), [DC-8](../design-constraints.md#dc-8)). |
| Replace hardware (Tado X via Matter, Zigbee TRVs) | New hardware cost. The hardware-agnostic core keeps this possible later. Tado X via Matter exposes the same Off/Heat + setpoint shape. Verified for HA's generic Matter climate platform ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/matter/climate.py), accessed 2026-11-21); Tado X-specific evidence and its limits are in [homekit-tado research, Item 6](../research/homekit-tado.md#item-6--tado-x-and-matter) and [08 – Tado X via Matter](../08-hardware-tado-homekit.md#tado-x-via-matter). |

## Consequences

**Positive**
- Local push control (`iot_class: local_push`) with no cloud quota. HAP events plus a 60 s poll backstop. Verified ([source](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21).
- Tado says every HomeKit change switches the room to Manual Control, which is the basis of the failsafe. Verified ([source](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21).
- HomeKit exposes no boiler or receiver service, consistent with "boiler stays with Tado". Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21).

**Negative / constraints**
- **No hot water** via HomeKit; hot water is out of scope for Heatwise ([OQ-046](../open-questions.md#oq-046), decided 2026-11-21). Verified ([source](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21); ([source](https://github.com/home-assistant/core/issues/37093), accessed 2026-11-21).
- **No battery, valve position, open-window or schedule data.** Battery status is out of scope ([OQ-045](../open-questions.md#oq-045), decided 2026-11-21); an optional user-mapped battery sensor stays a Backlog *Could*. Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21).
- After a HomeKit reconnect, entities can briefly show bogus values (100 °C, 100 %, wrong mode). These must be filtered. Verified, secondary ([source](https://github.com/home-assistant/core/issues/102660), accessed 2026-11-21). [09](../09-control-logic.md#external-change-detection) owns the settle window.
- The 8-digit HomeKit code is printed on the bridge and cannot be regenerated. Verified ([source](https://support.tado.com/en/articles/3387324-how-do-i-set-up-tado-with-apple-homekit), accessed 2026-11-21). Setup docs must tell users to record it ([08](../08-hardware-tado-homekit.md#homekit-controller-setup)).
- Whether restoring an HA backup onto new hardware keeps the bridge's HomeKit pairing is unknown, so re-pairing is treated as possibly required ([10 – Restore](../10-resilience-and-backup.md#restore)).

> **Decided ([OQ-044](../open-questions.md#oq-044), 2026-11-22):** HomeKit re-pairing after a restore onto new hardware is treated as possibly required; the bridge setup code must be kept safe, and the behaviour is verified in the first restore drill (BK-4, [10 – R-2](../10-resilience-and-backup.md#r-2-restore-onto-new-hardware)).

## Research flags

> **Flag ([OQ-017](../open-questions.md#oq-017): Multi-device rooms (one climate entity per Tado device)):** HomeKit Controller creates one `climate` entity **per Tado device**, not per Tado room. Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). Whether writing to one valve changes the target the others in the same Tado room report is Unverified. **Recommendation:** a room may hold several zones, all set to the same effective target. Read room temperature from a chosen device or an average. The multi-device-room hardware test is [HV-08](../08-hardware-tado-homekit.md#hv-08-multi-device-room-sync). Rooms with more than one Tado device are common (2026-11-22), so `zone_write_mode = all` stays the default and HV-08 is a **required** commissioning test (priority raised); the question stays open until it has run.

> **Decided ([OQ-032](../open-questions.md#oq-032), 2026-11-21):** "Resume schedule" in Heatwise always means the integration's schedule, because HomeKit's `TargetHeatingCoolingState` offers only Off and Heat (no Auto), so HA cannot tell Tado to resume its own schedule. Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). After uninstalling Heatwise, zones stay manual until Tado's manual-control timer ends ([ADR-012](ADR-012-lease-pattern.md)) or the user taps Resume in the Tado app; the docs state this.

> **Flag ([OQ-009](../open-questions.md#oq-009): Tado Off-state revert):** When a Tado room is Off, a HomeKit setpoint write alone does not turn heating on. Tado reverts to Off about 7 s later, HA may not see the revert, and Tado support calls this intended. HA's `set_temperature` sends the mode only if it differs from the mode HA holds. Verified, secondary with a quoted Tado reply ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21); ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21). **Recommendation:** to heat, set `hvac_mode: heat` first, then the setpoint, then verify. Window handling uses `hvac_mode: off` and restores with heat plus setpoint. Tado's fallback schedule uses heating blocks at the frost protection temperature (`general.frost_protection_temp`, default 10 °C) rather than Off. The fallback was accepted on 2026-11-22: if [HV-07](../08-hardware-tado-homekit.md#hv-07-off-heat-and-the-off-state-revert) shows that HomeKit Off is unreliable, Off becomes a frost setpoint (`general.off_strategy = frost_setpoint`) at that configurable temperature, default 10 °C. The question stays open until HV-07 has run during MVP development.
