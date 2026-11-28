# ADR-016: Versioned migrations, service-worker cache and API handshake

- **Status:** Accepted (2026-11-21). [OQ-023](../open-questions.md#oq-023) (UI/integration skew) and [OQ-022](../open-questions.md#oq-022) (pre-migration Store copy) decided on 2026-11-21; [OQ-024](../open-questions.md#oq-024) (UI bundle delivery) decided on 2026-11-22.
- **Amended 2026-11-21:** the read-only "Restart Home Assistant to finish updating" state is accepted as a refinement of "replaces the integration and the bundled UI together" ([OQ-023](../open-questions.md#oq-023)); a major Store migration is preceded by one transient pre-migration copy ([OQ-022](../open-questions.md#oq-022)).
- **Amended 2026-11-22:** the integration and its built UI are delivered together as a `zip_release` asset attached to each GitHub release; built assets are never committed ([OQ-024](../open-questions.md#oq-024)).
- **Design constraint:** [DC-7](../design-constraints.md#dc-7), [DC-5](../design-constraints.md#dc-5)
- **Related documents:** [11 – Release process](../11-updates-and-versioning.md#release-process) · [11 – Version numbering](../11-updates-and-versioning.md#version-numbering) · [11 – Migration policy](../11-updates-and-versioning.md#migration-policy) · [11 – API compatibility handshake](../11-updates-and-versioning.md#api-compatibility-handshake) · [11 – UI cache updates](../11-updates-and-versioning.md#ui-cache-updates) · [04 – Migrations](../04-ha-integration.md#migrations) · [04 – API version endpoint](../04-ha-integration.md#api-version-endpoint) · [05 – Service worker](../05-web-ui.md#service-worker) · [06 – Version handshake (client)](../06-android-app.md#version-handshake-client) · [ADR-003](ADR-003-config-flow-and-single-store.md) · [ADR-018](ADR-018-distribution-github-obtainium.md)

## Context

Three artefacts evolve at different speeds: the integration (Python plus bundled web UI, updated through HACS/Marketplace), cached copies of the web UI in browsers, PWAs and the Android WebView, and the APK (rarely updated, through Obtainium). Users must never have to delete and re-create the integration after an update, because that would lose UUIDs, entity customisations and paired devices ([ADR-005](ADR-005-stable-uuid-identity-and-soft-delete.md)).

## Decision

- A HACS/Marketplace update **replaces the integration and the bundled UI together**, because both ship in `custom_components/heatwise/`, packed by CI into one `zip_release` asset per release ([ADR-001](ADR-001-hacs-custom-integration.md), [11 – Integration release steps](../11-updates-and-versioning.md#integration-release-steps)).
- The web UI **must** use a **versioned service-worker cache** so that the PWA and WebView pick up a new UI on the next load. Hashed asset names allow long caching. `index.html`, `sw.js` and the manifest **must not** be long-cached ([11 – UI cache updates](../11-updates-and-versioning.md#ui-cache-updates)).
- The Store ([ADR-003](ADR-003-config-flow-and-single-store.md)) **must** carry `version`/`minor_version` with a migration function. The config entry **must** carry `VERSION`/`MINOR_VERSION` with `async_migrate_entry`. Migrations **must** be idempotent and forward-only. Users **must never** need to delete and re-create the integration. Before a **major** Store migration the integration writes one transient copy, `.storage/heatwise.pre_migration` ([ADR-003](ADR-003-config-flow-and-single-store.md)).
- Between a HACS/Marketplace update and the HA restart, a UI whose build is newer than the running integration **must** stay read-only and show "Restart Home Assistant to finish updating" ([11 – UI/integration skew before restart](../11-updates-and-versioning.md#uiintegration-skew-before-restart)).
- The integration **must** expose an unauthenticated version endpoint, `GET /api/heatwise/version`, returning `integration_version`, `api_version` and `min_client_api_version`, with no secrets. Clients send their own `api_version`. On start, the Android app calls it and shows "update the app" or "update the integration" if incompatible. Webhook bodies carry the negotiated version, min(app, integration). The web UI does not use `api_version`; it detects skew through `integration_version`. [11](../11-updates-and-versioning.md#api-compatibility-handshake) owns the rules.
- The APK changes rarely, and the handshake covers mismatches.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Delete and re-create the integration on breaking changes | Users must never need to ([DC-7](../design-constraints.md#dc-7)). |
| Unversioned Store with ad-hoc fix-ups on load | Fragile and untestable. HA's Store already provides a version and migration hook. |
| Ship the UI separately (CDN or its own release channel) | Breaks "one install" and introduces UI/backend skew by design. |
| No own service worker (rely on HTTP caching) | Research: HA's own service worker (scope `/`) would intercept `/heatwise/*` with a 24 h StaleWhileRevalidate cache. Verified ([source](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), accessed 2026-11-21). |
| Version handshake over the authenticated WebSocket only | The Android app's native layer has no HA tokens ([ADR-009](ADR-009-qr-pairing-webhook-hmac.md)), and an incompatible client must be told before login. |

## Consequences

**Positive**
- Store loads migrate automatically when the stored major or minor version differs, and save the result. A stored major version above `max_readable_version` raises an error instead of silently corrupting data. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).
- Config entry migration runs before setup. A newer major version than the code supports fails setup (downgrade protection). Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21).
- Paths under `/api/` are NetworkOnly even in HA's service worker, so the version endpoint is never served stale. Verified ([source](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), accessed 2026-11-21).

**Negative**
- Downgrades after a Store major bump fail unless `max_readable_version` was raised beforehand. The release policy must state this ([11 – Migration policy](../11-updates-and-versioning.md#migration-policy)).
- `cache_headers=True` on static paths means 31-day caching, so only hashed assets may use it. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/static.py), accessed 2026-11-21).
- Static paths and views cannot be unregistered and are registered once per process ([04](../04-ha-integration.md#static-ui-serving-and-panel)).

## Research flags

> **Decided ([OQ-023](../open-questions.md#oq-023), 2026-11-21):** the read-only "Restart Home Assistant to finish updating" state is accepted as a refinement of "replaces the integration and the bundled UI together".

Background (research): updates of a loaded integration need an HA restart; the Marketplace raises a Repair with a restart button. Verified ([source](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). The files in `custom_components/heatwise/`, including the static UI, are replaced on disk at update time. *Inference:* static files are served from disk, so between update and restart the **old backend can serve the new UI**. The UI could then call WebSocket commands or expect schemas the running backend does not have yet. As adopted by 11, the web UI compares its embedded build version with `integration_version` from `/api/heatwise/version` (not `api_version`, which does not cover the UI's WebSocket commands), sends `ui_version` in `heatwise/subscribe` (refused with `ui_version_mismatch` on a difference), and shows "Restart Home Assistant to finish updating" read-only when its build is newer than the running integration ([11 – UI/integration skew before restart](../11-updates-and-versioning.md#uiintegration-skew-before-restart)). The service-worker cache name contains the integration version.

> **Decided ([OQ-022](../open-questions.md#oq-022), 2026-11-21):** one transient `.storage/heatwise.pre_migration` copy before a major Store migration is allowed and does not violate the single-file rule ([ADR-003](ADR-003-config-flow-and-single-store.md), [11 – Backup before migration](../11-updates-and-versioning.md#backup-before-migration)).

> **Decided ([OQ-024](../open-questions.md#oq-024), 2026-11-22):** `zip_release`: CI builds the UI and attaches a ZIP of `custom_components/heatwise/` to each GitHub release (`hacs.json` `zip_release: true` and `filename`); built assets are never committed. Whether the Marketplace honours `zip_release` for integrations, and where it reads `hacs.json`, stays **Unverified** and is verified on a test repository before the first public release; fallback: commit the built UI in release commits only ([11 – Integration release steps](../11-updates-and-versioning.md#integration-release-steps)).
