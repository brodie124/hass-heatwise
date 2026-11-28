# Research: Home Assistant integration internals and HACS / Marketplace

**Track:** HA integration internals + HACS ([A-7](../design-constraints.md#a-7) and [A-11](../design-constraints.md#a-11) plus same-origin and manifest constraints)
**Access date for all sources:** 2026-11-21
**Reference HA version:** latest stable release **2026.11.2** (published 2026-11-16) [87]. The `dev` branch is **2026.12.0.dev0** [43]. Source-code claims were checked against `dev`. Where it mattered they were cross-checked against the `2026.11.2` tag, and any difference is noted.
**Status legend:** Verified / Contradicted / Unverified, with confidence High / Medium / Low. "Verified (code)" means read directly from the HA source. Community posts and third-party news are **secondary evidence** and are labelled as such.
**Naming:** `<project>` in prose, `heating` as the integration domain.

> **Housekeeping note.** `developers.home-assistant.io` now answers with **301 redirects to `contributors.home-assistant.io`** (checked on several doc and blog URLs). The sources below use the new host. Docs should link there too [4][5][6].

> **Numbering.** "Item N" headings below follow the assumption list in the design constraints: Item N checks assumption A-N ([A-7](../design-constraints.md#a-7), [A-11](../design-constraints.md#a-11)).

## Summary

The HA APIs the design relies on all still exist in 2026.11, with a few important changes:

- **HACS is now built into HA core as the "Marketplace" (2026.11).** The standalone HACS installer stops at 2026.11 [37]. The catalog (`hacs/default`), `hacs.json`, the `hacs/action` validator and the "one integration per repo in `custom_components/<domain>/`" layout carry over unchanged [67][70][71][73]. The `hacs_repository` My link is now a legacy alias of `marketplace_repository`, and both work on every HA version [77][78]. This affects the wording of [DC-1](../design-constraints.md#dc-1) (see Conflicts C1).
- **Schema validation now uses Probatio instead of voluptuous (since 2026.9).** `import voluptuous as vol` still works through an alias, so there is no functional impact. New code should import `probatio` [15].
- **Store** (`helpers/storage.Store`):
  - Stores versioned JSON at `.storage/<key>`. Major/minor versions trigger a `_async_migrate_func` override.
  - `async_delay_save` coalesces writes and flushes at shutdown. `atomic_writes=True` is opt-in.
  - A corrupt file is renamed and a CRITICAL Repairs issue is raised. The Store then returns `None`.
  - It is **not** deleted when the config entry is removed. The integration must call `Store.async_remove()` from `async_remove_entry` [1][3].
  - The whole config directory, including `.storage/`, goes into core backups [2].
- **Options flow:**
  - `self.config_entry` is injected (since late 2024). Assigning it manually is no longer supported after 2025.12 [5].
  - `OptionsFlowWithReload` reloads the entry automatically when options change.
  - **Combining an update listener with reload methods has been deprecated since 2026.6 and becomes an error in 2026.12** [4][6].
- **WebSocket API:** commands are registered process-wide with **no unregister function**, so they should be registered once in `async_setup` [13]. `@require_admin` raises `Unauthorized`, which reaches the client as error code `unauthorized` [10][11]. Subscriptions are stored in `connection.subscriptions[msg_id]` [14].
- **Static files:**
  - `hass.http.async_register_static_paths([StaticPathConfig(url_path, path, cache_headers)])` is the only API now. The old `register_static_path` has been removed [16][20].
  - Static paths are **unauthenticated**. `cache_headers=True` sends `Cache-Control: public, max-age=2678400` (31 days) [16][17][18].
  - Directory URLs do not serve `index.html`. A `HomeAssistantView` (`requires_auth=False`) catch-all such as `/heating/{path:.*}` can serve the SPA shell. aiohttp resolves the longest path prefix first, so this view takes precedence over HA's frontend `IndexView` [19][21][22].
- **Same-origin pitfalls for the `/heating` PWA:**
  1. HA's own frontend service worker is registered with **scope `/`**. Once a browser has opened the HA UI, that worker intercepts `/heating/*`: navigations are NetworkFirst with a fallback to the HA shell, and other files are StaleWhileRevalidate for 24 h. The PWA **must register its own service worker under `/heating/`**, because the most specific scope wins [79][80][81][83].
  2. HA's frontend keeps tokens in `localStorage["hassTokens"]` on the same origin. The app must use its own key [82].
  3. A sidebar panel whose `url_path` is `heating` would be served by HA's frontend for any `/heating/...` path our routes do not match. Use a distinct panel path [22].
- **Panels:** `frontend.async_register_built_in_panel(hass, "iframe", title, icon, url_path, config={"url": "/heating/"}, require_admin=...)` gives a sidebar entry that frames the app. `panel_custom.async_register_panel` loads a web component instead (it receives the `hass` object). Remove panels with `frontend.async_remove_panel` [22][23][24].
- **Registries:**
  - `entity_registry_updated` carries `action` = create/update/remove, plus `changes` (old values) for updates [29].
  - Since 2026.8–2026.11 the registries have **one config entry per device, child devices, area inheritance** through `er.async_get_effective_area_id`, and a ban on entities without their own name having their own area [29][30][33][34][36].
  - `er.async_entries_for_area` returns **only entities with an explicit area**. Finding "climate entities in area X" must also follow device areas [29][30].
  - Re-creating an entity with the same `unique_id` restores its previous `entity_id`, name, area, labels and so on. This supports soft-delete and restore [29].
- **Webhooks:** `webhook.async_register(hass, domain, name, webhook_id, handler, *, local_only=False, allowed_methods=None)`. The default methods are POST and PUT.
  - The handler gets the raw aiohttp `Request` (headers and body), which is enough for HMAC.
  - Unknown IDs and handler exceptions both return HTTP 200. Exceptions are swallowed, so webhooks never feed `ip_ban`, and there is no rate limiting [40][41].
- **Context:** `Context(user_id, parent_id, id)` uses ULID ids. A service call's context is applied to the target entity for **5 s** (`CONTEXT_RECENT_TIME_SECONDS`) [27][43].
  - HomeKit Controller writes the commanded value optimistically and synchronously after a successful HAP write. The resulting state change therefore carries **our** context [63][64].
  - `generic_thermostat` detects external changes by comparing `new_state.context.id` with the id of the context it last created [44].
- **Recorder:** climate entities get history but **no long-term statistics**. Only domains with a recorder `compile_statistics` platform get LTS, in practice `sensor` with a `state_class` [52][53].
  - The default `purge_keep_days` is **10**. Hourly LTS rows are never purged; 5-minute rows are [46][49].
  - To get long-lived temperature, setpoint and heating charts, `<project>` should expose its own `sensor` entities with `state_class: measurement`.
  - DB reads must run on `get_instance(hass).async_add_executor_job(...)` [54].
- **Presence:** an integration-provided `device_tracker` (`TrackerEntity`) can be linked to a `person`, because person accepts any `device_tracker.*` entity [58].
  - Since 2026.7 the way to report zone presence without coordinates is **`in_zones`** (for example `["zone.home"]` or `[]`).
  - `location_name` and `battery_level` stop working in 2027.7. Importing from `device_tracker.config_entry` is deprecated until 2027.6 [56][57].

## Item 7 – HA developer APIs

### 7.1 `Store` (`homeassistant.helpers.storage`)

**Current API (2026.11 / dev)** [1]

| Element | Signature / behaviour |
|---|---|
| Constructor | `Store(hass, version, key, private=False, *, atomic_writes=False, encoder=None, max_readable_version=None, minor_version=1, read_only=False, serialize_in_event_loop=True)` |
| File location | `hass.config.path(".storage", key)`, i.e. `<config>/.storage/<key>`. A `/` in the key creates a sub-directory and bypasses the startup preload cache. |
| On-disk envelope | JSON object `{version, minor_version, key, data}` |
| `async_load()` | Returns `data` or `None` if absent. Runs migration when the stored version or minor version differs, then saves the migrated result immediately. Loads are throttled by a semaphore (`MAX_LOAD_CONCURRENTLY = 6`). Concurrent calls share one load future. |
| Migration hook | Subclass and override `async _async_migrate_func(old_major_version, old_minor_version, old_data)`; the legacy 2-arg form is still accepted. If only the minor version differs and the method raises `NotImplementedError`, the data is accepted as-is. A stored **major** version above `max_readable_version` (default = `version`) raises `UnsupportedStorageVersionError`. Setting `max_readable_version` above `version` allows reading data written by a newer release after a downgrade. |
| `async_save(data)` | Writes now. During `CoreState.stopping` it defers to the `EVENT_HOMEASSISTANT_FINAL_WRITE` flush. |
| `async_delay_save(data_func, delay=0)` | `@callback`. Coalesces writes: a later call never pushes an already-scheduled earlier write further out. Registers a final-write listener so pending data is flushed at shutdown. `data_func` is called at write time. |
| `async_remove()` | Cancels pending writes and unlinks the file. |
| `serialize_in_event_loop=False` | Serializes in the executor. The docstring recommends this for "stores which are expected to store large amounts of data", provided the data is not mutated concurrently. |
| Atomic writes | `atomic_writes=True` uses `write_utf8_file_atomic` (temp file plus rename). The default is a plain write. |
| `private=True` | File mode 0600. |
| Corruption | On a JSON decode error the file is renamed to `<key>.corrupt.<isotime>` and an error is logged. A **CRITICAL, fixable Repairs issue** (`storage_corruption`, attributed to the integration's domain when the key starts with `<domain>.`) is created, and `async_load` returns `None`. |

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| Version + minor version, `_async_migrate_func`, `async_delay_save` and atomic-write option exist as described | Verified (code) | High | [1] |
| Minor versions for `Store` were added for HA 2023.x (exact release not re-checked) | Unverified | Low | Only the current code was read |
| HA core backups include `.storage/` (and `custom_components/`). The core backup excludes only `__pycache__`, `*.log*`, `*.db-shm`, `backups/*.tar`, `tmp_backups/*.tar`, `tts/*`, `.cache/*`, `.HA_RESTORE`, `OZW_Log.txt`, `.DS_Store`, plus the recorder DB when "exclude database" is chosen | Verified (code) | High | `backup/const.py` `EXCLUDE_FROM_BACKUP` [2] |
| The Store file is **not** deleted automatically when the config entry is removed. Config entry removal calls the integration's `async_remove_entry(hass, entry)` if defined, then clears device-registry, entity-registry and issue-registry links for that entry. It does not touch storage files | Verified (code) | High | `ConfigEntry.async_remove`, `ConfigEntries._async_remove` [3] |
| If the user deletes the integration files (HACS/Marketplace uninstall) without removing the config entry first, `async_remove_entry` cannot run (the loader returns early) and the Store file is orphaned | Verified (code) | Medium | `IntegrationNotFound` branch in `ConfigEntry.async_remove` [3] |
| Files directly in `.storage/` (no `/` in the key) are preloaded at startup and the cache is dropped 60 s after start | Verified (code) | High | `_StoreManager` [1] |

**Gotchas and recommendations for `<project>`:**

- Use key `heating` or `heating.<something>`. Never use a `/` in the key, so the file stays in the preload cache and corruption issues are attributed to `heating`.
- Use `atomic_writes=True` (not checked whether HA's own registries do the same). Use `async_delay_save` with a short delay (for example 1–10 s) for frequent edits, and `async_save` for operations the user expects to be durable immediately (pairing, revocation).
- Treat a `None` load **after** a corruption rename as a special case. Data is preserved in `<key>.corrupt.<ts>` and HA raises a Repairs issue. `<project>` should not silently re-seed and overwrite. At minimum it should surface "data reset – restore from backup or JSON export" in the app (links to [10-resilience-and-backup.md](../10-resilience-and-backup.md)).
- Implement `async_remove_entry` to call `Store.async_remove()`. This matches [DC-1](../design-constraints.md#dc-1) "uninstalling is clean". The README should tell users to delete the integration entry *before* uninstalling it in HACS/Marketplace.
- Size: there is no documented size limit. A single household's rooms, schedules and devices will be small (tens of KB). If history-derived learning data is stored, keep it bounded (aggregates, not raw samples) or use a separate key with `serialize_in_event_loop=False`.

### 7.2 Config entry versioning, single instance, `runtime_data`, removal

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `ConfigFlow.VERSION` (major) and `ConfigFlow.MINOR_VERSION` are compared to the entry's `version` and `minor_version` at setup. If they match, nothing happens. If the entry's major version is greater than the handler's, setup fails with an error log (downgrade protection). If only the minor version differs and there is no `async_migrate_entry`, setup proceeds. If the major version differs and there is no `async_migrate_entry`, it fails ("Migration handler not found") | Verified (code) | High | `ConfigEntry.async_migrate` [3] |
| `async_migrate_entry(hass, entry) -> bool` lives in the integration's `__init__.py`. Inside it, update with `hass.config_entries.async_update_entry(entry, data=..., options=..., version=..., minor_version=...)`. Returning False marks the entry `migration_error` | Verified (code) / docs | High | [3][9] |
| Config entry minor versions were introduced in HA 2023.12 | Verified | High | Dev blog 2023-12-18 [9] |
| `"single_config_entry": true` in `manifest.json` makes HA refuse to start a second config flow once an entry exists. Introduced in **HA 2024.3** | Verified | High | Dev blog 2024-02-26 [7]; `_support_single_config_entry_only` in [3]; manifest docs [74] |
| `entry.runtime_data` is a typed attribute for objects that live while the entry is loaded. It is removed on unload. Recommended over `hass.data[DOMAIN][entry_id]` since 2024.5/2024.6 (blog 2024-04-30) | Verified | High | [3] (code deletes `runtime_data` on unload); blog [8] |
| `async_remove_entry(hass, entry)` is optional and called when the user deletes the entry. Exceptions are logged and do not block removal | Verified (code) | High | [3] |
| Issues created with `config_entry_id=` are cleared automatically when the entry is removed | Verified (code) | High | `ir.async_clear_config_entry(entry_id)` in `_async_remove` [3]; `config_entry_id` param in [38] |

**Recommendation:** keep `entry.data` nearly empty (for example `{}`) and put everything in the Store, as [DC-1](../design-constraints.md#dc-1) says. Config entry `VERSION`/`MINOR_VERSION` still matter as the migration hook for anything that ever lands in `entry.data`/`options`. Store versioning (7.1) carries the real schema. Both migrations should be idempotent and run in `async_setup_entry` order: config entry migration first (HA does this before `async_setup_entry`), then Store load and migrate. Set `single_config_entry: true`.

### 7.3 Options flow

**Current pattern** [3][4][5]

- `ConfigFlow.async_get_options_flow(config_entry)` is a `@staticmethod @callback` that returns an `OptionsFlow` instance, constructed **without** passing the entry.
- Inside steps, `self.config_entry` (property) and `self._config_entry_id` give the entry. They are **not** available in `__init__`.
- `OptionsFlowWithConfigEntry` is "being phased out". For custom integrations it is tolerated: `report_usage` uses `ReportBehavior.IGNORE`.
- `OptionsFlowWithReload` (class attribute `automatic_reload = True`): when the flow ends with `async_create_entry` **and the options actually changed**, HA updates the entry and **schedules a reload**. If the integration also registered an update listener, it raises `ValueError("Config entry update listeners should not be used with OptionsFlowWithReload")` [3].
- A plain `OptionsFlow` only updates `entry.options`. Nothing reloads unless the integration registered an update listener (`entry.add_update_listener`), which then runs on **every** entry update [4].

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| The injected `config_entry` property dates from the 2024-11 change. Setting `self.config_entry` manually was allowed with a warning "until Home Assistant Core 2025.12" | Verified | High (blog), Medium (that it now errors) | Blog 2024-11-12 [5]. In the current code `config_entry` is a read-only property [3] |
| `OptionsFlowWithReload` exists and reloads on changed options | Verified (code + docs) | High | [3][4] |
| `OptionsFlowWithReload` was added around 2025.8–2025.10 (core integrations adopted it in 2025.10/2025.11) | Unverified (exact version) | Low | Changelog adoption only [85] |
| **Deprecation:** using a config entry update listener together with any reloading method in a config flow (for example `async_update_reload_and_abort`, reconfigure/reauth reloads) is deprecated since **2026.6** and **becomes an error in 2026.12**. The fix: drop the listener, or use `async_update_and_abort` and `reload_on_update=False` | Verified | High | Dev blog 2026-05-07 [6]; options-flow docs [4] |
| Options changes do **not** force a reload unless `OptionsFlowWithReload` (or a listener that reloads) is used | Verified (code) | High | [3] |

**Trade-off for "integration-wide settings in options flow vs in app" ([DC-2](../design-constraints.md#dc-2)):**

| Criterion | Options flow (`entry.options`) | App (WebSocket command → Store) |
|---|---|---|
| Persistence location | `core.config_entries` (HA's file), **not** `<project>`'s Store. This contradicts "single Store file" unless the flow writes to the Store itself | The Store, consistent with [DC-1](../design-constraints.md#dc-1) and with JSON export/import |
| Backup | Included in HA backups either way | Included in HA backups. Also included in the app's JSON export |
| Who can edit | HA admins only (Settings → Integrations) | Admin-gated WebSocket commands. The same UX as the rest of the app |
| Live apply | Needs an update listener (no reload) or `OptionsFlowWithReload` (full reload: entities flap unavailable, timers reset, possible transient writes) | Applied in memory immediately, no reload |
| UI richness | HA data-entry forms (selectors), no custom UI | Full custom UI |
| Discoverability for HA power users | High ("Configure" button) | Requires opening the app (sidebar panel) |
| 2026.12 listener + reload error risk | Must avoid mixing listener and reload | N/A |

**Recommendation:** keep all integration-wide settings in the app and the Store. If an options flow is offered at all, make it a single informational step (or a small menu) that points to the app, or omit it. Do not store settings in `entry.options`. If a future setting must change something only a reload can apply, use a plain `OptionsFlow` with no listener, or an app-triggered `hass.config_entries.async_schedule_reload(entry_id)` [3].

### 7.4 WebSocket commands

**Current API** [10][11][12][13][14]

| Element | Behaviour |
|---|---|
| `websocket_api.async_register_command(hass, handler)` (or `(hass, command, handler, schema)`) | Stores `handlers[command] = (handler, schema)` in `hass.data`. **There is no unregister function.** Registering the same command again overwrites it. |
| `@websocket_api.websocket_command(schema_dict)` | The schema dict must contain `"type": "<command>"` and is extended with the base `id`/`type` schema. Since 2026.9 schema markers come from **Probatio**, with a voluptuous-compatible API; `vol.Required(...)` still works through the alias [10][15]. |
| `@websocket_api.async_response` | Wraps an `async` handler. It is scheduled as a background task, and exceptions go to `connection.async_handle_exception`. |
| `@websocket_api.require_admin` | Raises `Unauthorized` if `connection.user` is missing or `not user.is_admin`. Order used in core: `@require_admin` above or below `@websocket_command`, with `@async_response` innermost for async handlers. |
| `@websocket_api.ws_require_user(only_owner=..., allow_system_user=..., only_active_user=True, ...)` | Finer user checks. Sends error codes such as `only_owner`. |
| `connection.user` | The `auth.models.User`. `user.is_admin` is true for the owner or an active member of group `system-admin` [55]. |
| `connection.context(msg)` | Returns `Context(user_id=connection.user.id)`. Use it to attribute actions to the app user. |
| `connection.send_result(msg_id, result=None)` | Success response. |
| `connection.send_error(msg_id, code, message, translation_key=None, translation_domain=None, translation_placeholders=None)` | Error response. Any string code is allowed (core uses custom codes such as `invalid_start_time`). |
| `connection.send_event(msg_id, event)` / `send_message(websocket_api.event_message(msg_id, event))` | Push to a subscription. |
| Subscriptions | Store an unsubscribe callable in `connection.subscriptions[msg["id"]]`, then `send_result(msg["id"])`. The client ends it with the built-in `unsubscribe_events` (`subscription: <id>`). All subscriptions are cancelled on disconnect. |
| Standard error codes (`websocket_api.const`) | `id_reuse`, `invalid_format`, `not_allowed`, `not_found`, `not_supported`, `home_assistant_error`, `service_validation_error`, `unknown_command`, `unknown_error`, `unauthorized`, `timeout`, `template_error` |
| Exception mapping | `Unauthorized` → `unauthorized`. `probatio.Invalid` → `invalid_format`. `TimeoutError` → `timeout`. `HomeAssistantError` (with translation fields) → `home_assistant_error`. Others → `unknown_error`, with the stack trace logged. |
| Back-pressure | `MAX_PENDING_MSG = 4096` per connection. |

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| All of the table above | Verified (code) | High | [10]–[14] |
| No unregister exists, so commands survive config entry unload/reload. Handlers must cope with "no loaded entry" (for example `send_error(..., "not_loaded", ...)`) | Verified (code) | High | [13] |

**Recommendation:** register all `heating/*` commands once in `async_setup` (guarded by a `hass.data` flag). Resolve the loaded entry through `hass.config_entries.async_loaded_entries(DOMAIN)` or equivalent, and fail with a domain-specific code when it is unloaded. Mutating commands use `@require_admin` ([DC-2](../design-constraints.md#dc-2)). Control commands (override, resume, Home/Away/Off) do not. Pass `connection.context(msg)` as the parent of the integration's own contexts (7.11).

### 7.5 Serving static files, unauthenticated views, SPA shell

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| API: `await hass.http.async_register_static_paths([StaticPathConfig(url_path, path, cache_headers=True)])`. `StaticPathConfig` is imported from `homeassistant.components.http`. A directory path registers an aiohttp `StaticResource` (prefix match). A file path registers a single GET route | Verified (code) | High | [16] |
| The old `hass.http.register_static_path` was deprecated in 2024.6 (blocking I/O in the event loop) and scheduled for removal in **2025.7**. It is absent from the current `server.py` and from the `2026.11.2` tag | Verified | High | Blog 2024-06-18 [20]; code [16] |
| `cache_headers=True` sends `Cache-Control: public, max-age=2678400` (31 days) on every file. `False` sends no `Cache-Control` (aiohttp still sends `ETag`/`Last-Modified`) | Verified (code) | High | [17][16] |
| Static paths **do not require auth.** The HTTP auth middleware only sets `request[KEY_AUTHENTICATED]`. Only `HomeAssistantView`s with `requires_auth=True` reject unauthenticated requests | Verified (code) | High | [18][19] |
| A directory URL (for example `/heating/`) does **not** serve `index.html`. The static handler returns no file for directories | Verified (code) | Medium | The `CachingStaticResource` comment "Must be directory index" [17]. aiohttp default `show_index=False` |
| `HomeAssistantView` attributes: `url`, `extra_urls`, `name`, `requires_auth=True` (default), `cors_allowed=False`. Register with `hass.http.register_view(View)`. Routes can be added after startup because HA disables aiohttp router freezing | Verified (code) | High | [19][16] |
| There is no API to remove routes or static paths. Register once per process (guard against reloads) | Verified (code) | Medium | No remove method in [16] |
| aiohttp resolves the URL by walking path prefixes **from longest to shortest** (registration order breaks ties). A view at `/heating/{path:.*}` (indexed under `/heating`) or a static resource at `/heating/assets` is tried before HA's frontend `IndexView` (indexed under `/`) | Verified (code) | High | aiohttp `UrlDispatcher.resolve` [21] (HA pins aiohttp 3.14.5); `IndexView.canonical = "/"` [22] |
| HA's `IndexView` serves the HA frontend for `/` and for any path whose **first segment is a registered panel `url_path`** | Verified (code) | High | `IndexView.resolve` [22] |

**SPA at `/heating` (recommended layout, design guidance):**

- Hashed assets: `StaticPathConfig("/heating/assets", <integration>/www/assets, cache_headers=True)`.
- Service worker, web manifest and icons: register as individual file paths with `cache_headers=False` (`/heating/sw.js` and `/heating/manifest.webmanifest`).
- Shell: one `HomeAssistantView` with `url="/heating"` and `extra_urls=["/heating/{path:.*}"]`, `requires_auth=False`, returning `index.html` with `Cache-Control: no-cache`. Longest-prefix routing means static files still win for `/heating/assets/...`, and every other deep link gets the shell [21].
- Version handshake: a separate `HomeAssistantView` such as `/api/heating/version` with `requires_auth=False` ([DC-5](../design-constraints.md#dc-5)). Paths under `/api/` are NetworkOnly in HA's own service worker [79].

### 7.6 Panels (sidebar)

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `frontend.async_register_built_in_panel(hass, component_name, sidebar_title=None, sidebar_icon=None, sidebar_default_visible=True, frontend_url_path=None, config=None, require_admin=False, *, update=False, config_panel_domain=None, show_in_sidebar=True)`. Re-registering the same `frontend_url_path` raises `ValueError` unless `update=True`. Fires `panels_updated` | Verified (code) | High | [22] |
| `frontend.async_remove_panel(hass, frontend_url_path, *, warn_if_unknown=True)` | Verified (code) | High | [22] |
| `panel_custom.async_register_panel(hass, frontend_url_path, webcomponent_name, sidebar_title=None, sidebar_icon=None, js_url=None, module_url=None, embed_iframe=False, trust_external=False, config=None, require_admin=False, config_panel_domain=None, handle_safe_area=...)`. This registers a built-in panel of component `custom`, which loads a web component that receives the `hass` object | Verified (code) | High | [23] |
| The HA frontend still ships an **`iframe` panel** (`src/panels/iframe/ha-panel-iframe.ts`). It reads `panel.config.url` and refuses `http:` URLs when HA is served over https. It renders the iframe with sandbox `allow-forms allow-popups allow-pointer-lock allow-same-origin allow-scripts allow-modals allow-downloads` (no `allow-top-navigation`) | Verified (code) | High | [24][25] |
| There is no "link-only" panel type. Every sidebar item is a panel rendered inside the HA frontend | Unverified | Medium | No such component in `src/panels` (list: app, calendar, climate, config, custom, energy, history, home, iframe, light, logbook, lovelace, maintenance, map, marketplace, media-browser, my, notfound, profile, security, todo) [22]. A frontend repository listing was used |
| Core registers hidden built-in panels `light`, `security`, `climate`, `home`, `maintenance`, `profile`, `notfound`, `history` and others. `heating` is not taken by core | Verified (code) | High | [22] |
| `config_panel_domain` marks a panel as an integration's configuration panel (frontend links to it from the integration page) | Verified (code), effect Unverified | Medium | Field present in [22][23]. Frontend behaviour not checked |

**Recommendation:**

- Register an **iframe panel** with `frontend_url_path` set to something other than `heating` (for example `heating-panel`), `config={"url": "/heating/"}`, a sidebar title and `mdi:` icon, and `require_admin=False`. Do this in `async_setup_entry`, and remove it in `async_unload_entry`.
- If the panel path were `heating`, HA's `IndexView` would claim `/heating/...` paths not matched by our routes, and a hard reload inside the HA UI would switch from "HA chrome + iframe" to the bare app.
- The iframe is same-origin, so the framed app can reuse its own stored tokens. A login redirect inside the iframe stays inside the iframe (no top navigation), and identity providers that send `X-Frame-Options` may refuse to render. This is a web-UI design concern (see the A-8 research in [auth.md](auth.md)).
- Alternative: a `panel_custom` wrapper component that receives `hass` and uses `hass.connection`, which needs no second login inside HA.

### 7.7 Runtime entity add/remove without reload, devices, `unique_id`, naming

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| Platform `async_setup_entry(hass, entry, async_add_entities)` receives an `AddConfigEntryEntitiesCallback(new_entities, update_before_add=False, *, config_subentry_id=None)`. The callback stays valid while the entry is loaded, so it can be kept and called later (for example from a dispatcher signal) | Verified (code) | High | [26] |
| `async_dispatcher_connect(hass, signal, target) -> unsub` and `async_dispatcher_send(hass, signal, *args)`. `SignalType[...]` gives typed signals. Wrap the unsubscribe in `entry.async_on_unload(...)` | Verified (code) | High | [28] |
| `Entity.async_remove(*, force_remove=False)`: if the entity has a non-disabled registry entry, its state becomes `unavailable`. Otherwise (or with `force_remove`) the state is removed. The registry entry is **not** deleted | Verified (code) | High | [27] |
| `entity_registry.async_remove(entity_id)` deletes the registry entry and fires `entity_registry_updated` (`remove`). The live entity reacts by calling `async_removed_from_registry()` then `async_remove()`, so its state disappears without a reload | Verified (code) | High | [29][27] |
| A removed entry is kept in `deleted_entities`. When an entity with the **same (domain, platform, unique_id)** is created again, the registry restores its previous `entity_id` (if free), name, icon, area, labels, aliases, categories, `disabled_by`/`hidden_by` and options. Deleted entries that belong to a config entry stay while the entry exists. Orphaned ones are purged after 30 days | Verified (code) | High | [29] (`ORPHANED_ENTITY_KEEP_SECONDS = 30 d`) |
| `unique_id` must be unique per (entity domain, integration). It must not include the integration or entity domain, must never change, and must not derive from names, IPs, URLs, emails and the like | Verified (docs) | High | [32] |
| Devices: provide `DeviceInfo(identifiers={(DOMAIN, room_uuid)}, name=..., entry_type=DeviceEntryType.SERVICE, ...)`. In 2026.11 `DeviceInfo` is a keyword dataclass with mapping compatibility (no longer a TypedDict). `suggested_area` still exists on `DeviceInfo` | Verified (code) | High | [30] (dev and 2026.11.2 tag) |
| Since **2026.8** each device belongs to exactly **one config entry** (and at most one subentry). Identifiers are unique per config entry. `device_registry.async_get_device()` is deprecated in favour of `async_get_device_by_identifier()`/`async_get_device_by_connection()` with the config entry ID. Deprecated APIs work with warnings until **2027.8** | Verified | High | Dev blog 2026-07-21 [33] |
| `DeviceEntry.config_entries` / `config_entries_subentries` / `primary_config_entry` are deprecated (2026.10) in favour of `config_entry_id` / `config_subentry_id`. Custom integrations get warnings until **2027.10** | Verified | High | Dev blog 2026-09-15 [34] |
| **Child devices** (2026.9+). A child device without its own area inherits the parent's area. 2026.11 adds support in Z-Wave, MQTT, ESPHome, some Tuya devices | Verified | Medium | Dev blog 2026-08-19 (search summary) [35]; release blog [37]; `ChildDeviceInfo`, `async_get_or_create_child` in [30] |
| Entity naming (2026.11): entities are shown as device name + entity name. "Main entity of the device" uses the device name alone. `friendly_name` is slated for deprecation. Since 2026.8, **new entity IDs include the area** (existing IDs unchanged) | Verified | High | HA blog 2026-11-03 [36]; release 2026.11 [37] |
| An entity **without its own name** (`has_entity_name=True`, `name=None`) can no longer be given an area of its own by the user. The registry rejects it with "set the area on its device instead". Integration-side updates surface as a Repairs issue | Verified (code) | High | `async_update_entity` in [29] (dev and 2026.11.2) |
| Custom integrations must ship finished `translations/<lang>.json` (at least `en.json`). `strings.json` is not compiled for custom integrations | Verified | High | Marketplace integration guide [68] |
| `remove_device` support: an integration can implement `async_remove_config_entry_device(hass, entry, device_entry) -> bool` to let users delete devices from the UI | Unverified (not re-read this session) | Medium | Known HA pattern; not re-checked in code |

**Recommendations:**

- One **service-type device per room**, with identifier `(heating, <room_uuid>)`.
- Entities use `has_entity_name=True`. The room climate entity is the device's main entity (`name=None`, or `translation_key`). Other entities get translated names (`translation_key`).
- `unique_id`s are `<room_uuid>` / `<room_uuid>_<key>`, and `<device_uuid>` for phones.
- Soft delete = `entity_registry.async_remove` for each room entity plus `device_registry.async_remove_device`, while the room record stays archived in the Store. Restoring the room re-creates entities with the same `unique_id`s, so the entity registry restores the user's entity IDs, names and areas (within the lifetime of the config entry). This directly supports ADR-005.
- Set the room device's area from the HA area chosen in the app via `device_registry.async_update_device(device_id, area_id=...)`, or via `suggested_area` at creation.

### 7.8 Entity, device and area registry events; finding climate entities in an area

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `er.EVENT_ENTITY_REGISTRY_UPDATED` (`"entity_registry_updated"`). Payload: `{action: "create"|"remove", entity_id}` or `{action: "update", entity_id, changes: {<field>: <old value>, ...}, old_entity_id?}`. `changes` holds **old** values (for example `area_id`, `device_id`, `disabled_by`) | Verified (code) | High | [29] |
| `async_track_entity_registry_updated_event(hass, entity_ids, action)` tracks **specific** entity IDs only. To detect *new* climate entities, listen on the bus for `EVENT_ENTITY_REGISTRY_UPDATED` (optionally with an `event_filter`) | Verified (code) | High | [59] |
| `dr.EVENT_DEVICE_REGISTRY_UPDATED`: `{action:"create", device_id}`, `{action:"remove", device_id, device}`, `{action:"update", device_id, changes}`. A **device area change does not produce entity registry events** for entities that inherit the area. Listen to both registries | Verified (code) | High (payload), Medium (inference about entity events) | [30][29] |
| `ar.EVENT_AREA_REGISTRY_UPDATED`: `{action: create|remove|update|reorder, area_id}` | Verified (code) | High | [31] |
| `er.async_entries_for_area(registry, area_id)` returns entities whose **own** `area_id` matches. `er.async_get_effective_area_id(hass, entry)` returns the entity's area, or else its device's effective area (child devices inherit from their parent). `dr.async_entries_for_area` includes child devices that inherit | Verified (code) | High | [29][30] (both present in 2026.11.2) |
| An entity registry `create` event fires when the registry entry is created. The entity's **state** may not exist yet (for example HomeKit still connecting) | Verified (code), timing Medium | Medium | [29] |

**Pattern for "climate entities in area X"** (design guidance):

1. Take entities where `entry.domain == "climate"`, `disabled_by is None`, and `er.async_get_effective_area_id(hass, entry) == X`.
2. Exclude `heating`'s own entities (`entry.platform == "heating"`), so the integration never adopts its own room climate entities.
3. Re-evaluate on entity-registry `create`/`update` (with `area_id` or `device_id` in `changes`) and on device-registry `update` events with `area_id` in `changes`.
4. Debounce the evaluation, because registry events arrive in bursts at startup.

### 7.9 Repairs

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `ir.async_create_issue(hass, domain, issue_id, *, breaks_in_ha_version=None, config_entry_id=None, config_subentry_id=None, data=None, is_fixable, is_persistent=False, issue_domain=None, learn_more_url=None, severity, translation_key, translation_placeholders=None)`. Creating the same `issue_id` again replaces the issue. `data` values are limited to `str | int | float | None` | Verified (code) | High | [38] |
| `IssueSeverity`: `CRITICAL`, `ERROR`, `WARNING` | Verified (code) | High | [38] |
| `ir.async_delete_issue(hass, domain, issue_id, *, defer_to_refresh=False)`. Deleting a missing issue is not an error. There is also a newer "refresh" helper that deletes issues not re-created during a refresh scope | Verified (code) | High | [38] |
| Fixable issues: the integration provides `repairs.py` with `async_create_fix_flow(hass, issue_id, data) -> RepairsFlow`. Without the platform, HA uses `ConfirmRepairFlow` (a confirm step that resolves the issue). The flow's `data` is the issue's `data` | Verified (code) | High | [39] |
| Issue text comes from `translations/<lang>.json` under `issues.<translation_key>` (title, description, fix-flow steps) | Verified (docs pattern) | Medium | Translation requirement [68]. Exact key layout not re-read |
| `is_persistent=True` keeps the issue across restarts. Non-persistent issues must be re-created on each start | Verified (code, field) | Medium | [38] |

**Recommendation:** for the "new thermostat in Bedroom" prompt, use issue ID `new_climate_<entity_id>`, `is_fixable=True`, `severity=WARNING`, `config_entry_id=entry.entry_id`, and `data={"entity_id": ..., "area_id": ..., "room_id": ...}`. The fix flow offers "Add to room" or "Ignore". Delete the issue when the app handles it.

### 7.10 Webhooks

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `webhook.async_register(hass, domain, name, webhook_id, handler, *, local_only=False, allowed_methods=None)`. `local_only` must be a real `bool` (passing `None` now raises `TypeError`). The default `allowed_methods` are POST and PUT; supported methods are GET, HEAD, POST, PUT. Registering an existing ID raises `ValueError` | Verified (code) | High | [40] |
| Handler type: `async (hass, webhook_id, request: aiohttp.web.Request) -> Response | None` (`None` gives 200). The raw request is available: `request.headers` and `await request.read()` / `.text()` / `.json()`, which is enough for HMAC over the raw body plus timestamp headers | Verified (code) | High | [40] |
| `webhook.async_unregister(hass, webhook_id)`, `webhook.async_generate_id()` (= `secrets.token_hex(32)`, 64 hex characters), `async_generate_path(id)` = `/api/webhook/<id>`, `async_generate_url(hass, id, ...)` | Verified (code) | High | [40] |
| `WebhookView` is `requires_auth=False`, `cors_allowed=True`, `url="/api/webhook/{webhook_id}"`. **There is no authentication. The ID is the secret** | Verified (code) | High | [40] |
| Unknown webhook IDs return **200** ("to not give away if a hook exists"). A disallowed method returns 405 (HEAD returns 200). `local_only` with a remote caller logs a warning and returns 200 | Verified (code) | High | [40] |
| **Every exception raised in the handler is caught and turned into HTTP 200.** That includes `aiohttp.web.HTTPUnauthorized`, which is an `Exception`. So a failing HMAC check that *raises* never reaches the `ban_middleware`, which bans only on `HTTPUnauthorized` escaping a handler or via `log_invalid_auth`. **Webhooks therefore never contribute to `ip_ban`, and HA applies no rate limiting to webhooks** | Verified (code) | High | [40][41] |
| A webhook can also be invoked over the authenticated WebSocket API (`webhook/handle` with body, headers, query; mock source `webhook/ws`), and Nabu Casa cloudhooks deliver through `MockRequest` objects that carry headers | Verified (code) | High | [40] |
| Cloudhooks: `cloud.async_create_cloudhook(hass, webhook_id) -> url`, `async_get_or_create_cloudhook`, `async_delete_cloudhook`, `async_active_subscription(hass)`, `async_listen_cloudhook_change`. All are optional (need `after_dependencies: ["cloud"]`) | Verified (code) | High | [42] |
| `webhook/list` (admin-only WebSocket command) lists registered webhooks with their domain and name, so admins can see the webhook IDs | Verified (code) | High | [40] |

**Recommendations:**

- Register one webhook per paired device (ID from `async_generate_id()`) in `async_setup_entry` and unregister on unload/revoke.
- Verify HMAC with constant-time comparison. On failure, **return** a 401/403 `Response` (or a silent 200). Do not raise: raising also yields 200, but logs a stack trace.
- Implement per-device rate limiting and replay protection (timestamp window plus nonce or sequence) in the integration (owned by [07-auth-and-networking.md](../07-auth-and-networking.md)).
- Note for the threat model: admins can read webhook IDs via `webhook/list`. The HMAC secret must be stored separately (Store, `private` file not required but consider it) and never exposed through WebSocket commands after pairing.

### 7.11 Context handling and "changed by us vs externally"

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `Context(user_id=None, parent_id=None, id=None)`. `id` defaults to a new **ULID**. Equality compares `id`. `as_dict()` gives `id`, `parent_id`, `user_id` | Verified (code) | High | [43] |
| `hass.services.async_call(domain, service, service_data=None, blocking=False, context=None, target=None, return_response=False)`. With no context, a fresh `Context()` is used. There is no built-in timeout for `blocking=True` | Verified (code) | High | [43] |
| For entity services, the service helper calls `entity.async_set_context(context)` on each target entity. The entity keeps that context for **5 s** (`CONTEXT_RECENT_TIME_SECONDS = 5`). Any `async_write_ha_state()` in that window is stamped with it. After that a new context is generated | Verified (code) | High | [27] (`helpers/service.py` lines calling `async_set_context`) |
| State change events (`EVENT_STATE_CHANGED`) expose `event.context` and `new_state.context` (`id`, `parent_id`, `user_id`) | Verified (code) | High | [43] |
| **`generic_thermostat` (core) pattern:** creates `Context(parent_id=<current context id>)` for each switch call, remembers `_last_context_id`, and in its state listener treats `new_state.context.id != _last_context_id` as an **external/manual** change. A code comment acknowledges the blind spot of manual changes inside the context window | Verified (code) | High | [44] |
| **`adaptive_lighting` (custom component, secondary evidence):** encodes a marker in the context id (`<10-char ULID time>:al:<hash>:<which>:<index>`, padded to 26 characters) and checks `":al:"` in `context.id` (`is_our_context`) | Verified (code, third-party) | Medium | [45] |
| The recorder stores context ids as binary ULIDs (`ulid_to_bytes_or_none`). Non-ULID ids (like adaptive_lighting's) may not be persisted faithfully for logbook and history | Verified (code) / effect Unverified | Medium | `db_schema.py` [54] |
| HomeKit Controller climate: `async_set_temperature` awaits `async_put_characteristics`. On a successful HAP write, `aiohomekit` immediately pushes the written values to listeners (`_callback_listeners`), so HA writes the new state **synchronously, inside the service call, with our context**. Later HAP events with the same value change no state | Verified (code) | Medium (multi-library code read; not tested) | [63][64]. Consistent with [homekit-tado.md](homekit-tado.md) |

**Recommendations (feeds [09-control-logic.md](../09-control-logic.md) §external-change detection):**

- Create standard ULID contexts and keep a short-lived set of the context IDs the integration created per zone, as `generic_thermostat` does. Do not encode markers in IDs.
- For user actions from the app, create `Context(user_id=<app user>, parent_id=connection.context(msg).id)`. The logbook then attributes the action to the user, and the integration still recognises the ID as its own.
- With `blocking=True` on HomeKit Controller, the echo state change arrives (with our context) before `async_call` returns.
- Device-originated changes come with a context whose ID is not in our set **unless** they land within 5 s of our call. In that case they inherit our context. Hence the echo window and value comparison are still required alongside context IDs. This is consistent with [DC-9](../design-constraints.md#dc-9), which already combines all three.

### 7.12 Recorder, history and statistics access

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| Recorder instance: `homeassistant.helpers.recorder.get_instance(hass)` (re-exported from `components.recorder`). DB work must run on `instance.async_add_executor_job(fn, *args)` (the recorder's own DB executor) | Verified (code) | High | [54] |
| `recorder.history.get_significant_states(hass, start_time, end_time=None, entity_ids=None, filters=None, include_start_time_state=True, significant_changes_only=True, minimal_response=False, no_attributes=False, compressed_state_format=False)` | Verified (code) | High | [47] |
| `recorder.history.state_changes_during_period(hass, start_time, end_time=None, entity_id=None (required), no_attributes=False, descending=False, limit=None, include_start_time_state=True)` and `get_last_state_changes(hass, number_of_states, entity_id)` | Verified (code) | High | [47] |
| `recorder.statistics.statistics_during_period(hass, start_time, end_time, statistic_ids, period ∈ {5minute, hour, day, week, month, year}, units, types ⊆ {change, last_reset, max, mean, min, state, sum})` | Verified (code) | High | [48] |
| Default `purge_keep_days` = **10**, `purge_interval` = 1 day | Verified (code) | High | [46] |
| Purge removes states/events, **short-term (5-minute) statistics** and statistics runs. **Hourly long-term statistics are never purged** | Verified (code) | High | `purge.py` [49] |
| **Climate entities do not get long-term statistics.** The `climate` component has no `recorder.py` platform. LTS are compiled by `sensor/recorder.py::compile_statistics` for sensors with a `state_class` (`measurement`, `measurement_angle`, `total`, `total_increasing`) | Verified (code) | High | Climate directory listing and `entity.py` [52]; sensor recorder [53] |
| Climate history: state rows are recorded. The capability attributes (`hvac_modes`, `fan_modes`, `swing_modes`, `min/max_temp`, `min/max_humidity`, ...) are excluded from recording. `current_temperature`, `temperature` (target), `hvac_action` and so on are recorded and count as significant changes | Verified (code) | High | `_entity_component_unrecorded_attributes`, `significant_change.py` [52] |
| WebSocket commands the web UI can call directly: `history/history_during_period` (`start_time`, `end_time?`, `entity_ids`, `include_start_time_state`, `significant_changes_only`, `minimal_response`, `no_attributes`), `history/stream`, `recorder/statistics_during_period` (`statistic_ids`, `period`, `units?`, `types?`), `recorder/statistic_during_period`, `recorder/list_statistic_ids`. History results are filtered by the user's entity **read** permission. The statistics read commands are not admin-only. `clear/import/adjust/update` statistics commands are admin-only | Verified (code) | High | [50][51] |

**Implications:**

- History charts can be built client-side from `history/history_during_period`. Raw climate history is only kept for 10 days by default (configurable `purge_keep_days`).
- For longer charts, expose integration-owned **`sensor` entities with `state_class: measurement`** per room: current temperature (`device_class: temperature`), effective target/setpoint, and a heating-demand sensor (for example 0/100 % or a 0/1 "heating active" value whose hourly *mean* is the duty cycle). These get 5-minute statistics (kept for `purge_keep_days`) and hourly statistics (kept indefinitely), queryable with `recorder/statistics_during_period`. The cost is a few extra entities per room. [DC-1](../design-constraints.md#dc-1) already allows exposing entities.
- **Preheat learning** should not depend on more than 10 days of raw history. Learn incrementally from live state changes (warm-up episodes) and persist the learned per-room coefficients in the Store. Optionally bootstrap from `state_changes_during_period` at first start. Hourly LTS means are too coarse for heating-rate estimation (Medium confidence, engineering judgement).
- Declare `recorder` and `history` as `after_dependencies` and check `"recorder" in hass.config.components` before querying. Recorder can be disabled (design guidance).

### 7.13 Users and permissions

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| The WebSocket connection carries `connection.user` (`User`). `user.is_admin` = owner, or active and in group `system-admin`. Other built-in groups are `system-users` and `system-read-only` | Verified (code) | High | [55] |
| System policies: `ADMIN_POLICY = USER_POLICY = {entities: True}` (full entity access). `READ_ONLY_POLICY` = read on all entities. **There is no per-entity permission UI. Normal users can control every entity** | Verified (code) | High (policies), Medium ("no UI") | `system_policies.py` [55] |
| Custom WebSocket commands get **no automatic entity permission checks**. They can call `connection.user.permissions.check_entity(entity_id, POLICY_CONTROL)` to respect read-only users. Service calls made with a context that has a `user_id` are permission-checked by HA's entity service helper | Verified (code) / Medium | Medium | `filter_entity_ids_by_permission` usage in [50]. Service helper not fully re-read |

**Recommendation:** three tiers. Admin (restructure), user (control), and read-only group (view only; deny control commands by checking `POLICY_CONTROL` or `user.permissions` against the room's climate entity).

### 7.14 Per-phone presence entities

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `person` accepts any `device_tracker.*` entity in `device_trackers` (UI/storage and YAML schema use `cv.entities_domain("device_tracker")`). An integration-provided `TrackerEntity` can be assigned to a person in the person UI. A `binary_sensor` cannot | Verified (code) | High | [58] |
| Base classes: `TrackerEntity` (position based: `latitude`/`longitude`/`location_accuracy` or **`in_zones`**), `ScannerEntity` / new `BaseScannerEntity` (connection based). `_attr_source_type` is a `SourceType` (`gps`, `router`, `bluetooth`, `bluetooth_le`). `BaseTrackerEntity` defaults `entity_category=DIAGNOSTIC` | Verified (code) | High | [56] |
| **`in_zones`** (list of zone entity IDs). When set, including `[]`, it takes precedence over coordinates. State becomes `home` if the smallest active non-passive zone is `zone.home`, `not_home` if there is none, or the zone name otherwise. It is exposed as state attribute `in_zones`. A new `tracking_type` capability attribute exists (`position`/`connection`; do not override) | Verified (code + blog) | High | [56][57] |
| `location_name` and `battery_level` on trackers are **deprecated (2026.7) and stop working in 2027.7**. Importing `TrackerEntity`, `ScannerEntity` and so on from `homeassistant.components.device_tracker.config_entry` is deprecated with removal in **2027.6**. Import from `homeassistant.components.device_tracker` instead | Verified (code + blog) | High | [56][57] |
| `ScannerEntity` entities are disabled by default as of 2026.11 (a related post per the blog summary) | Verified (secondary, blog summary) | Medium | [57] |

**Recommendation:**

- One `TrackerEntity` per paired phone, `source_type=GPS`, `has_entity_name=True`, attached to a per-phone service device (identifier `(heating, <device_uuid>)`). Override `entity_category` to `None` if it should appear on default dashboards.
- Report `in_zones=["zone.home"]` when the home ring is entered and `[]` after a confirmed exit.
- The "approaching" ring is integration-internal state, optionally exposed as a separate `binary_sensor`, or as a zone ID if the user creates a matching HA zone. Do not use `location_name`.
- The user links the tracker to their `person` in Settings → People.

### 7.15 Scheduling primitives, time zones, DST, startup hooks

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `async_track_point_in_time(hass, action, point_in_time) -> cancel`: fires once at/after an aware datetime; the action gets local time. `async_track_point_in_utc_time` gets UTC. `async_call_at(hass, action, loop_time)` | Verified (code) | High | [59] |
| `async_call_later(hass, delay: float | timedelta, action) -> cancel` | Verified (code) | High | [59] |
| `async_track_time_interval(hass, action, interval, *, name=None, cancel_on_shutdown=None) -> cancel` (the action gets UTC) | Verified (code) | High | [59] |
| `async_track_time_change(...)` and `dt_util.find_next_time_expression_time` explicitly handle DST: non-existent spring-forward times are skipped, ambiguous fall-back times are handled with `fold` | Verified (code) | High | [61] |
| `dt_util`: `now()`, `utcnow()`, `as_local`, `as_utc`, `start_of_local_day`, `get_default_time_zone()` (the HA-configured `zoneinfo` zone), `parse_datetime` | Verified (code) | High | [61] |
| Startup: `async_at_start(hass, cb)` runs on `EVENT_HOMEASSISTANT_START`, or immediately if already running. `async_at_started(hass, cb)` runs on `EVENT_HOMEASSISTANT_STARTED` (`hass.state is CoreState.running`), or immediately. Both return an unsubscribe | Verified (code) | High | [60] |
| Bootstrap has stage timeouts (stage 1 = 120 s, stage 2 = 300 s, wrap-up = 300 s). Slow integrations keep setting up in the background, so **`EVENT_HOMEASSISTANT_STARTED` does not guarantee that HomeKit Controller climate entities are available** | Verified (code) / inference | Medium | [62] |

**Recommendations:**

- Compute schedule block boundaries as **local wall-clock times** in `dt_util.get_default_time_zone()`, convert to aware datetimes and schedule them with `async_track_point_in_time`. On a spring-forward gap, move a non-existent boundary to the first valid instant. On fall-back, fire once (use `fold=0`). Re-plan the next boundary after each fire rather than using fixed intervals.
- Run the lease renewal (about 90 min) with `async_track_time_interval`.
- For post-outage reconciliation (ADR-017), start in `async_at_started`, then per room wait until the climate entity's state is not `unavailable`/`unknown` (`async_track_state_change_event`), with a timeout. Compare before writing.
- Also watch for `unavailable → available` transitions at runtime (HomeKit reconnects) and run the same compare-before-write logic. Mind the transient bogus values after reconnect noted in [homekit-tado.md](homekit-tado.md).

### 7.16 Service calls from the integration

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| `await hass.services.async_call("climate", "set_temperature", {"entity_id": ..., "temperature": ...}, blocking=True, context=ctx)` | Verified (code) | High | [43] |
| `blocking=True` waits until the service handler finishes. For HomeKit Controller that means until the HAP PUT to the bridge returns and the optimistic state write is done. It does **not** mean the valve has physically reached anything | Verified (code) | Medium | [63][64] |
| No built-in timeout. Wrap calls in an `asyncio.timeout(...)` so an unreachable bridge cannot stall schedule processing | Verified (code: absence of timeout) | Medium | [43] |
| HAP write failures raise from `aiohomekit` (`AccessoryDisconnectedError` and similar) into the service call, so they surface as exceptions to a blocking caller | Unverified (exception types not re-read) | Low | [64] partial |

## Item 11 – HACS / HA Marketplace requirements

> **Context change (2026.11):** HACS is built into HA as **Settings → Marketplace**. Existing HACS installs are migrated on startup, custom repositories carry over, and "the HACS installer stops at 2026.11" (no separate HACS on 2026.11+). The Marketplace "uses the same catalog and `hacs.json` file" and is "community code … not tested, audited or supported by the Home Assistant project" [37][67]. Third-party news reports the same (secondary) [88]. Publisher docs moved from hacs.xyz to `contributors.home-assistant.io/marketplace/` [66][67].

| Topic | Requirement (2026.11) | Status | Confidence | Evidence |
|---|---|---|---|---|
| Repository | Public GitHub repo, **one integration per repo** in `custom_components/<domain>/` (the Marketplace installs the first folder under `custom_components/`; everything the integration needs must be in it). `hacs.json` and `README.md` at the repo root. Repo needs a description and topics, and issues enabled (catalog) | Verified | High | [65][66][68][72][73] |
| `hacs.json` keys | `name` (required by HACS/catalog), `content_in_root`, `filename`, `zip_release` (integrations only; asset named by `filename`), `persistent_directory` (integrations only; survives updates), `homeassistant` (minimum HA version; `b0` suffix admits betas; only checked for repos with releases), `hide_default_branch`, `hacs` (read but not compared by the Marketplace), `country` (not used by the Marketplace). Wrong-type values are dropped with a warning. Unknown keys are ignored | Verified | High | [70][66] |
| `render_readme` | Not listed in the current hacs.json reference or HACS publish docs. Treat as obsolete or ignored | Unverified | Medium | Absent from [66][70] |
| Missing `hacs.json` | The Marketplace refuses to install or update | Verified | High | [71] |
| `manifest.json` (HA requirements for custom integrations) | Required: `domain` (must match the folder), `name`, `codeowners`, `documentation` (https), **`version`** (AwesomeVersion; required for custom integrations; the Marketplace refuses installs without it), `iot_class` (if it connects to something). For custom integrations: `issue_tracker` (required by HACS). Optional: `integration_type` (`device`, `hub`, `service`, `helper`, `entity`, `hardware`, `system`, `virtual`; **defaults to `hub`** if missing), `config_flow`, `single_config_entry`, `dependencies`, `after_dependencies`, `requirements` (only packages HA does not already ship), `loggers`, `categories` (1–3; the HACS action warns if missing and fails on unknown), `import_executor`. Keys must be sorted (`domain`, `name`, then alphabetical) | Verified | High | [74][68][72] |
| Version policy | `version` in the manifest should equal the release tag | Verified | High | [68][69] |
| Releases | Version = tag of the **latest published GitHub release** ("a tag alone is not enough"). Without releases, the default branch HEAD is installed and a commit hash is shown. Pre-releases are only offered when the user enables "Pre-release" for the repo. Users can pick older releases. The release body becomes the update entity's release notes. Catalog data refreshes every about 4 h and the Marketplace reads it every about 6 h. Link-added repos are checked via the GitHub API every 48 h and need a GitHub connection | Verified | High | [69] |
| Releases shown | Classic HACS showed "the 5 latest releases plus the default branch". Not stated for the Marketplace | Verified (HACS) / Unverified (Marketplace) | Medium | [65][69] |
| Install and update behaviour | First install of a config-flow integration loads **without restart**. Updates and removals of a loaded integration need a restart (the Marketplace raises a Repair with a restart button). Each installed project gets an **update entity** | Verified | High | [68][37] |
| Size limits | Refused if "a download, or a ZIP file unpacked, of more than 100 MiB, or more than 50,000 files". Template files are capped at 5 MiB (n/a) | Verified | High | [71] |
| Shipping frontend assets | No special mechanism. Anything inside `custom_components/heating/` is installed and replaced on update (for example `custom_components/heating/www/`). The integration serves it with `async_register_static_paths` (7.5). Budget: well under 100 MiB | Verified (layout/limits) / design | High | [68][71][16] |
| Validation CI | `hacs/action@main` with `category: "integration"` checks: archived, brands, description, hacsjson, images (README has images), information, integration_categories, issues, topics. **hassfest** via `home-assistant/actions/hassfest@master`. Both must pass (no ignored checks) for catalog inclusion | Verified | High | [71][68] |
| Brand images | Since **HA 2026.3** custom integrations ship images in `custom_components/<domain>/brand/` (`icon.png`, `dark_icon.png`, `logo.png`, `dark_logo.png`, plus `@2x` variants). Local images take precedence over the brands CDN. They are served via the authenticated `/api/brands/integration/{domain}/{image}`. The brands repo's `custom_integrations/` folder is now **legacy**. The HACS action's `brands` check accepts a `brand/icon.png`. Icon size: 256×256 (512×512 @2x), square. The brands site picks up images from the latest release for pre-install display | Verified | High | [75][76][68][71] |
| Translations | Ship `translations/en.json` (no `strings.json` compile for custom integrations) | Verified | High | [68] |
| Domain rules | Must not match a core integration (the catalog rejects core overrides; link installs need user confirmation). Two repos cannot install the same domain | Verified | High | [68][71] |
| Default catalog vs custom repo | Catalog = PR to `hacs/default` (owner or major contributor; template fully completed; HACS action + hassfest passing; a full release). Review "takes months". Without the catalog, users add the repo by link ("Add from link"), which **requires a GitHub device-sign-in connection** | Verified | High | [73][37] |
| Deprecation policy | Changes to core APIs used by custom integrations are deprecated for 12 months and announced on the dev blog. Test against betas | Verified | High | [68] |

**My Home Assistant link (repository in HACS/Marketplace)** — verified from the `my.home-assistant.io` redirect definitions [77][78]:

| Link | Status | Notes |
|---|---|---|
| `https://my.home-assistant.io/redirect/hacs_repository/?owner=<owner>&repository=<repo>&category=integration` | Verified, works on all versions | Since PR #833 (merged 2026-10-29) it is a **legacy key** of `marketplace_repository`. The instance receives `_my_redirect/hacs_repository?...`, which HACS (pre-2026.11) and the Marketplace (2026.11+) both handle. The `hacs_repository` badge now renders the Marketplace badge |
| `https://my.home-assistant.io/redirect/marketplace_repository/?owner=<owner>&repository=<repo>&category=integration` | Verified, introduced 2026.11, works on all versions | Params `owner`, `repository`, `category?`. Recommended going forward |
| Badge image | Verified (pattern) / Medium | `https://my.home-assistant.io/badges/<redirect>.svg` (the Marketplace guide gives `badges/config_flow_start.svg`) |
| `https://my.home-assistant.io/redirect/config_flow_start/?domain=heating` | Verified | The Marketplace guide recommends this "add integration" badge for after install |

**Recommended README badges:** "Open in Marketplace" (`marketplace_repository`, owner/repo, `category=integration`) plus "Add integration" (`config_flow_start`, `domain=heating`).

## Other constraints

### Same-origin PWA at `/heating` ([DC-3](../design-constraints.md#dc-3), [DC-7](../design-constraints.md#dc-7))

| Claim | Status | Confidence | Evidence |
|---|---|---|---|
| HA's frontend registers its service worker from `/sw-modern.js` (or `/sw-legacy.js`) with the default scope, i.e. **`/`**, so it controls every same-origin URL once a browser has loaded the HA UI | Verified (code) | High | `register-service-worker.ts` (`navigator.serviceWorker.register('/sw-${__BUILD__}.js')`) [80]; static paths [22] |
| HA's service worker routes: `/api/*` and `/auth/*` NetworkOnly. `/static`, `/frontend_latest`, `/frontend_es5` CacheFirst. **All navigations NetworkFirst** with a navigation cache, and on 5xx/404/timeout it falls back to the cached page or **the HA root shell** (`/api`, `/static`, `/auth`, `/frontend_*` and `/local` excluded). **Every other same-origin request StaleWhileRevalidate in `file-cache` for 24 h** | Verified (code) | High | [79][81] |
| Consequence: without its own service worker, `/heating/*` assets can be served stale for up to a day. During an HA restart (404/5xx), a navigation to `/heating` may show the **HA frontend shell** instead of the app | Verified (code) / inference | High | [79][81] |
| The browser uses the registration with the **most specific scope**. A worker at `/heating/sw.js` defaults to scope `/heating/` and then controls the app's pages instead of HA's worker. A broader scope would need a `Service-Worker-Allowed` header | Verified | High | MDN [83] |
| HA's frontend stores tokens in `localStorage["hassTokens"]` (same origin, so it is readable and writable by `/heating`). It only writes when "keep me logged in"/`storeToken=true` was chosen or `hassUrl` differs from the origin | Verified (code) | High | `token_storage.ts` [82] |

**Guidance:**

- The PWA registers `/heating/sw.js` with scope `/heating/` (served with `cache_headers=False`), with a versioned cache name ([DC-7](../design-constraints.md#dc-7)).
- Use a distinct localStorage key (for example `heatingTokens`). Never overwrite `hassTokens`. Tokens are bound to the OAuth `client_id`; detailed in the A-8 research ([auth.md](auth.md)).
- Use a manifest `scope` and `start_url` under `/heating/`.

### Manifest dependencies (recommended, design guidance based on the APIs above)

| Key | Value | Why |
|---|---|---|
| `dependencies` | `http`, `frontend`, `websocket_api`, `webhook` | Static paths/views, panels, WebSocket commands, per-device webhooks. Add `panel_custom` only if the custom-panel variant is used (the iframe panel needs only `frontend`) [22][23][40] |
| `after_dependencies` | `recorder`, `history`, `cloud`, `person` | Optional: history and statistics, optional cloudhooks, person linking. Check `hass.config.components` before use |
| `config_flow` | `true` | [DC-1](../design-constraints.md#dc-1) |
| `single_config_entry` | `true` | One household instance [7] |
| `integration_type` | `service` (judgement; `hub` is the default) | It is not a device or helper. Affects only UI grouping [74] |
| `iot_class` | `calculated` (judgement) | Acts on other HA entities. Webhook input is push, but the integration does not talk to a device itself [74] |
| `requirements` | `[]` if possible | Avoid extra pip packages (HMAC via the stdlib) |
| `CONFIG_SCHEMA` | `cv.config_entry_only_config_schema(DOMAIN)` in `__init__.py` | hassfest flags integrations that define `async_setup` without a config schema [84]. `async_setup` is needed to register WebSocket commands, views and static paths once |

### Other notable 2026 platform changes relevant to the design

- **Probatio** replaces voluptuous (2026.9). Aliasing keeps old imports working, and no removal date is announced [15].
- **Device registry**: one config entry per device (2026.8), child devices (2026.9), deprecations ending 2027.8 / 2027.10 [33][34][35].
- **Naming** (2026.8/2026.11): area-based new entity IDs, device + entity naming, `friendly_name` heading for deprecation. Avoid hard-coding entity IDs in the app; resolve by registry `unique_id` [36][37].
- **Config entry listener + reload**: error from **2026.12** [6].

## Conflicts with the design constraints (evidence + recommendation)

| ID | Constraint | Finding | Evidence | Recommendation |
|---|---|---|---|---|
| C1 | [DC-1](../design-constraints.md#dc-1) "single custom integration installed through **HACS**"; README "My Home Assistant" badge "that opens **HACS** directly to the repository" | From **HA 2026.11** HACS is built into core as the **Marketplace**. The standalone HACS installer stops at 2026.11. The catalog, `hacs.json`, `hacs/action`, repo layout and custom repositories carry over. The `hacs_repository` My link still works (now a legacy alias of `marketplace_repository`) | [37][67][77][78] | **Keep the decision** (the intent, a community-store custom integration rather than an add-on, is unaffected). Docs should say "HACS / HA Marketplace (built in since 2026.11)". Use the `marketplace_repository` badge (works on all versions) plus a `config_flow_start` badge. Set `hacs.json` `homeassistant` to the minimum tested version (suggest ≥ 2026.11.0 if 2026.x APIs such as `in_zones`, `async_get_effective_area_id` or local `brand/` are used). Note that link-added repos need a GitHub sign-in in the Marketplace. → `OQ-TBD: Minimum supported HA version` |
| C2 | [DC-3](../design-constraints.md#dc-3) "register an HA sidebar panel that **links** to the same app" | HA has no link-only panel type. The options are an `iframe` built-in panel (frames `/heating/`) or `panel_custom`. A panel registered at url_path `heating` would make HA's `IndexView` serve the HA frontend for unmatched `/heating/...` paths | [22][23][24] | Not a real conflict. Implement "link" as an iframe panel at a **different** url_path (for example `heating-panel`) pointing to `/heating/`. Document the iframe login caveat (no top navigation; IdP may block framing), or use a `panel_custom` wrapper that reuses `hass.connection`. → `OQ-TBD: Panel variant (iframe vs panel_custom wrapper)` |
| C3 | [DC-3](../design-constraints.md#dc-3)/[DC-7](../design-constraints.md#dc-7) standalone PWA at `/heating` with a versioned service-worker cache | HA's own service worker (scope `/`) intercepts same-origin requests including `/heating/*` (24 h StaleWhileRevalidate; HA-shell fallback on 404/5xx) | [79][80][81][83] | Consistent with the decision, but it makes the PWA's own `/heating/`-scoped service worker **mandatory**, not optional. Record this in 05-web-ui |
| C4 | [DC-1](../design-constraints.md#dc-1) "single Store file … uninstalling is clean" | The Store file is not deleted on entry removal unless the integration calls `Store.async_remove()` in `async_remove_entry`. A HACS/Marketplace uninstall without first deleting the entry leaves it orphaned. Registry entries and linked issues are cleaned up by core | [1][3] | Keep the decision. Require `async_remove_entry` → `Store.async_remove()`. Document "delete the integration entry before uninstalling" |
| C5 | [DC-4](../design-constraints.md#dc-4) "history charts (temperature, setpoint, heating periods from HA recorder/statistics)" | Climate entities have **no long-term statistics**. Raw history is kept 10 days by default | [46][49][52][53] | Keep the decision. Add integration-owned `sensor` entities (`state_class: measurement`) for temperature, target and heating demand so LTS exist for long-range charts. Use `history/history_during_period` for short ranges. → `OQ-TBD: Which per-room statistics sensors to expose` |
| C6 | [DC-4](../design-constraints.md#dc-4) "preheat learned from HA history" | 10-day default retention, and hourly LTS are too coarse for heating-rate learning | [46][49] | Keep the decision, but implement learning as online/incremental with parameters persisted in the Store. Use history only to bootstrap |

No finding requires changing a design constraint.

## Remaining unknowns

1. The exact HA release that introduced `OptionsFlowWithReload` (around 2025.8–2025.10; only changelog adoption seen) [85].
2. Whether the Marketplace reads `hacs.json` from inside a `zip_release` asset or only from the repo root. A forum report (secondary) says the ZIP must contain it. The docs only require it at the root [71]. Recommendation: do not use `zip_release`, and ship the folder as-is.
3. How many releases the Marketplace lists for selection. Classic HACS showed 5 plus the default branch [65][69].
4. Behaviour of `config_panel_domain` in the current frontend (not checked).
5. Whether `render_readme` still has any effect (absent from current references).
6. The exact exception types raised by `aiohomekit` on write failure through `climate.set_temperature`, and their WebSocket error mapping.
7. Whether non-ULID context ids are stored as NULL by the recorder (`ulid_to_bytes_or_none` implementation not read). Irrelevant if `<project>` uses standard ULIDs.
8. Whether lovelace dashboard URL rules (which require a hyphen in dashboard paths, per memory) could ever collide with `/heating`. Not verified; low risk.
9. The exact repairs translation key layout for fix flows in custom integrations (not re-read this session).

## Sources

All accessed 2026-11-21. "core@dev" = `https://github.com/home-assistant/core/blob/dev/...` (read via raw.githubusercontent.com). Key files were also checked at tag `2026.11.2`.

1. core@dev `homeassistant/helpers/storage.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py
2. core@dev `homeassistant/components/backup/const.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/backup/const.py
3. core@dev `homeassistant/config_entries.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py
4. HA contributor docs, Options flow – https://contributors.home-assistant.io/core/integrations/options-flow/ (redirected from developers.home-assistant.io/docs/core/integration/options_flow)
5. Dev blog 2024-11-12 "Options flow" changes – https://contributors.home-assistant.io/blog/2024/11/12/options-flow
6. Dev blog 2026-05-07 "Config entry listener together with reloading methods" – https://contributors.home-assistant.io/blog/2026/05/07/config-entry-listener-together-with-reloading-methods
7. Dev blog 2024-02-26 "Single instance only manifest option" – https://developers.home-assistant.io/blog/2024/02/26/single-instance-only-manifest-option
8. Dev blog 2024-04-30 "Store runtime data inside the config entry" – https://developers.home-assistant.io/blog/2024/04/30/store-runtime-data-inside-config-entry
9. Dev blog 2023-12-18 "Config entry minor version" – https://developers.home-assistant.io/blog/2023/12/18/config-entry-minor-version/
10. core@dev `components/websocket_api/decorators.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/decorators.py
11. core@dev `components/websocket_api/connection.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/connection.py
12. core@dev `components/websocket_api/const.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/const.py
13. core@dev `components/websocket_api/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/__init__.py
14. core@dev `components/websocket_api/commands.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/commands.py
15. Dev blog 2026-09-30 "Probatio validation engine" – https://contributors.home-assistant.io/blog/2026/09/30/probatio-validation-engine
16. core@dev `components/http/server.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/server.py
17. core@dev `components/http/static.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/static.py
18. core@dev `components/http/auth.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/auth.py
19. core@dev `helpers/http.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/http.py
20. Dev blog 2024-06-18 "async_register_static_paths" – https://developers.home-assistant.io/blog/2024/06/18/async_register_static_paths
21. aiohttp `web_urldispatcher.py` (master; HA pins aiohttp 3.14.5) – https://github.com/aio-libs/aiohttp/blob/master/aiohttp/web_urldispatcher.py
22. core@dev `components/frontend/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/frontend/__init__.py
23. core@dev `components/panel_custom/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/panel_custom/__init__.py
24. frontend@dev `src/panels/iframe/ha-panel-iframe.ts` – https://github.com/home-assistant/frontend/blob/dev/src/panels/iframe/ha-panel-iframe.ts
25. frontend@dev `src/util/iframe.ts` – https://github.com/home-assistant/frontend/blob/dev/src/util/iframe.ts
26. core@dev `helpers/entity_platform.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_platform.py
27. core@dev `helpers/entity.py` (and `helpers/service.py` for `async_set_context`) – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py
28. core@dev `helpers/dispatcher.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/dispatcher.py
29. core@dev `helpers/entity_registry.py` (also tag 2026.11.2) – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py
30. core@dev `helpers/device_registry.py` (also tag 2026.11.2) – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/device_registry.py
31. core@dev `helpers/area_registry.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/area_registry.py
32. HA contributor docs, Entity registry – https://contributors.home-assistant.io/docs/entity_registry_index
33. Dev blog 2026-07-21 "Devices are restricted to a single config entry and at most one subentry" – https://contributors.home-assistant.io/blog/2026/07/21/device-registry-single-config-entry
34. Dev blog 2026-09-15 "Device entry config entries deprecation" – https://contributors.home-assistant.io/blog/2026/09/15/device-entry-config-entries-deprecation
35. Dev blog 2026-08-19 "Device registry WebSocket API changes" (search-result summary only) – https://developers.home-assistant.io/blog/2026/08/19/device-registry-websocket-api-changes
36. HA blog 2026-11-03 "Naming things in Home Assistant, shaped by your feedback" – https://www.home-assistant.io/blog/2026/11/03/naming-things-in-home-assistant/
37. HA release blog 2026.11 – https://www.home-assistant.io/blog/2026/11/04/release-202611/
38. core@dev `helpers/issue_registry.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/issue_registry.py
39. core@dev `components/repairs/issue_handler.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/repairs/issue_handler.py
40. core@dev `components/webhook/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py
41. core@dev `components/http/ban.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/ban.py
42. core@dev `components/cloud/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/cloud/__init__.py
43. core@dev `homeassistant/core.py` and `homeassistant/const.py` (version 2026.12.0.dev0) – https://github.com/home-assistant/core/blob/dev/homeassistant/core.py
44. core@dev `components/generic_thermostat/climate.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/generic_thermostat/climate.py
45. basnijholt/adaptive-lighting `custom_components/adaptive_lighting/switch.py` (secondary, third-party) – https://github.com/basnijholt/adaptive-lighting/blob/main/custom_components/adaptive_lighting/switch.py
46. core@dev `components/recorder/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py
47. core@dev `components/recorder/history/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/history/__init__.py
48. core@dev `components/recorder/statistics.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/statistics.py
49. core@dev `components/recorder/purge.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/purge.py
50. core@dev `components/history/websocket_api.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/history/websocket_api.py
51. core@dev `components/recorder/websocket_api.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/websocket_api.py
52. core@dev `components/climate/` (directory listing, `entity.py`, `significant_change.py`) – https://github.com/home-assistant/core/tree/dev/homeassistant/components/climate
53. core@dev `components/sensor/recorder.py` and `sensor/const.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py
54. core@dev `helpers/recorder.py`, `components/recorder/core.py`, `components/recorder/db_schema.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/recorder.py
55. core@dev `auth/models.py`, `auth/const.py`, `auth/permissions/system_policies.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/auth/permissions/system_policies.py
56. core@dev `components/device_tracker/entity.py`, `const.py`, `config_entry.py` (also tags 2026.6.0, 2026.9.0, 2026.11.2) – https://github.com/home-assistant/core/blob/dev/homeassistant/components/device_tracker/entity.py
57. Dev blog 2026-06-15 "Device tracker changes" – https://contributors.home-assistant.io/blog/2026/06/15/device-tracker-changes
58. core@dev `components/person/__init__.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/person/__init__.py
59. core@dev `helpers/event.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/event.py
60. core@dev `helpers/start.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/start.py
61. core@dev `util/dt.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/util/dt.py
62. core@dev `homeassistant/bootstrap.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/bootstrap.py
63. core@dev `components/homekit_controller/climate.py`, `entity.py`, `connection.py` – https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py
64. Jc2k/aiohomekit `aiohomekit/controller/ip/pairing.py` – https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py
65. HACS docs, Publish › Integration – https://hacs.xyz/docs/publish/integration/
66. HACS docs, Publish › Start (hacs.json, general requirements; notice pointing to the Marketplace docs) – https://hacs.xyz/docs/publish/start/ and https://hacs.xyz/docs/publish/
67. HA contributor docs, Marketplace overview – https://contributors.home-assistant.io/marketplace/
68. Marketplace guide, Custom integrations – https://contributors.home-assistant.io/marketplace/guides/integrations/
69. Marketplace guide, Releases and updates – https://contributors.home-assistant.io/marketplace/guides/releases/
70. Marketplace reference, hacs.json – https://contributors.home-assistant.io/marketplace/reference/hacs-json/
71. Marketplace reference, Validation checks – https://contributors.home-assistant.io/marketplace/reference/validation/
72. Marketplace reference, Repository structure – https://contributors.home-assistant.io/marketplace/reference/repository-structure/
73. Marketplace guide, Get into the catalog – https://contributors.home-assistant.io/marketplace/guides/catalog/
74. HA contributor docs, Integration manifest – https://contributors.home-assistant.io/docs/creating_integration_manifest
75. Dev blog 2026-02-24 "Custom integrations can now ship their own brand images" (brands proxy API) – https://contributors.home-assistant.io/blog/2026/02/24/brands-proxy-api
76. home-assistant/brands README – https://github.com/home-assistant/brands/blob/master/README.md
77. home-assistant/my.home-assistant.io `redirect.json` and `legacy.json` – https://github.com/home-assistant/my.home-assistant.io/blob/main/redirect.json
78. home-assistant/my.home-assistant.io PR #833 "Move hacs_repository to a legacy key of marketplace_repository" (merged 2026-10-29) – https://github.com/home-assistant/my.home-assistant.io/pull/833
79. frontend@dev `src/entrypoints/service-worker.ts` – https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts
80. frontend@dev `src/util/register-service-worker.ts` – https://github.com/home-assistant/frontend/blob/dev/src/util/register-service-worker.ts
81. frontend@dev `src/util/service-worker-navigation.ts` – https://github.com/home-assistant/frontend/blob/dev/src/util/service-worker-navigation.ts
82. frontend@dev `src/common/auth/token_storage.ts` – https://github.com/home-assistant/frontend/blob/dev/src/common/auth/token_storage.ts
83. MDN, `ServiceWorkerContainer.register()` (scope rules, most specific scope) – https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register
84. core@dev `script/hassfest/config_schema.py` – https://github.com/home-assistant/core/blob/dev/script/hassfest/config_schema.py
85. HA changelog 2025.10 (OptionsFlowWithReload adoption; search-level) – https://www.home-assistant.io/changelogs/core-2025.10/
86. Dev blog 2025-08-01 "suggested_area removed from DeviceEntry" (title seen in search only, not read) – https://developers.home-assistant.io/blog/2025/08/01/suggested-area-removed-from-deviceentry
87. GitHub API, home-assistant/core latest release (2026.11.2, 2026-11-16) – https://github.com/home-assistant/core/releases/tag/2026.11.2
88. Secondary: matteralpha.com "Home Assistant embraces HACS into core as the Marketplace" – https://www.matteralpha.com/news/home-assistant-embraces-hacs-into-core-as-the-marketplace ; simon42 "HACS Marketplace in Home Assistant 2026.11" – https://www.simon42.com/hacs-marketplace-home-assistant-2026-11/
