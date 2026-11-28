# ADR-015: Optional opt-in Tado cloud schedule mirror

- **Status:** Accepted (2026-11-21)
- **Amended 2026-11-21:** the Backlog mirror keeps its Tado token alive with a weekly light refresh and an immediate Store save, plus the quota rules ([OQ-041](../open-questions.md#oq-041))
- **Design constraint:** [DC-8](../design-constraints.md#dc-8)
- **Related documents:** [04 – `mirror` object (Backlog)](../04-ha-integration.md#mirror-object-backlog) · [04 – Store schema](../04-ha-integration.md#store-schema) · [04 – Repairs](../04-ha-integration.md#repairs) · [08 – Tado app settings](../08-hardware-tado-homekit.md#tado-app-settings) · [09 – Schedule model](../09-control-logic.md#schedule-model) · [09 – External-change detection](../09-control-logic.md#external-change-detection) · [07 – Threat model](../07-auth-and-networking.md#threat-model) · [Glossary: Fallback schedule, Schedule mirror](../00-overview.md#glossary) · [ADR-012](ADR-012-lease-pattern.md)

## Context

The failsafe ([ADR-012](ADR-012-lease-pattern.md)) only helps if Tado's own **fallback schedule** is sensible. Keeping it in step with the integration's schedules by hand in the Tado app is tedious. HomeKit exposes no schedule data, so schedules can only be written through Tado's cloud REST API. That API is rate-limited for accounts without a subscription and uses OAuth device-code authentication.

## Decision

- The integration **may** offer a **schedule mirror** that pushes the fallback schedule to Tado's cloud API. It **must** be **opt-in** and off by default.
- The mirror **must** push only **after schedule edits**. It **must not** poll the Tado cloud or push schedules on a timer. The only scheduled call is a **weekly light token refresh** that persists the rotated refresh token with an immediate Store save ([OQ-041](../open-questions.md#oq-041)).
- The mirror **must** budget for **100 requests/day**: write only changed zones and day types, honour the `ratelimit` header, defer remaining writes until after the daily reset, show "mirror pending" in the app, and never retry in a loop.
- Setting the fallback schedule manually in the Tado app **remains an acceptable, documented alternative** and is the default path ([08 – Tado app settings](../08-hardware-tado-homekit.md#tado-app-settings)).
- Mirrored schedules **must** follow the fallback-schedule rules, including **blocks at the frost protection temperature (`general.frost_protection_temp`, default 10 °C) instead of Off** ([OQ-009](../open-questions.md#oq-009); [ADR-011](ADR-011-tado-via-homekit-controller.md)).
- The Tado credential (rotating refresh token) **must** live in the single Store ([ADR-003](ADR-003-config-flow-and-single-store.md)).
- The core control path **must not** depend on the mirror. A failed mirror only affects the failsafe schedule.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Manual entry in the Tado app only | Not rejected: it is an acceptable alternative ([DC-8](../design-constraints.md#dc-8)) and the default. The mirror is a convenience on top. |
| Always-on synchronisation (poll and push) | After edits only, because the API is rate-limited for non-subscribers ([DC-8](../design-constraints.md#dc-8)). Research: 100 requests/day without Auto-Assist. Verified ([source](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), accessed 2026-11-21). |
| Delegate to HA's cloud `tado` integration | Its services cover timers, offset and meter readings, with no schedule-write service. Verified ([source](https://www.home-assistant.io/integrations/tado/), accessed 2026-11-21). Depending on it would also tie Heatwise to its polling quota. |
| Sync schedules through HomeKit | Not possible: HomeKit exposes no schedule data for Tado. Verified ([source](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). |
| Make the mirror mandatory | Opt-in ([DC-8](../design-constraints.md#dc-8)). It would make Tado's cloud a hard dependency. |

## Consequences

**Positive**
- The failsafe schedule stays consistent with the integration's schedule without manual work.
- The integration knows the fallback schedule, which it needs to re-assert Tado-originated changes at all: every re-assertion rule requires the value to equal the recorded fallback target ([OQ-010](../open-questions.md#oq-010), [ADR-013](ADR-013-external-change-detection.md)). Entering the fallback schedule by hand in Heatwise gives the same record.

**Negative**
- Introduces a cloud credential into the Store and therefore into HA backups ([07 – Threat model](../07-auth-and-networking.md#threat-model)), and one scheduled token-refresh call per week.
- Authentication uses the OAuth 2.0 device-code grant, so the user must log in through a browser. The password grant was removed in 2025. Verified ([source](https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api), accessed 2026-11-21).
- Schedule write formats come from third-party API documentation (timetable types, blocks per day type). Medium confidence, secondary ([source](https://wmalgadey.github.io/PyTado/api), accessed 2026-11-21).

**Follow-ups**
- [04](../04-ha-integration.md#mirror-object-backlog) reserves the Store slot (`mirror`) and the `mirror_reauth` Repairs issue; the schema, the opt-in setting and the "mirror pending" state are specified when the mirror is scheduled (Backlog).

## Research flags

> **Decided ([OQ-041](../open-questions.md#oq-041), 2026-11-21):** The mirror uses a **weekly light token refresh** that saves the rotated token immediately, plus the quota rules in the Decision. Basis: Tado refresh tokens rotate on every use and expire after at most 30 days. Verified ([source](https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api), accessed 2026-11-21). Official quota is 100 requests/day without Auto-Assist, reported in a `ratelimit` header. Verified ([source](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), accessed 2026-11-21). A full push for 8 zones is about 72 calls (research estimate, [tado-app research](../research/tado-app.md)); the daily reset is about 12:00 CET (Verified, Medium, per HA docs: [source](https://www.home-assistant.io/integrations/tado/), accessed 2026-11-21). Whether the weekly refresh itself costs REST quota is Unverified. If a refresh fails, the `mirror_reauth` Repairs issue asks the user to re-authenticate.
