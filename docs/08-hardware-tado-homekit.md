# 08 – Hardware: Tado via HomeKit

**Summary.** Heatwise controls Tado V3+ smart radiator thermostats locally through Home Assistant's **HomeKit Controller** integration (UI name "HomeKit Device") and the **Tado Internet Bridge**. Boiler control, hot water and Tado's own **fallback schedule** stay with Tado ([DC-8](design-constraints.md#dc-8)). This document is the single source for the hardware facts: how to pair the bridge, what HomeKit actually exposes (one `climate` entity per Tado device, Off/Heat only, 5–25 °C), the **Tado app settings the user must configure** (the lease timer, a fallback schedule without Off blocks that is also entered in Heatwise, Tado open-window detection off once Heatwise window handling is enabled, Tado geofencing off, and more), the hardware limitations, future hardware (Tado X via Matter, other brands), and a **hardware validation test plan**. The tests run on real hardware during MVP development, on a prototype integration; each must pass, and its result be logged, before the first release that relies on the [lease pattern](09-control-logic.md#lease-pattern) or the other unverified behaviour it covers. This document defines no control logic. Leases, overrides, external-change detection, window handling and reconciliation are defined in [09 – Control logic](09-control-logic.md), and this document links there.

**Related documents**

- [00 – Overview (glossary)](00-overview.md#glossary)
- [02 – Architecture](02-architecture.md)
- [03 – Tado app analysis](03-tado-app-analysis.md)
- [04 – HA integration](04-ha-integration.md) ([Entities](04-ha-integration.md#entities), [New-device detection](04-ha-integration.md#new-device-detection), [Config flow](04-ha-integration.md#config-flow))
- [09 – Control logic](09-control-logic.md) ([Lease pattern](09-control-logic.md#lease-pattern), [Write rules](09-control-logic.md#write-rules), [External-change detection](09-control-logic.md#external-change-detection), [Window handling](09-control-logic.md#window-handling), [Reconciliation](09-control-logic.md#reconciliation))
- [10 – Resilience and backup](10-resilience-and-backup.md) ([Failure modes](10-resilience-and-backup.md#failure-modes))
- [ADR-011](adr/ADR-011-tado-via-homekit-controller.md) (Tado via HomeKit Controller), [ADR-012](adr/ADR-012-lease-pattern.md) (Lease pattern), [ADR-014](adr/ADR-014-no-external-temperature-sensors.md) (No external sensors), [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md) (Schedule mirror)
- Research notes: [HomeKit Controller & Tado hardware](research/homekit-tado.md), [Tado app & product](research/tado-app.md)

---

## HomeKit Controller setup

### Topology

```mermaid
flowchart LR
    subgraph LAN
        HA["Home Assistant<br/>HomeKit Controller<br/>(+ heating integration)"]
        IB["Tado Internet Bridge<br/>(HomeKit bridge, aid 1)"]
    end
    D1["Smart Radiator Thermostat<br/>(bridged accessory)"]
    D2["Smart Thermostat / more valves<br/>(bridged accessories)"]
    RX["Wireless Receiver /<br/>Extension Kit"]
    B["Boiler"]
    TC["Tado cloud<br/>(schedule, settings, app)"]
    HA -- "HAP over IP: events + 60 s poll" --> IB
    IB -- "Tado radio" --> D1
    IB -- "Tado radio" --> D2
    IB -- "room demand (path partly unverified)" --> RX
    RX --> B
    IB -- "internet" --> TC
```

- The Internet Bridge is a HomeKit bridge (accessory `aid 1`, model `IB01`). Each Tado device paired to it is a separate bridged accessory with one standard `Thermostat` service. Verified ([HA #160136 diagnostics](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21).
- Devices added to the Tado system later also appear in HomeKit automatically. Verified ([Tado: set up HomeKit](https://support.tado.com/en/articles/3387324-how-do-i-set-up-tado-with-apple-homekit), accessed 2026-11-21). In HA they show up as new climate entities and trigger [04 – New-device detection](04-ha-integration.md#new-device-detection).
- The bridge must stay powered for Wireless Receiver / Extension Kit boiler control. Without it only manual control on the receiver remains. Verified ([Tado: internet lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21). Whether room demand reaches the boiler while the bridge has power but no internet is Unverified ([HV-13](#hv-13-internet-down-ha-up)).

### Prerequisites

1. The bridge **must** be on the same LAN as HA, with mDNS/zeroconf working between them. Verified ([HA docs: HomeKit Device](https://www.home-assistant.io/integrations/homekit_controller/), accessed 2026-11-21; [HA community: Tado without server](https://community.home-assistant.io/t/tado-valves-without-using-tado-server/112119), secondary, accessed 2026-11-21).
2. HA **should** be version 2023.6.1 or later. A `homekit_controller` maintainer recommended this for Tado bridge timeouts. Verified ([HA #92674](https://github.com/home-assistant/core/issues/92674), accessed 2026-11-21).
3. The user **must** have the bridge's **8-digit HomeKit code**, which is printed on the side of the Internet Bridge. It cannot be regenerated, and per Tado a lost code means buying a new bridge. Verified ([Tado: set up HomeKit](https://support.tado.com/en/articles/3387324-how-do-i-set-up-tado-with-apple-homekit), accessed 2026-11-21). The user **should** photograph the code and store it with other household credentials before installing the bridge somewhere hard to reach.
4. The bridge **should** be wired and well placed. Users fixed flapping availability by moving the bridge, changing cabling, reducing interference and replacing low batteries. Verified ([HA #102660](https://github.com/home-assistant/core/issues/102660), secondary, accessed 2026-11-21; [HA community: strange problem](https://community.home-assistant.io/t/strange-problem-with-homekit-controller-tado-radiator-thermostats/803429), secondary, accessed 2026-11-21).

### Pairing procedure

1. **Remove the bridge from Apple Home** if it is paired there (Apple Home > bridge > Remove). This is required because of the [single-controller constraint](#single-controller-constraint).
2. If the bridge cannot be removed cleanly, or HA reports it as already paired, **reset the bridge's HomeKit configuration** ([below](#resetting-the-bridges-homekit-pairing)).
3. In HA: *Settings > Devices & services*. Add the discovered **HomeKit Device** (the bridge) and enter the 8-digit code when prompted. Verified ([HA docs: HomeKit Device](https://www.home-assistant.io/integrations/homekit_controller/), accessed 2026-11-21).
4. Assign each Tado device to the correct **HA area**, one area per heating room, with levels such as Upstairs/Downstairs in HA floors ([Tado app settings, item 13](#tado-app-settings)). Heatwise room suggestions are built from areas that contain a climate entity ([04 – Config flow](04-ha-integration.md#config-flow)). One Tado room with several valves gives several climate entities in that area ([Multi-device rooms](#multi-device-rooms)). A device left without an area is offered in the app as a new room named after the device ([04 – Evaluation](04-ha-integration.md#evaluation)).
5. Run [HV-01](#hv-01-entity-inventory) to confirm the entity inventory, then complete the [Tado app settings](#tado-app-settings) checklist before enabling Heatwise control of any room.

### Single-controller constraint

- A HomeKit accessory pairs with **one** controller at a time and must be removed from Apple Home before HA can pair. Verified ([HA docs: HomeKit Device](https://www.home-assistant.io/integrations/homekit_controller/), accessed 2026-11-21).
- HA's config flow aborts with `already_paired` when the accessory advertises that it is paired. Verified ([HA config_flow.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/config_flow.py), accessed 2026-11-21).
- **Consequence:** while Heatwise is in use, the household cannot use Apple Home / Siri for Tado V3+. Re-exposing Heatwise entities to Apple Home through HA's own HomeKit Bridge integration may be possible (Unverified, not researched), but it is outside Heatwise's scope.

### Removing the pairing from HA

- Deleting the HomeKit Device config entry in HA unpairs the accessory if it is reachable. Otherwise a bridge reset is needed. Verified ([HA homekit_controller `__init__.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/__init__.py), accessed 2026-11-21).
- After removing Heatwise or the pairing, zones stay in Tado Manual Control until the lease timer runs out, or until the user presses *Resume Schedule* in the Tado app ([Limitations](#limitations)).

### Resetting the bridge's HomeKit pairing

- First remove the bridge in Apple Home if it is paired there. Then hold the reset button on the back of the bridge for **at least 10 s**, until all LEDs flash. This clears **only HomeKit data**. Tado rooms and device pairings are kept. Verified ([Tado: reset HomeKit](https://support.tado.com/en/articles/3387334-how-can-i-reset-the-homekit-configuration-of-the-internet-bridge), accessed 2026-11-21).
- After a reset, pair again with the same printed code.

## Exposed capabilities

The per-device facts below come from HA source code and a real Tado diagnostics dump. They describe Tado V3+ through HomeKit Controller only. The integration core must not assume them ([Future hardware](#future-hardware)).

### Entities per Tado device

| HA entity / attribute | HomeKit source | Value on Tado V3+ | Status |
|---|---|---|---|
| `climate.<device>` | `Thermostat` service | One per **Tado device** (not per Tado room) | Verified ([HA climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21; [HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| `hvac_modes` | `TargetHeatingCoolingState` (min 0, max 1) | **`[off, heat]` only**, no `auto` / `heat_cool` | Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21; [HA climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21) |
| `hvac_action` | `CurrentHeatingCoolingState` | `idle` / `heating` (forced to `idle` when mode is Off). What `heating` means on Tado (valve open, room demand or boiler call) is Unverified ([HV-15](#hv-15-hvac_action-semantics)). | Verified (mapping) ([HA climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21) |
| `current_temperature` | `CurrentTemperature` (read-only, step 0.1) | Room reading from the device. Not writable. | Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| `temperature` (target) | `TargetTemperature` (min 5, max 25, `minStep` 0.1) | `min_temp` 5, `max_temp` 25. **No `target_temp_step` attribute.** HA writes values unrounded. | Verified ([HA climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21; [HA climate/entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/climate/entity.py), accessed 2026-11-21) |
| Setpoint resolution on the valve | — | Whether the valve keeps 0.1 °C or rounds (for example to 0.5 °C) | Unverified ([HV-09](#hv-09-setpoint-resolution)) |
| `current_humidity` | `CurrentRelativeHumidity` | Present, but changes arrive only in roughly **5 %** steps | Verified ([HA #30585](https://github.com/home-assistant/core/issues/30585), secondary, accessed 2026-11-21) |
| `supported_features` | — | 385 = target temperature + turn off + turn on. No presets, no range. | Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| `sensor.<device>_current_temperature`, `sensor.<device>_current_humidity` | Same characteristics | Extra sensor entities | Verified ([HA sensor.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/sensor.py), accessed 2026-11-21) |
| `button.<device>_identify`, `select.<device>_temperature_display_units` | `Identify`, `TemperatureDisplayUnits` | Diagnostic/config entities, not used by Heatwise | Verified ([HA const.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/const.py), accessed 2026-11-21) |
| Firmware | Accessory Information | Device registry `sw_version` only. No firmware entity, no OTA. | Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |

### Not exposed

| Capability | Status |
|---|---|
| Battery level / low battery | Not exposed: no battery service in the Tado accessory map. Verified ([HA binary_sensor.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/binary_sensor.py), accessed 2026-11-21; [HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| Valve position / heating power | Not exposed. Verified ([HA const.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/const.py), accessed 2026-11-21) |
| Open-window state | Not exposed. Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| Tado schedule, overlay/termination, Home/Away state, temperature offset | Not exposed. Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| "Auto" / resume Tado schedule | Not exposed. Verified ([HA community: no hvac_mode auto](https://community.home-assistant.io/t/tado-via-homekit-controller-no-hvac-mode-auto/252623), secondary, accessed 2026-11-21; [HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| Hot water | Not exposed. Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21; [HA #37093](https://github.com/home-assistant/core/issues/37093), accessed 2026-11-21) |
| Boiler / receiver | No service in the accessory map. Verified ([HA #37093](https://github.com/home-assistant/core/issues/37093), accessed 2026-11-21) |

### Mode and write semantics

- **Every HomeKit change is Tado Manual Control.** The Tado app logs it as a manual change on the device. Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21; [Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21).
- **Which termination Tado applies** to a HomeKit write is the per-room *Manual Control on the tado° device* setting, by Tado's guidance. Verified only indirectly ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). A secondary report says the server applies a "remembered" termination that a per-change duration picked in the Tado app can change ([tado_ce discussion #219](https://github.com/hiall-fyi/tado_ce/discussions/219?sort=new), secondary, accessed 2026-11-21). A conflicting community report says HomeKit changes stay manual indefinitely (secondary, Low, search snippets only; [Tado community](https://community.tado.com/en-gb/discussion/comment/34417), accessed 2026-11-21). Must be tested: [HV-02](#hv-02-timer-applied-to-homekit-writes), [HV-05](#hv-05-tado-app-per-change-duration-inheritance).
- **Off** writes `TargetHeatingCoolingState = 0`. That is a manual Off, which Tado holds at its 5 °C frost-protection floor. Verified, Medium ([HA climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21; [Tado: frost protection](https://support.tado.com/en/articles/3403597-how-does-frost-protection-work), accessed 2026-11-21).
- **`climate.set_temperature`** writes only `TargetTemperature` unless the call's `hvac_mode` differs from the mode HA currently holds. Verified ([HA climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21). If HA's state is stale (it shows `heat` while Tado is Off), HA will not resend Heat. See [Tado Off-state revert](#tado-off-state-revert).
- **Same-value writes are invisible in HA.** aiohomekit only fires entity callbacks for changed values, so an identical confirmation event or poll produces no new state. Verified ([aiohomekit characteristic.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/model/characteristics/characteristic.py), accessed 2026-11-21). The integration therefore cannot confirm a lease renewal through HA state ([HV-03](#hv-03-same-value-re-send-renews-the-timer)).

### Update mechanism and latency

| Fact | Status |
|---|---|
| Push: HA subscribes to HAP events for every characteristic with event permission (`iot_class: local_push`). | Verified ([HA connection.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/connection.py), accessed 2026-11-21; [aiohomekit pairing.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21) |
| Poll backstop: every **60 s** for IP accessories, debounced (10 s cooldown). An entity becomes `unavailable` after 3 consecutive poll failures. | Verified ([aiohomekit pairing.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21; [HA connection.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/connection.py), accessed 2026-11-21) |
| A successful write updates HA state **optimistically and synchronously**, inside the service call. | Verified ([aiohomekit pairing.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21) |
| A write is acknowledged in about 12 ms on the LAN. A bridge-originated mode change arrived about 7 s after a write in one log. | Verified, Low (single log) ([HA #160136](https://github.com/home-assistant/core/issues/160136), secondary, accessed 2026-11-21) |
| Tado devices report temperature on changes of at least 0.5 °C, humidity on changes above 5 %, and at least every 20 min. | Verified ([Tado: measurement updates](https://support.tado.com/en/articles/3387309-how-often-are-the-temperature-humidity-measurements-updated), accessed 2026-11-21) |
| Latency from a dial turn or Tado-app change to HA | Unverified ([HV-10](#hv-10-echo-latency-and-context)) |

### Context behaviour

HA context is how the integration tells its own writes from other changes ([09 – External-change detection](09-control-logic.md#external-change-detection)). The hardware facts are:

1. A state written after the integration's own `climate.set_temperature` / `set_hvac_mode` carries **the caller's context**, because of the optimistic update ([above](#update-mechanism-and-latency)). Verified ([HA helpers/service.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/service.py), accessed 2026-11-21; [aiohomekit pairing.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21).
2. A device-originated change (HAP event or poll) normally gets a **fresh context with `user_id = None` and `parent_id = None`**. Verified ([HA core.py](https://github.com/home-assistant/core/blob/dev/homeassistant/core.py), accessed 2026-11-21).
3. **5-second context inheritance caveat.** After any service call on an entity (by anyone), HA keeps that call's context on the entity for `CONTEXT_RECENT_TIME_SECONDS = 5`. A device-originated change written within 5 s, such as a dial turn, a Tado revert or a rounding echo, is stamped with **that call's context**. Verified ([HA helpers/entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), accessed 2026-11-21).
4. Changes from other HA users, dashboards or automations carry their own non-empty contexts (`user_id` or `parent_id` set). Verified ([HA core.py](https://github.com/home-assistant/core/blob/dev/homeassistant/core.py), accessed 2026-11-21).

> **Flag ([OQ-016](open-questions.md#oq-016): Context-window misattribution):** [DC-9](design-constraints.md#dc-9) relies on device-originated changes arriving with a different, user-less context. That holds only outside the 5 s window above ([HA helpers/entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), accessed 2026-11-21). A Tado revert or dial turn within 5 s of the integration's write is labelled with the integration's own context. Recommendation (adopted in [09 – Classification table](09-control-logic.md#classification-table)): keep the decision, and make context one signal among several. Treat a state as an echo only if its context is the integration's **and** its value matches the commanded value (within the resolution found in [HV-09](#hv-09-setpoint-resolution)). Measure the timing in [HV-10](#hv-10-echo-latency-and-context). These defaults were accepted on 2026-11-22; the timings are tuned from HV-10 during MVP development.

### Reliability: transient bogus values

- Entities can flap between `unavailable` and available.
- After a HomeKit reconnect they can briefly report **100 °C**, **100 % humidity**, `hvac_action: cooling`, or the wrong mode until the next real update. Verified, Medium (several independent secondary reports: [HA #102660](https://github.com/home-assistant/core/issues/102660), [HA #143248](https://github.com/home-assistant/core/issues/143248), [HA community: strange problem](https://community.home-assistant.io/t/strange-problem-with-homekit-controller-tado-radiator-thermostats/803429), [HA community: Tado without server](https://community.home-assistant.io/t/tado-valves-without-using-tado-server/112119), all accessed 2026-11-21).

> **Flag ([OQ-040](open-questions.md#oq-040): Reconnect glitch values):** [DC-9](design-constraints.md#dc-9) external-change detection and post-outage reconciliation would read such values as a manual change or a big mismatch, and preheat learning would be polluted. Recommendation (adopted in [09 – Zone readings and plausibility filter](09-control-logic.md#zone-readings-and-plausibility-filter)): keep the decisions. Updates during a settle window after `unavailable` → available (covering at least one 60 s poll) are ignored, implausible readings (current temperature outside −10…45 °C, `cooling` on heating-only hardware) are rejected and excluded from heating-rate learning, and [10 – Failure modes](10-resilience-and-backup.md#failure-modes) lists the symptom. Characterise it in [HV-11](#hv-11-reconnect-bogus-values), which runs during MVP development on a prototype integration and must pass, with its result logged, before the first release ([Hardware validation tests](#hardware-validation-tests)).

### Multi-device rooms

- HomeKit has no Tado room object (Tado's cloud API calls it a zone). A Tado room with *n* devices gives *n* climate entities, so a Heatwise room may contain several **zones** ([glossary](00-overview.md#glossary)). Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21; [HA #30585](https://github.com/home-assistant/core/issues/30585), secondary, accessed 2026-11-21; [HA community: replacing Tado cloud](https://community.home-assistant.io/t/tado-radiator-valves-replacing-tado-cloud/873000), secondary, accessed 2026-11-21).
- Tado says a manual change switches **all devices in that Tado room** to Manual Control. Verified ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). Whether a HomeKit write to one valve changes the target the room's other valves report, and which device's temperature each accessory reports, is Unverified ([HV-08](#hv-08-multi-device-room-sync); [HA community: thermostat card](https://community.home-assistant.io/t/thermostat-card-controlling-multiple-devices/641361), secondary, accessed 2026-11-21).

> **Flag ([OQ-017](open-questions.md#oq-017): Multi-device rooms (one climate entity per Tado device)):** [DC-2](design-constraints.md#dc-2) imports rooms from areas, and HomeKit gives one entity per device. Recommendation (adopted): the room model ([04 – Store schema](04-ha-integration.md#store-schema)) allows several zones per room; [09 – Write rules](09-control-logic.md#write-rules) writes the room target to every zone by default (with a `primary` option) and accounts for the lease traffic growing with each zone; [09 – Debounce](09-control-logic.md#debounce) treats same-value sibling updates inside the debounce window as one change. Confirm the behaviour in [HV-08](#hv-08-multi-device-room-sync). Rooms with more than one Tado device are common, so `zone_write_mode = all` stays the default and HV-08 is a **required** commissioning test (priority raised, 2026-11-22); the question stays open until it has run.

## Tado app settings

This is the single list of settings the user configures **in the Tado app** for Heatwise, plus one Home Assistant setup item (item 13, HA areas). They must be done once at commissioning, repeated for every room or device added later, and re-checked after Tado app updates. Paths are for the V3+ app. Each item gives the required level (must / should / may), the rationale, the source and the test that verifies it.

1. **Manual Control on the tado° device = Timer, 2 h, in every room.** *Must.*
   - *Path:* Settings > Rooms & Devices > [room] > Manual Control on the tado° Device. The setting is per room and must be set before use. Verified ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21).
   - *Why:* this is the [lease](09-control-logic.md#lease-pattern) ([DC-9](design-constraints.md#dc-9)). If HA disappears, each room returns to the Tado fallback schedule when the timer ends. *Timer* (or *Until next time block*) is also what lets the **Offline Smart Schedule** take over when devices go offline in Manual Control. Verified ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21).
   - **Never** choose *Until you resume schedule*: the room would keep HA's last setpoint indefinitely and the Offline Smart Schedule would not activate (same sources).
   - Do not choose *Until next automatic change*: it ends at the next Tado block with a different temperature or at a Home/Away switch ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). It is only the [DC-9](design-constraints.md#dc-9) fallback if the Timer does not apply to HomeKit writes ([HV-02](#hv-02-timer-applied-to-homekit-writes)).
   - The device setting's timer range and step are not documented (Unverified). The per-change app timer goes up to 12 h ([Tado: app manual change](https://support.tado.com/en/articles/3405566-can-i-adjust-the-temperature-manually-on-my-app-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). If 2 h is not selectable, pick the nearest longer value and set the same value in the Heatwise app (Settings → Lease timer, `lease.timer_min`, [04 – settings object](04-ha-integration.md#settings-object)); the renewal interval in [09 – Lease pattern](09-control-logic.md#lease-pattern) must stay at least 20 min below it.
   - *Verify:* [HV-02](#hv-02-timer-applied-to-homekit-writes), [HV-03](#hv-03-same-value-re-send-renews-the-timer).

2. **Fallback Smart Schedule in every room, with no Off blocks.** *Must.*
   - *Path:* room > Smart Schedule (icon at top right). Verified ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21).
   - *Value:* in line with the Heatwise schedule for that room. Set it by hand, or let the opt-in schedule mirror push it ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md); [glossary: schedule mirror](00-overview.md#glossary)). Rules:
     - Use block boundaries on Tado's 15-minute grid (minimum block 15 min, same source).
     - If `lease.mode = aligned` ([09 – Lease modes](09-control-logic.md#lease-modes)): *Must* use **exactly the same** block boundaries as the Heatwise schedule, not roughly similar ones, and ideally the same temperatures. In the other lease modes, the boundaries should be close to Heatwise's.
     - Choose the day grouping (Mon–Sun, Mon–Fri + Sat + Sun, or each day) that best matches Heatwise.
     - **Do not use Off (frost protection) blocks.** For periods that should be off, use a heating block at Heatwise's **frost protection temperature** (`general.frost_protection_temp`, default **10 °C**, range 5–12 °C, [04 – settings object](04-ha-integration.md#settings-object); [OQ-009](open-questions.md#oq-009)), or the nearest heating temperature the editor allows.
     - On the Away tab, set a sensible Minimum Away Temperature in case Tado ever enters Away (item 4).
   - **Also enter the same fallback schedule in Heatwise.** *Must* for Heatwise to correct any Tado-originated change, and for `lease.mode = aligned`. In the app: Room settings → Tado fallback schedule, stored as a schedule with `kind = fallback` ([04 – schedules map](04-ha-integration.md#schedules-map)). Use the same temperature as in Tado (the frost protection temperature, not Off) for periods that are off; Heatwise rejects Off targets in a fallback schedule. Heatwise re-asserts a Tado-originated change only when it can be attributed to Tado through this recorded schedule: every rule in [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes) (TF-1, TF-2, TF-3) requires the new value to equal the recorded fallback target ([OQ-010](open-questions.md#oq-010)). Without it, nothing is re-asserted and every Tado-originated change is handled as a manual change under the room policy ("Manual – set on device"; documented limitation). Update it whenever the Tado fallback schedule changes (the opt-in mirror keeps both in step).
   - *Why:* the fallback schedule is what heats the house when Heatwise is not running ([DC-8](design-constraints.md#dc-8)). Off blocks cause the [Tado Off-state revert](#tado-off-state-revert): while a Tado room is Off, a HomeKit setpoint does not switch it on. A heating block at the frost protection temperature gives frost protection without blocking HomeKit writes. Verified, Medium ([HA #160136](https://github.com/home-assistant/core/issues/160136), secondary incl. quoted Tado support reply, accessed 2026-11-21). Which heating temperatures the editor accepts is Unverified. The HomeKit target minimum is 5 °C.
   - *Verify:* [HV-07](#hv-07-off-heat-and-the-off-state-revert), [HV-12](#hv-12-ha-down-tado-fallback).

3. **Open Window Detection off when enabling Heatwise window handling (P3).** *Must* in every room where Heatwise window handling is enabled, before it is enabled; *should* in every other room once P3 ships. Until then (MVP and P2) it may stay on until Heatwise's window handling ships ([OQ-050](open-questions.md#oq-050)).
   - *Path:* Settings > Open Window Detection > [room]. Verified ([Tado: Open Window Detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), accessed 2026-11-21).
   - *Why:* [DC-8](design-constraints.md#dc-8), and [09 – Window handling](09-control-logic.md#window-handling) owns window behaviour. With Auto-Assist, a Tado shut-off would show up in HA as an external change. On the free tier Tado only notifies, which duplicates Heatwise's notifications (same source). The open-window state is not visible via HomeKit ([Not exposed](#not-exposed)).
   - *Until P3:* a Tado window shut-off reaches Heatwise as a device change and is handled like any external change (room policy, "Manual – set on device"), unless [HV-17](#hv-17-tado-open-window-interplay) shows that it can be recognised reliably. The Tado-originated-change rules (TF-1 to TF-3) are not extended to cover it ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes), [OQ-010](open-questions.md#oq-010)).
   - *Verify:* [HV-17](#hv-17-tado-open-window-interplay), while Tado detection is on.

4. **Tado geofencing and automatic Home/Away off; home left in Home.** *Should.*
   - *Path:* Settings > Skills > Geofencing (exact toggles Unverified; skill list Verified ([Tado: getting started](https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app), accessed 2026-11-21)).
   - *Value:*
     - Free tier: set the home to **Home** manually and ignore "Switch to Away" prompts. A manual choice holds until it is changed. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
     - Auto-Assist: turn off automatic geofencing and **Preheat Before Arrival**. A manual Home/Away choice suspends both until Auto is re-enabled. Verified ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21; [Tado: Preheat Before Arrival](https://help.tado.com/en/articles/12381323-what-is-preheat-before-arrival), search excerpt, accessed 2026-11-21).
   - *Why:* presence belongs to Heatwise ([09 – Presence and away](09-control-logic.md#presence-and-away)). While a Timer overlay is active, Tado ignores geofencing ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). So this matters mainly for the fallback: Tado's Away mode would replace the fallback schedule with away temperatures, and a Home/Away switch would end *Until next automatic change* overlays. Two presence systems also confuse the household.

5. **Early Start off in every room.** *Should.*
   - *Path:* room > Smart Schedule > gear icon > Early Start. Verified ([Tado: Early Start](https://support.tado.com/en/articles/3478195-why-does-my-tado-start-heating-before-the-time-i-have-set-in-the-smart-schedule), accessed 2026-11-21).
   - *Why:* Heatwise owns preheat ([09 – Preheat](09-control-logic.md#preheat)). Tado says radiators rarely need Early Start (same source). It only affects the fallback schedule.

6. **Temperature Offset as needed.** *May.* It is widely used ([OQ-050](open-questions.md#oq-050)).
   - *Path:* Settings > Rooms & Devices > [room] > Temperature Offset. Verified ([Tado: temperature offset](https://support.tado.com/en/articles/3405606-i-think-that-the-real-inside-temperature-is-higher-lower-than-what-tado-is-showing-what-can-i-do), accessed 2026-11-21).
   - *Why:* external sensors cannot drive the valves ([DC-8](design-constraints.md#dc-8), [ADR-014](adr/ADR-014-no-external-temperature-sensors.md); [Limitations](#limitations)), so this is the only calibration. It is not exposed via HomeKit. Whether it changes the `current_temperature` HomeKit reports is Unverified; [HV-16](#hv-16-temperature-offset-and-homekit-reading) is a **required** commissioning test.

7. **Measuring Device per room.** *May.*
   - *Path:* Settings > Rooms & Devices > [room] (same menu as the offset). Verified ([Tado: temperature offset](https://support.tado.com/en/articles/3405606-i-think-that-the-real-inside-temperature-is-higher-lower-than-what-tado-is-showing-what-can-i-do), accessed 2026-11-21).
   - *Why:* the Offline Smart Schedule runs only on the room's Measuring Device, and the other devices follow it only while linked to it and to the bridge. Verified ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21). Choose the device with the most representative position.

8. **Child Lock where a hard lock is wanted.** *May.* It is widely used ([OQ-050](open-questions.md#oq-050)).
   - *Path:* Settings > Rooms & Devices > [thermostat] > Child Lock. The device ignores dial changes, while the schedule and Home/Away still work. Verified ([Tado: Child Lock](https://support.tado.com/en/articles/4849684-what-is-child-lock), accessed 2026-11-21).
   - *Why:* this is the user's own option at the device if they want dial changes blocked in a room. Heatwise has no software lock that undoes dial changes (dropped, [OQ-026](open-questions.md#oq-026)), so physical valve controls always work unless the user enables Child Lock. Whether Child Lock also blocks HomeKit writes is Unverified. [HV-14](#hv-14-child-lock-and-homekit-writes) is a **required** commissioning test: it must pass, and its result be logged, before the first release in which Heatwise controls a room with Child Lock on.

9. **Check that the Offline Smart Schedule is active.** *Should.*
   - *How:* ask Tado support. Availability depends on hardware revision and region, the rollout is ongoing, and no in-app indicator is documented. Verified ([Tado: internet lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21; [Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21). V3+ owners reportedly had to request it. Unverified (secondary, search excerpt only: [Tado community: offline schedule](https://community.tado.com/en-gb/discussion/23792/v3-users-can-now-request-offline-schedule), accessed 2026-11-21).
   - *Why:* it decides what happens in the "internet down" failure modes ([Offline behaviour](#offline-behaviour-summary)).

10. **Household rules for the Tado app.** *Should.*
    - *Value:* do not use the Tado app for day-to-day control:
      - no per-change durations (pencil icon);
      - no Boost, Turn OFF or Resume Schedule Quick Actions;
      - no Home/Away switching.
    - Physical dials always work and are handled by Heatwise ([DC-10](design-constraints.md#dc-10)).
    - *Why:* every such action reaches HA as an [external change](09-control-logic.md#external-change-detection). Per-change durations may also change the termination Tado applies to later HomeKit writes ([tado_ce discussion #219](https://github.com/hiall-fyi/tado_ce/discussions/219?sort=new), secondary, accessed 2026-11-21; [HV-05](#hv-05-tado-app-per-change-duration-inheritance)).

11. **Keep the Tado account and app.** *Must.*
    - The home's Tado Admin must keep a working Tado account and the app on at least one phone. It is needed for every setting in this list, for hot water, for firmware, for *Resume Schedule* after uninstalling Heatwise, and for anything HomeKit does not expose ([Cloud-only features](#cloud-only-features)).

12. **Hot water (if fitted) stays in the Tado app.** *Must*, if present.
    - Configure the hot-water schedule in the Tado app. It is not exposed via HomeKit ([Not exposed](#not-exposed)).

13. **One HA area per heating room (in Home Assistant, not the Tado app).** *Must*, before running the Heatwise config flow (setup prerequisite).
    - *Value:* each heating room is its own HA area (for example "Bedroom", "Study"), and **every Tado device** is assigned to its room's area. Levels such as Upstairs, Downstairs or Loft go in **HA floors**, not areas: a floor is a logical grouping of areas matching the home's physical floors, and devices and entities cannot be assigned to floors directly, only to areas. Verified ([Floors](https://www.home-assistant.io/docs/organizing/floors/), accessed 2026-11-22).
    - *Why:* the config flow suggests one Heatwise room per area that contains a thermostat ([DC-2](design-constraints.md#dc-2)), and new-device detection proposes adding a new thermostat to the room with its area ([04 – Config flow](04-ha-integration.md#steps), [04 – Evaluation](04-ha-integration.md#evaluation)). A floor-level area would be imported as one room holding several rooms' thermostats. If it happens anyway, deselect that area in the config flow and create the rooms in the app, or split the room later ([05 – S-06 Room management](05-web-ui.md#s-06-room-management-admin)). A device left without an area is offered in the app as a new room named after the device. Decided 2026-11-22.
    - *Verify:* the config flow's `import_areas` step, whose option labels list each area's thermostat device names: every label should name one room's devices only.

## Limitations

| # | Limitation | Evidence | Consequence / where handled |
|---|---|---|---|
| L1 | **No Auto mode**: Heatwise cannot resume Tado's own schedule via HomeKit. Control returns to Tado only through timer expiry, the Tado app, or the cloud API. | Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21; [HA community: no hvac_mode auto](https://community.home-assistant.io/t/tado-via-homekit-controller-no-hvac-mode-auto/252623), secondary, accessed 2026-11-21) | "Resume schedule" always means the integration's schedule ([09 – Override semantics](09-control-logic.md#override-semantics)). The lease is the only HomeKit-only failsafe ([09 – Lease pattern](09-control-logic.md#lease-pattern)). After uninstalling, zones stay manual until the timer ends or Resume in the Tado app. |
| L2 | **Setpoint on an Off Tado room is reverted** ([below](#tado-off-state-revert)). | Verified, Medium ([HA #160136](https://github.com/home-assistant/core/issues/160136), secondary, accessed 2026-11-21) | Fallback schedule without Off blocks ([settings item 2](#tado-app-settings)). Explicit Heat when leaving Off ([09 – Write rules](09-control-logic.md#write-rules)). |
| L3 | **No hot water.** | Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21) | Stays in the Tado app ([03 §18](03-tado-app-analysis.md#18-hot-water)). |
| L4 | **No external sensors**: `CurrentTemperature` is read-only, so a reading cannot be fed to the valve ([DC-8](design-constraints.md#dc-8)). | Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) | Use the Tado offset ([item 6](#tado-app-settings)). [ADR-014](adr/ADR-014-no-external-temperature-sensors.md). External sensors driving valves are out of scope ([DC-4](design-constraints.md#dc-4)). |
| L5 | **Boiler stays with Tado.** HomeKit exposes no boiler or receiver service. Tado fires the boiler when any room calls for heat. | Verified ([HA #37093](https://github.com/home-assistant/core/issues/37093), accessed 2026-11-21; [Tado: central thermostat](https://support.tado.com/en/articles/3481994-how-does-tado-control-radiator-heating-systems-with-a-central-thermostat), accessed 2026-11-21; [Tado: receiver](https://support.tado.com/en/articles/3403673-in-which-cases-do-i-need-a-wireless-receiver-or-an-extension-kit), accessed 2026-11-21) | HA never switches the boiler ([ADR-011](adr/ADR-011-tado-via-homekit-controller.md)). The bridge must stay powered. |
| L6 | **No battery, valve position, heating power, open-window or schedule data.** | Verified ([Not exposed](#not-exposed)) | No battery feature ([03 §16](03-tado-app-analysis.md#16-care--protect)). Window detection uses contact sensors ([09 – Window handling](09-control-logic.md#window-handling)). The history heating band uses `hvac_action`. |
| L7 | **One climate entity per device.** | Verified ([Multi-device rooms](#multi-device-rooms)) | Rooms hold several zones. |
| L8 | **Single controller.** No Apple Home in parallel. | Verified ([Single-controller constraint](#single-controller-constraint)) | Household guidance. |
| L9 | **Tado always shows rooms as "Manual"** while Heatwise is running, because every write is Manual Control. | Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21) | Household guidance ([item 10](#tado-app-settings)). |
| L10 | **Coarse, slow sensors**: humidity in roughly 5 % steps; temperature on changes of at least 0.5 °C or every 20 min. | Verified ([Update mechanism](#update-mechanism-and-latency)) | Limits preheat learning resolution ([09 – Preheat](09-control-logic.md#preheat)). Rules out humidity-based window detection. |
| L11 | **Unreliable links**: availability flapping and transient bogus values. | Verified, Medium ([Reliability](#reliability-transient-bogus-values)) | Plausibility filtering ([09 – External-change detection](09-control-logic.md#external-change-detection)). |
| L12 | **Lease renewal is not observable in HA**: same-value writes produce no state change. | Verified ([Mode and write semantics](#mode-and-write-semantics)) | Renewal must be verified on hardware ([HV-03](#hv-03-same-value-re-send-renews-the-timer)). |
| L13 | **Tado-originated changes look external**: timer expiry after a missed renewal, Offline Smart Schedule takeover, offline changes discarded on reconnect, Tado open-window shut-off, Tado-app Quick Actions. | Verified (mechanisms) ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21; [Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21; [Tado: Open Window Detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), accessed 2026-11-21) | Re-asserted by [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes) **only** when the change can be attributed to Tado through the recorded fallback schedule (value equals the fallback target, plus a Tado-specific timing condition); otherwise handled as a manual change under the room policy. Needs the fallback schedule entered in Heatwise ([item 2](#tado-app-settings)). Tado's open-window shut-off is not covered by any TF rule: until Tado detection is switched off for P3 window handling, it is handled as an external change ([item 3](#tado-app-settings), [OQ-050](open-questions.md#oq-050)). See the decision below. |

> **Flag ([OQ-002](open-questions.md#oq-002): Lease renewal unverified on hardware):** [DC-9](design-constraints.md#dc-9) assumes that (a) Tado applies the per-room Timer to HomeKit writes and (b) re-sending the current target renews it. Tado's guidance supports (a) only indirectly ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). No source confirms (b), and HA cannot observe it (L12). Recommendation: keep the decision. The tests run during MVP development on a prototype integration, not before implementation starts, and Heatwise is built against the default `renew_same` (decided 2026-11-22). [HV-02](#hv-02-timer-applied-to-homekit-writes) and [HV-03](#hv-03-same-value-re-send-renews-the-timer) (and HV-04 if HV-03 fails) are a release gate: the tests behind the selected lease mode must pass, and their results be logged, before the first release that relies on the lease. Select the lease mode from the results ([09 – Lease modes](09-control-logic.md#lease-modes)): `renew_same` if both pass, `renew_nudge` (setpoint nudge and restore) if (b) fails but [HV-04](#hv-04-different-value-write-renews-the-timer) passes, and `aligned` (the [DC-9](design-constraints.md#dc-9) fallback of aligning Tado block boundaries) if (a) fails or HV-04 fails too. `renew_nudge` is an accepted lease mode, and `disabled` is never used on Tado zones; the question stays open until the hardware tests have run.

> **Decided ([OQ-010](open-questions.md#oq-010), 2026-11-21):** Heatwise re-asserts a Tado-originated change only when it can reliably be attributed to Tado: every rule (TF-1 lease lapse after a failed or skipped renewal, TF-2 Tado block boundary, TF-3 burst) requires the new value to equal the **recorded Tado fallback schedule** target within tolerance **and** a Tado-specific timing condition ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes)). Without a recorded fallback schedule ([item 2](#tado-app-settings)) nothing is re-asserted and every such change is a manual change under the room policy; when attribution is uncertain the change is treated as manual. Residual risk: a person who dials exactly the fallback value at a Tado boundary is re-asserted.

### Tado Off-state revert

- If the Tado room is **Off** in Tado (Tado-app Turn OFF, or an Off block in the fallback schedule), a HomeKit target-temperature write does not switch heating on. Tado briefly takes the setpoint, then sets the mode back to Off, about 7 s later in one log.
- Some users report that HA never sees the revert and keeps showing `heat`. The same happens from Apple Home.
- Tado support called this expected, and the issue was closed as not planned.
- Reported workarounds: send Heat together with every setpoint, and avoid Off blocks in the Tado schedule (use a low heating temperature; Heatwise uses its frost protection temperature, [item 2](#tado-app-settings)).
- Verified, Medium ([HA #160136](https://github.com/home-assistant/core/issues/160136), secondary incl. debug log and quoted Tado support reply, accessed 2026-11-21).

> **Flag ([OQ-009](open-questions.md#oq-009): Tado Off-state revert):** this adds constraints to [DC-8](design-constraints.md#dc-8) (window detection sets a zone Off; Tado keeps a fallback schedule) and to [DC-9](design-constraints.md#dc-9) lease renewals. A zone left Off by Tado silently ignores setpoints, and the 7 s revert falls outside the 5 s context window, so it arrives as a user-less change. Recommendation: keep the decisions. (1) The fallback schedule must use heating blocks at the frost protection temperature (`general.frost_protection_temp`, default 10 °C) instead of Off ([item 2](#tado-app-settings)). (2) Adopted in [09 – Write sequence](09-control-logic.md#write-sequence): on Tado zones every numeric write, including lease renewals, sends an explicit `set_hvac_mode: heat` before the setpoint, then checks the reported state after `detection.verify_delay_s` (default 15 s) and retries once. (3) Verify with [HV-07](#hv-07-off-heat-and-the-off-state-revert), which runs during MVP development; Heatwise is built against the default Off via `hvac_mode: off`. The heat-first, then setpoint, then verify sequence was kept and the fallback accepted (2026-11-22): if HV-07 shows that HomeKit Off is unreliable, Off becomes a frost setpoint (`general.off_strategy = frost_setpoint`) at the configurable frost protection temperature, default 10 °C. Tado's own 5 °C floor under a HomeKit Off is unchanged. The question stays open until HV-07 has run.

### Offline behaviour summary

The full table with mitigations is owned by [10 – Failure modes](10-resilience-and-backup.md#failure-modes). Hardware behaviour only:

| Scenario | Tado behaviour | Status |
|---|---|---|
| **HA down, internet up** | Each zone keeps the last HomeKit setpoint as Manual Control until the Timer ends, then follows the Tado fallback schedule. | Follows from [Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active) (accessed 2026-11-21); Unverified end to end ([HV-12](#hv-12-ha-down-tado-fallback)) |
| **Internet down, HA up** | Devices switch to the Offline Smart Schedule (if active, Measuring Device only) when they go offline, including those in Timer Manual Control. Manual changes made offline are lost on reconnect. Whether HomeKit writes from HA still apply, and whether the offline schedule overrides them, is unknown. HomeKit local control without internet is reported to work. | Verified ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21); HomeKit part Unverified ([Bas on Tech](https://basontech.com/blog/tado-smart-thermostat-in-home-assistant-without-internet-or-cloud-app/), secondary, accessed 2026-11-21) ([HV-13](#hv-13-internet-down-ha-up)) |
| **Internet and HA down** | As above, without HA writes. The Tado app does not work, and rooms show offline. | Verified ([Tado: internet lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21) |
| **Bridge unpowered** | No HomeKit (entities `unavailable` after 3 failed polls). Receiver boiler control is manual only. Dials still work. | Verified ([Tado: internet lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21; [HA connection.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/connection.py), accessed 2026-11-21) |
| **Any** | Physical valve dials always work. | Verified ([Tado: internet lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21) |

> **Flag ([OQ-015](open-questions.md#oq-015): Internet down, HA up):** [DC-10](design-constraints.md#dc-10) covers only "HA offline". With the Timer setting, an internet outage may hand rooms to the Offline Smart Schedule while HA keeps writing, and changes made during the outage are discarded on reconnect ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21). Whether the Offline Smart Schedule is active on a given installation is also uncertain. Recommendation: [10 – Failure modes](10-resilience-and-backup.md#failure-modes) (FM-04) records the case with behaviour "uncertain until HV-13". HA cannot see the bridge's internet status, so [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes) uses burst detection as a best-effort proxy for "internet returned" and handles those changes like reconciliation. Ask Tado support to confirm the Offline Smart Schedule ([item 9](#tado-app-settings)). This best-effort approach was decided on 2026-11-22 (keep renewals, rely on fallback-value matching and burst handling, no extra internet-loss signal); the question stays open until HV-13 has run.

### Cloud-only features

These need the Tado app or the Tado cloud API. Heatwise cannot reach them via HomeKit:

- resuming Tado's schedule;
- editing the fallback schedule (by hand, or through the opt-in mirror, [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md));
- manual-control duration, temperature offset, measuring device and child lock;
- Tado open-window detection, geofencing and Early Start settings;
- hot water;
- battery status;
- Energy IQ and Tado history;
- user management;
- firmware updates.

The cloud REST API allows **100 requests/day** without Auto-Assist and **20,000/day** with it. Verified ([Tado: REST API limitation](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), accessed 2026-11-21). The limits were announced on 2025-08-27 with a six-month ramp-down; some free accounts still observed 1,000/day on 2026-10-30 (secondary, [HA #151223](https://github.com/home-assistant/core/issues/151223), accessed 2026-11-21). Which calls count (for example token refreshes) is Unverified. Design for 100/day. This constrains the optional mirror ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)) and any cloud-based verification during testing.

## Future hardware

The core must stay **hardware-agnostic** ([DC-8](design-constraints.md#dc-8), [ADR-011](adr/ADR-011-tado-via-homekit-controller.md)): it depends only on standard HA `climate` entities plus optional sensors.

### Hardware-agnostic requirements

1. The core **must** use only standard `climate` behaviour: `hvac_mode` (`off`, `heat`), target `temperature`, `current_temperature`, and `hvac_action` if present. It **must not** use HomeKit-specific entities (identify buttons, display-unit selects) or attributes.
2. The core **must** read `min_temp` / `max_temp` from each entity and **must not** assume 5–25 °C. It **must not** require `target_temp_step`, which Tado via HomeKit omits ([Entities per Tado device](#entities-per-tado-device)).
3. The core **must** work without `hvac_action`, humidity or battery data.
4. Tado-specific behaviours in this document **must** be applied per zone or per hardware profile, never assumed for every climate entity. These are lease renewal, explicit Heat when leaving Off, reconnect-glitch filtering, and the fallback-schedule mirror. How they are configured is defined in [09 – Control logic](09-control-logic.md#write-rules) and [04 – Store schema](04-ha-integration.md#store-schema).
5. For non-Tado valves, the failsafe when HA is down depends on the device and must be assessed per brand. Device-side schedule syncing for non-Tado valves is out of scope ([DC-4](design-constraints.md#dc-4)).

### Tado X via Matter

| Topic | Tado X via Matter | Status |
|---|---|---|
| Transport | Thread. Bridge X acts as a Thread border router. HA needs a border router on its LAN (HA OTBR, Apple or Google), and Docker/VLAN setups are unsupported. | Verified, Medium ([matter-smarthome.de interview](https://matter-smarthome.de/en/interview-en/interview-with-tado-on-the-matter-standard-and-thread/), accessed 2026-11-21; [HA docs: Matter](https://www.home-assistant.io/integrations/matter/), accessed 2026-11-21; [HA #131374](https://github.com/home-assistant/core/issues/131374), accessed 2026-11-21) |
| Multi-admin | **Supported**: Tado app, Apple Home and HA at the same time, last command wins. Extra pairing codes come from Settings > Rooms & Devices > Matter Connections. | Verified ([Tado X: Matter](https://help.tado.com/en/articles/10264759-how-can-i-set-up-my-tado-x-devices-in-a-matter-app), accessed 2026-11-21) |
| HA support | Generic Matter `climate` platform, no Tado-specific code. The HA cloud `tado` integration does not support Tado X. | Verified ([HA matter/climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/matter/climate.py), accessed 2026-11-21; [HA docs: Tado](https://www.home-assistant.io/integrations/tado/), accessed 2026-11-21) |
| Entities | Climate with `off`/`heat`, setpoint, current temperature, humidity sensor, Identify. On recent firmware also a "battery replacement needed" binary sensor. No battery level, no Matter OTA. | Verified, Medium (code plus secondary device reports: [HA matter/climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/matter/climate.py), [HA community: Tado X via Matter](https://community.home-assistant.io/t/using-tado-smart-thermostat-x-through-matter/736576), accessed 2026-11-21) |
| Schedule resume | None via Matter. After an Off via Matter, users tap Resume in the Tado app. | Verified, Medium ([HA community: Tado X via Matter](https://community.home-assistant.io/t/using-tado-smart-thermostat-x-through-matter/736576), secondary, accessed 2026-11-21) |
| Manual-control timer for Matter commands | Same three options exist on Tado X. Whether the Timer applies to Matter commands is unknown. | Options Verified ([Tado X: manual change](https://help.tado.com/en/articles/9230283-can-i-adjust-my-heating-manually-on-my-tado-x-devices-how-long-does-a-manual-change-stay-active), accessed 2026-11-21); Matter part Unverified |
| Reliability | Devices going unavailable in HA while fine elsewhere, commissioning difficulty, battery-drain reports. | Verified, Medium (secondary: [HA community: Tado X via Matter](https://community.home-assistant.io/t/using-tado-smart-thermostat-x-through-matter/736576), accessed 2026-11-21) |

- **Conclusion:** a Tado X Matter entity has the same Off/Heat + setpoint shape as V3+ via HomeKit, so the hardware-agnostic decision holds. Before Tado X is supported, re-run the relevant [Hardware validation tests](#hardware-validation-tests) over Matter, at least HV-01, HV-02, HV-03, HV-07 and HV-10 ([HV-18](#hv-18-tado-x-over-matter-future)).

> **Decided ([OQ-048](open-questions.md#oq-048), 2026-11-22):** Tado X is not targeted; Heatwise targets Tado V3+ only. Tado X remains a future option, and [HV-18](#hv-18-tado-x-over-matter-future) must pass before any future Tado X support.

### Other brands

Any device whose HA integration provides a `climate` entity with `off`/`heat` and a target temperature can be a zone, under the requirements above. Hardware-specific quirks for such devices should be documented in a new section of this document, using the same structure (exposed capabilities, settings, limitations, validation tests).

## Hardware validation tests

These tests run on real hardware **during MVP development**, on a prototype integration, not before implementation starts (decided 2026-11-22; [OQ-002](open-questions.md#oq-002), [OQ-019](open-questions.md#oq-019), [OQ-040](open-questions.md#oq-040)). Heatwise is built against the documented defaults (`lease.mode = renew_same`, Off via `hvac_mode: off`, 0.5 °C step). Each test **must** pass, and its result be recorded in the [results log](#results-log), before the first release that relies on the behaviour it covers. Any failure must be raised in `docs/open-questions.md`, and the defaults are then changed per the test's "If it fails" action. The **Gate** says which release each test must pass before:

- *Before lease*: before the first release that relies on the lease pattern for the failsafe, that is the MVP release on Tado.
- *Before P3*: before the release that ships window handling and preheat.
- *Required*: the related Tado feature is widely used, so the test is a required commissioning test before the MVP release: [HV-08](#hv-08-multi-device-room-sync) (multi-device rooms, [OQ-017](open-questions.md#oq-017)), [HV-14](#hv-14-child-lock-and-homekit-writes) (Child Lock) and [HV-16](#hv-16-temperature-offset-and-homekit-reading) (temperature offset) ([OQ-050](open-questions.md#oq-050)).
- *While Tado detection is on*: [HV-17](#hv-17-tado-open-window-interplay), run during MVP development because Tado open-window detection may stay on until P3 ([item 3](#tado-app-settings)). It is not a release blocker: until it shows that a Tado shut-off can be recognised reliably, the shut-off is handled as an external change.

> **Flag ([OQ-050](open-questions.md#oq-050): Optional Tado settings under HomeKit control (Child Lock, offset, Tado window detection)):** how Child Lock, the temperature offset and Tado's open-window detection interact with HomeKit writes and readings is untested. All three are widely used, so HV-14 and HV-16 are required commissioning tests (2026-11-22). Tado open-window detection may stay on until Heatwise's window handling (P3) ships, and is then switched off ([item 3](#tado-app-settings)); until then a Tado window shut-off is handled as an external change under the room policy unless HV-17 shows it can be recognised reliably, and the TF rules are not extended to cover it ([OQ-010](open-questions.md#oq-010)). The question stays open until the tests have run.

**Tools.**

- The Tado app's room screen shows Manual Control and its countdown.
- HA *Developer tools > States* and the logbook show state, `last_changed` and the context (`id`, `user_id`, `parent_id`).
- Debug logging for `homekit_controller` / `aiohomekit` confirms that a write was actually sent.
- *Optional*, during testing only: the HA cloud `tado` integration's overlay binary sensor exposes a `termination` attribute that shows which termination Tado applied. Verified ([HA tado integration source](https://github.com/home-assistant/core/tree/dev/homeassistant/components/tado), accessed 2026-11-21). It uses the REST quota (100/day without Auto-Assist), so keep polling minimal and remove it afterwards. Heatwise must never depend on it.

**Test-room setup** (unless a test says otherwise): one room with a single valve, Tado app settings items 1–5 applied, and the test room's Timer set to **15 min** to shorten tests. During HV-02 to HV-06, exclude the test room from Heatwise (disable the room) or set `lease.mode = disabled`, and issue writes manually from *Developer tools > Actions*, so Heatwise's own renewals and re-asserts do not contaminate the results. Set the Timer back to 2 h and re-enable the room afterwards.

The decision tree below selects the lease mode from the results. The prototype and the MVP build use the default `renew_same` from the start; the mode changes only if HV-02 or HV-03 fails, and the selected mode's tests must have passed before the first release that relies on the lease.

```mermaid
flowchart TD
    A["HV-01 inventory"] --> B["HV-02 Timer applied<br/>to HomeKit writes?"]
    B -- yes --> C["HV-03 same-value<br/>re-send renews?"]
    B -- no --> F1["Lease not possible as designed:<br/>lease.mode = aligned (align Tado block boundaries,<br/>fallback schedule entered in Heatwise) + raise OQ"]
    C -- yes --> OK["Lease pattern as designed<br/>lease.mode = renew_same (the build default)"]
    C -- no --> D["HV-04 different-value<br/>write renews?"]
    D -- yes --> N["lease.mode = renew_nudge<br/>(nudge-and-restore)"]
    D -- no --> F1
    OK --> E["HV-05, HV-06, HV-07, HV-12"]
    N --> E
```

### HV-01 Entity inventory

- **Gate:** before lease.
- **Procedure:** after pairing, list every entity of each Tado device.
- **Expected:**
  - one `climate` entity per Tado device, with `hvac_modes = [off, heat]`, `min_temp` 5, `max_temp` 25 and no `target_temp_step`;
  - current temperature and humidity sensors;
  - no battery, valve or window entities;
  - all as in [Exposed capabilities](#exposed-capabilities).
- **If it fails:** update [Exposed capabilities](#exposed-capabilities) and tell [04 – New-device detection](04-ha-integration.md#new-device-detection) about any extra or missing entities.

### HV-02 Timer applied to HomeKit writes

- **Gate:** before lease.
- **Procedure:**
  1. From HA, set a target that differs from the Tado schedule.
  2. In the Tado app, read the room's state and countdown.
  3. Repeat once with the room's Timer at 2 h.
- **Expected:** the room shows Manual Control with a countdown equal to the configured Timer (15 min, then 2 h).
- **If it fails:**
  - If the termination is indefinite or something else, the lease cannot provide the failsafe as designed. Apply the [DC-9](design-constraints.md#dc-9) fallback (`lease.mode = aligned`: identical Tado block boundaries, the fallback schedule entered in Heatwise per [item 2](#tado-app-settings), and the room set to *Until next automatic change*) per [09 – Lease modes](09-control-logic.md#lease-modes), and raise an open question.
  - If the countdown matches some other duration, run [HV-05](#hv-05-tado-app-per-change-duration-inheritance).

### HV-03 Same-value re-send renews the timer

- **Gate:** before lease.
- **Procedure:**
  1. After HV-02, wait 10 min (15-min Timer).
  2. Re-send the **same** target from HA. Confirm in the debug log that the write was sent; HA state will not change ([L12](#limitations)).
  3. Read the countdown.
- **Expected:** the countdown restarts at 15 min.
- **If it fails:** run [HV-04](#hv-04-different-value-write-renews-the-timer). [09 – Lease pattern](09-control-logic.md#lease-pattern) must then use the alternative renewal or the [DC-9](design-constraints.md#dc-9) fallback.

### HV-04 Different-value write renews the timer

- **Gate:** before lease, only if HV-03 fails.
- **Procedure:**
  1. With a Manual Control countdown running, write target + 0.1 °C, then the original target a few seconds later.
  2. Read the countdown. Watch for side effects: a visible change on the valve display, or extra entries in the Tado app log.
- **Expected:** the countdown restarts, and there is no lasting change.
- **If it fails:** the lease cannot be renewed via HomeKit. Use the [DC-9](design-constraints.md#dc-9) fallback (`lease.mode = aligned`, identical block boundaries) per [09 – Lease modes](09-control-logic.md#lease-modes), and raise an open question.

### HV-05 Tado-app per-change duration inheritance

- **Gate:** before lease.
- **Procedure:**
  1. In the Tado app, make a change in the test room with a per-change duration of 1 h (pencil icon), then cancel it.
  2. Repeat HV-02 from HA.
- **Expected:** the HomeKit write still gets the room's configured Timer.
- **If it fails** (it inherits 1 h, as reported in [tado_ce discussion #219](https://github.com/hiall-fyi/tado_ce/discussions/219?sort=new), secondary, accessed 2026-11-21):
  - Strengthen the household rule ([item 10](#tado-app-settings)).
  - Note the risk in [10 – Failure modes](10-resilience-and-backup.md#failure-modes).
  - Raise an open question on detecting a changed termination.

### HV-06 Timer expiry hands control back to Tado

- **Gate:** before lease.
- **Procedure:**
  1. Write a target from HA and send no renewal.
  2. Let the 15-min Timer expire.
  3. Record when HA receives the new target, and the context of that state.
- **Expected:**
  - Tado returns to its fallback schedule value.
  - HA receives the change within 60 s (event or poll), with a user-less context.
- **If it fails:** if HA does not see the change, [09 – Reconciliation](09-control-logic.md#reconciliation) and [09 – External-change detection](09-control-logic.md#external-change-detection) cannot rely on events for Tado-side changes. Record the latency for [09 – Lease pattern](09-control-logic.md#lease-pattern).

### HV-07 Off, Heat and the Off-state revert

- **Gate:** before lease (and before P3 for window handling).
- **Procedure:** run each case and record what the Tado app shows and what HA reports after 15 s and after 60 s.
  - (a) HomeKit Off: what does the Tado app show (frost protection?), and what termination?
  - (b) From (a), `set_hvac_mode: heat` then `set_temperature`.
  - (c) Tado-side Off (Tado-app Turn OFF, or an Off block in the fallback schedule), then `set_temperature` only.
  - (d) As (c), but with `set_hvac_mode: heat` before the setpoint.
  - (e) A heating block at the frost protection temperature (default 10 °C) in the fallback schedule (does the editor allow it?), then `set_temperature`.
- **Expected:**
  - (a) Manual Off at frost protection.
  - (b), (d) and (e) restore heating.
  - (c) reverts to Off after about 7 s ([Tado Off-state revert](#tado-off-state-revert)).
- **If it fails:**
  - If (b) or (d) fail, [09 – Write rules](09-control-logic.md#write-rules) and [09 – Window handling](09-control-logic.md#window-handling) cannot rely on HomeKit Off. Off, including window Off, is then written as a frost setpoint in Heat mode (`general.off_strategy = frost_setpoint`, at `general.frost_protection_temp`, default 10 °C), as accepted in [OQ-009](open-questions.md#oq-009). Record the result under OQ-009.
  - If (e) is not possible, use the nearest heating temperature the editor allows, and enter the same value in Heatwise's fallback schedule ([item 2](#tado-app-settings)).

### HV-08 Multi-device room sync

- **Gate:** required, before lease: rooms with more than one Tado device are common ([OQ-017](open-questions.md#oq-017)).
- **Procedure:** in a Tado room with two or more valves, write a target to one valve's entity only. Watch the sibling entities' targets and current temperatures.
- **Expected:** record whether the siblings follow, and which device's temperature each accessory reports.
- **If it fails** (siblings follow): [09 – External-change detection](09-control-logic.md#external-change-detection) must not treat sibling propagation as an external change, and [09 – Write rules](09-control-logic.md#write-rules) may write to only one zone per Tado room ([Multi-device rooms](#multi-device-rooms)).

### HV-09 Setpoint resolution

- **Gate:** before lease.
- **Procedure:** write 21.3 °C and 21.25 °C. Read back the HA state after the next poll, and check the value in the Tado app and on the device display.
- **Expected:** record whether the value is kept or rounded, and to what step.
- **If it fails** (rounded): the echo-match tolerance in [09 – External-change detection](09-control-logic.md#external-change-detection) and the UI step in [05 – Interaction rules](05-web-ui.md#interaction-rules) must use the device step.

### HV-10 Echo, latency and context

- **Gate:** before lease.
- **Procedure:** for each case, record the delay and the context (`id`, `user_id`, `parent_id`) of each resulting HA state, plus any intermediate values:
  - an HA write;
  - a dial turn of several steps (one turn, and one finished within 5 s of an HA write);
  - a Tado-app setpoint change;
  - a Tado-app Turn OFF.
- **Expected:**
  - HA writes carry the integration's context immediately.
  - Device changes carry a user-less context, except within 5 s of a write ([Context behaviour](#context-behaviour)).
  - Dial turns may produce intermediate values.
- **If it fails:** use the results to set the echo window and the ~10 s debounce in [09 – External-change detection](09-control-logic.md#external-change-detection). If Tado-app changes never reach HA, record that as a limitation.

### HV-11 Reconnect bogus values

- **Gate:** before lease.
- **Procedure:** power-cycle the bridge, and separately block its LAN traffic for 5 min. Record all states during and after the `unavailable` → available transition.
- **Expected:** record whether 100 °C, 100 %, `cooling` or wrong modes appear, and for how long.
- **If it fails** (bogus values appear): confirms the [Reconnect glitch values](#reliability-transient-bogus-values) flag. Pass the observed values and durations to [09 – External-change detection](09-control-logic.md#external-change-detection) and [10 – Failure modes](10-resilience-and-backup.md#failure-modes).

### HV-12 HA down, Tado fallback

- **Gate:** before lease.
- **Procedure:**
  1. With the room under a Heatwise target, stop HA for longer than the Timer.
  2. Watch the Tado app.
  3. Restart HA and watch the first writes.
- **Expected:**
  - Within the Timer, the room returns to the Tado fallback schedule.
  - On restart, Heatwise compares the zone's state with the schedule before writing ([09 – Reconciliation](09-control-logic.md#reconciliation)).
- **If it fails:** if the room stays on HA's last target, the failsafe does not work. Escalate to an open question and add a failure-mode row in [10](10-resilience-and-backup.md#failure-modes).

### HV-13 Internet down, HA up

- **Gate:** before lease (informs [10 – Failure modes](10-resilience-and-backup.md#failure-modes)).
- **Procedure:**
  1. Block the bridge's WAN at the router for at least 2.5 h (longer than the 2 h Timer) while HA keeps running with its normal lease.
  2. Record whether HomeKit writes apply, whether the Offline Smart Schedule takes over (on going offline or at Timer expiry), whether `hvac_action` and the boiler still respond to demand, and what happens to setpoints on reconnect.
- **Expected:** uncertain. Record the observations.
- **If it fails:**
  - If HomeKit writes stop applying or are overridden, [10 – Failure modes](10-resilience-and-backup.md#failure-modes) must state that Heatwise loses control during internet outages.
  - If setpoints jump on reconnect, [09 – Reconciliation](09-control-logic.md#reconciliation) must run after reconnect.

### HV-14 Child Lock and HomeKit writes

- **Gate:** required: Child Lock is widely used ([item 8](#tado-app-settings), [OQ-050](open-questions.md#oq-050)). Must pass before the first release in which Heatwise controls a room with Child Lock on.
- **Procedure:** enable Child Lock on the test valve, write a target from HA, then try the dial.
- **Expected:** the dial is ignored, and record whether the HomeKit write applies.
- **If it fails** (HomeKit is blocked): Child Lock must not be used with Heatwise in that room. There is no software alternative: Heatwise never reverts device changes ([OQ-026](open-questions.md#oq-026)).

### HV-15 `hvac_action` semantics

- **Gate:** before P3 (preheat learning).
- **Procedure:**
  1. Raise one room's target above its temperature while the others are satisfied.
  2. Compare `hvac_action` with valve movement and boiler firing.
  3. Repeat with every room satisfied.
- **Expected:** record whether `heatwise` means valve open, room demand or boiler call.
- **If it fails:** if `heatwise` does not track demand, [09 – Preheat](09-control-logic.md#preheat) must learn from temperature only, and history heating bands must be labelled accordingly ([05 – Screens](05-web-ui.md#screens)).

### HV-16 Temperature offset and HomeKit reading

- **Gate:** required: the temperature offset is widely used ([item 6](#tado-app-settings), [OQ-050](open-questions.md#oq-050)). Must have run, with the result logged, before the MVP release.
- **Procedure:** change the room's Temperature Offset by +1 °C in the Tado app. Compare HA's `current_temperature` before and after the next report.
- **Expected:** record whether the reading shifts by the offset.
- **If it fails** (no shift): the offset affects only Tado's control. Document that HA shows the uncorrected value.

<a id="hv-17-tado-open-window-interplay-optional"></a>
### HV-17 Tado open-window interplay

- **Gate:** while Tado detection is on: run during MVP development, because Tado open-window detection may stay on until P3 ([item 3](#tado-app-settings), [OQ-050](open-questions.md#oq-050)). Not a release blocker.
- **Procedure:** trigger a Tado shut-off, then write a target from HA.
- **Expected:** record whether the HomeKit write cancels the shut-off, and how HA sees the shut-off (values, mode, context, timing).
- **If it fails** (the shut-off cannot be told apart reliably from a person's change): a Tado shut-off stays an external change under the room policy until P3, and [item 3](#tado-app-settings) applies when P3 window handling is enabled. If it can be recognised reliably, any different handling is decided under OQ-050; the TF rules are not extended without that decision.

### HV-18 Tado X over Matter (future)

- **Gate:** before Tado X support.
- **Procedure:** repeat HV-01, HV-02, HV-03, HV-07 and HV-10 against Tado X entities from the Matter integration.
- **Expected:** the same shape as V3+, with the Timer applied to Matter commands.
- **If it fails:** document Tado X quirks under [Future hardware](#future-hardware), and adjust the per-hardware behaviour in [09](09-control-logic.md#write-rules).

### Results log

Record one row per test run. Failing results must also appear in `docs/open-questions.md`.

| Test | Date | Firmware (bridge / device) | HA version | Result (pass / fail / observation) | Notes |
|---|---|---|---|---|---|
| HV-01 | | | | | |
| HV-02 | | | | | |
| HV-03 | | | | | |
| … | | | | | |
