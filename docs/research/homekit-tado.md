# Research: HomeKit Controller and Tado hardware

**Track:** HomeKit Controller & Tado hardware ([A-1](../design-constraints.md#a-1), [A-2](../design-constraints.md#a-2), [A-6](../design-constraints.md#a-6) and the [DC-8](../design-constraints.md#dc-8) hardware assumptions)
**Access date for all sources:** 2026-11-21
**Status legend:** Verified / Contradicted / Unverified, with confidence High / Medium / Low. Community posts (HA forum, GitHub issue comments by users, Reddit/Tado community) are **secondary evidence** and are labelled as such.

> **Numbering.** "Item N" headings below follow the assumption list in the design constraints: Item N checks assumption A-N ([A-1](../design-constraints.md#a-1), [A-2](../design-constraints.md#a-2), [A-6](../design-constraints.md#a-6)).

## Summary

Home Assistant's HomeKit Controller (`homekit_controller`, shown in the UI as "HomeKit Device", `iot_class: local_push`) pairs with the Tado Internet Bridge. The bridge shows up as a HomeKit bridge. Each Tado V3+ device paired to it (Smart Thermostat, Smart Radiator Thermostat) is its own HomeKit accessory with one standard `Thermostat` service. So HA creates one **climate entity per device, not per Tado room/zone**, plus a "Current Temperature" sensor, a "Current Humidity" sensor, an Identify button and a "Temperature Display Units" select per device [1][5][16].

The Tado thermostat service offers only **Off and Heat**. `TargetHeatingCoolingState` has `maxValue: 1`, so there is no Auto, and **HA cannot tell Tado to resume its own smart schedule through HomeKit** [1][16][21]. The service also exposes:

- `hvac_action` (idle/heating)
- current temperature (0.1 °C resolution)
- target temperature (5–25 °C, `minStep` 0.1)
- current humidity, which only changes in roughly 5 % steps [16][17][29]

It exposes **no battery, valve position, heating power, open-window or schedule data** [16][18][23].

Updates arrive as HAP events, with a 60 s poll as a backstop [3][9]. A `climate.set_temperature` call updates HA state optimistically and synchronously. The resulting state therefore carries the **caller's context**. Device-originated changes carry a fresh, user-less context, **except within 5 s of any service call on that entity**, when they inherit that call's context [2][9][11][12][13].

Tado says every HomeKit change switches the room to Manual Control [25][28]. Its help centre lists Smart Home integrations under the same per-room "Manual Control on the tado° device" duration setting as physical dial changes [28]. That supports the lease pattern but still needs a hardware test.

Two important caveats come from a 2026 HA issue:

- When the Tado room is Off (for example an Off block in Tado's schedule), a HomeKit setpoint write does not switch it on. Tado reverts it to Off, and Tado support says this is intended [16].
- After HomeKit reconnects, entities can briefly show 100 °C / 100 % and wrong modes [19][22][24].

Hot water is **not** exposed via HomeKit [18][25]. Tado X supports Matter over Thread with multi-admin, and the generic HA Matter integration gives a basic climate entity (Heat/Off, setpoint, temperature, humidity, and on recent firmware a battery-low binary sensor). Matter has no schedule resume either, and users report reliability problems [35][36][37].

## Item 1 – What HomeKit Controller exposes for Tado V3+ via the Internet Bridge

### 1.1 Accessory topology: per device, not per zone

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| The Internet Bridge is a HomeKit bridge. It is accessory `aid 1` (model `IB01`) with an Accessory Information service and a vendor write-only service. | Verified | High | Diagnostics dump attached to HA issue #160136 [16] |
| Each Tado device is a separate bridged accessory (for example `aid 2`, "tado Smart Thermostat RU…", model `ST01`, firmware `215.2`) with one standard `Thermostat` service (`0000004A`). | Verified | High | [16] |
| Every device paired to the bridge appears in HomeKit automatically, including devices added later. | Verified | High | Tado setup article [26] |
| Smart Radiator Thermostats (VA…) also appear one accessory per valve, with the same thermostat characteristic layout. | Verified (secondary) | Medium | A user's poll dump shows 11 thermostat accessories with identical iid layout (12–17), giving 11 climate entities [17]. A 2025 HA guide says each valve is its own climate entity named by serial [23]. A 2022 user says the same [24]. |
| HomeKit exposes no Tado room/zone object. When a room has several devices, each is its own climate entity. Tado's support says a manual change switches **all devices in that room** to Manual Control [28]. Whether a HomeKit write to one valve changes the target reported by the other valves in the room is not confirmed. | Unverified | Low | One user's poll shows three accessories with identical current/target values (20.4/20.5) [17]. That is suggestive but not conclusive. A forum question on this went unanswered [43]. |

**Implication:** a `<project>` room may map to several Tado climate entities. The integration must write to each of them, and the lease traffic grows with them. The other implications are covered in the Conflicts section below.

### 1.2 Entity and attribute table (per Tado device)

Source for structure: HA `homekit_controller` code [1][4][5][6] and a real Tado ST01 diagnostics dump [16]. The diagnostics climate state was `hvac_modes: [off, heat]`, `min_temp: 5`, `max_temp: 25`, `current_humidity: 64`, `hvac_action: idle`, `supported_features: 385`.

| HA entity / attribute | HomeKit source (Tado value metadata) | What HA does | Status | Conf. |
|---|---|---|---|---|
| `climate.<device>` | `Thermostat` service | `HomeKitClimateEntity` [1] | Verified | High |
| `hvac_modes` | `TargetHeatingCoolingState` (iid 13, `pr/pw/ev`, min 0, max 1) | `clamp_enum_to_char` limits it to valid values, giving **`[off, heat]`**. HomeKit `AUTO` (3) would map to `heat_cool`, but Tado does not offer it. | Verified | High |
| `hvac_mode` | Same characteristic | 0 gives `off`, 1 gives `heat` | Verified | High |
| `hvac_action` | `CurrentHeatingCoolingState` (iid 12, `pr/ev`, 0–2) | 0 gives `idle`, 1 `heating`, 2 `cooling`. Forced to `idle` when the target mode is Off. | Verified (code). What "heating" means for Tado (valve open vs. boiler call) is Unverified. | High / Low |
| `current_temperature` | `CurrentTemperature` (iid 14, 0–100, step 0.1) | Passed through | Verified | High |
| `temperature` (target) | `TargetTemperature` (iid 15, `pr/pw/ev`, **min 5, max 25, minStep 0.1**) | `min_temp`/`max_temp` come from the characteristic limits in Heat mode. HA sets **no `target_temp_step`**: `HomeKitClimateEntity` does not override it, so the attribute is absent [1][14]. Values are written unrounded. | Verified | High |
| Valve accepts 0.1 °C setpoints, or rounds to 0.5 °C | — | Unknown. The Apple Home UI reportedly uses 0.5 °C steps, but that is a UI choice, not the HAP limit (secondary). | Unverified | Low |
| `current_humidity` | `CurrentRelativeHumidity` (iid 17, `pr/ev`) | Passed through | Verified | High |
| Humidity update granularity | — | Only changes of about 5 % come through HomeKit. A maintainer concluded this is a Tado firmware limitation [17]. Tado says apps update on ≥0.5 °C / >5 % changes and at least every 20 min [29]. | Verified (secondary + Tado doc) | Medium |
| `sensor.<device>_current_temperature` | Same `CurrentTemperature` char | `SimpleSensor`, created because the char is not on a TemperatureSensor service [5] | Verified | High |
| `sensor.<device>_current_humidity` | Same humidity char | `SimpleSensor` [5] | Verified | High |
| `button.<device>_identify` (diagnostic) | `Identify` (iid 7, `pw`) | Button [4][16] | Verified | High |
| `select.<device>_temperature_display_units` | `TemperatureDisplayUnits` (iid 16) | Select [4][16] | Verified | High |
| `supported_features` | — | `TARGET_TEMPERATURE` (1) + `TURN_OFF` (128) + `TURN_ON` (256) = 385. No range, no humidity target, no fan, **no presets**. | Verified | High |
| Battery level / low battery | Would need a `BatteryService` or `StatusLowBattery` char | **Not present** in the Tado accessory map, so no entity [6][16]. A 2025 guide also lists battery as unavailable via HomeKit [23]. | Verified | High |
| Valve position / heating power | No such characteristic (HA only maps Eve's vendor valve char) [4] | Not exposed | Verified | High |
| Open-window state | No characteristic | Not exposed | Verified | High |
| Firmware | Accessory Information `FirmwareRevision` | Device registry `sw_version` (for example 215.2). There is no firmware entity and no OTA. | Verified | High |
| Bridge device | `aid 1` | Separate device with an Identify button only | Verified | High |

### 1.3 HVAC mode semantics on Tado

| Question | Finding | Status | Conf. |
|---|---|---|---|
| Does "Auto" mean "return to Tado schedule"? | Tado offers no Auto over HomeKit (max value 1) [16]. A 2020 forum thread confirms only off/heat. The answer there: the schedule lives in the cloud and cannot be reached locally (secondary) [21]. | Verified: **HA cannot resume Tado's schedule via HomeKit** | High |
| Off via HomeKit | Writes `TargetHeatingCoolingState=0` [1]. Tado treats every HomeKit change as Manual Control [25]. Tado "Off" keeps the room at frost protection, 5 °C minimum [30]. The Tado X / Matter analogue shows "frost protection" in the Tado app (secondary) [37]. | Verified that Off is a manual Off. That HomeKit Off is displayed as frost protection on V3+ is Medium confidence. | Medium |
| Heat via HomeKit | Writes value 1. Turning heat on from a Tado-side Off has quirks (see 1.6). | Verified (secondary) | Medium |
| `climate.set_temperature` while HA believes the mode is `heat` | HA writes **only** `TargetTemperature`. It adds `TargetHeatingCoolingState` only when the call's `hvac_mode` differs from the mode HA currently holds [1]. | Verified | High |

### 1.4 Update mechanism and latency

| Claim | Status | Conf. | Evidence |
|---|---|---|---|
| Push: HA subscribes to HAP events for all characteristics with the `ev` permission. Events call `process_new_events`, which calls each entity's `_async_write_ha_state` callback. | Verified | High | [2][3][9] |
| Polling backstop: for IP accessories `poll_interval` is **1 minute**. All readable, non-stateless characteristics are polled through a debounced update (cooldown 10 s, batches of ≤49 chars). The entity is marked unavailable after 3 consecutive poll failures. | Verified | High | [3][4][9] |
| Only **changed** values trigger entity callbacks. `Characteristic.set_value` returns whether the value changed, so an identical confirmation event or poll writes no new state. | Verified | High | [10] |
| Typical latency: an HA → bridge write is acknowledged in about 12 ms on the LAN. One log shows a bridge-originated mode change event arriving about 7 s after a write. | Verified (single log, secondary) | Low | [16] |
| Physical dial / Tado app → HA latency | Unverified. Tado devices are battery-optimised, report temperature on thresholds or at least every 20 min [29], and humidity in 5 % steps [17]. Users report Tado-app setpoints do reach HA (secondary) [19]. One report says a Tado-side Off was not reflected in HA [16]. | Unverified | Low |
| Reliability: entities flapping between unavailable and normal; after reconnect, transient 100 °C / 100 % humidity and wrong mode (`cooling`, or "on" when off) until the next real update. Fixes reported are bridge placement, cabling, Wi-Fi/868 MHz interference and low batteries. Blocking the bridge's internet made it worse for one user. | Verified (secondary, several independent reports 2023–2025) | Medium | [19][20][22][24] |

### 1.5 HA Context of state changes

Code path:

1. **Device-originated change** (HAP event or poll). The flow is `pairing._callback_listeners`, then `HKDevice.process_new_events`, then `entity._async_write_ha_state()`, then `hass.states.async_set_internal(..., self._context, ...)` [2][3][9][11].
2. `Entity._context` is set only by `async_set_context()`, which the service helper calls when an entity service is invoked [12]. In `async_write_ha_state`, if more than `CONTEXT_RECENT_TIME_SECONDS = 5` s have passed since it was set, `_context` is cleared to `None` [11].
3. With `context=None`, `async_set_internal` creates `Context(id=ulid)`. That context has `user_id=None` and `parent_id=None` [13].
4. **`climate.set_temperature` / `set_hvac_mode` from HA.** The service helper calls `entity.async_set_context(call.context)` and then the entity method [12]. That method calls `async_put_characteristics`, which runs aiohomekit `put_characteristics`. After a successful PUT, aiohomekit **immediately calls the listeners with the written values** (an optimistic update) [9]. HA then writes state synchronously inside the service call, so the new state **carries the caller's context**.

| Assumption ([DC-9](../design-constraints.md#dc-9)) | Status | Conf. | Notes |
|---|---|---|---|
| Device-originated changes arrive with a different, user-less context | **Verified with a caveat** | High | True when more than 5 s have passed since the last service call **on that entity by anyone**. Within 5 s, a device-originated change (for example Tado reverting to Off about 7 s later, a dial turn, a rounding echo) is stamped with that service call's context. If the call was the integration's own, the change looks like an echo. |
| The state update after `climate.set_temperature` carries the caller's context | Verified | High | Optimistic write in the same call [9][12]. The bridge's later confirmation event with the same value produces no new state [10]. |
| Availability changes and reconnect glitches | Verified (code) | High | Written through the same callback, with whatever `_context` is current. Usually a fresh, user-less context. |
| Other HA users (dashboard, automations) | Verified (HA core behaviour) | High | They carry their own contexts (`user_id` set, or `parent_id` for automations). They are not user-less, but they are "external" to `<project>`. |

### 1.6 Off-room quirk (HA issue #160136, 2026)

**What happens:**

- If the Tado room is in **Off** in Tado (from the Tado app, or an Off/frost-protection block in Tado's schedule), a HomeKit target-temperature write does not switch heating on.
- Tado briefly takes the setpoint, then sets `TargetHeatingCoolingState` back to Off, about 7 s later in the log.
- Some users report that HA never sees the revert, so HA keeps showing `heat` [16].
- A user says the same happens with Apple Home directly.
- **Tado support replied that this is expected behaviour.** The issue was closed as not planned [16].

All of this is secondary evidence, but it includes a quoted Tado support reply and a debug log. Confidence: Medium.

**Workarounds reported:**

- Send `TargetHeatingCoolingState=Heat` together with every setpoint.
- Avoid Off blocks in Tado's schedule; use 5 °C instead [16].

## Item 2 – Is Tado hot water exposed via HomeKit?

| Claim | Status | Conf. | Evidence |
|---|---|---|---|
| Hot water is **not** controllable via HomeKit, and therefore not via HomeKit Controller. | Verified | High | Tado's HomeKit article lists hot-water control as not supported [25]. In 2020 the `homekit_controller` maintainer inspected a full Tado entity map that included a hot-water device and found only accessory-info and thermostat services, with no hot-water service [18]. Users confirm (secondary) [24]. |
| Tado X: Matter does not support domestic hot water either. | Verified | High | Tado Matter help [35] |
| Workaround: hot water only through the Tado cloud API (HA `tado` integration `water_heater` and `tado.set_water_heater_timer`) [41][42]. | Verified | High | Out of scope for `<project>` |

## Item 6 – Tado X and Matter

| Topic | Finding | Status | Conf. | Evidence |
|---|---|---|---|---|
| Transport | Tado X devices use Thread. Bridge X is described by Tado as a transparent Thread border router that also works with other brands' devices, and supports NAT64. | Verified (Tado staff interview) | Medium | [36] |
| Which devices | Tado says "tado° X room control devices" can be added to Matter apps one by one, without naming models [35]. Users report Smart Radiator Thermostat X, Wired/Wireless Smart Thermostat X and Wireless Temperature Sensor X working in HA via Matter (secondary). Some Wireless Temperature Sensor X variants or firmware expose only temperature/humidity sensors, not a thermostat (secondary, citing the CSA certification list). | Verified (secondary) | Medium | [35][37] |
| Matter version | Not stated by Tado. Users cite CSA certifications for Matter 1.0 and 1.1 firmware. In 2024 Tado staff discussed Matter 1.4 (schedules, border router profile) as future-facing. | Unverified | Low | [36][37] |
| Multi-admin | **Supported.** Devices can be shared to several ecosystems. The last command wins. Further codes come from the Tado app (Settings > Rooms & Devices > Matter Connections > Connect another app). Multiple fabrics may slightly reduce battery life. | Verified | High | [35] |
| Contrast with HomeKit | The V3+ bridge allows one HomeKit controller [15]. Tado X can be in the Tado app, Apple Home **and** HA at the same time [35]. | Verified | High | [15][35] |
| Border router for HA | HA's Matter integration needs a border router on HA's LAN: HA OTBR (ZBT-1/2), Apple, or Google [38]. Users share from the Tado app (Bridge X network) into HA, or commission onto their own OTBR. A "flat network" is required, and Docker or VLAN setups are unsupported [40]. | Verified | Medium | [37][38][40] |
| HA support status | There is no Tado-specific code. The generic Matter `climate` platform is used. The HA `tado` (cloud) integration explicitly does not support Tado X [41]. | Verified | High | [39][41] |
| Entities via Matter | Climate with `hvac_modes` built from the Thermostat cluster feature map: `off` plus `heat` (Matter maps `heat_cool`/`cool` only when the device supports them). Setpoint, current temperature, humidity sensor, Identify. On recent Tado firmware a binary "battery replacement needed" sensor. `hvac_action` comes from `ThermostatRunningState` if present. Users report "heating" shown while above setpoint. There are no battery levels and no Matter OTA (TRVs lack the OTA requestor cluster), but Tado firmware updates still arrive. | Verified (code) + secondary (device behaviour) | Medium | [39][37] |
| Schedule / resume | No schedule resume via Matter. After Off via Matter (shown as frost protection in the Tado app), users must tap "Resume schedule" in the Tado app (secondary, latest post 2026-11-13). Tado says the full feature set needs its app [36]. Tado X has an "Offline Smart Schedule" when used with the Tado app [35]. | Verified (secondary) | Medium | [35][36][37] |
| Known limitations | Devices going unavailable in HA while fine in the Tado app and Apple Home. Commissioning difficulties. Battery drain reports. Limited feature set. Several users moved to cloud-based custom integrations instead (secondary). | Verified (secondary) | Medium | [37][40] |
| Comparison with V3+ via HomeKit | Both: climate Off/Heat, setpoint, current temperature, humidity, no Auto, no schedule resume, no valve position. Tado X adds multi-admin and possibly a battery-low binary sensor. V3+ HomeKit is single-controller with no battery. Both treat local commands as manual overrides. Whether Tado X applies its manual-control timer to Matter commands is **Unverified**. | Mixed | Medium | [16][35][37] |

**Conclusion for [DC-8](../design-constraints.md#dc-8) "hardware-agnostic core":** a Tado X Matter climate entity is a standard HA `climate` entity with the same Off/Heat + setpoint shape. The hardware-agnostic decision holds.

## DC-8 assumption checks

The IDs A1–A18 in this table are local to this note; they are not the A-N assumptions of the design constraints.

| # | Assumption ([DC-8](../design-constraints.md#dc-8) / [DC-9](../design-constraints.md#dc-9)) | Status | Conf. | Evidence / notes |
|---|---|---|---|---|
| A1 | The Tado Internet Bridge can be paired with only **one** HomeKit controller at a time, so it must be removed from Apple Home first. | **Verified** | High | HA docs: HomeKit devices pair with a single controller and must be removed from Apple Home [15]. HA's config flow aborts with `already_paired` when the accessory advertises that it is paired [8]. Users confirm (secondary) [23][24]. |
| A2 | Pairing procedure: the HomeKit code location. | **Verified** | High | 8-digit code **printed on the side of the Internet Bridge**. It cannot be regenerated; losing it means buying a new bridge, per Tado [26]. The bridge also needs to be on the same LAN with mDNS/zeroconf working [15][24]. |
| A3 | Resetting the bridge's HomeKit pairing. | **Verified** | High | Remove it in Apple Home. Hold the reset button on the back for ≥10 s until all LEDs flash. This clears **only HomeKit data**; rooms and device pairings are kept [27]. Removing the HA config entry also unpairs the accessory if reachable; otherwise a reset is needed [8]. |
| A4 | Every setpoint sent via HomeKit is treated by Tado as a manual override. | **Verified** | High | Tado says a HomeKit change switches the room to Manual Control, and the app logs it as a manual change on the device [25]. Integrations "automatically activate Manual Control" [28]. A user running without the Tado cloud sees the valves in manual ("hand") mode (secondary) [24]. |
| A5 | Tado's "manual control default duration / timer" applies to HomeKit-originated changes (needed for the [DC-9](../design-constraints.md#dc-9) lease). | **Verified (likely), hardware test still required** | Medium | Tado's article on device manual changes lists Smart Home integrations (HomeKit) beside dial and touch changes. It then explains the per-room "Manual Control on the tado° Device" duration (Until next automatic change / Timer / Until you resume schedule), set in advance per room [28]. Community reports conflict: one says HomeKit changes follow the duration setting, another says they stay manual forever (Tado community, search snippets only; the forum is offline) [45]. The maximum timer is not stated in the current article. Older Tado text and a user guide mention up to 12 h [23][45]. Unknown: whether re-sending the **same** setpoint restarts the timer. |
| A6 | Off via HomeKit sets the Tado zone Off (frost protection). | **Verified (medium)** | Medium | HomeKit Off is a manual Off [1][25]. Tado Off means a 5 °C frost-protection floor [30]. The display as frost protection is confirmed for Tado X / Matter (secondary) [37]. |
| A7 | Heat/Auto behaviour, and whether HA can resume Tado's schedule via HomeKit. | **Contradicted (no Auto)** | High | Only Off/Heat exist [16][21]. **HA cannot resume Tado's schedule via HomeKit.** "Resume" is only possible through Tado's own timer expiry (lease), the Tado app, or the cloud API (`climate.set_hvac_mode: auto` in the HA `tado` integration resets the overlay) [42]. |
| A8 | Heat after a Tado-side Off. | **New finding** | Medium | A setpoint write alone does not lift a Tado-side Off; Tado reverts to Off, and Tado support says this is intended [16]. See Conflicts C2. |
| A9 | Boiler control stays with Tado, and HomeKit has no boiler control. | **Verified** | High | Tado turns on the boiler if any room calls for heat. The Smart Thermostat or Wireless Receiver (Extension Kit = older Wireless Receiver) is wired to the boiler [33][34]. The HomeKit accessory map has only thermostat services, with no boiler or receiver service [16][18]. |
| A10 | HomeKit cannot feed an external temperature reading to the valve. | **Verified** | High | `CurrentTemperature` is read-only (`pr/ev`) in the Tado accessory map [16]. |
| A11 | A Tado temperature offset exists as an app setting. | **Verified** | High | Settings > Rooms & Devices > room > Temperature Offset [32]. It is not exposed via HomeKit [16]. The HA cloud `tado` integration has `tado.set_climate_temperature_offset` [41]. |
| A12 | Known issue: reliability, bridge disconnects. | **Verified (secondary)** | Medium | Unavailable flapping, single devices dropping, glitch values after reconnect [19][20][22][24]. |
| A13 | Known issue: slow updates. | **Verified (partly)** | Medium | Humidity only in about 5 % steps [17]. Temperature reporting thresholds [29]. HA polls every 60 s as a backstop [9]. |
| A14 | Known issue: setpoint rounding (0.1 vs 0.5 °C). | **Unverified** | Low | The HomeKit metadata says `minStep 0.1` [16]. HA sends unrounded values and sets no step [1]. The device-side behaviour is untested. |
| A15 | Tado-app setpoint changes are seen by HA. | **Verified (secondary), with exceptions** | Medium | Tado-app setpoint changes do propagate (a user fixed glitch values by setting a temperature in the Tado app) [19]. A Tado-side Off was reported as not reflected in HA [16]. |
| A16 | Open-window detection interplay. | **Verified (docs), interplay Unverified** | Medium | Tado's detection uses sudden temperature/humidity drops. Automatic shut-off needs Auto-Assist; without it you get a notification only. Default 15 min, per room. A manual change (dial/app) cancels it and blocks detection for 15 min [31]. Whether a HomeKit write cancels it is not documented. The open-window state is not visible via HomeKit [16]. This supports [DC-8](../design-constraints.md#dc-8) "disable Tado's own detection". |
| A17 | The HA official cloud `tado` integration. | **Verified** | High | One climate per **zone**. Modes off/heat/auto, where **auto resets the overlay** (resume schedule) [42]. Presets home/away/auto (auto needs Auto-Assist) [41]. Option `fallback`: `NEXT_TIME_BLOCK` / `MANUAL` / `TADO_DEFAULT` [42]. Services: `set_climate_timer`, `set_water_heater_timer`, `set_climate_temperature_offset`, `add_meter_reading` [41]. Sensors: heating power, humidity, temperature, tado mode, geofencing mode. Binary sensors: battery **state** (LOW), connection, **overlay with `termination` attribute**, open window, early start [42]. Device trackers (home/not_home only) [41]. Polls every 5 min, with a heavy daily API quota since 2026-01-01 [41][42]. Tado X is not supported [41]. |
| A18 | Running the cloud integration alongside HomeKit Controller. | **Verified (secondary)** | Medium | Possible; they are independent integrations. Users run both for battery status or as a backup, sometimes with polling disabled to save quota [22][23]. Useful for **verifying A5 on real hardware**: the `overlay` binary sensor's `termination` attribute shows which termination Tado applied to a HomeKit-originated change [42]. `<project>` must not depend on it. |

## Conflicts with the design constraints (evidence and recommendation)

No design constraint is invalidated. The findings below refine decisions or add constraints. Each needs a flag (`OQ-TBD`) in the relevant docs.

**C1 – [DC-9](../design-constraints.md#dc-9) "HA context IDs: device-originated changes arrive with a different, user-less context"** (refinement)

- *Evidence:* Verified, but only outside a 5 s window. `Entity._context` persists for `CONTEXT_RECENT_TIME_SECONDS = 5` after any entity service call [11][12]. A dial turn, Tado revert or rounding echo within 5 s of the integration's own write is stamped with the **integration's** context. Changes from other HA users or automations carry non-null user/parent contexts.
- *Recommendation:* use context as one signal alongside the value/time echo window ([DC-9](../design-constraints.md#dc-9)) and debounce, not as the sole classifier. Classify as "own" only when the context id is one the integration created **and** the value matches the commanded value. A value change that does not match the commanded target, even under its own context, should be treated as external. Document this in `09-control-logic.md`. (`OQ-TBD`: context-window misattribution.)

**C2 – [DC-8](../design-constraints.md#dc-8) window detection "sets a zone to Off", plus the Tado fallback schedule** (new constraint)

- *Evidence:*
  - When the Tado room is Off (from the Tado app or an Off block in Tado's schedule), a HomeKit setpoint write does not turn heating on. Tado reverts to Off about 7 s later, and HA may not see the revert. Tado support calls this expected [16].
  - HA's `set_temperature` sends the mode only if it differs from the mode HA holds [1]. If HA's state is stale (`heat`), HA will not resend Heat.
- *Recommendation:*
  - (a) When leaving Off (window closed, global Off→Home, any write after an Off period), the integration should explicitly call `climate.set_hvac_mode: heat` and then `set_temperature`. After about 10–15 s it should check the reported state and retry once.
  - (b) Document in `08-hardware-tado-homekit.md` ("Tado app settings the user must configure") that the **Tado fallback schedule must not contain Off / frost-protection blocks**; use 5 °C instead [16].
  - (c) Lease renewals should also reassert `heat`.
  - (`OQ-TBD`: Tado Off-state revert.)

**C3 – [DC-3](../design-constraints.md#dc-3)/[DC-9](../design-constraints.md#dc-9) "Resume schedule"** (clarification)

- *Evidence:* HomeKit cannot resume Tado's own schedule (no Auto) [16][21].
- *Recommendation:* "Resume" in `<project>` must always mean the **integration's** schedule. Tado's own schedule resumes only when its manual-control timer expires. The lease pattern is therefore the only HomeKit-only way to hand control back to Tado. Document that after uninstalling `<project>`, zones stay in manual control until the Tado timer expires, or until "Resume" in the Tado app.

**C4 – [DC-9](../design-constraints.md#dc-9) lease pattern** (verification needed, no conflict)

- *Evidence:* Tado docs indicate that integration changes use the per-room "Manual Control on the tado° device" duration [28]. Community reports conflict [45]. It is unknown whether re-sending an identical setpoint restarts the timer. A same-value write produces no HA state change [10], so the integration cannot confirm renewal through HA.
- *Recommendation:* make this a commissioning test (see Remaining unknowns). Keep the documented fallback (align block boundaries, [DC-9](../design-constraints.md#dc-9)). To verify the lease, optionally use the Tado app or the cloud integration's `overlay.termination` attribute [42]. A lease renewal could write a different value and then the target (for example ±0.1 °C) if a same-value write turns out not to renew. That only applies if testing shows it is needed.

**C5 – [DC-2](../design-constraints.md#dc-2) / [DC-8](../design-constraints.md#dc-8) per-room entities** (design input)

- *Evidence:* HomeKit exposes one climate entity **per device**, not per Tado room [16][17][23].
- *Recommendation:* rooms must support several climate entities. The integration writes the room target to all of them, and reads the room temperature from the Tado measuring device or an average. Area auto-import already fits this. Note in `08` that multi-device-room sync behaviour needs a hardware test.

**C6 – [DC-9](../design-constraints.md#dc-9) external-change detection and post-outage reconciliation vs. reconnect glitches** (new constraint)

- *Evidence:* after a HomeKit reconnect, entities can briefly report 100 °C, 100 % RH, `cooling`, or the wrong mode [19][22][24].
- *Recommendation:*
  - Ignore readings outside plausible bounds: current temperature above about 45 °C, `hvac_action: cooling` on heating-only hardware.
  - Treat the first update after an `unavailable` → available transition as untrusted. Do not trigger "Manual – set on device" from it; wait for a confirming update or a poll, which happens within 60 s.
  - Exclude these readings from preheat learning.
  - Document this in `09` and `10`.

**C7 – Battery / low-battery notifications** (scope note, not a design constraint)

- *Evidence:* HomeKit exposes no battery data for Tado V3+ [16][23].
- *Recommendation:* any battery feature for Tado V3+ must be marked "not available via HomeKit". The optional route is the Tado app or the cloud integration, which `<project>` must not depend on.

## Remaining unknowns (need testing on real hardware)

1. **Lease timer:** with the room's "Manual Control on the tado° device" set to Timer = 2 h, does a HomeKit setpoint write get a 2 h termination? Check the termination in the Tado app or the cloud `overlay` sensor. Does a **same-value** write restart the timer? Does a write of a different value restart it?
2. **HomeKit Off/Heat:** what termination does a HomeKit Off get? After HomeKit Off, does `set_hvac_mode: heat` + setpoint reliably restore heating? Does the issue in C2 also occur when the Off came from HomeKit itself rather than from the Tado schedule or app?
3. **Multi-device rooms:** does writing the target to one valve change the targets reported by the other valves in the same Tado room? Which device's `current_temperature` does each accessory report?
4. **Setpoint resolution:** does the valve accept 21.3 °C, or round it (and does HA then see a different value)?
5. **Latency:** how long does a dial turn take to reach HA as a HAP event? Tado app change → HA? Does a temperature reading change reach HA in 0.1 °C or 0.5 °C steps, and how often?
6. **`hvac_action`:** does `heating` track valve opening, room heat demand, or the boiler call?
7. **Open-window interplay:** does a HomeKit write cancel Tado's open-window shut-off? This only matters if the user leaves Tado's detection on.
8. **Offline:** behaviour of HomeKit control when the bridge has no internet ([A-4](../design-constraints.md#a-4), covered in [tado-app.md](tado-app.md)). Here, one user reported instability when the bridge's internet was blocked [24].
9. **Tado X:** does the Tado X manual-control timer apply to Matter commands? Is Matter multi-admin with HA stable over a heating season?

## Sources

1. HA core, `homekit_controller/climate.py` (dev) – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py (accessed 2026-11-21)
2. HA core, `homekit_controller/entity.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/entity.py (accessed 2026-11-21)
3. HA core, `homekit_controller/connection.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/connection.py (accessed 2026-11-21)
4. HA core, `homekit_controller/const.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/const.py (accessed 2026-11-21)
5. HA core, `homekit_controller/sensor.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/sensor.py (accessed 2026-11-21)
6. HA core, `homekit_controller/binary_sensor.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/binary_sensor.py (accessed 2026-11-21)
7. HA core, `homekit_controller/manifest.json` (aiohomekit 4.0.1, local_push) – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/manifest.json (accessed 2026-11-21)
8. HA core, `homekit_controller/config_flow.py` and `__init__.py` (already_paired abort; unpair on entry removal) – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/config_flow.py and https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/__init__.py (accessed 2026-11-21)
9. aiohomekit, `controller/ip/pairing.py` (poll_interval 1 min; optimistic listener update in `put_characteristics`) – https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py (accessed 2026-11-21)
10. aiohomekit, `model/__init__.py` (`process_changes`) and `model/characteristics/characteristic.py` (`set_value` returns changed) – https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/model/__init__.py and https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/model/characteristics/characteristic.py (accessed 2026-11-21)
11. HA core, `helpers/entity.py` (`CONTEXT_RECENT_TIME_SECONDS = 5`, `async_set_context`, `async_write_ha_state`) – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py (accessed 2026-11-21)
12. HA core, `helpers/service.py` (`_async_handle_entity_calls` sets entity context) – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/service.py (accessed 2026-11-21)
13. HA core, `core.py` (`StateMachine.async_set_internal` creates a new `Context` when none) – https://github.com/home-assistant/core/blob/dev/homeassistant/core.py (accessed 2026-11-21)
14. HA core, `climate/entity.py` (`target_temperature_step`, `precision`) – https://github.com/home-assistant/core/blob/dev/homeassistant/components/climate/entity.py (accessed 2026-11-21)
15. HA docs, HomeKit Device (homekit_controller) – https://www.home-assistant.io/integrations/homekit_controller/ (accessed 2026-11-21)
16. HA issue #160136 "Setting target temperature of Tado v3+ thermostat via HomeKit causes hvac mode to switch to off" (2026, incl. attached diagnostics JSON and quoted Tado support reply; user comments are secondary) – https://github.com/home-assistant/core/issues/160136 (accessed 2026-11-21)
17. HA issue #30585 "homekit controller: Tado Humidity isnt updating" (2020; maintainer analysis + user poll dumps) – https://github.com/home-assistant/core/issues/30585 (accessed 2026-11-21)
18. HA issue #37093 "HomeKit Controller cannot discover Tado Hot Water device" (2020; maintainer analysis of the entity map) – https://github.com/home-assistant/core/issues/37093 (accessed 2026-11-21)
19. HA issue #102660 "1 Tado device, from HomeKit, keeps losing connection" (2023; secondary) – https://github.com/home-assistant/core/issues/102660 (accessed 2026-11-21)
20. HA issue #143248 "homekit device random unavailable" (2025; secondary) – https://github.com/home-assistant/core/issues/143248 (accessed 2026-11-21)
21. HA Community, "Tado via Homekit Controller, no hvac_mode auto" (2020–2021; secondary) – https://community.home-assistant.io/t/tado-via-homekit-controller-no-hvac-mode-auto/252623 (accessed 2026-11-21)
22. HA Community, "Strange problem with homekit controller + tado radiator thermostats" (2024–2025; secondary) – https://community.home-assistant.io/t/strange-problem-with-homekit-controller-tado-radiator-thermostats/803429 (accessed 2026-11-21)
23. HA Community, "Tado Radiator Valves – replacing Tado cloud" (2025–2026 guide; secondary) – https://community.home-assistant.io/t/tado-radiator-valves-replacing-tado-cloud/873000 (accessed 2026-11-21)
24. HA Community, "TADO valves without using TADO server?" (2019–2024; secondary) – https://community.home-assistant.io/t/tado-valves-without-using-tado-server/112119 (accessed 2026-11-21)
25. Tado Help Center, "How does tado° work with Apple HomeKit?" – https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit (accessed 2026-11-21)
26. Tado Help Center, "How do I set up tado° with Apple HomeKit?" – https://support.tado.com/en/articles/3387324-how-do-i-set-up-tado-with-apple-homekit (accessed 2026-11-21)
27. Tado Help Center, "How can I reset the HomeKit configuration of the Internet Bridge?" – https://support.tado.com/en/articles/3387334-how-can-i-reset-the-homekit-configuration-of-the-internet-bridge (accessed 2026-11-21)
28. Tado Help Center, "Can I adjust my heating/cooling manually on my devices? How long does this manual change stay active?" – https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active (accessed 2026-11-21)
29. Tado Help Center, "How often are the temperature/humidity measurements updated?" – https://support.tado.com/en/articles/3387309-how-often-are-the-temperature-humidity-measurements-updated (accessed 2026-11-21)
30. Tado Help Center, "How does frost protection work?" – https://support.tado.com/en/articles/3403597-how-does-frost-protection-work (accessed 2026-11-21)
31. Tado Help Center, "How does Open Window Detection work?" – https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work (accessed 2026-11-21)
32. Tado Help Center, "I think that the real inside temperature is higher/lower than what tado° is showing" (temperature offset) – https://support.tado.com/en/articles/3405606-i-think-that-the-real-inside-temperature-is-higher-lower-than-what-tado-is-showing-what-can-i-do (accessed 2026-11-21)
33. Tado Help Center, "How does tado° control radiator heating systems with a central thermostat?" – https://support.tado.com/en/articles/3481994-how-does-tado-control-radiator-heating-systems-with-a-central-thermostat (accessed 2026-11-21)
34. Tado Help Center, "In which cases do I need a Wireless Receiver or an Extension Kit?" – https://support.tado.com/en/articles/3403673-in-which-cases-do-i-need-a-wireless-receiver-or-an-extension-kit (accessed 2026-11-21)
35. Tado X Help Center, "How can I set up my tado° X devices in a Matter app?" – https://help.tado.com/en/articles/10264759-how-can-i-set-up-my-tado-x-devices-in-a-matter-app (accessed 2026-11-21)
36. matter-smarthome.de, interview with tado on Matter and Thread (published 2024-12-11) – https://matter-smarthome.de/en/interview-en/interview-with-tado-on-the-matter-standard-and-thread/ (accessed 2026-11-21)
37. HA Community, "Using tado° Smart Thermostat X through Matter" (2024–2026, 233 posts; secondary) – https://community.home-assistant.io/t/using-tado-smart-thermostat-x-through-matter/736576 (accessed 2026-11-21)
38. HA docs, Matter – https://www.home-assistant.io/integrations/matter/ (accessed 2026-11-21)
39. HA core, `matter/climate.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/matter/climate.py (accessed 2026-11-21)
40. HA issue #131374 "Matter over Thread: cannot add Tado X smart valves" (2024; secondary + maintainer note on supported setups) – https://github.com/home-assistant/core/issues/131374 (accessed 2026-11-21)
41. HA docs, Tado – https://www.home-assistant.io/integrations/tado/ (accessed 2026-11-21)
42. HA core, `tado/` integration (`const.py` overlay/fallback constants, `climate.py` auto → `reset_zone_overlay`, `binary_sensor.py` overlay termination, `coordinator.py` 5-min scan) – https://github.com/home-assistant/core/tree/dev/homeassistant/components/tado (accessed 2026-11-21)
43. HA Community, "Thermostat card controlling multiple devices" (2023; secondary) – https://community.home-assistant.io/t/thermostat-card-controlling-multiple-devices/641361 (accessed 2026-11-21)
44. HA issue #92674 "Homekit Controller: Tado Bridge Connection Timeout & KeyErrors" (2023; maintainer: use ≥2023.6.1 for Tado) – https://github.com/home-assistant/core/issues/92674 (accessed 2026-11-21)
45. Tado Community forum threads on HomeKit and manual-control duration / resume schedule (for example https://community.tado.com/en-gb/discussion/comment/34417). The forum now redirects to tado.com/help, so content is known only from web-search snippets; **secondary, low confidence** (accessed 2026-11-21)
