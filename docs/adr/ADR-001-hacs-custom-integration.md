# ADR-001: Ship as a HACS custom integration, not an add-on

- **Status:** Accepted (2026-11-21). [OQ-014](../open-questions.md#oq-014) (Marketplace wording and badge) and [OQ-006](../open-questions.md#oq-006) (minimum HA version) decided on 2026-11-21; [OQ-024](../open-questions.md#oq-024) (UI bundle delivery) decided on 2026-11-22.
- **Amended 2026-11-21:** minimum supported HA version set to 2026.11.0 ([OQ-006](../open-questions.md#oq-006)); Marketplace wording and badges confirmed ([OQ-014](../open-questions.md#oq-014)).
- **Amended 2026-11-22:** the built UI ships through **`zip_release`**: CI attaches a ZIP of `custom_components/heatwise/` to each GitHub release and built assets are never committed; Marketplace support is verified on a test repository before the first public release ([OQ-024](../open-questions.md#oq-024)).
- **Design constraint:** [DC-1](../design-constraints.md#dc-1)
- **Related documents:** [04 – Packaging](../04-ha-integration.md#packaging) · [11 – Release process](../11-updates-and-versioning.md#release-process) · [11 – Version numbering](../11-updates-and-versioning.md#version-numbering) · [02 – Architecture](../02-architecture.md) · [ADR-002](ADR-002-no-custom-component-dependencies.md) · [ADR-016](ADR-016-versioning-and-migrations.md)

## Context

Heatwise has to run inside Home Assistant (HA), because HA is the brain for schedules, presence, overrides, window handling and preheat. [DC-1](../design-constraints.md#dc-1) asks for "one install, one short setup" with no chain of manual steps. The product has to work across HA install types and for many households. The code must reach the HA event loop, entity and device registries, WebSocket API, webhooks and HTTP server. It must also ship the web UI ([ADR-006](ADR-006-bundled-pwa-and-panel.md)).

## Decision

- Heatwise **must** ship as **one** custom integration, domain `heatwise`, in `custom_components/heatwise/` of a public GitHub repository. Users install it through **HACS (the HA Marketplace from 2026.11)**.
- The repository **must** meet the HACS/Marketplace requirements: one integration per repository, `hacs.json` and `README.md` at the root, and a `manifest.json` with `version`, `issue_tracker`, `config_flow: true` and `single_config_entry: true`. Packaging details live in [04 – Packaging](../04-ha-integration.md#packaging).
- The bundled web UI **must** live inside `custom_components/heatwise/` so that a single install or update delivers backend and UI together ([ADR-016](ADR-016-versioning-and-migrations.md)). It reaches users through a `zip_release` asset built by CI (`hacs.json` `zip_release: true` and `filename`); built assets are never committed ([04 – `hacs.json`](../04-ha-integration.md#hacsjson), [11 – Integration release steps](../11-updates-and-versioning.md#integration-release-steps)).
- The README **must** carry a "My Home Assistant" badge that opens the repository in HACS/Marketplace (`marketplace_repository`, with `hacs_repository` noted as the legacy alias), plus an "Add integration" badge (`config_flow_start?domain=heatwise`).
- The minimum supported HA version is **2026.11.0** (`hacs.json` `homeassistant`).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| HA add-on (separate container managed by the Supervisor) | Add-ons only work on HA OS / Supervised installs ([DC-1](../design-constraints.md#dc-1)). |
| Standalone service (e.g. Docker container) talking to HA over REST/WebSocket | A second deployment to run and secure. No direct access to registries, context IDs or the HA HTTP server. Fails "one install". |
| Manual copy into `custom_components/` with no store | No update notifications or update entity, and error-prone for non-technical users. It still works as a fallback install path. |
| Contribute as an HA core integration | Review takes a long time, and the bundled Tado-like UI and opinionated control logic are a poor fit for core. Not excluded later. |
| Automations, blueprints and helpers (YAML/UI) | Cannot provide the custom UI, admin-gated config commands, per-device webhooks with HMAC, or a single Store. Conflicts with "config flow only, no YAML" ([ADR-003](ADR-003-config-flow-and-single-store.md)). |

## Consequences

**Positive**
- Works on every HA install type that supports custom integrations (Container, Core, OS, Supervised). *Inference:* custom integrations are loaded from the configuration directory's `custom_components/` regardless of install type; not separately verified per install type (Unverified).
- Each installed project gets an HA **update entity**, and release notes come from the GitHub release body. Verified ([source](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21); ([source](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21).
- The first install of a config-flow integration loads **without a restart**. Updates and removals need a restart, which the Marketplace offers through a Repair. Verified ([source](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21).

**Negative**
- The installed version is the tag of the **latest published GitHub release**; a tag alone is not enough. Verified ([source](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21). The release process in doc 11 must account for this.
- Downloads over 100 MiB or 50,000 files are refused. Verified ([source](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21). The UI bundle must stay small.
- Until the repository is in the default catalog, users add it by link. That needs a GitHub device sign-in inside the Marketplace. Verified ([source](https://www.home-assistant.io/blog/2026/11/04/release-202611/), accessed 2026-11-21).
- Custom integrations must ship finished `translations/en.json`, and since HA 2026.3 brand images live in `custom_components/heatwise/brand/`. Verified ([source](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21).

**Follow-ups**
- Before the first public release, verify on a test repository that the Marketplace honours `zip_release` for integrations and where it reads `hacs.json` (Unverified); if not, fall back to committing the built UI in release commits only ([11 – Integration release steps](../11-updates-and-versioning.md#integration-release-steps)).
- CI must run `hacs/action` (category `integration`) and hassfest. Both must pass for catalog inclusion. Verified ([source](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21).
- The domain is `heatwise` ([OQ-001](../open-questions.md#oq-001)). It must not collide with a core integration or another Marketplace repository; check this before the first tagged release.

## Research flags

> **Decided ([OQ-014](../open-questions.md#oq-014), 2026-11-21):** use the wording "HACS (the HA Marketplace from 2026.11)", the `marketplace_repository` badge (legacy `hacs_repository` alias noted) and the `config_flow_start?domain=heatwise` badge.

Background (research): from HA 2026.11, HACS is built into core as the **Marketplace**, and the standalone HACS installer stops at 2026.11. The catalog, `hacs.json`, `hacs/action` and the repository layout carry over unchanged. Verified ([source](https://www.home-assistant.io/blog/2026/11/04/release-202611/), accessed 2026-11-21); ([source](https://contributors.home-assistant.io/marketplace/), accessed 2026-11-21). The `hacs_repository` My link is now a legacy alias of `marketplace_repository`, and both work on all HA versions. Verified ([source](https://github.com/home-assistant/my.home-assistant.io/pull/833), accessed 2026-11-21); ([source](https://github.com/home-assistant/my.home-assistant.io/blob/main/redirect.json), accessed 2026-11-21). The decision's intent (a community-store custom integration, not an add-on) is unaffected. The primary badge is `my.home-assistant.io/redirect/marketplace_repository/` (with `owner`, `repository`, `category=integration`).

> **Decided ([OQ-006](../open-questions.md#oq-006), 2026-11-21):** the minimum supported HA version is **2026.11.0** (`hacs.json` `homeassistant`), as in [11 – hacs.json and manifest.json](../11-updates-and-versioning.md#hacsjson-and-manifestjson) and [04 – Minimum HA version](../04-ha-integration.md#minimum-ha-version).

Background (research): the design relies on 2026-era APIs: `in_zones` for device trackers, `async_get_effective_area_id`, local `brand/` images, and the Marketplace itself. Verified ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/components/device_tracker/entity.py), accessed 2026-11-21); ([source](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity_registry.py), accessed 2026-11-21).

> **Decided ([OQ-024](../open-questions.md#oq-024), 2026-11-22):** the UI bundle is delivered with `zip_release`: CI builds the UI and attaches a ZIP of `custom_components/heatwise/` to each GitHub release, `hacs.json` sets `zip_release: true` and `filename`, and built assets are never committed. Whether the Marketplace honours `zip_release` for integrations, and where it reads `hacs.json`, stays **Unverified** and is checked on a test repository before the first public release; fallback: commit the built UI in release commits only ([11 – Integration release steps](../11-updates-and-versioning.md#integration-release-steps)).
