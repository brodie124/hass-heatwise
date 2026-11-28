# Heatwise design documentation

**Summary.** These documents are the primary reference for building Heatwise: a Home Assistant (HA) custom integration that replaces the Tado app for day-to-day heating control. It also ships a bundled Tado-like web UI and an Android WebView app with geofencing. Tado V3+ devices are controlled locally through HA's HomeKit Controller. The documents are written to be usable by developers and AI coding agents. They state rules with "must / should / may", mark every external technical claim with a verification status and source, and define each concept in exactly one place. The project is called **Heatwise** and its integration domain is `heatwise` ([OQ-001](open-questions.md#oq-001), decided 2026-11-21).

**Related documents:** [Design constraints](design-constraints.md) · [Open questions](open-questions.md) · [ADR index](adr/README.md)

## Document index

| # | Document | What it owns |
|---|---|---|
| 00 | [Overview](00-overview.md) | Vision, goals, non-goals, users and roles, delivery phases, **glossary** |
| 01 | [Requirements](01-requirements.md) | `FR-###` / `NFR-###` with priority, phase and source; out-of-scope list; **traceability matrices** (design constraints → requirements, assumption status) |
| 02 | [Architecture](02-architecture.md) | System context, integration components, end-to-end data flows, deployment view, trust boundaries |
| 03 | [Tado app analysis](03-tado-app-analysis.md) | Feature-by-feature analysis of the official Tado app and how each maps to Heatwise |
| 04 | [HA integration](04-ha-integration.md) | Packaging, config flow, **Store schema and settings**, **WebSocket command catalogue**, entities, webhook endpoint, API version endpoint, static UI and panel, migrations, Repairs |
| 05 | [Web UI](05-web-ui.md) | Screens, navigation, interaction rules, UI states, PWA manifest, service worker, authentication in the UI |
| 06 | [Android app](06-android-app.md) | WebView wrapper, geofencing design, **webhook message payloads**, pairing (client), event queue, native extras, permissions, distribution |
| 07 | [Auth and networking](07-auth-and-networking.md) | Public exposure, Authentik + `auth_oidc`, reverse-proxy rules, **webhook HMAC signing and responses**, pairing secret lifecycle, break-glass, threat model |
| 08 | [Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) | HomeKit Controller setup, verified capabilities, **Tado app settings checklist**, limitations, future hardware, **hardware validation tests (HV-xx)** |
| 09 | [Control logic](09-control-logic.md) | Schedule model, effective-target computation, overrides and policies, external-change detection, **lease pattern**, presence and away, window handling, preheat, reconciliation, write rules |
| 10 | [Resilience and backup](10-resilience-and-backup.md) | **Failure-modes table**, backup, restore, **JSON export format**, operational recommendations |
| 11 | [Updates and versioning](11-updates-and-versioning.md) | Release process, version numbering, migration policy, **API compatibility handshake**, UI cache updates |
| – | [Design constraints](design-constraints.md) | The foundational design constraints (`DC-1` to `DC-10`) and the research assumptions (`A-1` to `A-11`) |
| – | [ADRs](adr/README.md) | One Architecture Decision Record per major design decision (ADR-001 to ADR-020) |
| – | [Open questions](open-questions.md) | Every question (`OQ-###`), open or resolved: design decisions, unverified assumptions, conflicts with the design constraints, naming, hardware tests |
| – | [research/](research/) | Raw research notes with sources and confidence: [Android](research/android.md), [auth](research/auth.md), [HA internals](research/ha-internals.md), [HomeKit and Tado](research/homekit-tado.md), [Tado app](research/tado-app.md) |

## Reading order

