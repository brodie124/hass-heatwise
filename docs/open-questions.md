# Open questions

**Summary.** This document is the single register of every open question for Heatwise: the project name, design decisions, conflicts between research findings and the authoritative [design constraints](design-constraints.md), [research assumptions](design-constraints.md#assumptions-verified-during-research) that are not fully Verified, and behaviour that can only be settled by testing on real Tado hardware. Each question has a stable ID (`OQ-###`), a category, a priority, the delivery phase it blocks, evidence with sources as cited in the design documents and research notes, options, a recommendation, the impact of leaving it open, and links to every place it is raised. The design documents carry the recommendation of an open question as their working assumption and mark the spot with a flag (`> **Flag ([OQ-###](open-questions.md#oq-###): <title>):** …`); a decided question is marked with a `> **Decided (OQ-###, date):**` note instead. The design-decision questions were decided on 2026-11-21 and the remaining open questions on 2026-11-22; where a decision changes a design constraint, the constraint has been amended and the documents cite the question. Of the 56 questions, **10 are open** (9 need a hardware test, 1 needs research; none waits for a design decision, and OQ-016 and OQ-018 are still under discussion) and **46 are resolved** (35 by the decisions of 2026-11-21, 5 by those of 2026-11-22, 6 earlier during design review). Several open questions carry a **Decision so far** paragraph: the approach has been chosen, and only the hardware test or prototype check is outstanding. Hardware tests and prototype checks run **during MVP development** on a prototype integration, not before implementation starts; the implementation is built against the documented defaults, and each test must pass, with its result logged, before the first release that relies on the behaviour (decided 2026-11-22). Resolved entries keep their context, evidence and options for traceability. Questions settled during design review do not appear as open, except where the review explicitly kept an open question.

## Related documents

- [README](README.md): index, reading order and status legend
- [00 – Overview](00-overview.md), [01 – Requirements](01-requirements.md) (requirements tagged with an `OQ-###`)
- [02 – Architecture](02-architecture.md) · [03 – Tado app analysis](03-tado-app-analysis.md) · [04 – HA integration](04-ha-integration.md) · [05 – Web UI](05-web-ui.md) · [06 – Android app](06-android-app.md) · [07 – Auth and networking](07-auth-and-networking.md) · [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) · [09 – Control logic](09-control-logic.md) · [10 – Resilience and backup](10-resilience-and-backup.md) · [11 – Updates and versioning](11-updates-and-versioning.md)
- [Architecture decision records](adr/README.md) (flag index by ADR)
- [Design constraints](design-constraints.md) (constraints DC-1 to DC-10, research assumptions A-1 to A-11)
- Research notes: [tado-app](research/tado-app.md), [homekit-tado](research/homekit-tado.md), [ha-internals](research/ha-internals.md), [auth](research/auth.md), [android](research/android.md)

## How to use

- **IDs are stable.** An `OQ-###` is never renumbered or reused. A design document links to a question as `open-questions.md#oq-###` (each section has an explicit `<a id="oq-###">` anchor).
- **Status values:**
  - `Open – design decision`: the design carries a recommendation; it must be confirmed or another option chosen.
  - `Open – needs hardware test`: the answer depends on real Tado hardware; the test is defined in [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests) and its result goes in the [results log](08-hardware-tado-homekit.md#results-log).
  - `Open – needs research`: more desk research or a prototype test is needed before anyone can decide.
  - `Resolved (date, where)`: settled; the entry stays for traceability and names where the answer now lives.
  - `Resolved (2026-11-21)` or `Resolved (2026-11-22)`: settled by a design decision; the entry's **Decision** paragraph states what was chosen (including any variation from the recommendation and any verification step still to be done).
  - An open question may carry a **Decision so far** paragraph: part of it has been decided (for example the approach or a fallback), and the status names what is still outstanding.
- **Categories:** *Design decision* · *Contradiction with a design constraint* (research shows a problem with or a constraint on an authoritative decision; the decision stays as stated) · *Unverified assumption (A-N)* · *Naming* · *Hardware validation* · *External dependency*.
- **Priority:** *High* = blocks the MVP release or needs a decision before implementation starts; *Medium* = must be answered before the phase it blocks ships; *Low* = can wait, or only refines behaviour.
- **Resolving a question:** record the decision and date in the entry, set the status to `Resolved (…)`, update the owning document (named under *Raised in*), remove or reword its flag, and update any requirement in [01](01-requirements.md) that cites the question. A failing hardware test must be recorded here ([08](08-hardware-tado-homekit.md#hardware-validation-tests)).

## Index

| ID | Title | Category | Priority | Blocks phase | Status | Raised in |
|---|---|---|---|---|---|---|
| [OQ-001](#oq-001) | Project name and integration domain | Naming | High | MVP | Resolved (2026-11-21) | [04](04-ha-integration.md#manifestjson), [05](05-web-ui.md#pwa-manifest), [ADR-001](adr/ADR-001-hacs-custom-integration.md#consequences) |
| [OQ-002](#oq-002) | Lease renewal unverified on hardware | Unverified assumption ([A-3](design-constraints.md#a-3), [A-4](design-constraints.md#a-4)) | High | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#limitations), [09](09-control-logic.md#assumptions-and-evidence), [ADR-012](adr/ADR-012-lease-pattern.md#research-flags) |
| [OQ-003](#oq-003) | Non-admin permissions: schedule editing and phone pairing | Design decision | High | MVP | Resolved (2026-11-21) | [04](04-ha-integration.md#permissions), [00](00-overview.md#users-and-roles), [ADR-004](adr/ADR-004-configuration-via-app-websocket.md#research-flags), [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags) |
| [OQ-004](#oq-004) | Native actions channel (webhook `action` type) | Design decision | High | P2 | Resolved (2026-11-21) | [04](04-ha-integration.md#handler-pipeline), [06](06-android-app.md#native-control-channel), [07](07-auth-and-networking.md#native-tile-and-widget-actions), [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags) |
| [OQ-005](#oq-005) | Sidebar panel variant (`panel_custom` wrapper vs iframe) | Contradiction with a design constraint | High | MVP | Resolved (2026-11-22) | [04](04-ha-integration.md#sidebar-panel), [05](05-web-ui.md#sidebar-panel-embedded-mode), [07](07-auth-and-networking.md#ha-oauth-for-the-web-ui), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md#research-flags) |
| [OQ-006](#oq-006) | Minimum supported HA version | Design decision | High | MVP | Resolved (2026-11-21) | [04](04-ha-integration.md#minimum-ha-version), [11](11-updates-and-versioning.md#hacsjson-and-manifestjson), [ADR-001](adr/ADR-001-hacs-custom-integration.md#research-flags) |
| [OQ-007](#oq-007) | Forward-auth on the HA host | Contradiction with a design constraint | High | MVP | Resolved (2026-11-21) | [07](07-auth-and-networking.md#reverse-proxy-rules), [02](02-architecture.md#what-must-be-reachable), [ADR-010](adr/ADR-010-public-exposure-authentik.md#research-flags) |
| [OQ-008](#oq-008) | History charts: phase and per-room statistics sensors | Design decision | High | MVP | Resolved (2026-11-21) | [04](04-ha-integration.md#statistics-sensors-p10), [00](00-overview.md#delivery-phases), [03](03-tado-app-analysis.md#14-history-climate-report), [05](05-web-ui.md#s-04-history), [10](10-resilience-and-backup.md#failure-modes), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md#research-flags) |
| [OQ-009](#oq-009) | Tado Off-state revert | Contradiction with a design constraint | High | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#tado-off-state-revert), [ADR-011](adr/ADR-011-tado-via-homekit-controller.md#research-flags) |
| [OQ-010](#oq-010) | Tado-originated setpoint changes | Contradiction with a design constraint | High | MVP | Resolved (2026-11-21) | [09](09-control-logic.md#tado-originated-changes-p15), [08](08-hardware-tado-homekit.md#limitations), [ADR-013](adr/ADR-013-external-change-detection.md#research-flags), [ADR-017](adr/ADR-017-reconcile-before-write.md#research-flags) |
| [OQ-011](#oq-011) | Reconciliation of missed transitions at startup | Contradiction with a design constraint | High | MVP | Resolved (2026-11-21) | [09](09-control-logic.md#refinement-for-missed-transitions), [ADR-017](adr/ADR-017-reconcile-before-write.md#research-flags) |
| [OQ-012](#oq-012) | Android developer verification for sideloaded apps | Contradiction with a design constraint | High | P2 | Resolved (2026-11-21) | [06](06-android-app.md#distribution), [00](00-overview.md#key-constraints), [ADR-018](adr/ADR-018-distribution-github-obtainium.md#research-flags) |
| [OQ-013](#oq-013) | Server-to-phone notifications without FCM | Design decision | High | P2 | Resolved (2026-11-21) | [06](06-android-app.md#server--phone-delivery-without-fcm), [ADR-007](adr/ADR-007-android-webview-wrapper.md#research-flags) |
| [OQ-014](#oq-014) | HACS is now the HA Marketplace: wording and badge | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [04](04-ha-integration.md#distribution-channel), [00](00-overview.md#key-constraints), [ADR-001](adr/ADR-001-hacs-custom-integration.md#research-flags) |
| [OQ-015](#oq-015) | Internet down, HA up | Contradiction with a design constraint; Unverified assumption ([A-4](design-constraints.md#a-4)) | Medium | MVP | Open – needs hardware test | [10](10-resilience-and-backup.md#failure-modes), [08](08-hardware-tado-homekit.md#offline-behaviour-summary), [09](09-control-logic.md#tado-originated-changes-p15), [ADR-017](adr/ADR-017-reconcile-before-write.md#consequences) |
| [OQ-016](#oq-016) | Context-window misattribution | Contradiction with a design constraint | Medium | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#context-behaviour), [09](09-control-logic.md#facts-the-classifier-relies-on), [ADR-013](adr/ADR-013-external-change-detection.md#research-flags) |
| [OQ-017](#oq-017) | Multi-device rooms (one climate entity per Tado device) | Hardware validation | High | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#multi-device-rooms), [09](09-control-logic.md#value-preparation), [ADR-011](adr/ADR-011-tado-via-homekit-controller.md#research-flags) |
| [OQ-018](#oq-018) | Setpoint step vs device resolution | Hardware validation | Medium | MVP | Open – needs hardware test | [09](09-control-logic.md#validation-rules) |
| [OQ-019](#oq-019) | HomeKit entity inventory and `hvac_action` meaning | Unverified assumption ([A-1](design-constraints.md#a-1)) | Medium | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#exposed-capabilities), [01](01-requirements.md#assumption-status) |
| [OQ-020](#oq-020) | Integration-wide settings location | Design decision | Medium | MVP | Resolved (2026-11-21) | [ADR-004](adr/ADR-004-configuration-via-app-websocket.md#research-flags), [04](04-ha-integration.md#integration-wide-settings) |
| [OQ-021](#oq-021) | Store cleanup on uninstall | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [04](04-ha-integration.md#removal-and-uninstall), [ADR-003](adr/ADR-003-config-flow-and-single-store.md#research-flags) |
| [OQ-022](#oq-022) | Pre-migration Store copy vs single-file rule | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [11](11-updates-and-versioning.md#backup-before-migration), [ADR-003](adr/ADR-003-config-flow-and-single-store.md#research-flags), [ADR-016](adr/ADR-016-versioning-and-migrations.md#research-flags) |
| [OQ-023](#oq-023) | UI/integration skew between update and restart | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [05](05-web-ui.md#service-worker), [11](11-updates-and-versioning.md#uiintegration-skew-before-restart), [ADR-016](adr/ADR-016-versioning-and-migrations.md#research-flags) |
| [OQ-024](#oq-024) | UI bundle delivery: committed build vs `zip_release` | Unverified assumption ([A-11](design-constraints.md#a-11)) | Medium | MVP | Resolved (2026-11-22) | [11](11-updates-and-versioning.md#integration-release-steps), [ADR-001](adr/ADR-001-hacs-custom-integration.md#consequences), [ADR-016](adr/ADR-016-versioning-and-migrations.md#research-flags) |
| [OQ-025](#oq-025) | Per-room policies for app changes | Design decision | Medium | MVP | Resolved (2026-11-21) | [09](09-control-logic.md#override-policies), [05](05-web-ui.md#s-02-room-detail), [ADR-013](adr/ADR-013-external-change-detection.md#research-flags) |
| [OQ-026](#oq-026) | "Always revert" vs "physical controls always work" | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [09](09-control-logic.md#override-policies), [ADR-013](adr/ADR-013-external-change-detection.md#research-flags) |
| [OQ-027](#oq-027) | Manual changes during global Off and an open window | Design decision | Medium | MVP | Resolved (2026-11-21) | [09](09-control-logic.md#decisions-and-rationale), [ADR-013](adr/ADR-013-external-change-detection.md#research-flags) |
| [OQ-028](#oq-028) | Burst handling overrides room policies | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [09](09-control-logic.md#tado-originated-changes-p15), [ADR-013](adr/ADR-013-external-change-detection.md#research-flags) |
| [OQ-029](#oq-029) | Home screen additions beyond "Nothing else" | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [05](05-web-ui.md#s-01-home) |
| [OQ-030](#oq-030) | Schedule time granularity | Design decision | Medium | MVP | Resolved (2026-11-21) | [03](03-tado-app-analysis.md#7-smart-schedule-editor) |
| [OQ-031](#oq-031) | Boost scope and defaults | Design decision | Medium | MVP | Resolved (2026-11-21) | [03](03-tado-app-analysis.md#5-boost), [09](09-control-logic.md#boost) |
| [OQ-032](#oq-032) | No Tado schedule resume via HomeKit | Contradiction with a design constraint | Medium | MVP | Resolved (2026-11-21) | [ADR-011](adr/ADR-011-tado-via-homekit-controller.md#research-flags) |
| [OQ-033](#oq-033) | `auth_oidc` maturity and private-API dependency | External dependency; Unverified assumption ([A-9](design-constraints.md#a-9)) | Medium | MVP | Resolved (2026-11-21) | [ADR-010](adr/ADR-010-public-exposure-authentik.md#research-flags) |
| [OQ-034](#oq-034) | PWA and WebView behaviour to confirm in the prototype | Unverified assumption ([A-8](design-constraints.md#a-8), [A-10](design-constraints.md#a-10)) | Medium | MVP | Open – needs research | [01](01-requirements.md#assumption-status) |
| [OQ-035](#oq-035) | Geofencing on devices without Google Play services | Contradiction with a design constraint | Medium | P2 | Resolved (2026-11-21) | [06](06-android-app.md#geofence-provider-abstraction), [ADR-008](adr/ADR-008-two-ring-geofencing.md#research-flags) |
| [OQ-036](#oq-036) | Approach-ring default radius vs preheat lead time | Contradiction with a design constraint | Medium | P2 | Resolved (2026-11-21) | [06](06-android-app.md#rings), [09](09-control-logic.md#approach-lead-time), [ADR-008](adr/ADR-008-two-ring-geofencing.md#research-flags) |
| [OQ-037](#oq-037) | Silent phones and automatic Away | Design decision | Medium | P2 | Resolved (2026-11-21) | [09](09-control-logic.md#house-presence) |
| [OQ-038](#oq-038) | Authentik passkeys in the Android WebView | Contradiction with a design constraint | Medium | P2 | Resolved (2026-11-21) | [06](06-android-app.md#login-inside-the-webview), [07](07-auth-and-networking.md#login-flows), [ADR-007](adr/ADR-007-android-webview-wrapper.md#research-flags) |
| [OQ-039](#oq-039) | Preheat ends "until next block" overrides early | Design decision | Medium | P3 | Resolved (2026-11-21) | [09](09-control-logic.md#interaction-with-overrides) |
| [OQ-040](#oq-040) | Reconnect glitch values | Hardware validation | Low | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#reliability-transient-bogus-values) |
| [OQ-041](#oq-041) | Schedule-mirror operating limits (quota and token lifetime) | Contradiction with a design constraint; Unverified assumption ([A-5](design-constraints.md#a-5)) | Low | Backlog | Resolved (2026-11-21) | [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md#research-flags) |
| [OQ-042](#oq-042) | targetSdk 37 and local network access | Contradiction with a design constraint | Low | P2 | Resolved (2026-11-21) | [06](06-android-app.md#network-security-configuration), [ADR-007](adr/ADR-007-android-webview-wrapper.md#research-flags) |
| [OQ-043](#oq-043) | Rotate-on-confirm pairing | Design decision | Low | P2 | Resolved (2026-11-21) | [07](07-auth-and-networking.md#confirmation), [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags) |
| [OQ-044](#oq-044) | HomeKit pairing after restore to new hardware | Hardware validation | Low | MVP | Resolved (2026-11-22) | [10](10-resilience-and-backup.md#r-2-restore-onto-new-hardware), [ADR-011](adr/ADR-011-tado-via-homekit-controller.md#consequences) |
| [OQ-045](#oq-045) | Battery status unavailable via HomeKit | Design decision | Low | Backlog | Resolved (2026-11-21) | [03](03-tado-app-analysis.md#16-care--protect) |
| [OQ-046](#oq-046) | Hot water scope | Design decision | Low | Backlog | Resolved (2026-11-21) | [03](03-tado-app-analysis.md#18-hot-water) |
| [OQ-047](#oq-047) | iOS PWA support level | Design decision | Low | MVP | Resolved (2026-11-21) | [05](05-web-ui.md#pwa-manifest) |
| [OQ-048](#oq-048) | Tado X via Matter: timer behaviour and parity | Unverified assumption ([A-6](design-constraints.md#a-6)) | Low | Backlog | Resolved (2026-11-22) | [08](08-hardware-tado-homekit.md#tado-x-via-matter) |
| [OQ-049](#oq-049) | Android device-dependent behaviours | Unverified assumption ([A-10](design-constraints.md#a-10)) | Low | P2 | Resolved (2026-11-22) | [06](06-android-app.md#re-registration-triggers), [06](06-android-app.md#distribution) |
| [OQ-050](#oq-050) | Optional Tado settings under HomeKit control (Child Lock, offset, Tado window detection) | Hardware validation | Medium | MVP | Open – needs hardware test | [08](08-hardware-tado-homekit.md#hardware-validation-tests) |
| [OQ-051](#oq-051) | Webhook response contract and HA webhook quirks | Contradiction with a design constraint | Low | — | Resolved (2026-11-21, [07 – Responses](07-auth-and-networking.md#responses)) | [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags) |
| [OQ-052](#oq-052) | Service worker scope on the HA origin | Contradiction with a design constraint | Low | — | Resolved (2026-11-21, [04 – Service worker scope](04-ha-integration.md#service-worker-scope)) | [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md#research-flags) |
| [OQ-053](#oq-053) | WebView native bridge hardening | Contradiction with a design constraint | Low | — | Resolved (2026-11-21, [06 – JS bridge](06-android-app.md#js-bridge)) | [ADR-007](adr/ADR-007-android-webview-wrapper.md#research-flags) |
| [OQ-054](#oq-054) | Exit-dwell implementation | Contradiction with a design constraint | Low | — | Resolved (2026-11-21, [06 – Exit dwell delay and hysteresis](06-android-app.md#exit-dwell-delay-and-hysteresis)) | [ADR-008](adr/ADR-008-two-ring-geofencing.md#research-flags) |
| [OQ-055](#oq-055) | Offboarding and role sync under `auth_oidc` | External dependency | Low | — | Resolved (2026-11-21, [07 – Role mapping and user lifecycle](07-auth-and-networking.md#role-mapping-and-user-lifecycle)) | [ADR-010](adr/ADR-010-public-exposure-authentik.md#research-flags) |
| [OQ-056](#oq-056) | Login attempt threshold | Design decision | Low | — | Resolved (2026-11-21, [07 – HA `http` hardening](07-auth-and-networking.md#ha-http-hardening)) | [ADR-010](adr/ADR-010-public-exposure-authentik.md#research-flags) |

---

<a id="oq-001"></a>
## OQ-001 – Project name and integration domain

- **Category:** Naming
- **Priority / blocks:** High / MVP (before the first tagged release and before the Android package name is registered, see [OQ-012](#oq-012))
- **Status:** Resolved (2026-11-21)

**Decision.** Product name **Heatwise** and integration domain **`heatwise`** (Option 1); the documents now use them throughout, while the research notes keep the original placeholders as historical record. Before the first tagged release, check that no core integration or Marketplace repository uses the domain.

**Context.** The project name was initially undecided: the documents used the placeholder `<project>` in prose and `heating` as the integration domain, with naming listed as an open question. Heatwise / `heatwise` has since been chosen, and the placeholders have been replaced across the design documents. The domain is not only a label: the design derives from it the folder `custom_components/heatwise/`, the Store key `.storage/heatwise`, the WebSocket namespace `heatwise/<resource>/<verb>`, the static app path `/heatwise/`, the panel `url_path` `heatwise-panel`, the version endpoint `/api/heatwise/version`, the `X-Heatwise-*` webhook headers and the UI token key `heatwise.tokens`. The product name is also the PWA name and the Android app name ([DC-3](design-constraints.md#dc-3): its own name and icon).

**Evidence.**
- The `domain` must match the integration folder and must not collide with a core integration. Verified rule ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21), recorded in [04 – `manifest.json`](04-ha-integration.md#manifestjson).
- The PWA name had to stay provisional until naming was decided (it is now Heatwise) and must never be "Home Assistant" ([05 – PWA manifest](05-web-ui.md#pwa-manifest), PWA-02).
- Android developer verification registers a package name together with a signing key ([06 – Distribution](06-android-app.md#distribution), [OQ-012](#oq-012)).
- *Inference:* config entries, entity `unique_id`s and the Store are keyed by domain, so changing the domain after a release means a new integration for HA; that would force users to delete and re-create it, which [DC-7](design-constraints.md#dc-7) forbids. An Android package rename is a new app for Android (reinstall and re-pair).

**Options.**
1. Choose a distinctive product name now and derive the domain from it (lowercase, underscores), used consistently for every identifier listed above. The repository folder is named `Heatwise`; whether that is the intended product name was not stated.
2. Keep the placeholder `heating` as the domain and pick only a product name. `heating` is a generic word, so the risk of a future collision with a core integration or another Marketplace repository is higher (inference).
3. Defer: not viable beyond the first public release (see impact).

**Recommendation.** Option 1. Pick the name before the first tagged release; check that no core integration or Marketplace repository uses the domain; then replace `<project>` and `heating` across the documents in one pass (done for Heatwise / `heatwise`).

**Impact if unresolved.** Every artefact that embeds the domain or package name would need a breaking migration after release: re-created config entries, lost entity history, re-paired phones and a reinstalled Android app.

**Raised in.** [04 – `manifest.json`](04-ha-integration.md#manifestjson); [05 – PWA manifest](05-web-ui.md#pwa-manifest) (PWA-02); [ADR-001 – Consequences](adr/ADR-001-hacs-custom-integration.md#consequences); [README – Document index](README.md#document-index).

---

<a id="oq-002"></a>
## OQ-002 – Lease renewal unverified on hardware

- **Category:** Unverified assumption ([A-3](design-constraints.md#a-3); [A-4](design-constraints.md#a-4) for the "HA disappears" part)
- **Priority / blocks:** High / MVP (release gate for the lease, FR-227, NFR-203)
- **Status:** Open – needs hardware test

**Decision so far (2026-11-21).** `renew_nudge` is accepted (two writes per renewal and a brief non-target value) if HV-03 fails, and `disabled` is never used on Tado zones. The lease mode itself is still chosen from the results of HV-02, HV-03 and HV-04, so the question stays open.

**Decision so far (2026-11-22).** The hardware tests run **during MVP development** on a prototype integration, not before implementation starts. The integration is built against the documented default (`renew_same`); HV-02, HV-03, HV-04 and the other lease tests must pass, and their results be logged, before the first release that relies on the lease.

**Context.** The [DC-9](design-constraints.md#dc-9) lease pattern assumes that (a) Tado applies the per-room manual-control **Timer** to HomeKit-originated writes and (b) re-sending the current target renews that timer. Without both, the Tado failsafe (Tado reverting to its own schedule within ~2 h after HA dies) does not work as designed.

**Evidence.**
- Tado says all smart-home (HomeKit) changes activate Manual Control and that per-room durations must be set in advance; this supports (a) only indirectly. Verified (indirect) ([Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21).
- No source confirms (b); none was found in Tado support, community integrations or the HA community. HA cannot observe a same-value write (L12). The maximum device timer is undocumented ([ADR-012](adr/ADR-012-lease-pattern.md#research-flags), [research: tado-app](research/tado-app.md)).
- A HomeKit write may inherit a Tado-app per-change duration (secondary: [tado_ce discussion #219](https://github.com/hiall-fyi/tado_ce/discussions/219?sort=new), accessed 2026-11-21; [08 – HV-05](08-hardware-tado-homekit.md#hv-05-tado-app-per-change-duration-inheritance)).
- During testing, the cloud `tado` integration's overlay `termination` attribute can show which termination Tado applied ([HA tado integration source](https://github.com/home-assistant/core/tree/dev/homeassistant/components/tado), accessed 2026-11-21).

**Options.** The lease modes in [09 – Lease modes](09-control-logic.md#lease-modes), selected by the decision tree in [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests):
1. `renew_same` (default) if [HV-02](08-hardware-tado-homekit.md#hv-02-timer-applied-to-homekit-writes) and [HV-03](08-hardware-tado-homekit.md#hv-03-same-value-re-send-renews-the-timer) pass.
2. `renew_nudge` (write target + 0.1 °C, then restore) if HV-03 fails but [HV-04](08-hardware-tado-homekit.md#hv-04-different-value-write-renews-the-timer) passes.
3. `aligned` (the [DC-9](design-constraints.md#dc-9) fallback: identical Tado block boundaries, fallback schedule entered in Heatwise) if HV-02 or HV-04 fails.
4. `disabled`: only for non-Tado hardware; never on Tado zones, because it removes the failsafe.

**Recommendation.** Keep the decision. Run HV-01 to HV-07 and [HV-12](08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback) as mandatory commissioning checks before the MVP relies on the lease, and pick the mode from the results. It is confirmed that `renew_nudge` is acceptable and that `disabled` is never used on Tado zones (see the decision above).

**Impact if unresolved.** If the timer does not apply or is not renewed, a dead HA leaves rooms on its last setpoint indefinitely (no failsafe), or Tado reverts rooms every 2 h while HA is running.

**Raised in.** [08 – Limitations](08-hardware-tado-homekit.md#limitations); [09 – Assumptions and evidence](09-control-logic.md#assumptions-and-evidence); [ADR-012 – Research flags](adr/ADR-012-lease-pattern.md#research-flags); [01](01-requirements.md) (FR-227).

---

<a id="oq-003"></a>
## OQ-003 – Non-admin permissions: schedule editing and phone pairing

- **Category:** Design decision
- **Priority / blocks:** High / MVP (schedule editing); P2 (pairing)
- **Status:** Resolved (2026-11-21)

**Decision.** Pairing, re-pairing, revoking and schedule editing are all **admin-only** (Option 1, but without the setting the recommendation proposed): `devices.allow_user_pairing` is **not shipped** in MVP or P2 and moves to the **Backlog** together with household schedule editing ([FR-912](01-requirements.md#9xx--backlog-improvements)). The admin still chooses the device's `owner_user_id` at pairing (default: the pairing admin).

**Context.** [DC-2](design-constraints.md#dc-2) says configuration needs an HA admin and that non-admins "can control heating but not restructure it". It does not say whether editing a schedule or pairing one's own phone is control or restructuring. In the Tado app any home member can edit the schedule, and every household member who wants geofencing needs a paired phone.

**Evidence.** Baseline in [04 – Permissions](04-ha-integration.md#permissions) when the question was raised: pairing, re-pairing and revoking admin-only by default; a proposed `settings.devices.allow_user_pairing` (default off, now not shipped) would let active, non-read-only users pair and revoke phones they own (`owner_user_id`); listing and revoking other users' devices stays admin-only ([07 – Who may pair](07-auth-and-networking.md#who-may-pair)). Schedule editing is admin-only in MVP; FR-912 (Backlog) would add a setting for household schedule editing ([00 – Users and roles](00-overview.md#users-and-roles)).

**Options.**
1. Both admin-only (current baseline), with own-phone pairing available behind the setting.
2. Enable own-phone pairing by default.
3. Allow household members to edit schedules (all rooms, or per room), via a setting.

**Recommendation.** (Superseded by the decision above.) Keep both admin-only by default; ship `devices.allow_user_pairing` so an admin can enable own-phone pairing without a code change; keep schedule editing admin-only until decided otherwise (Option 3 stays a Backlog *Could*, FR-912).

**Impact if unresolved.** The WebSocket permission matrix and the S-07 paired-devices screen would be built on an assumption; changing it later changes the security model in 04 and 07.

**Raised in.** [04 – Permissions](04-ha-integration.md#permissions) (owning section); [00 – Users and roles](00-overview.md#users-and-roles); [ADR-004 – Research flags](adr/ADR-004-configuration-via-app-websocket.md#research-flags); [ADR-009 – Research flags](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags); [01](01-requirements.md) (FR-208, FR-325, FR-912).

---

<a id="oq-004"></a>
## OQ-004 – Native actions channel (webhook `action` type)

- **Category:** Design decision
- **Priority / blocks:** High / P2
- **Status:** Resolved (2026-11-21)

**Decision.** **Adopted** exactly as specified (Option 1): expiry at most 30 s, `message_id` de-duplicated for 600 s, never queued or retried, at most 1 action per 5 s per device, default allow-list `set_global_mode`, `boost`, `resume_schedule` (restrictable per device), and each action runs as the device's `owner_user_id`. Native actions do not create plain overrides: `boost` is a boost, `resume_schedule` resumes and `set_global_mode` is a mode change.

**Context.** [DC-5](design-constraints.md#dc-5) asks for a Quick Settings tile (Boost/Away), a widget and a notification "Resume" action; [DC-6](design-constraints.md#dc-6) says the app needs only a base URL and a webhook secret. Native components have no HA token by design, so these controls must travel over the per-device signed webhook. That widens the webhook from "presence only" to "limited control".

**Evidence.** Bridging WebView tokens to native code is the pattern behind the 2026 Companion advisory ([GHSA-7jp2-p2fw-mgvf](https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf), accessed 2026-11-21); routing actions through the signed webhook is the research recommendation ([research: auth](research/auth.md)). Parameter set used by 04, 06, 07 and ADR-009: `expires_at − issued_at` ≤ 30 s, expired actions rejected; `message_id` de-duplicated for 600 s (`result: duplicate`); never queued or retried; rate limit 1 action per 5 s per device; per-device allow-list whose default (`settings.devices.default_allowed_actions`) is the three actions `set_global_mode`, `boost`, `resume_schedule`, restrictable per device; each action runs with a `Context` for the device's `owner_user_id` and passes that user's permission checks; an action never makes a structural change ([07 – Native tile and widget actions](07-auth-and-networking.md#native-tile-and-widget-actions), NA-1 to NA-6).

**Options.**
1. Adopt `action` as specified (default allow-list = three actions).
2. Adopt with an empty default allow-list (the admin enables actions per device).
3. Do not adopt: tile, widget and notification actions open the app instead of acting directly.

**Recommendation.** Option 1: a paired phone can already force Away through presence events, so the marginal risk is small, and the [DC-5](design-constraints.md#dc-5) tile and notification features work out of the box. The [DC-5](design-constraints.md#dc-5) rule never to queue control commands stays absolute.

**Impact if unresolved.** FR-328 and FR-611 (P2) cannot be finalised; the tile, widget and "Resume" notification action would have no defined transport.

**Raised in.** [04 – Handler pipeline](04-ha-integration.md#handler-pipeline); [06 – Native control channel](06-android-app.md#native-control-channel); [07 – Native tile and widget actions](07-auth-and-networking.md#native-tile-and-widget-actions); [ADR-009 – Research flags](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags); [01](01-requirements.md) (FR-328, FR-611).

---

<a id="oq-005"></a>
## OQ-005 – Sidebar panel variant (`panel_custom` wrapper vs iframe)

- **Category:** Contradiction with a design constraint ([DC-3](design-constraints.md#dc-3): an HA sidebar panel links to the same app)
- **Priority / blocks:** High / MVP
- **Status:** Resolved (2026-11-22)

**Decision.** A **link-only sidebar panel** (Option 3, a variation from the recommendation). The panel is a minimal `panel_custom` element at `url_path` `heatwise-panel` that shows only an "Open Heatwise" button with a short explanation; the button opens `/heatwise/` in a new browser tab. The panel never embeds the app, never uses `hass.connection` and never frames Authentik. The web UI's "embedded mode" (the `panel_custom` wrapper of Option 1 and the iframe panel of Option 2) is **dropped**, so the UI has two hosts: the browser/installed PWA and the Android WebView. This is the literal reading of [DC-3](design-constraints.md#dc-3) (a sidebar panel that links to the same app). The Unverified points about `hass.connection` stability and `hass` delivery into an `embed_iframe: true` element no longer matter, because the panel uses neither.

**Context.** [DC-3](design-constraints.md#dc-3) asks for a sidebar panel that links to the app. HA has no link-only panel type, so the panel must either embed the app in an iframe or be a `panel_custom` web component. With `auth_oidc`, an iframe panel running its own OAuth would redirect to Authentik inside the frame.

**Evidence.**
- Panel options are `iframe` (sandbox without `allow-top-navigation`) or `panel_custom`, which receives `hass`. Verified ([ha-panel-iframe.ts](https://github.com/home-assistant/frontend/blob/dev/src/panels/iframe/ha-panel-iframe.ts), [panel_custom](https://github.com/home-assistant/core/blob/dev/homeassistant/components/panel_custom/__init__.py), accessed 2026-11-21).
- Authentik is reported to send `X-Frame-Options: DENY`, which would break a first login inside the frame. Unverified, secondary ([goauthentik#9712](https://github.com/goauthentik/authentik/issues/9712), accessed 2026-11-21).
- A panel at `url_path` `heatwise` would make HA's `IndexView` serve the HA frontend for unmatched `/heatwise/...` paths, so the panel uses `heatwise-panel`. Verified ([frontend/__init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py), accessed 2026-11-21).
- `hass.connection` is a frontend-internal contract; its stability is Unverified. Whether `hass` is delivered into an `embed_iframe: true` element is Unverified ([ADR-006](adr/ADR-006-bundled-pwa-and-panel.md#research-flags)).

**Options.**
1. **A:** `panel_custom` thin element at `heatwise-panel` that hands the HA frontend's `hass.connection` to the app (no second login, never frames Authentik), starting with `embed_iframe=False`.
2. **B:** iframe panel whose login opens `/heatwise/` in a new window and picks up tokens through the `storage` event.
3. A panel showing only an "Open app" link.

**Recommendation.** (Superseded by the decision above.) Implement A, keep B behind a code switch, and validate both in the prototype before release.

**Impact if unresolved.** FR-509 could ship a panel that fails at first login (B inside Authentik) or breaks on an HA frontend change (A).

**Raised in.** [04 – Sidebar panel](04-ha-integration.md#sidebar-panel); [05 – Sidebar panel](05-web-ui.md#sidebar-panel-embedded-mode); [07 – HA OAuth for the web UI](07-auth-and-networking.md#ha-oauth-for-the-web-ui) (security view, OA-5); [ADR-006 – Research flags](adr/ADR-006-bundled-pwa-and-panel.md#research-flags); [01](01-requirements.md) (FR-509, NFR-511, OOS-23).

---

<a id="oq-006"></a>
## OQ-006 – Minimum supported HA version

- **Category:** Design decision
- **Priority / blocks:** High / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Minimum HA version **2026.11.0** (Option 1).

**Context.** [DC-1](design-constraints.md#dc-1) does not set a minimum HA version. The design relies on APIs introduced during 2026, and HACS became the built-in Marketplace in 2026.11 ([OQ-014](#oq-014)).

**Evidence.** The design uses `in_zones` for device trackers, `async_get_effective_area_id`, local `brand/` images and the Marketplace. Verified ([device_tracker/entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/device_tracker/entity.py), [entity_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), [HA 2026.11 release](https://www.home-assistant.io/blog/2026/11/04/release-202611/), accessed 2026-11-21; [research: ha-internals](research/ha-internals.md)). Supporting earlier releases would need fallbacks for each of these and would leave users on the legacy standalone HACS ([04 – Minimum HA version](04-ha-integration.md#minimum-ha-version)).

**Options.** (1) Require 2026.11.0. (2) Support earlier releases with fallbacks.

**Recommendation.** Option 1: set `hacs.json` `homeassistant` to **2026.11.0** for the first release, test CI against that version and the current HA beta, and raise the minimum only in a MINOR or MAJOR release with a release-note entry ([11 – hacs.json and manifest.json](11-updates-and-versioning.md#hacsjson-and-manifestjson)).

**Impact if unresolved.** CI matrix, `hacs.json` and the API choices in 04 stay undecided (NFR-007).

**Raised in.** [04 – Minimum HA version](04-ha-integration.md#minimum-ha-version); [11 – hacs.json and manifest.json](11-updates-and-versioning.md#hacsjson-and-manifestjson); [ADR-001 – Research flags](adr/ADR-001-hacs-custom-integration.md#research-flags) and Status; [01](01-requirements.md) (NFR-007).

---

<a id="oq-007"></a>
## OQ-007 – Forward-auth on the HA host

- **Category:** Contradiction with a design constraint ([DC-6](design-constraints.md#dc-6): any reverse-proxy forward-auth in front of HA must bypass `/api/webhook/*`)
- **Priority / blocks:** High / MVP (deployment guidance)
- **Status:** Resolved (2026-11-21)

**Decision.** **No forward-auth on the HA host** is the only supported setup (Option 1); keeping forward-auth with the full bypass list is documented as unsupported.

**Context.** [DC-6](design-constraints.md#dc-6) requires only the webhook path to bypass forward-auth. Research shows that is not enough: forward-auth (for example the Authentik proxy outpost) authenticates with the browser's Authentik session cookie and answers everything else with a login redirect, while the web UI, PWA, WebView and Companion apps use HA bearer tokens on `/auth/token`, `/auth/authorize`, `/api/websocket`, `/api/*` and the unauthenticated `/api/heatwise/version`.

**Evidence.**
- The `auth_oidc` FAQ says a proxy authentication layer "should" be removed after installing it. Verified ([auth_oidc FAQ](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md), accessed 2026-11-21).
- Authentik's proxy docs describe no bearer-token pass-through ([Authentik proxy provider](https://docs.goauthentik.io/add-secure-apps/providers/proxy/), accessed 2026-11-21).
- Community reports say whole-host proxy auth breaks the Companion app unless `/api/webhook/` is excluded (secondary; sources listed in [07 – Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules)).

**Options.**
1. Supported setup: **no forward-auth on the HA host**; the proxy does TLS and `X-Forwarded-For` only; authentication is HA + `auth_oidc` + Authentik MFA.
2. Keep forward-auth with the full bypass list (`/api/webhook/*`, `/auth/*`, `/api/websocket`, `/api/heatwise/version`, …), which leaves little protected.

**Recommendation.** Option 1 as the only supported setup. Keep the [DC-6](design-constraints.md#dc-6) webhook-bypass rule as the minimum rule for anyone who keeps forward-auth anyway, documented as unsupported with the bypass list in [07 – Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules).

**Impact if unresolved.** Users who add forward-auth would break the PWA, WebView and Companion apps in ways that look like integration bugs (NFR-014, NFR-305).

**Raised in.** [07 – Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules) (owning section); [02 – What must be reachable](02-architecture.md#what-must-be-reachable); [ADR-010 – Research flags](adr/ADR-010-public-exposure-authentik.md#research-flags); [01](01-requirements.md) (NFR-014, NFR-305).

---

<a id="oq-008"></a>
## OQ-008 – History charts: phase and per-room statistics sensors

- **Category:** Design decision
- **Priority / blocks:** High / MVP (the sensors; the charts themselves are Backlog)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: the three per-room statistics sensors (room temperature, effective target, heating demand) ship in **MVP**; history charts stay **Backlog**, first among the extras.

**Context.** [DC-4](design-constraints.md#dc-4) lists history charts (temperature, setpoint, heating periods from the recorder/statistics) among the features to replicate, but the [DC-3](design-constraints.md#dc-3) phasing names only MVP, P2, P3 and "extras", so the charts are classified Backlog. Long-range charts need data that only accumulates from the day suitable sensors exist.

**Evidence.** Climate entities get no long-term statistics, raw history is kept for 10 days by default, and statistics accumulate only from the moment a sensor with a `state_class` exists. Verified ([sensor/recorder.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py), [recorder/__init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py), accessed 2026-11-21). The design proposes per-room sensors with `state_class: measurement` ([04 – Statistics sensors](04-ha-integration.md#statistics-sensors-p10)).

**Options.**
1. Charts Backlog (first among the extras); ship three per-room sensors (room temperature, effective target, heating demand) in MVP, enabled by default behind `general.statistics_sensors`.
2. Bring charts forward to an earlier phase.
3. Ship no statistics sensors; charts limited to the raw-history window.

**Recommendation.** Option 1. The cost is three extra entities per room; S-04 hides long ranges when the sensors are missing. Confirm the sensor set and whether charts are wanted earlier.

**Impact if unresolved.** If the sensors ship late, long-range charts start empty when they arrive (FR-701, FR-702).

**Raised in.** [04 – Statistics sensors](04-ha-integration.md#statistics-sensors-p10) (owning section); [00 – Delivery phases](00-overview.md#delivery-phases); [03 – History / Climate Report](03-tado-app-analysis.md#14-history-climate-report); [05 – S-04 History](05-web-ui.md#s-04-history); [10 – Failure modes](10-resilience-and-backup.md#failure-modes) (FM-13); [ADR-019 – Research flags](adr/ADR-019-entities-optional-power-user-surface.md#research-flags); [01](01-requirements.md) (FR-701, FR-702, phase note 5).

---

<a id="oq-009"></a>
## OQ-009 – Tado Off-state revert

- **Category:** Contradiction with a design constraint ([DC-8](design-constraints.md#dc-8) window detection sets a zone Off and Tado keeps a fallback schedule; [DC-9](design-constraints.md#dc-9) lease renewals)
- **Priority / blocks:** High / MVP (and P3 for window handling)
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** Keep "heat first, then setpoint, then verify" (Option 1). The fallback is accepted: if HV-07 shows that HomeKit Off is unreliable, Off becomes a frost setpoint (`general.off_strategy = frost_setpoint`). The frost protection temperature is **`general.frost_protection_temp`, configurable, default 10.0 °C** (was 5.0 °C; range unchanged at 5.0–12.0 °C). It is the floor for every numeric effective target and the value used wherever the design said "5 °C instead of Off": the Tado fallback schedule's former Off blocks, `kind = fallback` schedules in Heatwise and the frost-setpoint Off representation. Defaults such as the away temperature must not be below it. Tado's own device floor (5 °C) when HomeKit Off is used is unchanged. HV-07 runs during MVP development and must pass, with its result logged, before the first release that relies on HomeKit Off.

**Context.** When a Tado room is Off, a HomeKit setpoint write alone does not turn heating on: Tado reverts to Off about 7 s later. A zone left Off by Tado therefore silently ignores setpoints, and the revert falls outside the 5 s context window ([OQ-016](#oq-016)), so it arrives as a user-less change.

**Evidence.** Verified, secondary with a quoted Tado support reply calling this intended ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). HA's `set_temperature` sends the mode only if it differs from the mode HA holds ([homekit_controller/climate.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), accessed 2026-11-21).

**Options.** (1) Adopted design: every numeric write to a Tado zone, including lease renewals, sends `set_hvac_mode: heat` first, then the setpoint, then verifies after `detection.verify_delay_s` (15 s) and retries once; window handling uses `hvac_mode: off` and restores with heat + setpoint; the Tado fallback schedule uses frost-protection blocks instead of Off (originally 5 °C; now `general.frost_protection_temp`, default 10 °C, see the decision so far). (2) If HomeKit Off proves unreliable, write window Off as a frost setpoint in Heat mode (originally 5 °C; now `general.frost_protection_temp`).

**Recommendation.** Keep the decisions with Option 1 ([09 – Write sequence](09-control-logic.md#write-sequence)) and verify with [HV-07](08-hardware-tado-homekit.md#hv-07-off-heat-and-the-off-state-revert); fall back to Option 2 if HV-07 (b) or (d) fails.

**Impact if unresolved.** Rooms could stay Off after a window closes or after Tado's own Off block, while Heatwise believes it is heating them (FR-236).

**Raised in.** [08 – Tado Off-state revert](08-hardware-tado-homekit.md#tado-off-state-revert); [ADR-011 – Research flags](adr/ADR-011-tado-via-homekit-controller.md#research-flags) and Status; [01](01-requirements.md) (FR-236; frost protection temperature: FR-015, FR-203, FR-241).

---

<a id="oq-010"></a>
## OQ-010 – Tado-originated setpoint changes

- **Category:** Contradiction with a design constraint ([DC-9](design-constraints.md#dc-9) default policy: every external change is a manual override until the next block)
- **Priority / blocks:** High / MVP (TF-1); P2 for TF-2/TF-3 (need the recorded fallback schedule, FR-226)
- **Status:** Resolved (2026-11-21)

**Decision.** Re-assert **only when a change can reliably be attributed to Tado** (a narrower Option 1). Every TF rule now requires the value to equal the **recorded Tado fallback schedule** target at that time (within tolerance) **and** a Tado-specific timing condition, so TF-1 (lease lapse) also needs the fallback match; without a recorded fallback schedule, or whenever attribution is uncertain, the change is handled as a manual change under the room policy (documented limitation; residual risk: a person who dials exactly the fallback value at a Tado boundary is re-asserted). The *always revert* loop guard mentioned below no longer exists ([OQ-026](#oq-026)).

**Context.** Tado itself changes setpoints without user action: lease-timer expiry after a failed renewal, the Offline Smart Schedule after an internet loss, discarding offline changes on reconnect, its own open-window shut-off if left enabled, and Tado-app Quick Actions. Under the default policy these would be labelled "Manual – set on device" and Heatwise would stop asserting its schedule until the next block.

**Evidence.** Verified ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), [Tado: open-window detection](https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work), [Tado: device manual change](https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active), accessed 2026-11-21); [08 – Limitations](08-hardware-tado-homekit.md#limitations) (L13).

**Options.**
1. Adopted: rules TF-1 (lease lapse; renewal lease modes only, after a failed renewal), TF-2 (value equals the recorded fallback schedule near a Tado block boundary) and TF-3 (fallback value during a burst) re-assert instead of creating an override; they never count towards the *always revert* loop guard. Tado-app Quick Actions and per-change durations stay user overrides. Without a recorded fallback schedule only TF-1 applies (documented limitation).
2. Literal [DC-9](design-constraints.md#dc-9) rule: treat every Tado-originated change as a manual override.

**Recommendation.** Option 1; validate with [HV-06](08-hardware-tado-homekit.md#hv-06-timer-expiry-hands-control-back-to-tado) and [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up). Related: [OQ-011](#oq-011) (startup case), [OQ-015](#oq-015), [OQ-028](#oq-028).

**Impact if unresolved.** After a lease lapse or internet outage the house could run on Tado's fallback schedule for up to a whole block while the app shows "Manual – set on device" (FR-224).

**Raised in.** [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15); [08 – Limitations](08-hardware-tado-homekit.md#limitations); [ADR-013 – Research flags](adr/ADR-013-external-change-detection.md#research-flags); [ADR-017 – Research flags](adr/ADR-017-reconcile-before-write.md#research-flags); [01](01-requirements.md) (FR-224).

---

<a id="oq-011"></a>
## OQ-011 – Reconciliation of missed transitions at startup

- **Category:** Contradiction with a design constraint ([DC-9](design-constraints.md#dc-9) post-outage reconciliation: a mismatch is a manual override until the next block)
- **Priority / blocks:** High / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 3 (a variation from the recommendation): RM-1 and RM-2 ship **on by default** (`detection.reconcile_missed_transitions` default `true`). Confirm on hardware with [HV-12](08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback).

**Context.** The literal rule keeps a room at an outdated setpoint when a block transition was simply missed during a short restart (the zone still holds the last command), and after an outage longer than the lease it holds Tado's fallback value as "manual" for up to a whole block. This is the most direct challenge to an authoritative decision.

**Evidence.** Mechanism: Timer termination and Offline Smart Schedule (Verified, sources as in [OQ-010](#oq-010)). Rules RM-1 and RM-2 are defined in [09 – Refinement for missed transitions](09-control-logic.md#refinement-for-missed-transitions).

**Options.**
1. Literal rule only (current default).
2. Opt-in rules behind `detection.reconcile_missed_transitions` (default off): **RM-1** write when the actual value equals the persisted last command; **RM-2** write when the actual value equals the recorded Tado fallback target after an outage longer than the lease timer. Neither ever overwrites a value that differs from both.
3. As 2, but enabled by default.

**Recommendation.** Ship Option 2 (off by default, matching the decision) and decide whether to enable it by default (Option 3). Confirm on hardware with [HV-12](08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback).

**Impact if unresolved.** Every HA restart that spans a block boundary leaves rooms on stale targets labelled as manual overrides (FR-235).

**Raised in.** [09 – Refinement for missed transitions](09-control-logic.md#refinement-for-missed-transitions); [ADR-017 – Research flags](adr/ADR-017-reconcile-before-write.md#research-flags) and Status; [01](01-requirements.md) (FR-235).

---

<a id="oq-012"></a>
## OQ-012 – Android developer verification for sideloaded apps

- **Category:** Contradiction with a design constraint ([DC-5](design-constraints.md#dc-5): distribution through GitHub Releases and Obtainium, no Play Store requirement)
- **Priority / blocks:** High / P2 (must be settled before the 2027 global rollout)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 2: a **full** developer account, because Heatwise is a public project. Register the package name and signing key before the 2027 rollout.

**Context.** Android developer verification applies to certified devices running Android 8+. Since 30 Sep 2026 it is enforced only for apps from participating stores in Brazil, Indonesia, Singapore and Thailand; a **global rollout in 2027** will also cover direct APK and Obtainium installs.

**Evidence.** After the rollout, apps whose package name and signing key are not registered need each user's "advanced flow" (developer options, 24 h wait, biometric confirmation) or ADB, and updates fail if the advanced flow is later disabled. A free **limited distribution** account (no ID, up to 20 devices) suits a single household; a **full** account ($25 and identity verification) is needed for wider sharing, and migration from limited to full is one-way. Verified ([Android developer verification FAQ](https://developer.android.com/developer-verification/guides/faq), accessed 2026-11-21). Non-certified ROMs are presumably unaffected (inference, [06 – Distribution](06-android-app.md#distribution)).

**Options.** (1) Limited distribution account (household use). (2) Full account (public project). (3) No registration; document the advanced flow.

**Recommendation.** Keep the decision; register the package name and signing key before the 2027 rollout. Choose the account type from the intended audience (depends on [OQ-001](#oq-001) for the package name).

**Impact if unresolved.** From 2027 new installs and updates via Obtainium would fail or require the advanced flow on most phones (FR-625).

**Raised in.** [06 – Distribution](06-android-app.md#distribution); [00 – Key constraints](00-overview.md#key-constraints); [ADR-018 – Research flags](adr/ADR-018-distribution-github-obtainium.md#research-flags) and Status; [01](01-requirements.md) (FR-625).

---

<a id="oq-013"></a>
## OQ-013 – Server-to-phone notifications without FCM

- **Category:** Design decision
- **Priority / blocks:** High / P2
- **Status:** Resolved (2026-11-21)

**Decision.** As recommended: in-app notices plus locally generated notifications, optionally piggy-backed on webhook responses (E) in P2; UnifiedPush (C) as an opt-in in the Backlog; no FCM (D) and no foreground-service channel (B).

**Context.** [DC-5](design-constraints.md#dc-5) lists notifications such as "window open, heating paused" and "Living room set to 24° on the device" with a Resume action, but does not say how server events reach a backgrounded phone. Without FCM, Doze blocks the network for normal apps.

**Evidence.** Verified (Doze and App Standby, Android docs, cited in [06 – Server → phone delivery without FCM](06-android-app.md#server--phone-delivery-without-fcm)). Options and their status are tabled there: A in-app only; B foreground service with a persistent connection (needs an HA token in native code or a new signed channel; foreground-service type risk); C UnifiedPush (works on de-Googled devices; whether HA offers a sender is Unverified); D FCM (fails on de-Googled phones; needs a Firebase project per self-hoster or a relay); E piggy-back notices on `status`/`geofence` responses (latency follows the event queue).

**Options.** A, B, C, D, E as above, or combinations.

**Recommendation.** MVP/P2 uses A plus locally generated `app_status` notifications (optionally E); add C as an opt-in in the Backlog; avoid B unless a suitable foreground-service type is confirmed; avoid D.

**Impact if unresolved.** FR-613's server-originated notifications have no delivery path while the app is closed.

**Raised in.** [06 – Server → phone delivery without FCM](06-android-app.md#server--phone-delivery-without-fcm); [ADR-007 – Research flags](adr/ADR-007-android-webview-wrapper.md#research-flags) (see also); [01](01-requirements.md) (FR-613).

---

<a id="oq-014"></a>
## OQ-014 – HACS is now the HA Marketplace: wording and badge

- **Category:** Contradiction with a design constraint ([DC-1](design-constraints.md#dc-1): installed through HACS; a README badge that opens the repository in HACS)
- **Priority / blocks:** Medium / MVP (README, docs wording)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: write "HACS (the HA Marketplace from 2026.11)", use the `marketplace_repository` badge (legacy `hacs_repository` alias noted) and add a `config_flow_start?domain=heatwise` badge.

**Context.** From HA 2026.11, HACS is built into core as the Marketplace and the standalone HACS installer stops at 2026.11. The decision's intent (a community-store custom integration, not an add-on) is unaffected.

**Evidence.** Verified ([HA 2026.11 release](https://www.home-assistant.io/blog/2026/11/04/release-202611/), [Marketplace](https://contributors.home-assistant.io/marketplace/), accessed 2026-11-21). The catalog, `hacs.json`, `hacs/action` and the repository layout carry over unchanged. The `hacs_repository` My link is a legacy alias of `marketplace_repository`; both work on all HA versions. Verified ([my.home-assistant.io PR #833](https://github.com/home-assistant/my.home-assistant.io/pull/833), [redirect.json](https://github.com/home-assistant/my.home-assistant.io/blob/main/redirect.json), accessed 2026-11-21).

**Options.** (1) Write "HACS (the HA Marketplace from 2026.11)" and use the `marketplace_repository` badge, noting `hacs_repository` as the legacy alias. (2) Keep the literal "HACS" wording and the `hacs_repository` badge.

**Recommendation.** Option 1, plus a `config_flow_start?domain=heatwise` badge.

**Impact if unresolved.** README and docs would describe an installer that no longer exists on current HA (FR-001).

**Raised in.** [04 – Distribution channel](04-ha-integration.md#distribution-channel); [00 – Key constraints](00-overview.md#key-constraints); [ADR-001 – Research flags](adr/ADR-001-hacs-custom-integration.md#research-flags) and Status; [01](01-requirements.md) (FR-001).

---

<a id="oq-015"></a>
## OQ-015 – Internet down, HA up

- **Category:** Contradiction with a design constraint ([DC-10](design-constraints.md#dc-10) covers only HA being offline); Unverified assumption ([A-4](design-constraints.md#a-4), offline behaviour)
- **Priority / blocks:** Medium / MVP
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** **Best effort** (Option 1): keep lease renewals running and rely on fallback-value matching and burst handling; no extra internet-loss signal is added (Option 2 is not pursued). Only the hardware behaviour remains open: [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up) runs during MVP development and its result is logged before the first release that relies on it.

**Context.** With the Timer setting the lease requires, V3+ devices that lose the cloud while in Manual Control may switch to their Offline Smart Schedule, and changes made offline are discarded on reconnect. HA cannot see the bridge's internet status, so Tado and HA could fight and HA's writes could be silently undone after the internet returns. HomeKit control without internet is supported only by secondary evidence. Whether the Offline Smart Schedule is active on a given installation is also uncertain.

**Evidence.** Verified ([Tado: Offline Smart Schedule](https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices), accessed 2026-11-21); [08 – Offline behaviour summary](08-hardware-tado-homekit.md#offline-behaviour-summary); [10 – Failure modes](10-resilience-and-backup.md#failure-modes) (FM-04, B3, B4, B6); [A-4](design-constraints.md#a-4) status in [01](01-requirements.md#assumption-status) ("Internet down with HA up: Unverified").

**Options.** (1) Keep lease renewals running; rely on TF-1/TF-3 and burst handling ([OQ-028](#oq-028)) as a best-effort proxy for "internet returned"; document FM-04. (2) Additionally detect internet loss from another signal (not designed).

**Recommendation.** Option 1. Run [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up); ask Tado support to confirm the Offline Smart Schedule ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings), item 9). Behaviour stays "uncertain until HV-13" in FM-04.

**Impact if unresolved.** During an internet outage Heatwise may lose control or have setpoints jump on reconnect without anyone knowing (FR-225, FR-807).

**Raised in.** [10 – Failure modes](10-resilience-and-backup.md#failure-modes); [08 – Offline behaviour summary](08-hardware-tado-homekit.md#offline-behaviour-summary); [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15); [ADR-017 – Consequences](adr/ADR-017-reconcile-before-write.md#consequences); [01](01-requirements.md) (FR-225, FR-807).

---

<a id="oq-016"></a>
## OQ-016 – Context-window misattribution

- **Category:** Contradiction with a design constraint ([DC-9](design-constraints.md#dc-9): device-originated changes arrive with a different, user-less context)
- **Priority / blocks:** Medium / MVP
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** Defaults accepted after discussion: context is one of three signals (context + value match + timing); a 10 s debounce, 15 s echo and verification windows, and a single retry on an Off or old-value deviation inside the verification window, with the documented blind spot (a dial turn to Off inside the window is undone once). The timings are tuned from [HV-10](08-hardware-tado-homekit.md#hv-10-echo-latency-and-context) during MVP development and must be logged before the first release.

**Context.** An entity keeps the context of the last service call for **5 s** (`CONTEXT_RECENT_TIME_SECONDS`). Any device-originated change within that window (a dial turn, a rounding echo) is stamped with the integration's own context.

**Evidence.** Verified ([helpers/entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), accessed 2026-11-21); [08 – Context behaviour](08-hardware-tado-homekit.md#context-behaviour).

**Options.** (1) Context as the sole classifier (literal reading). (2) Adopted: context is one signal of three; a state counts as an echo only if its context is the integration's **and** its value matches the commanded value (within the resolution from [OQ-018](#oq-018)); an own-context state with a different value goes to write verification during the verification window, else is an external candidate.

**Recommendation.** Option 2 ([09 – Classification table](09-control-logic.md#classification-table)), consistent with the three-signal design of [DC-9](design-constraints.md#dc-9); measure timings with [HV-10](08-hardware-tado-homekit.md#hv-10-echo-latency-and-context).

**Impact if unresolved.** Dial turns made within 5 s of a write could be swallowed as echoes (FR-221).

**Raised in.** [08 – Context behaviour](08-hardware-tado-homekit.md#context-behaviour); [09 – Facts the classifier relies on](09-control-logic.md#facts-the-classifier-relies-on); [ADR-013 – Research flags](adr/ADR-013-external-change-detection.md#research-flags) and Status; [01](01-requirements.md) (FR-221).

---

<a id="oq-017"></a>
## OQ-017 – Multi-device rooms (one climate entity per Tado device)

- **Category:** Hardware validation
- **Priority / blocks:** High / MVP (raised 2026-11-22: rooms with more than one Tado device are common)
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** Rooms with **more than one Tado device** are common, so `zone_write_mode = all` stays the default and [HV-08](08-hardware-tado-homekit.md#hv-08-multi-device-room-sync) is a **required** commissioning test (priority raised). It runs during MVP development and must pass, with its result logged, before the first release that relies on multi-device rooms.

**Context.** [DC-2](design-constraints.md#dc-2) imports rooms from HA areas. HomeKit Controller creates one `climate` entity per Tado **device**, not per Tado room. Whether a write to one valve changes the targets its siblings in the same Tado room report is Unverified.

**Evidence.** Verified for one entity per device ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21); sibling sync Unverified ([08 – Multi-device rooms](08-hardware-tado-homekit.md#multi-device-rooms)).

**Options.** (1) Adopted: a room holds several zones; `zone_write_mode = all` (default) writes the room target to every zone; same-value sibling updates inside the debounce window count as one change. (2) `zone_write_mode = primary`: write only a designated primary zone.

**Recommendation.** Option 1 by default; decide the default per [HV-08](08-hardware-tado-homekit.md#hv-08-multi-device-room-sync). Lease traffic grows with the number of zones in `all` mode.

**Impact if unresolved.** Sibling propagation could be misread as external changes, and lease traffic doubles needlessly (FR-106).

**Raised in.** [08 – Multi-device rooms](08-hardware-tado-homekit.md#multi-device-rooms); [09 – Value preparation](09-control-logic.md#value-preparation); [ADR-011 – Research flags](adr/ADR-011-tado-via-homekit-controller.md#research-flags) and Status; [01](01-requirements.md) (FR-106).

---

<a id="oq-018"></a>
## OQ-018 – Setpoint step vs device resolution

- **Category:** Hardware validation
- **Priority / blocks:** Medium / MVP
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** Defaults accepted: 0.5 °C step and 0.1 °C tolerance. If [HV-09](08-hardware-tado-homekit.md#hv-09-setpoint-resolution) shows coarser rounding, the tolerance becomes half the device step and the UI uses that step. HV-09 runs during MVP development.

**Context.** The 0.5 °C UI/schedule step and the echo tolerance (`detection.setpoint_tolerance_c`, default 0.1 °C) assume the valve keeps the written value or rounds to 0.5 °C.

**Evidence.** HomeKit advertises 0.1 °C ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21); device behaviour is untested.

**Options.** (1) Keep 0.5 °C and 0.1 °C tolerance. (2) If the device rounds to a coarser step, raise the tolerance to half that step and use the device step in the UI.

**Recommendation.** Keep 0.5 °C; run [HV-09](08-hardware-tado-homekit.md#hv-09-setpoint-resolution) before release and apply Option 2 if needed.

**Impact if unresolved.** Rounded echoes could be classified as external changes and create spurious overrides (FR-202).

**Raised in.** [09 – Validation rules](09-control-logic.md#validation-rules); [01](01-requirements.md) (FR-202).

---

<a id="oq-019"></a>
## OQ-019 – HomeKit entity inventory and `hvac_action` meaning

- **Category:** Unverified assumption ([A-1](design-constraints.md#a-1))
- **Priority / blocks:** Medium / MVP (HV-01, before lease); P3 (HV-15, preheat learning)
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** The hardware tests run **during MVP development** on a prototype integration, not before implementation starts. The integration is built against the documented defaults; [HV-01](08-hardware-tado-homekit.md#hv-01-entity-inventory) and [HV-15](08-hardware-tado-homekit.md#hv-15-hvac_action-semantics) must pass, and their results be logged, before the first release that relies on each behaviour (MVP for HV-01, P3 for HV-15).

**Context.** [A-1](design-constraints.md#a-1) asks which entities and attributes HomeKit Controller exposes for Tado V3+. Research verified most of it, but not on real hardware, and the meaning of `hvac_action` is unknown.

**Evidence.** Verified: one climate entity per device, Off/Heat only, 5–25 °C, humidity; no battery, valve position or heating power ([08 – Entities per Tado device](08-hardware-tado-homekit.md#entities-per-tado-device), [08 – Not exposed](08-hardware-tado-homekit.md#not-exposed), [research: homekit-tado](research/homekit-tado.md)). `hvac_action` meaning Unverified ([01 – Assumption status](01-requirements.md#assumption-status)).

**Options.** If `heatwise` tracks room demand, preheat learning and history heating bands use it; otherwise preheat learns from temperature only and heating bands are relabelled.

**Recommendation.** Run [HV-01](08-hardware-tado-homekit.md#hv-01-entity-inventory) at commissioning and [HV-15](08-hardware-tado-homekit.md#hv-15-hvac_action-semantics) before P3; update [08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities) with the results.

**Impact if unresolved.** New-device detection may mis-handle extra or missing entities; preheat learning and the heating-demand statistics sensor ([OQ-008](#oq-008)) may be based on a misread signal.

**Raised in.** [08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities); [01 – Assumption status](01-requirements.md#assumption-status) (item 1).

---

<a id="oq-020"></a>
## OQ-020 – Integration-wide settings location

- **Category:** Design decision ([DC-2](design-constraints.md#dc-2) asks for the trade-off and a recommendation)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: integration-wide settings live in the Store and are edited in the app through admin-only WebSocket commands; there is no options flow (at most a read-only step pointing to the app).

**Context.** [DC-2](design-constraints.md#dc-2) says integration-wide settings (for example the default away temperature) may live in an HA options flow or in the app.

**Evidence.** Options-flow data lives in `core.config_entries`, not in the Store, which breaks the single-Store rule and JSON export. Applying a change needs an update listener or `OptionsFlowWithReload`; the latter does a full reload (entities unavailable, timers reset). Combining an update listener with reload methods has been deprecated since 2026.6 and becomes an error in 2026.12. Verified ([options flow docs](https://contributors.home-assistant.io/core/integrations/options-flow/), [config entry listener deprecation](https://contributors.home-assistant.io/blog/2026/05/07/config-entry-listener-together-with-reloading-methods), [config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).

**Options.** (1) Store + app via admin-only WebSocket commands. (2) Options flow. (3) Both.

**Recommendation.** Option 1, with no options flow or only a read-only step pointing to the app ([04 – Integration-wide settings](04-ha-integration.md#integration-wide-settings)).

**Impact if unresolved.** Settings storage, export format and runtime-apply semantics stay undecided.

**Raised in.** [ADR-004 – Research flags](adr/ADR-004-configuration-via-app-websocket.md#research-flags) and Status; [04 – Integration-wide settings](04-ha-integration.md#integration-wide-settings).

---

<a id="oq-021"></a>
## OQ-021 – Store cleanup on uninstall

- **Category:** Contradiction with a design constraint ([DC-1](design-constraints.md#dc-1): one HA `Store` file, so uninstalling is clean)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: `async_remove_entry` deletes the Store; the README and the app's About screen state the uninstall order; troubleshooting covers manual deletion.

**Context.** HA does **not** delete Store files when a config entry is removed. Core only calls the integration's `async_remove_entry`, then clears registry and issue links. If the user removes the integration files (HACS/Marketplace uninstall) **before** deleting the entry, `async_remove_entry` cannot run and `.storage/heatwise` is orphaned, including HMAC keys.

**Evidence.** Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).

**Options.** (1) `async_remove_entry` calls `Store.async_remove()`; README and the app's About screen state the uninstall order (delete the entry first); troubleshooting docs mention manual deletion. (2) Accept orphaned files silently.

**Recommendation.** Option 1; keep the decision.

**Impact if unresolved.** Uninstalls in the wrong order leave device keys on disk (FR-004, NFR-005).

**Raised in.** [04 – Removal and uninstall](04-ha-integration.md#removal-and-uninstall); [ADR-003 – Research flags](adr/ADR-003-config-flow-and-single-store.md#research-flags) and Status; [01](01-requirements.md) (FR-004, NFR-005).

---

<a id="oq-022"></a>
## OQ-022 – Pre-migration Store copy vs single-file rule

- **Category:** Contradiction with a design constraint ([DC-1](design-constraints.md#dc-1) single Store file)
- **Priority / blocks:** Medium / MVP (applies at the first major Store migration)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: one transient `.storage/heatwise.pre_migration` copy is written before each major Store migration. It is confirmed not to violate the single-file rule.

**Context.** A major Store migration is the riskiest moment for user data, and users often skip manual backups. A transient copy `.storage/heatwise.pre_migration` is a second file under `.storage/`.

**Evidence.** Inference in [11 – Backup before migration](11-updates-and-versioning.md#backup-before-migration) and [ADR-003](adr/ADR-003-config-flow-and-single-store.md#research-flags).

**Options.** (1) Before a **major** Store migration write one copy (replacing older copies), delete it with the Store on entry removal, and mention it in the `store_migration_failed` Repairs issue. (2) No copy; rely on HA backups and the changelog's backup warning.

**Recommendation.** Option 1: the copy holds no live data and exists only to undo a failed migration. Confirm that it does not violate the single-file decision.

**Impact if unresolved.** A failed major migration without a user backup loses all rooms, schedules and pairings (FR-824).

**Raised in.** [11 – Backup before migration](11-updates-and-versioning.md#backup-before-migration); [ADR-003 – Research flags](adr/ADR-003-config-flow-and-single-store.md#research-flags) and Status; [ADR-016 – Research flags](adr/ADR-016-versioning-and-migrations.md#research-flags) (see also); [01](01-requirements.md) (FR-824).

---

<a id="oq-023"></a>
## OQ-023 – UI/integration skew between update and restart

- **Category:** Contradiction with a design constraint ([DC-7](design-constraints.md#dc-7): a HACS update replaces the integration and the bundled UI together)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: the read-only "Restart Home Assistant to finish updating" state is accepted as a refinement of [DC-7](design-constraints.md#dc-7).

**Context.** On disk the update replaces both together, but updates of a loaded integration need an HA restart; static files are served from disk, so between update and restart the old backend can serve the new UI (and a cached old UI can talk to a newly restarted backend).

**Evidence.** Restart requirement and the Marketplace restart Repair: Verified ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). Whether any layer caches the old static files: Unverified (inference from the static-path design).

**Options.** (1) Adopted: the UI compares its embedded build version with `integration_version` from `/api/heatwise/version`, sends `ui_version` in `heatwise/subscribe` (refused with `ui_version_mismatch`), and shows "Restart Home Assistant to finish updating" read-only when newer. (2) Serve the UI from a version-specific directory chosen at startup.

**Recommendation.** Option 1 ([11 – UI/integration skew before restart](11-updates-and-versioning.md#uiintegration-skew-before-restart), [04 – UI version guard](04-ha-integration.md#ui-version-guard)). Confirm that the restart-pending state is an acceptable refinement of [DC-7](design-constraints.md#dc-7).

**Impact if unresolved.** A new UI could issue commands the running backend does not know (FR-814).

**Raised in.** [05 – Service worker](05-web-ui.md#service-worker); [11 – UI/integration skew before restart](11-updates-and-versioning.md#uiintegration-skew-before-restart); [ADR-016 – Research flags](adr/ADR-016-versioning-and-migrations.md#research-flags) and Status; [01](01-requirements.md) (FR-814).

---

<a id="oq-024"></a>
## OQ-024 – UI bundle delivery: committed build vs `zip_release`

- **Category:** Unverified assumption ([A-11](design-constraints.md#a-11))
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-22)

**Decision.** **`zip_release`** (Option 2, a variation from the recommendation): CI builds the UI and attaches a ZIP of `custom_components/heatwise/` to each GitHub release; `hacs.json` sets `zip_release: true` and `filename`. Built assets are never committed. Whether the Marketplace honours `zip_release` for integrations, and where it reads `hacs.json`, stays **Unverified**; it must be verified on a test repository **before the first public release** (a release-checklist item). **Fallback** if the verification fails: Option 1, CI commits the built UI in release commits only.

**Context.** The Marketplace installs the `custom_components/heatwise/` folder from the released tag unless `hacs.json` sets `zip_release`, so the built UI must be present in the tagged tree.

**Evidence.** Derived from [Marketplace: releases and updates](https://contributors.home-assistant.io/marketplace/guides/releases/) and [Marketplace: hacs.json](https://contributors.home-assistant.io/marketplace/reference/hacs-json/) (accessed 2026-11-21). Whether the Marketplace reads `hacs.json` from inside a `zip_release` asset is Unverified (only a secondary forum report).

**Options.** (1) CI commits the generated UI bundle only in release commits; PRs never contain built assets. (2) `zip_release` with a built asset.

**Recommendation.** (Superseded by the decision above.) Option 1; do not use `zip_release` unless its behaviour is verified.

**Impact if unresolved.** A release could ship without its UI (FR-812).

**Raised in.** [11 – Integration release steps](11-updates-and-versioning.md#integration-release-steps); [ADR-001 – Consequences](adr/ADR-001-hacs-custom-integration.md#consequences); [ADR-016 – Research flags](adr/ADR-016-versioning-and-migrations.md#research-flags) (see also); [01](01-requirements.md) (FR-812).

---

<a id="oq-025"></a>
## OQ-025 – Per-room policies for app changes

- **Category:** Design decision
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 2, extended ([DC-3](design-constraints.md#dc-3) amended): the room policy (`until_next_block`, `fixed_duration`, `until_resumed`) is the **default end condition for app, entity and external overrides**; boost keeps its own fixed duration and `reconciled` overrides stay `until_next_block`. In **MVP**, `heatwise/rooms/override/set` gains an optional `end` and room detail shows a **per-change duration picker** defaulting to the room policy ("Until next schedule change", "For …" 1 h, 2 h, 3 h or custom, "Until I resume"); entity service calls use the room policy. The *always revert* policy mentioned below was dropped ([OQ-026](#oq-026)).

**Context.** [DC-3](design-constraints.md#dc-3) says any app change becomes a manual override that ends at the next schedule block; [DC-9](design-constraints.md#dc-9) introduces per-room override policies for external changes. The design follows both literally: app, entity and action overrides always end at the next block; per-room policies apply to external changes only; *always revert* reverts only external changes; boost keeps its own duration.

**Evidence.** [09 – Override policies](09-control-logic.md#override-policies); [05 – S-02 Room detail](05-web-ui.md#s-02-room-detail).

**Options.** (1) Literal split (current). (2) Extend `fixed_duration` and `until_resumed` to app changes, giving one rule per room (for example a guest room held until resumed from either the dial or the app), which changes [DC-3](design-constraints.md#dc-3).

**Recommendation.** Option 1; the policies may be extended later.

**Impact if unresolved.** Users of *fixed duration* or *until resumed* rooms may be surprised that app overrides still end at the next block.

**Raised in.** [09 – Override policies](09-control-logic.md#override-policies); [05 – S-02 Room detail](05-web-ui.md#s-02-room-detail); [ADR-013 – Research flags](adr/ADR-013-external-change-detection.md#research-flags) and Status.

---

<a id="oq-026"></a>
## OQ-026 – "Always revert" vs "physical controls always work"

- **Category:** Contradiction with a design constraint ([DC-9](design-constraints.md#dc-9) *always revert* policy vs [DC-10](design-constraints.md#dc-10): household members are told that physical valve controls always work)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 2: **`always_revert` is dropped** ([DC-9](design-constraints.md#dc-9) amended), together with its loop guard (`detection.revert_limit_count`, `detection.revert_limit_window_min`, the `revert_suspended_<room_id>` Repairs issue) and its notices, so the [DC-10](design-constraints.md#dc-10) statement that physical valve controls always work now holds unconditionally. Tado's hardware Child Lock remains the user's own option at the device, subject to [HV-14](08-hardware-tado-homekit.md#hv-14-child-lock-and-homekit-writes) ([OQ-050](#oq-050)).

**Context.** Under *always revert*, a dial turn is undone about `debounce_s` plus a few seconds later while HA is running.

**Evidence.** [09 – Override policies](09-control-logic.md#override-policies) (formerly the `always_revert` (soft child lock) section), including the loop guard (revert suspended with a Repairs issue after more than 3 reverts in 10 min).

**Options.** (1) Keep both; scope the [DC-10](design-constraints.md#dc-10) statement to "when HA is not running, and in rooms without *always revert*"; show the policy clearly in room settings. (2) Drop *always revert*.

**Recommendation.** Option 1; keep the loop guard.

**Impact if unresolved.** Household guidance (FR-810) would be wrong for *always revert* rooms.

**Raised in.** [09 – Override policies](09-control-logic.md#override-policies); [ADR-013 – Research flags](adr/ADR-013-external-change-detection.md#research-flags) (see also); [01](01-requirements.md) (FR-219, FR-810).

---

<a id="oq-027"></a>
## OQ-027 – Manual changes during global Off and an open window

- **Category:** Design decision
- **Priority / blocks:** Medium / MVP (Off); P2 (Away); P3 (window)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: manual wins for that room. Overrides made during Off/Away win, external device changes suppress a window episode, and app overrides and boosts made during a window episode apply after it closes.

**Context.** [DC-3](design-constraints.md#dc-3) defines Home/Away/Off and [DC-10](design-constraints.md#dc-10) says physical controls always work, but neither says whether a manual change beats a home-wide Off/Away or an open window.

**Evidence.** [09 – Decisions and rationale](09-control-logic.md#decisions-and-rationale) (D1, D2); [05](05-web-ui.md#per-room-states) shows the dial enabled during global Off and disabled during window open.

**Options.** (1) Adopted: overrides made during Off/Away win for that room; external device changes suppress a window episode; app overrides and boosts made during a window episode apply after it closes; overrides made before a mode change are cleared. (2) Off and window always win, which would revert dial turns and contradict [DC-10](design-constraints.md#dc-10).

**Recommendation.** Option 1.

**Impact if unresolved.** Precedence in effective-target computation stays undefined (FR-210, FR-405).

**Raised in.** [09 – Decisions and rationale](09-control-logic.md#decisions-and-rationale); [ADR-013 – Research flags](adr/ADR-013-external-change-detection.md#research-flags) (see also); [01](01-requirements.md) (FR-210, FR-405).

---

<a id="oq-028"></a>
## OQ-028 – Burst handling overrides room policies

- **Category:** Contradiction with a design constraint ([DC-9](design-constraints.md#dc-9) per-room policies)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: keep burst handling and show the reason in the app, with the burst hold shortened to **3 minutes** (was 10 min); the 2-minute detection window and the threshold are unchanged. Because *always revert* was dropped ([OQ-026](#oq-026)), the deviation from room policies now concerns only `fixed_duration` and `until_resumed` rooms.

**Context.** During a detected burst (at least half of the Tado zones, and at least two, within 2 min), external changes not recognised by TF-3 become `reconciled` overrides until the next block, without writing, regardless of room policy, for up to 10 min. An *always revert* room then does not revert, and *fixed duration* / *until resumed* rooms get a different end condition.

**Evidence.** [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15); the burst threshold is a design heuristic, not a sourced fact.

**Options.** (1) Keep burst handling as specified and show the reason in the app. (2) Apply room policies even during bursts (risking a write fight with a Tado-wide event).

**Recommendation.** Option 1: a burst most likely comes from Tado itself (Offline Smart Schedule, reconnect discard). Validate the threshold with [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up).

**Impact if unresolved.** FR-225 remains provisional.

**Raised in.** [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15); [ADR-013 – Research flags](adr/ADR-013-external-change-detection.md#research-flags) and Status.

---

<a id="oq-029"></a>
## OQ-029 – Home screen additions beyond "Nothing else"

- **Category:** Contradiction with a design constraint ([DC-3](design-constraints.md#dc-3) home screen: rooms with large current temperature, small target and heating indicator, and nothing else)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: exactly the listed home-screen additions and nothing more.

**Context.** Without some additions a user cannot tell from the home screen why a room is at an unexpected target (override, window, unavailable). Tado itself shows contextual Quick Actions such as "Resume Schedule" only when a room is off-schedule.

**Evidence.** Verified ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21); additions listed in [05 – S-01 Home](05-web-ui.md#s-01-home).

**Options.** (1) Accept exactly these additions: at most one status glyph per tile; a "Resume all" row only while an override exists; a settings icon with an admin badge dot; one connection banner slot (also used for the other UI-state banners); a one-line automatic-Away caption (P2); admin notices in the banner slot. (2) Strict minimalism: drop the glyph, "Resume all" and caption; move admin notices to Settings.

**Recommendation.** Option 1 and nothing more.

**Impact if unresolved.** FR-510 stays provisional.

**Raised in.** [05 – S-01 Home](05-web-ui.md#s-01-home); [01](01-requirements.md) (FR-510).

---

<a id="oq-030"></a>
## OQ-030 – Schedule time granularity

- **Category:** Design decision
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: 15-minute grid with a 15-minute minimum block.

**Context.** The lease fallback of [DC-9](design-constraints.md#dc-9) (align Tado's block boundaries with the integration's) and the hand-set fallback schedule ([DC-8](design-constraints.md#dc-8)) only work if Heatwise block boundaries can be reproduced in Tado.

**Evidence.** Tado's editor enforces a 15-minute minimum block ([Tado: Smart Schedule](https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule), accessed 2026-11-21). In `aligned` lease mode boundaries must be identical.

**Options.** (1) 15-minute grid with a 15-minute minimum block (SCH-4). (2) Finer grid (cannot be mirrored in Tado).

**Recommendation.** Option 1 ([09 – Validation rules](09-control-logic.md#validation-rules)).

**Impact if unresolved.** Schedule validation (FR-202) and the `aligned` fallback stay undefined.

**Raised in.** [03 – Smart Schedule editor](03-tado-app-analysis.md#7-smart-schedule-editor).

---

<a id="oq-031"></a>
## OQ-031 – Boost scope and defaults

- **Category:** Design decision
- **Priority / blocks:** Medium / MVP (per-room boost); P2 (Android tile)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: both boost scopes as proposed (per-room boost in room detail in MVP, home-wide boost on the Android tile in P2 and in the web UI in the Backlog), with defaults of 30 min at 25 °C.

**Context.** The glossary defines boost as a room-level override; [DC-5](design-constraints.md#dc-5) mentions a "Boost" tile without a scope.

**Evidence.** Tado's only V3+ boost is home-wide (all rooms, maximum temperature, 30 min) ([Tado: Quick Actions](https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3), accessed 2026-11-21). 25 °C is the HomeKit maximum for Tado V3+ ([08 – Entities per Tado device](08-hardware-tado-homekit.md#entities-per-tado-device)).

**Options.** (1) Adopted: both scopes; per-room boost in room detail (MVP); home-wide boost on the Android tile (P2) and in the web UI (Backlog); defaults 30 min at 25 °C, configurable (`general.boost_duration_min`, `general.boost_temp`). (2) Per-room only; the tile boosts a chosen room.

**Recommendation.** Option 1 ([09 – Boost](09-control-logic.md#boost)); confirm the tile's scope.

**Impact if unresolved.** FR-611's Boost tile semantics remain provisional.

**Raised in.** [03 – Boost](03-tado-app-analysis.md#5-boost); [09 – Boost](09-control-logic.md#boost).

---

<a id="oq-032"></a>
## OQ-032 – No Tado schedule resume via HomeKit

- **Category:** Contradiction with a design constraint ([DC-8](design-constraints.md#dc-8) Tado failsafe and "Resume" semantics; HomeKit offers no Auto mode)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: "Resume" always means Heatwise's schedule; the uninstall consequence is documented.

**Context.** `TargetHeatingCoolingState` offers only Off and Heat (max value 1), with no Auto, so HA cannot tell Tado to resume its own schedule through HomeKit.

**Evidence.** Verified ([HA #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21); secondary ([HA community: no hvac_mode auto](https://community.home-assistant.io/t/tado-via-homekit-controller-no-hvac-mode-auto/252623), accessed 2026-11-21).

**Options.** (1) "Resume schedule" in Heatwise always means the integration's schedule; Tado's schedule resumes only when its manual-control timer expires ([ADR-012](adr/ADR-012-lease-pattern.md)); document that after uninstalling Heatwise zones stay manual until that timer ends or the user taps Resume in the Tado app. (2) Use the cloud API to resume (adds a cloud dependency).

**Recommendation.** Option 1.

**Impact if unresolved.** Users may expect "Resume" to hand control back to Tado; the uninstall guidance would be incomplete.

**Raised in.** [ADR-011 – Research flags](adr/ADR-011-tado-via-homekit-controller.md#research-flags) and Status.

---

<a id="oq-033"></a>
## OQ-033 – `auth_oidc` maturity and private-API dependency

- **Category:** External dependency; Unverified assumption ([A-9](design-constraints.md#a-9), maturity and outage aspects)
- **Priority / blocks:** Medium / MVP
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: keep `auth_oidc`, pin its version and test it with each HA update.

**Context.** [DC-6](design-constraints.md#dc-6) relies on the community `auth_oidc` integration for Authentik login.

**Evidence.**
- First stable release v1.0.1 (2026-04-20), latest v1.2.1 (2026-08-19); single maintainer; one published advisory (open redirect / XSS, fixed in v1.2.0); no independent audit found. Verified ([releases](https://github.com/christiaangoossens/hass-oidc-auth/releases), [advisories](https://github.com/christiaangoossens/hass-oidc-auth/security/advisories), accessed 2026-11-21).
- It modifies private HA internals (`hass.auth._providers`, the core `/auth/authorize` route), so an HA update could break login. Verified ([auth_oidc `__init__.py`](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/__init__.py), accessed 2026-11-21).
- Behaviour on HA restart while Authentik is down is Medium confidence (inferred from code, not tested) ([07 – Authentik outage](07-auth-and-networking.md#authentik-outage)); how Authentik treats the unknown `groups` scope is Unverified ([07 – HA-side configuration](07-auth-and-networking.md#ha-side-configuration)).

**Options.** (1) Keep it: pin the version, test it with every HA update, rely on break-glass plus existing tokens if it breaks. (2) Replace it with another login path (would change [DC-6](design-constraints.md#dc-6)).

**Recommendation.** Option 1; test the Authentik-down restart case once during commissioning.

**Impact if unresolved.** An HA update could block all Authentik logins until the dependency catches up.

**Raised in.** [ADR-010 – Research flags](adr/ADR-010-public-exposure-authentik.md#research-flags) and Status; [07 – Component facts](07-auth-and-networking.md#component-facts).

---

<a id="oq-034"></a>
## OQ-034 – PWA and WebView behaviour to confirm in the prototype

- **Category:** Unverified assumption ([A-8](design-constraints.md#a-8) and [A-10](design-constraints.md#a-10))
- **Priority / blocks:** Medium / MVP (PWA); P2 (WebView)
- **Status:** Open – needs research (prototype tests)

**Decision so far (2026-11-22).** The prototype checks run **during MVP development**, not before implementation starts. The implementation is built against the documented design; each check must pass, with its result logged, before the first release that relies on the behaviour (MVP for the PWA items, P2 for the WebView and Android login items).

**Context.** Several web-runtime behaviours the design relies on are not stated in primary docs.

**Evidence.**
- **PWA login (item 8):** in an installed PWA the login pages are outside the `/heatwise/` scope; browsers typically show them in an in-app browser view and return at the `redirect_uri`. Unverified ([05 – Authentication in the UI](05-web-ui.md#authentication-in-the-ui), AUTH-02; [research: auth](research/auth.md)).
- **WebView `localStorage` persistence across app restarts (item 10):** no longer used for HA tokens since the browser login ([OQ-038](#oq-038)); still relied upon for the offline snapshot and UI preferences; Unverified ([06 – WebView settings](06-android-app.md#webview-settings)).
- **Android browser login: `client_id`/`redirect_uri` acceptance (added 2026-11-21):** whether HA's IndieAuth checks accept option A (custom-scheme redirect declared with `<link rel="redirect_uri">` on a page the integration serves) or option B (App Link redirect on the HA host). Unverified ([07 – Android app login](07-auth-and-networking.md#android-app-login-browser-login)).
- **Top-frame check in the JS bridge (added 2026-11-21):** whether `addWebMessageListener` reliably reports that a message came from the top-level frame, which `get_external_auth` relies on to hand out access tokens. Unverified ([06 – JS bridge](06-android-app.md#js-bridge)).
- **WebView service-worker cache parity with Chrome:** Unverified ([06 – Service worker](06-android-app.md#service-worker)).
- **WebView `blob:` downloads** without an app handler: Unverified; the design uses a bridge message instead ([06 – WebView settings](06-android-app.md#webview-settings)).

**Options.** Confirm each in the prototype; if one fails, adopt the fallback named in the owning section (for example a token handover or re-login prompt).

**Recommendation.** Make these prototype test cases before MVP (PWA) and P2 (WebView).

**Impact if unresolved.** Users could be logged out on every app restart, or the PWA login could strand users outside the app.

**Raised in.** [01 – Assumption status](01-requirements.md#assumption-status) (items 8, 10); owning sections linked above.

---

<a id="oq-035"></a>
## OQ-035 – Geofencing on devices without Google Play services

- **Category:** Contradiction with a design constraint ([DC-5](design-constraints.md#dc-5) geofencing through Android's Geofencing API, which is part of Google Play services)
- **Priority / blocks:** Medium / P2
- **Status:** Resolved (2026-11-21)

**Decision.** Option 3 (a variation from the recommendation): **Google Play services are required** for geofencing. Without them the app still works (WebView UI, manual control) but geofencing is unavailable and the app says so ("Geofencing needs Google Play services"); microG and other de-Googled phones get no geofencing, and the degraded AOSP mode is not a product feature.

**Context.** Obtainium users are likely to include de-Googled phones, where the Geofencing API is missing or degraded.

**Evidence.** microG lists Geofencing as "None"; on GrapheneOS it is available only with sandboxed Play, and geofencing under its location rerouting is Unverified. Verified ([microG implementation status](https://github.com/microg/GmsCore/wiki/Implementation-Status), [GrapheneOS usage](https://grapheneos.org/usage), accessed 2026-11-21). The AOSP fallback `addProximityAlert` is throttled to about one check per 30 min in the background. Verified ([SystemSettingsHelper.java](https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/location/injector/SystemSettingsHelper.java), accessed 2026-11-21). HA's Companion "minimal" flavour drops location presence entirely ([06 – Geofence provider abstraction](06-android-app.md#geofence-provider-abstraction)).

**Options.** (1) Provider abstraction with a documented degraded AOSP mode; detect Play services at runtime and show the active mode and expected latency. (2) Additionally an opt-in foreground-service location provider (persistent notification; positions stay on the phone). (3) Play services required.

**Recommendation.** Option 1 now, Option 2 as a later option; keep the decision.

**Impact if unresolved.** Presence would silently fail or lag on de-Googled phones.

**Raised in.** [06 – Geofence provider abstraction](06-android-app.md#geofence-provider-abstraction); [ADR-008 – Research flags](adr/ADR-008-two-ring-geofencing.md#research-flags) and Status.

---

<a id="oq-036"></a>
## OQ-036 – Approach-ring default radius vs preheat lead time

- **Category:** Contradiction with a design constraint ([DC-5](design-constraints.md#dc-5) approach ring of about 2–5 km, configurable, to trigger preheat)
- **Priority / blocks:** Medium / P2
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: default approach radius 5 km, configurable 2–20 km.

**Context.** A small ring gives little useful lead time for radiator preheat.

**Evidence.** Typical geofence alert latency is under 2 min, about 2–3 min under background limits, and up to about 6 min for a stationary device. Verified ([Android geofencing](https://developer.android.com/develop/sensors-and-location/location/geofencing), accessed 2026-11-21). A 2 km ring at driving speed may give only a few minutes of lead.

**Options.** (1) Default 5 km, configurable 2–20 km (`presence.rings.approach_radius_m`); approach-triggered preheat (the arrival lift) is best effort and ends after `presence.approach_timeout_min` without a home `enter`. (2) Keep 2–5 km strictly.

**Recommendation.** Option 1 ([09 – Approach lead time](09-control-logic.md#approach-lead-time)).

**Impact if unresolved.** FR-313, FR-318 and FR-605 ranges stay provisional.

**Raised in.** [06 – Rings](06-android-app.md#rings); [09 – Approach lead time](09-control-logic.md#approach-lead-time); [ADR-008 – Research flags](adr/ADR-008-two-ring-geofencing.md#research-flags) and Status; [01](01-requirements.md) (FR-313, FR-318, FR-605).

---

<a id="oq-037"></a>
## OQ-037 – Silent phones and automatic Away

- **Category:** Design decision
- **Priority / blocks:** Medium / P2
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: unknown (silent) phones are excluded from house presence and raise a Repairs issue; `phone_stale_h` stays tunable.

**Context.** [DC-5](design-constraints.md#dc-5) relies on enter/exit events only, so a phone at home sends nothing for days. With the 12 h status heartbeat, a phone becomes `unknown` after `phone_stale_h` (36 h) of silence and is excluded from house presence; if every other phone is away, the house goes Away although that person may be home.

**Evidence.** [09 – House presence](09-control-logic.md#house-presence); [06 – Webhook message types](06-android-app.md#webhook-message-types). Stale events are record-only.

**Options.** (1) Exclude unknown phones, raise `phone_stale_<device_id>`, the admin tunes `phone_stale_h`. (2) Count unknown phones as home (one broken phone blocks Away indefinitely).

**Recommendation.** Option 1; guest/no-phone presence stays Backlog ([DC-4](design-constraints.md#dc-4)).

**Impact if unresolved.** FR-314 and FR-621 stay provisional.

**Raised in.** [09 – House presence](09-control-logic.md#house-presence); [01](01-requirements.md) (FR-314, FR-621).

---

<a id="oq-038"></a>
## OQ-038 – Authentik passkeys in the Android WebView

- **Category:** Contradiction with a design constraint ([DC-6](design-constraints.md#dc-6) standard HA tokens keep working; login through Authentik)
- **Priority / blocks:** Medium / P2
- **Status:** Resolved (2026-11-21)

**Decision.** Option 2, brought forward to **v1** (a variation from the recommendation): the app signs in to HA through an **Auth Tab** (Custom Tab fallback) on HA's `/auth/authorize`, so passkeys work in the real browser, exchanges the code at `/auth/token`, keeps the **refresh token in native code** (Keystore-encrypted) and hands only access tokens to the WebView through the origin-restricted, top-frame-only bridge; sign-out and unpair revoke the refresh token. Native code therefore now holds an HA refresh token, which the design previously avoided; the `client_id`/`redirect_uri` choice and whether HA's IndieAuth checks accept it are Unverified until the prototype test named in [06](06-android-app.md).

**Context.** Password and TOTP logins work in the WebView, but WebAuthn/passkey login to Authentik does not without extra setup.

**Evidence.** WebAuthn in WebView needs `androidx.webkit` WebAuthn support bridged to Credential Manager and an `assetlinks.json` on the relying-party (Authentik) domain; Google recommends Auth Tab for OIDC identity providers, whose tokens land in the browser, not the WebView. Verified ([Credential Manager for WebView](https://developer.android.com/identity/sign-in/credential-manager-webview), [Auth Tab](https://developer.chrome.com/docs/android/custom-tabs/guide-auth-tab), accessed 2026-11-21). Credential Manager also pulls in a Play-services dependency ([06 – Login inside the WebView](06-android-app.md#login-inside-the-webview)).

**Options.** (1) v1 supports password + TOTP in the WebView; document that passkeys need `assetlinks.json` for this app's package and signing-key fingerprint on the user's Authentik host. (2) Later: browser login (Auth Tab) with native token handover (HA's external-auth pattern).

**Recommendation.** Option 1; evaluate Option 2 as a Backlog item.

**Impact if unresolved.** Passkey-only Authentik users cannot log in to the app.

**Raised in.** [06 – Login inside the WebView](06-android-app.md#login-inside-the-webview); [07 – Login flows](07-auth-and-networking.md#login-flows); [ADR-007 – Research flags](adr/ADR-007-android-webview-wrapper.md#research-flags) and Status.

---

<a id="oq-039"></a>
## OQ-039 – Preheat ends "until next block" overrides early

- **Category:** Design decision
- **Priority / blocks:** Medium / P3
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: `preheat.end_overrides_early` defaults to `false`, and the setting is offered.

**Context.** Ending an `until_next_block` override at preheat start (up to `preheat.max_lead_min` before the boundary) would change the rule that a manual override ends at the next schedule block ([DC-3](design-constraints.md#dc-3), [DC-9](design-constraints.md#dc-9)); keeping it means the next block may start cold in that room.

**Evidence.** [09 – Interaction with overrides](09-control-logic.md#interaction-with-overrides).

**Options.** (1) `preheat.end_overrides_early = false` (default; preheat skipped for that block). (2) Default `true`.

**Recommendation.** Option 1; offer the setting.

**Impact if unresolved.** None for MVP; P3 preheat default stays provisional.

**Raised in.** [09 – Interaction with overrides](09-control-logic.md#interaction-with-overrides).

---

<a id="oq-040"></a>
## OQ-040 – Reconnect glitch values

- **Category:** Hardware validation
- **Priority / blocks:** Low / MVP
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** The hardware tests run **during MVP development** on a prototype integration, not before implementation starts. The integration is built with the documented plausibility filter and settle window; [HV-11](08-hardware-tado-homekit.md#hv-11-reconnect-bogus-values) must pass, with its result logged, before the first release that relies on it.

**Context.** Values seen right after a HomeKit reconnect (for example 100 °C, 100 % humidity, wrong mode) would be read as manual changes or big mismatches and pollute preheat learning.

**Evidence.** [08 – Reliability: transient bogus values](08-hardware-tado-homekit.md#reliability-transient-bogus-values); [research: homekit-tado](research/homekit-tado.md).

**Options.** Adopted: ignore updates during a settle window after `unavailable` → available (at least one 60 s poll); reject implausible readings (outside −10…45 °C, `cooling` on heating-only hardware) ([09 – Zone readings and plausibility filter](09-control-logic.md#zone-readings-and-plausibility-filter-p14)).

**Recommendation.** Keep the filter; characterise with [HV-11](08-hardware-tado-homekit.md#hv-11-reconnect-bogus-values) and tune the settle window.

**Impact if unresolved.** Spurious overrides after bridge reconnects.

**Raised in.** [08 – Reliability: transient bogus values](08-hardware-tado-homekit.md#reliability-transient-bogus-values).

---

<a id="oq-041"></a>
## OQ-041 – Schedule-mirror operating limits (quota and token lifetime)

- **Category:** Contradiction with a design constraint ([DC-8](design-constraints.md#dc-8) opt-in mirror pushes after schedule edits only); Unverified assumption ([A-5](design-constraints.md#a-5), quota cost of token refresh)
- **Priority / blocks:** Low / Backlog
- **Status:** Resolved (2026-11-21)

**Decision.** The quota rules are adopted, and the token uses option (a): a **weekly light refresh** with an immediate Store save.

**Context.** The mirror pushes the fallback schedule to Tado's rate-limited cloud API.

**Evidence.**
- Official limits: **100 requests/day** without Auto-Assist, 20,000/day with it; remaining quota in a `ratelimit` header; during Tado's ramp-down many free accounts still see 1,000/day. Verified ([Tado: REST API limits](https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage), [HA #151223](https://github.com/home-assistant/core/issues/151223), accessed 2026-11-21). A full push for 8 zones is about 72 calls (research estimate, [research: tado-app](research/tado-app.md)). Daily reset about 12:00 CET (Verified, Medium, per [HA docs: Tado](https://www.home-assistant.io/integrations/tado/), accessed 2026-11-21).
- Refresh tokens **rotate** on every use and expire after at most **30 days**. Verified ([Tado: REST API authentication](https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api), accessed 2026-11-21). Whether a refresh costs REST quota is Unverified.

**Options.** Quota: budget for 100/day, write only changed zones and day types, honour `ratelimit`, defer past the reset, show "mirror pending", never retry in a loop. Token: (a) light scheduled refresh (e.g. weekly) with an immediate Store save; (b) accept expiry and raise a Repairs issue to re-authenticate when a push is pending.

**Recommendation.** Adopt the quota rules; choose (a) or (b) (option (a) adds periodic token traffic outside the after-edits-only rule).

**Impact if unresolved.** The Backlog mirror (FR-901) cannot be specified.

**Raised in.** [ADR-015 – Research flags](adr/ADR-015-optional-tado-cloud-schedule-mirror.md#research-flags) and Status.

---

<a id="oq-042"></a>
## OQ-042 – targetSdk 37 and local network access

- **Category:** Contradiction with a design constraint ([DC-6](design-constraints.md#dc-6) the app needs only a base URL and a webhook secret)
- **Priority / blocks:** Low / P2 (only when moving to API 37)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 2 (a variation from the recommendation): target API **37 now**. The app requests `ACCESS_LOCAL_NETWORK` at runtime when the base URL resolves to a private address (at pairing and on network change), with a clear error if denied, and accounts for Certificate Transparency being on by default (private-CA users get a network-security-config note).

**Context.** With targetSdk 37, an HA base URL that resolves to a LAN address (split-horizon DNS at home) silently times out unless `ACCESS_LOCAL_NETWORK` is granted, including WebView traffic. Certificate Transparency is also on by default for API 37 targets, which matters for private CAs.

**Evidence.** Verified ([Local network permission](https://developer.android.com/privacy-and-security/local-network-permission), accessed 2026-11-21).

**Options.** (1) Target API 36 first; before 37 add a conditional runtime request when the base URL resolves to a private address, with a clear error if denied. (2) Move to 37 immediately.

**Recommendation.** Option 1; the pairing data is unchanged, so the decision stands.

**Impact if unresolved.** Home-LAN users would lose connectivity after a targetSdk bump (NFR-601).

**Raised in.** [06 – Network security configuration](06-android-app.md#network-security-configuration); [ADR-007 – Research flags](adr/ADR-007-android-webview-wrapper.md#research-flags) and Status; [01](01-requirements.md) (NFR-601).

---

<a id="oq-043"></a>
## OQ-043 – Rotate-on-confirm pairing

- **Category:** Design decision
- **Priority / blocks:** Low / P2 (v1 pairing, `api_version` 1; originally Backlog, a later `api_version`)
- **Status:** Resolved (2026-11-21)

**Decision.** Option 2 **in v1**, as part of `api_version` 1 (a variation from the recommendation). The QR carries a short-lived **pairing key** `K_p` and `pairing_kid`; the signed response to a `K_p`-signed `pair_confirm` delivers a fresh long-term `key` and `kid`, and the device moves `pending` → `confirming` → `active` on its first request signed with the new key, at which point `K_p` is deleted and never accepted again. A retried `pair_confirm` with the same `message_id` gets the cached response; one with a different `message_id` while `confirming` or later is rejected (`pairing_already_confirmed`), raises an admin notice and needs a re-pair; an unconfirmed device is discarded when the 10-minute pairing expires.

**Context.** [DC-5](design-constraints.md#dc-5) puts a per-device secret in the QR; the baseline uses that secret as the long-term key, so a photographed or screenshotted QR (the "Show as text" fallback invites copying) stays usable until the device is revoked or re-paired.

**Evidence.** [07 – Confirmation](07-auth-and-networking.md#confirmation); [06 – Pairing flow](06-android-app.md#pairing-flow).

**Options.** (1) Baseline for v1. (2) Later API version: the signed `pair_confirm` response delivers a fresh key `K2` (signed with `K`, inside TLS) that replaces the QR key; 06 imports `K2`, deletes `K` and confirms with `status`; 04 adds the states and key purposes.

**Recommendation.** Option 1 now; consider Option 2 later. Until then the short pairing expiry, hiding the QR after pairing and the `device_label` confirmation are the mitigations.

**Impact if unresolved.** A leaked QR remains a valid device key until revocation.

**Raised in.** [07 – Confirmation](07-auth-and-networking.md#confirmation) (flag and sequence diagram); [ADR-009 – Research flags](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags) and Status.

---

<a id="oq-044"></a>
## OQ-044 – HomeKit pairing after restore to new hardware

- **Category:** Hardware validation
- **Priority / blocks:** Low / MVP (restore procedure)
- **Status:** Resolved (2026-11-22)

**Decision.** As recommended: treat HomeKit re-pairing after a restore onto new hardware as **possibly required**, keep the bridge setup codes safe, and **verify in the first restore drill** (BK-4, [10 – R-2 Restore onto new hardware](10-resilience-and-backup.md#r-2-restore-onto-new-hardware)).

**Context.** It is unknown whether restoring an HA backup onto new hardware keeps the Tado bridge's HomeKit pairing working; that depends on where HomeKit Controller stores its pairing keys and whether the bridge identifies the controller by those keys alone. Neither was researched.

**Evidence.** [10 – R-2 Restore onto new hardware](10-resilience-and-backup.md#r-2-restore-onto-new-hardware); the bridge setup code cannot be regenerated (Tado HomeKit setup article, cited there).

**Options.** Treat re-pairing as possibly required; keep the setup code safe; verify during the first restore test (BK-4).

**Recommendation.** As above.

**Impact if unresolved.** A hardware failure could leave the household without the bridge setup code and without control.

**Raised in.** [10 – R-2 Restore onto new hardware](10-resilience-and-backup.md#r-2-restore-onto-new-hardware); [ADR-011 – Consequences](adr/ADR-011-tado-via-homekit-controller.md#consequences).

---

<a id="oq-045"></a>
## OQ-045 – Battery status unavailable via HomeKit

- **Category:** Design decision ([A-1](design-constraints.md#a-1) records battery as not exposed)
- **Priority / blocks:** Low / Backlog
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: battery status is out of scope for Tado V3+; an optional user-mapped battery sensor stays a Backlog *Could*.

**Context.** Tado V3+ battery state is not exposed via HomeKit Controller.

**Evidence.** Verified ([HA #160136 diagnostics](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21; [HA community: replacing Tado cloud](https://community.home-assistant.io/t/tado-radiator-valves-replacing-tado-cloud/873000), secondary, accessed 2026-11-21).

**Options.** (1) No battery feature for Tado V3+; household members rely on the Tado app's low-battery indication. (2) Accept any optional battery sensor the user maps (Backlog *Could*), never required ([DC-1](design-constraints.md#dc-1), [DC-8](design-constraints.md#dc-8)).

**Recommendation.** Option 1, with Option 2 as Backlog.

**Impact if unresolved.** None for MVP.

**Raised in.** [03 – Care & Protect](03-tado-app-analysis.md#16-care--protect).

---

<a id="oq-046"></a>
## OQ-046 – Hot water scope

- **Category:** Design decision ([A-2](design-constraints.md#a-2): Verified not exposed)
- **Priority / blocks:** Low / Backlog
- **Status:** Resolved (2026-11-21)

**Decision.** Option 1: hot water is out of scope and stays in the Tado app.

**Context.** [DC-4](design-constraints.md#dc-4) does not mention hot water, and [DC-8](design-constraints.md#dc-8) keeps the boiler with Tado.

**Evidence.** HomeKit does not expose Tado hot water ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21); control would need the rate-limited cloud API. Recorded as OOS-5 in [01](01-requirements.md).

**Options.** (1) Out of scope; hot water stays in the Tado app. (2) Cloud-based control (adds a cloud dependency the design constraints avoid).

**Recommendation.** Option 1; revisit only if future hardware exposes hot water locally.

**Impact if unresolved.** None.

**Raised in.** [03 – Hot water](03-tado-app-analysis.md#18-hot-water).

---

<a id="oq-047"></a>
## OQ-047 – iOS PWA support level

- **Category:** Design decision
- **Priority / blocks:** Low / MVP (support statement only)
- **Status:** Resolved (2026-11-21)

**Decision.** **iOS is not supported** (neither option): Heatwise supports Android and desktop browsers only, the iOS best-effort wording is removed, and iOS is recorded as an out-of-scope item in [01 – Out of scope](01-requirements.md#out-of-scope).

**Context.** The design constraints target Android (APK) and a standalone PWA but does not name iOS. iOS home-screen web-app storage separation, service-worker behaviour and background limits were not researched (Unverified).

**Evidence.** [05 – PWA manifest](05-web-ui.md#pwa-manifest).

**Options.** (1) Best effort: the UI must work, no iOS-specific features; UI help says a new sign-in may be needed after adding to the home screen; test once on a current iOS version before claiming support. (2) Full iOS support (needs research).

**Recommendation.** Option 1.

**Impact if unresolved.** iOS household members may hit unexplained re-logins.

**Raised in.** [05 – PWA manifest](05-web-ui.md#pwa-manifest).

---

<a id="oq-048"></a>
## OQ-048 – Tado X via Matter: timer behaviour and parity

- **Category:** Unverified assumption ([A-6](design-constraints.md#a-6))
- **Priority / blocks:** Low / Backlog (future hardware)
- **Status:** Resolved (2026-11-22)

**Decision.** There are **no Tado X plans**; the supported hardware is Tado V3+ only. Tado X remains a future option behind [HV-18](08-hardware-tado-homekit.md#hv-18-tado-x-over-matter-future), which would be run before any Tado X support; the hardware-agnostic core ([DC-8](design-constraints.md#dc-8)) is unchanged.

**Context.** [DC-8](design-constraints.md#dc-8) requires a hardware-agnostic core so Tado X (Matter over Thread) could be used later.

**Evidence.** A Tado X Matter entity has the same Off/Heat + setpoint shape as V3+ via HomeKit (Verified, Medium); multi-admin is supported; no schedule resume via Matter; reliability reports are mixed; whether the manual-control Timer applies to Matter commands is Unverified ([08 – Tado X via Matter](08-hardware-tado-homekit.md#tado-x-via-matter), with sources there; [research: homekit-tado](research/homekit-tado.md)).

**Options.** Before supporting Tado X, re-run HV-01, HV-02, HV-03, HV-07 and HV-10 over Matter ([HV-18](08-hardware-tado-homekit.md#hv-18-tado-x-over-matter-future)) and document quirks under [08 – Future hardware](08-hardware-tado-homekit.md#future-hardware).

**Recommendation.** As above; no MVP impact.

**Impact if unresolved.** The lease failsafe on Tado X is unknown.

**Raised in.** [08 – Tado X via Matter](08-hardware-tado-homekit.md#tado-x-via-matter); [01 – Assumption status](01-requirements.md#assumption-status) (item 6).

---

<a id="oq-049"></a>
## OQ-049 – Android device-dependent behaviours

- **Category:** Unverified assumption ([A-10](design-constraints.md#a-10))
- **Priority / blocks:** Low / P2
- **Status:** Resolved (2026-11-22)

**Decision.** The test matrix covers **one non-Pixel OEM phone** (a variation from the recommended matrix). The other device classes (including Pixel and Samsung) are untested and **documented as a known gap**. De-Googled phones are not tested because geofencing on them is unsupported ([OQ-035](#oq-035)).

**Context.** Several Android behaviours vary by device, OEM or API level and are not settled by documentation.

**Evidence.** All Unverified in [06](06-android-app.md): effect of the OEM Battery Saver location policy (`getLocationPowerSaveMode()`) on Play-services geofencing, the broadcast to use when location is turned back on, and the exact `GEOFENCE_REQUEST_TOO_FREQUENT` threshold ([06 – Re-registration triggers](06-android-app.md#re-registration-triggers)); HMAC key import into Keystore across the `minSdk` range ([06 – Secure storage](06-android-app.md#secure-storage), [07 – Storage at rest](07-auth-and-networking.md#storage-at-rest)); WorkManager maximum backoff ([06 – WorkManager configuration](06-android-app.md#workmanager-configuration)); the targetSdk threshold for Obtainium silent updates ([06 – Distribution](06-android-app.md#distribution)).

**Options.** Keep the designed fallbacks (warning on restrictive Battery Saver modes, daily re-registration, AES-GCM fallback for key storage) and confirm on a small device matrix (at least one Pixel, one OEM-skinned phone, one de-Googled phone).

**Recommendation.** (Superseded in part by the decision above: the device matrix is one non-Pixel OEM phone.) As above, during P2 testing.

**Impact if unresolved.** Geofencing or delivery may silently degrade on some phones.

**Raised in.** [06 – Re-registration triggers](06-android-app.md#re-registration-triggers); [06 – Distribution](06-android-app.md#distribution); [01 – Assumption status](01-requirements.md#assumption-status) (A-10; NFR-607).

---

<a id="oq-050"></a>
## OQ-050 – Optional Tado settings under HomeKit control (Child Lock, offset, Tado window detection)

- **Category:** Hardware validation
- **Priority / blocks:** Medium / MVP (all three settings are widely used, so HV-14 and HV-16 are required before the first release that controls those rooms; HV-17 while Tado window detection stays on, see the decision so far)
- **Status:** Open – needs hardware test

**Decision so far (2026-11-22).** **Child Lock**, **temperature offset** and **Tado's open-window detection** are widely used, so [HV-14](08-hardware-tado-homekit.md#hv-14-child-lock-and-homekit-writes) (Child Lock vs HomeKit writes) and the offset test ([HV-16](08-hardware-tado-homekit.md#hv-16-temperature-offset-and-homekit-reading)) are **required**, not optional. Tado's open-window detection stays **on until Heatwise's own window handling (P3) ships**; users then switch it off, as [DC-8](design-constraints.md#dc-8) says. Until then (MVP and P2), a Tado window shut-off reaches Heatwise as a device change and is handled like any external change (room policy, "Manual – set on device") unless the hardware test shows it can be recognised reliably; the TF rules are not extended to cover it ([OQ-010](#oq-010): only reliably attributable changes are re-asserted). The 08 checklist item "disable Tado open-window detection" moves to "when enabling P3 window handling". The tests run during MVP development and must pass, with their results logged, before the first release that relies on each behaviour.

**Context.** [DC-8](design-constraints.md#dc-8) tells users to use Tado's temperature offset instead of external sensors and to disable Tado's own open-window detection; Tado's Child Lock is the user's own option for locking a valve now that *always revert* was dropped ([OQ-026](#oq-026)). How each interacts with HomeKit writes and readings is unknown.

**Evidence.** Tests (optional when raised, required since the decision so far) [HV-14](08-hardware-tado-homekit.md#hv-14-child-lock-and-homekit-writes) (does Child Lock block HomeKit writes?), [HV-16](08-hardware-tado-homekit.md#hv-16-temperature-offset-and-homekit-reading) (does the offset shift HA's `current_temperature`?), [HV-17](08-hardware-tado-homekit.md#hv-17-tado-open-window-interplay-optional) (does a HomeKit write cancel a Tado window shut-off?).

**Options.** Run each test only if the setting is used (all three are treated as in use, see the decision so far); apply the "If it fails" action in 08.

**Recommendation.** As above.

**Impact if unresolved.** HA may show an uncorrected temperature, or Child Lock may block Heatwise's writes.

**Raised in.** [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests); [01](01-requirements.md) (FR-015, Tado open-window detection).

---

<a id="oq-051"></a>
## OQ-051 – Webhook response contract and HA webhook quirks

- **Category:** Contradiction with a design constraint ([DC-5](design-constraints.md#dc-5)/[DC-6](design-constraints.md#dc-6) webhook design meets HA webhook behaviour)
- **Priority / blocks:** Low / —
- **Status:** Resolved (2026-11-21, contract in [07 – Responses](07-auth-and-networking.md#responses), applied in [04 – Handler pipeline](04-ha-integration.md#handler-pipeline) and [06 – Responses](06-android-app.md#responses))

**Context.** HA webhooks default to POST and PUT; unknown IDs get an empty HTTP 200, and every handler exception is also turned into a 200, so webhooks never feed `ip_ban` and HA applies no rate limiting; the WebSocket command `webhook/handle` lets any authenticated user invoke any webhook. Verified ([webhook/__init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py), [http/ban.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/ban.py), accessed 2026-11-21).

**Resolution.** `allowed_methods` POST only; a `status` message type answers "am I still paired?"; signed 200 JSON with `result: accepted | duplicate | rejected`; uniform 401 for authentication failures; 429 + `Retry-After` for rate limits (per-device limits in the integration); signed 200 `paired: false` from a tombstone; no 410 and no unsigned envelopes. HMAC also stops a non-admin HA user who learns a webhook ID from spoofing presence.

**Raised in.** [ADR-009 – Research flags](adr/ADR-009-qr-pairing-webhook-hmac.md#research-flags) and Status.

---

<a id="oq-052"></a>
## OQ-052 – Service worker scope on the HA origin

- **Category:** Contradiction with a design constraint ([DC-3](design-constraints.md#dc-3)/[DC-7](design-constraints.md#dc-7) versioned service-worker cache on HA's origin)
- **Priority / blocks:** Low / —
- **Status:** Resolved (2026-11-21, [04 – Service worker scope](04-ha-integration.md#service-worker-scope), [05 – Service worker](05-web-ui.md#service-worker))

**Context.** HA's frontend registers its service worker with scope `/`; once a browser has opened HA, it intercepts `/heatwise/*` (navigations NetworkFirst with HA-shell fallback, other files StaleWhileRevalidate for 24 h). Verified ([register-service-worker.ts](https://github.com/home-assistant/frontend/blob/dev/src/util/register-service-worker.ts), [service-worker.ts](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), accessed 2026-11-21). The most specific scope wins. Verified ([MDN: register](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register), accessed 2026-11-21).

**Resolution.** The app's own `/heatwise/`-scoped service worker is mandatory, served with `no-cache`; consistent with the decision.

**Raised in.** [ADR-006 – Research flags](adr/ADR-006-bundled-pwa-and-panel.md#research-flags) and Status.

---

<a id="oq-053"></a>
## OQ-053 – WebView native bridge hardening

- **Category:** Contradiction with a design constraint ([DC-5](design-constraints.md#dc-5) WebView wrapper with native extras)
- **Priority / blocks:** Low / —
- **Status:** Resolved (2026-11-21, [06 – JS bridge](06-android-app.md#js-bridge); [07 – Threat model](07-auth-and-networking.md#threat-model) T-06)

**Context.** `addJavascriptInterface` injects into every frame with no origin check; the 2026 Companion advisory showed access-token theft through cross-origin iframes. Verified ([GHSA-7jp2-p2fw-mgvf](https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf), [insecure WebView native bridges](https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges), accessed 2026-11-21).

**Resolution.** No `addJavascriptInterface`; any bridge uses `addWebMessageListener` with `allowedOriginRules` set to the HA origin only ([WebViewCompat](https://developer.android.com/reference/androidx/webkit/WebViewCompat), accessed 2026-11-21); no secrets or tokens over the bridge; native actions go through the signed webhook ([OQ-004](#oq-004)).

**Raised in.** [ADR-007 – Research flags](adr/ADR-007-android-webview-wrapper.md#research-flags) and Status.

---

<a id="oq-054"></a>
## OQ-054 – Exit-dwell implementation

- **Category:** Contradiction with a design constraint ([DC-5](design-constraints.md#dc-5) dwell delay on exit, with the Geofencing API)
- **Priority / blocks:** Low / —
- **Status:** Resolved (2026-11-21, [06 – Exit dwell delay and hysteresis](06-android-app.md#exit-dwell-delay-and-hysteresis))

**Context.** The Geofencing API has `ENTER`, `EXIT` and `DWELL`, but loitering delay applies only to `DWELL` (inside); there is no native exit dwell. Verified ([Geofence.Builder](https://developers.google.com/android/reference/com/google/android/gms/location/Geofence.Builder), accessed 2026-11-21).

**Resolution.** Client-side dwell: delayed confirmation through unique delayed work cancelled on re-entry, plus an optional larger exit fence (hysteresis); both the exit time and the confirmation time are sent. Doze may lengthen the effective dwell, which is acceptable because a late "away" is safer than a false one.

**Raised in.** [ADR-008 – Research flags](adr/ADR-008-two-ring-geofencing.md#research-flags) and Status.

---

<a id="oq-055"></a>
## OQ-055 – Offboarding and role sync under `auth_oidc`

- **Category:** External dependency
- **Priority / blocks:** Low / —
- **Status:** Resolved (2026-11-21, offboarding procedure in [07 – Role mapping and user lifecycle](07-auth-and-networking.md#role-mapping-and-user-lifecycle))

**Context.** Roles from the Authentik groups claim are applied only when the HA user is first created; later group changes are not synced; there is no back-channel logout, so disabling a user in Authentik does not end their HA sessions, and refresh tokens slide forward 90 days on every use. Verified ([auth_oidc configuration](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/configuration.md), [HA auth/__init__.py](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/__init__.py), accessed 2026-11-21).

**Resolution.** Documented offboarding procedure (must): deactivate or delete the HA user (revokes refresh tokens), delete their long-lived tokens, revoke their paired phones; role changes are made in HA.

**Raised in.** [ADR-010 – Research flags](adr/ADR-010-public-exposure-authentik.md#research-flags) and Status.

---

<a id="oq-056"></a>
## OQ-056 – Login attempt threshold

- **Category:** Design decision (deployment setting)
- **Priority / blocks:** Low / —
- **Status:** Resolved (2026-11-21, [07 – HA `http` hardening](07-auth-and-networking.md#ha-http-hardening); [07 – Threat model](07-auth-and-networking.md#threat-model) T-08)

**Context.** `ip_ban_enabled` defaults to true, but `login_attempts_threshold` defaults to −1, so no bans ever trigger. Verified ([http/const.py](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/const.py), [HA http docs](https://www.home-assistant.io/integrations/http/), accessed 2026-11-21).

**Resolution.** The deployment guidance says the threshold should be set (for example 5–10) only after `trusted_proxies` is correct, otherwise the proxy itself gets banned.

**Raised in.** [ADR-010 – Research flags](adr/ADR-010-public-exposure-authentik.md#research-flags) and Status.
