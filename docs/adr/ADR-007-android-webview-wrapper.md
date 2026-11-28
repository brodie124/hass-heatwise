# ADR-007: Android app as a Kotlin WebView wrapper (not TWA)

- **Status:** Accepted (2026-11-21). Related resolved question: [OQ-053](../open-questions.md#oq-053): WebView native bridge hardening
- **Amended 2026-11-21:** login moves from the WebView to the browser (Auth Tab, Custom Tab fallback) with the HA refresh token held in native code ([OQ-038](../open-questions.md#oq-038); [DC-6](../design-constraints.md#dc-6) amended); the app targets API 37 now ([OQ-042](../open-questions.md#oq-042))
- **Design constraint:** [DC-5](../design-constraints.md#dc-5), [DC-6](../design-constraints.md#dc-6)
- **Related documents:** [06 – Wrapper architecture](../06-android-app.md#wrapper-architecture) · [06 – Login in the browser](../06-android-app.md#login-in-the-browser) · [06 – Network security configuration](../06-android-app.md#network-security-configuration) · [06 – Native extras](../06-android-app.md#native-extras) · [06 – Permissions](../06-android-app.md#permissions) · [06 – Version handshake (client)](../06-android-app.md#version-handshake-client) · [07 – Android app login](../07-auth-and-networking.md#android-app-login-browser-login) · [07 – Threat model](../07-auth-and-networking.md#threat-model) · [ADR-006](ADR-006-bundled-pwa-and-panel.md) · [ADR-008](ADR-008-two-ring-geofencing.md) · [ADR-009](ADR-009-qr-pairing-webhook-hmac.md) · [ADR-018](ADR-018-distribution-github-obtainium.md)

## Context

The Android app exists mainly to provide background geofencing ([ADR-008](ADR-008-two-ring-geofencing.md)), plus a Quick Settings tile, a widget and notifications. The UI itself is the bundled web app ([ADR-006](ADR-006-bundled-pwa-and-panel.md)), served from each user's own HA origin, which differs per household and may be public, LAN-only or split-horizon. The APK should change rarely, and UI changes should arrive with integration updates.

## Decision

- The Android app **must** be a Kotlin app that hosts the bundled web UI in an Android `WebView` loaded from the paired HA base URL. Native code adds geofencing, WorkManager delivery, the QS tile, the widget, notifications, QR pairing and the HA login.
- The WebView **must** enable JavaScript and DOM storage, which are off by default. It **must** keep navigation inside an allow-list of the HA origin only, and open everything else in the system browser. It **must** cancel on TLS errors.
- **Login (amended, [OQ-038](../open-questions.md#oq-038)):** the app **must** sign in to HA in an **Auth Tab** (Custom Tab fallback) opening HA's `/auth/authorize`, receive the authorization code on a redirect, exchange it at `/auth/token`, and keep the **refresh token in native code**, encrypted with a non-exportable Keystore key. The WebView UI gets only short-lived access tokens over the bridge (an "external auth" callback used with `home-assistant-js-websocket`). The refresh token never enters the WebView. Sign-out and unpair revoke it ([07 – Android app login](../07-auth-and-networking.md#android-app-login-browser-login)).
- Any JS↔native bridge **must** use origin-restricted `WebViewCompat.addWebMessageListener` limited to the HA origin, and access tokens are answered only to the top-level frame. `addJavascriptInterface` **must not** be used. The webhook HMAC keys, webhook IDs and the HA refresh token **must never** cross the bridge.
- The tile, widget and notifications talk to HA only through the per-device webhook ([ADR-009](ADR-009-qr-pairing-webhook-hmac.md)) and the unauthenticated version endpoint. They never use HA tokens.
- **targetSdk 37 (amended, [OQ-042](../open-questions.md#oq-042)):** the app targets API 37 now. It requests `ACCESS_LOCAL_NETWORK` at runtime when the base URL resolves to a private address (at pairing and on network change), shows a clear error if denied, and documents that private CAs should be installed as user CAs because Certificate Transparency is on by default ([06 – Network security configuration](../06-android-app.md#network-security-configuration)).

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| Trusted Web Activity (TWA) | A TWA needs Digital Asset Links on the origin; the WebView works regardless of hosting ([DC-5](../design-constraints.md#dc-5)). Research confirms TWA trust "is verified using Digital Asset Links", and the host app cannot access the page's storage. Verified ([source](https://developer.chrome.com/docs/android/trusted-web-activity/overview), accessed 2026-11-21). |
| Capacitor | Named as an alternative in ([DC-5](../design-constraints.md#dc-5)). Research: loading a remote URL (`server.url`) and `allowNavigation` are "not intended for use in production"; Capacitor's model is bundled local assets. Verified ([source](https://capacitorjs.com/docs/config), accessed 2026-11-21). A poor fit for a per-household remote origin. |
| Fully native UI (Kotlin/Compose) | Duplicates the whole UI, and UI changes would need APK releases, contrary to "APK changes rarely" ([DC-7](../design-constraints.md#dc-7)). |
| Use the HA Companion app instead of an own app | It shows HA's frontend, not the Tado-like app. Its presence model is HA zones ([ADR-008](ADR-008-two-ring-geofencing.md)). It offers no own QS tile or widget semantics for Heatwise. |
| PWA only, no APK | A browser PWA cannot run background geofencing, which is the APK's main purpose. |
| Login inside the WebView (the original design) | Replaced by decision ([OQ-038](../open-questions.md#oq-038)). Passkeys in a WebView need `androidx.webkit` WebAuthn support, Credential Manager and an `assetlinks.json` for the app on the Authentik host. Verified ([source](https://developer.android.com/identity/sign-in/credential-manager-webview), accessed 2026-11-21). Google blocks its OAuth in embedded WebViews. Verified ([source](https://developers.googleblog.com/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/), accessed 2026-11-21). The refresh token would sit in WebView `localStorage`, readable by any same-origin XSS. |
| Stay on targetSdk 36 until local-network handling is ready | Replaced by decision ([OQ-042](../open-questions.md#oq-042)): target 37 now and implement the conditional permission flow. |

## Consequences

**Positive**
- Works with any hosting and origin, with no Digital Asset Links needed on HA for the WebView.
- UI updates arrive through the integration. The APK changes only for native features.
- Login runs in the real browser: passkeys and Google-federated Authentik logins are expected to work there (confirm in the prototype). Google recommends Auth Tab for OIDC identity providers. Verified ([source](https://developer.chrome.com/docs/android/custom-tabs/guide-auth-tab), accessed 2026-11-21). HA's frontend already uses the same external-auth handover pattern. Verified ([source](https://contributors.home-assistant.io/frontend/reference/external-auth/), accessed 2026-11-21).
- A same-origin XSS in the WebView can no longer read a long-lived refresh token; it can only obtain 30-minute access tokens while the app is open.

**Negative**
- **Native code now holds an HA refresh token**, which the earlier design avoided (GHSA-7jp2-p2fw-mgvf rationale). It grants the user's full HA rights. Mitigations: Keystore encryption, no backup, never in the WebView or in tile/widget/notification code, revocation on sign-out and unpair, offboarding ([07 – Threat model](../07-auth-and-networking.md#threat-model) T-17).
- The `client_id`/`redirect_uri` choice (custom scheme declared with `<link rel="redirect_uri">`, or an App Link on the HA host) and whether HA's IndieAuth checks accept it are **Unverified**; a prototype test tracked in [OQ-034](../open-questions.md#oq-034) must settle it. It runs during MVP development and must pass before the first release that relies on it, the P2 Android app ([07 – Android app login](../07-auth-and-networking.md#android-app-login-browser-login)).
- WebView defaults must be overridden: JS and DOM storage off by default. Verified ([source](https://developer.android.com/reference/android/webkit/WebSettings), accessed 2026-11-21). A file chooser is needed for JSON import, because WebView cancels all file requests by default. Verified ([source](https://developer.android.com/reference/android/webkit/WebChromeClient), accessed 2026-11-21).
- Service-worker behaviour inside WebView is not fully proven equal to Chrome's. Unverified ([android research](../research/android.md)).
- With targetSdk 37, a base URL that resolves to a LAN address needs `ACCESS_LOCAL_NETWORK`, including for WebView traffic. Verified ([source](https://developer.android.com/privacy-and-security/local-network-permission), accessed 2026-11-21).

## Research flags

> **Decided ([OQ-038](../open-questions.md#oq-038), 2026-11-21):** Browser login in v1: Auth Tab (Custom Tab fallback) to HA's `/auth/authorize`, code exchange in native code, refresh token Keystore-encrypted in native code, access tokens to the WebView UI only over the origin-restricted, top-frame-only bridge. Passkeys no longer need an `assetlinks.json` on the Authentik host.

> **Flag ([OQ-053](../open-questions.md#oq-053): WebView native bridge hardening):** `addJavascriptInterface` injects into every frame with no origin check. The 2026 Companion advisory GHSA-7jp2-p2fw-mgvf (High) showed access-token theft through cross-origin iframes. Verified ([source](https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf), accessed 2026-11-21); ([source](https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges), accessed 2026-11-21). **Recommendation:** any bridge **must** use `addWebMessageListener` with `allowedOriginRules` set to the HA origin only ([source](https://developer.android.com/reference/androidx/webkit/WebViewCompat), accessed 2026-11-21). Keys and the refresh token must never be passed through it; access tokens go native → JS only, to the top-level frame. Native actions go through the signed webhook ([ADR-009](ADR-009-qr-pairing-webhook-hmac.md)).

> **Decided ([OQ-042](../open-questions.md#oq-042), 2026-11-21):** Target API 37 now, with a runtime `ACCESS_LOCAL_NETWORK` request when the base URL resolves to a private address (at pairing and on network change), a clear error if denied, and a Certificate Transparency note for private-CA users.

**See also:** [OQ-013](../open-questions.md#oq-013) (decided 2026-11-21): server-to-phone notifications use in-app notices plus locally generated notifications, optionally piggy-backed on webhook responses in P2; UnifiedPush is a Backlog opt-in; no FCM and no foreground-service connection ([06 – Server → phone delivery without FCM](../06-android-app.md#server--phone-delivery-without-fcm)).
