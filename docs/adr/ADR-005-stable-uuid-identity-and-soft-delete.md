# ADR-005: Stable UUID room identity and soft delete

- **Status:** Accepted (2026-11-21)
- **Design constraint:** [DC-2](../design-constraints.md#dc-2)
- **Related documents:** [04 – Store schema](../04-ha-integration.md#store-schema) · [04 – Entities](../04-ha-integration.md#entities) · [04 – Runtime room changes](../04-ha-integration.md#runtime-room-changes) · [04 – WebSocket commands](../04-ha-integration.md#websocket-commands) · [10 – JSON export format](../10-resilience-and-backup.md#json-export-format) · [Glossary: Room](../00-overview.md#glossary) · [ADR-003](ADR-003-config-flow-and-single-store.md) · [ADR-004](ADR-004-configuration-via-app-websocket.md) · [ADR-019](ADR-019-entities-optional-power-user-surface.md)

## Context

Rooms are created, renamed and deleted from the app at runtime ([ADR-004](ADR-004-configuration-via-app-websocket.md)). Each room exposes HA entities (room climate entity, statistics sensors, etc.) that users may reference in automations, dashboards and history. If entity identity were derived from names, a rename would break automations and split history. Users also delete rooms by mistake, and losing a carefully built weekly schedule is costly.

## Decision

- Each room **must** have a random UUID assigned at creation. The UUID never changes and is never reused. Paired devices get a UUID too.
- Entity `unique_id`s **must** derive from the UUID only, e.g. `<room_uuid>` for the room's main entity and `<room_uuid>_<key>` for others. They **must never** derive from names, areas or entity IDs. Each room **should** be one service-type HA device with identifier `(heatwise, <room_uuid>)`.
- Deleting a room is a **soft delete**. The room's entities and device are removed from HA, and the room record, including its schedule, is kept in the Store as *archived* for a retention period so that it can be restored. The retention length and purge rule are owned by [04 – Store schema](../04-ha-integration.md#store-schema).
- Restoring a room **must** re-create its entities with the **same** `unique_id`s.
- Rooms **must not** depend on HA areas after creation. Areas are only a source of suggestions ([glossary](../00-overview.md#glossary)).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Name- or slug-based IDs | Renames must not break automations or history ([DC-2](../design-constraints.md#dc-2)). HA also forbids `unique_id`s derived from names. Verified ([source](https://contributors.home-assistant.io/docs/entity_registry_index), accessed 2026-11-21). |
| Area-ID-based identity (one room per area) | Areas can be deleted or re-organised outside Heatwise. Several rooms per area, or rooms without an area, would be impossible. |
| Hard delete | Archive the schedule so it can be restored ([DC-2](../design-constraints.md#dc-2)). |
| Keep entities but disable them (`disabled_by`) instead of removing | Leaves "ghost" entities in the user's registry and dashboards, and still needs Store archiving. |
| Sequential integer IDs | Collide after JSON import into another instance or a rebuild. UUIDs are globally unique. |

## Consequences

**Positive**
- When an entity with the same (domain, platform, `unique_id`) is created again, HA's entity registry restores its previous `entity_id` (if free), name, icon, area, labels, aliases, and hidden/disabled state. Deleted entries belonging to a config entry are kept while that entry exists. Orphaned ones are purged after 30 days. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21). A restored room therefore comes back with the user's customisations.
- Removing a registry entry fires `entity_registry_updated` (`remove`), and the live entity removes its state without a reload. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21). This fits runtime room changes.
- JSON export/import ([10](../10-resilience-and-backup.md#json-export-format)) can carry UUIDs and preserve identity across rebuilds.

**Negative**
- Registry restoration only works within the lifetime of the config entry. If the entry is deleted and re-created, restored rooms get new registry entries (the archived Store data is deleted with the entry anyway, see [ADR-003](ADR-003-config-flow-and-single-store.md)).
- Since HA 2026.8, **new** entity IDs include the area name. Entity IDs are not stable keys for the app, which must resolve entities through the registry by `unique_id`. Verified ([source](https://www.home-assistant.io/blog/2026/11/03/naming-things-in-home-assistant/), accessed 2026-11-21).
- Archived rooms consume Store space until purged. The retention rule must bound this.
- An entity without its own name (the room's main climate entity) cannot get its own area from the user, so the area is set on the room device. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21).

**Follow-ups**
- [04](../04-ha-integration.md#websocket-commands) defines restore and purge commands (admin-only). The app shows archived rooms in settings.

## Research flags

None. Research supports the decision (see [ha-internals §7.7](../research/ha-internals.md)).
