# ADR-004: Configuration through the bundled app via admin-gated WebSocket commands

- **Status:** Accepted (2026-11-21). [OQ-020](../open-questions.md#oq-020) (integration-wide settings location) and [OQ-003](../open-questions.md#oq-003) (non-admin permissions) decided on 2026-11-21.
- **Amended 2026-11-21:** schedule editing and phone pairing, re-pairing and revoking are admin-only; `devices.allow_user_pairing` is not shipped in MVP or P2 and moves to Backlog with household schedule editing ([OQ-003](../open-questions.md#oq-003)). Integration-wide settings live in the Store with no options flow ([OQ-020](../open-questions.md#oq-020)).
- **Design constraint:** [DC-2](../design-constraints.md#dc-2)
- **Related documents:** [04 – Config flow](../04-ha-integration.md#config-flow) · [04 – Integration-wide settings](../04-ha-integration.md#integration-wide-settings) · [04 – WebSocket commands](../04-ha-integration.md#websocket-commands) · [04 – Runtime room changes](../04-ha-integration.md#runtime-room-changes) · [04 – New-device detection](../04-ha-integration.md#new-device-detection) · [04 – Repairs](../04-ha-integration.md#repairs) · [05 – Screens](../05-web-ui.md#screens) · [ADR-003](ADR-003-config-flow-and-single-store.md) · [ADR-006](ADR-006-bundled-pwa-and-panel.md)

## Context

The config flow ([ADR-003](ADR-003-config-flow-and-single-store.md)) is kept minimal. It creates the entry and can optionally auto-import rooms from HA areas that contain a climate entity. Everything after that (rooms, zones, sensors, schedules, override policies, presence, window and preheat settings, paired devices) needs a richer editor than HA's data-entry forms. Household members must be able to control heating, but only HA admins may restructure it. Changes must apply without reloading the integration.

## Decision

- Setup **must** be a minimal wizard: create the entry, and optionally auto-import rooms from HA areas that contain a climate entity, accepted with one click ([04 – Config flow](../04-ha-integration.md#config-flow)). [ADR-003](ADR-003-config-flow-and-single-store.md) owns "config flow only"; this ADR owns what the flow does.
- All configuration after setup **must** happen in the bundled app ([ADR-006](ADR-006-bundled-pwa-and-panel.md)) through WebSocket commands registered by the integration under the namespace `heatwise/<resource>/<verb>`, e.g. `heatwise/rooms/create`. [04 – WebSocket commands](../04-ha-integration.md#websocket-commands) owns the catalogue.
- Structural and configuration commands **must** be admin-only (`require_admin`). Control commands (override, resume, boost, global mode, read state, subscribe) **must** be available to any authenticated user. Users in HA's read-only group **should** be denied control commands by an explicit permission check. Schedule editing and phone pairing, re-pairing and revoking are classified as configuration and are therefore **admin-only**. A setting that lets household members pair their own phones (`devices.allow_user_pairing`) or edit schedules is Backlog ([04 – Permissions](../04-ha-integration.md#permissions)).
- Room changes **must** apply at runtime without reloading the entry. Entities are added and removed through dispatcher signals ([04 – Runtime room changes](../04-ha-integration.md#runtime-room-changes)).
- New climate entities **must** be detected from entity- and device-registry events and offered in the app, including entities with no HA area, which are offered as new rooms named after their device (decided 2026-11-22). An HA Repairs issue **may** also be raised ([04 – New-device detection](../04-ha-integration.md#new-device-detection)).
- **Integration-wide settings** (e.g. default away temperature) **must** live in the Store and be edited in the app through admin commands. There is no options flow, except at most a read-only step that points to the app. This is the recommendation [DC-2](../design-constraints.md#dc-2) asks for, confirmed in [OQ-020](../open-questions.md#oq-020) (see below).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Options flow for all configuration | HA data-entry forms cannot express a block-strip schedule editor or room/zone assignment, and [DC-2](../design-constraints.md#dc-2) wants all later configuration in the app. |
| Options flow for integration-wide settings only | Allowed by [DC-2](../design-constraints.md#dc-2) as an option. Rejected for the reasons in the research background below. |
| HA services (`heatwise.create_room` …) as the configuration API | Services suit automations, not request/response CRUD with validation errors and subscriptions. They also cannot be admin-gated per call in the same simple way. Services **may** still be offered for power-user *control* actions. |
| Custom REST `HomeAssistantView`s | The app already holds an authenticated WebSocket for live state. REST would duplicate auth handling and give no push. |
| Configure via helper entities (`input_*`, `select`) | Spreads configuration across entities, breaks the single-Store rule and is hard to validate. |

## Consequences

**Positive**
- One rich, Tado-like configuration UX in the same app the household already uses.
- `@require_admin` raises `Unauthorized`, which reaches the client as error code `unauthorized`. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/decorators.py), accessed 2026-11-21). Commands can attribute changes to the user via `connection.context(msg)`.
- Runtime changes avoid reloads, so entities do not flap and the lease and override timers are not reset.

**Negative**
- WebSocket commands are registered process-wide with **no unregister function**. They must be registered once in `async_setup` and must cope with "no loaded entry". Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/__init__.py), accessed 2026-11-21).
- Custom commands get **no automatic entity permission checks**. Read-only enforcement is the integration's job ([ha-internals §7.13](../research/ha-internals.md)).
- HA power users get no "Configure" button in Settings → Integrations, unless the optional pointer step is added.
- Area auto-import must follow device areas. `async_entries_for_area` returns only entities with an explicit area; `async_get_effective_area_id` resolves inheritance. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21).

## Research flags

> **Decided ([OQ-020](../open-questions.md#oq-020), 2026-11-21):** integration-wide settings live in the Store and are edited in the app through admin-only WebSocket commands; there is no options flow, or only a read-only pointer step.

Background (research): [DC-2](../design-constraints.md#dc-2) leaves "options flow vs app" open and asks for a recommendation. Research trade-off: options-flow data lives in `core.config_entries`, not in Heatwise's Store, which breaks the single-Store rule and JSON export. Applying a change needs either an update listener or `OptionsFlowWithReload`, and the latter does a full reload (entities go unavailable, timers reset). Combining an update listener with reload methods has been deprecated since 2026.6 and becomes an error in 2026.12. Verified ([source](https://contributors.home-assistant.io/core/integrations/options-flow/), accessed 2026-11-21); ([source](https://contributors.home-assistant.io/blog/2026/05/07/config-entry-listener-together-with-reloading-methods), accessed 2026-11-21); ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21). The Store keeps one source of truth with runtime apply.

> **Decided ([OQ-003](../open-questions.md#oq-003), 2026-11-21):** schedule editing and pairing, re-pairing and revoking phones are admin-only; `devices.allow_user_pairing` is not shipped in MVP or P2 and moves to Backlog together with household schedule editing (FR-912). The rule is owned by [04 – Permissions](../04-ha-integration.md#permissions); [ADR-009](ADR-009-qr-pairing-webhook-hmac.md) refers to it.

Background: [DC-2](../design-constraints.md#dc-2) says configuration needs an admin and non-admins "control heating but not restructure it", but does not say whether editing a schedule or pairing one's own phone is control or restructuring. In the Tado app any home member can edit the schedule, and every household member who wants geofencing needs a paired phone, so in Heatwise an admin pairs each member's phone and chooses its owner.