1. **Everyone:** [00 Overview](00-overview.md) (especially the glossary), then [02 Architecture](02-architecture.md).
2. **Before changing scope or priorities:** [01 Requirements](01-requirements.md) and [open questions](open-questions.md).
3. **Integration developers:** [04](04-ha-integration.md) → [09](09-control-logic.md) → [08](08-hardware-tado-homekit.md) → [07](07-auth-and-networking.md) → [10](10-resilience-and-backup.md) → [11](11-updates-and-versioning.md).
4. **Web UI developers:** [05](05-web-ui.md) → [03](03-tado-app-analysis.md) (UX patterns) → the WebSocket catalogue in [04](04-ha-integration.md#websocket-commands) → [07](07-auth-and-networking.md#ha-oauth-for-the-web-ui).
5. **Android developers:** [06](06-android-app.md) → [07](07-auth-and-networking.md#webhook-hmac-signing) → [11](11-updates-and-versioning.md#api-compatibility-handshake).
6. **Anyone analysing the Tado app or hardware:** [03](03-tado-app-analysis.md) → [08](08-hardware-tado-homekit.md) → research notes [tado-app](research/tado-app.md) and [homekit-tado](research/homekit-tado.md).
7. **Why a decision was made:** the matching [ADR](adr/README.md).

## How to use these documents (agents)

- **The design constraints are binding.** The [design constraints](design-constraints.md), as amended through resolved [open questions](open-questions.md), and their ADRs must not be changed silently. Where research found a problem, the decision stays as written and carries a flag linking to an `OQ-###`. Treat a flagged decision as still in force until the open question is resolved.
- **Each concept has one owning document** (the table above). Read the owning document before implementing. If two documents seem to disagree, the owning document wins; record the discrepancy as an open question rather than choosing silently.
- **Contracts are normative.** These include the Store schema and settings keys (04), WebSocket commands (04), webhook payloads (06), the HMAC envelope and responses (07), the export format (10) and handshake rules (11). Change them only together with their version numbers ([11 – Version numbering](11-updates-and-versioning.md#version-numbering)).
- **Hardware gates.** Several control-logic behaviours depend on Tado behaviour that is only indirectly verified, above all the [lease pattern](09-control-logic.md#lease-pattern). Build against the documented defaults; the [hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests) run during MVP development on a prototype integration (not before implementation starts), and each must pass, with its result logged, before the first release that relies on the behaviour (decided 2026-11-22). Requirements that depend on a test say so (`Depends on: HV-xx`).
- **Never invent facts.** New external claims need a status and a source in the same format as below. Raw evidence lives in `research/`.
- **No implementation code in these docs.** JSON examples, interface tables, pseudocode and Mermaid diagrams are the allowed forms.
- **Flags and open questions.** In-document flags for open questions look like `> **Flag ([OQ-012](open-questions.md#oq-012): title):** …`. Decided questions appear as `> **Decided (OQ-###, date):** …` notes; a decision recorded in [open-questions.md](open-questions.md) is binding and amends the design constraints where it says so. Resolve a question by updating `open-questions.md` (status `Resolved`, date, where) and then the documents that flag it.

## Status legend

| Marker | Meaning |
|---|---|
| `Verified (source, accessed YYYY-MM-DD)` | A primary or reliable source confirms the claim. Confidence may be added (High / Medium / Low) where evidence is indirect. |
| `Contradicted (source, …)` | A source shows the original assumption is wrong; the text states what is true instead. |
| `Unverified` | No reliable source was found; the text says what is assumed and, where relevant, which hardware test or open question will settle it. |
| `Must / Should / May` | Requirement strength (RFC 2119 style). |
| `MVP / P2 / P3 / Backlog` | Delivery phase: MVP = rooms, overrides, schedules; P2 = away mode and geofencing; P3 = window detection and preheat; Backlog = extras and improvements ([00 – Delivery phases](00-overview.md#delivery-phases)). |
| `FR-### / NFR-### / OOS-#` | Functional / non-functional requirement / out-of-scope item ([01](01-requirements.md)). |
| `ADR-0NN` | Architecture Decision Record ([index](adr/README.md)). |
| `OQ-###` | Open question ([open-questions.md](open-questions.md)). |
| `Flag (OQ-###)` / `Decided (OQ-###, date)` | In-document note: a flag marks an open question; a decided note records the decision on a resolved one. |
| `DC-N` / `A-N` | Design constraint / research assumption ([design-constraints.md](design-constraints.md)). |
| `HV-##` | Hardware validation test ([08](08-hardware-tado-homekit.md#hardware-validation-tests)). |

All research was carried out on **2026-11-21** against HA 2026.11.2 (stable) and the `dev` branch, Android 17, and the Tado documentation available on that date. The status of each research assumption is collected in [01 – Assumption status](01-requirements.md#assumption-status).

## Document set notes

| Note | Reason |
|---|---|
| **ADR-019** (HA entities as an optional power-user surface) | The "expose entities, never required" constraint ([DC-1](design-constraints.md#dc-1)) fixes the entity set and the `unique_id` scheme, so it gets its own ADR. |
| **ADR-020** (Angular for the web UI) | The design constraints name no framework. Angular was chosen on 2026-11-22, and the choice fixes several web UI constraints, so it gets its own ADR. |
| No separate assumption-status document | Each status is recorded in the owning document, next to the claim, and collected in [01 – Assumption status](01-requirements.md#assumption-status), so it is not duplicated. |
