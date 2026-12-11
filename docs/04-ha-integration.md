# 04 – HA Integration

**Summary.** This document specifies the Heatwise Home Assistant custom integration (domain `heatwise`) as a piece of HA software: how it is packaged for HACS (the HA Marketplace from 2026.11), its config flow, where integration-wide settings live, the **single versioned `Store` schema** (the one definition of every persisted field and every tunable setting), the **WebSocket command catalogue** with permissions, the **entities** it exposes, how rooms are added and removed at runtime without a reload, new-device detection, per-device **webhook registration**, the unauthenticated **API version endpoint**, static serving of the bundled web UI and the sidebar panel, config-entry and Store **migrations**, and the **Repairs** issues it raises. It defines *mechanics*; the *behaviour* behind them (schedules, overrides, external-change detection, lease, presence, window, preheat, reconciliation, write rules) is owned by [09 – Control logic](09-control-logic.md). Every external technical claim carries a status and source; claims come from the research notes, mainly [research/ha-internals.md](research/ha-internals.md).

**Related documents**

- [00 – Overview (glossary)](00-overview.md#glossary)
- [01 – Requirements](01-requirements.md)
- [02 – Architecture](02-architecture.md)
- [05 – Web UI](05-web-ui.md) (consumer of the WebSocket catalogue, PWA, service worker)
- [06 – Android app](06-android-app.md) (webhook message bodies, pairing client, version handshake client)
- [07 – Auth and networking](07-auth-and-networking.md) (HMAC scheme, pairing secret lifecycle, threat model)
- [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) (zone capabilities, Tado settings, hardware tests)
- [09 – Control logic](09-control-logic.md) (semantics of everything stored and commanded here)
- [10 – Resilience and backup](10-resilience-and-backup.md) (failure modes, JSON export format)
- [11 – Updates and versioning](11-updates-and-versioning.md) (migration policy, API compatibility rules)
- ADRs: [ADR-001](adr/ADR-001-hacs-custom-integration.md), [ADR-002](adr/ADR-002-no-custom-component-dependencies.md), [ADR-003](adr/ADR-003-config-flow-and-single-store.md), [ADR-004](adr/ADR-004-configuration-via-app-websocket.md), [ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md), [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md), [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md), [ADR-016](adr/ADR-016-versioning-and-migrations.md), [ADR-017](adr/ADR-017-reconcile-before-write.md), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md)
- Research: [HA internals](research/ha-internals.md), [Auth](research/auth.md), [HomeKit & Tado](research/homekit-tado.md)

---

## Packaging

### Distribution channel

