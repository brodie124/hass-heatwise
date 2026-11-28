# ADR-003: Config flow only, single `Store` file for all data

- **Status:** Accepted (2026-11-21). [OQ-021](../open-questions.md#oq-021) (Store cleanup on uninstall) and [OQ-022](../open-questions.md#oq-022) (pre-migration Store copy) decided on 2026-11-21.
- **Amended 2026-11-21:** one transient `.storage/heatwise.pre_migration` copy before a major Store migration is allowed alongside the single Store file ([OQ-022](../open-questions.md#oq-022)); the uninstall order is stated in the README and the app's About screen ([OQ-021](../open-questions.md#oq-021)).
- **Design constraint:** [DC-1](../design-constraints.md#dc-1)
- **Related documents:** [04 – Config flow](../04-ha-integration.md#config-flow) · [04 – Store schema](../04-ha-integration.md#store-schema) · [04 – Migrations](../04-ha-integration.md#migrations) · [10 – Backup](../10-resilience-and-backup.md#backup) · [10 – Restore](../10-resilience-and-backup.md#restore) · [11 – Migration policy](../11-updates-and-versioning.md#migration-policy) · [ADR-004](ADR-004-configuration-via-app-websocket.md) · [ADR-016](ADR-016-versioning-and-migrations.md)

## Context

The integration persists rooms, schedules, archived (soft-deleted) rooms, paired devices with their HMAC secrets, integration-wide settings and learned preheat coefficients. [DC-1](../design-constraints.md#dc-1) asks for a clean uninstall, automatic inclusion in HA backups, no YAML, and a single place that JSON export/import can mirror. HA offers several places to put data: `configuration.yaml`, config entry `data`/`options`, the `Store` helper, the recorder database, or separate files.

## Decision

- Setup **must** be done only through a **config flow** (`config_flow: true`). The integration **must not** read YAML configuration. `__init__.py` uses the "config entry only" config schema. The manifest **must** set `single_config_entry: true` (one household per HA instance).
- All integration data **must** live in **one** `homeassistant.helpers.storage.Store` with key `heatwise`, stored at `.storage/heatwise`, with `version` and `minor_version` and migration hooks (see [04 – Store schema](../04-ha-integration.md#store-schema)).
- The config entry's `data` and `options` **should** stay empty. Its `VERSION`/`MINOR_VERSION` are kept only as a migration hook ([ADR-016](ADR-016-versioning-and-migrations.md)).
- `async_remove_entry` **must** call `Store.async_remove()` so that removing the integration entry deletes the file (and any pre-migration copy). The README and the app's "About" screen **must** state the uninstall order: delete the entry first, then remove the integration in HACS/Marketplace.
- Before a **major** Store migration, the integration writes one transient copy of the unmigrated file, `.storage/heatwise.pre_migration`. It holds no live data, exists only to undo a failed migration, and does not count against the single-file rule ([11 – Backup before migration](../11-updates-and-versioning.md#backup-before-migration)).
- Learned data kept in the Store **must** be bounded (aggregates and coefficients, not raw samples).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| YAML configuration (`configuration.yaml`) | Constraint: config flow only, no YAML ([DC-1](../design-constraints.md#dc-1)). YAML cannot be edited from the app at runtime, and it fails "one short setup". |
| Store data in config entry `data`/`options` | Every change rewrites `core.config_entries` (shared with all integrations), and updates can trigger reloads. Not suited to schedules edited often. |
| Several Store files (per room, or a separate file for learning data) | A single Store file ([DC-1](../design-constraints.md#dc-1)). Several files complicate atomic export/import and migrations. Research notes that a separate key would only be worth it for large data. Bounded coefficients avoid the need ([ha-internals §7.1](../research/ha-internals.md)). |
| Own SQLite database or the recorder DB | The recorder can be disabled or purged (10-day default), a private DB needs its own backup handling, and neither is the HA-idiomatic way to keep config. |

## Consequences

**Positive**
- HA core backups include the whole config directory, `.storage/` included. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/backup/const.py), accessed 2026-11-21).
- `Store` supports major/minor versions with a `_async_migrate_func` hook, coalesced writes (`async_delay_save`, flushed at shutdown), optional atomic writes and `private` (0600) files. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).
- Files directly in `.storage/` (no `/` in the key) are preloaded at startup. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).
- `single_config_entry` prevents a second, conflicting instance. Verified ([source](https://developers.home-assistant.io/blog/2024/02/26/single-instance-only-manifest-option), accessed 2026-11-21).

**Negative**
- One file holds secrets: per-device HMAC keys and, if [ADR-015](ADR-015-optional-tado-cloud-schedule-mirror.md) is enabled, a Tado refresh token. Backups therefore contain secrets, so encrypted off-site backups are recommended ([10 – Backup](../10-resilience-and-backup.md#backup)). The Store **should** be created with `private=True`.
- If the JSON is corrupt, HA renames the file to `heatwise.corrupt.<time>`, raises a CRITICAL Repairs issue, and `async_load` returns `None`. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21). The integration **must not** silently re-seed and overwrite in that case. It must surface "data reset – restore from backup or JSON export" ([10 – Restore](../10-resilience-and-backup.md#restore)).
- Every write rewrites the whole file. Writes should be coalesced, with immediate saves only for operations that must be durable at once (pairing, revocation). The default write is not atomic, so `atomic_writes=True` **should** be set. Verified (option exists) ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).

**Follow-ups**
- [04](../04-ha-integration.md#store-schema) owns the schema. [11](../11-updates-and-versioning.md#migration-policy) owns the migration policy.

## Research flags

> **Decided ([OQ-021](../open-questions.md#oq-021), 2026-11-21):** `async_remove_entry` deletes the Store; the README and the app's "About" screen state the uninstall order; the troubleshooting docs cover manual deletion of `.storage/heatwise`.

Background (research): HA does **not** delete Store files when a config entry is removed. Core only calls the integration's `async_remove_entry` and then clears registry and issue links. If the user removes the integration files (HACS/Marketplace uninstall) **before** deleting the entry, `async_remove_entry` cannot run and the file is orphaned. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21). See [04 – Removal and uninstall](../04-ha-integration.md#removal-and-uninstall).

> **Decided ([OQ-022](../open-questions.md#oq-022), 2026-11-21):** one transient `.storage/heatwise.pre_migration` copy before a major Store migration is allowed; it does not violate the single-file rule. See also [ADR-016](ADR-016-versioning-and-migrations.md).
