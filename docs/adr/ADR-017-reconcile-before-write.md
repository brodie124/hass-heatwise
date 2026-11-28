# ADR-017: Reconcile before writing on startup

- **Status:** Accepted (2026-11-21)
- **Amended 2026-11-21:** missed transitions are written at startup by default (RM-1/RM-2, `detection.reconcile_missed_transitions` default true, [OQ-011](../open-questions.md#oq-011)); Tado-originated changes are re-asserted only on reliable attribution ([OQ-010](../open-questions.md#oq-010)).
- **Design constraint:** [DC-9](../design-constraints.md#dc-9), [DC-10](../design-constraints.md#dc-10)
- **Related documents:** [09 – Reconciliation](../09-control-logic.md#reconciliation) · [09 – Override semantics](../09-control-logic.md#override-semantics) · [09 – External-change detection](../09-control-logic.md#external-change-detection) · [09 – Tado-originated changes](../09-control-logic.md#tado-originated-changes-p15) · [09 – Lease pattern](../09-control-logic.md#lease-pattern) · [10 – Failure modes](../10-resilience-and-backup.md#failure-modes) · [02 – Architecture](../02-architecture.md) · [Glossary: Reconciliation](../00-overview.md#glossary) · [ADR-012](ADR-012-lease-pattern.md) · [ADR-013](ADR-013-external-change-detection.md)

## Context

When HA or the integration restarts after an outage, the zones may not match what the schedule prescribes now. Tado may have reverted to its fallback schedule ([ADR-012](ADR-012-lease-pattern.md)). Someone may have turned a dial while HA was down; physical controls always work ([DC-10](../design-constraints.md#dc-10)). The Offline Smart Schedule may have run. Blindly writing the scheduled target at startup would overwrite deliberate changes made during the outage.

## Decision

- When HA or the integration starts, it **must** compare each zone's current state with the expected schedule state **before writing anything** ([09 – Reconciliation](../09-control-logic.md#reconciliation)). No zone is ever written without that comparison.
- If they differ, the room **must** be treated as having a **manual override until the next block** rather than being overwritten immediately.
- **Exception for missed transitions** ([DC-9](../design-constraints.md#dc-9), amended, [OQ-011](../open-questions.md#oq-011)): with `detection.reconcile_missed_transitions` (default **true**), a startup mismatch is written instead when the zone still holds its persisted last command (**RM-1**, only a transition was missed) or, on Tado zones after an outage longer than the lease timer, holds the recorded Tado fallback-schedule target (**RM-2**). A value that differs from both is never overwritten, and a room with any other mismatch gets the override and no writes ([09 – Refinement for missed transitions](../09-control-logic.md#refinement-for-missed-transitions)).
- If an override restored from the Store has a target that differs from the zone's actual value, it **must** be replaced by a `reconciled` override (target = the actual value, until the next block). Nothing is written.
- If they match, the integration resumes normal operation. The lease continues from the persisted time of the last successful write; if that time is unknown or a renewal is already due, a same-value renewal is made, which does not change the zone and is therefore allowed ([09 – Lease pattern](../09-control-logic.md#lease-pattern)).
- Reconciliation **must** wait until each zone's climate entity is available with a trusted value. Readings in the settle window after the entity becomes available, and implausible values, **must not** be used for the comparison.
- A zone that is still unavailable when the startup timeout expires is **not** marked as needing a write. It stays locked (pending reconciliation), and when it becomes available and has settled it goes through the same startup comparison.
- The same compare-before-write logic **should** run when a zone becomes available again at runtime (HomeKit reconnect), except for the integration's own pending writes (a write that was needed or failed while the zone was unavailable at runtime), which are completed ([09 – Reconnect](../09-control-logic.md#reconnect)).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Write the scheduled target immediately at startup | Compare before writing; a mismatch is a manual override ([DC-9](../design-constraints.md#dc-9)). Would silently undo dial changes made during the outage. |
| Restore the last commanded state from the Store | The last command may be hours stale, and the room may now be in a different block. It also ignores deliberate changes made during the outage. |
| Do nothing until the next block boundary | Matching rooms would miss lease renewal until then, and the app would show no override state for mismatching rooms. |
| Ask the user per room at startup | HA restarts often happen unattended (updates, power cuts), so heating must not wait for input. The user can still tap Resume. |
| Write zones that are still unavailable at the startup timeout as soon as they return | This would write without a comparison for exactly the slow-starting zones (for example a bridge that boots after HA), breaking the decision. |

## Consequences

**Positive**
- Respects what household members did during an outage, consistent with the external-change policy ([ADR-013](ADR-013-external-change-detection.md)).
- The startup path writes nothing until state is known, so a restart cannot cause a burst of writes.

**Negative**
- `EVENT_HOMEASSISTANT_STARTED` does **not** guarantee that HomeKit Controller entities are available, because slow integrations keep setting up in the background after bootstrap stage timeouts. Verified (code/inference) ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/bootstrap.py), accessed 2026-11-21). Reconciliation must start from `async_at_started` and then wait per zone for availability, with a timeout. Verified (API) ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/start.py), accessed 2026-11-21).
- After a HomeKit reconnect, entities can briefly report 100 °C, 100 % humidity or a wrong mode. Verified, secondary ([source](https://github.com/home-assistant/core/issues/102660), accessed 2026-11-21). Without filtering, every restart could raise false "Manual – set on device" overrides.
- If a zone is Off in Tado, a later heat write needs `hvac_mode: heat` before the setpoint (P12, [ADR-011](ADR-011-tado-via-homekit-controller.md)).
- During an "internet down, HA up" period, V3+ devices on Timer may switch to the Offline Smart Schedule, and changes made offline are discarded on reconnect. Verified ([source](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21). [10 – Failure modes](../10-resilience-and-backup.md#failure-modes) covers this case (FM-04), and it is tracked as *[OQ-015](../open-questions.md#oq-015): Internet down, HA up* ([09 – Tado-originated changes](../09-control-logic.md#tado-originated-changes-p15)). The best-effort approach was decided on 2026-11-22 (keep renewals, rely on fallback-value matching and burst handling, no extra internet-loss signal); the question stays open until [HV-13](../08-hardware-tado-homekit.md#hv-13-internet-down-ha-up) has run.
- On reconnect, a mismatch is first checked against the Tado-originated-change rules TF-1 to TF-3; a recognised Tado fallback is re-asserted rather than held as an override ([ADR-013](ADR-013-external-change-detection.md)). All of them, like RM-2, need the Tado fallback schedule recorded in Heatwise; without it only RM-1 helps and other Tado changes are held as overrides.
- RM-1/RM-2 by default means a startup write can follow the comparison; it never overwrites a value that differs from both the last command and the recorded fallback target.

## Research flags

> **Decided ([OQ-010](../open-questions.md#oq-010), 2026-11-21):** at runtime and on reconnect, Tado-originated changes are re-asserted only when reliably attributed to Tado: every TF rule requires the value to equal the recorded fallback-schedule target plus a Tado-specific timing condition, and uncertain changes are manual ([09 – Tado-originated changes](../09-control-logic.md#tado-originated-changes-p15), [ADR-013](ADR-013-external-change-detection.md)). At startup, RM-2 covers the same case.

> **Decided ([OQ-011](../open-questions.md#oq-011), 2026-11-21):** `detection.reconcile_missed_transitions` defaults to true, so RM-1 and RM-2 write missed transitions at startup instead of holding them as overrides ([09 – Refinement for missed transitions](../09-control-logic.md#refinement-for-missed-transitions)). Confirm RM-2 on hardware with [HV-12](../08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback).