- Heatwise ships as **one custom integration installed through HACS (the HA Marketplace from 2026.11)** ([DC-1](design-constraints.md#dc-1), [ADR-001](adr/ADR-001-hacs-custom-integration.md)). It has **no dependency on any other custom component** ([ADR-002](adr/ADR-002-no-custom-component-dependencies.md)) and is configured by **config flow only** ([ADR-003](adr/ADR-003-config-flow-and-single-store.md)).
- From HA 2026.11, HACS is built into HA core as the **Marketplace**; the standalone HACS installer stops at 2026.11. The catalog (`hacs/default`), `hacs.json`, the `hacs/action` validator and the one-integration-per-repository layout carry over. Verified ([HA release 2026.11](https://www.home-assistant.io/blog/2026/11/04/release-202611/), [Marketplace overview](https://contributors.home-assistant.io/marketplace/), accessed 2026-11-21).

> **Decided ([OQ-014](open-questions.md#oq-014), 2026-11-21):** [DC-1](design-constraints.md#dc-1) stands, and the wording "HACS (the HA Marketplace from 2026.11)" is used everywhere, with the `marketplace_repository` My badge (`hacs_repository` noted as its legacy alias) plus the `config_flow_start?domain=heatwise` badge ([README badges](#readme-badges)).

### Repository layout

One public GitHub repository per integration. Everything the integration needs at runtime **must** live inside `custom_components/heatwise/`, because the Marketplace installs only the first folder under `custom_components/`. Verified ([Marketplace repository structure](https://contributors.home-assistant.io/marketplace/reference/repository-structure/), [Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21).

```
<repo>/
├── hacs.json
├── README.md                      # My Home Assistant badges, install + uninstall notes
├── LICENSE
├── .github/workflows/validate.yml # hassfest + hacs/action (category: integration)
├── frontend/                      # Angular workspace: web UI source, sw.js and panel.js sources (NOT shipped; ADR-020)
└── custom_components/heatwise/
    ├── manifest.json
    ├── __init__.py                # async_setup / async_setup_entry / unload / migrate / remove
    ├── config_flow.py
    ├── const.py
    ├── store.py                   # Store subclass with _async_migrate_func
    ├── engine/                    # control logic per 09 (schedules, overrides, lease, presence …)
    ├── websocket_api.py
    ├── http.py                    # SPA shell view, version view
    ├── webhook.py                 # per-device webhook handlers (HMAC per 07)
    ├── climate.py  sensor.py  binary_sensor.py  switch.py  select.py  device_tracker.py
    ├── repairs.py                 # fix flows
    ├── diagnostics.py             # optional; must redact secrets
    ├── translations/en.json       # required for custom integrations
    ├── brand/                     # icon.png, icon@2x.png, dark_icon.png, logo.png, … (HA ≥ 2026.3)
    └── www/                       # built web UI (output of frontend/; built by CI, never committed)
        ├── index.html
        ├── sw.js
        ├── manifest.webmanifest
        ├── panel.js               # link-only panel_custom element (see Sidebar panel)
        ├── icons/
        └── assets/                # content-hashed JS/CSS/fonts
```

The file names under `custom_components/heatwise/` other than `manifest.json`, `translations/`, `brand/` and the platform modules are illustrative; implementers may restructure.

| Item | Rule | Status |
|---|---|---|
| Translations | Ship finished `translations/en.json` (title, config flow, entity names, issues, fix flows). `strings.json` is not compiled for custom integrations. | Verified ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21) |
| Brand images | Since HA 2026.3 custom integrations ship images in `custom_components/<domain>/brand/` (`icon.png`, `dark_icon.png`, `logo.png`, `dark_logo.png`, `@2x` variants; icon 256×256, 512×512 @2x). Local images take precedence over the brands CDN; the brands repository's `custom_integrations/` folder is legacy. | Verified ([brands proxy API blog](https://contributors.home-assistant.io/blog/2026/02/24/brands-proxy-api), accessed 2026-11-21) |
| Frontend assets | No special mechanism: anything in `custom_components/heatwise/` is installed and replaced on update, and served with `async_register_static_paths` ([Static UI serving and panel](#static-ui-serving-and-panel)). The web UI source stays outside `custom_components/`. Build output (`www/`) is **never committed**: CI builds it and ships it inside the release ZIP (`zip_release` row below). | Verified (layout) ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21) |
| Size limits | The Marketplace refuses a download, or an unpacked ZIP, of more than **100 MiB** or more than **50,000 files**. Budget for Heatwise: the whole `custom_components/heatwise/` **should** stay under 5 MiB and 500 files. | Verified ([Marketplace validation checks](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21) |
| `zip_release` | **Used** ([OQ-024](open-questions.md#oq-024)). CI builds the web UI and attaches a ZIP of `custom_components/heatwise/` (including `www/`) to each GitHub release; `hacs.json` sets `zip_release: true` and `filename` to that asset's name ([`hacs.json`](#hacsjson)). `zip_release` is an integration-only key and the asset is named by `filename` (Verified, [research](research/ha-internals.md#item-11--hacs--ha-marketplace-requirements)). Whether the Marketplace honours `zip_release` for integrations in practice, and whether it reads `hacs.json` from the repository root or from inside the ZIP, is **Unverified**: verified on a test repository before the first public release ([11 – Integration release steps](11-updates-and-versioning.md#integration-release-steps)). Fallback if that fails: commit the built UI in release commits only. | Unverified (Marketplace behaviour) ([research](research/ha-internals.md#item-11--hacs--ha-marketplace-requirements)) |
| CI | `hacs/action` with `category: integration` and hassfest must both pass for catalog inclusion. | Verified ([Marketplace validation checks](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21) |

### `manifest.json`

```json
{
  "domain": "heatwise",
  "name": "Heatwise",
  "after_dependencies": ["cloud", "history", "person", "recorder"],
  "codeowners": ["@brodie124"],
  "config_flow": true,
  "dependencies": ["frontend", "http", "panel_custom", "webhook", "websocket_api"],
  "documentation": "https://github.com/brodie124/hass-heatwise",
  "integration_type": "service",
  "iot_class": "calculated",
  "issue_tracker": "https://github.com/brodie124/hass-heatwise/issues",
  "requirements": [],
  "single_config_entry": true,
  "version": "1.0.0"
}
```

| Key | Value and rationale | Status |
|---|---|---|
| `domain` | `heatwise` ([OQ-001](open-questions.md#oq-001)). Must match the folder and must not collide with a core integration. | Verified rule ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21) |
| `version` | Required for custom integrations (the Marketplace refuses installs without it). Must equal the GitHub release tag ([11 – Version numbering](11-updates-and-versioning.md#version-numbering)). | Verified ([manifest docs](https://contributors.home-assistant.io/docs/creating_integration_manifest), [Marketplace releases](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21) |
| `config_flow` | `true` ([DC-1](design-constraints.md#dc-1)). | — |
| `single_config_entry` | `true`: HA refuses a second config flow once an entry exists (HA ≥ 2024.3). One household = one instance. | Verified ([single instance blog](https://developers.home-assistant.io/blog/2024/02/26/single-instance-only-manifest-option), accessed 2026-11-21) |
| `dependencies` | `http` (static paths, views), `frontend` (panels), `panel_custom` (link-only sidebar panel, [OQ-005](open-questions.md#oq-005)), `websocket_api` (commands), `webhook` (per-device webhooks). | Design; APIs Verified ([research](research/ha-internals.md#manifest-dependencies-recommended-design-guidance-based-on-the-apis-above)) |
| `after_dependencies` | `recorder`, `history` (preheat bootstrap, charts), `person` (tracker linking), `cloud` (optional cloudhooks, not used in v1). All optional: code **must** check `hass.config.components` before use. `recorder` is **not** a hard dependency because it can be disabled. | Design |
| `integration_type` | `service` (it is neither a device nor a helper; affects UI grouping only; `hub` is the default when missing). | Verified (options) ([manifest docs](https://contributors.home-assistant.io/docs/creating_integration_manifest), accessed 2026-11-21) |
| `iot_class` | `calculated`: the integration does not talk to a device or cloud itself; it acts on other HA entities and computes results. `local_push` was considered (webhooks and the WebSocket push are local pushes), but it describes how an integration receives device data, and the zones' own integration (HomeKit Controller, `local_push`) already carries that classification. | Design (judgement) |
| `requirements` | `[]`. HMAC, UUID and JSON come from the standard library. A custom integration **must not** list other custom components. | Design |
| `issue_tracker`, `codeowners`, `documentation` | Required by HACS/Marketplace and hassfest. Keys sorted: `domain`, `name`, then alphabetical. | Verified ([manifest docs](https://contributors.home-assistant.io/docs/creating_integration_manifest), accessed 2026-11-21) |

`__init__.py` **must** define the module-level `CONFIG_SCHEMA` as an entry-only schema (helper `config_entry_only_config_schema`, argument: the domain), because hassfest flags integrations that define `async_setup` without a config schema, and `async_setup` is needed to register process-wide resources once. Verified ([hassfest config_schema.py](https://github.com/home-assistant/core/blob/dev/script/hassfest/config_schema.py), accessed 2026-11-21).

### `hacs.json`

```json
{
  "name": "Heatwise",
  "homeassistant": "2026.11.0",
  "zip_release": true,
  "filename": "heatwise.zip"
}
```

- `name` is required. `homeassistant` is the minimum HA version, checked only for repositories with releases. `zip_release` (integrations only) makes the Marketplace install the release asset named by `filename` instead of the tagged tree. Unknown keys are ignored. Verified ([hacs.json reference](https://contributors.home-assistant.io/marketplace/reference/hacs-json/), accessed 2026-11-21).
- `zip_release: true` and `filename` are set ([OQ-024](open-questions.md#oq-024)). The asset name `heatwise.zip` is a design choice; it **must** match the asset CI attaches to every release ([11 – Integration release steps](11-updates-and-versioning.md#integration-release-steps)). The ZIP is built from `custom_components/heatwise/` with the built UI included; its exact internal layout follows what the test-repository check shows the Marketplace expects. Whether the Marketplace honours this for integrations, and where it reads `hacs.json`, is Unverified and checked on a test repository before the first public release.
- `persistent_directory` is not used (the Store lives in `.storage/`, not in the integration folder).
- A missing `hacs.json` makes the Marketplace refuse to install or update. Verified ([Marketplace validation checks](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21).

### Minimum HA version

The design uses APIs that appeared during 2026: `device_tracker` `in_zones` (2026.7), `er.async_get_effective_area_id` and child-device area inheritance (2026.9–2026.11), one config entry per device (2026.8), local `brand/` images (2026.3), Probatio schemas (2026.9) and the Marketplace (2026.11). Verified ([research](research/ha-internals.md#summary), with sources there).

> **Decided ([OQ-006](open-questions.md#oq-006), 2026-11-21):** the minimum supported version is **HA 2026.11.0** (`hacs.json` `homeassistant`); releases are tested against it and each new beta, and raising it follows [11 – Integration SemVer](11-updates-and-versioning.md#integration-semver).

### README badges

The README **must** contain ([DC-1](design-constraints.md#dc-1)):

| Badge | Link | Status |
|---|---|---|
| "Open in HACS / Marketplace" | `https://my.home-assistant.io/redirect/marketplace_repository/?owner=brodie124&repository=hass-heatwise&category=integration` (badge image `https://my.home-assistant.io/badges/marketplace_repository.svg`). `hacs_repository` is the legacy alias and also works on every version. | Verified ([my.home-assistant.io redirect.json](https://github.com/home-assistant/my.home-assistant.io/blob/main/redirect.json), [PR #833](https://github.com/home-assistant/my.home-assistant.io/pull/833), accessed 2026-11-21) |
| "Add integration" | `https://my.home-assistant.io/redirect/config_flow_start/?domain=heatwise` | Verified ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21) |

The README **must** also say: "To uninstall, first delete the Heatwise integration entry (Settings → Devices & services), then remove it in HACS / Marketplace." See [Migrations – removal](#removal-and-uninstall).

---

## Config flow

### Principles

- The setup wizard is **minimal** ([DC-2](design-constraints.md#dc-2)): create the entry, optionally import rooms from HA areas, finish. All later configuration happens in the bundled app through admin WebSocket commands ([WebSocket commands](#websocket-commands)).
- `single_config_entry: true` makes HA abort a second flow automatically (abort reason `single_instance_allowed`). Verified ([single instance blog](https://developers.home-assistant.io/blog/2024/02/26/single-instance-only-manifest-option), accessed 2026-11-21).
- The config flow is admin-only by HA's own rules (Settings → Devices & services). Unverified (no source in the research notes; to be confirmed in the prototype).
- `ConfigFlow.VERSION = 1`, `MINOR_VERSION = 1` ([Migrations](#migrations)).

### Steps

| Step | Shown when | Content | Result |
|---|---|---|---|
| `user` | Always | Short description of Heatwise, the **setup prerequisite** "Heatwise expects one Home Assistant area per heating room. Put levels such as Upstairs and Downstairs in HA floors, not areas, and assign every thermostat to its room's area" ([08 – Tado app settings, item 13](08-hardware-tado-homekit.md#tado-app-settings)), and a link to the Tado settings checklist ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)). One "Submit" button. | Go to `import_areas` if candidates exist, else create the entry. |
| `import_areas` | At least one HA area contains an eligible climate entity | A multi-select of **suggested rooms**, one per area, **all pre-selected**. Each option label: area name, then the **device names** of the area's thermostats, then the number of sensors found (for example "Living room – Living room TRV left, Living room TRV right · 1 temperature sensor, 1 window contact"), so that a floor-level area stands out ("Upstairs – Bedroom Thermostat, Bedroom TRV, Study TRV"). The device name is the HA device's display name (the user-set name, else the device name); for a climate entity without a device it is the entity's name. The step text says: "If an area covers several rooms, deselect it and create those rooms in the Heatwise app", and shows the **hint** "One area per heating room; levels belong in HA floors". When eligible climate entities without an area exist, the step also says how many and that the app will offer them as new rooms after setup. A single Submit accepts all selected suggestions (one click accepts the suggestions, per [DC-2](design-constraints.md#dc-2), unchanged). Deselecting all is allowed. | Create the entry with `data = {"import_area_ids": [...]}`. |

The prerequisite, the device-name labels and the hint were decided on 2026-11-22: HA areas may be floor-level, and one-room-per-area import would then produce an "Upstairs" room holding several rooms' thermostats.

There is no reconfigure, reauth or options step that edits data ([Integration-wide settings](#integration-wide-settings)).

**Candidate discovery** (used here and by [New-device detection](#new-device-detection)):

1. Eligible zone entities: entity registry entries with `domain == "climate"`, `disabled_by is None`, `platform != "heatwise"` (never adopt the integration's own room climate entities), and not already a zone of an active room.
2. Area of an entity = `er.async_get_effective_area_id(hass, entry)`: the entity's own area, else its device's effective area (child devices inherit the parent's area). `er.async_entries_for_area` alone is **not** sufficient because it returns only entities with an explicit area. Effective-area lookup: Verified (code, High); child-device area inheritance: Verified, Medium (developer-blog search summary, [research](research/ha-internals.md)) ([entity_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), [device_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/device_registry.py), accessed 2026-11-21).
3. Pre-filled sensors per area (same effective-area rule, not disabled, not owned by `heatwise`):
   - temperature: `sensor` with `device_class: temperature`, excluding sensors whose device is one of the area's zones (those are the valves' own readings; see [08 – Entities per Tado device](08-hardware-tado-homekit.md#entities-per-tado-device)). If several, the first by name; if none, the room uses the zones' average ([09 – Effective target computation](09-control-logic.md#effective-target-computation)).
   - humidity: `sensor` with `device_class: humidity`, same exclusion.
   - window contacts: `binary_sensor` with `device_class` in `window`, `door`, `opening`.
4. Room name = area name. Room `area_id` = that area.
5. Eligible climate entities with **no effective area** belong to no candidate area, so the config flow does not offer them. They are not ignored: [New-device detection](#new-device-detection) offers each one after setup as a `kind = new_room` suggestion named after its device, with `area_id` null ([Evaluation](#evaluation)).

### What is stored where

| Data | Location | Why |
|---|---|---|
| `import_area_ids` (one-time) | `entry.data`, consumed at first setup and then cleared to `{}` with `async_update_entry` | The flow cannot safely write the Store before the entry exists. The import uses the registry state at setup time. |
| Everything else (rooms, schedules, settings, devices, runtime state) | The Store ([Store schema](#store-schema)) | [DC-1](design-constraints.md#dc-1): a single Store file. |
| `entry.options` | Always `{}` | P3. |
| `entry.title` | `"Heatwise"` | — |
| `entry.unique_id` | Not set (single instance is enforced by the manifest) | — |

At first setup, when the Store has no rooms and `import_area_ids` is non-empty, the integration creates one room per selected area with the pre-filled sensors, the default schedule template (`settings.general.default_schedule`) and the default override policy. Climate entities in **non-selected** areas are added to `suggestions.ignored` with reason `not_imported`, so new-device detection does not immediately re-suggest them. Eligible climate entities with **no** effective area are not added to `ignored`; the first full detection evaluation after `async_at_started` offers them as `new_room` suggestions ([Evaluation](#evaluation)). Newly created rooms then go through [09 – Reconciliation](09-control-logic.md#reconciliation) (trigger `room_created`): nothing is written while the zones differ from the schedule.

```mermaid
flowchart TD
    A([User clicks Add integration]) --> B{Entry already exists?}
    B -- yes --> X([Abort: single_instance_allowed])
    B -- no --> C[Step user: intro + one-area-per-room prerequisite<br/>+ Tado checklist link]
    C --> D[Discover candidate areas<br/>effective area of eligible climate entities]
    D --> E{Any candidate areas?}
    E -- no --> F([Create entry data = empty<br/>App shows empty state])
    E -- yes --> G[Step import_areas: all suggestions pre-selected<br/>labels list device names; floors hint]
    G --> H([Create entry data = import_area_ids])
    H --> I[async_setup_entry: Store empty → create rooms<br/>non-selected climates → ignored suggestions<br/>clear entry.data]
    F --> J[async_setup_entry: empty Store initialised]
    I --> K[First detection run: climates without an area<br/>→ new_room suggestions named after the device]
    J --> K
```

---

## Integration-wide settings

[DC-2](design-constraints.md#dc-2) asks to document the trade-off between an HA options flow and the app for integration-wide settings (default away temperature, lease interval, debounce and so on) and to recommend one.

| Criterion | Options flow (`entry.options`) | App (admin WebSocket command → Store) |
|---|---|---|
| Persistence | `core.config_entries` (HA's file), not Heatwise's Store: two persistence locations, contradicting the single-Store-file rule ([DC-1](design-constraints.md#dc-1)) unless the flow writes to the Store itself | The Store, consistent with [DC-1](design-constraints.md#dc-1), the JSON export ([10](10-resilience-and-backup.md#json-export-format)) and migrations |
| Backup | In HA backups | In HA backups and in the app's JSON export |
| Who can edit | HA admins (Settings → Devices & services) | Admin-gated commands ([WebSocket commands](#websocket-commands)); same admin rule, same UX as the rest of the app |
| Applying changes | Needs an update listener, or `OptionsFlowWithReload` (full reload: entities flap unavailable, timers reset, possible transient writes) | Applied in memory immediately, no reload; the engine re-plans timers |
| UI | HA data-entry forms (selectors) | Full custom UI with explanations, per-room overrides of defaults |
| Discoverability for HA power users | High ("Configure" button) | Requires opening the app (sidebar panel, PWA) |
| Platform risk | Combining an update listener with reload methods is deprecated since 2026.6 and **becomes an error in 2026.12** | None |

Facts: `OptionsFlowWithReload` reloads the entry when options change and raises if an update listener is also registered; a plain `OptionsFlow` reloads nothing unless a listener does. Verified ([options flow docs](https://contributors.home-assistant.io/core/integrations/options-flow/), [listener + reload blog](https://contributors.home-assistant.io/blog/2026/05/07/config-entry-listener-together-with-reloading-methods), [config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).

**Recommendation (P3, adopted):**

- All integration-wide settings live in the Store under `settings` ([Store schema – settings](#settings-object)) and are edited in the app via `heatwise/settings/get` and `heatwise/settings/set` (admin).
- The integration **must not** store settings in `entry.options` and **must not** register an update listener.
- The integration **may** offer an options flow consisting of a single informational step that links to the app (`/heatwise/`) and makes no changes. It is omitted in MVP.
- If a future setting can only take effect through a reload, the app triggers `hass.config_entries.async_schedule_reload(entry_id)` explicitly. Verified that this exists ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).

> **Decided ([OQ-020](open-questions.md#oq-020), 2026-11-21):** integration-wide settings live in the Store and are edited in the app through admin-only WebSocket commands; there is no options flow, or at most the read-only pointer step above.

---

## Store schema

This section is the **single definition** of persisted data ([DC-1](design-constraints.md#dc-1), [ADR-003](adr/ADR-003-config-flow-and-single-store.md)). Semantics of each field are owned by [09 – Control logic](09-control-logic.md); this section defines names, types, constraints and persistence behaviour.

### Store mechanics

| Aspect | Rule | Status |
|---|---|---|
| Key / file | Key **`heatwise`** → `<config>/.storage/heatwise`. No `/` in the key, so the file stays in HA's startup preload cache and a corruption Repairs issue is attributed to `heatwise`. | Verified ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21) |
| Envelope | HA writes `{"version", "minor_version", "key", "data"}`. `data` is the object defined below. | Verified ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21) |
| Versions | `STORE_VERSION = 1`, `STORE_MINOR_VERSION = 1` at first release and `2` once the HA-person presence settings ship ([ADR-021](adr/ADR-021-ha-person-presence-source.md); migration 1.1 → 1.2 adds `general.away_temp_default` and the `presence` group with their defaults). Migration via a `Store` subclass overriding `_async_migrate_func` ([Migrations](#migrations)). | Verified (API) |
| Options | `private=True` (file mode 0600; the Store holds HMAC keys) and `atomic_writes=True` (temp file + rename). | Verified (options exist) ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21); requirement from [07 – Storage at rest](07-auth-and-networking.md#storage-at-rest) |
| Delayed save | Ordinary changes use `async_delay_save` with a delay of `STORE_SAVE_DELAY_S` (2 s). It coalesces writes, never pushes an already scheduled write further out, and flushes on shutdown. | Verified ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21) |
| Immediate save | `async_save` for: pairing start, a valid `pair_confirm` (`pending` → `confirming`, new key issued), the first request signed with the new key (`confirming` → `active`, pairing key deleted), re-pairing (start, confirmation and promotion), pairing expiry/cancel, revocation, tombstone expiry, room delete/restore/purge, import, first-time setup. | Design ([07 SS-0](07-auth-and-networking.md#storage-at-rest)) |
| Corruption | On a JSON decode error HA renames the file to `heatwise.corrupt.<isotime>`, raises a **CRITICAL, fixable** `storage_corruption` Repairs issue and `async_load` returns `None`. | Verified ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21) |
| Corruption handling | If `async_load` returns `None` **and** a `heatwise.corrupt.*` file exists, the integration starts with an empty data object, sets `meta.data_reset = {"at": …, "reason": "corrupt"}`, saves it, and the app shows "Data reset – restore from backup or JSON export" until an admin acknowledges it (`heatwise/notices/ack`). It **must not** silently re-seed rooms from areas. See [10 – Restore R-4](10-resilience-and-backup.md#r-4-corrupt-store-fm-02). | Design |
| Removal | The Store is **not** deleted when the entry is removed. `async_remove_entry` **must** call `Store.async_remove()`. | Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21) |
| Size | No documented size limit. Expected size for a household (≤ 30 rooms, 7-day schedules, ≤ 10 phones): well under 200 KB. All growing collections are bounded (see constraints). `serialize_in_event_loop` stays default (`True`). | Size limit: Unverified; bounds: Design |

### Top-level structure

```json
{
  "version": 1,
  "minor_version": 1,
  "key": "heatwise",
  "data": {
    "meta": { },
    "settings": { },
    "global": { },
    "rooms": { "<room_uuid>": { } },
    "schedules": { "<schedule_uuid>": { } },
    "overrides": { "<room_uuid>": { } },
    "zone_state": { "<climate entity_id>": { } },
    "heating_model": { "<room_uuid>": { } },
    "devices": { "<device_uuid>": { } },
    "presence": { "<device_uuid>": { } },
    "suggestions": { "pending": [ ], "ignored": [ ] },
    "mirror": null
  }
}
```

All timestamps are UTC ISO-8601 strings with `Z`. All UUIDs are lowercase v4 strings generated by the integration. Times of day are local wall-clock `"HH:MM"` in HA's configured time zone ([09 – Schedule model](09-control-logic.md#schedule-model)). Temperatures are stored in **°C** regardless of HA's unit system; the WebSocket layer converts for display ([WebSocket commands – units](#conventions)).

### Full example

```json
{
  "version": 1,
  "minor_version": 1,
  "key": "heatwise",
  "data": {
    "meta": {
      "instance_id": "a3c1d5e7-0b2f-4c6d-8e9a-1b3c5d7e9f01",
      "created_at": "2026-11-21T09:00:00Z",
      "created_by_version": "1.0.0",
      "last_written_by_version": "1.0.0",
      "data_reset": null,
      "acknowledged_notices": { "tado_settings": "2026-11-21T09:05:00Z" },
      "config_revision": 14
    },
    "settings": {
      "general": {
        "temp_min": 5.0, "temp_max": 25.0, "frost_protection_temp": 10.0,
        "off_strategy": "hvac_off",
        "default_override_policy": { "type": "until_next_block", "duration_min": 120 },
        "boost_temp": 25.0, "boost_duration_min": 30,
        "away_temp_default": 16.0,
        "archive_retention_days": 30,
        "new_device_repairs_issue": false,
        "statistics_sensors": true,
        "default_schedule": {
          "mon": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
          "tue": "copy:mon", "wed": "copy:mon", "thu": "copy:mon", "fri": "copy:mon", "sat": "copy:mon", "sun": "copy:mon"
        }
      },
      "detection": {
        "debounce_s": 10, "echo_window_s": 15, "setpoint_tolerance_c": 0.1,
        "verify_delay_s": 15, "settle_s": 60, "reconcile_timeout_s": 300,
        "reconcile_missed_transitions": true,
        "tado_fallback_detection": true,
        "zones_unavailable_issue_min": 15
      },
      "lease": {
        "mode": "renew_same", "timer_min": 120, "interval_min": 90, "jitter_min": 5,
        "nudge_delta_c": 0.5, "nudge_hold_s": 5, "aligned_write_delay_s": 120,
        "failure_issue_after": 3
      },
      "writes": {
        "coalesce_s": 2, "spacing_ms": 500, "max_per_zone_per_hour": 20,
        "service_timeout_s": 10, "retries": 2
      },
      "presence": {
        "source": "ha_person",
        "auto_mode": true,
        "participants": ["person.alice", "person.bob"],
        "approach_zone": "zone.approach",
        "approach_timeout_min": 60
      },
      "window": { "open_delay_s": 60, "close_delay_s": 30, "max_off_min": 0 },
      "preheat": {
        "max_lead_min": 120, "default_rate_c_per_h": 1.5, "default_dead_time_min": 10,
        "min_episodes": 3, "ewma_alpha": 0.2, "min_rise_c": 1.0,
        "bootstrap_from_recorder": true, "end_overrides_early": false
      },
      "devices": {
        "default_allowed_actions": ["set_global_mode", "boost", "resume_schedule"]
      }
    },
    "global": {
      "mode": "home",
      "mode_source": "presence",
      "changed_at": "2026-11-21T07:47:16Z",
      "changed_by_user_id": null
    },
    "rooms": {
      "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10": {
        "id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
        "name": "Living room",
        "enabled": true,
        "sort_order": 0,
        "area_id": "living_room",
        "zones": [
          { "entity_id": "climate.tado_smart_radiator_thermostat_va1234567890", "profile": "tado_homekit" },
          { "entity_id": "climate.tado_smart_radiator_thermostat_va0987654321", "profile": "tado_homekit" }
        ],
        "zone_write_mode": "all",
        "primary_zone": null,
        "sensors": {
          "temperature": "sensor.living_room_temperature",
          "humidity": null,
          "window_contacts": ["binary_sensor.living_room_window"]
        },
        "schedule_id": "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65",
        "fallback_schedule_id": null,
        "override_policy": { "type": "until_next_block", "duration_min": null },
        "away_temp": null,
        "presence_enabled": true,
        "window_enabled": true,
        "preheat_enabled": false,
        "preheat_level": "comfort",
        "revision": 6,
        "created_at": "2026-11-21T09:00:00Z",
        "updated_at": "2026-11-21T09:30:00Z",
        "deleted_at": null
      }
    },
    "schedules": {
      "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65": {
        "id": "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65",
        "room_id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
        "kind": "room",
        "days": {
          "mon": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "08:30", "target": 18.0 }, { "start": "17:00", "target": 21.0 }, { "start": "22:30", "target": 17.0 }],
          "tue": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "08:30", "target": 18.0 }, { "start": "17:00", "target": 21.0 }, { "start": "22:30", "target": 17.0 }],
          "wed": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "22:30", "target": 17.0 }],
          "thu": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "22:30", "target": 17.0 }],
          "fri": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "22:30", "target": 17.0 }],
          "sat": [{ "start": "00:00", "target": 17.0 }, { "start": "08:00", "target": 21.0 }, { "start": "23:00", "target": "off" }],
          "sun": [{ "start": "00:00", "target": "off" }, { "start": "08:00", "target": 21.0 }, { "start": "22:30", "target": 17.0 }]
        },
        "revision": 4,
        "updated_at": "2026-11-21T09:30:00Z",
        "updated_by_user_id": "8f2c…",
        "deleted_at": null
      }
    },
    "overrides": {
      "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10": {
        "room_id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
        "source": "external",
        "sub_source": "device",
        "target": 23.0,
        "end": { "type": "until_next_block", "ends_at": "2026-11-21T21:30:00Z" },
        "created_at": "2026-11-21T18:02:40Z",
        "created_by_user_id": null,
        "context_id": "01JD3X…",
        "origin_zone": "climate.tado_smart_radiator_thermostat_va1234567890",
        "suppresses_window_episode": false
      }
    },
    "zone_state": {
      "climate.tado_smart_radiator_thermostat_va1234567890": {
        "room_id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
        "last_cmd": { "hvac_mode": "heat", "target": 23.0, "at": "2026-11-21T18:02:52Z", "reason": "override_propagate" },
        "last_write_ok_at": "2026-11-21T18:02:52Z",
        "last_verified_at": "2026-11-21T18:03:07Z",
        "lease_due_at": "2026-11-21T19:29:30Z",
        "dirty": false,
        "consecutive_failures": 0
      }
    },
    "heating_model": {
      "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10": {
        "rate_c_per_h": 1.8, "dead_time_min": 12, "episodes": 7, "confidence": 1.0,
        "bootstrapped": true, "last_episode_at": "2026-11-21T05:52:00Z",
        "samples": [{ "at": "2026-11-21T05:52:00Z", "rate_c_per_h": 1.9, "dead_time_min": 11 }]
      }
    },
    "devices": {
      "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77": {
        "id": "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77",
        "name": "Anna's phone",
        "device_label": "Pixel 9",
        "owner_user_id": "8f2c…",
        "paired_by_user_id": "1a7e…",
        "state": "active",
        "webhook_id": "3f9c0d1e7a5b42c8a6e1f0b9d2c4e7a1b3d5f7091a2c4e6f8b0d2f4a6c8e0b1d3",
        "pairing_kid": null,
        "pairing_key": null,
        "pairing_message_id": null,
        "kid": "k1",
        "key": "q3Jx8kT0pW2Zr5mN7bV1cX9yL4hG6fD8sA0uE2iO4nM",
        "repair": null,
        "pending_expires_at": null,
        "activated_at": "2026-11-21T09:10:05Z",
        "revoked_at": null,
        "tombstone_until": null,
        "allowed_actions": ["set_global_mode", "boost", "resume_schedule"],
        "counts_for_presence": true,
        "last_seen_at": "2026-11-21T07:47:16Z",
        "last_seq": 42,
        "app_version": "1.2.0",
        "last_api_version": 3,
        "health": { "geofencing": "active", "provider": "play", "reasons": [], "dropped_events": 0, "reported_at": "2026-11-21T07:00:00Z", "config_version_ack": 3 },
        "created_at": "2026-11-21T09:09:40Z"
      }
    },
    "presence": {
      "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77": {
        "state": "away",
        "state_since": "2026-11-21T07:42:10Z",
        "last_applied": { "event_id": "0b6f3c1e-8f0a-4d7e-9a51-3c2b7e0d9f12", "seq": 42, "ring": "home", "transition": "exit", "origin": "transition", "occurred_at": "2026-11-21T07:42:10Z", "received_at": "2026-11-21T07:47:16Z" },
        "approach_deadline": null,
        "recent_event_ids": ["0b6f3c1e-8f0a-4d7e-9a51-3c2b7e0d9f12"]
      }
    },
    "suggestions": {
      "pending": [
        { "id": "77aa…", "entity_id": "climate.tado_smart_radiator_thermostat_va5555", "area_id": "bedroom", "target_room_id": null, "kind": "new_room", "detected_at": "2026-11-21T10:00:00Z", "issue_id": null },
        { "id": "88bb…", "entity_id": "climate.tado_smart_radiator_thermostat_va6666", "area_id": null, "target_room_id": null, "kind": "new_room", "detected_at": "2026-11-22T10:00:00Z", "issue_id": null }
      ],
      "ignored": [
        { "entity_id": "climate.garage_heater", "reason": "not_imported", "ignored_at": "2026-11-21T09:00:00Z" }
      ]
    },
    "mirror": null
  }
}
```

### `meta` object

| Field | Type | Constraints | Meaning |
|---|---|---|---|
| `instance_id` | UUID | Created once at first setup, never changes | Identifier of this installation; used in hub-device and global-entity `unique_id`s |
| `created_at` | timestamp | — | First setup |
| `created_by_version`, `last_written_by_version` | string (integration version) | — | Diagnostics and migration support |
| `data_reset` | object \| null | `{at, reason: "corrupt"}` | Set after a corrupt-Store start ([Store mechanics](#store-mechanics)); cleared by `heatwise/notices/ack` |
| `acknowledged_notices` | map notice id → timestamp | Known ids: `tado_settings`, `data_reset` | Admin acknowledgements ([Repairs](#repairs)) |
| `config_revision` | integer ≥ 0 | Incremented on every structural change (rooms, schedules, settings, devices) | Lets clients detect that cached configuration is outdated |

### `settings` object

This table is the **authoritative list of every tunable** (the single definition of every tunable). Semantics are owned by the linked 09 sections. All settings are changed with `heatwise/settings/set` (admin, partial update, validated as a whole; an invalid value rejects the whole request with `invalid_setting`). Changes apply at runtime without reload. Numeric defaults, ranges and constants that are not attributed to the design constraints or to a source are **design proposals**, to be tuned after the [hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests). The [JSON export](10-resilience-and-backup.md#json-export-format) mirrors these key names key-for-key.

| Key | Type | Default | Allowed range / values | Semantics (owner) | Phase |
|---|---|---|---|---|---|
| `general.temp_min` | number °C | 5.0 | 5.0–15.0, step 0.5; < `temp_max` | Lowest selectable target ([09 – Schedule model](09-control-logic.md#schedule-model)); per-zone `min_temp` still clamps writes. Numeric targets below `frost_protection_temp` are raised to it by the frost floor (reason `frost_floor`) | MVP |
| `general.temp_max` | number °C | 25.0 | 16.0–30.0, step 0.5 | Highest selectable target; per-zone `max_temp` still clamps writes | MVP |
| `general.frost_protection_temp` | number °C | 10.0 | 5.0–12.0, step 0.5 | Frost protection temperature: the floor for every numeric effective target ([09 – Effective target computation](09-control-logic.md#effective-target-computation)), the frost-setpoint Off representation (see `off_strategy`), and the value used instead of Off in Tado fallback schedules (`kind = fallback`, [`schedules` map](#schedules-map)). Default 10.0 ([OQ-009](open-questions.md#oq-009)). Tado's own 5 °C device floor under a HomeKit Off is separate and unchanged | MVP |
| `general.off_strategy` | enum | `hvac_off` | `hvac_off`, `frost_setpoint` | How "Off" is written to zones. Together with `lease.mode` it determines each zone's **effective Off representation**: the frost setpoint (`hvac_mode: heat` + `frost_protection_temp`) when `off_strategy = frost_setpoint`, or when `lease.mode = renew_nudge` on a `tado_homekit` zone; otherwise `hvac_mode: off`. Matching, write triggers and reconciliation compare against that representation ([09 – Write rules](09-control-logic.md#write-rules)) | MVP |
| `general.default_override_policy` | object | `{type: until_next_block}` | `type` ∈ `until_next_block`, `fixed_duration`, `until_resumed`; `duration_min` 5–720 (required for `fixed_duration`, default 120) | Override policy for every room set to "Use household default" (a room whose `override_policy` is null); it is resolved at runtime, so later changes apply to those rooms. The room policy is the default end condition for **app, entity and external** overrides ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025)); [09 – Override policies](09-control-logic.md#override-policies)) | MVP |
| `general.boost_temp` | number °C | 25.0 | `temp_min`–`temp_max`, step 0.5 | Boost target ([09 – Override semantics](09-control-logic.md#override-semantics)) | MVP |
| `general.boost_duration_min` | integer min | 30 | 5–180 | Boost duration | MVP |
| `general.away_temp_default` | number °C | 16.0 | 5.0–21.0, step 0.5 | Away temperature when a room has none ([09 – Presence and away](09-control-logic.md#presence-and-away)). The default is above `frost_protection_temp`; values below `frost_protection_temp` are accepted and raised to it by the frost floor at runtime (FR-241); added by Store 1.2 | P2 |
| `general.archive_retention_days` | integer days | 30 | 1–365 | Soft-deleted rooms/schedules are purged after this ([Runtime room changes](#runtime-room-changes)) | MVP |
| `general.new_device_repairs_issue` | boolean | false | — | Also raise a Repairs issue for new thermostats ([New-device detection](#new-device-detection)) | MVP |
| `general.statistics_sensors` | boolean | true | — | Create per-room statistics sensors ([Statistics sensors](#statistics-sensors-p10); [OQ-008](open-questions.md#oq-008) decided) | MVP |
| `general.default_schedule` | week object | 00:00 17.0 · 06:30 20.0 · 22:30 17.0, every day | Valid per [09 – Schedule model](09-control-logic.md#schedule-model); `"copy:<day>"` shorthand accepted | Schedule for newly created rooms | MVP |
| `detection.debounce_s` | integer s | 10 | 3–60 | External-change debounce ([09 – External-change detection](09-control-logic.md#external-change-detection)) | MVP |
| `detection.echo_window_s` | integer s | 15 | 5–120 | Late-echo window | MVP |
| `detection.setpoint_tolerance_c` | number °C | 0.1 | 0.05–0.5 | Value-match tolerance (adjust after [HV-09](08-hardware-tado-homekit.md#hv-09-setpoint-resolution)) | MVP |
| `detection.verify_delay_s` | integer s | 15 | 5–60 | Write verification delay ([09 – Write rules](09-control-logic.md#write-rules)) | MVP |
| `detection.settle_s` | integer s | 60 | 10–300 | Ignore window after a zone becomes available | MVP |
| `detection.reconcile_timeout_s` | integer s | 300 | 60–1800 | Max wait for zones at startup reconciliation. A zone still unavailable when it expires is **not** marked `dirty`: it keeps the runtime flag `reconcile_pending`, stays locked, and gets the normal startup comparison once it is available and settled ([09 – Reconciliation](09-control-logic.md#reconciliation)) | MVP |
| `detection.reconcile_missed_transitions` | boolean | **true** | — | Startup reconciliation re-applies a missed block transition under RM-1/RM-2 instead of creating a reconciled override ([09 – Reconciliation](09-control-logic.md#reconciliation); default true, [OQ-011](open-questions.md#oq-011)) | MVP |
| `detection.tado_fallback_detection` | boolean | true | — | Recognise Tado-originated changes. A change is re-asserted only when it can reliably be attributed to Tado: its value equals the recorded fallback-schedule target and a Tado-specific timing condition holds; otherwise, and always without a recorded fallback schedule, it is handled as a manual change ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15), [OQ-010](open-questions.md#oq-010)) | MVP |
| `detection.zones_unavailable_issue_min` | integer min | 15 | 5–1440 | Repairs issue when zones stay unavailable ([Repairs](#repairs)) | MVP |
| `lease.mode` | enum | `renew_same` | `renew_same`, `renew_nudge`, `aligned`, `disabled` | Lease strategy ([09 – Lease pattern](09-control-logic.md#lease-pattern)) | MVP |
| `lease.timer_min` | integer min | 120 | 60–720 | Must equal the Tado manual-control Timer ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)) | MVP |
| `lease.interval_min` | integer min | 90 | 30 – (`timer_min` − 20) | Renewal interval | MVP |
| `lease.jitter_min` | integer min | 5 | 0–15; `interval_min` − `jitter_min` ≥ 25 | Per-zone staggering | MVP |
| `lease.nudge_delta_c` | number °C | 0.5 | 0.1–1.0 | Nudge size for `renew_nudge` | MVP |
| `lease.nudge_hold_s` | integer s | 5 | 2–30 | Time between nudge and restore | MVP |
| `lease.aligned_write_delay_s` | integer s | 120 | 0–600 | Block-transition delay in `aligned` mode | MVP |
| `lease.failure_issue_after` | integer | 3 | 1–10 | Consecutive failed renewals before a Repairs issue | MVP |
| `writes.coalesce_s` | integer s | 2 | 0–10 | Merge triggers before evaluating a room ([09 – Write rules](09-control-logic.md#write-rules)) | MVP |
| `writes.spacing_ms` | integer ms | 500 | 100–5000 | Minimum gap between service calls (global queue) | MVP |
| `writes.max_per_zone_per_hour` | integer | 20 | 6–60 | Per-zone automatic write budget | MVP |
| `writes.service_timeout_s` | integer s | 10 | 3–30 | Timeout around each blocking service call | MVP |
| `writes.retries` | integer | 2 | 0–5 | Retries of a failed service call | MVP |
| `presence.source` | enum | `ha_person` | `ha_person` (the only value; phone webhooks are deferred, [ADR-021](adr/ADR-021-ha-person-presence-source.md)) | Where per-participant presence comes from ([09 – Home Assistant person source](09-control-logic.md#home-assistant-person-source)) | P2 |
| `presence.auto_mode` | boolean | true | — | Presence may switch the global mode ([09 – Presence and away](09-control-logic.md#presence-and-away)) | P2 |
| `presence.participants` | list of strings | `[]` | unique `person.*` entity IDs, at most 20; format only, existence is **not** checked (entities may be offline at startup) | HA `person` entities that count toward house presence ([09 – Home Assistant person source](09-control-logic.md#home-assistant-person-source)). An empty list means house presence is `unknown` | P2 |
| `presence.approach_zone` | string or null | `null` | `zone.*` entity ID other than `zone.home`, or null | A person inside this zone after being away is `approaching` (arrival lift). Null disables the approach state | P2 |
| `presence.approach_timeout_min` | integer min | 60 | 10–240 | `approaching` → `away` without reaching home or leaving the approach zone | P2 |
| *Deferred (phone webhook source, [ADR-008](adr/ADR-008-two-ring-geofencing.md))* | | | | `presence.approach_max_age_min` (2–30, default 10), `presence.event_max_age_h` (1–48, default 6), `presence.phone_stale_h` (1–720, default 36, ≥ 2 × `rings.status_interval_s`) and `presence.rings.*` (ring configuration delivered to phones: `approach_radius_m` 2000–20000 default 5000, `home_radius_m` 150–1000 default 200, `home_hysteresis_m` 0–500 default 150, `home_exit_dwell_s` 0–1800 default 300, `approach_exit_dwell_s` 0–1800 default 0, `status_interval_s` 900–86400 default 43200, approach radius ≥ home radius + hysteresis + 1000; `config_version` incremented on every change). They are **not** in Store 1.2 and arrive through a later migration | P2 (deferred) |
| `window.open_delay_s` | integer s | 60 | 0–600 | Delay before Off ([09 – Window handling](09-control-logic.md#window-handling)) | P3 |
| `window.close_delay_s` | integer s | 30 | 0–600 | Delay before restoring | P3 |
| `window.max_off_min` | integer min | 0 | 0–1440 (0 = no limit) | Max window-Off duration | P3 |
| `preheat.max_lead_min` | integer min | 120 | 15–360 | Never start earlier than this ([09 – Preheat](09-control-logic.md#preheat)) | P3 |
| `preheat.default_rate_c_per_h` | number | 1.5 | 0.2–6.0 | Rate before learning | P3 |
| `preheat.default_dead_time_min` | integer min | 10 | 0–60 | Dead time before learning | P3 |
| `preheat.min_episodes` | integer | 3 | 1–10 | Episodes for full confidence | P3 |
| `preheat.ewma_alpha` | number | 0.2 | 0.05–0.5 | Learning smoothing | P3 |
| `preheat.min_rise_c` | number °C | 1.0 | 0.5–3.0 | Minimum setpoint step that starts a learning episode | P3 |
| `preheat.bootstrap_from_recorder` | boolean | true | — | Bootstrap from recorder history once | P3 |
| `preheat.end_overrides_early` | boolean | **false** | — | When true, block preheat ends an "until next block" override at preheat start. Default false: the override runs to the block boundary and preheat is skipped for that block ([09 – Interaction with overrides](09-control-logic.md#interaction-with-overrides); default false, [OQ-039](open-questions.md#oq-039)) | P3 |
| `devices.default_allowed_actions` | list of enum | `["set_global_mode", "boost", "resume_schedule"]` | subset of `set_global_mode`, `boost`, `resume_schedule` | Native-action allow-list given to newly paired devices; the admin may restrict it per device ([Webhook endpoint](#webhook-endpoint)) | P2 |

**Constants (not tunable):** temperature step 0.5 °C; schedule grid 15 min; max 24 blocks per day; plausible current temperature −10 °C to 45 °C; own-context retention 32 IDs or 10 min per zone; `recent_event_ids` 200 per device ([07 – Replay protection](07-auth-and-networking.md#replay-protection)); `heating_model.samples` 10 per room; `STORE_SAVE_DELAY_S` 2; write verification retries 1; webhook body limit 4 KiB ([07](07-auth-and-networking.md#request-format)); pairing expiry 10 min, covering the `pending` and `confirming` states ([07 PS-2](07-auth-and-networking.md#display-and-expiry)); tombstone lifetime after revoke 30 days ([07 – Revocation](07-auth-and-networking.md#revocation)); webhook rate limit per webhook ID: token bucket burst 20, refill 1 per 2 s, plus at most 1 `action` per 5 s ([07 – Rate limiting and logging](07-auth-and-networking.md#rate-limiting-and-logging)); action `expires_at − issued_at` ≤ 30 s and `message_id` de-duplication 600 s ([07 – Replay protection](07-auth-and-networking.md#replay-protection)); suggestion detection debounce 5 s.

### `global` object

| Field | Type | Constraints | Meaning (owner: [09 – Presence and away](09-control-logic.md#presence-and-away)) |
|---|---|---|---|
| `mode` | enum | `home`, `away`, `off` | Global mode |
| `mode_source` | enum | `manual`, `presence` | Who set it last |
| `changed_at` | timestamp | — | Last change |
| `changed_by_user_id` | string \| null | HA user ID, null for presence | Audit |

House presence (`home` / `arriving` / `away` / `unknown`) is derived at runtime and **not** persisted.

### `rooms` map

Key = room UUID (stable identity; entity `unique_id`s derive from it, [DC-2](design-constraints.md#dc-2), [ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md)).

| Field | Type | Constraints | Meaning |
|---|---|---|---|
| `id` | UUID | = map key, immutable | Room identity |
| `name` | string | 1–50 chars after trimming; unique among active rooms (case-insensitive) | Display name; never used for identity |
| `enabled` | boolean | — | `false`: no writes, entities unavailable (used e.g. after an import that left the room without zones, [10 – Import rules](10-resilience-and-backup.md#import-rules)) |
| `sort_order` | integer | ≥ 0 | Display order (`heatwise/rooms/reorder`) |
| `area_id` | string \| null | Existing HA area or null | Source area; also applied to the room device. Rooms do not depend on it after creation |
| `zones` | list of `{entity_id, profile}` | 1–8 entries for an enabled room; `entity_id` is a `climate.*` entity not owned by `heatwise`; an entity may be a zone of **at most one active room** | Zones written by the room ([glossary](00-overview.md#glossary)) |
| `zones[].profile` | enum | `tado_homekit`, `generic` | Hardware profile ([09 – Write rules](09-control-logic.md#write-rules)). Default detected at assignment: `tado_homekit` when the entity's platform is `homekit_controller` and its device manufacturer contains "tado" (case-insensitive), else `generic`. Admin may change it ([08 – Hardware-agnostic requirements](08-hardware-tado-homekit.md#hardware-agnostic-requirements)) |
| `zone_write_mode` | enum | `all` (default), `primary` | `primary` writes only `primary_zone` (for Tado rooms whose valves sync each other, [HV-08](08-hardware-tado-homekit.md#hv-08-multi-device-room-sync)). Because the reference deployment has rooms with more than one Tado device, HV-08 is a **required** commissioning test; `all` stays the default ([OQ-017](open-questions.md#oq-017)) |
| `primary_zone` | string \| null | Required and ∈ `zones` when `zone_write_mode = primary` | — |
| `sensors.temperature` | string \| null | `sensor.*` with a temperature device class, or null | Room temperature source; null = average of zones ([09](09-control-logic.md#effective-target-computation)) |
| `sensors.humidity` | string \| null | `sensor.*`, or null | Display only |
| `sensors.window_contacts` | list of string | 0–10 `binary_sensor.*` | Window handling inputs ([09 – Window handling](09-control-logic.md#window-handling)) |
| `schedule_id` | UUID | Existing schedule with `kind = room` and `room_id` = this room | The room's schedule |
| `fallback_schedule_id` | UUID \| null | Existing schedule with `kind = fallback` | Known Tado fallback schedule, entered by the user per [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings); used for detecting Tado-originated changes (without it nothing is re-asserted) and by the optional mirror ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes-p15)) |
| `override_policy` | object or null | `null` (use the household default: the room has no policy of its own and resolves `general.default_override_policy` at runtime, so later changes to the default apply to it); a new room created without a policy stores `null`; an object is a concrete policy | Room policy: the default end condition for app, entity and external overrides; an app change may choose another end with `end` on `heatwise/rooms/override/set`; boost and reconciled overrides keep their own end types ([09 – Override policies](09-control-logic.md#override-policies), [OQ-025](open-questions.md#oq-025)) |
| `away_temp` | number \| null | `temp_min`–`temp_max`, step 0.5; null = global default | Away temperature |
| `presence_enabled` | boolean | default true | Away applies to this room |
| `window_enabled` | boolean | default true when contacts exist | Window handling on |
| `preheat_enabled` | boolean | default false | Preheat on ([09 – Preheat](09-control-logic.md#preheat)) |
| `preheat_level` | enum | `eco`, `balance`, `comfort` (default) | Lead-time multiplier 0.5 / 0.75 / 1.0 ([09 – Preheat level](09-control-logic.md#preheat-level-ui)) |
| `revision` | integer | +1 on every change | Optimistic concurrency (`expected_revision`) |
| `created_at`, `updated_at` | timestamp | — | Audit |
| `deleted_at` | timestamp \| null | null = active | Soft delete; purged after `archive_retention_days` |

### `schedules` map

| Field | Type | Constraints | Meaning |
|---|---|---|---|
| `id` | UUID | = key | — |
| `room_id` | UUID | Existing room (active or archived) | Owner |
| `kind` | enum | `room`, `fallback` | `room` = the integration's schedule; `fallback` = known Tado fallback schedule |
| `days` | object | Keys `mon`…`sun`, each a block list valid per [09 – Schedule model](09-control-logic.md#schedule-model). Stored fully expanded (no `"copy:"` shorthand) | Weekly programme |
| `days.<d>[].start` | string | `"HH:MM"`, on the 15-min grid, first = `"00:00"`, strictly increasing | Block boundary |
| `days.<d>[].target` | number \| `"off"` | `temp_min`–`temp_max`, multiple of 0.5. For `kind = fallback` the target **must** be numeric: `"off"` is rejected with `invalid_schedule`, because a Tado fallback block must use the frost protection temperature (`general.frost_protection_temp`, default 10 °C, [OQ-009](open-questions.md#oq-009)) instead of Off ([08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)) | Block target |
| `days.<d>[].respect_presence` | boolean, optional | Missing means `true` (the block is capped at the away temperature while the house is Away). `false`: the block ignores Away and heats to its target ([09](09-control-logic.md#schedule-model), SCH-8). The client omits the key when `true`; the server stores what it receives. A non-boolean is rejected with `invalid_schedule` rule `SCH-8` | Block ignores Away |
| `revision` | integer | +1 on every change | Optimistic concurrency |
| `updated_at`, `updated_by_user_id` | — | — | Audit |
| `deleted_at` | timestamp \| null | Set together with its room | Archived schedule ([DC-2](design-constraints.md#dc-2) soft delete) |

### `overrides` map

Key = room UUID; at most one active override per room. Persisted so overrides survive restarts ([09 – Override semantics](09-control-logic.md#override-semantics)).

| Field | Type | Constraints | Meaning |
|---|---|---|---|
| `room_id` | UUID | = key | — |
| `source` | enum | `app`, `entity`, `boost`, `external`, `reconciled` | Creator ([09 – Override semantics](09-control-logic.md#override-semantics)). Native `action` messages create no plain override: `boost` creates a `boost` override, `resume_schedule` resumes, `set_global_mode` changes the global mode ([Handler pipeline](#handler-pipeline)) |
| `sub_source` | enum \| null | for `external`: `device`, `ha_user`, `ha_automation`; for `reconciled`: `startup`, `reconnect`, `room_created`, `import`, `burst` | Label selection |
| `target` | number \| `"off"` | `app`, `entity`, `boost`: as block target. `external`, `reconciled`: the observed value rounded to 0.1 °C within the zone's `min_temp`–`max_temp`, or `"off"` | Override target |
| `end.type` | enum | `until_next_block`, `fixed_duration`, `until_resumed`. The room's `override_policy` applies to `app`, `entity` and `external` overrides; an `app` override instead uses the per-change `end` of `heatwise/rooms/override/set` when one was sent. `boost` is `fixed_duration` with `general.boost_duration_min`; `reconciled` is always `until_next_block` | End condition ([09 – Override policies](09-control-logic.md#override-policies), [OQ-025](open-questions.md#oq-025)) |
| `end.ends_at` | timestamp \| null | null only for `until_resumed` | Absolute end (recomputed on schedule edits for `until_next_block`) |
| `created_at` | timestamp | — | — |
| `created_by_user_id` | string \| null | — | Audit, logbook attribution |
| `context_id` | string \| null | ULID | Context of the triggering action |
| `origin_zone` | string \| null | For `external` | Zone where the change was seen |
| `suppresses_window_episode` | boolean | — | Set when an external change happened during a window-open episode ([09 – Window handling](09-control-logic.md#window-handling)) |

### `zone_state` map

Key = zone `entity_id` (renames are followed, see [New-device detection](#entity-renames-and-removals)). Used for echo detection, lease timing and reconciliation ([09](09-control-logic.md#external-change-detection)).

| Field | Type | Meaning |
|---|---|---|
| `room_id` | UUID | Owning room |
| `last_cmd` | `{hvac_mode: "heat"\|"off", target: number\|null, at, reason}` | Last command sent. `reason` ∈ `transition`, `override`, `override_propagate`, `resume`, `mode_change`, `window`, `lease`, `lease_nudge`, `reconcile_write`, `verify_retry`, `tado_fallback_reassert`, `deferred` |
| `last_write_ok_at` | timestamp \| null | Last write whose service call succeeded (drives the lease) |
| `last_verified_at` | timestamp \| null | Last successful verification |
| `lease_due_at` | timestamp \| null | Next renewal time ([09 – Lease pattern](09-control-logic.md#lease-pattern)) |
| `dirty` | boolean | A write was needed, after the zone had been reconciled, while it was unavailable, or a write failed ([09 – Write rules](09-control-logic.md#write-rules)). Never set by a startup timeout. On reconnect a `dirty` zone is still compared before anything is written ([09 – Reconnect](09-control-logic.md#reconnect)) |
| `consecutive_failures` | integer ≥ 0 | Failed writes/renewals in a row |

Runtime-only per-zone state (not persisted): the set of the integration's own context IDs, and the flag **`reconcile_pending`**. `reconcile_pending` is set for every zone at startup (and for zones added by room creation, restore or import), keeps the zone locked against writes, and is cleared only when the zone has been compared with its expected state ([09 – Startup procedure](09-control-logic.md#startup-procedure)). It is not persisted because every start sets it again for all zones.

### `heating_model` map

Key = room UUID. Bounded: at most 10 `samples`.

| Field | Type | Meaning (owner: [09 – Preheat](09-control-logic.md#preheat)) |
|---|---|---|
| `rate_c_per_h` | number | Learned heating rate |
| `dead_time_min` | number | Learned dead time |
| `episodes` | integer | Accepted episodes |
| `confidence` | number 0–1 | `min(1, episodes / min_episodes)` |
| `bootstrapped` | boolean | Recorder bootstrap done |
| `last_episode_at` | timestamp \| null | — |
| `samples` | list of `{at, rate_c_per_h, dead_time_min}` | Most recent accepted episodes |

### `devices` map

Key = device UUID. Security semantics (key handling, states, tombstones) are owned by [07 – Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle).

| Field | Type | Constraints | Meaning |
|---|---|---|---|
| `id` | UUID | = key; kept on re-pairing | Paired device identity (`device_id`); tracker `unique_id` |
| `name` | string | 1–40 chars | User-editable display name (entered at pairing, else the `device_label`) |
| `device_label` | string \| null | ≤ 64 chars; from `pair_confirm` ([06 – Webhook message types](06-android-app.md#webhook-message-types)) | The phone's self-reported label, shown after confirmation so the user can check it is the phone they just scanned with ([07 PS-5](07-auth-and-networking.md#confirmation)) |
| `owner_user_id` | string | An active HA user. Chosen by the pairing admin (default: the pairing admin) | The HA user the phone belongs to. Native actions run with a `Context` for this user and pass this user's permission checks ([Handler pipeline](#handler-pipeline)) |
| `paired_by_user_id` | string | — | Audit (the admin who started the pairing) |
| `state` | enum | `pending`, `confirming`, `active`, `revoked` | Lifecycle per [07 – Device lifecycle](07-auth-and-networking.md#device-lifecycle). `pending` → `confirming` on a valid `pair_confirm` (signed with the pairing key; `key` issued in the response); `confirming` → `active` on the first request signed with `key`; `revoked` is 07's tombstone. `pending` and `confirming` both expire at `pending_expires_at` |
| `webhook_id` | string \| null | 64 hex chars from `webhook.async_generate_id()`; unique | The device's current webhook. Replaced on re-pairing ([07 KR-1](07-auth-and-networking.md#key-rotation)), otherwise fixed; null after the tombstone expires |
| `pairing_kid` | string \| null | Short string; new on every (re-)pairing; null once `active` | ID of the pairing key carried in the QR |
| `pairing_key` | string \| null | base64url of 32 random bytes; null once `active` | **Short-lived pairing key** `K_p` carried in the QR. Verifies only `pair_confirm` and signs its response; deleted when the device becomes `active` and never accepted again. Same handling rules as `key` (never logged, never exported, redacted in diagnostics) |
| `kid` | string \| null | Short string; null until a valid `pair_confirm` | ID of the long-term key |
| `pairing_message_id` | string \| null | `message_id` of the accepted `pair_confirm`; null once `active` | Lets a retried `pair_confirm` with the same `message_id` get the same signed response (same `key`), also after an HA restart; a different `message_id` while `confirming` is rejected with `pairing_already_confirmed` ([07 – Confirmation](07-auth-and-networking.md#confirmation), PS-7) |
| `key` | string \| null | base64url of 32 random bytes ([07 – Keys and identifiers](07-auth-and-networking.md#keys-and-identifiers)); null until a valid `pair_confirm` | **Raw long-term key** `K` (HMAC needs it; cannot be hashed). Generated on a valid `pair_confirm` and delivered **only** in the signed `pair_confirm` response; it is **not** the QR secret ([07 – Confirmation](07-auth-and-networking.md#confirmation)). **Never** returned by any WebSocket command, never logged, never exported, redacted in diagnostics. In state `revoked` it is kept **only** to sign `paired: false` answers until `tombstone_until`, then deleted |
| `repair` | object \| null | `{webhook_id, pairing_kid, pairing_key, pairing_message_id, kid, key, created_at, expires_at}`; `kid` and `key` null until a valid `pair_confirm` on the new webhook | New credentials of a "re-pair this device" in progress, following the same pairing-key rules as a new pairing. The old `webhook_id` and `key` stay valid until the first request signed with the new `key` arrives on the new webhook; then `repair` replaces them, the old webhook is unregistered (no tombstone), the old key and the new pairing key are deleted and `last_seq` is reset. Discarded (new webhook unregistered) at `expires_at` |
| `pending_expires_at` | timestamp \| null | Creation + 10 min ([07 PS-2](07-auth-and-networking.md#display-and-expiry)) | Pairing expiry while `pending` or `confirming`; an expired device in either state is discarded |
| `activated_at`, `revoked_at` | timestamp \| null | — | Lifecycle |
| `tombstone_until` | timestamp \| null | Set on revoke = revoke time + 30 days | Tombstone lifetime: until then the webhook stays registered and answers `status` with a signed `paired: false` ([07 – Revocation](07-auth-and-networking.md#revocation)) |
| `allowed_actions` | list of enum | subset of `set_global_mode`, `boost`, `resume_schedule`; initialised from `devices.default_allowed_actions`; emptied on revoke | Native action allow-list ([06 – Native control channel](06-android-app.md#native-control-channel)) |
| `counts_for_presence` | boolean | default true; false once revoked | Included in house presence |
| `last_seen_at` | timestamp \| null | Any authenticated request | Staleness ([09](09-control-logic.md#presence-and-away)) |
| `last_seq` | integer \| null | Highest accepted `seq`; reset on re-pair | Ordering and replay defence ([07 – Replay protection](07-auth-and-networking.md#replay-protection)) |
| `app_version`, `last_api_version` | string, integer | From the last accepted body | `last_api_version` is the body's `api_version`, i.e. the negotiated contract version ([11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake)); drives the outdated-app Repairs issues ([Repairs](#repairs)) and compatibility display |
| `health` | object \| null | From the last `status` message: `geofencing` (`active` \| `unavailable`), `provider` (`play` \| `none`; Google Play services are required, [OQ-035](open-questions.md#oq-035)), `reasons` (for example `play_services_missing`), `dropped_events`, `config_version_ack`, `reported_at` | Geofencing health ([06 – Webhook message types](06-android-app.md#webhook-message-types)); `status` carries no ring states |
| `created_at` | timestamp | — | — |

**Rotate-on-confirm (part of `api_version` 1, [OQ-043](open-questions.md#oq-043)).** The QR carries only the short-lived pairing key `K_p` and `pairing_kid`. A valid `pair_confirm`, signed with `K_p`, moves the device to `confirming` and is answered with a response signed with `K_p` that carries the fresh long-term `key` and `kid`. The first request signed with `key` (the app sends `status` immediately after storing it) moves the device to `active`, deletes `pairing_key` and `pairing_kid`, and creates the presence entity. A photographed QR is therefore useless once the phone is active. The security semantics (retries, rejection of a second `pair_confirm`, expiry) are owned by [07 – Confirmation](07-auth-and-networking.md#confirmation).

### `presence` map

Key = device UUID. Semantics: [09 – Presence and away](09-control-logic.md#presence-and-away).

| Field | Type | Meaning |
|---|---|---|
| `state` | enum `home`, `approaching`, `away`, `unknown` | Per-phone presence |
| `state_since` | timestamp | When the state began (event time where known) |
| `last_applied` | object \| null | The last event that changed or confirmed state (`event_id`, `seq`, `ring`, `transition`, `origin`, `occurred_at` (skew-corrected), `received_at`) |
| `approach_deadline` | timestamp \| null | When `approaching` reverts to `away` |
| `recent_event_ids` | list of UUID | Last 200 accepted `event_id`s (idempotency across restarts, [07 – Replay protection](07-auth-and-networking.md#replay-protection)) |

### `suggestions` object

| Field | Type | Meaning (lifecycle in [New-device detection](#new-device-detection)) |
|---|---|---|
| `pending[]` | `{id, entity_id, area_id, kind: "new_room"\|"add_to_room", target_room_id, detected_at, issue_id}` | Open prompts. At most one per `entity_id`; at most 100 entries. `area_id` (string \| null) is the entity's effective area at the last evaluation, or **null** when the entity has no area; a suggestion with `area_id` null is always `kind = new_room` and its suggested room name is the device name ([Evaluation](#evaluation); decided 2026-11-22) |
| `ignored[]` | `{entity_id, reason: "dismissed"\|"not_imported", ignored_at}` | Never suggested again unless the entity's effective area changes, including from or to no area (then removed from this list) |

### `mirror` object (Backlog)

Reserved for the opt-in Tado cloud schedule mirror ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)): `null` until enabled. When specified it will hold the enable flag, per-room mapping, the rotating Tado refresh token (a credential, see [07 – Storage at rest](07-auth-and-networking.md#storage-at-rest)), the last push result and the rate-limit state. Its schema is defined when the feature is scheduled; adding it is a minor Store version bump.

---

## WebSocket commands

### Registration

- All commands are registered **once per process** in `async_setup` (guarded by a `hass.data` flag), because `websocket_api.async_register_command` has **no unregister** function and re-registering overwrites. Verified ([websocket_api/__init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/__init__.py), accessed 2026-11-21).
- Handlers resolve the loaded entry with `hass.config_entries.async_loaded_entries("heatwise")`. When none is loaded (setup failed, disabled, unloading) they return error `not_loaded`.
- Schemas use Probatio (HA ≥ 2026.9; the `vol` alias still works). Validation failures reach the client as `invalid_format`. Verified ([Probatio blog](https://contributors.home-assistant.io/blog/2026/09/30/probatio-validation-engine), [decorators.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/decorators.py), accessed 2026-11-21).
- Async handlers use `@websocket_api.async_response`; admin commands add `@websocket_api.require_admin`. Verified ([decorators.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/decorators.py), accessed 2026-11-21).

### Permissions

| Tier | Who | Allowed |
|---|---|---|
| **Admin** | `connection.user.is_admin` (owner or active member of `system-admin`) | Everything |
| **User** | Any other active, non-read-only HA user | Read commands, subscription, **control** commands (override, resume, boost, global mode) |
| **Read-only** | Members of `system-read-only` | Read commands and subscription only |

- Admin enforcement: `@require_admin` raises `Unauthorized`, which reaches the client as error code `unauthorized`. Verified ([decorators.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/decorators.py), [connection.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/connection.py), accessed 2026-11-21).
- Control enforcement: custom WebSocket commands get **no automatic entity permission check**. Control commands **must** call `connection.user.permissions.check_entity(<room climate entity_id>, POLICY_CONTROL)` and return `unauthorized` when it fails (this rejects read-only users). Verified, Medium ([research 7.13](research/ha-internals.md#713-users-and-permissions), [history websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/history/websocket_api.py), accessed 2026-11-21).
- **HA has no per-entity permissions for non-admin users in practice:** the built-in admin and user policies grant access to all entities, the read-only policy grants read to all, and there is no UI to restrict individual entities. So "user" means "may control every room". Verified for the policies (code, High); "no UI" Medium ([system_policies.py](https://github.com/home-assistant/core/blob/dev/homeassistant/auth/permissions/system_policies.py), accessed 2026-11-21).
- Every control command creates the integration's own `Context` for the resulting writes ([09 – Write rules](09-control-logic.md#write-rules)), with `user_id` = the connection's user and `parent_id` = the ID of the command's context, so the logbook attributes the action to the app user and the integration recognises the context as its own. Verified that `connection.context(msg)` returns a `Context` carrying the user ID ([connection.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/connection.py), accessed 2026-11-21).

**Pairing permission.** Pairing, re-pairing and revoking phones are configuration and therefore **admin-only**, like schedule editing. Only admins list, rename, update and revoke paired devices, choose the owner (`owner_user_id`, default: the pairing admin) and change action allow-lists. Non-admin users cannot pair phones, not even their own; an integration-wide setting for own-phone pairing (`devices.allow_user_pairing`) is **Backlog**, together with household schedule editing ([01 FR-912](01-requirements.md)). It is not part of the MVP or P2 Store schema. [00 – Users and roles](00-overview.md#users-and-roles), [05](05-web-ui.md#interaction-rules), [06 – Pairing](06-android-app.md#pairing) and [07 – Who may pair](07-auth-and-networking.md#who-may-pair) follow this rule and link here.

> **Decided ([OQ-003](open-questions.md#oq-003), 2026-11-21):** schedule editing and pairing, re-pairing and revoking phones are admin-only; `devices.allow_user_pairing` is not shipped in MVP or P2 and moves to Backlog together with household schedule editing (FR-912).

### Conventions

- Command type = `heatwise/<resource>/<verb>`.
- **Units:** the Store and the engine use °C. Every response and event that contains temperatures carries `unit` (`"°C"` or `"°F"`, from HA's unit system) and converts values for display; commands accept values in that unit and the integration converts back, rounding to the 0.5 °C step (°F input is rounded to the nearest 0.5 °C after conversion). Times of day are HA local wall-clock; timestamps are UTC ISO-8601; the snapshot carries `time_zone` (IANA name from HA's configuration). This satisfies [05 IR-15/IR-16](05-web-ui.md#units-locale-and-time).
- **Optimistic concurrency:** mutating commands on rooms and schedules accept an optional `expected_revision`. If present and different from the stored `revision`, the command fails with `revision_conflict` and returns the current object.
- **Errors:** standard codes (`unauthorized`, `invalid_format`, `not_found`, `home_assistant_error`, `unknown_error`, `timeout`) plus domain codes listed below. Any string code is allowed by `send_error`. Verified ([connection.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/connection.py), [const.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/const.py), accessed 2026-11-21).

| Domain error code | Meaning |
|---|---|
| `not_loaded` | Integration entry not loaded |
| `room_not_found`, `schedule_not_found`, `device_not_found`, `suggestion_not_found` | Unknown ID (or archived where an active object is required) |
| `invalid_schedule` | Schedule fails [09 – Schedule model](09-control-logic.md#schedule-model) validation; `data.violations[]` lists `{day, index, rule}` |
| `invalid_target` | Target outside the room's range or not on the step |
| `invalid_setting` | Settings validation failed; `data.violations[]` |
| `zone_in_use` | Entity already a zone of another active room |
| `entity_not_eligible` | Entity missing, wrong domain, disabled, or owned by `heatwise` |
| `name_conflict` | Room name already used |
| `revision_conflict` | `expected_revision` mismatch; `data.current` holds the current object |
| `room_disabled` | Control on a disabled room |
| `phase_disabled` | Feature not available in this build |
| `pairing_expired`, `pairing_not_pending` | Pairing state errors |
| `invalid_owner` | `owner_user_id` is not an active HA user |
| `import_invalid`, `import_unsupported_version` | Import validation ([10 – Import rules](10-resilience-and-backup.md#import-rules)) |
| `ui_version_mismatch` | UI build version differs from the running integration version; `data: {integration_version, ui_version}` ([UI version guard](#ui-version-guard)) |

### UI version guard

Server-side guard requested by [11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates) (rule 7):

- The bundled web UI **must** send `ui_version` (its embedded build version, which equals the `integration_version` of the release it shipped with) in `heatwise/subscribe`.
- If `ui_version` is present and differs from the running `integration_version` (string comparison), the integration **must** refuse the subscription with error `ui_version_mismatch` and `data: {integration_version, ui_version}`. The UI then follows 11's skew rules (service-worker update, or the "Restart Home Assistant to finish updating" read-only state, [05 – UI states](05-web-ui.md#ui-states)).
- Without a live subscription the UI is not in its Connected state and sends no commands ([05 IR-08](05-web-ui.md#control-and-commands)). Other commands are not version-checked, so other clients (scripts, HA automations calling the room climate entity) are unaffected.
- `ui_version` is optional so that third-party clients can subscribe; when it is absent no check is made.

### Catalogue

"Perm" = Admin / User (any non-read-only user, plus POLICY_CONTROL check) / Read (any authenticated user incl. read-only). Phase per [DC-3](design-constraints.md#dc-3).

#### Info and state

| Type | Params | Result | Perm | Phase |
|---|---|---|---|---|
| `heatwise/info` | — | `{integration_version, api_version, min_client_api_version, ha_version, phases: ["mvp","p2",…], user: {id, name, is_admin, can_control}, unit, time_zone}` | Read | MVP |
| `heatwise/subscribe` | `ui_version?` (string: the integration version the UI bundle was built for) | Subscription. First event `snapshot`, then deltas ([Subscription events](#subscription-events)). Ended with HA's built-in `unsubscribe_events`; cancelled automatically on disconnect. Error `ui_version_mismatch` when `ui_version` ≠ running `integration_version` ([UI version guard](#ui-version-guard)). | Read | MVP |
| `heatwise/state/get` | — | One `snapshot` object (same shape as the subscription's first event) | Read | MVP |

#### Rooms (configuration)

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/rooms/list` | `include_archived?` (admin only; default false) | `{rooms: [Room]}` | Read | MVP | — |
| `heatwise/rooms/get` | `room_id` | `{room: Room, schedule: Schedule, entities: EntityMap}` | Read | MVP | `room_not_found` |
| `heatwise/rooms/create` | `name`, `zones[]` (entity IDs; profile optional), `sensors?`, `area_id?`, `override_policy?` (object, or null/omitted = use the household default), `away_temp?`, `presence_enabled?`, `window_enabled?`, `preheat_enabled?`, `schedule?` (week object; default template), `from_suggestion_id?` | `{room}` | Admin | MVP | `zone_in_use`, `entity_not_eligible`, `name_conflict`, `invalid_schedule` |
| `heatwise/rooms/update` | `room_id`, `expected_revision?`, any updatable field of the room (partial) | `{room}` | Admin | MVP | as above, `revision_conflict` |
| `heatwise/rooms/delete` | `room_id` | `{room}` (with `deleted_at`) – soft delete ([Runtime room changes](#runtime-room-changes)) | Admin | MVP | `room_not_found` |
| `heatwise/rooms/restore` | `room_id`, `zones?` (replacement if original zones are now taken) | `{room, dropped_zones: [entity_id]}` | Admin | MVP | `room_not_found`, `name_conflict` |
| `heatwise/rooms/purge` | `room_id` (archived only) | `{}` – permanent | Admin | MVP | `room_not_found` |
| `heatwise/rooms/reorder` | `room_ids[]` (all active rooms, new order) | `{rooms}` | Admin | MVP | `invalid_format` |
| `heatwise/entities/candidates` | `area_id?` | `{climates: [{entity_id, name, device_name, area_id, area_name, platform, suggested_profile, assigned_room_id}], temperature_sensors: […], humidity_sensors: […], window_contacts: […], areas: [{area_id, name}]}` – same discovery rules as [Config flow](#steps); `area_id`/`area_name` are null for an entity with no effective area | Admin | MVP | — |

Splitting a room has **no command of its own**: the app runs `heatwise/rooms/update` on the source room and then `heatwise/rooms/create` for the new room ([Operations – Split room](#operations)).

#### Schedules

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/schedules/get` | `room_id`, `kind?` (`room` default, `fallback`) | `{schedule}` (null for an unset fallback) | Read | MVP | `room_not_found` |
| `heatwise/schedules/set` | `room_id`, `kind?`, `days` (full week; `"copy:<day>"` accepted), `expected_revision?` | `{schedule}`; the engine recomputes override end times and timers ([09](09-control-logic.md#override-semantics)) | Admin | MVP (`kind=fallback`: P2) | `invalid_schedule`, `revision_conflict` |
| `heatwise/schedules/copy_days` | `room_id`, `from_day`, `to_days[]`, `expected_revision?` | `{schedule}` – replaces each target day's blocks with a copy of the source day ([09 – Schedule model](09-control-logic.md#schedule-model)) | Admin | MVP (Could; the UI may instead copy in its draft and call `set`) | `revision_conflict` |
| `heatwise/schedules/copy_to_rooms` | `from_room_id`, `to_room_ids[]` | `{schedules}` | Admin | Backlog | — |

#### Control

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/rooms/override/set` | `room_id`, `target` (number or `"off"`), `end?` = `{type, duration_min?}`: `type` ∈ `until_next_block`, `fixed_duration`, `until_resumed`; `duration_min` 5–720, required for `fixed_duration` (sent by the room-detail duration picker, MVP) | `{room_state}` incl. the override end: from `end` when given, otherwise from the room's `override_policy` ([09 – Override policies](09-control-logic.md#override-policies), [OQ-025](open-questions.md#oq-025)) | User | MVP | `invalid_target`, `room_disabled`, `invalid_format` (invalid `end`) |
| `heatwise/rooms/override/resume` | `room_id` | `{room_state}` (no-op if no override) | User | MVP | `room_not_found` |
| `heatwise/overrides/resume_all` | — | `{resumed: [room_id]}` | User | MVP | — |
| `heatwise/rooms/boost/start` | `room_id` | `{room_state}`; restarts the duration if already boosting | User | MVP | `room_disabled` |
| `heatwise/boost/start_all` | — | `{boosted: [room_id]}` | User | P2 (used by the Android tile through the webhook); web UI: Backlog per [05 – Phasing](05-web-ui.md#phasing) | — |
| `heatwise/mode/set` | `mode` (`home`, `away`, `off`) | `{global_state}`; sets `mode_source = manual` ([09 – Presence and away](09-control-logic.md#presence-and-away)) | User | MVP (`home`, `off`); P2 (`away`, enabled by the HA-person presence work, [ADR-021](adr/ADR-021-ha-person-presence-source.md)) | `phase_disabled` |
| `heatwise/mode/auto` | none | `{global_state}`; ends a manual hold: sets `mode_source = presence` and the mode presence would pick now (`away` when the house is away, or arriving while already `away`; otherwise `home`, also from `off`). A no-op when already presence-driven. Overrides clear as for a mode change | User | P2 (ADR-021) | `phase_disabled` |

**Versioning note (HA-person presence, [ADR-021](adr/ADR-021-ha-person-presence-source.md)).** `heatwise/presence/candidates` and the `presence` settings keys are additive on the WebSocket side, and `heatwise/mode/set` already listed `away`. `api_version` versions the Android ↔ integration contract only (see the scope row under Version endpoint), so it **stays at 1**; the web UI is covered by the `ui_version` check. The Store change is a minor bump (1.1 → 1.2, [Migrations](#migrations)).

Override end semantics, mode-change effects on overrides and boost semantics are owned by [09 – Override semantics](09-control-logic.md#override-semantics) and [09 – Effective target computation](09-control-logic.md#effective-target-computation).

#### Settings and notices

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/settings/get` | — | `{settings}` (full object, values converted to the display unit; `presence.rings.home` only for admins) | Read | MVP | — |
| `heatwise/settings/set` | partial `settings` object | `{settings}` | Admin | MVP | `invalid_setting` |
| `heatwise/presence/candidates` | — | `{persons: [{entity_id, name, state}], zones: [{entity_id, name, radius_m}]}`: every HA `person.*` entity (with its current state string) and every `zone.*` entity (`zone.home` included, radius in metres; the UI hides it for the approach-zone pick). Used by S-05d to fill the participants checklist and the approach-zone select | Admin | P2 | — |
| `heatwise/notices/ack` | `notice` (`data_reset`, `tado_settings`) | `{}` | Admin | MVP | `invalid_format` |
| `heatwise/notices/reset` | `notice` (`tado_settings` only; `data_reset` is rejected) | `{}`; removes the acknowledgement so the reminder (and Repairs issue, if a `tado_homekit` room exists) returns | Admin | MVP | `invalid_format` |

#### Suggestions (new-device detection)

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/suggestions/list` | — | `{pending: [Suggestion with entity, device and area names], ignored_count}`; the area name is null when `area_id` is null | Admin | MVP | — |
| `heatwise/suggestions/accept` | `suggestion_id`, `room_id?` (add to existing room) or `room?` (create params, defaults pre-filled) | `{room}` | Admin | MVP | `suggestion_not_found`, room errors |
| `heatwise/suggestions/dismiss` | `suggestion_id`, `forever?` (default true → `ignored`; false → removed, may reappear on next area change) | `{}` | Admin | MVP | `suggestion_not_found` |
| `heatwise/suggestions/rescan` | `areas_import?` (true: produce one `new_room` suggestion per candidate area, as in the config flow) | `{pending}` | Admin | MVP | — |

#### Paired devices

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/devices/list` | — | `{devices: [Device without key, pairing key, repair or webhook_id]}` | Admin | P2 | — |
| `heatwise/devices/pair/start` | `name?`, `owner_user_id?` (default: the requesting admin; must be an active HA user), `base_url?` (default: HA external URL; must be `https`), `device_id?` (re-pair an existing device) | The QR payload object exactly as defined by [06 – QR content](06-android-app.md#qr-content) / [07 – QR contents](07-auth-and-networking.md#qr-contents-security-constraints) (its `expires_at` included). It carries the short-lived pairing key and `pairing_kid`, never the long-term key. New device: creates a `pending` device with `owner_user_id`, `webhook_id`, `pairing_key` and `pairing_kid`. Re-pair: fills `repair` with a new `webhook_id`, `pairing_key` and `pairing_kid`; the device stays `active` on its old credentials until the first request signed with the new key ([07 KR-1](07-auth-and-networking.md#key-rotation)). Either way it **registers the new webhook immediately** and saves immediately. The response **must not** be logged. | Admin | P2 | `invalid_format`, `invalid_owner`, `device_not_found` |
| `heatwise/devices/pair/cancel` | `device_id` | `{}` – deletes a `pending` or `confirming` device, or discards a re-pair's `repair` credentials; unregisters the new webhook | Admin | P2 | `pairing_not_pending` |
| `heatwise/devices/rename` | `device_id`, `name` | `{device}` | Admin | P2 | `device_not_found` |
| `heatwise/devices/update` | `device_id`, `allowed_actions?`, `counts_for_presence?`, `owner_user_id?` | `{device}` | Admin | P2 | `device_not_found`, `invalid_owner` |
| `heatwise/devices/revoke` | `device_id`, `forget?` (default false) | `{device}` – revocation per [07 – Revocation](07-auth-and-networking.md#revocation) and [Webhook registration](#webhook-registration). `forget: true` is 07's "revoke and forget" (no tombstone: webhook unregistered, key and record deleted at once; result `{device: null}`) | Admin | P2 | `device_not_found` |

Pairing progress (`pending` → `confirming` → `active`, with the reported `device_label` for confirmation) is pushed as `device` events on `heatwise/subscribe`; there is no separate pairing subscription.

#### Export, import, diagnostics

| Type | Params | Result | Perm | Phase | Errors |
|---|---|---|---|---|---|
| `heatwise/export` | `include_archived?` | The export document per [10 – JSON export format](10-resilience-and-backup.md#json-export-format) | Admin | MVP | — |
| `heatwise/import` | `document`, `mode` (`replace`, `merge`, `copy`), `entity_map?` (`{old_entity_id: new_entity_id \| null}`), `dry_run` (default true) | Dry run: `{summary, remap_required: [{entity_id, role, candidates[]}], warnings[]}`. Real run: `{summary}`; then reconciliation per [10 IM-8](10-resilience-and-backup.md#import-rules) | Admin | MVP | `import_invalid`, `import_unsupported_version` |
| `heatwise/events/list` | `room_id?`, `since?`, `limit?` (≤ 200) | Recent in-memory engine events (override created/ended, window episode, presence change, write failure) | Read | Backlog | — |

**History.** The integration provides **no** history commands. The UI calls HA's built-in `history/history_during_period` (results filtered by the user's entity read permission) and `recorder/statistics_during_period` (not admin-only), using the entity IDs in the snapshot's `entities` map. Verified ([history websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/history/websocket_api.py), [recorder websocket_api.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/websocket_api.py), accessed 2026-11-21). Climate entities have no long-term statistics, which is why [Entities](#entities) adds statistics sensors.

### Subscription events

`heatwise/subscribe` stores its unsubscribe callable in `connection.subscriptions[msg_id]`, sends `send_result`, then pushes events with `connection.send_event`. Verified ([commands.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/commands.py), accessed 2026-11-21). Events per room are throttled to at most one per second (latest state wins).

| Event | When | Payload |
|---|---|---|
| `snapshot` | First event, and after any change the client cannot apply incrementally (e.g. import) | `{config_revision, server_time, unit, time_zone, integration_version, api_version, user: {id, is_admin, can_control}, global: GlobalState, rooms: [RoomSummary + RoomState], pending_suggestions: n (admins; 0 otherwise), data_reset: {at, reason} \| null, notices: [{id, severity}] (admins)}` |
| `room_state` | Any change of a room's live state | `RoomState` |
| `global_state` | Global mode, house presence or phone presence changed | `GlobalState` |
| `config` | Rooms, schedules, settings or devices changed | `{what: "rooms"\|"schedules"\|"settings"\|"devices", ids: [...], config_revision}` – the client refetches what it shows |
| `device` | Pairing progress or device change (admins) | `{device_id, state, name, device_label, owner_user_id}` |
| `suggestions` | Pending suggestions changed (admins) | `{pending_count}` |
| `notice` | Transient engine notice | `{code, room_id?, zone?, device_id?, at, data}`; codes: `write_failed`, `lease_failing`, `reconciled_override`, `tado_fallback_reasserted`, `window_timeout`, and `pairing_already_confirmed` (admins only: a second `pair_confirm` with a different `message_id` was rejected; the device needs a re-pair, [07 – Confirmation](07-auth-and-networking.md#confirmation)) |

`RoomState`:

| Field | Type | Meaning |
|---|---|---|
| `room_id` | UUID | — |
| `name`, `sort_order`, `enabled` | — | From the room |
| `current_temperature` | number \| null | Room temperature source ([09](09-control-logic.md#effective-target-computation)) |
| `current_temperature_at` | timestamp \| null | Age of the reading ([05 – Per-room states](05-web-ui.md#per-room-states) "Reading stale") |
| `humidity` | number \| null | — |
| `effective_target` | number \| `"off"` \| null | null when unknown (no zone available) |
| `scheduled_target` | number \| `"off"` | Current block target |
| `reason` | enum | Why the effective target is what it is: `schedule`, `override`, `manual_on_device`, `boost`, `away`, `arriving`, `preheat`, `window`, `global_off`, `frost_floor`, `disabled`, `unavailable` ([09 – Effective target computation](09-control-logic.md#reason-codes)) |
| `override` | object \| null | `{source, sub_source, label_key, target, end_type, ends_at}`; `label_key` ∈ `manual`, `manual_on_device`, `manual_in_ha`, `manual_found_on_device`, `boost` |
| `next_change` | `{at, target}` \| null | Next scheduled target change ([09](09-control-logic.md#override-semantics)) |
| `preheat` | `{for_block_at, target, started_at}` \| null | P3 |
| `window` | `{state: "closed"\|"open_pending"\|"open"\|"close_pending"\|"suppressed", since}` \| null | P3 |
| `heating` | boolean | Any zone `hvac_action == heating` |
| `heating_demand` | number 0–100 | Share of zones heating |
| `min_target`, `max_target` | number | Intersection of zone `min_temp`/`max_temp` and settings (dial range, [05 IR-05](05-web-ui.md#control-and-commands)) |
| `zones` | list of `{entity_id, name, available, hvac_mode, target, current_temperature, hvac_action, write_state: "ok"\|"pending"\|"failed"\|"deferred", lease_due_at}` | Per-zone detail |
| `entities` | `EntityMap` | `{climate, temperature, target, heating_demand, humidity, window, override, heating}` → current entity IDs of the room's own entities (resolved through the registry by `unique_id`, never hard-coded) |

`GlobalState`: `{mode, mode_source, changed_at, house_presence: "home"|"arriving"|"away"|"unknown", reason_text_key, phones: [{device_id, name, state, state_since, stale}]}`. `reason_text_key` (for example `everyone_away`, `someone_arriving`, `set_manually`) drives the caption under the mode control ([05 – S-01](05-web-ui.md#s-01-home)).

---

## Entities

Entities are a convenience for HA power users; the product **must not** require users to touch them ([DC-1](design-constraints.md#dc-1), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md)). The web UI reads state only through `heatwise/subscribe` ([05 DF-01](05-web-ui.md#data-flow)).

### Devices

| Device | Identifier | Type | Name | Area | Why |
|---|---|---|---|---|---|
| **One per room** | `(heatwise, <room_uuid>)` | `DeviceEntryType.SERVICE` | Room name | Room `area_id` (set via `device_registry.async_update_device(area_id=…)` when the room's area changes) | Groups the room's entities; since 2026.11 entities are displayed as device name + entity name; an entity without its own name **cannot** have an area of its own, so the room's area must be on its device; deleting/re-creating the device gives clean soft delete and restore |
| **One hub** | `(heatwise, <meta.instance_id>)` | `SERVICE` | Heatwise | none | Holds global entities |
| **One per paired phone** | `(heatwise, <device_uuid>)` | `SERVICE` | Device `name` | none | Holds the tracker and approach sensor |

Facts: `DeviceInfo` is a keyword dataclass in 2026.11; a device belongs to exactly one config entry since 2026.8; deprecated device-registry APIs (`async_get_device`, `DeviceEntry.config_entries`) warn until 2027.8 / 2027.10 and **must not** be used. Entity naming is device + entity name; new entity IDs include the area since 2026.8; an entity with `has_entity_name=True` and `name=None` cannot get its own area. Verified ([device_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/device_registry.py), [device single config entry blog](https://contributors.home-assistant.io/blog/2026/07/21/device-registry-single-config-entry), [device entry deprecation blog](https://contributors.home-assistant.io/blog/2026/09/15/device-entry-config-entries-deprecation), [naming blog](https://www.home-assistant.io/blog/2026/11/03/naming-things-in-home-assistant/), [entity_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21).

**Decision: one service device per room** (alternative "no devices" rejected: entities without devices cannot follow the room's area under the 2026.11 naming and area rules, and soft delete would leave stray entries).

### Entity catalogue

All entities use `has_entity_name = True` and `translation_key` names from `translations/en.json`. `unique_id`s **must not** contain the integration or entity domain and must never change or derive from names. Verified ([entity registry docs](https://contributors.home-assistant.io/docs/entity_registry_index), accessed 2026-11-21). They therefore derive from UUIDs only ([DC-2](design-constraints.md#dc-2)):

| Entity | Domain | `unique_id` | Device | Default enabled | Phase |
|---|---|---|---|---|---|
| Room climate (main entity, `name=None` → shown as the room name) | `climate` | `<room_uuid>` | room | yes | MVP |
| Room temperature | `sensor` | `<room_uuid>_temperature` | room | yes (if `statistics_sensors`) | MVP |
| Room effective target | `sensor` | `<room_uuid>_target` | room | yes (if `statistics_sensors`) | MVP |
| Room heating demand | `sensor` | `<room_uuid>_heating_demand` | room | yes (if `statistics_sensors`) | MVP |
| Room humidity | `sensor` | `<room_uuid>_humidity` | room | no | MVP (Could) |
| Override active | `binary_sensor` | `<room_uuid>_override` | room | yes | MVP |
| Heating | `binary_sensor` (`device_class: heat`) | `<room_uuid>_heating` | room | yes | MVP (Could) |
| Window open state | `binary_sensor` (`device_class: window`) | `<room_uuid>_window` | room | yes, if window handling enabled | P3 |
| Global mode | `select` | `<instance_id>_mode` | hub | yes | MVP |
| Global away | `switch` | `<instance_id>_away` | hub | yes | P2 |
| House presence | `sensor` (`device_class: enum`) | `<instance_id>_house_presence` | hub | no | P2 (Could) |
| Phone presence | `device_tracker` | `<device_uuid>` | phone | yes | P2 |
| Phone approaching | `binary_sensor` (`device_class: presence`) | `<device_uuid>_approaching` | phone | no | P2 (Could) |

### Room climate entity (proxy semantics)

The room climate entity is a **proxy** for the room, not a zone. It never writes zones directly; every service call becomes an engine command with the caller's context:

| HA service on the room entity | Engine action ([09](09-control-logic.md#override-semantics)) |
|---|---|
| `climate.set_temperature` | Override with `source = entity` (label "Manual – set in Home Assistant"), ending as the room's override policy says; entity calls have no per-change end ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025))) |
| `climate.set_hvac_mode: auto` | Resume schedule |
| `climate.set_hvac_mode: heat` | Override at the current scheduled numeric target (or the next numeric block target) if the effective target is Off, ending per the room policy; otherwise no-op |
| `climate.set_hvac_mode: off` / `climate.turn_off` | Override with target Off, ending per the room policy |
| `climate.set_preset_mode: boost` / `none` | Start boost / resume if boosting |

Attributes: `hvac_modes = [auto, heat, off]`; `hvac_mode` = `auto` when following the schedule (including away, preheat, window, global Off), `heat` when a numeric override is active, `off` when an Off override is active; `hvac_action` = `heating` if any zone heats, `idle` otherwise, `off` when the effective target is Off; `current_temperature` = room temperature source; `target_temperature` = numeric effective target (null when Off); `min_temp`/`max_temp` = room range; `target_temperature_step = 0.5`; `preset_modes = [none, boost]`; `supported_features` = target temperature, preset, turn on/off. Extra state attributes (kept small because they are recorded): `reason`, `override_source`, `override_ends_at`, `scheduled_target`, `next_change_at`, `next_change_target`.

Service calls on the room entity carry the caller's context; the engine uses it as `parent_id` of its own write contexts, and `user_id` for audit. Calls by non-admin users are allowed (control tier).

### Statistics sensors (P10)

- Climate entities have **no long-term statistics** (no recorder platform), and raw history is kept for 10 days by default. Only sensors with a `state_class` get 5-minute and hourly statistics; hourly statistics are never purged. Verified ([climate component](https://github.com/home-assistant/core/tree/dev/homeassistant/components/climate), [sensor recorder.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py), [recorder __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py), [purge.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/purge.py), accessed 2026-11-21).
- `sensor.<room>_temperature`: `device_class: temperature`, `state_class: measurement`, unit °C (HA converts).
- `sensor.<room>_target`: `device_class: temperature`, `state_class: measurement`; state = numeric effective target; **`unknown` while the effective target is Off** (charts show a gap, the heating-demand sensor shows 0).
- `sensor.<room>_heating_demand`: unit `%`, `state_class: measurement`; state = 100 × (zones with `hvac_action: heating`) / (available zones). Its hourly **mean** is the heating duty cycle. A binary sensor is not used for this because binary sensors get no statistics.
- What `hvac_action: heating` means on Tado is Unverified ([HV-15](08-hardware-tado-homekit.md#hv-15-hvac_action-semantics)).

> **Decided ([OQ-008](open-questions.md#oq-008), 2026-11-21):** the three per-room statistics sensors above ship in MVP, enabled by default behind `settings.general.statistics_sensors` (three extra entities per room), so long-term statistics accumulate before charts exist; history charts stay Backlog, first among the extras.

### Global entities

- **`select` global mode:** options `home`, `away` (P2), `off`. Selecting an option = `heatwise/mode/set` with `mode_source = manual`.
- **`switch` global away (P2):** on = mode `away`, off = mode `home`. `is_on` is true only when mode is `away`. Turning it on while mode is `off` sets `away`.
- **`sensor` house presence (Could):** enum `home`, `arriving`, `away`, `unknown`.

### Phone presence entity (P9)

- `TrackerEntity` subclass imported from `homeassistant.components.device_tracker` (importing from `device_tracker.config_entry` is deprecated until 2027.6). `source_type = gps`. Presence is reported with **`in_zones`**: `["zone.home"]` when the phone's presence is `home`, `[]` when `away` or `approaching`; the entity becomes `unavailable` when presence is `unknown`. `location_name` and `battery_level` **must not** be used (they stop working in 2027.7). `entity_category` is overridden to `None` so the tracker appears on default dashboards. Extra attributes: `presence_state` (`home`/`approaching`/`away`/`unknown`), `last_event_at`. Verified ([device_tracker entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/device_tracker/entity.py), [device tracker changes blog](https://contributors.home-assistant.io/blog/2026/06/15/device-tracker-changes), accessed 2026-11-21).
- The tracker can be linked to an HA `person` (person accepts any `device_tracker.*` entity). The user does this in Settings → People; Heatwise does not modify persons. Verified ([person __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/person/__init__.py), accessed 2026-11-21).
- Created when a device moves from `confirming` to `active` (first request signed with the long-term key after a valid `pair_confirm`); removed from the entity and device registries on revoke, including "revoke and forget" ([Runtime room changes](#runtime-room-changes) mechanics apply). Re-pairing with the same `device_id` keeps it.

---

## Runtime room changes

Rooms and paired devices are added, changed and removed **at runtime without reloading the integration** ([DC-2](design-constraints.md#dc-2)).

### Mechanics

| Mechanism | Rule | Status |
|---|---|---|
| Keeping `async_add_entities` | Each platform's `async_setup_entry` stores its `AddConfigEntryEntitiesCallback` in `entry.runtime_data`. The callback stays valid while the entry is loaded and may be called later. | Verified ([entity_platform.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_platform.py), accessed 2026-11-21) |
| Signals | Typed dispatcher signals: `heatwise_room_added` (room_id), `heatwise_room_updated_<room_id>`, `heatwise_room_removed` (room_id), `heatwise_device_added` (device_id), `heatwise_device_removed` (device_id), `heatwise_global_updated`. Every `async_dispatcher_connect` unsubscribe is registered with `entry.async_on_unload`. | Verified ([dispatcher.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/dispatcher.py), accessed 2026-11-21) |
| Removal | `entity_registry.async_remove(entity_id)` deletes the registry entry and fires `entity_registry_updated` (`remove`); the live entity reacts with `async_removed_from_registry()` then `async_remove()`, so its state disappears without reload. `Entity.async_remove()` alone would leave a registry entry and an `unavailable` state. | Verified ([entity_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), [entity.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), accessed 2026-11-21) |
| Restore | A removed entry is kept in `deleted_entities`. Re-creating an entity with the same (domain, platform, `unique_id`) restores its previous `entity_id` (if free), name, icon, area, labels, aliases and disabled/hidden flags. Deleted entries that belong to a config entry stay while the entry exists; orphaned ones are purged after 30 days. | Verified ([entity_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21) |
| Lookup | Entity IDs are always resolved with `entity_registry.async_get_entity_id(domain, "heatwise", unique_id)`; never constructed from names. | Design |

### Operations

| Operation | Store | Engine | Entities |
|---|---|---|---|
| Create room | Insert room + schedule, `config_revision`+1, delayed save (immediate for first-time setup) | Add runtime room; run reconciliation with trigger `room_created` ([09](09-control-logic.md#reconciliation)) | Dispatch `heatwise_room_added` → each platform builds its entities for the room and calls the stored `async_add_entities`; device created via `DeviceInfo` with `suggested_area` = room `area_id` |
| Update room | Update fields, `revision`+1 | Re-evaluate effective target; zone list changes: removed zones are left as they are (no write), added zones go through reconciliation | Dispatch `heatwise_room_updated_<id>` → entities refresh; rename → `device_registry.async_update_device(name=…)` (a user-set `name_by_user` is kept); area change → `async_update_device(area_id=…)` |
| Soft delete | Set `deleted_at` on room and schedule; delete its override and `zone_state` entries; immediate save | Stop timers for the room; **no write** (zones keep their state; Tado reverts when the lease lapses) | For each room entity: `entity_registry.async_remove`; then `device_registry.async_remove_device`; dispatch `heatwise_room_removed` |
| Restore | Clear `deleted_at`; zones now used elsewhere are dropped (reported in the result); immediate save | Reconciliation `room_created` | Same as create; the registry restores the previous entity IDs, names and areas |
| Purge | Delete room, schedule(s), heating model | — | Nothing left to remove |
| Retention job | Daily: purge rooms whose `deleted_at` is older than `archive_retention_days` | — | — |
| Split room (client sequence of existing commands) | Step 1: `heatwise/rooms/update` on the source room with `expected_revision`, removing the moved zones and sensors; if the source's `primary_zone` moves, the same update sets `zone_write_mode = all` or another `primary_zone`. Step 2: `heatwise/rooms/create` with the new name, the moved zones and sensors, a **copy** of the source room's schedule (`schedule`) and settings (`override_policy`, `away_temp`, `presence_enabled`, `window_enabled`, `preheat_enabled`); `area_id` null unless the admin picks an area. Step 3, only where needed: `heatwise/rooms/update` on the new room for `preheat_level` when it is not the default, and `heatwise/schedules/set` with `kind = fallback` when the source has a Tado fallback schedule (P2 command). Each step saves as its operation does | Step 1 as *Update room*: moved zones are left as they are (no write); the source's override, boost and timers stay with the source room. Step 2 as *Create room*: reconciliation `room_created` on the new room ([09 – Reconciliation](09-control-logic.md#reconciliation)); a moved zone that matches the copied schedule is adopted, one still at the source's override value becomes a `reconciled` override until the next block; nothing is written on a mismatch | As update and create: the source room's entities refresh; the new room gets a new UUID, its own device and entities. Statistics and the learned heating model are not copied |

**Room split: no atomic command (decision).** Decided 2026-11-22: an admin may split a room by moving selected zones and sensors into a new room that takes a copy of the source room's schedule and settings. The existing commands keep this consistent, so no `heatwise/rooms/split` is added:

- Between step 1 and step 2 the moved zones belong to no room, so nothing writes to them; the engine treats them exactly as zones removed from a room.
- Overrides need no special handling: the source room's override stays on the source room, and reconciliation on creation turns any difference on the moved zones into a `reconciled` override ([DC-9](design-constraints.md#dc-9)), with no write.
- `expected_revision` on step 1 rejects a split based on an outdated source room (`revision_conflict`).
- If step 2 fails (for example `name_conflict`, which the app checks before starting), the app offers *Retry* and *Undo* (re-adding the zones and sensors to the source room with `heatwise/rooms/update`). Until then the zones keep their state and, being unmanaged, return to Tado's fallback schedule when the lease timer lapses; if a detection evaluation runs meanwhile, they may be offered as suggestions, which are withdrawn once they are assigned to a room ([Lifecycle](#lifecycle)).

```mermaid
sequenceDiagram
    autonumber
    actor A as Admin (web UI)
    participant WS as WS handler
    participant ST as Store
    participant EN as Engine (09)
    participant DP as Dispatcher
    participant PL as Platforms (climate, sensor, …)
    participant ER as Entity/Device registry
    A->>WS: heatwise/rooms/create {name, zones, …}
    WS->>WS: require_admin, validate (zones free, schedule valid)
    WS->>ST: insert room + schedule, async_delay_save
    WS->>EN: add_room(room)
    EN->>EN: reconciliation trigger room_created (compare, no write on mismatch)
    WS->>DP: send heatwise_room_added(room_id)
    DP->>PL: callback per platform
    PL->>ER: async_add_entities([...]) – registry entries + room device
    WS-->>A: result {room}
    EN-->>A: subscription: config + room_state events
    Note over A,ER: Soft delete
    A->>WS: heatwise/rooms/delete {room_id}
    WS->>ST: set deleted_at (room, schedule), drop override, async_save
    WS->>EN: remove_room(room_id) – cancel timers, no writes
    WS->>ER: entity_registry.async_remove(each room entity)
    ER-->>PL: entity_registry_updated(remove) → entity async_remove()
    WS->>ER: device_registry.async_remove_device(room device)
    WS->>DP: send heatwise_room_removed(room_id)
    WS-->>A: result {room with deleted_at}
```

---

## New-device detection

[DC-2](design-constraints.md#dc-2): when a new climate entity appears in an area, prompt in the app ("New thermostat in Bedroom: add to a room?") and optionally raise a Repairs issue. As decided on 2026-11-22, an eligible climate entity with **no** effective area is offered too, as a new room named after its device ("New thermostat: Study TRV"), instead of being ignored.

### Event sources

| Event | Relevant payload | Status |
|---|---|---|
| `entity_registry_updated`, `action: create` | `entity_id` | Verified ([entity_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21) |
| `entity_registry_updated`, `action: update` with `area_id`, `device_id` or `disabled_by` in `changes` (old values), or with `old_entity_id` (rename) | `entity_id`, `changes`, `old_entity_id` | Verified (same source) |
| `entity_registry_updated`, `action: remove` | `entity_id` | Verified (same source) |
| `device_registry_updated`, `action: update` with `area_id` in `changes` | `device_id`, `changes` | Verified ([device_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/device_registry.py), accessed 2026-11-21) |

- `async_track_entity_registry_updated_event` only tracks known entity IDs, so the integration listens on the bus for `EVENT_ENTITY_REGISTRY_UPDATED` and `EVENT_DEVICE_REGISTRY_UPDATED` (with an `event_filter` for cheap pre-filtering). Verified ([event.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/event.py), accessed 2026-11-21).
- A **device** area change does **not** produce entity-registry events for entities that inherit the area, so both registries are needed. Verified (payload) / Medium (inference) ([research 7.8](research/ha-internals.md#78-entity-device-and-area-registry-events-finding-climate-entities-in-an-area)).
- A registry `create` can precede the entity's first state (for example HomeKit still connecting); detection does not need the state.
- Events arrive in bursts at startup, so evaluation is **debounced by 5 s** and the full evaluation runs once after `async_at_started`.

### Evaluation

For each candidate entity (eligible per [Config flow – candidate discovery](#steps), **with or without** an effective area):

1. Skip if it is a zone of an active room, already pending, or in `ignored` (unless its effective area changed since it was ignored, including from or to no area, in which case it is removed from `ignored`).
2. If the entity has an effective area and an active room has `area_id` equal to it → suggestion `kind = add_to_room`, `target_room_id` = that room ("New thermostat in Bedroom: add to Bedroom?"). If several active rooms have that area (for example after a [split](#operations)), the first in room order is the target; the admin may choose another room when accepting (`room_id`).
3. Otherwise, if the entity has an effective area → `kind = new_room`, `area_id` = that area (pre-filled create parameters: area name, the entity, sensors found in the area).
4. Otherwise (no effective area) → `kind = new_room`, `area_id` **null**, pre-filled create parameters: room name = the device name ([Steps](#steps)), the entity as the only zone, no sensors (sensors are found through areas) ("New thermostat: Study TRV"). Accepting may change the name; a clash gives `name_conflict` as for any create.
5. Push `suggestions` on the subscription; if `settings.general.new_device_repairs_issue` is true, create the Repairs issue `new_climate_<suggestion_id>` ([Repairs](#repairs)).

When the effective area of an entity with a **pending** suggestion changes (including from or to no area), the suggestion is re-evaluated in place by steps 2–4: it keeps its `id` and gets the new `area_id`, `kind` and `target_room_id`; a matching Repairs issue is deleted and created again with the new text.

### Lifecycle

```mermaid
stateDiagram-v2
    [*] --> Pending: eligible climate entity detected (in an area or with no area)
    Pending --> Pending: effective area changes, incl. to or from none (re-evaluated in place)
    Pending --> Accepted: heatwise/suggestions/accept or Repairs fix "add"
    Pending --> Ignored: dismiss forever or Repairs fix "ignore"
    Pending --> [*]: dismiss once
    Pending --> Withdrawn: entity removed, disabled or assigned to a room
    Ignored --> Pending: effective area changes, incl. from or to none
    Accepted --> [*]: room created or zone added (Repairs issue deleted)
    Withdrawn --> [*]: Repairs issue deleted
```

Withdrawn and accepted suggestions are removed from `pending`; the matching Repairs issue is deleted with `ir.async_delete_issue`. Clearing an entity's area no longer withdraws its suggestion, because an entity without an area is still eligible: the suggestion becomes a device-named `new_room` suggestion.

### Entity renames and removals

- **Rename** (`update` with `old_entity_id`): every reference in rooms (zones, sensors), `zone_state` keys and suggestions is rewritten to the new `entity_id`; delayed save; no other effect.
- **Removal** of an entity that is a zone or sensor of an active room: the reference stays (the entity may come back, e.g. after re-pairing HomeKit), the zone is treated as unavailable by the engine, and Repairs issue `zone_missing_<room_id>` is raised ([Repairs](#repairs)). Re-creation of the same `entity_id` clears it.
- Whether HomeKit Controller `unique_id`s (and thus entity IDs) survive a bridge re-pair is Unverified ([10 – FM-10](10-resilience-and-backup.md#failure-modes)).

---

## Webhook endpoint

One HA webhook per paired device (P8, [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md)). Message and response bodies are owned by [06 – Geofence event payload](06-android-app.md#geofence-event-payload); the signing scheme, verification order, response codes and replay/rate-limit rules by [07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing), which is the authority for the response contract; what the engine does with events by [09 – Presence and away](09-control-logic.md#presence-and-away). This section owns registration and dispatch.

### HA webhook facts

| Fact | Status |
|---|---|
| `webhook.async_register(hass, domain, name, webhook_id, handler, *, local_only=False, allowed_methods=None)`; default methods POST and PUT; registering an existing ID raises `ValueError`; `local_only` must be a real bool | Verified ([webhook __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py), accessed 2026-11-21) |
| The handler receives the raw aiohttp `Request` (headers, raw body) and may return any `Response`; `None` → 200 | Verified (same source) |
| `WebhookView` is unauthenticated (`requires_auth=False`, CORS allowed) at `/api/webhook/{webhook_id}`; the ID is the only built-in secret | Verified (same source) |
| Unknown IDs → empty 200; disallowed method → 405 | Verified (same source) |
| **Every exception in a handler becomes HTTP 200** (stack trace logged); webhooks never reach `ip_ban`; HA applies no rate limiting to webhooks | Verified ([webhook __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py), [ban.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/ban.py), accessed 2026-11-21) |
| `webhook.async_unregister(hass, webhook_id)`, `webhook.async_generate_id()` (64 hex chars) | Verified ([webhook __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py), accessed 2026-11-21) |
| Admins can list webhook IDs with `webhook/list`; any authenticated user can invoke a webhook with `webhook/handle` | Verified ([webhook __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py), accessed 2026-11-21) |

### Webhook registration

| When | Action |
|---|---|
| `async_setup_entry` | Register the `webhook_id` of every device in state `pending` or `confirming` (not expired) or `active`, plus `repair.webhook_id` of every unexpired re-pair in progress, and of every `revoked` device whose `tombstone_until` is in the future. All use the same handler, which applies the per-state rules of the [Handler pipeline](#handler-pipeline) (a tombstone accepts only `status`). Expired `pending`/`confirming` devices and expired `repair` credentials are deleted; expired tombstones are cleared as below. |
| `heatwise/devices/pair/start` | Generate the new `webhook_id` with `webhook.async_generate_id()`, register it immediately, then save immediately. For a re-pair the old webhook stays registered. |
| Pairing expiry (timer at `pending_expires_at` or `repair.expires_at`) / `pair/cancel` | Unregister the new webhook; delete the `pending` or `confirming` device record, or for a re-pair only the `repair` credentials (no tombstone, [07 PS-2](07-auth-and-networking.md#display-and-expiry)). |
| Re-pair completed (first request on `repair.webhook_id` verified with `repair.key`, after a valid `pair_confirm` there) | Promote `repair` to `webhook_id`/`kid`/`key`; unregister the old webhook (not tombstoned), delete the old key and the re-pair's pairing key ([07 KR-1](07-auth-and-networking.md#key-rotation)); save immediately. |
| Revoke | State → `revoked`, `tombstone_until` = now + 30 days. The key **immediately stops authorising anything**; it is retained **only** to sign `paired: false` answers. The webhook stays registered as a tombstone. Empty `allowed_actions`, set `counts_for_presence = false`, discard any `repair` (unregister its webhook), remove the tracker entities, save immediately ([07 – Revocation](07-auth-and-networking.md#revocation)). |
| Revoke and forget (`heatwise/devices/revoke` with `forget: true`) | Unregister the webhook (and any `repair` webhook), delete the key and the device record, remove the tracker entities, save immediately. No tombstone. |
| Tombstone expiry (daily job or at load) | Unregister the webhook; delete the key; clear `webhook_id` and `tombstone_until`. HA's empty 200 applies afterwards. |
| `async_unload_entry` | Unregister every webhook the entry registered. Phones then see HA's empty 200, which they treat as "not delivered" (never as revoked, [06 – Revocation](06-android-app.md#revocation)). |

Every registration uses: `domain = "heatwise"`, `name = "Heatwise phone <device name>"`, `allowed_methods = {"POST"}`, `local_only = False` (phones send from mobile data).

### Handler pipeline

**Response contract** (authority: [07 – Responses](07-auth-and-networking.md#responses)):

| Situation | HTTP | Body | Signed |
|---|---|---|---|
| Verified request: accepted, duplicate or rejected (invalid payload, unsupported API version, action not allowed or expired, pairing already confirmed) | 200 | JSON with `result` = `accepted` \| `duplicate` \| `rejected` (+ `reason` when rejected) | **Yes** ([07 – Response signing](07-auth-and-networking.md#response-signing)) |
| `status` from a `revoked` device (tombstone) | 200 | JSON, `result: rejected`, `paired: false` | **Yes**, with the revoked key |
| Any authentication failure (size, headers, `kid`, timestamp, signature, nonce replay) | **401** | Empty, byte-for-byte identical for every cause | No |
| Rate limited | **429** + `Retry-After` | Empty | No |
| Unexpected internal error after verification | 200 | Empty (exactly what HA returns for a raised handler exception) | No |

There is **no 410**, no `ok`/`ack` envelope and no 500 JSON. The handler **must never raise**: every outcome is an explicitly returned response. An unexpected error is caught and logged once, and the handler returns an empty unsigned 200; the app treats any unsigned or empty response as "not delivered" and retries ([06 – Responses](06-android-app.md#responses)). Only a **signed** `paired: false` tells the app that it was revoked.

Steps:

1. **Read** the raw body (4 KiB cap) and the headers. An oversized body counts as an authentication failure (401).
2. **Verify** per [07 – Verification procedure](07-auth-and-networking.md#verification-procedure): device state (`pending`, `confirming`, `active`, `revoked`, or a re-pair in progress), per-webhook rate limit (token bucket burst 20, refill 1 per 2 s; `action` additionally at most 1 per 5 s; exceeded → 429 + `Retry-After`), header format, `kid`, timestamp window, constant-time signature check, nonce. The header key ID selects the key: `pairing_kid` selects `pairing_key` (only while `pending` or `confirming`, or for an unconfirmed re-pair), `kid` selects `key`. Every authentication failure → uniform 401.
3. **Parse and validate** the JSON against the [06](06-android-app.md#webhook-message-types) schema of the body's `api_version`, and check that `device_id` equals the device bound to this webhook. Invalid → signed 200 `result: rejected`, `reason: invalid_payload`. **Only after** signature verification, check the body's `api_version`: it is the **negotiated** contract version (min of the app's and the integration's `api_version` from the last handshake, [11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake)); outside `[min_client_api_version, api_version]` → signed 200 `result: rejected`, `reason: unsupported_api_version` (non-retryable; the app re-runs the handshake) per [11 – Enforcement on the server](11-updates-and-versioning.md#enforcement-on-the-server). Record `last_api_version` and `app_version`.
4. **Check the type against the key and the device state:** `pair_confirm` is accepted **only** when verified with the pairing key, and every other type **only** when verified with `key`; a mismatch → signed 200 `result: rejected`, `reason: not_allowed`. `pending` allows only `pair_confirm`. `confirming` allows a retried `pair_confirm` with the **same** `message_id`, which gets the cached response (same `key`); a `pair_confirm` with a different `message_id` → signed 200 `result: rejected`, `reason: pairing_already_confirmed`, plus the admin notice `pairing_already_confirmed` ([Subscription events](#subscription-events)); the device then needs a re-pair ([07 – Confirmation](07-auth-and-networking.md#confirmation)). In `confirming`, the **first request verified with `key`** moves the device to `active` (see the `pair_confirm` row below) and is then handled as for an `active` device. `active` allows `geofence`, `status` and `action` (only allow-listed actions); its pairing key is deleted, so a later `pair_confirm` fails verification (401). `revoked` allows only `status`, answered with a signed 200 `result: rejected`, `paired: false`. Any other type → signed 200 `result: rejected`, `reason: not_allowed` (with `paired: false` for a revoked device). A re-pair in progress follows the same rules on `repair.webhook_id`.
5. **Idempotency:** a `geofence` whose `event_id` is in `recent_event_ids`, or whose `seq` ≤ `last_seq`, and an `action` whose `message_id` was seen in the last 600 s → signed 200 `result: duplicate`, not re-applied ([07 – Replay protection](07-auth-and-networking.md#replay-protection)).
6. **Dispatch** by `type` with a `Context` whose `user_id` is the device's `owner_user_id`, update `last_seen_at`, and answer with a signed 200.

Every signed response carries `X-Heatwise-Signature`, `X-Heatwise-Key-Id` and `Cache-Control: no-store` ([07 HS-8](07-auth-and-networking.md#response-signing)). Body fields are owned by [06 – Responses](06-android-app.md#responses): always `result`, `id` (the request's `event_id`/`message_id`), `device_id`, `server_time` and the current `api_version`, plus the per-type content below.

| `type` | Engine action | Response content (in addition to the common fields) |
|---|---|---|
| `pair_confirm` (verified with the pairing key) | `pending` → `confirming` (for a re-pair: fills `repair.kid`/`repair.key`): generate the long-term `key` and `kid`, store `pairing_message_id`, `device_label` and capabilities, save immediately ([07 – Confirmation](07-auth-and-networking.md#confirmation)). The UI receives a `device` event with the `device_label` for confirmation. **Activation** happens on the first request verified with `key` (normally the app's `status`, sent right after it stores `key`): `confirming` → `active` (or promotion of `repair`), set `activated_at`, delete `pairing_key` and `pairing_kid`, create the tracker entities ([Phone presence entity](#phone-presence-entity-p9)), save immediately, push a `device` event | Signed with the pairing key and bound to the request nonce: `result: accepted`, `paired: true`, `key`, `kid`, ring configuration, `config_version`. A retry with the same `message_id` gets the same response |
| `status` | Update `last_seen_at`, `app_version`, `last_api_version`, `health`; feed geofencing health to the presence engine ([09 – Presence and away](09-control-logic.md#presence-and-away)). `status` carries no ring states; resync arrives as `geofence` events with `origin: resync` | `paired: true`, `config_version`; full ring configuration when `want` contains `config`; compact `state` when `want` contains `state`. From a tombstone: `result: rejected`, `paired: false` |
| `geofence` | Hand to the presence engine, which records stale events without acting on them ([09 – Presence and away](09-control-logic.md#presence-and-away)) | `result: accepted` (also for stale events: they were delivered), `config_version` |
| `action` | Reject if `expires_at` has passed or `expires_at − issued_at` > 30 s (`reason: expired`), or if the action is not in `allowed_actions` or fails the owner's permission check (`reason: not_allowed`). Otherwise run it with the same checks as the owner's WebSocket control command (`set_global_mode` → `heatwise/mode/set`; `boost` → `heatwise/rooms/boost/start` or `heatwise/boost/start_all`; `resume_schedule` → `heatwise/rooms/override/resume` or `heatwise/overrides/resume_all`). Never queued, never retried by the server | `result` plus the compact `state` |

The **compact `state`** object (for the tile and widget, [06 – Native extras](06-android-app.md#native-extras)): `{global_mode, as_of, rooms: [{room_id, name, current_temperature, effective_target, heating, override_label_key}]}`, limited to 8 rooms in `sort_order`. 06 owns the response body and uses these field names in its `state` example and JS bridge. Anyone holding the device key can read it ([07 NA-4](07-auth-and-networking.md#native-tile-and-widget-actions-if-adopted)). Native actions create no plain override: `boost` starts a boost, `resume_schedule` resumes and `set_global_mode` changes the global mode ([09 – Sources and labels](09-control-logic.md#sources-and-labels)).

A `status` from a device whose record exists but is not usable (pairing expired between request and processing) answers `result: rejected`, `paired: false`, signed with the key the request used.

> **Decided ([OQ-004](open-questions.md#oq-004), 2026-11-21):** the native `action` channel is adopted exactly as specified here and in [06 – Native control channel](06-android-app.md#native-control-channel), [07 – Native tile and widget actions](07-auth-and-networking.md#native-tile-and-widget-actions-if-adopted) and [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md): `expires_at − issued_at` ≤ 30 s, `message_id` de-duplicated for 600 s, never queued or retried, at most 1 action per 5 s per device, default allow-list `set_global_mode`, `boost`, `resume_schedule` (`settings.devices.default_allowed_actions`, restrictable per device), executed as the device's `owner_user_id`.

---

## API version endpoint

[DC-5](design-constraints.md#dc-5). Compatibility rules are owned by [11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake); the client behaviour by [06 – Version handshake (client)](06-android-app.md#version-handshake-client) and [05 – UI states](05-web-ui.md#ui-states).

| Aspect | Rule |
|---|---|
| Path / method | `GET /api/heatwise/version` |
| Implementation | A `HomeAssistantView` with `requires_auth = False`, `cors_allowed = False`, registered once in `async_setup` (so it answers even when the entry is not loaded). Views can be added after startup. Verified ([helpers/http.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/http.py), [http server.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/server.py), accessed 2026-11-21) |
| Client version input | The client **should** send its own integer API version as the query parameter **`client_api_version`** (for example `GET /api/heatwise/version?client_api_version=3`), as recommended by [11 – Endpoint](11-updates-and-versioning.md#endpoint). The value is not personal data and carries no secret. It is informational only: the integration may log it for diagnostics, and the response **must not** depend on it. Invalid values are ignored. |
| Response | `200`, `Content-Type: application/json`, `Cache-Control: no-store`. Body exactly `{"integration_version": "1.4.0", "api_version": 3, "min_client_api_version": 2}`. Clients ignore unknown fields, so fields may be added later without a version change ([11](11-updates-and-versioning.md#endpoint)). **No secrets**, no instance or user data. |
| Scope of `api_version` | `api_version` / `min_client_api_version` version the **Android ↔ integration contract only** (webhook bodies, actions, QR payload, JS bridge). The web UI's WebSocket commands are not covered; UI/integration skew is detected by comparing `integration_version` with the UI build version ([11 – api_version scope](11-updates-and-versioning.md#api_version-scope), [WebSocket commands – UI version guard](#ui-version-guard)). |
| Errors | None besides HA's standard 404 if the integration is not installed. Paths under `/api/` are NetworkOnly in HA's own service worker. Verified ([HA service-worker.ts](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), accessed 2026-11-21) |
| Uses | Android handshake; web UI before/after every (re)connect; external uptime monitor ([10 – FM-01](10-resilience-and-backup.md#failure-modes)) |

`api_version` and `min_client_api_version` are constants compiled into each release, maintained per [11 – Version numbering](11-updates-and-versioning.md#version-numbering). `integration_version` is read from the manifest.

---

## Static UI serving and panel

### Static paths and the SPA shell

| Resource | Registration | Cache headers | Notes |
|---|---|---|---|
| `/heatwise/assets/*` | `StaticPathConfig("/heatwise/assets", <integration>/www/assets, cache_headers=True)` | `Cache-Control: public, max-age=2678400` (31 days) | Content-hashed file names, so long caching is safe |
| `/heatwise/icons/*` | `StaticPathConfig("/heatwise/icons", <integration>/www/icons, cache_headers=False)` | none (aiohttp still sends `ETag`/`Last-Modified`) | — |
| `/heatwise`, `/heatwise/`, `/heatwise/{path:.*}` (deep links), `/heatwise/sw.js`, `/heatwise/manifest.webmanifest`, `/heatwise/panel.js` | One `HomeAssistantView` (`requires_auth=False`, `url="/heatwise"`, `extra_urls=["/heatwise/{path:.*}"]`) | `Cache-Control: no-cache` | `/heatwise` redirects (301) to `/heatwise/`. The three named files are served from `www/` with their correct content types. Every other path returns `index.html` (SPA deep links such as `/heatwise/room/<uuid>`, [05 – Navigation](05-web-ui.md#navigation)). Paths under `/heatwise/assets/` that do not exist return 404 from the static resource, never the shell. |

- `hass.http.async_register_static_paths([StaticPathConfig(...)])` is the only API; the old `register_static_path` has been removed. `StaticPathConfig` comes from `homeassistant.components.http`. Verified ([http server.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/server.py), [static paths blog](https://developers.home-assistant.io/blog/2024/06/18/async_register_static_paths), accessed 2026-11-21).
- Static paths are **unauthenticated** (the auth middleware only marks requests). The web UI bundle contains no secrets, so this is acceptable. Verified ([http auth.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/auth.py), accessed 2026-11-21).
- A directory URL does not serve `index.html`, hence the shell view. aiohttp resolves routes from the longest path prefix to the shortest, so `/heatwise/assets/...` (static) wins over the `/heatwise/{path:.*}` view, and both win over HA's frontend `IndexView` at `/`. Serving `sw.js`, the manifest and `panel.js` from the view avoids relying on registration order between a single-file route and the catch-all. Verified ([http static.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/static.py), [aiohttp web_urldispatcher.py](https://github.com/aio-libs/aiohttp/blob/master/aiohttp/web_urldispatcher.py), [frontend __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py), accessed 2026-11-21).
- `cache_headers=True` sends 31 days; `False` sends no `Cache-Control`. Verified ([http static.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/static.py), accessed 2026-11-21).
- The shell view **should** add security headers to `index.html`: a strict `Content-Security-Policy` (`default-src 'self'; connect-src 'self' wss: https:` scoped to the HA origin; no inline scripts), `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`. A view can set arbitrary headers; whether static paths can is Unverified, which is another reason `index.html` goes through the view ([research/auth.md – threat model](research/auth.md#key-threat-model-points)). The exact CSP is defined with [07 – Threat model](07-auth-and-networking.md#threat-model).
- There is no API to remove routes, static paths or views. All are registered **once per process** in `async_setup` (guarded). When the entry is unloaded the shell still serves the UI, which then shows its NotSetUp state ([05 – UI states](05-web-ui.md#ui-states)). Verified (absence of a remove API) ([http server.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/server.py), accessed 2026-11-21).
- Files are read from the installed integration folder. Between a HACS/Marketplace update and the HA restart, the **new** UI files are served while the **old** integration code runs ([05 – flag on UI/integration skew](05-web-ui.md#service-worker)). The UI detects this via the version endpoint. The integration **may** later mitigate it by reading `www/` into memory at startup; not required in v1.

### Service worker scope

HA's own service worker is registered with scope `/` and intercepts `/heatwise/*` once a browser has loaded HA (navigations NetworkFirst with HA-shell fallback, other files StaleWhileRevalidate for 24 h). The most specific scope wins, so the app's worker at `/heatwise/sw.js` (default scope `/heatwise/`) takes over its pages. Its own worker is therefore **mandatory**; it is served with `no-cache` by the shell view. Verified ([HA service-worker.ts](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), [MDN register()](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register), accessed 2026-11-21). Strategy and cache versioning are owned by [05 – Service worker](05-web-ui.md#service-worker) and [11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates).

### Sidebar panel

- The panel's `url_path` is **`heatwise-panel`**, never `heatwise`: HA's `IndexView` serves the HA frontend for any path whose first segment is a registered panel `url_path`, which would hijack `/heatwise/...`. `heatwise` is not taken by core. Verified ([frontend __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py), accessed 2026-11-21).
- There is no link-only panel type; every sidebar item is a panel rendered inside HA's frontend. Unverified (Medium; no such component found) ([research 7.6](research/ha-internals.md#76-panels-sidebar)). The panel is therefore a minimal `panel_custom` element whose only job is to link to the app.

> **Decided ([OQ-005](open-questions.md#oq-005), 2026-11-22):** the sidebar panel is **link-only**, matching [DC-3](design-constraints.md#dc-3), which asks for a sidebar panel that links to the same app. It shows an "Open Heatwise" button that opens `/heatwise/` in a new browser tab. It never embeds the app, never uses `hass.connection` and never frames Authentik. The former embedded mode (a `panel_custom` element mounting the app, or a built-in iframe panel) is dropped ([ADR-006](adr/ADR-006-bundled-pwa-and-panel.md)); the web UI has two hosts, the browser/PWA and the Android WebView.

Registered with `panel_custom.async_register_panel`. Verified (signature) ([panel_custom __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/panel_custom/__init__.py), accessed 2026-11-21).

| Parameter | Value |
|---|---|
| `frontend_url_path` | `heatwise-panel` |
| `webcomponent_name` | `heatwise-panel` |
| `sidebar_title` | Heatwise |
| `sidebar_icon` | `mdi:radiator` |
| `module_url` | `/heatwise/panel.js?v=<integration_version>` |
| `require_admin` | false |
| `config` | `{"app_base": "/heatwise/"}` |

- `panel.js` is a small self-contained element, separate from the app bundle. It renders a short explanation and one **Open Heatwise** button: a plain link to `app_base` that opens in a new tab with `rel="noopener"`. It does not use `hass` or its connection, opens no WebSocket and holds no token.
- The app in the new tab is the normal browser/PWA host and signs in like any other visit to `/heatwise/` ([05 – Authentication in the UI](05-web-ui.md#authentication-in-the-ui)). What the panel shows is defined in [05 – Sidebar panel](05-web-ui.md#sidebar-panel-embedded-mode). Nothing is framed, so Authentik's frame restrictions and HA's iframe sandbox do not apply.
- The `?v=` query busts HA's and the browser's caches after an update, because the module URL changes with the version.

**Lifecycle:** the panel is registered in `async_setup_entry` (after the Store is loaded) and removed with `frontend.async_remove_panel(hass, "heatwise-panel")` in `async_unload_entry`. Re-registering an existing `url_path` raises unless `update=True`. Verified ([frontend __init__.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py), accessed 2026-11-21). `config_panel_domain="heatwise"` **may** be set so HA links the integration page to the panel; its frontend effect is Unverified.

---

## Migrations

The migration **policy** (when to bump versions, support windows, downgrade handling) is owned by [11 – Migration policy](11-updates-and-versioning.md#migration-policy). This section defines the **mechanics** ([DC-7](design-constraints.md#dc-7), [ADR-016](adr/ADR-016-versioning-and-migrations.md)).

### Config entry versioning

| Fact | Status |
|---|---|
| `ConfigFlow.VERSION` / `MINOR_VERSION` are compared with the entry's `version` / `minor_version` at setup. Equal → nothing. Entry major > handler major → setup fails (downgrade protection). Minor differs and no `async_migrate_entry` → setup proceeds. Major differs and no `async_migrate_entry` → fails. | Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21) |
| `async_migrate_entry(hass, entry) -> bool` in `__init__.py`; it updates with `hass.config_entries.async_update_entry(entry, data=…, options=…, version=…, minor_version=…)`; returning `False` marks the entry `migration_error`. HA runs it **before** `async_setup_entry`. | Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), [minor version blog](https://developers.home-assistant.io/blog/2023/12/18/config-entry-minor-version/), accessed 2026-11-21) |

`entry.data` holds only the transient `import_area_ids`, so entry migrations are expected to be rare. `async_migrate_entry` **must** exist from 1.0.0 (even as a no-op for `1.1`) so later bumps never strand an entry.

### Store versioning

| Fact | Status |
|---|---|
| `Store(hass, version, key, private, atomic_writes=…, minor_version=…, max_readable_version=…)`. `async_load` migrates when the stored version or minor version differs, by calling the subclass's `_async_migrate_func(old_major_version, old_minor_version, old_data)`, and saves the result immediately. If only the minor version differs and the method raises `NotImplementedError`, data is accepted as-is. A stored **major** version above `max_readable_version` (default = `version`) raises `UnsupportedStorageVersionError`. | Verified ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21) |

**Rules (mechanics):**

1. **Forward-only and stepwise:** `_async_migrate_func` applies each step in order (1.1 → 1.2 → … → 2.1); each step is a pure function of the previous data. There is no down-migration.
2. **Idempotent:** a step re-applied to already-migrated data must not change it (protects against a crash between migration and save).
3. **Never require re-creating the integration** ([DC-7](design-constraints.md#dc-7)): every released Store and entry version must stay migratable by every later release, or 11 must document an explicit supported-upgrade path.
4. **Minor bump** = additive, backward-readable change (new optional field with a default, new setting). The step fills defaults. **Major bump** = rename, removal, restructuring.
5. **Unknown data is preserved:** a step never drops fields it does not understand inside known objects; obsolete fields are removed only in the step that obsoletes them.
6. **New settings** are added with their default from the [settings table](#settings-object); migrations never change a value the user has set.
7. **Validation inside the migration:** HA saves whatever `_async_migrate_func` returns, immediately. Validation of the migrated data against the current schema therefore **must** run as the last step **inside** `_async_migrate_func` and raise before returning, so HA never saves invalid or partly migrated data and the file stays as it was ([11 – Migration policy](11-updates-and-versioning.md#migration-policy) rule 9). A raised step or failed validation fails setup with a logged error and the Repairs issue `store_migration_failed`. Data that needed no migration is validated after loading in the same way, without being saved. Release CI **must** test every historical Store fixture.
8. **Newer Store than the code:** if the stored major version is above `max_readable_version`, `UnsupportedStorageVersionError` is caught, setup fails, the file is **not** overwritten, and the Repairs issue `store_version_unsupported` is raised ([11 – Downgrades](11-updates-and-versioning.md#downgrades)).
9. **Order at setup:** config entry migration (by HA) → Store load + migration (with validation) → runtime.
10. Recommend in release notes that users take an HA backup before updating ([10 – Backup](10-resilience-and-backup.md#backup)).
11. **Pre-migration copy:** before a **major** Store migration, the integration writes one transient copy of the unmigrated file as `.storage/heatwise.pre_migration` (replacing any older copy), names it in the `store_migration_failed` Repairs issue if the migration fails, and deletes it together with the Store on entry removal ([11 – Backup before migration](11-updates-and-versioning.md#backup-before-migration)).

> **Decided ([OQ-022](open-questions.md#oq-022), 2026-11-21):** the one transient `.storage/heatwise.pre_migration` copy (rule 11) is allowed; it does not violate the single-Store-file rule of [DC-1](design-constraints.md#dc-1).

### Deprecations to watch

HA-side deprecations that affect the integration's code. Release-time tracking of these and other deprecations is in [11 – Deprecations to track](11-updates-and-versioning.md#deprecations-to-track).

| Deprecation | Effect on Heatwise | Status |
|---|---|---|
| Config entry update listener together with reload methods: deprecated 2026.6, **error from 2026.12** | Heatwise registers no update listener and uses no reloading flow method ([Integration-wide settings](#integration-wide-settings)) | Verified ([listener + reload blog](https://contributors.home-assistant.io/blog/2026/05/07/config-entry-listener-together-with-reloading-methods), accessed 2026-11-21) |
| voluptuous → **Probatio** (2026.9; alias keeps old imports working) | New code imports Probatio | Verified ([Probatio blog](https://contributors.home-assistant.io/blog/2026/09/30/probatio-validation-engine), accessed 2026-11-21) |
| Device registry: `async_get_device`, `DeviceEntry.config_entries`/`primary_config_entry` deprecated (warnings until 2027.8 / 2027.10) | Use `async_get_device_by_identifier` and `config_entry_id` | Verified ([device single config entry blog](https://contributors.home-assistant.io/blog/2026/07/21/device-registry-single-config-entry), [device entry deprecation blog](https://contributors.home-assistant.io/blog/2026/09/15/device-entry-config-entries-deprecation), accessed 2026-11-21) |
| `device_tracker`: `location_name`/`battery_level` stop working 2027.7; `device_tracker.config_entry` imports removed 2027.6 | Use `in_zones`; import from `homeassistant.components.device_tracker` | Verified ([device tracker changes blog](https://contributors.home-assistant.io/blog/2026/06/15/device-tracker-changes), accessed 2026-11-21) |
| `OptionsFlowWithConfigEntry` being phased out | Not used | Verified ([options flow docs](https://contributors.home-assistant.io/core/integrations/options-flow/), accessed 2026-11-21) |
| `register_static_path` removed | `async_register_static_paths` only | Verified ([static paths blog](https://developers.home-assistant.io/blog/2024/06/18/async_register_static_paths), accessed 2026-11-21) |

Core API changes affecting custom integrations are deprecated for 12 months and announced on the developer blog; releases **should** be tested against HA betas. Verified ([Marketplace integration guide](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21).

### Removal and uninstall

- `async_remove_entry(hass, entry)` runs when the user deletes the entry. It **must** call `Store.async_remove()` (cancels pending writes, deletes `.storage/heatwise`) and delete any `.storage/heatwise.pre_migration` copy ([Store versioning](#store-versioning) rule 11). Exceptions are logged and do not block removal. Core then clears the entry's device-registry, entity-registry and issue-registry links. Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), [storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).
- Zones are **not** written on removal; Tado reverts to its fallback schedule when the lease lapses ([08 – Limitations L1](08-hardware-tado-homekit.md#limitations)).

If the user removes the integration in HACS/Marketplace **before** deleting the entry, `async_remove_entry` cannot run (the loader returns early) and `.storage/heatwise` is orphaned, including HMAC keys. Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).

> **Decided ([OQ-021](open-questions.md#oq-021), 2026-11-21):** `async_remove_entry` deletes the Store as above; the README and the app's "About" screen state the uninstall order (delete the entry first, then remove the integration in HACS / Marketplace), and the troubleshooting docs cover manual deletion of `.storage/heatwise`.

---

## Repairs

### Mechanics

- `ir.async_create_issue(hass, "heatwise", issue_id, *, is_fixable, severity, translation_key, translation_placeholders, data, config_entry_id, is_persistent=False, learn_more_url)`; re-creating the same `issue_id` replaces it; `data` values are `str | int | float | None`; `ir.async_delete_issue` is safe for missing issues. Severities: `CRITICAL`, `ERROR`, `WARNING`. Verified ([issue_registry.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/issue_registry.py), accessed 2026-11-21).
- Fixable issues use `repairs.py` → `async_create_fix_flow(hass, issue_id, data)`; without it HA uses a plain confirm flow. Verified ([repairs issue_handler.py](https://github.com/home-assistant/core/blob/dev/homeassistant/components/repairs/issue_handler.py), accessed 2026-11-21).
- Texts live in `translations/en.json` under `issues.<translation_key>` (exact key layout for fix flows not re-verified; Medium).
- All issues are created with `config_entry_id = entry.entry_id` (cleared automatically when the entry is removed) and `is_persistent = False`; conditions are re-evaluated at every start and the issue re-created if still true. Verified ([config_entries.py](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).
- Every issue is mirrored in the app (admin notices on the snapshot), so users of the app do not need to open HA's Repairs page.

### Issues raised by Heatwise

| `issue_id` | Trigger | Severity | Fixable | Fix flow | Cleared when | Phase |
|---|---|---|---|---|---|---|
| `new_climate_<suggestion_id>` | New eligible climate entity, only if `general.new_device_repairs_issue` | WARNING | yes | Menu: "Add to <room>" (if `add_to_room`) / "Create room <area>" (the device name when `area_id` is null) / "Ignore" | Suggestion accepted, dismissed or withdrawn | MVP |
| `zone_missing_<room_id>` | A zone or sensor entity of an active room is removed from the entity registry | ERROR | yes | Menu: "Remove it from the room" / "Keep waiting" (dismiss); placeholders list the entities | Entity re-created or reference removed | MVP |
| `zones_unavailable_<room_id>` | All zones of a room unavailable for longer than `detection.zones_unavailable_issue_min` | ERROR | no | — (learn-more link to [08 – HomeKit Controller setup](08-hardware-tado-homekit.md#homekit-controller-setup) when profile is `tado_homekit`) | Any zone available | MVP |
| `all_zones_unavailable` | Every zone of every room unavailable for that long (typical of a lost HomeKit pairing or bridge outage, [10 – FM-03/FM-10](10-resilience-and-backup.md#failure-modes)); replaces the per-room issues while active | CRITICAL | no | — (learn-more link as above) | Any zone available | MVP |
| `lease_renewal_failing_<entity_id>` | `consecutive_failures` ≥ `lease.failure_issue_after` for lease renewals ([09 – Lease pattern](09-control-logic.md#lease-pattern)) | ERROR | no | — | Next successful write | MVP |
| `write_failing_<entity_id>` | Write verification failed after retry 3 times in a row ([09 – Write rules](09-control-logic.md#write-rules)) | WARNING | no | — | Next verified write | MVP |
| `tado_settings_check` | At first setup, and when a zone with profile `tado_homekit` is added, unless `meta.acknowledged_notices.tado_settings` is newer than the newest such zone | WARNING | yes | Confirm step listing [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings) items 1–5; confirming sets the acknowledgement | Acknowledged | MVP |
| `lease_config_invalid` | `lease.mode` ∈ `renew_same`, `renew_nudge` while `interval_min` > `timer_min` − 20 (only reachable through a migration or import, because `settings/set` validates) | ERROR | no | — | Settings fixed | MVP |
| `phone_stale_<device_id>` | Active device silent longer than `presence.phone_stale_h`, or reports `geofencing` ≠ `active` | WARNING | no | — | Next `status`/event with healthy geofencing | P2 |
| `app_outdated_<device_id>` | An active device's last body was rejected with `unsupported_api_version` because its `api_version` is below `min_client_api_version` ([11 – Enforcement on the server](11-updates-and-versioning.md#enforcement-on-the-server)); placeholders name the device and the required app version | WARNING | no | — (learn-more: [06 – Distribution](06-android-app.md#distribution)) | A body with a supported `api_version` is accepted, or the device is revoked | P2 |
| `app_api_deprecated_<device_id>` | An active device's `last_api_version` is in a deprecation window and will stop being accepted by a future release ([11 – Deprecation windows](11-updates-and-versioning.md#deprecation-windows)); placeholders name the device and the required app version | WARNING | no | — | The device reports a non-deprecated `api_version`, or is revoked | P2 |
| `webhook_auth_failures_<device_id>` | ≥ 10 failed verifications within 10 min ([07 RL-3](07-auth-and-networking.md#rate-limiting-and-logging)) | WARNING | yes | Confirm (acknowledge) | Acknowledged | P2 |
| `window_sensor_unavailable_<room_id>` | A window contact of a room with window handling unavailable > 30 min (treated as closed, [09 – Window handling](09-control-logic.md#window-handling)) | WARNING | no | — | Sensor available | P3 |
| `store_migration_failed` | A Store migration step raised, or the migrated data failed validation ([Store versioning](#store-versioning) rule 7); the file is left unchanged | CRITICAL | no | — (learn-more: restore from backup, [10 – Restore](10-resilience-and-backup.md#restore)) | Successful setup | MVP |
| `store_version_unsupported` | The Store was written by a newer Heatwise with a major version this release cannot read (downgrade, [Store versioning](#store-versioning) rule 8); placeholders: stored and supported versions | CRITICAL | no | — (learn-more: reinstall the newer release or restore the pre-update backup, [10 – R-1](10-resilience-and-backup.md#r-1-restore-an-ha-backup-onto-the-same-hardware)) | Successful setup | MVP |
| `mirror_reauth` | Tado mirror token expired ([ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md)) | WARNING | yes | Device-code re-auth flow | Re-authorised | Backlog |

**Store corruption** is raised by HA itself (`storage_corruption`, CRITICAL, fixable, attributed to `heatwise`); Heatwise adds the in-app "data reset" notice ([Store mechanics](#store-mechanics)) and does not raise a duplicate.

"HomeKit pairing lost" is not detectable generically by a hardware-agnostic core; it surfaces as `all_zones_unavailable` (or `zone_missing_*` if the HomeKit entities are removed).

---

## Lifecycle

### `async_setup` (once per process)

1. Register all `heatwise/*` WebSocket commands (guarded by a `hass.data` flag).
2. Register static paths (`/heatwise/assets`, `/heatwise/icons`), the shell view and the version view.

### `async_setup_entry`

```mermaid
sequenceDiagram
    autonumber
    participant HA as HA core
    participant IN as heatwise __init__
    participant ST as Store
    participant EN as Engine (09)
    participant PL as Platforms
    HA->>HA: async_migrate_entry (if versions differ)
    HA->>IN: async_setup_entry(entry)
    IN->>ST: async_load() → migrate → validate
    alt corrupt (None + heatwise.corrupt.* exists)
        IN->>ST: empty data, meta.data_reset, async_save
    end
    IN->>IN: first setup? create rooms from import_area_ids, clear entry.data
    IN->>EN: build runtime (rooms, overrides with expired ones dropped, presence, models) in entry.runtime_data
    IN->>PL: async_forward_entry_setups(climate, sensor, binary_sensor, switch, select, device_tracker)
    IN->>IN: register webhooks (pending, confirming, active, re-pairs in progress, tombstones)
    IN->>IN: register panel (heatwise-panel)
    IN->>IN: registry listeners (new-device detection), Repairs re-evaluation
    IN-->>HA: return True (setup does not wait for zones)
    HA->>EN: async_at_started callback
    EN->>EN: reconciliation per room (wait for zones + settle, compare, no write on mismatch; timed-out zones keep reconcile_pending) – 09
    EN->>EN: start timers: block transitions, lease renewals, presence timeouts, retention job
    EN-->>PL: entity states, subscription snapshot
```

- `async_setup_entry` **must not** block on zone availability: HA's bootstrap has stage timeouts, and `EVENT_HOMEASSISTANT_STARTED` does not guarantee that HomeKit Controller entities exist. Verified (code) / inference Medium ([bootstrap.py](https://github.com/home-assistant/core/blob/dev/homeassistant/bootstrap.py), [start.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/start.py), accessed 2026-11-21).
- `async_at_started(hass, cb)` runs the callback at `EVENT_HOMEASSISTANT_STARTED`, or immediately when HA is already running (integration reload, first install). Verified ([start.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/start.py), accessed 2026-11-21).
- Every zone starts with the runtime flag `reconcile_pending` ([`zone_state` map](#zone_state-map)). Until a zone has been compared, the engine performs **no writes** to it; control commands are accepted and recorded and take effect when reconciliation completes ([09 – Reconciliation](09-control-logic.md#reconciliation)). A zone still unavailable after `detection.reconcile_timeout_s` stays locked with `reconcile_pending` and gets the normal startup comparison once it is available and settled; it is never written without that comparison. Webhook events are processed for presence immediately.
- Runtime objects live in `entry.runtime_data` (removed by HA on unload). Verified ([runtime_data blog](https://developers.home-assistant.io/blog/2024/04/30/store-runtime-data-inside-config-entry), accessed 2026-11-21).

### `async_unload_entry`

1. Cancel all timers and listeners (`entry.async_on_unload` callbacks).
2. Flush the Store (`async_save`).
3. Unregister all webhooks.
4. Remove the panel.
5. Unload platforms.
6. WebSocket commands, views and static paths stay registered (no remove API); commands answer `not_loaded`.

No zone is written on unload. On HA shutdown, pending delayed saves are flushed by the Store's final-write listener. Verified ([storage.py](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).

### Diagnostics (optional)

If `diagnostics.py` is provided, it **must** redact `devices[].key`, `devices[].pairing_key`, `devices[].repair`, `devices[].webhook_id`, `mirror` credentials, `presence.rings.home` and user IDs.
