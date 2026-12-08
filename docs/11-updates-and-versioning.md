# 11 – Updates and versioning

**Summary.** This document defines how Heatwise is released and how its parts stay compatible over time. The integration and its bundled web UI ship together from one repository through HACS (the HA Marketplace from 2026.11); the Android app ships separately through GitHub Releases and Obtainium. It defines every version number in the system (integration SemVer, the integer `api_version` contract, Store and config entry versions, Android `versionName`/`versionCode`), the migration policy (forward-only, never delete and re-create), the **API compatibility handshake rules** (single owner: this document), and the rules for replacing a cached web UI. Mechanics are owned elsewhere and linked: Store and config entry migration hooks in [04 – Migrations](04-ha-integration.md#migrations), the version endpoint in [04 – API version endpoint](04-ha-integration.md#api-version-endpoint), the service worker in [05 – Service worker](05-web-ui.md#service-worker), the Android client behaviour in [06 – Version handshake (client)](06-android-app.md#version-handshake-client) and APK distribution in [06 – Distribution](06-android-app.md#distribution).

**Related documents**

- [00 – Overview](00-overview.md) – goal G-9 (painless updates), glossary
- [02 – Architecture](02-architecture.md) – flow (g), update through HACS / Marketplace
- [04 – HA integration](04-ha-integration.md) – [Packaging](04-ha-integration.md#packaging), [Store schema](04-ha-integration.md#store-schema), [Migrations](04-ha-integration.md#migrations), [API version endpoint](04-ha-integration.md#api-version-endpoint), [Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel)
- [05 – Web UI](05-web-ui.md) – [Service worker](05-web-ui.md#service-worker), [UI states](05-web-ui.md#ui-states)
- [06 – Android app](06-android-app.md) – [Geofence event payload](06-android-app.md#geofence-event-payload), [Distribution](06-android-app.md#distribution), [Version handshake (client)](06-android-app.md#version-handshake-client)
- [07 – Auth and networking](07-auth-and-networking.md) – [Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing)
- [10 – Resilience and backup](10-resilience-and-backup.md) – [Backup](10-resilience-and-backup.md#backup), [JSON export format](10-resilience-and-backup.md#json-export-format)
- ADRs: [ADR-016](adr/ADR-016-versioning-and-migrations.md), [ADR-001](adr/ADR-001-hacs-custom-integration.md), [ADR-003](adr/ADR-003-config-flow-and-single-store.md), [ADR-018](adr/ADR-018-distribution-github-obtainium.md)
- Research: [HA internals and HACS / Marketplace](research/ha-internals.md), [Android](research/android.md)

---

## Release process

### Repositories

Heatwise uses **two repositories**:

| Repository | Contents | Released through | Tag format |
|---|---|---|---|
| Heatwise (integration repository) | `custom_components/heatwise/` (integration code; the **built** web UI is never committed and ships in the release ZIP), the web UI source, tests, `hacs.json`, `README.md`, `CHANGELOG.md` | HACS (the HA Marketplace from 2026.11), as a `zip_release` asset | `X.Y.Z`, exactly equal to `manifest.json` `version` |
| `heatwise-android` | Kotlin wrapper app | GitHub Releases + Obtainium | `vX.Y.Z`, equal to `versionName` `X.Y.Z` ([06 – Distribution](06-android-app.md#distribution)) |

Rationale:

- The Marketplace requires **one integration per repository** under `custom_components/<domain>/`, with `hacs.json` and `README.md` at the root. Verified ([Marketplace: repository structure](https://contributors.home-assistant.io/marketplace/reference/repository-structure/), accessed 2026-11-21).
- The Marketplace treats the **latest published GitHub release** as the integration's version. Verified ([Marketplace: releases and updates](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21). Obtainium also follows a repository's latest release and compares its tag with the APK's `versionName`. Verified ([Obtainium: app tracking](https://wiki.obtainium.imranr.dev/app_tracking), accessed 2026-11-21). In one shared repository, an APK-only release would become the "latest" integration release and vice versa. Separate repositories keep the two release streams independent, which matches [DC-7](design-constraints.md#dc-7) (the APK changes rarely).
- The web UI source lives in the integration repository because the UI is always released in lockstep with the integration ([DC-7](design-constraints.md#dc-7)).

### Integration release steps

1. All changes reach `main` through pull requests with green CI (see [CI validation](#ci-validation)).
2. The release version is computed from git ([Computed version](#computed-version)) and stamped into `manifest.json` (`version`) and the UI bundle at build time; the release commit adds the `CHANGELOG.md` entry. CI **must** fail if these three disagree, or if they disagree with the tag.
3. A release workflow builds the web UI in production mode and places the output in `custom_components/heatwise/` in the CI workspace (the exact sub-folder is defined in [04 – Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel)). It embeds the release version into the UI bundle and the service-worker cache name ([UI cache updates](#ui-cache-updates)).
4. The workflow runs the full test suite against the built tree, including migration fixtures ([Migration policy](#migration-policy)).
5. The workflow packs `custom_components/heatwise/`, built UI included, into the ZIP named by `hacs.json` `filename` ([04 – `hacs.json`](04-ha-integration.md#hacsjson)), tags the release commit `X.Y.Z`, and publishes a **GitHub release** with that ZIP attached and the changelog entry as its body. The release body becomes the release notes shown on the HA update entity. Verified ([Marketplace: releases and updates](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21).
6. Built assets are **never committed**, neither in pull requests nor in release commits; the tagged tree contains only source. (Exception: the fallback below.)
7. Beta builds are published as GitHub **pre-releases**, with the same ZIP attached. The Marketplace offers pre-releases only to users who enable them for the repository. Verified (same source).

**How to cut a release.** Add the release notes to `CHANGELOG.md` under `## [Unreleased]` on `main`, then run the **Prepare release** workflow (`.github/workflows/prepare-release.yml`, Actions → Prepare release → Run workflow). There is no version to type: it computes the version of `main` ([Computed version](#computed-version)), fails if that tag, branch or release already exists, turns `## [Unreleased]` into `## [X.Y.Z] - <date>` (`scripts/version.mjs changelog`), commits `Release X.Y.Z` on a new `release/X.Y.Z` branch, runs `release.yml` against that commit (steps 2–5) and leaves a **draft** GitHub release with `heatwise.zip` attached; by default it then fast-forwards `main` to the release commit. Review the draft and press *Publish release*: publishing creates the `X.Y.Z` tag on the release commit. Pushing an `X.Y.Z` tag by hand still runs `release.yml` and publishes straight away, but only if the tag equals the version computed for the tagged commit.

**Before the first public release (release-checklist item):** verify on a **test repository** that the Marketplace honours `zip_release` for integrations, installs the attached asset rather than the tagged tree, and reads `hacs.json` where this design puts it (repository root, possibly also inside the ZIP). This Marketplace behaviour is **Unverified**: the documentation only requires `hacs.json` at the repository root, while a secondary forum report says the ZIP must contain it ([research](research/ha-internals.md#item-11--hacs--ha-marketplace-requirements)). **Fallback** if the verification fails: drop `zip_release` and have CI commit the built UI in **release commits only** (marked as generated); pull requests still never contain built assets.

The `version` key is required in a custom integration's `manifest.json` and should equal the release tag. Verified ([Marketplace guide: custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/), [Integration manifest](https://contributors.home-assistant.io/docs/creating_integration_manifest), accessed 2026-11-21).

> **Decided ([OQ-024](open-questions.md#oq-024), 2026-11-22):** the UI bundle is delivered with **`zip_release`**. Without it the Marketplace installs the `custom_components/heatwise/` folder from the released tag (derived from [Marketplace: releases and updates](https://contributors.home-assistant.io/marketplace/guides/releases/) and [Marketplace: hacs.json](https://contributors.home-assistant.io/marketplace/reference/hacs-json/), accessed 2026-11-21); with it, CI attaches a ZIP of that folder, built UI included, to each GitHub release, `hacs.json` sets `zip_release: true` and `filename`, and built assets are never committed. Whether the Marketplace honours `zip_release` for integrations, and where it reads `hacs.json`, stays **Unverified** until the test-repository check above passes before the first public release; the fallback is to commit the built UI in release commits only.

### hacs.json and manifest.json

| File | Key | Rule |
|---|---|---|
| `hacs.json` | `name` | Required by the catalog. |
| `hacs.json` | `homeassistant` | Minimum supported HA version: `2026.11.0` (decided, see below). Checked only for repositories with releases. Verified ([Marketplace: hacs.json](https://contributors.home-assistant.io/marketplace/reference/hacs-json/), accessed 2026-11-21). |
| `hacs.json` | `zip_release`, `filename` | `zip_release: true`; `filename` is the name of the ZIP asset CI attaches to every release (value in [04 – `hacs.json`](04-ha-integration.md#hacsjson)). Decided in [OQ-024](open-questions.md#oq-024); Marketplace behaviour Unverified until the test-repository check ([Integration release steps](#integration-release-steps)). |
| `hacs.json` | `persistent_directory` | Not used. All data lives in the Store, not in the integration folder. |
| `manifest.json` | `version` | `X.Y.Z`, equal to the tag. The single source of the integration version reported by the version endpoint. |
| `manifest.json` | other keys | Defined in [04 – Packaging](04-ha-integration.md#packaging). |

A repository without `hacs.json` cannot be installed or updated by the Marketplace. Verified ([Marketplace: validation](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21).

The design uses APIs introduced during 2026 (for example `in_zones` presence reporting, effective-area lookup, local brand images), and HACS became the built-in Marketplace in 2026.11. Verified ([HA internals research](research/ha-internals.md), [HA 2026.11 release](https://www.home-assistant.io/blog/2026/11/04/release-202611/), accessed 2026-11-21).

> **Decided ([OQ-006](open-questions.md#oq-006), 2026-11-21):** `hacs.json` `homeassistant` is **2026.11.0** for the first release; CI tests against that version and the current HA beta, and the minimum is raised only in a MINOR or MAJOR release with a release-note entry.

### CI validation

The integration repository's CI **must** run on every pull request and on the release workflow:

| Check | Tool | Status of requirement |
|---|---|---|
| Marketplace repository checks (archived, brands, description, `hacs.json`, images, information, categories, issues, topics) | `hacs/action` with `category: integration` | Required for catalog inclusion. Verified ([Marketplace: validation](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21) |
| Manifest, translations and config-schema validation | hassfest (`home-assistant/actions/hassfest`) | Required for catalog inclusion. Verified (same source) |
| Unit and integration tests, including migration fixtures for every released Store and config entry version | Project test suite | Project rule |
| Web UI build, lint and unit tests | Angular CLI (`ng build`, `ng test`) and the project linter ([ADR-020](adr/ADR-020-angular-web-ui.md)) | Project rule |
| Version consistency: tag = computed version = stamped `manifest.json` `version` = UI build version = service-worker cache version, and `CHANGELOG.md` has an entry for the tag | Release workflow (`scripts/check-versions.mjs`) | Project rule |
| `api_version` / `min_client_api_version` changes accompanied by a changelog entry under "Compatibility" | Release workflow | Project rule |
| Release ZIP: attached to every release and pre-release under the `hacs.json` `filename`; no built UI files in any commit (except under the fallback in [Integration release steps](#integration-release-steps)) | Release workflow | Project rule ([OQ-024](open-questions.md#oq-024)) |
| Size budget: installed folder (unpacked ZIP) far below the Marketplace limit of 100 MiB or 50,000 files | Release workflow | Limit Verified ([Marketplace: validation](https://contributors.home-assistant.io/marketplace/reference/validation/), accessed 2026-11-21) |
| Tests against the minimum supported HA version and the current HA beta | Test matrix | HA deprecates core APIs used by custom integrations for 12 months and asks authors to test against betas. Verified ([Marketplace guide: custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21) |

### Changelog

`CHANGELOG.md` **must** have one entry per release with these sections where applicable: *Added*, *Changed*, *Fixed*, *Removed*, and **Compatibility**. The Compatibility section **must** state any change to `api_version` or `min_client_api_version`, the minimum Android app version still supported, any Store or config entry version change ("this release migrates your data; create a backup first"), and any change to the minimum HA version.

### Android app releases

Owned by [06 – Distribution](06-android-app.md#distribution). Summary of the rules that touch versioning: one universal APK per GitHub release, tag `vX.Y.Z` equal to `versionName`, strictly increasing `versionCode` (scheme in [Version numbering](#version-numbering)), one long-lived signing key, stable releases marked "latest". APK release notes **must** state the app's `api_version`, the minimum integration version it supports, and new permissions.

## Version numbering

### Overview

| Version | Format | Owner of the value | Changes when | Visible to |
|---|---|---|---|---|
| **Integration version** | SemVer `MAJOR.MINOR.PATCH` | `manifest.json` `version` | Every release | Users (update entity), clients (version endpoint) |
| **UI build version** | Same string as the integration version | Embedded in the web UI bundle at build time | Every release (lockstep) | Web UI only (stale-UI detection) |
| **`api_version`** | Integer, starts at 1 | Integration code constant | A change to the native ↔ integration contract that a peer must know about | Version endpoint, QR payload, webhook bodies and responses, JS bridge |
| **`min_client_api_version`** | Integer ≤ `api_version` | Integration code constant | Support for old clients is dropped (after a deprecation window) | Version endpoint |
| **Client `api_version`** | Integer | Android app constant | The app adopts a new contract version | Version request (`client_api_version`), JS bridge `app_info` |
| **Client minimum server API** | Integer ≤ client `api_version` | Android app constant | The app drops support for old integrations | JS bridge `app_info` (client-side decision otherwise) |
| **Negotiated `api_version`** | Integer = min(client `api_version`, server `api_version`) | Computed by the app at each handshake and cached | Each handshake | The `api_version` field of every webhook body ([Compatibility rule](#compatibility-rule)) |
| **Store `version` / `minor_version`** | Integers | Integration Store definition | Persisted data structure changes | Store file envelope only |
| **Config entry `VERSION` / `MINOR_VERSION`** | Integers | Config flow class | `entry.data` / `entry.options` structure changes (rare; the entry is nearly empty) | HA config entries |
| **JSON export format version** | Integer | Owned by [10 – JSON export format](10-resilience-and-backup.md#json-export-format) | Export structure changes | Export files |
| **Android `versionName`** | SemVer `X.Y.Z` | Android build config | Every APK release | Users, Obtainium |
| **Android `versionCode`** | Integer | Android build config | Every APK release | Android package manager |

### Integration SemVer

- **MAJOR** **must** be incremented when a release raises `min_client_api_version`, makes a Store major-version change that older releases cannot read (see [Downgrades](#downgrades)), removes a user-visible feature or entity, or requires the user to do anything beyond restarting HA.
- **MINOR** **must** be incremented for new features, additive contract changes (an `api_version` increase without raising the minimum), Store minor-version changes, new entities, or a raised minimum HA version.
- **PATCH** releases **must** contain fixes only. They **must not** change `api_version`, `min_client_api_version`, the Store version or the config entry version.

### Computed version

The integration version is not typed by hand. `version.json` at the repository root holds a template, and `scripts/version.mjs` computes the version of a commit from it, in the style of Nerdbank.GitVersioning:

- `"version": "1.0.0-beta.{height}"`: `{height}` is the **git height**, the number of first-parent commits since (and including) the commit that last changed `version.json`, plus `heightOffset`. A pull request merged with a merge commit counts once.
- `heightIgnorePaths` (`CHANGELOG.md`): commits that only touch these paths do not count, so the `Release X.Y.Z` commit, which only promotes the changelog, has the version it releases.
- Release builds (`--public`) get the plain version, e.g. `1.0.0-beta.9`. Every other build (CI, e2e) gets `+g<short sha>` build metadata, e.g. `1.0.0-beta.9+g1a2b3c4`, so a non-release build never claims a release's version.
- Committed sources carry the placeholder `0.0.0-dev` (`manifest.json`, `frontend/package.json`, `UI_VERSION`). `node scripts/version.mjs stamp [--public]` writes the computed version into `manifest.json`, and `scripts/build-ui.mjs` replaces `0.0.0-dev` in the built UI bundle with the manifest's version, so the UI build version always equals the integration version. A local build that skips `stamp` reports `0.0.0-dev` on both sides.
- The computation needs the full history: a shallow clone is an error (`actions/checkout` with `fetch-depth: 0`).

To bump MAJOR or MINOR ([Integration SemVer](#integration-semver)), or to move from beta to a release candidate or stable, change `version` (and reset `heightOffset`, usually to 0) in `version.json`; the commit that changes it is height 1. Patch versions follow the same pattern, e.g. `1.0.{height}`.

### api_version scope

The web UI is bundled with the integration, so the web UI and the integration always come from the same release. Its WebSocket commands and events are therefore **not** covered by `api_version`; a cached old UI is detected by comparing its embedded build version with `integration_version` instead ([UI cache updates](#ui-cache-updates)). [05](05-web-ui.md#ui-states) **must not** use `api_version` for that check. `api_version` covers only contracts between the integration (including its bundled UI) and the **separately versioned Android app**:

| Contract element | Defined in |
|---|---|
| Webhook message bodies (`pair_confirm`, `geofence`, `action`, `status`) and their JSON responses | [06 – Geofence event payload](06-android-app.md#geofence-event-payload) |
| HMAC envelope (headers, canonical string, scheme version) | [07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing) |
| Pairing QR payload (which also has its own format field `v`) | [06 – Pairing](06-android-app.md#pairing) |
| Version endpoint response | [04 – API version endpoint](04-ha-integration.md#api-version-endpoint) |
| JS bridge messages between the web UI and the native app | [06 – Wrapper architecture](06-android-app.md#wrapper-architecture) |
| Ring configuration delivered to the app | [06 – Geofencing design](06-android-app.md#geofencing-design) |

### Android versionCode scheme

- `versionCode` = `MAJOR × 10000 + MINOR × 100 + PATCH`, computed from `versionName` `MAJOR.MINOR.PATCH`. Example: `1.2.3` → `10203`; `2.0.0` → `20000`.
- `MINOR` and `PATCH` **must** stay ≤ 99. If either would exceed 99, increment the next higher component instead.
- `versionCode` must strictly increase between installed versions, and Android blocks downgrades. Verified ([Android: version your app](https://developer.android.com/studio/publish/versioning), accessed 2026-11-21). The scheme guarantees this as long as `versionName` increases.
- Stable APKs **must not** use suffixes such as `-beta` in `versionName`: Obtainium compares versions only in a standard `x.y.z` format and cannot strip suffixes from the OS-reported version. Verified ([Obtainium: app tracking](https://wiki.obtainium.imranr.dev/app_tracking), accessed 2026-11-21). Test builds **should** use a separate application ID suffix (for example `.debug`) so they never collide with the stable package.

## Migration policy

Mechanics (Store subclass with a migration hook, `async_migrate_entry`, ordering inside setup) are owned by [04 – Migrations](04-ha-integration.md#migrations). This section sets the rules every migration must follow.

### Rules

1. **Never delete and re-create.** No update may require the user to remove and re-add the integration ([DC-7](design-constraints.md#dc-7)). Every persisted structure change ships with a migration.
2. **Forward-only and chained.** Each migration converts exactly one version step (for example Store 1.2 → 1.3, or 1 → 2). Upgrading across several releases runs the chain in order. There are no downgrade migrations.
3. **Pure and idempotent.** A migration step transforms data only. It **must not** write to zones, call services, register webhooks or create entities. Running a step on already-migrated data **must** be a no-op.
4. **Order.** HA migrates the config entry before `async_setup_entry` runs. Verified ([core `config_entries.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21). The integration then loads and migrates the Store before building any state. [Reconciliation](09-control-logic.md#reconciliation) runs only afterwards, so no zone is written during or because of a migration.
5. **Minor vs major.** A Store **minor** version bump is allowed only for changes that the previous release can read safely (new optional fields with defaults). Anything else is a **major** bump. If only the minor version differs and the migration hook declines it, HA accepts the data as-is. Verified ([core `helpers/storage.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21).
6. **Preserve unknown fields.** Code **should** keep unknown keys in Store records when it saves, so data written by a newer minor version survives a temporary downgrade and re-upgrade.
7. **Identity is frozen.** Room and device UUIDs and the entity `unique_id` format derived from them never change ([ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md)). Paired-device webhook IDs and secrets **must** survive every migration, so phones never need re-pairing because of an update.
8. **Fixtures for every released schema.** The test suite **must** keep a Store file and a config entry fixture for every Store and config entry version ever released, migrate each to the current version, and validate the result against the current schema.
9. **Fail visibly, never destroy.** If a migration step raises, or the migrated data fails validation, setup **must** fail with a clear error and the Repairs issue `store_migration_failed` ([04 – Issues raised by Heatwise](04-ha-integration.md#issues-raised-by-heatwise)), and the Store file **must not** be overwritten. HA saves migrated data only after the migration returns. Verified ([core `helpers/storage.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21). Validation of the migrated data **must** therefore run inside `_async_migrate_func` and raise before it returns, so HA never saves invalid data ([04 – Store versioning](04-ha-integration.md#store-versioning)).
10. **Imports follow the same principles.** JSON imports of older export versions are upgraded forward-only, chained and pure, using the export-format upgrade steps owned by [10 – Import rules](10-resilience-and-backup.md#import-rules) (the export reuses the Store's names, but has its own `format_version`). Exports with a newer `format_version` are refused with an "update Heatwise first" message.

### Backup before migration

HA core backups include the whole config directory, including `.storage/` and `custom_components/`. Verified ([core `backup/const.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/backup/const.py), accessed 2026-11-21). Restoring such a backup therefore restores both the old integration code and the old Store together.

- Release notes for any release that changes the Store or config entry version **must** tell users to create an HA backup before updating.
- Whether the Marketplace update flow offers an automatic backup is Unverified.
- A major Store migration is the riskiest moment for user data, and users often skip manual backups. Before a **major** Store migration, the integration **must** write one copy of the unmigrated file as `.storage/heatwise.pre_migration` (replacing any older copy), delete it on config entry removal together with the Store, and mention it in the `store_migration_failed` Repairs issue if the migration fails (mechanics: [04 – Store versioning](04-ha-integration.md#store-versioning) rule 11).

> **Decided ([OQ-022](open-questions.md#oq-022), 2026-11-21):** the one transient `.storage/heatwise.pre_migration` copy is allowed; it was confirmed that it does not violate the single-file decision recorded in [ADR-003](adr/ADR-003-config-flow-and-single-store.md).

### Downgrades

Users can install older releases through the Marketplace. Verified ([Marketplace: releases and updates](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21). HA's behaviour then:

| Situation | HA behaviour | Status | Heatwise policy |
|---|---|---|---|
| Store written with a newer **minor** version, same major | Data is accepted as-is if the migration hook declines | Verified ([core `helpers/storage.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py), accessed 2026-11-21) | Supported. Minor bumps are by definition readable by the previous release (rule 5). |
| Store written with a newer **major** version | Loading raises `UnsupportedStorageVersionError` unless `max_readable_version` allows it | Verified (same source) | Not supported. The integration **should** catch the error, raise the Repairs issue `store_version_unsupported` ("data was written by Heatwise ≥ X; reinstall it or restore the pre-update backup", [04 – Issues raised by Heatwise](04-ha-integration.md#issues-raised-by-heatwise)) and **must not** overwrite the file. |
| Config entry with a newer **major** version | Setup fails with an error (downgrade protection) | Verified ([core `config_entries.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/config_entries.py), accessed 2026-11-21) | Not supported; restore the backup. |
| Config entry with a newer **minor** version | Setup proceeds | Verified (same source) | Supported. |

## API compatibility handshake

This section is the **single owner** of the compatibility rules. The endpoint is registered by [04 – API version endpoint](04-ha-integration.md#api-version-endpoint); the Android app's reactions are in [06 – Version handshake (client)](06-android-app.md#version-handshake-client); the web UI's reactions are in [05 – UI states](05-web-ui.md#ui-states).

### Endpoint

- `GET /api/heatwise/version`, **unauthenticated**. The response contains only version numbers and no secrets; its body is defined in [04 – API version endpoint](04-ha-integration.md#api-version-endpoint) (`integration_version`, `api_version`, `min_client_api_version`).
- Clients **should** send their own integer `api_version` (not the negotiated one); the request form is fixed in [04](04-ha-integration.md#api-version-endpoint). The value is informational for the integration (diagnostics, and the per-device Repairs issues `app_outdated_<device_id>` and `app_api_deprecated_<device_id>`, [04 – Issues raised by Heatwise](04-ha-integration.md#issues-raised-by-heatwise)); the response **must not** depend on it.
- The response **must** be sent with `Cache-Control: no-store`. HA's own frontend service worker treats `/api/*` as network-only. Verified ([frontend `service-worker.ts`](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), accessed 2026-11-21). The `/heatwise/` service worker **must** also never cache it.
- Clients **must** ignore unknown fields in the response, so fields can be added without a version change.

### Compatibility rule

Each side has a supported range:

- **Integration (server):** accepts client contract versions from `min_client_api_version` to `api_version`.
- **Android app (client):** speaks client `api_version` and can still talk to integrations down to its **minimum server API** (it downgrades its own messages to an older contract version when needed).

The two are **compatible** if and only if both conditions hold:

1. client `api_version` ≥ server `min_client_api_version`, and
2. server `api_version` ≥ client minimum server API.

When compatible, both sides use the **negotiated version** = min(client `api_version`, server `api_version`) from the last successful handshake. The client **must** cache it and send every webhook body with `api_version` set to the negotiated version and in that version's schema ([06 – Geofence event payload](06-android-app.md#geofence-event-payload) defines the field this way). The app therefore keeps serializers for every contract version from its minimum server API up to its own `api_version`. The version request itself always carries the app's **own** `api_version`, never the negotiated one.

### Decision table

| Condition (evaluated in order) | Result | Client message |
|---|---|---|
| Version endpoint unreachable (timeout, DNS, offline, 5xx) | **Unknown**, not incompatible. Keep the last cached result. | None from the handshake; the normal "Home Assistant unreachable" state applies |
| TLS error | **Blocked** | Certificate problem ([06](06-android-app.md#version-handshake-client)) |
| Base URL reachable but the endpoint returns 404 | **Integration missing or too old** | "Heatwise integration not found at this address" |
| client `api_version` < server `min_client_api_version` | **App too old** | "Update the app" |
| server `api_version` < client minimum server API | **Integration too old** | "Update the Heatwise integration in HACS (the HA Marketplace from 2026.11)" |
| client `api_version` > server `api_version` (but compatible) | **Compatible, degraded**: negotiated = server `api_version`; app features needing the newer contract are hidden | Optional: "Some app features need a newer integration" |
| client `api_version` < server `api_version` (but compatible) | **Compatible**: negotiated = client `api_version` | Optional, if within a deprecation window: "An app update will soon be required" |
| Equal | **Compatible** | None |

When the result is "App too old" or "Integration too old", the web UI inside the WebView stays usable (it is served by the integration and always matches it). Only native features stop: the rules for pausing and keeping queued transition events are in [06 – Version handshake (client)](06-android-app.md#version-handshake-client).

### Enforcement on the server

- The integration **must** verify the HMAC signature before looking at `api_version` ([07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing)), so unauthenticated callers cannot probe the contract.
- A signed body whose `api_version` is outside `[min_client_api_version, api_version]` **must** be rejected with a signed 200 JSON response `result: rejected`, `reason: unsupported_api_version` ([07 – Responses](07-auth-and-networking.md#responses), body fields in [06 – Responses](06-android-app.md#responses)). The app treats this as non-retryable and re-runs the handshake. No other status code is used for version problems. When the rejected version is below `min_client_api_version`, the integration raises the Repairs issue `app_outdated_<device_id>` naming the device and the required app version ([04 – Issues raised by Heatwise](04-ha-integration.md#issues-raised-by-heatwise)).
- Every signed webhook response **should** include the integration's current `api_version`, so the app notices an integration update between handshakes.
- The integration **should** record each paired device's last-seen negotiated `api_version` (from webhook bodies) and app version for diagnostics and for deprecation warnings.

### The JS bridge uses the same rule

The bundled web UI's own `api_version` is the integration's `api_version`. When it runs inside the Android app, it reads the app's supported range from the bridge's `app_info` reply ([06 – Wrapper architecture](06-android-app.md#wrapper-architecture)) and applies the same compatibility rule. If incompatible, the UI hides native-only controls (paired-device status, native screens) and shows the same "update the app" / "update the integration" message the native side shows.

### Additive vs breaking changes

| Change | Classification | Version action |
|---|---|---|
| New **optional** field that the receiver may safely ignore | Additive, invisible | None. Receivers **must** ignore unknown fields (tolerant reader). |
| New message `type`, new action, new required response field, new QR field the app must understand, new bridge message | Additive, must be discovered | Increase `api_version`. Senders use the new element only when the negotiated version allows it. |
| Removing or renaming a field, changing a field's type, units or meaning, making an optional field required | Breaking | Increase `api_version`. Keep accepting the old version for the deprecation window, then raise `min_client_api_version` (integration MAJOR). |
| Any change to the HMAC canonical string, header names or signature scheme | Breaking | As above, and coordinated with [07](07-auth-and-networking.md#webhook-hmac-signing) (scheme versions allow overlap). |
| Change of QR payload structure | Breaking for the QR | Increase the QR `v` and `api_version`; the app rejects `v` values it does not know ([06 – Pairing](06-android-app.md#pairing)). |

### Deprecation windows

- A contract version **must** remain accepted for at least **6 months and at least two integration MINOR releases** (whichever is longer) after the release that superseded it, before `min_client_api_version` is raised past it.
- During the window the integration **should** raise the per-device WARNING Repairs issue `app_api_deprecated_<device_id>` for each paired device whose last-seen `api_version` will stop being accepted, naming the device and the required app version; it clears when the device reports a supported `api_version` or is revoked ([04 – Issues raised by Heatwise](04-ha-integration.md#issues-raised-by-heatwise)).
- Raising `min_client_api_version` **must** be a MAJOR integration release and **must** be listed under "Compatibility" in the changelog.
- The Android app **should** raise its minimum server API only when unavoidable, and its release notes **must** state the minimum integration version.

### UI/integration skew before restart

A HACS (HA Marketplace from 2026.11) update replaces the integration folder, including the built UI, on disk. The new integration code runs only after HA restarts. Verified ([Marketplace guide: custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). Static files are read from that folder, so until the restart the **new UI can be served while the old integration code is running** (whether any layer caches the old files is Unverified; see the flag in [05 – Service worker](05-web-ui.md#service-worker)). The reverse also happens: a cached old UI talks to a newly restarted integration. Both are covered by the same rule, because the UI build version and the integration version are always the same string for files from one release. This restart-pending state refines [DC-7](design-constraints.md#dc-7) (a HACS update replaces the integration and the bundled UI together).

> **Decided ([OQ-023](open-questions.md#oq-023), 2026-11-21):** the read-only "Restart Home Assistant to finish updating Heatwise" state is accepted as a refinement of [DC-7](design-constraints.md#dc-7) (the integration and the bundled UI are replaced together); [05 – Service worker](05-web-ui.md#service-worker) applies it.

| UI build version vs `integration_version` | Case | Allowed | UI state |
|---|---|---|---|
| Equal | Normal | Full control and configuration | Normal |
| UI **older** | Stale cached UI | Nothing until updated | Force the service-worker update and reload once ([UI cache updates](#ui-cache-updates)). If the update cannot be fetched: "Reload to update" banner, read-only (a *VersionMismatch* sub-case in [05 – UI states](05-web-ui.md#ui-states)) |
| UI **newer**, and no newer bundle can resolve it | **Skew before restart** | Read-only: no control, no configuration commands | "Restart Home Assistant to finish updating Heatwise" banner (the *VersionMismatch* state in [05 – UI states](05-web-ui.md#ui-states)); admins may be offered a restart action |

Rules:

- The comparison uses the **integration version**, not `api_version`: the web UI's WebSocket commands are not covered by `api_version` ([api_version scope](#api_version-scope)), so any version difference means the UI and the running code may disagree about commands.
- In the skew state the UI **must** stay read-only even for control commands, and **must not** reload in a loop. It re-checks after every WebSocket reconnect; the HA restart ends the skew.
- A downgrade through the Marketplace produces the mirror case (UI newer than the restarted, older integration) only until the service worker fetches the older bundle from disk; the "try a service-worker update first" step in [UI cache updates](#ui-cache-updates) resolves it.
- The server-side guard (rule 7 in [UI cache updates](#ui-cache-updates)) makes the integration refuse the subscription of a UI whose `ui_version` differs (error `ui_version_mismatch`), so a UI that skipped the check still cannot send commands.
- The Android app's native handshake is unaffected by the skew, because its contract is versioned by `api_version` and the old code still answers with its own, consistent values.

### Handshake sequence

```mermaid
sequenceDiagram
    autonumber
    participant APP as Android app (native)
    participant UI as Web UI (in WebView or browser)
    participant VV as Version view /api/heatwise/version
    participant WH as Webhook handler

    Note over APP: Cold start, resume after 6 h, after QR scan, or after a rejected message
    APP->>VV: GET with client_api_version
    VV-->>APP: integration_version, api_version, min_client_api_version
    APP->>APP: Apply compatibility rule, cache result and negotiated version
    alt App too old or integration too old
        APP->>APP: Native banner, pause native messages (doc 06)
    else Compatible
        APP->>WH: Signed webhook body with api_version = negotiated
        WH->>WH: Verify HMAC, then check api_version range
        alt Outside accepted range
            WH-->>APP: signed 200 JSON rejected, unsupported_api_version
            APP->>VV: Re-run handshake
        else Accepted
            WH-->>APP: signed 200 JSON accepted, includes current api_version
        end
    end
    Note over UI: On load and on every WebSocket reconnect
    UI->>VV: GET
    VV-->>UI: integration_version
    UI->>UI: Compare with embedded UI build version (UI cache updates)
    opt Running inside the Android app
        UI->>APP: Bridge app_info request
        APP-->>UI: App version and supported API range
        UI->>UI: Apply the same compatibility rule to native features
    end
```

### Compatibility matrix (example)

Hypothetical releases, to illustrate the rule:

| | **Integration 1.0.0** (`api_version` 1, min client 1) | **Integration 1.3.0** (`api_version` 2, min client 1) | **Integration 2.0.0** (`api_version` 3, min client 2) |
|---|---|---|---|
| **App 1.0.0** (`api_version` 1, min server 1) | Compatible, negotiated 1 | Compatible, negotiated 1 (deprecation warning possible) | **Update the app** (1 < 2) |
| **App 1.1.0** (`api_version` 2, min server 1) | Compatible, degraded, negotiated 1 | Compatible, negotiated 2 | Compatible, negotiated 2 |
| **App 1.2.0** (`api_version` 3, min server 2) | **Update the integration** (1 < 2) | Compatible, degraded, negotiated 2 | Compatible, negotiated 3 |

## UI cache updates

The service-worker mechanics are owned by [05 – Service worker](05-web-ui.md#service-worker). This section sets the versioning rules.

### Why the UI needs its own rules

- HA's frontend registers its own service worker with scope `/`, which would otherwise serve `/heatwise/*` requests from a 24-hour stale-while-revalidate cache. Verified ([frontend `register-service-worker.ts`](https://github.com/home-assistant/frontend/blob/dev/src/util/register-service-worker.ts), [frontend `service-worker.ts`](https://github.com/home-assistant/frontend/blob/dev/src/entrypoints/service-worker.ts), accessed 2026-11-21). The web UI therefore **must** register its own service worker scoped to `/heatwise/`; the most specific scope wins. Verified ([MDN: `ServiceWorkerContainer.register()`](https://developer.mozilla.org/en-US/docs/Web/API/ServiceWorkerContainer/register), accessed 2026-11-21).
- Static paths registered with cache headers are sent with `Cache-Control: public, max-age=2678400` (31 days). Verified ([core `http/static.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/static.py), accessed 2026-11-21). Only content-hashed assets may be served that way.
- A Marketplace update replaces the files on disk, but the new integration code runs only after an HA restart. Verified ([Marketplace guide: custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). Between installation and restart, the files on disk can be newer than the running code ("restart pending").

### Rules

1. **Versioned cache.** The service-worker cache name **must** contain the integration version; [05 – Service worker](05-web-ui.md#service-worker) adds a build hash (for example `heatwise-ui-1.4.0-3f9c2a`). The service-worker script **must** embed that version, so every release changes its bytes and triggers a browser update check.
2. **Cache headers.** Content-hashed assets may be cached long-term. `index.html`, the service-worker script and the web manifest **must** be served without long-lived caching ([04 – Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel)).
3. **Clean up.** On activation, the new service worker **must** delete caches from older versions.
4. **Next load picks up the new UI.** A normal page load after a release **must** run the new UI ([DC-7](design-constraints.md#dc-7)). This applies equally to browsers, the installed PWA and the Android WebView. Service-worker support in Android WebView exists (`ServiceWorkerController`, API 24+). Verified ([Android `ServiceWorkerController`](https://developer.android.com/reference/android/webkit/ServiceWorkerController), accessed 2026-11-21). Full cache-behaviour parity with Chrome is Unverified and must be tested ([06 – Wrapper architecture](06-android-app.md#wrapper-architecture)).
5. **Stale-UI detection.** On every load and on every WebSocket reconnect, **before** sending any mutating command, the UI **must** call the version endpoint and compare `integration_version` with its embedded build version:

| Comparison | Meaning | UI behaviour |
|---|---|---|
| Equal | Up to date | Continue. |
| Different (either direction) | A new bundle may be available | Ask the service worker to check for an update. If a new worker installs whose version equals `integration_version`, activate it and reload once. If the user is editing (for example in the schedule editor), ask before reloading. |
| Still different after the update attempt, UI build **newer** than `integration_version` | Restart pending: new files on disk, old code running ([skew before restart](#uiintegration-skew-before-restart)) | Show "Restart Home Assistant to finish updating Heatwise" ([05 – UI states](05-web-ui.md#ui-states)). Stay read-only. Do not reload in a loop. |
| Still different after the update attempt, UI build **older** than `integration_version` | Update could not be fetched | Show a "Reload to update" banner and stay read-only until the versions match. |

6. **Loop guard.** The UI **must** reload automatically at most once per detected `integration_version` (remembered for the browser session).
7. **Server-side guard.** The web UI **must** send its embedded build version as `ui_version` in `heatwise/subscribe`, and the integration rejects a subscription whose `ui_version` differs from its own `integration_version` with error `ui_version_mismatch` ([04 – UI version guard](04-ha-integration.md#ui-version-guard)). The UI **must** handle that error exactly like a "Different" result above, so a stale UI can never issue commands to a different backend version.
8. **Offline start.** The last cached UI **must** still start when HA is unreachable and show last-known values read-only ([DC-3](design-constraints.md#dc-3), [05 – UI states](05-web-ui.md#ui-states)).

## Deprecations to track

Platform changes that affect Heatwise and must be checked before each release. This table is the release checklist; the code-level consequences of the HA core items are recorded in [04 – Deprecations to watch](04-ha-integration.md#deprecations-to-watch). HA announces deprecations of core APIs used by custom integrations 12 months in advance. Verified ([Marketplace guide: custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21).

| Change | Deadline | Impact on Heatwise | Status |
|---|---|---|---|
| Config entry update listener combined with reloading methods | Deprecated 2026.6, **error from 2026.12** | Do not combine an update listener with `OptionsFlowWithReload` or reload helpers. Settings live in the Store, so no listener is needed. | Verified ([dev blog 2026-05-07](https://contributors.home-assistant.io/blog/2026/05/07/config-entry-listener-together-with-reloading-methods), accessed 2026-11-21) |
| Probatio replaces voluptuous for schema validation | Since 2026.9; old imports aliased, no removal date | New schemas should import `probatio`; watch for removal of the alias. | Verified ([dev blog 2026-09-30](https://contributors.home-assistant.io/blog/2026/09/30/probatio-validation-engine), accessed 2026-11-21) |
| `device_tracker`: `location_name` and `battery_level` stop working; imports from `device_tracker.config_entry` removed | Imports removed **2027.6**; attributes stop **2027.7** | Presence trackers report `in_zones` only and import from `homeassistant.components.device_tracker`. | Verified ([dev blog 2026-06-15](https://contributors.home-assistant.io/blog/2026/06/15/device-tracker-changes), accessed 2026-11-21) |
| HACS built into HA as the Marketplace | **2026.11** | README badge uses `marketplace_repository` (the `hacs_repository` link is a legacy alias); publisher docs moved to the Marketplace guides. | Verified ([HA 2026.11 release](https://www.home-assistant.io/blog/2026/11/04/release-202611/), [my.home-assistant.io PR #833](https://github.com/home-assistant/my.home-assistant.io/pull/833), accessed 2026-11-21) |
| Marketplace handling of `zip_release` for integrations (asset install, where `hacs.json` is read) | **Before the first public release** | Verify on a test repository ([Integration release steps](#integration-release-steps)); if it fails, fall back to committing the built UI in release commits only ([OQ-024](open-questions.md#oq-024)). Re-check if the Marketplace guides change. | Unverified ([research](research/ha-internals.md#item-11--hacs--ha-marketplace-requirements)) |
| Device registry: `async_get_device()` deprecated, one config entry per device | Warnings until **2027.8** | Look up devices by identifier with the config entry ID. | Verified ([dev blog 2026-07-21](https://contributors.home-assistant.io/blog/2026/07/21/device-registry-single-config-entry), accessed 2026-11-21) |
| `DeviceEntry.config_entries` and related fields deprecated | Warnings until **2027.10** | Use `config_entry_id`. | Verified ([dev blog 2026-09-15](https://contributors.home-assistant.io/blog/2026/09/15/device-entry-config-entries-deprecation), accessed 2026-11-21) |
| `register_static_path` removed | Removed (scheduled 2025.7) | Use `async_register_static_paths` only. | Verified ([dev blog 2024-06-18](https://developers.home-assistant.io/blog/2024/06/18/async_register_static_paths), accessed 2026-11-21) |
| Android developer verification for sideloaded apps | Global rollout **2027** | Register the package and signing key before the rollout ([06 – Distribution](06-android-app.md#distribution)). | Verified ([Android developer verification FAQ](https://developer.android.com/developer-verification/guides/faq), accessed 2026-11-21) |
| Android 17 (API 37) targets: local-network permission | Now: the APK targets 37 from the first release ([OQ-042](open-questions.md#oq-042)) | The app requests `ACCESS_LOCAL_NETWORK` at runtime when the base URL resolves to a private address (at pairing and on network change), with a clear error if denied; Certificate Transparency is on by default, so private-CA users need a network-security-config note ([06 – Distribution](06-android-app.md#distribution)). | Verified ([Android: local network permission](https://developer.android.com/privacy-and-security/local-network-permission), accessed 2026-11-21) |
