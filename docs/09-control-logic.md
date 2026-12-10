# 09 – Control Logic

**Summary.** This document is the single definition of how Heatwise decides what each room's zones should be set to and when it writes to them. It specifies the weekly **schedule model**, the **effective target computation** (precedence of global mode, window, override, away, preheat and schedule, with a frost floor), **override semantics** and the three **override policies**, **external-change detection** (last-commanded value, echo window, HA context IDs, debounce, bogus-value filtering and recognition of Tado-originated changes), the **lease pattern** that preserves Tado's failsafe, **presence and away** logic including stale-event thresholds and ordering of phone events, **window handling**, **preheat** with incremental heating-rate learning, startup and reconnect **reconciliation**, and the **write rules** every zone write must follow. Behaviour is described with rules, tables, pseudocode and state diagrams; there is no implementation code. Persisted fields and every tunable's default and range are defined once in [04 – Store schema](04-ha-integration.md#store-schema); this document refers to them by key (for example `detection.debounce_s`). Hardware facts come from [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) and the research notes; assumptions that still need real hardware are tied to the hardware validation tests (HV-xx) in [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests).

**Related documents**

- [00 – Overview (glossary)](00-overview.md#glossary)
- [01 – Requirements](01-requirements.md)
- [02 – Architecture](02-architecture.md) (end-to-end flows)
- [03 – Tado app analysis](03-tado-app-analysis.md) (features this logic replicates)
- [04 – HA integration](04-ha-integration.md) (Store schema, settings, WebSocket commands, entities, webhook dispatch)
- [05 – Web UI](05-web-ui.md) (how states and reasons are shown)
- [06 – Android app](06-android-app.md) (geofence event payload, native actions)
- [07 – Auth and networking](07-auth-and-networking.md) (webhook verification before events reach this logic)
- [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) (capabilities, Tado settings, HV tests)
- [10 – Resilience and backup](10-resilience-and-backup.md) (failure modes)
- ADRs (in [adr/](adr/)): [ADR-011](adr/ADR-011-tado-via-homekit-controller.md), [ADR-012](adr/ADR-012-lease-pattern.md), [ADR-013](adr/ADR-013-external-change-detection.md), [ADR-014](adr/ADR-014-no-external-temperature-sensors.md), [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md), [ADR-017](adr/ADR-017-reconcile-before-write.md), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md) (entity overrides)
- Research: [HomeKit & Tado](research/homekit-tado.md), [Tado app](research/tado-app.md), [HA internals](research/ha-internals.md), [Android](research/android.md)

---

## Inputs and conventions

### Terms and notation

