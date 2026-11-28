# ADR-018: Distribution via GitHub Releases and Obtainium

- **Status:** Accepted (2026-11-21)
- **Amended 2026-11-21:** the project uses a full Android developer account; package name and signing key are registered before the 2027 rollout ([OQ-012](../open-questions.md#oq-012))
- **Design constraint:** [DC-5](../design-constraints.md#dc-5), [DC-7](../design-constraints.md#dc-7)
- **Related documents:** [06 – Distribution](../06-android-app.md#distribution) · [06 – Version handshake (client)](../06-android-app.md#version-handshake-client) · [11 – Release process](../11-updates-and-versioning.md#release-process) · [11 – Version numbering](../11-updates-and-versioning.md#version-numbering) · [11 – API compatibility handshake](../11-updates-and-versioning.md#api-compatibility-handshake) · [ADR-007](ADR-007-android-webview-wrapper.md) · [ADR-016](ADR-016-versioning-and-migrations.md)

## Context

The Android app ([ADR-007](ADR-007-android-webview-wrapper.md)) is a thin wrapper that changes rarely. It serves a single household and possibly other self-hosters. It needs background location ([ADR-008](ADR-008-two-ring-geofencing.md)). [DC-5](../design-constraints.md#dc-5) rules out a Play Store requirement. Users still need a reliable way to install the APK and be told about updates.

## Decision

- APKs **must** be published as assets of **GitHub Releases**. Users install and update them with **Obtainium** (or manually). A Play Store listing is **not** required.
- Releases **should** provide exactly one universal APK per release (so Obtainium's filter picks one asset). The tag `vX.Y.Z` must match `versionName`, `versionCode` must always increase, and every release must be signed with **one** long-lived signing key that is backed up and whose certificate fingerprint is published ([06 – Distribution](../06-android-app.md#distribution)).
- The package name and signing key **must** be registered under the project's **full** Android developer account before the 2027 global rollout of developer verification ([OQ-012](../open-questions.md#oq-012)).
- Compatibility with the integration is checked at runtime through the version handshake ([ADR-016](ADR-016-versioning-and-migrations.md)). The APK release cadence is independent of integration releases.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Google Play Store | Not required ([DC-5](../design-constraints.md#dc-5): no Play Store requirement); not planned (Play adds account, review and policy overhead, which is notable for an app requesting background location). |
| F-Droid / IzzyOnDroid | Not researched in depth: F-Droid builds from source and signs with its own key unless builds are reproducible, and Play-services dependencies (Geofencing API, [ADR-008](ADR-008-two-ring-geofencing.md)) conflict with its inclusion policy (both Unverified; F-Droid's inclusion policy was not checked). Obtainium can also track IzzyOnDroid later. Verified (Obtainium supports these sources) ([source](https://github.com/ImranR98/Obtainium), accessed 2026-11-21). |
| Serve the APK from the integration itself (e.g. under `/heatwise/`) | Ties the APK to integration releases, gives no update notifications, and counts against the Marketplace's download size limit. |
| Manual download only | Still possible, but users miss updates. Obtainium automates detection from the same GitHub releases. |

## Consequences

**Positive**
- No store review. Releases are fully controlled by the project.
- Obtainium tracks GitHub releases and can update silently on Android 12+ when the app was installed by Obtainium, the target API is recent, and the APK filters resolve to exactly one APK. Verified ([source](https://wiki.obtainium.imranr.dev/app_tracking), accessed 2026-11-21).

**Negative**
- Obtainium compares versions only when both the OS-reported `versionName` and the release tag use a standard format (`x.y.z`, an optional leading `v` on the tag). Verified ([source](https://wiki.obtainium.imranr.dev/app_tracking), accessed 2026-11-21). The versioning scheme must keep to this.
- An update installs only if its signing certificate matches, so a **lost key means no more updates** under the same package name. Verified ([source](https://developer.android.com/studio/publish/app-signing), accessed 2026-11-21). `versionCode` must increase, because the system blocks downgrades. Verified ([source](https://developer.android.com/studio/publish/versioning), accessed 2026-11-21).
- Users must allow installs from Obtainium or the browser, and there is no automatic update for manual installs.

## Research flags

> **Decided ([OQ-012](../open-questions.md#oq-012), 2026-11-21):** Use a **full** developer account and register the package name and signing key before the 2027 rollout. Basis: developer verification applies to certified devices on Android 8+; since 30 Sep 2026 it is enforced only for participating stores in Brazil, Indonesia, Singapore and Thailand, and a global rollout in 2027 will also cover direct APK and Obtainium installs, after which unregistered apps need the user's "advanced flow" (24 h wait) or ADB. A full account allows sharing beyond the 20 devices of a limited account. Verified ([source](https://developer.android.com/developer-verification/guides/faq), accessed 2026-11-21).