- Terms follow the [glossary](00-overview.md#glossary): **zone**, **room**, **block**, **scheduled target**, **effective target** (written *E* below), **override**, **external change**, **echo**, **lease**, **ring**, **stale event**.
- A **target** is either a number in °C or **Off**. All logic runs in °C; display conversion is done by the WebSocket layer ([04 – Conventions](04-ha-integration.md#conventions)).
- A zone's **actual state** is the pair (`hvac_mode`, `temperature`) of its HA climate entity.
- The **effective Off representation** of a zone is how Off is written to it: **frost setpoint** (`hvac_mode: heat` with `general.frost_protection_temp`) when `general.off_strategy = frost_setpoint`, or when `lease.mode = renew_nudge` and the zone's profile is `tado_homekit` (an Off cannot be nudged, [Lease modes](#lease-modes)); otherwise **`hvac_mode: off`**. Off writes ([Write rules](#off-writes)), `last_cmd`, the match rule below, write trigger rule (a) ([When writes happen](#when-writes-happen)) and reconciliation all use this representation.
- A zone "matches" a target when: target Off ⇔ `hvac_mode == off`, or (when the zone's effective Off representation is frost setpoint) `hvac_mode == heat` and temperature within `detection.setpoint_tolerance_c` of `general.frost_protection_temp`; numeric target *T* ⇔ `hvac_mode == heat` and |temperature − *T*| ≤ `detection.setpoint_tolerance_c`.
- Times of day are local wall-clock times in HA's configured time zone (`dt_util.get_default_time_zone()`); instants are UTC.
- Numeric defaults and constants in this document that are not attributed to the design constraints or to a source (for example burst detection, plausibility bounds, episode rules, timeouts) are **design proposals**, to be tuned after the hardware validation tests.

<a id="zone-readings-and-plausibility-filter-p14"></a>
### Zone readings and plausibility filter

Every zone state update passes this filter before any logic sees it. Values that fail are **discarded** for classification, reconciliation and learning (the HA state itself is untouched).

| Check | Rule | Basis |
|---|---|---|
| Availability | `unavailable` / `unknown` states mark the zone unavailable; no classification. | — |
| Settle window | For `detection.settle_s` (default 60 s) after a zone goes from unavailable to available, updates are ignored. At the end of the window the current state becomes the **reconnect baseline** ([Reconciliation](#reconciliation)). The window covers HomeKit Controller's 60 s poll, so at least one real update arrives inside it. | After a HomeKit reconnect, Tado entities can briefly report 100 °C, 100 % humidity, `cooling` or a wrong mode. Verified, Medium (secondary, several reports) ([HA #102660](https://github.com/home-assistant/core/issues/102660), [HA community: strange problem](https://community.home-assistant.io/t/strange-problem-with-homekit-controller-tado-radiator-thermostats/803429), accessed 2026-11-21). Poll interval 60 s: Verified ([aiohomekit pairing.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21). Durations to be measured in [HV-11](08-hardware-tado-homekit.md#hv-11-reconnect-bogus-values). |
| Current temperature | Discard if outside −10 °C … 45 °C (constant). | Same sources |
| Target | Discard if outside [zone `min_temp` − 0.5, zone `max_temp` + 0.5]. | — |
| Mode | Discard if `hvac_mode` is not in the zone's `hvac_modes`. | — |
| Action | Ignore `hvac_action: cooling` on a zone without a cooling mode (treated as unknown). | Same sources |
| Humidity | Discard outside 0–100 %. | — |

### Room temperature source

- If `sensors.temperature` is set and its state is a plausible number, it is the room temperature.
- Otherwise the room temperature is the mean of the plausible `current_temperature` values of the room's available zones.
- Otherwise it is unknown. Tado devices report temperature only on changes of at least 0.5 °C or every 20 min, so readings are coarse. Verified ([Tado: measurement updates](https://support.tado.com/en/articles/3387309-how-often-are-the-temperature-humidity-measurements-updated), accessed 2026-11-21).

The room temperature is used for display, statistics sensors and preheat; it is **never** used to drive valves ([DC-8](design-constraints.md#dc-8), [ADR-014](adr/ADR-014-no-external-temperature-sensors.md)).

---

## Schedule model

### Structure

- Each room has exactly one **schedule** (`kind = room`), a weekly programme with one ordered block list per weekday `mon` … `sun` ([04 – schedules map](04-ha-integration.md#schedules-map)).
- A **block** is `{start: "HH:MM", target: <number> | "off", respect_presence?: <bool>}`. `respect_presence` is optional; missing means `true` and is stored as sent (no migration). `false` makes the block ignore global Away (row 4 of the [precedence table](#pseudocode)): it heats to its scheduled target as if someone were home. A block runs from its `start` until the next block's `start`, or until 24:00 for the last block of the day. The day's blocks therefore cover 00:00–24:00 without gaps or overlaps (glossary).
- The last block of a day continues until 00:00 of the next day, where the next day's first block begins. A **block transition** at midnight happens only if the next day's first target differs.
- A room may also have a **fallback schedule** (`kind = fallback`, optional, same format) describing Tado's own fallback schedule. It is never executed by Heatwise; it is used only to recognise Tado-originated changes ([External-change detection](#tado-originated-changes)) and by the optional schedule mirror ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)). Fallback-schedule targets are always numeric (the frost protection temperature `general.frost_protection_temp`, default 10 °C, instead of Off, [OQ-009](open-questions.md#oq-009)), matching the rule for Tado's own schedule below ([04 – schedules map](04-ha-integration.md#schedules-map)).

### Validation rules

A schedule is accepted only if every rule holds. Violations are returned as `invalid_schedule` with `{day, index, rule}` ([04 – Conventions](04-ha-integration.md#conventions)).

| Rule ID | Rule |
|---|---|
| SCH-1 | All seven days are present. Each day has 1–24 blocks. |
| SCH-2 | The first block of each day starts at `00:00`. |
| SCH-3 | Starts are strictly increasing within a day. |
| SCH-4 | Every start lies on the **15-minute grid** (minutes ∈ {00, 15, 30, 45}). Consequently the minimum block length is 15 min and the last block starts at 23:45 at the latest. |
| SCH-5 | A numeric target is a multiple of **0.5 °C** within [`general.temp_min`, `general.temp_max`]. |
| SCH-6 | A target is either numeric or the string `"off"`. |
| SCH-7 | Adjacent blocks with the same target are **allowed** and stored as given. For every semantic purpose (transitions, writes, override end, preheat) they behave as one block: only a boundary where the target **changes** is a *target-changing boundary*. |
| SCH-8 | `respect_presence`, when present, is a boolean (`true` or `false`); any other type is rejected. |

**Why a 15-minute grid.** Tado's schedule editor uses a minimum block length of 15 min. Verified ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21). Using the same grid lets the user (or the mirror) reproduce Heatwise's boundaries exactly in Tado's fallback schedule, which the lease fallback in [DC-9](design-constraints.md#dc-9) (aligning Tado's block boundaries with the integration's) requires ([Lease pattern – aligned mode](#lease-modes)). It also matches the UI's 15-minute drag step ([05 IR-22](05-web-ui.md#accessibility)). The 15-minute grid and 15-minute minimum block were confirmed ([OQ-030](open-questions.md#oq-030), 2026-11-21).

**Why 0.5 °C.** HomeKit exposes Tado's target with `minStep` 0.1 °C and HA writes unrounded values. Verified ([HA #160136 diagnostics](https://github.com/home-assistant/core/issues/160136), [HA homekit_controller climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21). Whether the valve keeps 0.1 °C or rounds it is Unverified ([HV-09](08-hardware-tado-homekit.md#hv-09-setpoint-resolution)), and the Tado app's own step is undocumented (Unverified, [research](research/tado-app.md#smart-schedule-editor)). A 0.5 °C step (1) is the conventional thermostat granularity users expect, (2) cannot be invalidated by device rounding to 0.5 °C, which would otherwise make every write look like an external change, and (3) matches the UI step ([05 IR-04](05-web-ui.md#control-and-commands)).

> **Flag ([OQ-018](open-questions.md#oq-018): Setpoint step vs device resolution):** the 0.5 °C step and the echo tolerance (`detection.setpoint_tolerance_c`, default 0.1 °C) assume the valve either keeps the written value or rounds to 0.5 °C. HomeKit advertises 0.1 °C ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) and device behaviour is untested. Recommendation: keep 0.5 °C; run [HV-09](08-hardware-tado-homekit.md#hv-09-setpoint-resolution) before release; if the device rounds to a coarser step, raise the tolerance to half that step. These defaults were accepted on 2026-11-22; HV-09 runs during MVP development.

### Off blocks

- An Off block means "heating off" for the room. It is written according to `general.off_strategy` ([Write rules](#off-writes)): `hvac_off` (default) writes `hvac_mode: off`; Tado holds a manual Off at its 5 °C frost-protection floor. Verified, Medium ([Tado: frost protection](https://support.tado.com/en/articles/3403597-how-does-frost-protection-work), [08 – Mode and write semantics](08-hardware-tado-homekit.md#mode-and-write-semantics), accessed 2026-11-21).
- `frost_setpoint` writes `hvac_mode: heat` with `general.frost_protection_temp` instead, for hardware without built-in frost protection or if [HV-07](08-hardware-tado-homekit.md#hv-07-off-heat-and-the-off-state-revert) shows that leaving HomeKit Off is unreliable.
- Tado's **own** fallback schedule must not contain Off blocks (it uses heating blocks at the frost protection temperature, default 10 °C, instead), because a Tado-side Off silently blocks HomeKit setpoints ([08 – Tado app settings, item 2](08-hardware-tado-homekit.md#tado-app-settings)). This rule concerns Tado's schedule, not Heatwise's.

### Time zone and DST

- Block starts are **local wall-clock times** in HA's time zone. Each boundary is converted to an aware datetime at planning time and scheduled with `async_track_point_in_time`; after each fire the next boundary is planned again (no fixed intervals). Verified (APIs) ([event.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/event.py), [dt.py](https://github.com/home-assistant/core/blob/dev/homeassistant/util/dt.py), accessed 2026-11-21).
- **Spring forward:** a boundary inside the skipped hour (for example 02:30 on the change night in the EU) takes effect at the first valid instant after the gap (03:00). If several boundaries fall in the gap, only the last one's target applies at 03:00.
- **Fall back:** a boundary in the repeated hour fires **once**, at its first occurrence (`fold = 0`).
- **Durations** (fixed-duration overrides, boost, timeouts, lease) are measured in real elapsed time (UTC), not wall-clock time. A 2 h boost across a DST change lasts 2 real hours.
- HA's own time-change helpers handle DST the same way (skip non-existent times, `fold` for ambiguous ones). Verified ([dt.py](https://github.com/home-assistant/core/blob/dev/homeassistant/util/dt.py), accessed 2026-11-21).
- If HA's configured time zone changes, all timers are re-planned.

### Copy to other days

`heatwise/schedules/copy_days(from_day, to_days)` ([04](04-ha-integration.md#schedules)) replaces each target day's block list with an exact copy of the source day's list. It is atomic (all target days or none), bumps the schedule `revision` once, and is equivalent to a `schedules/set` with the copied days. There is no merge. Undo is a UI concern: the UI keeps the previous schedule and can send it back with `schedules/set` ([05 – S-03](05-web-ui.md#s-03-schedule-editor)).

### Scheduled target lookup

```
function scheduled_target(room, instant t):
    local = to_local(t)                       # HA time zone, DST-aware
    blocks = room.schedule.days[weekday(local)]
    return target of the last block whose start <= time_of_day(local)

function next_target_change(room, instant t):  # used for overrides, preheat, UI "next_change"
    current = scheduled_target(room, t)
    for each block boundary b after t, in time order, up to 7 days ahead:
        if target(b) != current: return (instant(b), target(b))
    return none                                # schedule is constant for a week
```

Boundary instants are computed with the DST rules above.

### Schedule edits

When a room's schedule changes, the engine (1) re-plans its transition timers, (2) recomputes `ends_at` of an active `until_next_block` override ([Override semantics](#end-conditions)), (3) re-plans preheat, and (4) re-evaluates *E*. If *E* changed, a write follows under the [write rules](#write-rules).

---

## Effective target computation

### Precedence

The **effective target** *E* of a room is computed by the first matching rule:

| # | Condition | *E* | Reason code |
|---|---|---|---|
| 0 | Room disabled | none (no writes) | `disabled` |
| 1 | Window handling enabled **and** window state `open` **and** the window episode is not suppressed | Off | `window` |
| 2 | An override is active | Override target | `override`, `manual_on_device` or `boost` (by source) |
| 3 | Global mode **Off** | Off | `global_off` |
| 4 | Global mode **Away** **and** room `presence_enabled` **and** the arrival lift does not apply **and** the active block does not have `respect_presence = false` | Off if the scheduled target is Off; else min(scheduled target, away temperature) | `away` |
| 5 | Preheat is active for the room | Target of the upcoming block | `preheat` |
| 6 | Otherwise | Scheduled target | `schedule`, or `arriving` while the arrival lift applies |

Then two adjustments apply to a numeric *E*:

- **Frost floor:** *E* = max(*E*, `general.frost_protection_temp`) (default 10 °C, range 5–12 °C, [OQ-009](open-questions.md#oq-009)). If this raised the value, the reason becomes `frost_floor`. Off stays Off (Off is protected by the device's own frost protection, or written as a frost setpoint under `frost_setpoint`).
- **Zone clamp:** at write time each zone's value is clamped to that zone's `min_temp`/`max_temp` ([Write rules](#value-preparation)). The room's dial range is the intersection of its zones' ranges and the settings range.

*E* is the same for every zone of a room.

### Pseudocode

```
function effective_target(room, t):
    if not room.enabled:
        return (NONE, disabled)

    sched = scheduled_target(room, t)
    ov    = active_override(room, t)                 # expired overrides are removed first
    win   = window_state(room)                       # see Window handling

    if room.window_enabled and win.state == OPEN and not win.suppressed:
        return (OFF, window)

    if ov exists:
        return floor(ov.target, reason_of(ov))       # override / manual_on_device / boost

    if global.mode == OFF:
        return (OFF, global_off)

    if global.mode == AWAY and room.presence_enabled and not arrival_lift():
        if sched == OFF: return (OFF, away)
        away_t = room.away_temp if set else settings.general.away_temp_default
        return floor(min(sched, away_t), away)

    p = active_preheat(room, t)                      # see Preheat
    if p exists:
        return floor(p.target, preheat)

    reason = arriving if (global.mode == AWAY and arrival_lift()) else schedule
    return floor(sched, reason)

function arrival_lift():
    return house_presence == ARRIVING
       and global.mode_source == presence
       and settings.presence.auto_mode

function floor(target, reason):
    if target == OFF: return (OFF, reason)
    if target < frost_protection_temp: return (frost_protection_temp, frost_floor)
    return (target, reason)
```

### Reason codes

The reason code is part of the room state pushed to clients ([04 – RoomState](04-ha-integration.md#subscription-events)) and drives the UI's status line ([05 – Per-room states](05-web-ui.md#per-room-states)).

| Reason | Meaning |
|---|---|
| `schedule` | Following the schedule |
| `override` | Manual override from the app, the room climate entity, or another HA user/automation changing a zone |
| `manual_on_device` | Override created from an external change on the device (dial, Tado app) or found during reconciliation |
| `boost` | Boost running |
| `away` | Away temperature applies |
| `arriving` | House is Away but someone is approaching; schedule applies |
| `preheat` | Preheating for the next block |
| `window` | Window open state; zones Off |
| `global_off` | Global mode Off |
| `frost_floor` | The computed target was raised to the frost floor |
| `disabled` | Room disabled |
| `unavailable` | Reported by the state layer when no zone is available (*E* is still computed) |

### Decisions and rationale

**D1 – Overrides beat global Off and Away.** Precedence rule 2 sits above rules 3 and 4, so a manual change made *while* the home is Off or Away takes effect for that room. Rationale: physical valve controls must always work ([DC-10](design-constraints.md#dc-10)), and Tado itself ends a home-wide Turn OFF for a room on a manual change. Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21). It also gives the "heat the living room now, I'm coming home early" case from the app. Overrides that existed **before** the mode change are cleared by the transition rules below, so this precedence only affects overrides made during Off or Away.

**D2 – Window beats overrides, except external changes made during the window episode.** An open window turns the room Off even if an override exists; the override keeps running in the background and applies again after the window closes, if it has not ended. An **external change on the device** during a window-open episode marks the episode **suppressed** (the user turned the dial up with the window open; physical controls win, D1 rationale). App overrides and boost do **not** suppress a window episode: the UI disables the dial while a window is open ([05 – Per-room states](05-web-ui.md#per-room-states)), and a command that does arrive is stored and applies after the window closes.

**D3 – Away never raises a room.** The away target is min(scheduled target, away temperature), so a schedule that is already lower (night, Off) stays lower.

**D4 – Arrival lift is presence-only.** When presence set the home to Away, an approaching phone lifts Away (rooms return to their schedule) before arrival. A **manual** Away (for example a holiday) is not lifted by approach events; only a home `enter` ends it ([Presence and away](#global-mode-automation)).

> **Decided ([OQ-027](open-questions.md#oq-027), 2026-11-21):** manual wins for that room: overrides made during global Off/Away win (D1), external device changes suppress a window episode (D2), and app overrides and boosts made during a window episode apply after it closes; overrides made before a mode change are still cleared.

### Global mode transitions and overrides

| Transition | Effect on overrides | Rationale |
|---|---|---|
| any → **Off** | Clear **all** overrides (including `until_resumed` and boost) | "Turn heating off" is a home-wide command; leaving Off later returns to a clean schedule (Tado's Turn OFF behaves the same, [Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21) |
| Home → **Away** (manual or presence) | Clear overrides whose end type is `until_next_block` or `fixed_duration`, and boosts. Keep `until_resumed` overrides. | An empty house must not keep heating at a manual temperature. Tado's "until next automatic change" also ends at a Home/Away switch. Verified ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). `until_resumed` is an explicit indefinite hold chosen per room. |
| Away → **Home** | Keep all overrides | Overrides made while away (remote pre-warming) stay useful on arrival |
| Off → Home / Away | Keep overrides made during Off; they end by their own end condition | — |
| Away ↔ arriving (house presence) | No effect | Not a mode change |

After any mode change *E* is recomputed for every room and the resulting writes follow the [write rules](#write-rules).

---

## Override semantics

### What an override is

An override is a temporary per-room deviation from the scheduled target ([glossary](00-overview.md#glossary)). A room has at most one; a new override replaces the existing one. Overrides are persisted in the Store ([04 – overrides map](04-ha-integration.md#overrides-map)) and survive restarts.

### Sources and labels

| Source | Created by | `sub_source` | Label key / UI text | End condition |
|---|---|---|---|---|
| `app` | `heatwise/rooms/override/set` from the web UI | — | `manual` / "Manual" | The command's optional `end`; when absent, the room policy ([Override policies](#override-policies)) |
| `entity` | Service call on the room climate entity ([04 – Room climate entity](04-ha-integration.md#room-climate-entity-proxy-semantics), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md)) | — | `manual_in_ha` / "Manual – set in Home Assistant" | Room policy (no per-change choice) |
| `boost` | `heatwise/rooms/boost/start`, `heatwise/boost/start_all`, native `boost` | — | `boost` / "Boost" | `fixed_duration` = `general.boost_duration_min` |
| `external` | [External-change detection](#external-change-detection) | `device` (user-less context), `ha_user` / `ha_automation` (another HA context) | `manual_on_device` / **"Manual – set on device"** ([DC-9](design-constraints.md#dc-9)) for `device`; `manual_in_ha` for the others | Room policy |
| `reconciled` | [Reconciliation](#reconciliation) found a zone that differs from *E* | `startup`, `reconnect`, `room_created`, `import`, `burst` | `manual_found_on_device` / "Manual – found on device" | Always `until_next_block` ([DC-9](design-constraints.md#dc-9)) |

A distinct label for reconciled overrides tells the user that the value was found on the device rather than set just now, and it may come from Tado's fallback schedule. Its reason code is `manual_on_device`.

Native `action` messages (tile, widget, notification; [06 – Native control channel](06-android-app.md#native-control-channel)) do not create plain overrides: `boost` starts a boost (row `boost`), `resume_schedule` is a [Resume](#resume), and `set_global_mode` is a [global mode change](#global-mode-transitions-and-overrides).

### Rules for creating overrides

- **OV-1** An app or entity override is **always** created when commanded, even if its target equals the current scheduled target ("hold this temperature"). The UI must not turn it into a resume ([05 – S-02](05-web-ui.md#s-02-room-detail)).
- **OV-2** An external change whose final value equals the room's current *E* creates **no** override (the device simply shows what Heatwise wants).
- **OV-3** An override target follows the schedule rules (0.5 °C step within the room range, or Off). App commands with other values are rejected (`invalid_target`); external values are stored as observed, rounded to 0.1 °C.
- **OV-4** Creating an override computes `end.ends_at` immediately ([End conditions](#end-conditions)) and stores it as an absolute instant.
- **OV-5** An override on a multi-zone room is propagated to all zones of the room ([Write rules](#write-rules)).
- **OV-6** While reconciliation for a room has not completed, control commands are accepted and stored, and their writes happen when reconciliation completes ([04 – Lifecycle](04-ha-integration.md#lifecycle)).

### End conditions

| End type | `ends_at` | Notes |
|---|---|---|
| `until_next_block` | The instant of the next **target-changing boundary** after creation (`next_target_change`). If the schedule is constant for 7 days, the next local midnight. | See rationale below |
| `fixed_duration` | creation + `duration_min`: the command's `end.duration_min` (app), else the room policy's `duration_min` (app, entity, external); or + `general.boost_duration_min` (boost) | Real elapsed time |
| `until_resumed` | none | From the command's `end` (app) or the room policy (app, entity, external). Ends only by Resume or a clearing event |

The end type of an app, entity or external override is the command's `end` (app only) or else the room policy; boost and reconciled overrides have fixed end types ([Sources and labels](#sources-and-labels)).

**"Until next block" means the next boundary at which the scheduled target changes**, not any boundary. This is a design interpretation of [DC-3](design-constraints.md#dc-3)/[DC-9](design-constraints.md#dc-9) (the next schedule block). Rationale: adjacent blocks with the same target look like one block in the strip (SCH-7), so ending an override at an invisible split would surprise the user. This matches Tado's own "Until next automatic change", which lasts until the next block with a different temperature. Verified ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). The midnight cap prevents a never-ending override on a constant schedule.

An override **ends** when the first of these happens:

1. `ends_at` is reached.
2. **Resume:** `heatwise/rooms/override/resume` for the room, or `heatwise/overrides/resume_all`, or `hvac_mode: auto` on the room climate entity, or a native `resume_schedule`. Resume ends every override type, including `until_resumed`.
3. A global mode transition that clears it ([table above](#global-mode-transitions-and-overrides)).
4. A newer override for the room replaces it (including an external change during an override or boost).
5. **Preheat start**, only when `preheat.end_overrides_early` is on (default **off**): an `until_next_block` override whose next block is preheated ends at preheat start when the override target is Off or lower than the preheat target ([Preheat](#interaction-with-overrides)). With the default, the override runs to the boundary.
6. The room is deleted (soft delete removes its override) or disabled.

**Schedule edits** recompute `ends_at` of an active `until_next_block` override from the new schedule (never earlier than now + 1 min, so an edit cannot end it retroactively in a burst of writes).

**Restart:** on load, overrides whose `ends_at` has passed are discarded before reconciliation; the others are restored with their absolute `ends_at`. An override that expired while HA was down therefore does not come back. A restored override whose target no longer matches the zone is replaced during reconciliation ([Startup procedure](#startup-procedure)).

### Resume

Resume deletes the room's override and recomputes *E* immediately. If *E* differs from the zones' last commanded state, the room is written at once (it is a transition). Resume when no override exists is a no-op and succeeds. "Resume" always means Heatwise's schedule: HomeKit has no Auto mode, so the integration cannot hand a zone back to Tado's own schedule. Verified ([08 – Limitations L1](08-hardware-tado-homekit.md#limitations), [HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21).

### Boost

- Per-room boost (MVP) and home-wide boost (`heatwise/boost/start_all`: P2 for the Android tile, Backlog in the web UI per [05 – Phasing](05-web-ui.md#phasing)) are both supported, as decided ([OQ-031](open-questions.md#oq-031), 2026-11-21; see [03 – Boost](03-tado-app-analysis.md#5-boost)): **both scopes; defaults 30 min at 25 °C**, configurable (`general.boost_duration_min`, `general.boost_temp`). 25 °C is the HomeKit maximum for Tado V3+ ([08 – Entities per Tado device](08-hardware-tado-homekit.md#entities-per-tado-device)); the zone clamp lowers it for hardware with a lower maximum.
- Boost is an override with `source = boost`, target `general.boost_temp`, `fixed_duration`. Starting a boost while the room is already boosting restarts the duration (Tado behaviour, Verified, [Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21).
- A boost replaces any existing override; when it ends the room returns to *E* without an override (the replaced override does not come back).
- Home-wide boost boosts every enabled room. Rooms with an open window store the boost; it applies after the window closes if still running (D2).
- A dial change during a boost replaces the boost with a normal override ([05 – Per-room states](05-web-ui.md#per-room-states)).

### Override lifecycle

```mermaid
stateDiagram-v2
    [*] --> Following: room created / resumed
    Following --> Overridden: app / entity / external change / reconciliation mismatch
    Following --> Boosting: boost start
    Overridden --> Overridden: newer override replaces it
    Overridden --> Boosting: boost start
    Boosting --> Boosting: boost start again (duration restarts)
    Boosting --> Overridden: dial change / external change
    Overridden --> Following: ends_at reached / Resume / mode transition clears it / preheat start (only with end_overrides_early)
    Boosting --> Following: duration elapsed / Resume / mode transition clears it
    Overridden --> [*]: room deleted
    Boosting --> [*]: room deleted
```

---

## Override policies

Each room has one override policy (`rooms[].override_policy`, default `general.default_override_policy`) ([04](04-ha-integration.md#rooms-map)). It is the **default end condition for app, entity and external overrides** ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025))). The policy only chooses when an override ends; Heatwise never reverts a manual change ([No revert policy](#no-revert-policy)).

- **App:** `heatwise/rooms/override/set` takes an optional `end` = `{type, duration_min?}` (MVP, [04 – WebSocket commands](04-ha-integration.md#websocket-commands)). `type` ∈ `until_next_block`, `fixed_duration`, `until_resumed`; `duration_min` (15–720) is required for `fixed_duration`. When `end` is absent, the room policy applies. The UI's duration picker in room detail defaults to the room policy and offers "Until next schedule change", "For …" (1 h, 2 h, 3 h, custom) and "Until I resume" ([05 – S-02](05-web-ui.md#s-02-room-detail)).
- **Entity:** service calls on the room climate entity use the room policy (no picker).
- **External:** the room policy decides the end condition of `external` overrides ([DC-9](design-constraints.md#dc-9)).
- **Not affected:** boost always uses its own fixed duration; reconciled overrides always use `until_next_block`; native actions create no plain override ([Sources and labels](#sources-and-labels)).

| Policy | App, entity and external overrides | Typical use |
|---|---|---|
| `until_next_block` (default) | Override until the next target-changing boundary ("Manual – set on device" for a dial change) | Most rooms |
| `fixed_duration` (`duration_min`, default 120, range 15–720) | Override for `duration_min` | Rooms where manual changes should be short |
| `until_resumed` | Override with no automatic end | Rooms held manually for long periods (guest room) |

Every override from the app, the entity or the device shows Resume ([05 – S-02](05-web-ui.md#s-02-room-detail)).

> **Decided ([OQ-025](open-questions.md#oq-025), 2026-11-21):** the room policy is the default end condition for app, entity and external overrides, and an app change may pick its own end with the optional `end` parameter (MVP). Boost keeps its fixed duration and reconciled overrides stay `until_next_block`.

### No revert policy

Heatwise never reverts a change it attributes to a person: physical valve controls always work while HA runs as well as when it is down ([DC-10](design-constraints.md#dc-10), now unconditional). Only changes that can reliably be attributed to Tado itself are re-asserted ([Tado-originated changes](#tado-originated-changes)); when attribution is uncertain, the change is treated as manual. The [DC-9](design-constraints.md#dc-9) soft-child-lock policy was dropped ([OQ-026](open-questions.md#oq-026)).

A household that needs to block the dial can use Tado's hardware Child Lock at the device; this is the user's own option, and it is widely used ([OQ-050](open-questions.md#oq-050)). Whether it also blocks HomeKit writes is Unverified, so [HV-14](08-hardware-tado-homekit.md#hv-14-child-lock-and-homekit-writes) is a required commissioning test that must pass before the first release in which Heatwise controls a room with Child Lock on ([08 – Tado app settings, item 8](08-hardware-tado-homekit.md#tado-app-settings)).

> **Decided ([OQ-026](open-questions.md#oq-026), 2026-11-21):** the soft-child-lock revert policy is removed ([DC-9](design-constraints.md#dc-9) amended); the room policy enum is `until_next_block`, `fixed_duration`, `until_resumed`, and the [DC-10](design-constraints.md#dc-10) rule that physical valve controls always work holds unconditionally.

### Policy state diagram (external change handling)

```mermaid
stateDiagram-v2
    [*] --> Following
    Following --> Debouncing: external candidate
    Debouncing --> Following: final value = last commanded or = E (no-op)
    Debouncing --> Reasserting: Tado fallback recognised
    Reasserting --> Following: E written
    Debouncing --> Override: burst active (reconciled, until next block, any policy)
    Debouncing --> Override: policy until_next_block / fixed_duration / until_resumed
    Override --> Following: end condition
```

---

## External-change detection

[DC-9](design-constraints.md#dc-9): track the last commanded setpoint and when (echo window), use HA context IDs, and debounce dial turns (~10 s). This section combines the three into one deterministic classifier.

### Facts the classifier relies on

| Fact | Status |
|---|---|
| A service call's context is applied to the target entity, and any state the entity writes within `CONTEXT_RECENT_TIME_SECONDS = 5` s carries that context. | Verified ([entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), [service.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/service.py), accessed 2026-11-21) |
| HomeKit Controller writes the commanded value to HA state optimistically and synchronously inside the service call, so the echo carries **our** context and arrives before a `blocking=True` call returns. | Verified, Medium (code read) ([HA homekit_controller climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), [aiohomekit pairing.py](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21) |
| Later identical values (HAP confirmation, poll) produce no state change. | Verified ([aiohomekit model](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/model/__init__.py), accessed 2026-11-21) |
| Device-originated changes get a fresh context with no `user_id` and no `parent_id`, **except** within 5 s of any service call on that entity, when they inherit that call's context. | Verified ([08 – Context behaviour](08-hardware-tado-homekit.md#context-behaviour)) |
| Changes by other HA users or automations carry their own contexts (`user_id` or `parent_id` set). | Verified ([core.py](https://github.com/home-assistant/core/blob/dev/homeassistant/core.py), accessed 2026-11-21) |
| `generic_thermostat` detects manual changes by comparing the new state's context ID with the ID of the context it created last, and acknowledges the blind spot inside the context window. | Verified ([generic_thermostat climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/generic_thermostat/climate.py), accessed 2026-11-21) |
| A Tado revert after a setpoint on an Off room arrived about 7 s after the write in one log, i.e. outside the 5 s window. | Verified, Low (single log, secondary) ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21) |
| Latency from a dial turn to HA, and whether dial turns produce intermediate values, are Unverified. | [HV-10](08-hardware-tado-homekit.md#hv-10-echo-latency-and-context) |

> **Flag ([OQ-016](open-questions.md#oq-016): Context-window misattribution):** [DC-9](design-constraints.md#dc-9) says device-originated changes arrive with a different, user-less context. That is only true outside the 5 s window after a service call ([entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), accessed 2026-11-21). Recommendation (adopted below): context is one signal among three. A state counts as an echo only if its context is the integration's **and** its value matches the commanded value; an own-context state with a different value is routed to write verification or treated as external. Measure timings in [HV-10](08-hardware-tado-homekit.md#hv-10-echo-latency-and-context). These defaults were accepted on 2026-11-22; the timings are tuned from HV-10 during MVP development.

### Per-zone tracking

For each zone the engine keeps:

- `last_cmd` = (mode, target, instant, reason) of the last command sent, persisted ([04 – zone_state map](04-ha-integration.md#zone_state-map)), and set **before** the service call so the synchronous echo can be matched.
- `own_ctx` = the IDs of the last 32 contexts the integration created for this zone, kept at most 10 min (runtime only).
- `verify_until` = instant until which the zone is in its write-verification window (`detection.verify_delay_s` after the last write).
- `pre_write` = the zone's accepted (mode, target) just before the last write (runtime only), used to tell a failed or reverted write from a dial turn inside the verification window.
- `accepted` = the last accepted (mode, target) after filtering.

Only changes of `hvac_mode` or target temperature are classified. Changes of `current_temperature`, humidity or `hvac_action` only update readings.

### Classification table

Applied to every filtered state update whose (mode, target) differs from `accepted`. "Match" = the value matches `last_cmd` within `detection.setpoint_tolerance_c`.

| # | Context | Value vs `last_cmd` | Timing | Classification | Action |
|---|---|---|---|---|---|
| C1 | Zone inside settle window, or value failed the plausibility filter | any | — | **Ignored** | None |
| C2 | ID ∈ `own_ctx` | Match | any | **Echo** | Update `accepted` |
| C3 | ID ∈ `own_ctx` | Mismatch | now < `verify_until` | **Write deviation** | Hand to [write verification](#verification-and-retry) (for example the Off-state revert), not to policy |
| C4 | ID ∈ `own_ctx` | Mismatch | now ≥ `verify_until` | **External candidate** (`device`) | Start/extend debounce |
| C5 | ID ∉ `own_ctx`, `user_id` and `parent_id` empty | Match | ≤ `detection.echo_window_s` after `last_cmd.at` | **Late echo** | Update `accepted` |
| C6 | ID ∉ `own_ctx`, empty user/parent | Match | > echo window | **Return to commanded** | Update `accepted`; cancel any pending candidate for this zone |
| C7 | ID ∉ `own_ctx`, empty user/parent | Mismatch | now < `verify_until` | **Write deviation** | Hand to write verification (a Tado revert ~7 s after a write lands here) |
| C8 | ID ∉ `own_ctx`, empty user/parent | Mismatch | now ≥ `verify_until` | **External candidate** (`device`) | Start/extend debounce |
| C9 | ID ∉ `own_ctx`, `user_id` or `parent_id` set | Mismatch | any | **External candidate** (`ha_user` if `user_id`, else `ha_automation`) | Start/extend debounce |
| C10 | ID ∉ `own_ctx`, `user_id` or `parent_id` set | Match | any | **No-op** | Update `accepted` |

Notes:

- A zone with no `last_cmd` (never written, e.g. just added) treats every change as "mismatch" from C4/C8/C9.
- **Write deviation (C3, C7) is limited to values a failed write produces:** inside the verification window, a mismatching value is a write deviation only if it is Off (the Off-state revert) or equals `pre_write` (the write did not take). Any other mismatching value, for example a dial turn that lands within `detection.verify_delay_s` of a routine lease renewal, is an external candidate (C4/C8), so write verification does not revert it. A dial turn to Off inside the window remains indistinguishable from the Off-state revert and is retried once (documented blind spot, see the flag above).
- The integration's own contexts are standard ULID contexts; no marker is encoded in the ID (non-ULID IDs may not be stored faithfully by the recorder). Verified, Medium ([research 7.11](research/ha-internals.md#711-context-handling-and-changed-by-us-vs-externally)).

### Debounce

- Candidates are debounced **per room**: each candidate (re)starts a timer of `detection.debounce_s` (default 10 s, from [DC-9](design-constraints.md#dc-9)). When the timer expires without further candidates for the room, the **final** value of each changed zone is taken.
- Intermediate dial values (19.5 → 20 → 20.5) therefore produce one decision. The UI applies a similar 1 s debounce to its own steps ([05 IR-03](05-web-ui.md#control-and-commands)).
- A zone becoming unavailable during the debounce cancels that zone's candidate.
- Multi-zone rooms: if several zones changed, the room's decision uses the zone whose change was **latest**. If [HV-08](08-hardware-tado-homekit.md#hv-08-multi-device-room-sync) shows that Tado propagates one valve's change to its siblings, sibling updates with the same value inside the debounce window are part of the same change and are not propagated back.

### Decision after debounce

```
on debounce expiry for room R:
    for the latest changed zone z with final value v:
        if v matches z.last_cmd:            done (returned to commanded)
        E = effective_target(R, now)
        if v matches E:                     accept silently (OV-2); done
        if tado_fallback(z, v, now):        re-assert: write E to z (reason tado_fallback_reassert)
                                            notice tado_fallback_reasserted; done
        if burst active:                    create override(R, source=reconciled, sub_source=burst,
                                                            target=v, end=until_next_block)
                                            no write; done                  # any room policy
        if R.window episode is open:        mark episode suppressed (D2)
        create override(R, source=external, sub_source=<from classification>,
                        target=v, end = end per R.policy)
        propagate v to the other zones of R (reason override_propagate)
```

Matching (`v matches …`) uses the zone's effective Off representation ([Terms and notation](#terms-and-notation)).

Mode changes are handled the same way: a device turned to Off (dial or Tado app) is an external change to target Off; a device turned from Off to heat while *E* is Off is an external change to the new numeric target.

```mermaid
sequenceDiagram
    autonumber
    actor P as Person at valve
    participant Z as Zone (climate entity via HomeKit)
    participant D as Detector
    participant EN as Engine
    P->>Z: turn dial 21 → 21.5 → 22
    Z->>D: state 21.5 (fresh user-less context)
    D->>D: C8 external candidate, start 10 s debounce
    Z->>D: state 22
    D->>D: restart debounce
    Note over D: 10 s quiet
    D->>EN: room R, zone z, final 22
    EN->>EN: 22 ≠ last_cmd, ≠ E, not Tado fallback
    EN->>EN: create override (external, device, until next block)
    EN->>Z: write 22 to sibling zones (own context)
    EN-->>EN: push room_state "Manual – set on device"
```

<a id="tado-originated-changes-p15"></a>
### Tado-originated changes

Tado itself changes setpoints in several situations that arrive as external changes: lease expiry after missed renewals, the Offline Smart Schedule after an internet loss, discarding offline changes on reconnect, Tado's own open-window shut-off if left enabled, and Tado-app Quick Actions. Verified (mechanisms) ([08 – Limitations L13](08-hardware-tado-homekit.md#limitations), [Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21). Under the default policy of [DC-9](design-constraints.md#dc-9) they would all become "Manual – set on device" and Heatwise would stop asserting its schedule.

`tado_fallback(z, v, t)` is true only when `detection.tado_fallback_detection` is on, the zone's profile is `tado_homekit`, and **one** of these holds:

| Rule | Condition | Meaning |
|---|---|---|
| TF-1 Lease lapse | `lease.mode` ∈ {`renew_same`, `renew_nudge`}, **and** at least one renewal of the zone has failed, or was skipped because the zone was unavailable, since `z.last_write_ok_at` (`consecutive_failures > 0` or `dirty`), **and** `t ≥ z.last_write_ok_at + lease.timer_min − 5 min`, **and** the room has a fallback schedule and `v` equals its target at `t` (within tolerance) | Tado's timer expired after missed renewals and Tado returned to its fallback schedule |
| TF-2 Known fallback value | The room has a fallback schedule, `v` equals its target at `t` (within tolerance), **and** `t` is within ±5 min of a fallback-schedule boundary **or** of `z.last_write_ok_at + lease.timer_min` | Tado applied its own block |
| TF-3 Burst | A burst is active (below) and TF-2's value condition holds (without the timing condition) | Offline Smart Schedule / reconnect discard |

TF-1 never applies in `aligned` or `disabled` mode, and never while renewals are succeeding: there a numeric change after a long quiet period is a genuine dial turn or Tado-app change and follows the room policy ([DC-9](design-constraints.md#dc-9)). In those modes only TF-2 and TF-3 apply.

**Re-assert only on reliable attribution.** Every rule requires the value to equal the recorded fallback-schedule target (within tolerance) **and** a Tado-specific timing condition (lease lapse, fallback boundary, or burst). Consequences:

- **Without a recorded fallback schedule nothing is re-asserted:** every Tado-originated change is handled as a manual change under the room policy. This is a documented limitation; the [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings) checklist (item 2) already requires entering the fallback schedule (or enabling the mirror).
- **When attribution is uncertain** (any condition not met), the change is always treated as manual.
- **Residual risk:** a person who dials exactly the fallback value at a Tado boundary (or near lease expiry after a failed renewal) is re-asserted to *E*.
- **Tado's own open-window shut-off** is not covered by any TF rule, and no rule is added for it ([OQ-050](open-questions.md#oq-050)). Tado open-window detection may stay on until Heatwise's window handling ships (P3, [08 – Tado app settings, item 3](08-hardware-tado-homekit.md#tado-app-settings)); until then a Tado shut-off reaches Heatwise as a device change and is handled like any external change (room policy, "Manual – set on device"), unless [HV-17](08-hardware-tado-homekit.md#hv-17-tado-open-window-interplay) shows it can be recognised reliably.

When `tado_fallback` is true the change is **re-asserted**: *E* is written back (heat first, then setpoint, per [Write rules](#write-sequence)), no override is created, and a notice is emitted.

**Burst detection (should).** HA cannot observe whether the bridge has internet ([10 – FM-04](10-resilience-and-backup.md#failure-modes)). As a best-effort signal, if within 2 minutes at least half of all `tado_homekit` zones (and at least two) produce external candidates, a **burst** is declared for 3 minutes. During a burst, external changes that do not satisfy TF-3 are handled as reconciliation (`reconciled` override, sub-source `burst`, `until_next_block`, no write) instead of the room policy, so a Tado-wide event is not held as a `fixed_duration` or `until_resumed` override. The app shows the reason ("Manual – found on device"). This also covers the "run reconciliation when the bridge regains internet" request from [08 – Offline behaviour summary](08-hardware-tado-homekit.md#offline-behaviour-summary).

> **Decided ([OQ-028](open-questions.md#oq-028), 2026-11-21):** burst handling is kept with a 3-minute burst hold (2-minute detection window) and the reason shown in the app; during a burst a `fixed_duration` or `until_resumed` room ends such an override at the next block instead. Validate the burst threshold with [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up).

> **Decided ([OQ-010](open-questions.md#oq-010), 2026-11-21):** a Tado-originated change is re-asserted only when it can reliably be attributed to Tado: every TF rule (TF-1 included) requires the value to equal the recorded fallback target plus a Tado-specific timing condition; without a recorded fallback schedule, or when uncertain, the change is manual. Tado-app Quick Actions and per-change durations stay user overrides ([08 – Tado app settings, item 10](08-hardware-tado-homekit.md#tado-app-settings)); validate with [HV-06](08-hardware-tado-homekit.md#hv-06-timer-expiry-hands-control-back-to-tado) and [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up).

> **Flag ([OQ-015](open-questions.md#oq-015): Internet down, HA up):** with the Timer setting, an internet outage may hand Tado rooms to the Offline Smart Schedule while HA keeps writing, and Tado discards changes made offline on reconnect ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21). HA cannot see the bridge's internet status. Recommendation: keep lease renewals running; rely on TF-1/TF-3 and burst handling; accept that behaviour is uncertain until [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up); [10 – FM-04](10-resilience-and-backup.md#failure-modes) documents the failure mode. This best-effort approach was decided on 2026-11-22 (no extra internet-loss signal); the question stays open until HV-13 has run.

### Detector state per zone

```mermaid
stateDiagram-v2
    [*] --> Unavailable
    Unavailable --> Settling: entity becomes available
    Settling --> Steady: settle_s elapsed → reconnect baseline (Reconciliation)
    Steady --> Verifying: integration writes (last_cmd set, own context)
    Verifying --> Steady: verify_delay_s elapsed and state matches
    Verifying --> Verifying: deviation (Off or pre_write) → retry once
    Verifying --> Candidate: other mismatching value (e.g. dial turn)
    Verifying --> Steady: retry failed → write_failed notice
    Steady --> Candidate: C4 / C8 / C9
    Candidate --> Candidate: further candidate (debounce restarts)
    Candidate --> Steady: debounce expired → decision
    Candidate --> Steady: C6 return to commanded
    Steady --> Unavailable: unavailable / unknown
    Verifying --> Unavailable: unavailable / unknown
    Candidate --> Unavailable: unavailable / unknown (candidate cancelled)
    Settling --> Unavailable: unavailable again
```

---

## Lease pattern

[DC-9](design-constraints.md#dc-9) and [ADR-012](adr/ADR-012-lease-pattern.md): Tado treats every HomeKit setpoint as Manual Control. With Tado's per-room "Manual Control on the tado° device" duration set to a **Timer** (2 h), each write starts a **lease**; Heatwise renews it before it expires; if HA dies, Tado returns to its fallback schedule when the timer ends.

### Assumptions and evidence

| Assumption | Status | Test |
|---|---|---|
| Every HomeKit change is Tado Manual Control | Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21) | — |
| HomeKit writes get the room's configured Timer termination | Verified only indirectly ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21); a secondary report says the server applies a "remembered" termination that a Tado-app per-change duration can change ([tado_ce discussion #219](https://github.com/hiall-fyi/tado_ce/discussions/219?sort=new), secondary, accessed 2026-11-21) | [HV-02](08-hardware-tado-homekit.md#hv-02-timer-applied-to-homekit-writes), [HV-05](08-hardware-tado-homekit.md#hv-05-tado-app-per-change-duration-inheritance) |
| Re-sending the **same** value restarts the timer | **Unverified**; and a same-value write produces no HA state change, so HA cannot observe renewal ([08 – Limitations L12](08-hardware-tado-homekit.md#limitations)) | [HV-03](08-hardware-tado-homekit.md#hv-03-same-value-re-send-renews-the-timer) |
| Writing a different value restarts the timer | Unverified | [HV-04](08-hardware-tado-homekit.md#hv-04-different-value-write-renews-the-timer) |
| Timer expiry hands control back to Tado and HA sees the change | Unverified | [HV-06](08-hardware-tado-homekit.md#hv-06-timer-expiry-hands-control-back-to-tado), [HV-12](08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback) |
| The Timer setting also lets the Offline Smart Schedule take over after an internet loss | Verified ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21) | [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up) |

> **Flag ([OQ-002](open-questions.md#oq-002): Lease renewal unverified on hardware):** [DC-9](design-constraints.md#dc-9) assumes (a) Tado applies the per-room Timer to HomeKit writes and (b) re-sending the current target renews it. (a) is supported only indirectly by Tado's help article and (b) by no source ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). Recommendation: keep the decision; run the tests during MVP development on a prototype integration and build against the default `renew_same` (decided 2026-11-22); make [HV-02](08-hardware-tado-homekit.md#hv-02-timer-applied-to-homekit-writes) and [HV-03](08-hardware-tado-homekit.md#hv-03-same-value-re-send-renews-the-timer) a release gate (the selected mode's tests must pass, with results logged, before the first release that relies on the lease); ship the three renewal strategies below (`renew_same`, `renew_nudge` if HV-04 passes, `aligned` = the [DC-9](design-constraints.md#dc-9) fallback if HV-02 fails) and select one per the outcome of the tests (decision tree in [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)). `renew_nudge` (two writes per renewal, a brief non-target value) was accepted on 2026-11-21, and `disabled` is never used on Tado zones; the question stays open until HV-02, HV-03 and HV-04 have run.

### Lease modes

`lease.mode` ([04 – settings](04-ha-integration.md#settings-object)) applies to zones with profile `tado_homekit`. Zones with profile `generic` are never renewed (their failsafe is brand-specific, [08 – Hardware-agnostic requirements](08-hardware-tado-homekit.md#hardware-agnostic-requirements)).

| Mode | When to use | Renewal write | Tado room setting required |
|---|---|---|---|
| `renew_same` (default) | HV-02 and HV-03 pass | Re-send the zone's current *E* unchanged (heat + setpoint, or Off) | Timer = `lease.timer_min` |
| `renew_nudge` | HV-02 passes, HV-03 fails, HV-04 passes | Write *E* − `lease.nudge_delta_c` (or + delta if that would fall below the zone minimum), wait `lease.nudge_hold_s`, then write *E*. Downward first so the nudge never creates a heat demand. While the room is Off, the zone's effective Off representation is the frost setpoint (heat + `frost_protection_temp`, nudged the same way), because an Off cannot be nudged ([Terms and notation](#terms-and-notation)). | Timer = `lease.timer_min` |
| `aligned` ([DC-9](design-constraints.md#dc-9) fallback) | HV-02 fails (Timer not applied to HomeKit writes), or HV-04 fails as well | **No renewals.** Block-transition writes are delayed by `lease.aligned_write_delay_s` (default 120 s) so that Tado's own block change lands first and then the integration's value | "Until next automatic change", **and** Tado's fallback schedule has **identical** boundaries (15-min grid) and, ideally, the same temperatures as Heatwise's; the fallback schedule is also recorded in Heatwise (`kind = fallback`) ([08 – Tado app settings, item 2](08-hardware-tado-homekit.md#tado-app-settings)) |
| `disabled` | Non-Tado hardware, or no failsafe is wanted | None | — |

In `aligned` mode Tado ends Heatwise's Manual Control at each of its own target-changing blocks ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21). With identical boundaries and equal temperatures, the value Tado applies equals *E* and is accepted silently (OV-2); where the temperatures differ, TF-2 recognises it (if the fallback schedule is recorded, [08 – Tado app settings, item 2](08-hardware-tado-homekit.md#tado-app-settings)) and *E* is re-asserted. If HA dies, Tado returns to its schedule at its next block with a different temperature.

### Renewal schedule

- Each zone has its own lease clock. **Any** successful write to the zone (transition, override, renewal) restarts it: `lease_due_at = last_write_ok_at + lease.interval_min − jitter(zone)`.
- `jitter(zone)` is a deterministic per-zone offset in [0, `lease.jitter_min`] derived from a hash of the `entity_id`, so zones of a house are spread out and do not all renew in the same second. All renewals still go through the global write queue ([Write rules](#queue-pacing-and-budgets)).
- Defaults: timer 120 min, interval 90 min, jitter 0–5 min, so renewal happens 30–35 min before expiry, leaving room for retries.
- Constraint (validated by 04): `interval_min ≤ timer_min − 20`. The timer value must equal what the user configured in the Tado app ([08 – Tado app settings, item 1](08-hardware-tado-homekit.md#tado-app-settings)).
- Renewal continues in every state, including Off blocks, global Off, Away and window Off: otherwise Tado would revert to its fallback schedule and possibly heat an empty or ventilated room.
- Zones with frequent transitions rarely need explicit renewals.
- Renewals reassert heat ([Write rules](#write-sequence)): on `tado_homekit` zones a numeric renewal always sends `set_hvac_mode: heat` before the setpoint ([08 flag Tado Off-state revert](08-hardware-tado-homekit.md#tado-off-state-revert)).

### Renewal is not an external change

- Renewal writes are made like every other write: `last_cmd` is updated before the call and the call uses an integration-created context, so any echo is classified C2/C5.
- A same-value write produces no HA state change at all, so there is nothing to classify ([08 – Mode and write semantics](08-hardware-tado-homekit.md#mode-and-write-semantics)).
- `renew_nudge` produces two echoes (nudge, restore), both own-context matches of the respective `last_cmd` (C2). The nudge value is never shown in the UI.

### Renewal failure

| Situation | Behaviour |
|---|---|
| Service call fails or times out | Retry per [Write rules](#verification-and-retry): after 30 s, 2 min, 5 min, then every 10 min until the lease would have expired. `consecutive_failures` +1 per failed attempt series. |
| Zone unavailable at renewal time | No write; mark `dirty`. When the zone returns, reconnect handling compares and then renews or writes *E* ([Reconciliation](#reconnect)), which restarts the lease. |
| `consecutive_failures ≥ lease.failure_issue_after` | Repairs issue `lease_renewal_failing_<entity_id>`, notice `lease_failing` ([04 – Repairs](04-ha-integration.md#repairs)). |
| Now > `last_write_ok_at + timer_min` (lease possibly lapsed) | Expect Tado to return to its fallback schedule. If the resulting value equals the recorded fallback target, TF-1 recognises it and *E* is re-asserted with the next successful write; otherwise (no recorded fallback schedule, or a different value) it is handled as a manual change. |

### Lease state per zone

```mermaid
stateDiagram-v2
    [*] --> Fresh: successful write (any reason)
    Fresh --> Due: lease_due_at reached
    Due --> Fresh: renewal succeeded
    Due --> Retrying: renewal failed / zone unavailable
    Retrying --> Fresh: retry succeeded / zone back and written
    Retrying --> AtRisk: failure_issue_after reached (Repairs issue)
    AtRisk --> Fresh: write succeeded (issue cleared)
    Retrying --> Lapsed: last_write_ok_at + timer passed
    AtRisk --> Lapsed: last_write_ok_at + timer passed
    Lapsed --> Fresh: write succeeded (Tado change re-asserted via TF-1)
```

---

## Presence and away

Presence comes only from paired phones' geofence transition events and status messages ([06 – Geofence event payload](06-android-app.md#geofence-event-payload)). Events reach this logic only after HMAC verification and the API-version check (bodies carry the negotiated `api_version`, [11 – Compatibility rule](11-updates-and-versioning.md#compatibility-rule)) ([04 – Handler pipeline](04-ha-integration.md#handler-pipeline), [07](07-auth-and-networking.md#verification-procedure)). Only enter/exit transitions change a phone's state; `status` messages carry health but no ring state ([DC-5](design-constraints.md#dc-5)). Phase P2.

### Home Assistant person source

> **Decided ([ADR-021](adr/ADR-021-ha-person-presence-source.md), 2026-12-08):** the first presence source is Home Assistant `person` entities and zones. The phone-webhook source below (rings, events, staleness, [ADR-008](adr/ADR-008-two-ring-geofencing.md)) is **deferred, not rejected**. Per-participant state is produced by a pluggable source (`presence.source`, only `ha_person` today); everything downstream (house aggregation, `auto_mode`, manual hold, arrival lift, away targets) is unchanged.

Participants are `presence.participants` (`person.*` entity IDs). Each person's HA state maps to the same four per-participant states used by [Per-phone states](#per-phone-states):

| HA person state | Participant state |
|---|---|
| `home` | `home` |
| the name of `presence.approach_zone`, reached after the participant was `away` | `approaching` until the person reaches `home`, leaves the approach zone, or `presence.approach_timeout_min` elapses (then `away`) |
| `not_home`, or any other zone name | `away` |
| `unknown`, `unavailable`, or the entity is missing | `unknown` (excluded from house presence) |

A person who is in the approach zone without having been away (for example Heatwise just started) is `away`, not `approaching`: arrival needs a transition. With no `approach_zone` configured the `approaching` state never occurs. Participants whose entity is missing or offline are excluded rather than counted as home, so an offline phone does not block automatic Away; with no usable participant house presence is `unknown` and no automatic mode change happens. There is no event timing or staleness logic for this source: HA state changes are applied as they arrive, and the timeout above is the only timer.

### Per-phone states

| State | Meaning | Counts as |
|---|---|---|
| `home` | Inside the home ring | home |
| `approaching` | Entered the approach ring recently and not yet home | arriving |
| `away` | Outside the home ring | away |
| `unknown` | No reliable information (never reported, silent longer than `presence.phone_stale_h`, geofencing unavailable) | excluded |

The phone's `device_tracker` reports `in_zones = ["zone.home"]` for `home`, `[]` for `away`/`approaching`, and is unavailable for `unknown` ([04 – Phone presence entity](04-ha-integration.md#phone-presence-entity-p9)).

### Event timing: skew, staleness and ordering

Each `geofence` body carries `occurred_at` (device time of the transition), `sent_at` (device time of this request; re-set on every retry), optionally `confirmed_at` (dwell confirmation of an exit), `seq` (per-device counter), `event_id` (idempotency key) and `origin` (`transition` or `resync`) ([06](06-android-app.md#transition-event-type--geofence)).

**Clock-skew correction.**

```
received   = server time when the request arrived
skew       = received − sent_at                      # phone clock offset + network transit
if |skew| > 600 s:  skew = 0; clock_suspect = true    # the HMAC window (±300 s, 07) normally prevents this
occurred   = min(occurred_at + skew, received)
confirmed  = min(confirmed_at + skew, received)  if confirmed_at present
age        = received − (confirmed if present else occurred)
```

- Transit time makes the correction slightly favour freshness; at seconds this is negligible against thresholds of minutes.
- For exits that went through the dwell delay, **age is measured from `confirmed_at`**: the dwell is a deliberate delay, not staleness. The **state change is dated `occurred_at`** (the person left at that time).

**Idempotency and ordering.**

1. `event_id` already in `presence.recent_event_ids` → **duplicate** (acknowledged, not applied).
2. `seq ≤ devices.last_seq` → **duplicate** (07 treats a repeated sequence as a duplicate; the phone delivers in order). `seq` resets only on re-pairing, when `last_seq` is reset too.
3. `seq > last_seq + 1` → events were lost (e.g. the phone's queue cap); log the gap, then continue.
4. `occurred < presence.last_applied.occurred_at` → **superseded** (recorded, not applied).
5. Stale per the table below → **stale** (recorded only: store `event_id` and `seq`; no state change, `last_applied` unchanged).
6. Otherwise apply the transition table; store `event_id`, `seq`, `last_applied`.

**Staleness thresholds (single owner).**

| Event | Acted on if | If older (stale) |
|---|---|---|
| approach `enter`, `origin = transition` | `age ≤ presence.approach_max_age_min` (default **10 min**, range 2–30) and not `clock_suspect` | Recorded; no `approaching`, no arrival lift, no preheat ([DC-5](design-constraints.md#dc-5): a late "arrived" must not trigger preheat) |
| approach `enter`, `origin = resync` | Never triggers `approaching` (a re-registration after a reboot near home is not an arrival) | — |
| home `enter` | `age ≤ presence.event_max_age_h` (default **6 h**, range 1–48) | Recorded only |
| home `exit` | `age ≤ presence.event_max_age_h` | Recorded only |
| approach `exit` | `age ≤ presence.event_max_age_h` | Recorded only |
| any event with `origin = resync` | Same as the corresponding `transition` event (except approach `enter`) | — |

**Stale events are never acted on** ([DC-5](design-constraints.md#dc-5): the integration discards stale events). A stale event never changes the phone's state, even when it contradicts it. Unreliable phones are handled by the silence rule (`presence.phone_stale_h`) and by `status` health reports below.

### Transition table (fresh events)

| Current state | home `enter` | home `exit` | approach `enter` (fresh, transition) | approach `exit` |
|---|---|---|---|---|
| `unknown` | home | away | approaching | away |
| `away` | home | away (no-op) | approaching | away (no-op) |
| `approaching` | home | away | approaching (deadline extended) | away |
| `home` | home (no-op) | away | home (ignored) | away (home exit was lost) |

Entering `approaching` sets `approach_deadline = received + presence.approach_timeout_min` (default 60 min). When the deadline passes without a home `enter`, the phone returns to `away` (approach ring passes on the motorway, work inside the approach ring). This makes approach-triggered behaviour best effort.

### Other inputs

- **`status` messages** ([06 – Webhook message types](06-android-app.md#webhook-message-types)) update `last_seen_at` and `health`. They carry no ring state and never set `home`, `approaching` or `away` from location data.
  - `geofencing = unavailable` → phone `unknown`.
  - A phone that is `unknown` only because geofencing was unavailable or because it was silent returns, on its next healthy `status`, to the state of its `last_applied` event (`approaching` returns as `away`; a phone with no `last_applied` stays `unknown`). Any transition the phone missed meanwhile arrives as a `geofence` event: either from its queue, or with `origin = resync` after the phone re-registers its fences and finds a state that differs from the one it last reported ([06 – Ring state machine](06-android-app.md#ring-state-machine-per-phone-per-ring)). Those events are applied by the tables above.
- **Silence:** a phone whose `last_seen_at` is older than `presence.phone_stale_h` (default 36 h, at least twice the phone's status interval of 12 h, [06](06-android-app.md#webhook-message-types)) becomes `unknown`, and Repairs issue `phone_stale_<device_id>` is raised.
- **Revoked** devices and devices with `counts_for_presence = false` are excluded.

```mermaid
stateDiagram-v2
    [*] --> Unknown: paired / activated
    Unknown --> Home: fresh home enter (transition or resync) / healthy status, last_applied home
    Unknown --> Away: fresh home exit / approach exit (transition or resync) / healthy status, last_applied away or approaching
    Unknown --> Approaching: fresh approach enter (transition)
    Away --> Approaching: fresh approach enter (transition)
    Away --> Home: fresh home enter
    Approaching --> Home: fresh home enter
    Approaching --> Away: fresh approach exit / home exit / approach_timeout
    Home --> Away: fresh home exit (after dwell) / approach exit
    Home --> Unknown: silent > phone_stale_h / geofencing unavailable
    Away --> Unknown: silent > phone_stale_h / geofencing unavailable
    Approaching --> Unknown: silent > phone_stale_h / geofencing unavailable
```

### House presence

```
participating = active devices with counts_for_presence and state != unknown
if no active device counts for presence:      house = unknown
elif any participating phone is home:          house = home
elif any participating phone is approaching:   house = arriving
elif participating is non-empty:               house = away       # all participating phones away
else:                                          house = unknown    # every phone unknown
```

`unknown` phones are excluded rather than counted as home, so a dead or uninstalled phone does not block automatic Away forever; the stale-phone Repairs issue tells the admin.

> **Decided ([OQ-037](open-questions.md#oq-037), 2026-11-21):** unknown (silent) phones are excluded from house presence, Repairs issue `phone_stale_<device_id>` is raised, and `presence.phone_stale_h` is tunable; a silent phone at home can therefore let the house go Away. Guest/no-phone presence is Backlog ([DC-4](design-constraints.md#dc-4)).

### Global mode automation

- Presence changes the global mode only when `presence.auto_mode` is on and the mode is not Off. Presence never changes Off.
- On a change of house presence:
  - to `home` → mode Home (`mode_source = presence`);
  - to `away` → mode Away (`mode_source = presence`);
  - to `arriving` or `unknown` → no mode change. While arriving, the arrival lift applies if the current Away came from presence ([Effective target computation](#pseudocode)).
- **Manual Home/Away** from the app, the select/switch entity or a native action sets `mode_source = manual`. It holds until the next change of house presence **between `home` and `away`** (changes to or from `arriving`/`unknown` do not end it). Examples: a manual Away set while everyone is still home holds until the last person leaves (then presence agrees) and ends when someone returns; a manual Home set while everyone is away (guest without a phone) holds until someone arrives home or, after that, everyone leaves again.
- A manual Away is never lifted by approach events (D4).
- Away clears overrides per the [mode transition table](#global-mode-transitions-and-overrides), whichever source set it.
- Away target per room: `rooms[].away_temp`, else `general.away_temp_default` (default 16 °C); rooms with `presence_enabled = false` ignore Away. A block with `respect_presence = false` ignores Away: row 4 is skipped while that block is active and the scheduled target applies (reason `schedule`; an Off block stays Off). Overrides and global Off are unaffected. Guest mode is Backlog ([03 §8](03-tado-app-analysis.md#8-homeaway-geofencing-and-preheat-before-arrival)).

```mermaid
stateDiagram-v2
    [*] --> Home
    Home --> Away: house presence → away (auto) / manual Away
    Away --> Home: house presence → home (auto) / manual Home
    Away --> AwayArriving: house presence → arriving and mode_source = presence
    AwayArriving --> Home: someone home (home enter)
    AwayArriving --> Away: approach timeout / approach exit
    Home --> Off: manual Off
    Away --> Off: manual Off
    AwayArriving --> Off: manual Off
    Off --> Home: manual Home
    Off --> Away: manual Away
```

### Approach lead time

Android geofence alerts usually arrive in under 2 min, 2–3 min under background limits and up to about 6 min after a long stationary period. Verified ([Android: create and monitor geofences](https://developer.android.com/develop/sensors-and-location/location/geofencing), accessed 2026-11-21). At urban speeds a 2 km approach ring can fire only minutes before arrival.

> **Decided ([OQ-036](open-questions.md#oq-036), 2026-11-21):** the approach ring defaults to 5 km, configurable 2–20 km (`presence.rings.approach_radius_m`); the arrival lift is best effort and ends after `presence.approach_timeout_min` without a home `enter`.

---

## Window handling

Phase P3. The integration turns a room's zones Off while a window contact reports open ([DC-8](design-constraints.md#dc-8)) and restores the effective target when it closes. Tado's own open-window detection must be disabled in the Tado app when Heatwise window handling is enabled ([08 – Tado app settings, item 3](08-hardware-tado-homekit.md#tado-app-settings)); with Auto-Assist, a Tado shut-off would otherwise appear here as an external change. Verified ([Tado: Open Window Detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), accessed 2026-11-21).

Until P3 ships (MVP and P2), Tado's open-window detection may stay on ([OQ-050](open-questions.md#oq-050)). Tado's own window shut-off then reaches Heatwise as a device change and is handled as an external change under the room policy ("Manual – set on device"), unless [HV-17](08-hardware-tado-homekit.md#hv-17-tado-open-window-interplay) shows it can be recognised reliably. No TF rule is added for it ([Tado-originated changes](#tado-originated-changes), [OQ-010](open-questions.md#oq-010)).

### Rules

- **WIN-1 Inputs:** `rooms[].sensors.window_contacts` (binary sensors). The room's contact state is **open** if any contact is `on`, **closed** if all are `off`. A contact that is `unavailable`/`unknown` counts as closed (fail towards heating, so a broken sensor cannot leave a room cold); after 30 min Repairs issue `window_sensor_unavailable_<room_id>` is raised.
- **WIN-2 Open delay:** contact open → state `open_pending`; if it stays open for `window.open_delay_s` (default 60 s) → state `open`, *E* becomes Off (precedence rule 1), the zones are written Off ([Off writes](#off-writes)). A window closed before the delay ends causes nothing.
- **WIN-3 Close delay:** contact closed → `close_pending`; after `window.close_delay_s` (default 30 s) → `closed`, *E* is recomputed and written with the full heat-first sequence (`set_hvac_mode: heat`, then setpoint, then verify). Reopening during the close delay returns to `open` without writes.
- **WIN-4 Maximum Off:** if `window.max_off_min` > 0 and the room has been `open` that long, the episode is **suppressed** (heating resumes) and notice `window_timeout` is emitted; suppression lasts until the contact closes and reopens. Default 0 = no limit (contacts know the window is still open; the device keeps its frost protection).
- **WIN-5 Overrides:** a window episode does not end or pause override timers. An override still active at close applies again (D2).
- **WIN-6 External change during the episode** (dial turned up with the window open): the episode becomes **suppressed** and the change is handled as a normal external change (override per policy). App overrides and boost do not suppress (D2).
- **WIN-7 Lease:** the Off written for the window is Manual Control on Tado like any write; the lease is renewed for Off as well ([Lease pattern](#renewal-schedule)), so Tado does not return to a heating fallback schedule while the window is open.
- **WIN-8 Startup:** window state is evaluated fresh after startup (open delay applies); reconciliation compares zones against *E* computed **without** the window rule, and a subsequent `open` is a normal transition.
- **WIN-9 Disabled handling:** with `window_enabled = false` the contacts are ignored (state shown only).

```mermaid
stateDiagram-v2
    [*] --> Closed
    Closed --> OpenPending: any contact opens
    OpenPending --> Closed: all closed before open_delay_s
    OpenPending --> Open: open_delay_s elapsed → write Off
    Open --> ClosePending: all contacts closed
    ClosePending --> Open: a contact reopens
    ClosePending --> Closed: close_delay_s elapsed → restore E (heat, setpoint, verify)
    Open --> Suppressed: external change on device / max_off_min reached → restore E
    Suppressed --> Closed: all contacts closed
```

Whether a HomeKit write cancels Tado's own window shut-off (while Tado detection is still on) is Unverified ([HV-17](08-hardware-tado-homekit.md#hv-17-tado-open-window-interplay)). Window Off relies on HomeKit Off and the heat-first restore; if [HV-07](08-hardware-tado-homekit.md#hv-07-off-heat-and-the-off-state-revert) fails, set `general.off_strategy = frost_setpoint`.

---

## Preheat

Phase P3. Preheat (early start) raises a room's setpoint **before** a block boundary so the room reaches the block's target on time ([DC-4](design-constraints.md#dc-4)). The boiler stays Tado's ([DC-8](design-constraints.md#dc-8)): preheat only changes *when* setpoints are written; it never controls the boiler or valves directly. Tado's own Early Start should be off ([08 – Tado app settings, item 5](08-hardware-tado-homekit.md#tado-app-settings)).

<a id="heating-rate-model-p11"></a>
### Heating-rate model

Per room the Store holds `rate_c_per_h`, `dead_time_min`, `episodes`, `confidence` and up to 10 recent samples ([04 – heating_model map](04-ha-integration.md#heating_model-map)). Learning is **incremental** from live heating episodes; recorder history is used only for a one-time bootstrap, because raw history is kept 10 days by default and hourly statistics are too coarse. Verified (retention) ([recorder __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py), [purge.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/purge.py), accessed 2026-11-21). (The glossary entry "Heating rate … derived from HA recorder history" is read in this sense: history bootstraps, live observation learns.)

**Episode detection.**

```
start an episode for room R when:
    E becomes numeric T (any reason except a window restore within 30 min of opening)
    and T − room_temp ≥ preheat.min_rise_c
    and no window open, all zones available, room_temp known
record: t0, temp0 = room_temp, T

rise_start = first reading with room_temp ≥ temp0 + 0.3 °C        → dead_time = rise_start − t0
end the episode at the first of:
    room_temp ≥ T − 0.2                                            (reached)
    E changes, a window opens, a zone becomes unavailable          (interrupted)
    6 h elapsed                                                    (timeout)

accept the sample only if:
    ended by "reached" or "interrupted" with (temp_end − temp_at_rise_start) ≥ 0.5 °C
    and (t_end − rise_start) ≥ 15 min
    and no reading in the episode failed the plausibility filter
    sample_rate = (temp_end − temp_at_rise_start) / (t_end − rise_start)   in °C/h
    and 0.1 ≤ sample_rate ≤ 10
```

**Update.**

```
if episodes == 0: rate = sample_rate; dead = sample_dead
else:             rate = (1 − α)·rate + α·sample_rate;  dead = (1 − α)·dead + α·sample_dead
                  (α = preheat.ewma_alpha, default 0.2)
episodes += 1;  confidence = min(1, episodes / preheat.min_episodes)

rate_used = confidence·rate + (1 − confidence)·preheat.default_rate_c_per_h
dead_used = confidence·dead + (1 − confidence)·preheat.default_dead_time_min
```

Tado reports temperature only on changes of at least 0.5 °C or every 20 min, so samples are coarse ([08 – Limitations L10](08-hardware-tado-homekit.md#limitations)); the EWMA and the 0.3 °C rise detection accept that. If [HV-15](08-hardware-tado-homekit.md#hv-15-hvac_action-semantics) shows that `hvac_action` tracks demand, it **may** be used to refine dead time; the model must work from temperature alone. Outdoor temperature is ignored (weather awareness is Backlog).

**Bootstrap (should).** When the room has `episodes == 0`, `preheat.bootstrap_from_recorder` is on and the recorder is loaded, the integration once replays the last available history of the room temperature source and the zones' target temperatures with the same episode rules, using `state_changes_during_period` on the recorder's executor, then sets `bootstrapped = true`. Verified (API) ([recorder history](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/history/__init__.py), [helpers/recorder.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/recorder.py), accessed 2026-11-21).

### Block preheat

A boundary *b* at instant *t_b* with target *T_b* is a **preheat candidate** for room R when:

- `R.preheat_enabled`;
- *b* is a target-changing boundary and *T_b* is numeric and greater than the current scheduled target (or the current target is Off);
- at *t_b* the Away rule will not apply (home is Home, or the arrival lift applies) and the global mode is not Off.

```
plan at max(t_b − preheat.max_lead_min, time the previous block started):
    if not candidate(b): return
    deficit = T_b − room_temp            (room_temp unknown → use T_b − scheduled target now)
    if deficit ≤ 0.2: return             # already warm enough
    lead = dead_used + 60 · deficit / rate_used          # minutes
    lead = clamp(lead, 0, preheat.max_lead_min)
    start = t_b − lead
    schedule a single transition at max(start, now): active_preheat(R) = {target: T_b, until: t_b}
```

- Preheat is a planned **transition**, not a loop: at most one write at preheat start; at *t_b* the schedule already has *T_b*, so nothing is written.
- Preheat is re-planned (and cancelled if no longer a candidate) when an override, mode change, window episode or schedule edit affects the room before it starts.
- Preheat never starts earlier than `preheat.max_lead_min` before the boundary.
- A preheat that is already running is not stopped by a later reading; it ends at *t_b*, or when an override, Away, global Off or a window takes precedence.

### Interaction with overrides

- Preheat is precedence rule 5, so an active override suppresses it.
- **Default (`preheat.end_overrides_early = false`):** an `until_next_block` override runs to *t_b* as [DC-3](design-constraints.md#dc-3)/[DC-9](design-constraints.md#dc-9) says, and preheat is skipped for that block; the block starts from the override's temperature.
- **Optional (`preheat.end_overrides_early = true`):** at the planned preheat start, if the override's `ends_at` equals *t_b* and its target is Off or lower than *T_b*, the override **ends at preheat start** (end condition 5). Otherwise the override continues to *t_b*. Rationale: the user's "until the next block" should not make the next block start cold.

> **Decided ([OQ-039](open-questions.md#oq-039), 2026-11-21):** `preheat.end_overrides_early` defaults to false (an `until_next_block` override runs to the boundary) and the setting is offered.

### Approach-triggered preheat

The approach ring ([DC-5](design-constraints.md#dc-5)) triggers preheat through the **arrival lift** ([Presence and away](#global-mode-automation)): when presence set Away and a phone enters the approach ring with a fresh event, Away stops applying and rooms with `presence_enabled` return to their scheduled target (and block preheat runs as usual). The arrival lift is phase P2 behaviour and does not depend on `preheat_enabled`; learned early start (block preheat, including blocks that start while someone is approaching) is P3. It is best effort (approach latency, [Approach lead time](#approach-lead-time)) and ends after `presence.approach_timeout_min` without arrival.

### Preheat level (UI)

[05](05-web-ui.md#phasing) offers a Tado-like **Eco / Balance / Comfort** choice (Tado's Preheat Before Arrival levels, Verified, Low ([Tado: Preheat Before Arrival](https://help.tado.com/en/articles/12381323-what-is-preheat-before-arrival), search excerpt, accessed 2026-11-21)). It maps to a multiplier on the block-preheat `lead`: Eco 0.5, Balance 0.75, Comfort 1.0, stored per room as `rooms[].preheat_level` (default `comfort`; [04 – rooms map](04-ha-integration.md#rooms-map)). It does not apply to the arrival lift, which has no lead time (it starts when the approach event arrives).

---

## Reconciliation

[DC-9](design-constraints.md#dc-9) and [ADR-017](adr/ADR-017-reconcile-before-write.md): when HA or the integration starts, compare each zone's current state with the expected state **before writing anything**; if they differ, treat it as a manual override until the next block rather than overwriting. A transition that was merely missed while HA was down is written instead ([Refinement for missed transitions](#refinement-for-missed-transitions), on by default; [DC-9](design-constraints.md#dc-9) amended ([OQ-011](open-questions.md#oq-011))).

### Triggers

| Trigger | Scope | `sub_source` |
|---|---|---|
| HA start / integration setup or reload (`async_at_started`) | All rooms | `startup` |
| Room created, restored, zone added to a room | That room / zone | `room_created` |
| JSON import ([10 IM-8](10-resilience-and-backup.md#import-rules)) | Imported rooms | `import` |
| Zone `unavailable` → available at runtime (HomeKit reconnect) | That zone | `reconnect` ([below](#reconnect)); `startup` for a zone still `reconcile_pending` |
| Burst of external changes (best-effort proxy for the bridge regaining internet) | Affected zones | `burst` ([Tado-originated changes](#tado-originated-changes)) |

### Startup procedure

```
for each enabled room R (in parallel):
    restore R's persisted override if ends_at not passed
    wait until every zone of R is available (or detection.reconcile_timeout_s, default 300 s)
    wait detection.settle_s after each zone became available (plausibility filter), ignoring updates
    for each zone z that is available with a plausible state:
        E0 = effective_target(R, now) ignoring the window rule        # WIN-8; includes a restored override
        if z matches E0:                                               # effective Off representation
            in_sync(z)                                                 # adopt, no write
        elif detection.reconcile_missed_transitions and (RM-1 or RM-2 holds for z):
            missed(z)                                                  # see Refinement for missed transitions
        else:
            mismatch(R, z)
    zones still unavailable at timeout: reconcile_pending = true       # runtime flag, NOT dirty
                                                                       # locked: no writes until compared
    if any mismatch in R:
        actual = actual of the mismatching zone with the latest last_changed
        create override(R, source=reconciled, sub_source=startup,     # replaces a restored override
                        target = actual, end = until_next_block)       # whose target differs
        NO writes to R's zones, including missed zones and sibling zones that match E0
    else:
        write E0 to each missed zone (reason reconcile_write)
    decide due lease renewals of R's in-sync zones (see in_sync)
    mark R reconciled → R's timers start and stored control commands take effect
                        (zones still reconcile_pending stay locked)

when a reconcile_pending zone z becomes available (after detection.settle_s):
    run the same comparison for z alone (E0 ignoring the window rule, sub_source = startup):
        z matches E0 → in_sync(z)
        RM-1 or RM-2 holds for z (when enabled) and R has no reconciled override → write E0 to z
        else         → create override(R, reconciled, startup, target = actual of z,
                                       until_next_block); no write
    clear reconcile_pending; z joins R's normal write rules
```

`in_sync(z)` sets `last_cmd` to *E0* if it was unknown and schedules the lease. Lease renewals are decided only **after** the room's mismatch decision:

- No override was created: if the persisted `last_write_ok_at + interval` is already due (or unknown), a renewal with *E0* is made now (a same-value renewal does not change the zone, so it is allowed by "compare before writing"); otherwise the lease continues from the persisted time.
- A reconciled override was created: *E0* is no longer the room's *E*, so it is not re-sent. Until the override ends, each zone's renewal re-sends the value that zone actually holds (a same-value renewal that changes nothing).

A restored override that matches the zones is kept. A restored override whose target differs from the actual zone value is replaced by the `reconciled` override above (target = actual, until the next block), so the app never shows an override target the zone does not hold; nothing is written ([DC-9](design-constraints.md#dc-9)).

A zone that is still unavailable when `detection.reconcile_timeout_s` expires is **never written without comparison**: it gets the runtime flag `reconcile_pending` (not `dirty`), receives no writes (transitions, propagation, lease), and runs the startup comparison once it is available and settled. After that it follows the normal rules. When a reconciled override ends at the next target-changing boundary, all zones of the room are written normally.

```mermaid
sequenceDiagram
    autonumber
    participant HA as HA core
    participant EN as Engine
    participant Z as Zones of room R
    participant ST as Store
    HA->>EN: async_at_started
    EN->>ST: restore overrides (drop expired), zone_state
    EN->>Z: wait until available (≤ reconcile_timeout_s)
    Z-->>EN: available
    EN->>EN: settle_s: ignore updates (bogus-value guard)
    EN->>EN: E0 = effective target (no window rule)
    alt every zone matches E0
        EN->>EN: adopt; renew lease if due (same value)
    else only missed transitions (RM-1 / RM-2)
        EN->>Z: write E0 to the zones that missed a transition
    else some zone differs
        EN->>EN: override "Manual – found on device" until next block (replaces a differing restored override)
        Note over EN,Z: nothing is written to R
    end
    EN->>EN: R reconciled: start transition, lease, preheat timers
    Note over EN,Z: zones unavailable at timeout stay reconcile_pending (no writes) and are compared when they return
```

### Reconnect

When a zone becomes available again at runtime, after the settle window, its reconnect baseline is compared before anything is written. (A zone still `reconcile_pending` from startup runs the [startup comparison](#startup-procedure) instead.)

1. **Match with *E*** → no correction. If the zone is `dirty` (a renewal was skipped while it was unavailable), a same-value renewal is made now, which restarts the lease.
2. **`dirty` zone whose value equals its accepted value from before it became unavailable** (nobody changed it; the integration needed to write while it was away, or a write failed) → write *E* now. This completes the integration's own pending transition; it is not an external change.
3. **Any other mismatch** → Tado-originated check (TF-1 to TF-3): if Tado fallback, re-assert; else create a `reconciled` override (`sub_source = reconnect`, `until_next_block`) and write nothing. If the room already has an override, the mismatching value replaces it only if it differs from the override target.

<a id="refinement-for-missed-transitions-flagged"></a>

### Refinement for missed transitions

At startup the persisted `last_cmd` shows whether a mismatch is a real manual change or just a block transition that happened while HA was down: if HA was down from 21:55 to 22:05 and the schedule changed 21 → 17 °C at 22:00, the zone still holds 21 °C (its last command), and the literal rule would keep the room at 21 °C until the next morning's block.

With `detection.reconcile_missed_transitions = true` (the **default**, [DC-9](design-constraints.md#dc-9) amended ([OQ-011](open-questions.md#oq-011))), a startup mismatch is **written** (not overridden) when either:

- **RM-1** the zone's actual state matches its persisted `last_cmd` (nobody changed it; only a transition was missed), or
- **RM-2** the zone profile is `tado_homekit`, HA was down longer than `lease.timer_min`, and the actual value equals the room's recorded fallback-schedule target now (Tado's failsafe took over as designed).

All other mismatches still become `reconciled` overrides; RM-1/RM-2 never overwrite a value that differs from both the last command and Tado's fallback schedule. Without a recorded fallback schedule only RM-1 can apply. If the room also has a genuine mismatch, its reconciled override governs the whole room and nothing is written ([Startup procedure](#startup-procedure)). Setting the option to `false` restores the original [DC-9](design-constraints.md#dc-9) rule.

> **Decided ([OQ-011](open-questions.md#oq-011), 2026-11-21):** `detection.reconcile_missed_transitions` defaults to true, so RM-1 and RM-2 apply by default. Confirm RM-2 on hardware with [HV-12](08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback).

---

## Write rules

Every write to a zone follows these rules ([DC-8](design-constraints.md#dc-8): write only at transitions).

### When writes happen

A room is evaluated (and written only if needed) on these triggers, and **never on a timer loop**:

| Trigger | Notes |
|---|---|
| Block transition (target-changing boundary) | Delayed by `lease.aligned_write_delay_s` in `aligned` mode |
| Preheat start | One planned transition |
| Override created, replaced, ended; Resume; boost start/end | — |
| Global mode change; house presence change that changes *E* (arrival lift start/end) | — |
| Window `open` / `closed` / suppressed | — |
| Room configuration change that changes *E* (schedule edit, away temperature, policy, zones added) | Added zones go through reconciliation first |
| Lease renewal due | Same value (or nudge) |
| Reconnect of a dirty zone (after comparison, [Reconnect](#reconnect)); startup write of a missed transition (RM-1/RM-2); write verification retry; Tado-originated re-assert; override propagation to sibling zones | — |

A trigger causes a write to zone *z* only if (a) *E* (after clamping, and with Off in the zone's effective Off representation) differs from `z.last_cmd`, or (b) the actual state does not match *E* and the trigger is one that may correct it (reconnect of an unchanged dirty zone, missed-transition write, verification retry, re-assert, propagation), or (c) it is a lease renewal. Reconciliation mismatches are never written (except RM-1/RM-2, on by default), and zones flagged `reconcile_pending` are never written.

### Value preparation

- Numeric *E* is clamped per zone to [`min_temp`, `max_temp`] read from the entity (never assumed 5–25 °C) and kept on the 0.5 °C step (rounding down after clamping if needed). Verified that Tado via HomeKit reports `min_temp` 5 and `max_temp` 25 and no `target_temp_step` ([08 – Entities per Tado device](08-hardware-tado-homekit.md#entities-per-tado-device)); the core must not require the step ([08 – Hardware-agnostic requirements](08-hardware-tado-homekit.md#hardware-agnostic-requirements)).
- `zone_write_mode = primary` writes only `primary_zone` ([04 – rooms map](04-ha-integration.md#rooms-map)), for Tado rooms where [HV-08](08-hardware-tado-homekit.md#hv-08-multi-device-room-sync) shows valves syncing each other.

> **Flag ([OQ-017](open-questions.md#oq-017): Multi-device rooms (one climate entity per Tado device)):** HomeKit exposes one climate entity per Tado device, and whether a write to one valve changes its siblings in the same Tado room is Unverified ([08 – Multi-device rooms](08-hardware-tado-homekit.md#multi-device-rooms)). Recommendation (adopted): write all zones by default; offer `zone_write_mode = primary` and treat same-value sibling updates inside the debounce window as part of one change; decide the default per [HV-08](08-hardware-tado-homekit.md#hv-08-multi-device-room-sync). Lease traffic grows with the number of zones in `all` mode. Rooms with more than one Tado device are common: `zone_write_mode = all` stays the default and HV-08 is a **required** commissioning test (priority raised, 2026-11-22); the question stays open until it has run.

### Write sequence

**Numeric target *T*** on zone *z*:

```
ctx = Context(user_id = initiating HA user or None, parent_id = triggering context id or None)
remember ctx.id in z.own_ctx
z.last_cmd = (heat, T, now, reason)                   # before the call (echo matching)
if z.profile == tado_homekit or z.actual_mode != heat or previous last_cmd was off or z was dirty:
    call climate.set_hvac_mode(z, heat)       [blocking, ctx, timeout writes.service_timeout_s]
call climate.set_temperature(z, temperature=T) [blocking, ctx, timeout]
z.verify_until = now + detection.verify_delay_s
on success: z.last_write_ok_at = now; z.lease_due_at = now + lease.interval_min − jitter(z)
```

- `set_hvac_mode: heat` before the setpoint on **every** `tado_homekit` write (transitions and renewals), because a setpoint written to a Tado room that is Off is reverted to Off about 7 s later, and HA's `set_temperature` sends the mode only when it differs from the mode HA currently holds, which may be stale. Verified, Medium ([HA #160136](https://github.com/home-assistant/core/issues/160136), [HA homekit_controller climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21). Whether HomeKit Controller actually sends the mode characteristic when HA already shows `heat` is Unverified; the verification step catches a failed restore ([HV-07](08-hardware-tado-homekit.md#hv-07-off-heat-and-the-off-state-revert)).
- Both calls use the same integration-created context. For user actions the context's `user_id` is the app user and `parent_id` the WebSocket or service call's context, so the logbook attributes the change correctly ([04 – Permissions](04-ha-integration.md#permissions)).

<a id="off-writes"></a>
**Off** on zone *z*, per the zone's effective Off representation ([Terms and notation](#terms-and-notation)):

- `hvac_mode: off` (default: `off_strategy = hvac_off` and not `renew_nudge` on a `tado_homekit` zone): `z.last_cmd = (off, null, now, reason)`, then `climate.set_hvac_mode(z, off)`.
- Frost setpoint (`off_strategy = frost_setpoint`, or `lease.mode = renew_nudge` on a `tado_homekit` zone): treated as numeric *T* = `general.frost_protection_temp` with the sequence above.

**Nudge renewal** (`renew_nudge`): write *T* − `lease.nudge_delta_c` (reason `lease_nudge`), wait `lease.nudge_hold_s`, write *T* (reason `lease`), both with the full sequence.

### Verification and retry

- After `detection.verify_delay_s` (default 15 s) the zone's actual state is compared with `last_cmd`.
  - Match → `last_verified_at = now`.
  - Mismatch (for example mode back to Off: the Off-state revert) → **retry once** with the full sequence (reason `verify_retry`).
  - Still mismatched after the retry's verification → notice `write_failed`, zone `write_state = failed`, `consecutive_failures` +1; after 3 in a row, Repairs issue `write_failing_<entity_id>`. The engine does not loop; the next trigger tries again.
  - A same-value write (renewal) produces no state change; verification then simply confirms that the state still matches.
- **Service-call failures** (exception or timeout) are retried up to `writes.retries` (default 2) times after 5 s and 30 s; lease renewals continue with the longer schedule in [Renewal failure](#renewal-failure). After that the zone is marked `dirty`.
- **Unavailable zones** are never written; they are marked `dirty` and handled on reconnect after comparison ([Reconnect](#reconnect)).
- HAP write failures surface as exceptions to a blocking caller (exception types Unverified) and blocking calls have no built-in timeout, so every call is wrapped in `writes.service_timeout_s` (default 10 s). Verified (absence of timeout) ([core.py](https://github.com/home-assistant/core/blob/dev/homeassistant/core.py), accessed 2026-11-21).

### Queue, pacing and budgets

- **Coalescing:** triggers for a room are collected for `writes.coalesce_s` (default 2 s) and evaluated once, so a mode change plus a schedule edit produce one write per zone.
- **Global queue:** all service calls go through one FIFO queue with at least `writes.spacing_ms` (default 500 ms) between calls, protecting the bridge and the valves' radio link. User-initiated writes (app, entity, native action, Resume) are queued ahead of automatic ones (lease, preheat).
- **Per-zone budget:** at most `writes.max_per_zone_per_hour` (default 20) automatic writes per zone per rolling hour. When exceeded, automatic writes (lease, preheat, re-assert) are deferred until the budget allows and a warning is logged; user-initiated writes are never blocked but count towards the budget.
- **Room batching:** a room's zones are written consecutively through the queue; the room's `write_state` is `pending` until all zones are done.
- **No writes before reconciliation** of the room completes, none to a zone that is still `reconcile_pending`, and none after the room is deleted or disabled.

### Hardware profiles

Tado-specific behaviour is applied per zone profile, never to every climate entity ([08 – Hardware-agnostic requirements](08-hardware-tado-homekit.md#hardware-agnostic-requirements)):

| Behaviour | `tado_homekit` | `generic` |
|---|---|---|
| Lease renewals | per `lease.mode` | never |
| `set_hvac_mode: heat` before every setpoint | always | only when the zone is not in `heat`, was Off, or is dirty |
| Tado fallback recognition | yes | no |
| Plausibility filter and settle window | yes | yes |
| Tado settings Repairs reminder | yes | no |

---

## Parameter index

Every tunable used here is defined, with default and allowed range, in [04 – settings object](04-ha-integration.md#settings-object):

| Section | Settings keys |
|---|---|
| Schedule model | `general.temp_min`, `general.temp_max`, `general.default_schedule` |
| Effective target computation | `general.frost_protection_temp`, `general.off_strategy`, `general.away_temp_default` |
| Override semantics / policies | `general.default_override_policy`, `general.boost_temp`, `general.boost_duration_min` |
| External-change detection | `detection.debounce_s`, `detection.echo_window_s`, `detection.setpoint_tolerance_c`, `detection.verify_delay_s`, `detection.settle_s`, `detection.tado_fallback_detection` |
| Lease pattern | `lease.mode`, `lease.timer_min`, `lease.interval_min`, `lease.jitter_min`, `lease.nudge_delta_c`, `lease.nudge_hold_s`, `lease.aligned_write_delay_s`, `lease.failure_issue_after` |
| Presence and away | `presence.auto_mode`, `presence.approach_max_age_min`, `presence.event_max_age_h`, `presence.approach_timeout_min`, `presence.phone_stale_h`, `presence.rings.*` |
| Window handling | `window.open_delay_s`, `window.close_delay_s`, `window.max_off_min` |
| Preheat | `preheat.end_overrides_early`, `preheat.max_lead_min`, `preheat.default_rate_c_per_h`, `preheat.default_dead_time_min`, `preheat.min_episodes`, `preheat.ewma_alpha`, `preheat.min_rise_c`, `preheat.bootstrap_from_recorder` |
| Reconciliation | `detection.reconcile_timeout_s`, `detection.reconcile_missed_transitions` |
| Write rules | `writes.coalesce_s`, `writes.spacing_ms`, `writes.max_per_zone_per_hour`, `writes.service_timeout_s`, `writes.retries` |

Constants used here (not tunable): 0.5 °C step, 15-minute grid, 24 blocks/day, 7-day lookahead and midnight cap for `until_next_block`, plausible temperature −10…45 °C, 32 own contexts / 10 min, ±5 min TF tolerance, burst = ≥ 50 % (≥ 2) of Tado zones within 2 min, held for 3 min, skew sanity 600 s, rise detection 0.3 °C, episode timeout 6 h, sample bounds 0.1–10 °C/h, verification retry once, write-failure issue after 3.
