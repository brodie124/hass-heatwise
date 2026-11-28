# 06 – Android app

## Summary

The **Android app** is a small Kotlin application that hosts the **web UI** in a single WebView (loading `<base URL>/heatwise/`) and adds the native features a browser cannot provide: background two-ring geofencing (approach ring and home ring, enter/exit only, exit dwell delay on the phone), a persistent WorkManager queue that delivers timestamped **transition events** to the phone's own HMAC-signed webhook, a Quick Settings tile, a home-screen widget and notifications. A phone becomes a **paired device** by scanning a QR code shown in the web UI. The QR holds the base URL, a per-device webhook ID, a short-lived pairing key, a device ID and the API version, so no token is ever typed; the device's long-term webhook key arrives in the signed pairing confirmation. Geofencing, the tile, the widget and notifications need only the base URL and that webhook key. Login runs in the browser (an Auth Tab opening HA's normal OAuth flow, which `auth_oidc` sends to Authentik); the native login component keeps the HA refresh token and hands short-lived access tokens to the WebView UI. The app is distributed as an APK through GitHub Releases and Obtainium, and on start it runs a version handshake against the integration. This document owns the wrapper design, the geofencing design, the **geofence event payload schema** and the other webhook message bodies, the client side of pairing, the event queue, the native extras, permissions and distribution. Security mechanics (HMAC envelope, secret lifecycle) belong to [07](07-auth-and-networking.md). What the server does with events (staleness, presence) belongs to [09](09-control-logic.md).

## Related documents

- [00-overview.md – Glossary](00-overview.md#glossary): ring, transition event, dwell delay, stale event, paired device, presence, boost, Resume schedule
- [02-architecture.md](02-architecture.md): end-to-end flow phone → webhook → integration
- [04-ha-integration.md](04-ha-integration.md): [Webhook endpoint](04-ha-integration.md#webhook-endpoint), [API version endpoint](04-ha-integration.md#api-version-endpoint), [Entities](04-ha-integration.md#entities) (presence entity per phone), [WebSocket commands](04-ha-integration.md#websocket-commands) (pairing/revoke commands), [Store schema](04-ha-integration.md#store-schema)
- [05-web-ui.md](05-web-ui.md): [Authentication in the UI](05-web-ui.md#authentication-in-the-ui), [Service worker](05-web-ui.md#service-worker), [UI states](05-web-ui.md#ui-states), [Screens](05-web-ui.md#screens) (Paired devices, Presence settings)
- [07-auth-and-networking.md](07-auth-and-networking.md): [Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing), [Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle), [Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc), [Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules), [Threat model](07-auth-and-networking.md#threat-model)
- [09-control-logic.md](09-control-logic.md): [Presence and away](09-control-logic.md#presence-and-away) (stale-event thresholds, house presence), [Preheat](09-control-logic.md#preheat), [Override semantics](09-control-logic.md#override-semantics)
- [10-resilience-and-backup.md – Failure modes](10-resilience-and-backup.md#failure-modes)
- [11-updates-and-versioning.md](11-updates-and-versioning.md): [API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake), [Release process](11-updates-and-versioning.md#release-process), [Version numbering](11-updates-and-versioning.md#version-numbering)
- [ADR-007](adr/ADR-007-android-webview-wrapper.md) (WebView wrapper), [ADR-008](adr/ADR-008-two-ring-geofencing.md) (two-ring geofencing), [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md) (QR pairing and HMAC), [ADR-018](adr/ADR-018-distribution-github-obtainium.md) (GitHub Releases and Obtainium)
- Research: [research/android.md](research/android.md), [research/auth.md](research/auth.md), [research/ha-internals.md](research/ha-internals.md)

Status markers (such as **Verified**, **Unverified** and **Design proposal**) record how each claim was checked. Links in status markers point to the [Sources](#sources) list at the end. Text marked **Design proposal** is this document's proposal and is not one of the [design constraints](design-constraints.md). Other documents may refine it.

---

## Wrapper architecture

### Decision and alternatives

- The Android app **must** be a Kotlin app with **one activity hosting one WebView** that loads `<base URL>/heatwise/` ([DC-5](design-constraints.md#dc-5), [ADR-007](adr/ADR-007-android-webview-wrapper.md)).
- **TWA rejected (confirmed).** A Trusted Web Activity's trust "is verified using Digital Asset Links", and the content is rendered by the user's browser, so the host app cannot reach its cookies or `localStorage`. Verified ([TWA overview][twa], accessed 2026-11-21). Each self-hoster would have to publish `assetlinks.json` on their own HA origin, which is what the design constraints rule out.
- **Capacitor (alternative, noted only).** It uses the Android System WebView with native plugins in Kotlin/Java. Verified ([Capacitor Android][cap-android], accessed 2026-11-21). But its `server.url` option (loading a remote URL) and `allowNavigation` are documented as "not intended for use in production". Verified ([Capacitor config][cap-config], accessed 2026-11-21). The web UI lives on each user's own HA origin, so Capacitor's bundled-assets model is a poor fit. A plain WebView with `androidx.webkit` gives direct control of origin allow-listing, `addWebMessageListener`, WebAuthn support, the file chooser and the network security config.

### Components

```mermaid
flowchart LR
  subgraph APP["Android app (Kotlin)"]
    ACT["MainActivity<br/>single WebView"]
    NAV["Navigation policy<br/>(shouldOverrideUrlLoading)"]
    BR["JS bridge<br/>addWebMessageListener<br/>origin allow-list = HA origin"]
    LOGIN["Native login<br/>Auth Tab + refresh token<br/>(Keystore-encrypted)"]
    GM["GeofenceManager<br/>(Play services GeofencingClient)"]
    RSM["Ring state machine<br/>(per ring, persisted)"]
    EQ["EventQueue<br/>local store + WorkManager"]
    CMD["Action sender<br/>immediate, never queued"]
    SIG["Signer<br/>Keystore HMAC key"]
    CFG["Pairing + ring config<br/>(no-backup storage)"]
    HS["Version handshake"]
    QR["QR scanner<br/>(ZXing, no GMS)"]
    TILE["TileService<br/>(Away / Boost)"]
    WID["Widget<br/>(Glance or AppWidgetProvider)"]
    NOTI["Notifications<br/>(channels, Resume action)"]
  end
  subgraph HA["Home Assistant (public HTTPS)"]
    UI["/heatwise/ web UI + service worker"]
    AUTHZ["/auth/* + auth_oidc"]
    WH["/api/webhook/&lt;device webhook ID&gt;"]
    VER["API version endpoint"]
  end
  IDP["Authentik (IdP origin)"]
  PLAY["Play services<br/>GeofencingClient"]

  ACT --> NAV
  ACT <--> BR
  BR <-->|"access tokens (top frame only)"| LOGIN
  ACT -- "HTTPS (WebView)" --> UI
  LOGIN -- "Auth Tab: /auth/authorize; native: /auth/token, /auth/revoke" --> AUTHZ
  AUTHZ -. "redirect (in the browser)" .-> IDP
  PLAY -- "transition broadcast" --> GM
  GM --> RSM --> EQ
  EQ --> SIG
  CMD --> SIG
  SIG -- "signed POST" --> WH
  TILE --> CMD
  WID --> CMD
  NOTI --> CMD
  QR --> CFG
  CFG --> GM
  HS --> VER
  WH -- "JSON response (+config, +state)" --> EQ
  HS -- "status: still paired?" --> SIG
```

| Component | Responsibility |
|---|---|
| **MainActivity / WebView** | Hosts the web UI. The web UI holds only short-lived HA access tokens, in JavaScript memory, obtained from the native login component over the bridge; it never stores HA tokens in WebView `localStorage` and never touches HA's `hassTokens` (see [Login in the browser](#login-in-the-browser), [05](05-web-ui.md#authentication-in-the-ui)). |
| **Native login** | Runs the HA login in an Auth Tab (Custom Tab fallback), exchanges the code, keeps the refresh token encrypted, refreshes and revokes. See [Login in the browser](#login-in-the-browser). |
| **Navigation policy** | Keeps navigation on the HA origin. Opens everything else in the system browser (see [Navigation policy](#navigation-policy)). |
| **JS bridge** | A narrow message channel between the web UI and native code (see [JS bridge](#js-bridge)). |
| **GeofenceManager** | Registers and re-registers ring fences with Google Play services' `GeofencingClient`. Receives transitions. See [Geofencing design](#geofencing-design). |
| **Ring state machine** | Turns raw ENTER/EXIT callbacks into settled per-ring states and decides when a transition event is emitted (exit dwell, de-duplication). |
| **EventQueue** | Persists transition events and status messages and delivers them in order with retry. See [Event queue](#event-queue). |
| **Action sender** | Sends tile, widget and notification `action` messages immediately, with no retry. See [Native control channel](#native-control-channel). |
| **Signer** | Signs every webhook request with the per-device Keystore HMAC key according to [07](07-auth-and-networking.md#webhook-hmac-signing). Verifies signed responses. |
| **Pairing + config store** | Base URL, webhook ID, device ID, key ID, ring configuration, the encrypted HA refresh token and last handshake result. Excluded from backup (see [Secure storage](#secure-storage)). |
| **QR scanner** | Scans the pairing QR. ZXing, with a "Paste pairing text" fallback (see [QR content](#qr-content)). |
| **TileService, Widget, Notifications** | Native extras (see [Native extras](#native-extras)). |
| **Version handshake** | Calls the API version endpoint (see [Version handshake (client)](#version-handshake-client)). |

### WebView settings

| Setting / callback | Required value | Reason and status |
|---|---|---|
| JavaScript | Enabled | Off by default. Verified ([WebSettings][websettings], accessed 2026-11-21). |
| DOM storage | **Enabled** | `setDomStorageEnabled` defaults to `false`. Without it the web UI's `localStorage` (non-secret UI state, [05](05-web-ui.md#authentication-in-the-ui)) does not work. In the wrapper no HA token is kept there. Verified ([WebSettings][websettings], accessed 2026-11-21). |
| File access | Off (default for API 30+ targets) | Not needed. Verified ([WebSettings][websettings], accessed 2026-11-21). |
| Mixed content | Never allowed (default for API 21+ targets) | HTTPS only. Verified ([WebSettings][websettings], accessed 2026-11-21). |
| Cookies | First-party accepted (default). Third-party off (default for API 21+ targets) | The login runs in the browser, so the `auth_oidc` state cookie and the Authentik session live in the browser, not the WebView. HA OAuth itself uses no cookies. Verified ([HA auth component][ha-auth], accessed 2026-11-21). Cookie defaults: Verified ([CookieManager][cookies], accessed 2026-11-21). |
| `localStorage` persistence across app restarts | Relied upon for non-secret UI state only | The HA login survives restarts through the native refresh token, not through `localStorage`. Persistence itself is not stated explicitly in primary docs (**Unverified**, searched WebView and WebStorage reference) and is a prototype case in [OQ-034](open-questions.md#oq-034). |
| TLS errors | `onReceivedSslError` → always `cancel()`, never proceed, never prompt | Verified ([WebViewClient][webviewclient], accessed 2026-11-21). Show a native "Certificate problem" screen that explains private-CA setup. |
| File chooser | Implement `onShowFileChooser` | Default behaviour cancels all file requests, which would break JSON import. Verified ([WebChromeClient][chromeclient], accessed 2026-11-21). |
| Web permission requests | Leave `onPermissionRequest` denied (default) | The web UI needs no camera, microphone or location. Verified default ([WebChromeClient][chromeclient], accessed 2026-11-21). |
| Renderer crash | Handle `onRenderProcessGone` by recreating the WebView | Verified ([Manage WebView objects][manage-webview], accessed 2026-11-21). |
| Safe Browsing / metrics | Safe Browsing left on (default). Opt out of WebView metrics via the manifest meta-data | Verified ([Manage WebView objects][manage-webview], accessed 2026-11-21). |
| User agent | Append ` HeatingAndroid/<versionName>` (**Design proposal**) | Lets the web UI detect the wrapper even before the bridge answers, so it uses the bridge for login instead of running OAuth itself. `auth_oidc` decides "mobile vs desktop" from the `client_id` prefix `https://home-assistant.io/`, not from the user agent. Verified ([auth_oidc welcome.py][oidc-welcome], accessed 2026-11-21). |
| JSON export (downloads) | Provide export through the bridge (`save_file`) into the Storage Access Framework (**Design proposal**) | How WebView handles `blob:` downloads without an app-provided handler was not researched (**Unverified**). A bridge message avoids depending on it. |

### Service worker

- The web UI's versioned service-worker cache ([DC-7](design-constraints.md#dc-7); strategy in [05](05-web-ui.md#service-worker)) **must** work inside the WebView, so that the web UI shows its last-known read-only state when HA is unreachable.
- `ServiceWorkerController` (API 24+) manages service workers in WebView and allows an optional `ServiceWorkerClient`. Verified ([ServiceWorkerController][swc], accessed 2026-11-21). Full cache-behaviour parity with Chrome: **Unverified**. It must be tested on the prototype (install, update on next load, offline start).
- The wrapper **should not** intercept service-worker requests. It needs no `ServiceWorkerClient` override.
- If the WebView cannot load anything (first launch without a cached shell, DNS failure), the wrapper **must** show a native offline screen with "Retry" and the base URL, instead of the WebView error page.

### Navigation policy

`shouldOverrideUrlLoading` decides top-level navigations. It is **not** called for `loadUrl()` navigations or for POST requests. Google advises allow-listing scheme and host and opening other links in the browser. Verified ([WebViewClient][webviewclient], [Insecure WebView native bridges][bridges], accessed 2026-11-21).

| Target | Behaviour |
|---|---|
| Same origin as the paired base URL (scheme + host + port match exactly), except `/auth/authorize` | Load in the WebView. |
| `<base URL>/auth/authorize` | Do not load. Start the native login instead ([Login in the browser](#login-in-the-browser)). |
| `https:` on any other origin, including the IdP (Authentik) | Open in the system browser (`ACTION_VIEW`). Never load in the WebView. |
| `http:` (any origin) | Block. Show "Insecure link blocked". |
| `intent:`, `market:`, `tel:`, `mailto:` and other schemes | Hand to the system only after showing the target. Never auto-launch from a redirect. |
| `javascript:` / `data:` / `file:` top-level | Block. |

- The HA login never runs in the WebView, so no identity-provider origin is allow-listed and the app needs no list of IdP origins (the earlier `idp_origins` field is gone from the QR and the ring configuration). This also avoids Google's block on OAuth in embedded WebViews (`disallowed_useragent`) if Authentik federates to Google. Verified ([Google OAuth in embedded webviews][google-webview], accessed 2026-11-21).

### JS bridge

- Any bridge between the web UI and native code **must** use `WebViewCompat.addWebMessageListener(webView, name, allowedOriginRules, listener)` with `allowedOriginRules` set to exactly the paired HA origin. That API injects the bridge only into frames whose origin matches. Verified ([WebViewCompat][webviewcompat], accessed 2026-11-21).
- `addJavascriptInterface` **must not** be used. It injects into every frame with no origin check. Verified ([Insecure WebView native bridges][bridges], accessed 2026-11-21). The 2026 Companion-app advisory GHSA-7jp2-p2fw-mgvf (CVE-2026-44698, High) showed that this pattern let cross-origin iframes (such as Webpage cards) steal access tokens. Verified ([GHSA-7jp2-p2fw-mgvf][ghsa-bridge], accessed 2026-11-21).
- The bridge **must never** carry the webhook keys (`K`, `K_p`), the webhook ID or the HA refresh token in either direction. The only secret it carries is a short-lived HA access token, native → JS, in reply to `get_external_auth` from the **top-level frame** of the paired HA origin ([07 AL-3](07-auth-and-networking.md#android-app-login-browser-login)). Whether the listener reliably reports the main frame is **Unverified** and a prototype case ([OQ-034](open-questions.md#oq-034)). All input from JS **must** be validated as untrusted. An XSS anywhere on the HA origin can post bridge messages (see [07 threat model](07-auth-and-networking.md#threat-model)).

| Message (**Design proposal**) | Direction | Content | Notes |
|---|---|---|---|
| `get_external_auth` | JS → native → reply | Request: `force_refresh` (bool). Reply: `access_token`, `expires_in`, or `signed_in: false` | Named after HA's external-auth callbacks ([HA external auth][ext-auth], accessed 2026-11-21). Answered only for the top-level frame. If no refresh token exists, native code starts the browser login and replies when it completes. The web UI keeps the token in memory only. |
| `revoke_external_auth` | JS → native | — | Sign-out from the web UI. Native code revokes and deletes the refresh token ([Login in the browser](#login-in-the-browser)). |
| `app_info` | JS → native → reply | Reply: `app_version`, supported API range, `paired` (bool), `device_id`, `signed_in` (bool), geofencing availability (`play` / `none`, with reason `play_services_missing`), permission checklist summary, last handshake result | Lets the web UI show "This phone" in Paired devices and show native status. `device_id` is not secret. |
| `open_native` | JS → native | `screen`: `permissions`, `pairing`, `geofence_status` | Opens native screens from web settings. |
| `save_file` | JS → native | `filename`, `mime`, `content` (≤ 5 MB) | JSON export through the Storage Access Framework. |
| `state_snapshot` | JS → native | The compact `state` object of [04 – Webhook endpoint](04-ha-integration.md#handler-pipeline): `{global_mode, as_of, rooms: [{room_id, name, current_temperature, effective_target, heating, override_label_key}]}` | Refreshes the widget and tile while the app is open. Same shape as the `state` in signed webhook responses, so native code has one parser. Display only: native code never acts on it. A spoofed snapshot can only mislead the widget until the next signed state read. |
| `pairing_changed` | native → JS | `paired`, `device_id` | Tells the web UI to refresh its Paired devices view after pairing or revoke. |

### Network security configuration

| Rule | Value | Status |
|---|---|---|
| Cleartext | **Off.** The pairing flow **must** reject `http://` base URLs. HA is publicly reachable over HTTPS ([DC-6](design-constraints.md#dc-6)). | Cleartext is disabled by default for API 28+ targets. Verified ([Network security config][nsc], accessed 2026-11-21). |
| Trust anchors | `system` + `user` in `base-config` | Since API 24, apps trust only system CAs unless the config adds `user`. Verified ([Network security config][nsc], accessed 2026-11-21). Self-hosters with a private CA opt in by installing their root CA on the phone. The HA Companion app ships the same `system` + `user` config. Verified ([HA Companion NSC][ha-nsc], accessed 2026-11-21). Whether Chromium WebView honours NSC user anchors in every case: **Unverified**. Test with a private CA. |
| Pinning | None | Every user's HA has a different, often rotating certificate, so pins cannot ship in the APK. Without a backup pin a key change would break connectivity. Verified ([Network security config][nsc], accessed 2026-11-21). |
| Certificate Transparency | Default (on for API 37+ targets). Skipped automatically for `user`/inline anchors, and can be opted out per domain or globally. Heatwise does not opt out. | Verified ([Network security config][nsc], [Android 17 changes, targeting 37][a17-target], accessed 2026-11-21). **Private-CA note:** a self-hoster with a private CA **should** install its root as a user CA on the phone, which both makes it trusted (`user` anchors) and skips CT. A private CA trusted another way (for example added to the system store on a rooted or managed phone) would be subject to CT and is unsupported (consequence derived from the facts above, not tested). |
| Local network (Android 17) | For API 37+ targets, connections to RFC1918, link-local or CGNAT addresses on Wi-Fi/Ethernet, or to `.local` names, need the `ACCESS_LOCAL_NETWORK` runtime permission. WebView inherits the grant. VPN interfaces are excluded. Below 37 it is implicitly granted. | Verified ([Local network permission][lnp], accessed 2026-11-21). |

> **Decided ([OQ-042](open-questions.md#oq-042), 2026-11-21):** The app targets **API 37** now. It requests `ACCESS_LOCAL_NETWORK` at runtime when the base URL resolves to a private address, at pairing and on network change, with a clear error if denied, and follows the Certificate Transparency note above.

Local network rules for the API 37 target:

- **LN-1** The app **must** resolve the base URL host at pairing (before `pair_confirm`) and on every network change. If it resolves to an RFC1918, link-local or CGNAT address, or is a `.local` name, and `ACCESS_LOCAL_NETWORK` is not granted, the app **must** explain why ("Your Home Assistant is on your home network. Allow local network access to reach it.") and request the permission.
- **LN-2** If the permission is denied, the app **must** show a clear error on the pairing screen or as a banner ("Can't reach Home Assistant on your home network: local network access is off"), with a button to the app's settings, instead of letting connections time out silently. Geofence events stay queued; nothing is treated as revocation.
- **LN-3** When the base URL resolves only to public addresses, the app **must not** ask for the permission.

### Login in the browser

<a id="login-inside-the-webview"></a>

> **Decided ([OQ-038](open-questions.md#oq-038), 2026-11-21):** Login runs in an Auth Tab (Custom Tab fallback) against HA's `/auth/authorize`. Native code exchanges the code, keeps the HA refresh token encrypted with a Keystore key, and hands access tokens to the WebView UI over the origin-restricted, top-frame-only bridge; the refresh token never enters the WebView. Tile, widget and notifications still use only the signed webhook. [DC-6](design-constraints.md#dc-6) is amended accordingly. Security rules (AL-1 to AL-6), the open `client_id`/`redirect_uri` choice and the security consequence are owned by [07 – Android app login](07-auth-and-networking.md#android-app-login-browser-login).

Client steps:

1. **Start.** After pairing (the base URL comes from the QR), or whenever the web UI asks for a token through `get_external_auth` and no refresh token exists, native code opens an **Auth Tab** (Chrome 137+, `androidx.browser` 1.9.0), or a Custom Tab on other browsers, at `<base URL>/auth/authorize` with the app's own `client_id`, its `redirect_uri`, a fresh `state` and a PKCE `S256` challenge. Auth Tab facts: Verified ([Auth Tab][authtab], accessed 2026-11-21).
2. **Login.** `auth_oidc` treats the app as a desktop client and redirects to Authentik inside the browser. The user signs in there (password, TOTP, or a passkey, which works because this is the real browser; expected, to be confirmed in the prototype). HA then issues a normal auth code to the `redirect_uri`. Verified from source, not run end to end ([auth_oidc welcome.py][oidc-welcome], [auth_oidc provider.py][oidc-provider], accessed 2026-11-21).
3. **Code.** The Auth Tab returns the redirect to the app. Native code checks `state` and exchanges the code and verifier at `<base URL>/auth/token`.
4. **Store.** Native code encrypts the refresh token with a non-exportable Keystore AES-GCM key and stores it in no-backup storage ([Secure storage](#secure-storage)). The access token stays in native memory.
5. **Hand over.** The WebView UI asks for tokens with `get_external_auth` and uses them with `home-assistant-js-websocket` through an external-auth object (HA's own frontend uses the same pattern, [HA external auth][ext-auth], accessed 2026-11-21). Before an access token expires (30 min), the UI asks again and native code refreshes it at `/auth/token`. Authentik is not contacted again until a new login is needed ([DC-6](design-constraints.md#dc-6)). The web-UI side of wrapper mode is described in [05 – Authentication in the UI](05-web-ui.md#authentication-in-the-ui).
6. **Sign-out and unpair.** Sign-out (web UI `revoke_external_auth` or native settings), "Forget pairing" and the **Revoked** state ([Revocation](#revocation)) revoke the refresh token at `/auth/revoke` and delete it. If HA is unreachable, the token is kept only to retry the revoke and is no longer used.

- `client_id` and `redirect_uri` are **Unverified**: either a custom-scheme `redirect_uri` declared with `<link rel="redirect_uri">` on an https `client_id` page served by the integration, or an App Link on the HA host (which would need Digital Asset Links there). Whether HA's IndieAuth checks accept the custom-scheme variant is the key open point ([07 – Android app login](07-auth-and-networking.md#android-app-login-browser-login)). A prototype test **must** settle it. Like the other prototype cases tracked in [OQ-034](open-questions.md#oq-034), it runs during MVP development and must pass, with its result logged, before the first release that relies on it (the P2 Android app).
- `auth_oidc` binds login state to the client IP. A phone switching between Wi-Fi and mobile data during a login may need to retry. Verified from source, Medium ([auth_oidc provider.py][oidc-provider], accessed 2026-11-21). The native login screen shows a "Try again" action when the flow fails or is cancelled.
- Tile, widget and notification code **never** uses the refresh token or access tokens ([Native control channel](#native-control-channel)).
- Earlier versions of this design ran the login inside the WebView. Passkeys there would have needed `androidx.webkit` WebAuthn support, Credential Manager and an `assetlinks.json` for this app on the user's Authentik host (Verified, [Credential Manager for WebView][cm-webview], accessed 2026-11-21). The browser login removes that limitation, so no asset-links file is needed on the Authentik host.

---

## Geofencing design

### Rings

The Android app registers fences for exactly two **rings** around one home ([DC-5](design-constraints.md#dc-5), [ADR-008](adr/ADR-008-two-ring-geofencing.md)):

| Ring | Purpose | Radius (Design proposal) | Exit dwell delay (Design proposal) |
|---|---|---|---|
| **Approach ring** | Triggers preheat on the way home ([09 – Preheat](09-control-logic.md#preheat)) | Default **5 km**. Configurable **2–20 km** (decided, see below). Must be at least 1 km larger than the home exit fence. | Default 0 (exit sent immediately). Configurable 0–30 min. |
| **Home ring** | Decides home/away for this phone ([09 – Presence and away](09-control-logic.md#presence-and-away)) | Default **200 m**. Minimum **150 m**, maximum 1 000 m. Optional hysteresis margin, default **150 m** (0 disables). | Default **5 min**. Configurable 0–30 min. |

- Google recommends a minimum geofence radius of 100–150 m. Wi-Fi location accuracy is usually 20–50 m, but without Wi-Fi it can be several hundred metres to several kilometres. Verified ([Create and monitor geofences][geo], accessed 2026-11-21). The 150 m minimum and 200 m default follow from that.
- The app **must** request only `ENTER` and `EXIT` transitions and **must never** send continuous location. The only location-derived data that leaves the phone is the transition event (ring, enter/exit, time, optional accuracy in metres). Coordinates never leave the phone. The `status` message carries **no** ring state: a resync after re-registration is reported as a normal `geofence` transition with `origin: "resync"` ([Ring state machine](#ring-state-machine-per-phone-per-ring)).
- Budget: at most 3 fences (approach, home-enter, home-exit), far below the limit of 100 geofences per app and device user. Verified ([Create and monitor geofences][geo], accessed 2026-11-21).
- Fences **must** be registered with `NEVER_EXPIRE` (the default). Verified ([Geofence.Builder][gbuilder], accessed 2026-11-21).
- The transition `PendingIntent` **must** be explicit (targeting the app's own receiver), with `FLAG_UPDATE_CURRENT` and, on Android 12+, `FLAG_MUTABLE`. Verified ([Create and monitor geofences][geo], [Android 14 changes, targeting 14][a14-target], accessed 2026-11-21). The handler is a `BroadcastReceiver`, never an activity. Verified ([Create and monitor geofences][geo], accessed 2026-11-21).
- `setNotificationResponsiveness` **should** be 0 (default) for both rings. Larger values save power but cost lead time on the approach ring, and small values do not guarantee faster alerts. Verified ([Create and monitor geofences][geo], [Geofence.Builder][gbuilder], accessed 2026-11-21).

> **Decided ([OQ-036](open-questions.md#oq-036), 2026-11-21):** The approach ring defaults to **5 km** and is configurable **2–20 km**; approach-triggered preheat is best effort ([09 – Preheat](09-control-logic.md#preheat)).

Reason: geofence alert latency is usually under 2 min, about 2–3 min under Android 8+ background limits, and up to about 6 min after a long stationary period ([Create and monitor geofences][geo], [Background location limits][bgloc-limits], accessed 2026-11-21). At urban driving speed a 2 km ring may fire only a few minutes before arrival, which is too little lead for radiator preheat.

### Exit dwell delay and hysteresis

The Geofencing API has `ENTER`, `EXIT` and `DWELL`. `setLoiteringDelay` applies only to `DWELL`, which fires after the device has stayed *inside*. There is **no native exit-dwell**. Verified ([Create and monitor geofences][geo], [Geofence.Builder][gbuilder], accessed 2026-11-21). The dwell delay on exit ([DC-5](design-constraints.md#dc-5)) is therefore implemented on the phone with two complementary mechanisms:

1. **Delayed confirmation (required).** On `EXIT` of the home ring, the app records `exit_at` (the transition time) and enqueues a unique delayed job `home-exit-confirm` with an initial delay equal to the dwell delay and policy `REPLACE`. On `ENTER` before the job runs, the app cancels it by name and sends nothing. When the job runs and the ring is still in `ExitPending`, the app emits an `exit` event with `occurred_at = exit_at` and `confirmed_at = now`. Initial delay, unique work and cancel-by-name are standard WorkManager features. Verified ([WorkManager: define work][wm-define], [WorkManager: manage work][wm-manage], accessed 2026-11-21).
   - In Doze, jobs wait for a maintenance window, so the effective dwell can be longer than configured. Verified ([Doze and App Standby][doze], accessed 2026-11-21). This is acceptable: a late "away" is safer than a false one.
2. **Hysteresis (optional, on by default).** The home ring uses two fences: **home-enter** (radius R) produces `ENTER`, and **home-exit** (radius R + margin) produces `EXIT`. `EXIT` of the smaller fence and `ENTER` of the larger fence are ignored. This uses only documented ENTER/EXIT semantics ([Create and monitor geofences][geo], accessed 2026-11-21). With margin 0, one fence serves both.

The dwell delay delays the *report*; it does not change `occurred_at`. How the server combines `occurred_at`, `confirmed_at` and its own staleness thresholds is defined in [09 – Presence and away](09-control-logic.md#presence-and-away).

### Ring state machine (per phone, per ring)

Each ring keeps a persisted **settled state** and a persisted **last reported state** (the last state for which an event was emitted). An event is emitted only when a newly settled state differs from the last reported state. This removes duplicate `ENTER` events after re-registration (`INITIAL_TRIGGER_ENTER`) and jitter across the dwell window.

```mermaid
stateDiagram-v2
    [*] --> Unknown: fences registered (pairing, boot, re-registration)
    Unknown --> Inside: INITIAL_TRIGGER_ENTER or ENTER within 2 min, or else the single resync fix says inside / emit enter (origin=resync) only if last reported != inside
    Unknown --> Outside: no ENTER within 2 min and the single resync fix says outside / emit exit (origin=resync) only if last reported == inside
    Unknown --> ExitPending: EXIT / start dwell job
    Inside --> ExitPending: EXIT of exit fence / record exit_at, start dwell job
    ExitPending --> Inside: ENTER before dwell elapses / cancel job, no event
    ExitPending --> Outside: dwell job runs / emit exit (occurred_at = exit_at)
    Outside --> Inside: ENTER / emit enter
    Inside --> Inside: duplicate ENTER / ignore
    Outside --> Outside: duplicate EXIT / ignore
    Inside --> Unknown: fences lost (GEOFENCE_NOT_AVAILABLE, permission revoked)
    Outside --> Unknown: fences lost
    ExitPending --> Unknown: fences lost / cancel job
```

- The approach ring uses the same machine. With its default dwell of 0, `ExitPending` passes straight to `Outside`.
- **Resync after re-registration (Design proposal).** Fences are registered with `INITIAL_TRIGGER_ENTER`, which fires `ENTER` if the device is already inside when the fence is added. Verified ([Create and monitor geofences][geo], accessed 2026-11-21). If no initial `ENTER` arrives within 2 minutes of registration, the app takes **one** on-device location fix (never sent) to decide between `Inside` and `Outside`. Whether the settled state comes from the initial `ENTER` or from that fix, the app emits an event with `origin = "resync"` only if it differs from the last reported state; otherwise nothing is sent. This closes the gap where the phone left home while fences were down. It is a single fix, not continuous location, and nothing but the resulting transition leaves the phone.
- **Server side.** While fences are down the phone reports `geofencing = unavailable` in `status`, and the integration sets the phone's presence to `unknown`. On the phone's next healthy `status`, the integration returns it to the state of its last applied event; any transition missed meanwhile arrives as a `geofence` event with `origin = "resync"` ([09 – Other inputs](09-control-logic.md#other-inputs)). `status` itself carries no ring state.
- Ring state and the pending dwell job are persisted, so a process kill does not lose them. WorkManager work survives reboot ([WorkManager: define work][wm-define], accessed 2026-11-21). After a reboot fences are re-registered and the machine resyncs.

### Re-registration triggers

| Trigger | Action | Status |
|---|---|---|
| Device reboot | `BOOT_COMPLETED` receiver re-registers all fences | Fences are lost on reboot. Verified ([Create and monitor geofences][geo], accessed 2026-11-21). |
| App reinstall or app data cleared | Pairing is gone too, so the user must re-pair (see [Pairing](#pairing)) | Fences lost. Verified ([Create and monitor geofences][geo], accessed 2026-11-21). |
| Google Play services data cleared | No broadcast is relied on. Covered by re-registration on app start and by the daily safety net | Fences lost. Verified ([Create and monitor geofences][geo], accessed 2026-11-21). |
| `GEOFENCE_NOT_AVAILABLE` (1000) | Ring states → `Unknown`, status message `geofencing = unavailable`, service notification. Re-register when location comes back on | Returned when device location is off or, on Android 9+, when Location Accuracy is off. Verified ([GeofenceStatusCodes][gstatus], [Create and monitor geofences][geo], accessed 2026-11-21). |
| Location turned back on | Listen for the location mode/providers change broadcast and re-register | The exact broadcast to use is **Unverified** (not covered by the research). Must be confirmed in implementation. |
| App update | `MY_PACKAGE_REPLACED` receiver re-registers (cheap insurance) | App update is **not** listed as clearing fences ([Create and monitor geofences][geo], accessed 2026-11-21). |
| App start / process start | Re-register (idempotent) | Recommendation. |
| Ring configuration changed, pairing, re-pairing | Re-register with the new parameters | — |
| Daily safety net | The periodic status job re-registers once per 24 h | Adding fences too often returns `GEOFENCE_REQUEST_TOO_FREQUENT` (1005). Verified ([GeofenceStatusCodes][gstatus], accessed 2026-11-21). The exact rate threshold is **Unverified**. Once a day is expected to be safe. |
| Play services upgrade or restart, location process crash | Nothing (restored automatically) | Verified ([Create and monitor geofences][geo], accessed 2026-11-21). |

Other relevant facts:

- On most devices the geofence service uses **network location** only. With Wi-Fi off, alerts may never arrive. Wi-Fi scan-only mode helps, and with no data connection alerts might not be generated. Verified ([Create and monitor geofences][geo], accessed 2026-11-21). The permission checklist therefore shows Location Accuracy and Wi-Fi scanning (see [Permissions](#permissions)).
- Doze suspends Wi-Fi scans and network access, so alerts can be delayed while the phone is stationary. Verified ([Doze and App Standby][doze], accessed 2026-11-21) for Doze rules. The effect on geofencing is an inference. Deep Doze needs the phone to be stationary, which is rare while travelling home.
- From Android 12, `PowerManager.getLocationPowerSaveMode()` reports the OEM's Battery Saver location policy. Verified ([PowerManager][powermgr], accessed 2026-11-21). Its effect on Play-services geofencing is **Unverified**. The app **should** show a warning when the mode is `ALL_DISABLED_WHEN_SCREEN_OFF` or `FOREGROUND_ONLY` while Battery Saver is on.

**Device testing.** The device-dependent behaviours in this document (the Battery Saver location warning, re-registration including the daily safety net, the HMAC key import and its AES-GCM fallback in [Secure storage](#secure-storage), the backup and device-transfer exclusion, and OEM background killing, [Permissions](#permissions)) are tested on **one non-Pixel OEM phone**. Other device classes are **not tested**; this is a documented known gap. De-Googled phones are not tested, because geofencing is unsupported on them ([Google Play services requirement](#google-play-services-requirement)).

> **Decided ([OQ-049](open-questions.md#oq-049), 2026-11-22):** the test matrix covers one non-Pixel OEM phone. The device-dependent behaviours are tested on that phone, and the other device classes are an untested gap, documented as such.

<a id="geofence-provider-abstraction"></a>

### Google Play services requirement

> **Decided ([OQ-035](open-questions.md#oq-035), 2026-11-21):** Geofencing requires Google Play services. Without it the app still works (WebView UI, manual control, tile, widget), but geofencing is unavailable and the app says so. No second geofencing provider is specified.

- `GeofencingClient` (Google Play services) is the only geofencing engine ([DC-5](design-constraints.md#dc-5) specifies Android's Geofencing API). `GeofenceManager` **may** keep an internal interface around it, but no alternative provider is part of the product.
- The app **must** detect at runtime whether Play services and its geofencing API are available. If not, it **must** show "Geofencing needs Google Play services" on the native status checklist and in onboarding, skip the location permission steps, report `geofencing: unavailable` with reason `play_services_missing` in `status` ([Webhook message types](#webhook-message-types)), and contribute no presence. Everything else keeps working.
- Phones without Play services, including microG and other de-Googled setups, are **unsupported for geofencing**. microG lists Geofencing as "None" ([microG implementation status][microg], accessed 2026-11-21). On GrapheneOS, Play APIs exist only with sandboxed Google Play, and whether geofencing works there is **Unverified** ([GrapheneOS usage guide][graphene], accessed 2026-11-21); if the API reports itself available, the app uses it like any other Play device. HA's own Companion "minimal" flavour also drops location presence ([HA Android app flavors][ha-flavors], accessed 2026-11-21).
- Rejected alternative: Android's built-in `LocationManager.addProximityAlert`, because background checks are throttled to about one per **30 min** by default. Verified ([LocationManager][locmgr], [AOSP SystemSettingsHelper][aosp-settings], accessed 2026-11-21).

### Ring configuration delivery

**Design proposal.**

- The admin configures the rings in the web UI (Settings → Presence: centre, default HA's configured home location and editable as latitude/longitude, with no map tiles because the web UI makes no third-party requests ([05 – S-05 Settings](05-web-ui.md#s-05-settings)); approach radius, home radius, hysteresis margin, exit dwell delay). The integration stores them in the Store ([04 – `settings` object](04-ha-integration.md#settings-object), `presence.rings.*`) with a monotonically increasing `config_version`. The rings are the same for all paired devices of one home.
- The configuration reaches the phone **only through responses to its own signed webhook requests**, after the response signature is verified ([07 – Response signing](07-auth-and-networking.md#response-signing)), never through the JS bridge. A same-origin XSS must not be able to move a phone's fences.
  - The response to `pair_confirm` contains the full configuration.
  - Every response to a signed request carries `config_version`. If it is newer than the stored one, the app sends a `status` message (whose response contains the full configuration) and re-registers the fences with the result.
- Ring centre coordinates flow **server → phone only**. The phone never sends coordinates back.
- The app **must** clamp received values to the client bounds in [Rings](#rings) and report clamping in its next `status` message.

Example configuration object (inside a webhook response):

```json
{
  "config_version": 7,
  "home": { "lat": 52.3702, "lon": 4.8952 },
  "approach_radius_m": 5000,
  "home_radius_m": 200,
  "home_hysteresis_m": 150,
  "home_exit_dwell_s": 300,
  "approach_exit_dwell_s": 0,
  "status_interval_s": 43200
}
```

---

## Geofence event payload

This section is the **single definition** of the transition event body and the other webhook message bodies. The HMAC envelope (headers, canonical string, key ID, timestamp window, nonce) is owned by [07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing). How the integration treats stale or out-of-order events is owned by [09 – Presence and away](09-control-logic.md#presence-and-away). The webhook registration and handler belong to [04 – Webhook endpoint](04-ha-integration.md#webhook-endpoint).

### Transition event (`type = "geofence"`)

```json
{
  "type": "geofence",
  "api_version": 3,
  "event_id": "0b6f3c1e-8f0a-4d7e-9a51-3c2b7e0d9f12",
  "device_id": "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77",
  "seq": 42,
  "ring": "home",
  "transition": "exit",
  "origin": "transition",
  "occurred_at": "2026-11-21T07:42:10.512Z",
  "confirmed_at": "2026-11-21T07:47:15.020Z",
  "sent_at": "2026-11-21T07:47:16.004Z",
  "app_version": "1.2.0",
  "provider": "play",
  "accuracy_m": 35
}
```

| Field | Type | Required | Meaning |
|---|---|---|---|
| `type` | string | yes | Always `"geofence"`. |
| `api_version` | integer | yes | The **negotiated** contract version that the body conforms to: min(app `api_version`, integration `api_version`) from the last successful handshake ([11 – Compatibility rule](11-updates-and-versioning.md#compatibility-rule)). The body **must** use that version's schema. The version request itself still sends the app's own `api_version` ([Version handshake (client)](#version-handshake-client)). |
| `event_id` | UUID v4 string | yes | Created once when the event is created. Unchanged across retries. **Idempotency key**: the integration must treat a repeated `event_id` as a duplicate. Separate from the per-request nonce in [07](07-auth-and-networking.md#webhook-hmac-signing). |
| `device_id` | UUID string | yes | The paired device's ID from the QR. Must match the device bound to the webhook ID. Not secret. |
| `seq` | integer | yes (**Design proposal**) | Per-device counter, incremented for each emitted event, persisted on the phone. Lets the server detect gaps and order events with equal timestamps. Resets only on re-pairing. |
| `ring` | enum | yes | `"approach"` or `"home"`. |
| `transition` | enum | yes | `"enter"` or `"exit"`. |
| `origin` | enum | no, default `"transition"` (**Design proposal**) | `"transition"` for a geofence callback. `"resync"` when re-registration found a state that differs from the last reported one (see [Ring state machine](#ring-state-machine-per-phone-per-ring)). |
| `occurred_at` | string, UTC ISO-8601 with `Z` | yes | **Device wall-clock time of the transition** (for home exits, the original `EXIT` time, not the dwell confirmation time). Used by the server's staleness rule. |
| `confirmed_at` | string, UTC ISO-8601 | only for exits that went through a dwell delay | When the dwell job confirmed the exit. |
| `sent_at` | string, UTC ISO-8601 | yes | Device time when this request was signed and sent. Re-set on every retry. Lets the server estimate clock skew (receive time − `sent_at`) and correct `occurred_at`. Rules in [09](09-control-logic.md#presence-and-away). |
| `app_version` | string | yes | Android `versionName`, e.g. `"1.2.0"`. |
| `provider` | enum | no | Always `"play"` in `api_version` 1 (Google Play services is required, [Google Play services requirement](#google-play-services-requirement)). Kept so a later contract version can name another engine without a new required field. |
| `accuracy_m` | number | no | Horizontal accuracy in metres of the location that triggered the transition, if the provider reports one. The coordinates themselves are discarded on the phone. |

Rules:

- The body **must not** contain coordinates, addresses, Wi-Fi SSIDs, cell IDs or any other location data.
- Bodies **must** be UTF-8 JSON and under 2 KB. HA defines a 64 KiB maximum unauthenticated body size; where it is enforced is **Unverified** ([HA http const.py][ha-http-const], accessed 2026-11-21).
- All timestamps **must** be UTC with a `Z` suffix and millisecond precision.
- The integration **should** ignore unknown fields, so minor API versions can add optional fields (see [11](11-updates-and-versioning.md#api-compatibility-handshake)).

### Webhook message types

Each paired device has exactly **one** HA webhook, which accepts **POST only** and is not `local_only` (registration owned by [04 – Webhook endpoint](04-ha-integration.md#webhook-endpoint)). The JSON body's `type` field selects the message. All messages share the common fields `type`, `api_version`, `device_id`, `sent_at`, `app_version` and an ID (`event_id` for `geofence`, `message_id` for the others). Every body is signed per [07](07-auth-and-networking.md#webhook-hmac-signing). This document owns all four body schemas.

| `type` | Queued? | Purpose | Extra fields | Status |
|---|---|---|---|---|
| `pair_confirm` | No. Sent while the user is on the pairing screen. Signed with the pairing key `K_p`. The app may retry it with the **same `message_id`** until it gets a signed answer or the pairing expires. | Moves the device to `confirming`; the signed response delivers the long-term `key` and `kid` ([Pairing flow](#pairing-flow)) | `device_label` (e.g. "Pixel 9", editable), `android_sdk`, `provider`, `capabilities` (`["geofence","tile","widget","notifications"]`) | Type pinned. Fields: design proposal |
| `geofence` | **Yes**, [event queue](#event-queue) | Transition event | See above | Decided ([DC-5](design-constraints.md#dc-5)) |
| `action` | **Never** | Immediate control from tile, widget or notification | See [Native control channel](#native-control-channel) | Decided ([OQ-004](open-questions.md#oq-004)) |
| `status` | Not queued as such. Sent right after `K` is stored at pairing (this activates the device), on app start/resume, by the heartbeat worker and after suspicious responses. At most one in flight; a newer one replaces an unsent one. | "Am I still paired?" check, geofencing health report, and fetch of ring configuration and compact state | `geofencing` (`active` / `unavailable`), `provider` (`play` / `none`), `reasons` (e.g. `play_services_missing`, `location_off`, `background_location_missing`, `precise_location_missing`, `battery_saver_location_off`, `local_network_denied`, `config_clamped`; reasons may accompany `active` as warnings), `config_version`, `dropped_events`, `want` (subset of `["config","state"]`). No ring state and no location data. | Type pinned. Fields: design proposal |

**Why `status`.** HA answers **unknown webhook IDs with an empty HTTP 200** ("to not give away if a hook exists"), and every exception raised in a handler is also turned into a 200. Verified ([HA webhook component][ha-webhook], [HA webhook component (ha-internals)][ha-webhook-blob], accessed 2026-11-21). So a plain response proves nothing. `status` is the single mechanism for the pairing check: the app asks "am I still paired?". A validly signed JSON response for its own `device_id` with `paired: true` means "yes", a signed `paired: false` means "revoked", and anything unsigned or empty means "not recognised" (see [Revocation](#revocation)). The same message covers two more needs:

- **Health.** Without it, the integration cannot tell "phone at home and quiet" from "phone whose geofencing silently stopped" (location off, background permission reset by hibernation, app killed by an OEM battery manager). The app sends `status` when its geofencing health changes, on app start/resume, and otherwise every `status_interval_s` (default 12 h, minimum 15 min, which is the WorkManager periodic minimum; [WorkManager: define work][wm-define], accessed 2026-11-21). The integration can then show "Presence for Pixel 9 unreliable since …" and treat that phone's presence as unknown ([09](09-control-logic.md#presence-and-away)). Ring state is never reported here; resyncs arrive as `geofence` events with `origin: "resync"`.
- **Configuration and state.** With `want: ["config"]` the response carries the full [ring configuration](#ring-configuration-delivery). With `want: ["state"]` it carries the compact state used by the tile and widget.

### Responses

The webhook handler can return any response, e.g. 401 or JSON. Verified ([HA webhook component][ha-webhook], accessed 2026-11-21). The status codes and the signing rules are owned by [07 – Responses](07-auth-and-networking.md#responses): every request that passes verification gets a **signed 200 JSON** response, authentication failures get a uniform **401**, rate limiting gets **429 + `Retry-After`**, and a revoked device's `status` gets a **signed 200 `paired: false`**. There is no 410, no 400 and no 500 JSON. The app **must** verify the response signature ([07 – Response signing](07-auth-and-networking.md#response-signing)) before using any field. A bare 200 proves nothing, so the app **must** treat a message as delivered **only** when it receives a validly signed JSON response whose `device_id` and `id` match the message. Any unsigned or empty response, including the empty 200 HA produces for unknown IDs and handler faults, means "not delivered". **Design proposal** for the body fields:

```json
{
  "result": "accepted",
  "id": "0b6f3c1e-8f0a-4d7e-9a51-3c2b7e0d9f12",
  "device_id": "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77",
  "paired": true,
  "server_time": "2026-11-21T07:47:16.380Z",
  "api_version": 3,
  "config_version": 7,
  "state": {
    "global_mode": "home",
    "as_of": "2026-11-21T07:47:16Z",
    "rooms": [
      { "room_id": "c0ffee00-1111-4222-8333-444455556666", "name": "Living room", "current_temperature": 20.8, "effective_target": 21.0, "heatwise": true, "override_label_key": null }
    ]
  }
}
```

| Field | Required | Meaning |
|---|---|---|
| `result` | yes | `accepted`, `duplicate` or `rejected` |
| `reason` | when `rejected` | `invalid_payload`, `unsupported_api_version`, `not_allowed`, `expired`, `pairing_already_confirmed` |
| `kid` | only in the `pair_confirm` response | Key ID of the new long-term key |
| `key` | only in the `pair_confirm` response | The device's long-term HMAC key `K`, base64url (32 bytes). The response is signed with `K_p` and bound to the request nonce ([07 – Confirmation](07-auth-and-networking.md#confirmation)). Never present in any other response. |
| `id` | yes | The `event_id` or `message_id` of the request |
| `device_id` | yes | The device the response is for; the app discards a response for another device ([07 HS-8](07-auth-and-networking.md#response-signing)) |
| `paired` | yes | `true`, or `false` for a revoked device |
| `server_time` | yes | Server clock, for skew diagnosis |
| `api_version` | yes | The integration's current `api_version` ([11 – Enforcement on the server](11-updates-and-versioning.md#enforcement-on-the-server)) |
| `config_version` | yes | Current ring configuration version |
| `state` | when requested or after an `action` | The compact state defined in [04 – Webhook endpoint](04-ha-integration.md#handler-pipeline) (up to 8 rooms) |
| `config` (ring configuration) | when requested, and after `pair_confirm` | See [Ring configuration delivery](#ring-configuration-delivery) |

Example `pair_confirm` response (signed with `K_p`, `X-Heatwise-Key-Id` = `pairing_kid`, `Cache-Control: no-store`):

```json
{
  "result": "accepted",
  "id": "7e3b1c2a-5d4f-4a6b-9c8d-0e1f2a3b4c5d",
  "device_id": "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77",
  "paired": true,
  "kid": "k1",
  "key": "q3Jx8kT0pW2Zr5mN7bV1cX9yL4hG6fD8sA0uE2iO4nM",
  "server_time": "2026-11-21T08:01:12.410Z",
  "api_version": 3,
  "config_version": 7,
  "config": {
    "config_version": 7,
    "home": { "lat": 52.3702, "lon": 4.8952 },
    "approach_radius_m": 5000,
    "home_radius_m": 200,
    "home_hysteresis_m": 150,
    "home_exit_dwell_s": 300,
    "approach_exit_dwell_s": 0,
    "status_interval_s": 43200
  }
}
```

| HTTP | Body | App behaviour |
|---|---|---|
| 200, signed | JSON, `result = accepted` | Delivered. Remove from queue. Check `config_version` and `api_version`. |
| 200, signed | JSON, `result = duplicate` | Delivered earlier. Remove from queue. |
| 200, signed | JSON, `result = rejected`, `reason` (`invalid_payload`, `unsupported_api_version`, `not_allowed`, `expired`, `pairing_already_confirmed`) | Remove. Log locally. `unsupported_api_version` triggers the [version handshake](#version-handshake-client). `pairing_already_confirmed` ends the pairing attempt ([Pairing flow](#pairing-flow), PC-4). |
| 200, signed | JSON, `result = rejected`, `paired = false` (answer to `status` from a revoked device) | **Revoked** (see [Revocation](#revocation)). |
| 200, unsigned | Empty, non-JSON, invalid signature, or a body for another `device_id` | **Not delivered.** Keep the message, retry with backoff, and trigger a `status` check (see [Revocation](#revocation)). Never treated as revocation. |
| 401 | Empty | Authentication failed (identical for every cause). If `server_time` from an earlier response shows clock skew beyond the window, show "Phone clock is wrong". Otherwise retry with backoff and trigger a `status` check. |
| 429 | Empty, `Retry-After` header | Rate limited. Keep the message and do **not** run a `status` check. If `Retry-After` ≤ 60 s, wait that long within the same WorkManager run and continue; otherwise end the run and reschedule the delivery work with an initial delay of at least `Retry-After`. An `action` is never retried: show "Couldn't reach Home Assistant". |
| 5xx, timeout, network error | — | Retry with backoff. No `status` check: HA being unreachable is not revocation. |

---

## Pairing

### QR content

The web UI shows a QR code that encodes a single JSON object. It is scanned only inside the app, never through a URL scheme: another app could register the same scheme and intercept the pairing key.

```json
{
  "kind": "heating-pairing",
  "v": 1,
  "base_url": "https://ha.example.com",
  "webhook_id": "3f9c0d1e7a5b42c8a6e1f0b9d2c4e7a1b3d5f7091a2c4e6f8b0d2f4a6c8e0b1d3",
  "pairing_key": "Zr5mN7bV1cX9yL4hG6fD8sA0uE2iO4nMq3Jx8kT0pW2",
  "pairing_kid": "p1",
  "device_id": "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77",
  "api_version": 3,
  "expires_at": "2026-11-21T08:10:00Z"
}
```

| Field | Meaning |
|---|---|
| `kind`, `v` | Identify the payload and its format version. The app rejects any other `kind` or an unsupported `v`. |
| `base_url` | HA base URL as reachable from the phone. **Must** be `https`. No path except an optional reverse-proxy prefix. |
| `webhook_id` | Per-device webhook ID (HA generates 64 hex characters, 256 bits; [HA webhook component][ha-webhook], accessed 2026-11-21). Treated as confidential. |
| `pairing_key` | Short-lived **pairing key** `K_p`, base64url (32 bytes). It signs only `pair_confirm` and is useless once the device is active. Length, generation and lifecycle are defined in [07](07-auth-and-networking.md#keys-and-identifiers). This is the QR's "secret" in [DC-5](design-constraints.md#dc-5), amended ([OQ-043](open-questions.md#oq-043)). |
| `pairing_kid` | Key ID of the pairing key, sent in the signature header of `pair_confirm`. |
| `device_id` | UUID the integration assigned to this paired device. |
| `api_version` | Integer API version of the integration (same value as `api_version` from `GET /api/heatwise/version`). The app checks it against its own range before pairing continues and confirms with the live handshake. |
| `expires_at` | End of the pairing window (10 minutes after the QR was created). The app refuses expired codes. The pairing must reach `active` before this time ([07 – Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle)). |

The long-term key `K` and its `kid` are **not** in the QR: they arrive in the signed `pair_confirm` response ([Responses](#responses)).

**Paste fallback (Design proposal).** For phones whose camera cannot scan the code, and for pairing the phone that runs the app (it cannot scan its own screen), the app offers **"Paste pairing text"**. The web UI's *Show as text* option reveals the same JSON payload with a *Copy* button ([05 – S-07](05-web-ui.md#s-07-paired-devices-admin)). The user opens the pairing screen in a browser on the same phone (or in this app's WebView), copies the text and pastes it as a whole into the native pairing screen. The app validates it exactly like a scanned QR and clears the clipboard after reading it. There is **no field-by-field entry**, so no token is typed ([DC-5](design-constraints.md#dc-5)). The payload never crosses the [JS bridge](#js-bridge); the clipboard is the only path between the WebView and native code, and it is used only by an explicit user action. A copied payload is useful only until the phone that uses it first is active ([07 – Confirmation](07-auth-and-networking.md#confirmation)). The lifecycle and security of the keys (one-time display, expiry, server storage, rotation) are owned by [07 – Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle).

### Pairing flow

```mermaid
sequenceDiagram
    autonumber
    actor Admin as HA admin (web UI)
    participant UI as Web UI (/heatwise)
    participant INT as Integration
    participant APP as Android app
    participant KS as Android Keystore

    Admin->>UI: Settings → Paired devices → "Pair a phone" (name, owner)
    UI->>INT: WebSocket pairing command (admin only, see 04)
    INT->>INT: create pending device: device_id, owner_user_id, webhook_id, pairing_key K_p, pairing_kid, expiry; register webhook
    INT-->>UI: pairing payload
    UI-->>Admin: QR code (+ "Show as text")
    APP->>APP: user taps "Scan pairing code" (CAMERA permission) or "Paste pairing text"
    APP->>APP: decode JSON, validate kind/v/https/expiry
    APP->>INT: GET /api/heatwise/version (unauthenticated handshake)
    APP->>APP: resolve base URL host; request ACCESS_LOCAL_NETWORK if private (LN-1)
    APP->>KS: import K_p as non-exportable HMAC-SHA256 key (alias per pairing_kid)
    APP->>APP: store base_url, webhook_id, device_id in no-backup storage; wipe K_p from memory
    APP->>INT: POST /api/webhook/<id> pair_confirm (message_id, device_label), signed with K_p
    INT->>INT: verify, pending → confirming, generate K + kid
    INT-->>APP: signed (K_p) 200 JSON {device_id, paired: true, kid, key, config}
    INT-->>UI: device event on heatwise/subscribe
    UI-->>Admin: "Paired: Anna's phone – reported as Pixel 9. Is this the phone you just scanned?"
    APP->>APP: verify response signature with K_p
    APP->>KS: import key as K (alias per kid), delete K_p
    APP->>INT: status (want: ["state"]), signed with K
    INT->>INT: first K-signed request: confirming → active, delete K_p, create presence entity (device_tracker)
    INT-->>APP: signed (K) 200 JSON {paired: true, ...}
    APP->>APP: register fences, open WebView at base_url/heatwise/, start onboarding (browser login first)
```

- Pairing is **admin-only** ([OQ-003](open-questions.md#oq-003), decided 2026-11-21; rules in [07 – Who may pair](07-auth-and-networking.md#who-may-pair), permission checks in [04 – Permissions](04-ha-integration.md#permissions)). The admin chooses the phone's owner (`owner_user_id`) when starting the pairing (default: the pairing admin); actions from this phone run as that user.
- The key model is owned by [07 – Confirmation](07-auth-and-networking.md#confirmation) (rotate-on-confirm, part of `api_version` 1, [OQ-043](open-questions.md#oq-043)). Client obligations:
  - **PC-1** The app **must** sign `pair_confirm` with `K_p` and give it a `message_id` that it keeps for all retries. If no validly signed answer arrives (timeout, network error, unsigned or empty response), it **may** retry with the **same** `message_id` until `expires_at`; the server then returns the cached response with the same `key`.
  - **PC-2** On a validly signed `accepted` response, the app **must** import `key` into the Keystore as the long-term key `K` under `kid`, then delete `K_p` from the Keystore and memory, and then immediately send a `status` message signed with `K`. That `status` activates the device ([07 PS-8](07-auth-and-networking.md#confirmation)).
  - **PC-3** The pairing screen stays open until that `status` gets a validly signed `paired: true`. The app retries the `status` until `expires_at`. If no signed answer arrives by then, the device has been discarded on the server: the app **must** delete `K` and the pairing data and show "Pairing did not complete. Ask an admin for a new code."
  - **PC-4** On `result: rejected` with `reason: pairing_already_confirmed`, the app **must** delete `K_p` and the pairing data and show "This pairing code was already used. Ask an admin to pair this phone again." The admin gets a notice ([07 PS-7](07-auth-and-networking.md#confirmation)).
  - **PC-5** If `pair_confirm` fails otherwise (any other rejection, or no validly signed answer before `expires_at`), the app **must** delete `K_p` and show the error. The pending device expires on the server according to [07](07-auth-and-networking.md#pairing-secret-lifecycle).
- The presence entity (one `device_tracker` per paired device) is created by the integration when the device becomes active ([04 – Entities](04-ha-integration.md#entities)). The app has nothing to do with entities.
- One Android app installation pairs with **one** HA instance. Multiple homes are out of scope.
- After pairing, the app **should** offer: (1) sign in through the browser ([Login in the browser](#login-in-the-browser)), (2) the [permission onboarding](#onboarding-flow), (3) "Add Quick Settings tile" (Android 13+).

### Revocation

Revocation is triggered in the web UI (Paired devices → Revoke). Server-side effects are defined in [07 – Revocation](07-auth-and-networking.md#revocation): for a tombstone period of 30 days the webhook stays registered and answers `status` with a **signed** `paired: false`; afterwards the webhook is unregistered and HA answers with an empty 200 ([HA webhook component][ha-webhook], accessed 2026-11-21). "Revoke and forget" skips the tombstone. The app detects revocation **only through the `status` message**:

1. A `status` check runs on app start/resume, in the heartbeat worker, and after any "not delivered" or 401 response in [Responses](#responses).
2. A validly signed JSON response with `paired: true` means **paired**. Everything continues.
3. A validly signed response with `paired: false` means **revoked**. This is the **only** signal that means revoked.
4. If the `status` response is unsigned, empty or invalid **and** `GET /api/heatwise/version` answers with valid JSON at the same moment (HA is up), the check counts as **"not recognised"**. If the version endpoint is unreachable, the check is inconclusive and nothing changes. Repeated "not recognised" checks never turn into "revoked": an integration entry that fails to load, or is still registering webhooks after a restart, also produces empty answers, and must not make every phone delete its pairing.

| State | App behaviour |
|---|---|
| **Not recognised** | Pause the event queue (keep events up to the cap), keep fences registered, **keep the key and the pairing**, and show a banner "Home Assistant is not accepting this phone's updates". If the state lasts **24 h**, also post an `app_status` notification. The banner and the native status checklist offer **"Forget pairing"**, which the user may choose manually; it then does everything the Revoked row does. Any later signed response ends the state. |
| **Revoked** | Stop geofence delivery, unregister fences, clear the queue, delete the Keystore key and pairing data, revoke and delete the HA refresh token ([Login in the browser](#login-in-the-browser), step 6), show a persistent "This phone was removed from Heatwise. Pair again" screen and an `app_status` notification. |
| **Paired** (any validly signed response with `paired: true`) | Clear any banner and resume the queue. |

### Re-pairing

- Re-pairing uses the same flow as pairing ([Pairing flow](#pairing-flow), [07 KR-1](07-auth-and-networking.md#key-rotation)). Scanning a new QR code replaces the current pairing only after the new `pair_confirm` returned a new key **and** the first `status` signed with it got a validly signed answer on the new webhook. Until then the app keeps using the old webhook and key. Then the old key is deleted, the queue is cleared (old events are signed with the old key and belong to the old `device_id`), `seq` restarts and fences are re-registered.
- **Design proposal:** the web UI offers "Re-pair this device" on an existing paired device. The resulting QR reuses the same `device_id` with a fresh webhook ID, pairing key and `pairing_kid`, and the `pair_confirm` response brings a fresh long-term key and `kid` ([07 KR-1](07-auth-and-networking.md#key-rotation)), so the presence entity and its history continue. A plain "Pair a phone" always creates a new device.
- Re-pairing does not touch the HA login: the refresh token stays valid as long as the base URL's HA instance is the same.

### Pairing this phone

The phone that runs the app cannot scan a QR shown on its own screen, and the JS bridge must never carry the pairing key. The native pairing screen (reachable from the web UI through `open_native: pairing`, see [JS bridge](#js-bridge)) therefore offers two ways: scan a QR shown on another device's browser, or open the pairing screen on this phone (browser or this app's WebView), choose *Show as text*, copy and use **"Paste pairing text"** ([QR content](#qr-content)). The web UI shows "Pair this phone" only inside the wrapper, where it opens that native screen.
- A phone restored from backup or moved to new hardware has no key and no HA login (see [Secure storage](#secure-storage)) and **must** be re-paired and signed in again.

---

## Secure storage

| Item | Storage | Backup / transfer |
|---|---|---|
| Long-term HMAC key `K` (and, only during pairing, the pairing key `K_p`) | Imported into **Android Keystore** as an HMAC-SHA256 key, purpose SIGN, non-exportable, **no user-authentication requirement** (background signing must work while the phone is locked). The raw key is wiped from memory after import. `K_p` is deleted as soon as `K` is stored. Keystore key material never enters the app process and supports HMAC. Verified ([Android Keystore][keystore], accessed 2026-11-21). | Excluded |
| Fallback if HMAC key import fails on a device | A Keystore AES-GCM key encrypts the raw key, which is stored in no-backup app storage. Whether HMAC key import works on every API level in the `minSdk` range is **Unverified**, so both paths are needed. | Excluded |
| HA refresh token | Encrypted with a non-exportable Keystore AES-GCM key, stored in no-backup app storage. Decrypted only in the native login component. Never passed to the WebView ([07 AL-2](07-auth-and-networking.md#android-app-login-browser-login)). | Excluded |
| HA access token | Native memory, and the WebView UI's JavaScript memory after `get_external_auth`. Never persisted. | — |
| Base URL, webhook ID, device ID, `kid`, ring configuration, ring states, `seq`, last handshake | DataStore / SharedPreferences in no-backup storage | Excluded |
| Event queue | Local database in no-backup storage | Excluded |
| WebView data (non-secret UI state in `localStorage`, service-worker cache, cookies) | WebView data directory (managed by WebView) | Excluded (whole-app exclusion, below) |

- `EncryptedSharedPreferences`, `EncryptedFile` and `MasterKey` from Jetpack Security Crypto **must not** be used: all its APIs were deprecated in favour of platform APIs and direct use of Android Keystore. Verified ([AndroidX Security releases][sec-crypto], accessed 2026-11-21).
- Backups: Auto Backup is on by default and includes shared preferences, files and databases. For API 31+ targets, `dataExtractionRules` controls `<cloud-backup>` and `<device-transfer>`, with `fullBackupContent` for Android 11 and lower. On some OEMs `allowBackup=false` does not stop device-to-device transfer on Android 12+. Verified ([Auto Backup][autobackup], accessed 2026-11-21). The app **must** set `allowBackup=false` **and** exclude everything in `dataExtractionRules` and `fullBackupContent`. Nothing in the app is worth restoring: re-pairing and a new login are the restore path, and copying a refresh token to another device would clone a session.
- The app **must never** write `K`, `K_p`, the full webhook ID or HA tokens to logs or crash reports, and never sends `K`, `K_p`, the webhook ID or the refresh token over the JS bridge.

---

## Event queue

### Rules

1. **Only transition events are queued.** `status` messages are sent by the heartbeat worker with at most one pending. Control commands (temperature changes, boost, away, resume) are **never queued**: dropping them is safer than applying them late ([DC-5](design-constraints.md#dc-5)). See [Native control channel](#native-control-channel).
2. Every event carries `occurred_at`. The **server** decides staleness ([09](09-control-logic.md#presence-and-away)). The app does not drop events for being late, except under the cap and maximum age below.
3. Events are delivered **in order** (oldest first), one request per event, each signed afresh at send time (new signing timestamp and nonce per [07](07-auth-and-networking.md#webhook-hmac-signing)), with the same `event_id`.

### From the geofence receiver to WorkManager

- `onReceive` runs on the main thread and must return quickly. `goAsync()` allows off-thread work that should finish in under 10 seconds, the process may be killed right after `onReceive`, and longer work should be scheduled as a job. Verified ([Broadcasts overview][broadcasts], accessed 2026-11-21).
- So the receiver **must** only: parse the `GeofencingEvent`, run the ring state machine, persist any emitted event to the local queue store (with `goAsync()`), enqueue or cancel the dwell job, enqueue the delivery work, and return. It **must not** do network I/O.

```mermaid
sequenceDiagram
    autonumber
    participant GMS as Play services
    participant RCV as GeofenceReceiver
    participant RSM as Ring state machine
    participant DB as Queue store (no-backup)
    participant WM as WorkManager
    participant WK as DeliveryWorker
    participant WH as HA webhook

    GMS->>RCV: transition broadcast (ENTER/EXIT, fence id)
    RCV->>RSM: apply transition (goAsync)
    alt home EXIT
        RSM->>WM: enqueueUnique "home-exit-confirm" (delay = dwell, REPLACE)
    else ENTER while ExitPending
        RSM->>WM: cancelUniqueWork "home-exit-confirm"
    else settled state changed
        RSM->>DB: insert event (event_id, seq, occurred_at)
        RSM->>WM: enqueueUnique "event-delivery" (APPEND_OR_REPLACE, expedited, network CONNECTED)
    end
    RCV-->>GMS: return (under 10 s)
    WM->>WK: run when constraints met
    loop oldest pending event first
        WK->>WH: signed POST (sent_at = now)
        alt validly signed JSON response
            WK->>DB: delete event
        else 429 with Retry-After ≤ 60 s
            WK->>WK: wait Retry-After, then continue with the same event
        else 429 with Retry-After > 60 s
            WK-->>WM: end run, re-enqueue with initial delay ≥ Retry-After
        else retryable failure
            WK-->>WM: Result.retry() (exponential backoff)
        end
    end
```

### WorkManager configuration

| Aspect | Value | Status |
|---|---|---|
| Request | `OneTimeWorkRequest`, unique name `event-delivery`, policy `APPEND_OR_REPLACE` | Unique work with `APPEND_OR_REPLACE` keeps the chain running even if an earlier request failed or was cancelled (under `APPEND` a failure would cancel later work). Verified ([WorkManager: manage work][wm-manage], accessed 2026-11-21). The worker always drains the whole queue store oldest-first, so ordering comes from the store, not from chaining. |
| Constraint | Network `CONNECTED` | If the constraint becomes unmet while running, the worker stops and retries later. On API 34+ targets the network constraint needs `ACCESS_NETWORK_STATE`. Verified ([WorkManager: define work][wm-define], [Android 14 changes, targeting 14][a14-target], accessed 2026-11-21). |
| First attempt | **Expedited** with `OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST` | Expedited work uses a quota by standby bucket (Active 30 min/24 h … Restricted 5). Before Android 12 it may run as a foreground service, so `getForegroundInfo()` must be implemented. Verified ([WorkManager: define work][wm-define], [Power management limits][power], accessed 2026-11-21). |
| Backoff | `EXPONENTIAL`, initial 30 s (default; minimum 10 s) | Verified ([WorkManager: define work][wm-define], [WorkRequest][wm-req], accessed 2026-11-21). The maximum backoff (commonly cited as 5 h) is **Unverified**. |
| Execution limit | Each run is stopped after 10 min and retried. The worker must process events one by one and persist progress after each valid response | Verified ([WorkManager: manage work][wm-manage], [Power management limits][power], accessed 2026-11-21). |
| Rate limit (429) | Honour `Retry-After`: wait within the run if ≤ 60 s, otherwise end the run and re-enqueue `event-delivery` with an initial delay of at least `Retry-After` (instead of `Result.retry()`). The server's bucket (burst 20, refill 1 per 2 s, [07 RL-1](07-auth-and-networking.md#rate-limiting-and-logging)) lets the full 100-event queue drain in about 3 minutes, well inside one run | Server rule: design decision in 07 |
| Persistence | Work is persisted and survives reboot. After hibernation ends, WorkManager reschedules | Verified ([WorkManager: define work][wm-define], [App hibernation][hibernation], accessed 2026-11-21). The queue store survives independently, and app start always re-enqueues `event-delivery` if the store is non-empty. |
| Dwell confirmation | Unique `home-exit-confirm`, `setInitialDelay(dwell)`, `REPLACE`. Cancelled on `ENTER` | See [Exit dwell delay](#exit-dwell-delay-and-hysteresis). |
| Status heartbeat | `PeriodicWorkRequest` (≥ 15 min, default 12 h), unique `status-heartbeat`, `KEEP`. Also re-registers fences once per day | Periodic minimum 15 min. Verified ([WorkManager: define work][wm-define], accessed 2026-11-21). |

### Doze, standby buckets and unbounded delay

- WorkManager jobs do not run in Doze and wait for maintenance windows. Bucket limits apply (Active 20 min per 60 min, … Restricted once per day), and **network access is disabled in the Rare and Restricted buckets**. Verified ([Power management limits][power], [Doze and App Standby][doze], accessed 2026-11-21). From Android 16, job runtime quotas also apply in the Active bucket and to jobs started while the app is on top. Verified ([Android 16 changes, all apps][a16-all], accessed 2026-11-21).
- Apps granted `ACCESS_BACKGROUND_LOCATION` and apps with active widgets are exempt from the Restricted bucket. Verified ([App Standby Buckets][buckets], accessed 2026-11-21). The Rare bucket (network disabled) remains possible for a rarely opened app.
- Apps exempt from battery optimisation can use the network during Doze. Verified ([Doze and App Standby][doze], accessed 2026-11-21). This is why the onboarding offers the exemption.
- **Consequence:** delivery latency is **unbounded**. The app does not try to guarantee timeliness. The server's staleness rule ([09](09-control-logic.md#presence-and-away)) covers late events. For example, an arrival event delivered hours late must not trigger preheat.

### Queue cap and maximum age

**Design proposal.**

- At most **100** pending events. When full, the **oldest** event is dropped and a counter `dropped_events` is included in the next `status` message.
- Events older than **7 days** are dropped locally. The server would record them as stale anyway.
- At most **one** pending `status` message: a new one replaces the unsent one.
- "Revoked" clears the queue. "Not recognised" pauses it (see [Revocation](#revocation)).
- The queue is not compacted (an `enter` followed by an `exit` for the same ring are both sent). The server sees the true sequence and applies its own rules.

---

## Native extras

### Native control channel

Native components (tile, widget, notification actions) run outside the WebView and **never use HA tokens**, including the refresh token the native login component holds ([Login in the browser](#login-in-the-browser)). Passing tokens to native code through a JS bridge is the pattern behind GHSA-7jp2-p2fw-mgvf. Verified ([GHSA-7jp2-p2fw-mgvf][ghsa-bridge], accessed 2026-11-21).

> **Decided ([OQ-004](open-questions.md#oq-004), 2026-11-21):** Native actions are adopted exactly as specified below: signed, immediate, never queued `action` messages on the device's own webhook (30 s expiry, 600 s `message_id` de-duplication, at most 1 per 5 s, default allow-list `set_global_mode`, `boost`, `resume_schedule`, restrictable per device, executed as `owner_user_id`). [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md) and [07](07-auth-and-networking.md#native-tile-and-widget-actions) record the widened webhook scope.

Native actions are sent as signed `action` messages over the phone's own webhook. State for the tile and widget is read with a `status` message (`want: ["state"]`) or taken from the `state` object in any response:

```json
{
  "type": "action",
  "api_version": 3,
  "message_id": "9a1d2f3e-4b5c-4d6e-8f70-112233445566",
  "device_id": "5d2a9c4e-1b7f-4e8a-a0c3-9f6e2d1b4a77",
  "action": "resume_schedule",
  "args": { "room_id": "c0ffee00-1111-4222-8333-444455556666" },
  "issued_at": "2026-11-21T18:02:11.000Z",
  "expires_at": "2026-11-21T18:02:41.000Z",
  "sent_at": "2026-11-21T18:02:11.240Z",
  "app_version": "1.2.0"
}
```

| `action` | `args` | Used by | Semantics owned by |
|---|---|---|---|
| `set_global_mode` | `mode`: `home` / `away` | Away tile, widget | [09 – Presence and away](09-control-logic.md#presence-and-away) |
| `boost` | `scope`: `all` or `room_id` | Boost tile, widget | [09 – Override semantics](09-control-logic.md#override-semantics) |
| `resume_schedule` | `room_id` or `all` | Notification "Resume" action, widget | [09 – Override semantics](09-control-logic.md#override-semantics) |

Rules:

- Actions are **immediate and never queued**. The sender uses expedited one-time work with `OutOfQuotaPolicy.DROP_WORK_REQUEST`, **no network constraint** (no network means immediate failure, not waiting) and **no retry**. Any failure is shown to the user ("Couldn't reach Home Assistant"). Expedited work options: Verified ([WorkManager: define work][wm-define], accessed 2026-11-21).
- Every action carries `expires_at = issued_at + 30 s` (at most 30 s). The integration **must** reject expired actions (`result = rejected`, `reason = expired`), evaluated in its own time base, so even a request delayed in the network is not applied late ([07 – Replay protection](07-auth-and-networking.md#replay-protection)).
- The integration de-duplicates `message_id` for 600 s: a repeat gets `result = duplicate` and is not applied twice. It accepts at most one action per 5 s per device ([07 RL-1](07-auth-and-networking.md#rate-limiting-and-logging)); the tile and widget **should** therefore ignore repeated taps within 5 s.
- The integration **must** check each action against the device's allow-list and execute it with a `Context(user_id = owner_user_id)`, permission-checked against that user ([07 NA-1, NA-2](07-auth-and-networking.md#native-tile-and-widget-actions)). The default allow-list for a new device is **all three actions** above (`devices.default_allowed_actions`, [04 – `settings` object](04-ha-integration.md#settings-object)), so the tile, widget and notification Resume work out of the box; an admin may restrict it per device. A `not_allowed` rejection shows "Not enabled for this phone – ask an admin (Paired devices)".
- The response's `state` object returns the resulting compact state, so the tile and widget update without a second request.

### Quick Settings tile

- **Two tiles** (Google recommends at most 2 per app; label up to 18 characters; 24 dp white vector icon). Verified ([Quick Settings tiles][qs], accessed 2026-11-21).
  - **"Away"**: toggleable (`TOGGLEABLE_TILE`). Active = global mode Away. Tap toggles Home ↔ Away (`set_global_mode`). Off is not offered from the tile.
  - **"Boost"**: tap boosts all rooms (`boost`, `scope = all`). Duration and target come from the server's boost settings.
- Active mode (`META_DATA_ACTIVE_TILE=true`, recommended): the tile is bound only for add/remove, taps, or when the app calls `requestListeningState()`. Verified ([Quick Settings tiles][qs], accessed 2026-11-21). The app requests a listening state after each response that carries `state` (action, status or delivered event) and after each `state_snapshot`.
- Tile state: last-known state from the most recent valid response. `STATE_UNAVAILABLE` when not paired, "not recognised" (see [Revocation](#revocation)), the last state is older than 1 h, or the tile's action was rejected with `not_allowed` (subtitle "Enable in Paired devices").
- Locked device: check `isSecure()` and wrap the action in `unlockAndRun()`. Verified ([Quick Settings tiles][qs], accessed 2026-11-21).
- Opening the app from the tile (long-press or failure) **must** use `startActivityAndCollapse(PendingIntent)`. The `Intent` overload throws for API 34+ targets. Verified ([Quick Settings tiles][qs], [Android 14 changes, targeting 14][a14-target], accessed 2026-11-21).
- Android 13+: after pairing, offer `StatusBarManager.requestAddTileService()`. The system may stop showing the prompt after repeated denials. Verified ([Quick Settings tiles][qs], accessed 2026-11-21).

### Home-screen widget

- Either **Jetpack Glance** (Compose-style API, "in active development", not interoperable with regular Compose UI) or a classic `AppWidgetProvider` with `RemoteViews` may be used. Verified ([Jetpack Glance][glance], [Advanced widgets][widget], accessed 2026-11-21). **Design proposal:** Glance, because the rest of the native UI is small and Kotlin-first.
- Content: global mode with Home/Away toggle, the first 4 rooms of the compact `state` (which holds up to 8 in the admin-defined order; name, large current temperature, small target, heating indicator, "Manual" marker from `override_label_key` with a Resume button), and an "updated HH:MM" timestamp. Tapping a room opens the app's WebView at that room. The app keeps a last-known snapshot and greys it out when older than 1 h.
- Refresh: `updatePeriodMillis` below 30 min is not supported, and custom frequencies need WorkManager, which is also bucket-limited. `AppWidgetManager.updateAppWidget` can be called from anywhere in the app. Verified ([Advanced widgets][widget], accessed 2026-11-21). The widget therefore refreshes event-driven: on `state_snapshot` from the web UI, after every action response and delivered event response (`state`), and on a `status` message with `want: ["state"]` from the heartbeat. It does not rely on `updatePeriodMillis`.
- Widget click receivers get 10 s before ANR, so actions are handed to WorkManager. Verified ([Advanced widgets][widget], accessed 2026-11-21).
- For API 37+ targets, `RemoteViews` bitmaps are capped (6 × width × height bytes) and oversize updates throw. Verified ([Android 17 changes, targeting 37][a17-target], accessed 2026-11-21). The widget should use vector icons only.
- Side benefits: widget interaction counts as usage against hibernation, and an active widget exempts the app from the Restricted bucket. Verified ([App hibernation][hibernation], [App Standby Buckets][buckets], accessed 2026-11-21).

### Notifications

Channels are required since Android 8, with interruption settings per channel. `POST_NOTIFICATIONS` is a runtime permission on Android 13+ and notifications are off by default for new installs. Verified ([Target API requirements][target-sdk], [Notification runtime permission][notif-perm], accessed 2026-11-21).

| Channel (Design proposal) | Importance | Examples | Actions |
|---|---|---|---|
| `heating_alerts` | High | "Window open in Bedroom – heating paused" | Open room |
| `device_changes` | Default | "Living room set to 24° on the device" | **Resume** (`resume_schedule`), Open room |
| `presence` | Low | "Away mode on – everyone has left" | Open |
| `app_status` | Default | "Geofencing stopped: location is off", "This phone was removed – pair again", "Update the app" | Fix (opens the relevant native screen) |

- Action buttons **must not** use notification trampolines (starting an activity from a service or receiver after a tap) on API 31+ targets. "Open" actions use an activity `PendingIntent` directly. "Resume" uses a broadcast `PendingIntent` whose receiver only hands the action to the action sender. Verified ([Target API requirements][target-sdk], accessed 2026-11-21).
- On a failed Resume, the notification is updated to "Couldn't reach Home Assistant – open the app".
- Server-originated notices that reach the phone late **must** carry `created_at` and `expires_at`. The app drops expired notices. A Resume tapped on an old notice is still checked by the server ([09](09-control-logic.md#override-semantics): the override may have ended).
- `app_status` notifications are generated **locally** by the app and need no push.

#### Server → phone delivery without FCM

> **Decided ([OQ-013](open-questions.md#oq-013), 2026-11-21):** P2 uses in-app notices (A) plus locally generated notifications, optionally fed by notices piggy-backed on webhook responses (E). UnifiedPush (C) is a Backlog opt-in. FCM (D) and a foreground-service connection (B) are not used.

The design constraints do not decide how server-originated notifications ("window open", "set on the device") reach a backgrounded phone. Doze and App Standby suspend network access for normal apps, and Google's answer is FCM, which needs Play services and a Firebase project. Verified ([Doze and App Standby][doze], accessed 2026-11-21).

| Option | How | Trade-offs | Status |
|---|---|---|---|
| **A. In-app only** | The web UI shows banners from its WebSocket state while the app is open. No system notifications for server events. | Simplest, no new infrastructure. Misses "window open" while the app is closed. | Inference |
| **B. Foreground service with persistent connection** | Like HA Companion's persistent connection: a foreground service keeps a WebSocket open. Needs a persistent notification and costs battery. Verified ([HA Companion local push][comp-push], accessed 2026-11-21). | Needs an HA token in background native code (conflicts with the rule that only the login component holds one) or a new signed channel. FGS type is a risk: `dataSync` is limited to 6 h per 24 h on API 35+ targets and cannot start from `BOOT_COMPLETED`, and `remoteMessaging` is described for messages between devices. Verified ([Foreground service types][fgs-types], [Android 15 changes, targeting 15][a15-target], accessed 2026-11-21). | Verified constraints |
| **C. UnifiedPush** (ntfy, NextPush, …) | The integration posts to the user's chosen distributor, which wakes the app. Works on de-Googled devices. Verified ([UnifiedPush][unifiedpush], accessed 2026-11-21). | The user installs and runs a distributor. The integration needs a UnifiedPush/Web Push sender. Whether HA offers one is **Unverified**. | Verified (concept) |
| **D. FCM** | Firebase project, Play services; high-priority messages wake the app in Doze. | Does not work on de-Googled phones. Each self-hoster would need a Firebase project, or the project would have to run a relay. | Verified ([Doze and App Standby][doze], accessed 2026-11-21) |
| **E. Piggy-back** (Design proposal) | Responses to `status` and `geofence` messages carry recent unseen notices, which the app shows. | No new infrastructure, but latency follows the event queue (minutes to hours). Useful only for low-urgency notices. | — |

Reasons: options B and D are rejected. B needs an HA token or a new signed channel in a foreground service, and its service types are constrained; D needs Play services and a Firebase project per self-hoster. Without FCM, Doze blocks the network for normal apps, so server notices reach a backgrounded phone only when the app next exchanges a message ([Doze and App Standby][doze], accessed 2026-11-21).

---

## Permissions

| Permission | Android version | When requested | Rationale shown (draft) | If denied |
|---|---|---|---|---|
| `INTERNET`, `ACCESS_NETWORK_STATE` | All (install-time) | — | — | — (WorkManager network constraints need `ACCESS_NETWORK_STATE` on API 34+ targets; [Android 14 changes, targeting 14][a14-target], accessed 2026-11-21) |
| `CAMERA` | 6+ runtime | When the user taps "Scan pairing code" | "The camera is used only to read the pairing code shown in Heatwise on your computer." | Offer "Paste pairing text" ([QR content](#qr-content)). |
| `ACCESS_FINE_LOCATION` + `ACCESS_COARSE_LOCATION` | 6+ runtime. On 12+ the user may grant approximate only | Onboarding step "Presence", after pairing | "Heatwise uses your location only to notice when you arrive home or leave. It sends just 'arrived' or 'left', never where you are." | Geofencing off. The phone contributes no presence. The web UI works normally. |
| Precise location | 12+ | If only approximate was granted | "Arrive/leave detection needs precise location. Approximate location is accurate only to a few kilometres." | Geofencing off (geofencing requires FINE). |
| `ACCESS_BACKGROUND_LOCATION` ("Allow all the time") | 10+. On 11+ only via the system Settings page | After foreground location is granted, as a separate step | "To detect arrivals while the app is closed, choose '`<getBackgroundPermissionOptionLabel()>`' on the next screen." | Geofencing off. The app keeps working without it. Re-offer from the checklist. |
| `POST_NOTIFICATIONS` | 13+ runtime | Onboarding step "Notifications" | "Get told when a window pauses heating, when someone changes a thermostat by hand, or when arrive/leave detection stops working." | No system notifications. Status shown inside the app only. |
| `RECEIVE_BOOT_COMPLETED` | All (install-time) | — | — | — |
| `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` (system dialog) | 6+ | Optional onboarding step | "Lets Heatwise deliver arrive/leave updates promptly while your phone is idle." | Events may arrive later. The server's staleness rule handles it. |
| "Pause app activity if unused" off | 11+ (settings screen, not a permission) | Optional onboarding step | "Stops Android from removing location permission if you don't open the app for a few months." | Risk of permission reset after months of non-use. |
| `ACCESS_LOCAL_NETWORK` | 17, only for API 37+ targets | At pairing and on network change, only when the base URL resolves to a private address (LN-1, [Network security configuration](#network-security-configuration)) | "Your Home Assistant is on your home network. Allow local network access to reach it." | Clear error when HA is reached via a LAN address. |
| `FOREGROUND_SERVICE` + type | 9+ / 14+ types | Not used (no foreground-service connection or location provider, [OQ-013](open-questions.md#oq-013), [OQ-035](open-questions.md#oq-035)) | — | — |

Facts behind the table:

- Geofencing needs `ACCESS_FINE_LOCATION` plus `ACCESS_BACKGROUND_LOCATION` for API 29+ targets. Verified ([Create and monitor geofences][geo], accessed 2026-11-21).
- On Android 11+ foreground and background location must be requested separately, and "Allow all the time" is set on a Settings page. `getBackgroundPermissionOptionLabel()` gives the localised label. Educational UI must explain the reason and let the user decline, and the app must keep working if they do. Verified ([Request background location][bg-perm], [Request location permissions][loc-perm], accessed 2026-11-21).
- On Android 12+ users can grant approximate location only. Apps must request COARSE together with FINE. Approximate in the foreground means approximate in the background too. Verified ([Request location permissions][loc-perm], accessed 2026-11-21).
- On Android 10+ the system reminds the user with a notification the first time the app uses location in the background. Verified ([Request location permissions][loc-perm], accessed 2026-11-21).
- **Battery optimisation exemption.** `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` needs the `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` permission. The docs say most apps should not use it, and Play policy restricts direct requests. Verified ([Settings][settings], [Doze and App Standby][doze], accessed 2026-11-21). Play policy does not bind a GitHub/Obtainium app (inference), so the app **may** request it, explained and optional.
- **Hibernation.** For API 30+ targets, runtime permissions (including background location) are reset after a few months without use. On API 31+ targets the app also cannot run jobs or alarms while hibernated. Widget and notification interaction and receiving explicit broadcasts from another package count as usage, and users can opt out via `IntentCompat.createManageUnusedAppRestrictionsIntent()`. Verified ([App hibernation][hibernation], accessed 2026-11-21). Geofence transitions arrive as explicit broadcasts from Play services and likely count as usage (inference). The app still **should** ask the user to turn the setting off.
- **OEM battery killers.** Samsung, OnePlus, Xiaomi and others kill background apps beyond AOSP rules. Secondary source: ([Don't kill my app!][dkma], accessed 2026-11-21), Medium confidence. The checklist links to the matching dontkillmyapp page.

### Onboarding flow

```mermaid
flowchart TD
    A([Paired]) --> B[Sign in through the browser<br/>Auth Tab]
    B --> C{Play services<br/>geofencing available?}
    C -- no --> C2["Show: Geofencing needs Google Play services<br/>skip location steps"]
    C -- yes --> D[Ask: precise + approximate location<br/>while in use]
    C2 --> H
    D -->|denied| X[Geofencing off<br/>checklist shows how to fix]
    D -->|approximate only| E[Ask to upgrade to precise]
    E -->|denied| X
    E -->|granted| F
    D -->|precise| F[Explain, then open Settings:<br/>'Allow all the time']
    F -->|not granted| X
    F -->|granted| G[Register fences]
    G --> H{Android 13+?}
    H -- yes --> I[Ask POST_NOTIFICATIONS]
    H -- no --> J
    I --> J[Optional: battery optimisation exemption]
    J --> K[Optional: turn off 'Pause app activity if unused']
    K --> L[OEM tips link if manufacturer is known to kill apps]
    L --> M[Offer 'Add Quick Settings tile' (13+)]
    M --> N([Status checklist])
    X --> N
```

The **status checklist** is a native screen (also reachable from web settings via `open_native`). It shows the live state of: pairing, HA sign-in, Google Play services (geofencing available or "Geofencing needs Google Play services"), local network access (when the base URL is private), precise location, "Allow all the time", device location on, Location Accuracy, Wi-Fi scanning, notifications, battery optimisation, unused-app pause, last delivered event and last successful `status` check. Each item has a "Fix" button. `GEOFENCE_NOT_AVAILABLE` follows from location or Location Accuracy being off ([GeofenceStatusCodes][gstatus], accessed 2026-11-21), and alerts depend on network location ([Create and monitor geofences][geo], accessed 2026-11-21).

---

## Distribution

Distribution is through **GitHub Releases plus Obtainium**, with no Play Store requirement ([DC-5](design-constraints.md#dc-5), [ADR-018](adr/ADR-018-distribution-github-obtainium.md)). F-Droid and Play are not required. The release procedure is owned by [11 – Release process](11-updates-and-versioning.md#release-process). The Android-specific rules:

| Rule | Detail | Status |
|---|---|---|
| Repository and tags | **Recommendation:** release the APK from a **separate repository** (e.g. `heatwise-android`) with tags `vX.Y.Z` equal to `versionName` `X.Y.Z`. Obtainium compares `versionName` with the release version string only when both are in a standard format (`x.y.z` / `x.y`). It can strip a leading `v` or suffixes from the source string, otherwise version detection is disabled. A shared repository with the integration would need non-standard tags or would couple APK and integration releases. | Verified ([Obtainium: app tracking][obt-track], accessed 2026-11-21) |
| APK asset | **One universal APK per release**, named `heatwise-android-X.Y.Z.apk`. Silent background updates need the APK filter to narrow the choice to exactly one APK. | Verified ([Obtainium: app tracking][obt-track], [Obtainium: sources][obt-sources], accessed 2026-11-21) |
| Latest release | Mark stable releases "latest". Avoid pre-releases for stable builds (Obtainium can use "Verify Latest Tag"). | Verified ([Obtainium: sources][obt-sources], accessed 2026-11-21) |
| `versionCode` | Must strictly increase. The system blocks downgrades. Scheme (e.g. `MAJOR×10000 + MINOR×100 + PATCH`) is defined in [11 – Version numbering](11-updates-and-versioning.md#version-numbering). | Verified ([Version your app][versioning], accessed 2026-11-21) |
| Signing key | **One long-lived key** (validity 25+ years), backed up offline and kept out of CI logs. Publish its SHA-256 fingerprint in the README. An update installs only if its certificate matches. A lost key means no more updates for existing installs. | Verified ([Sign your app][signing], accessed 2026-11-21) |
| Release notes | State the webhook API version and the minimum integration version required. Mention new permissions. | Recommendation |
| targetSdk | **37** ([OQ-042](open-questions.md#oq-042), decided). Covered by the local-network rules LN-1 to LN-3 and the Certificate Transparency note in [Network security configuration](#network-security-configuration), and by vector-only widget icons ([Home-screen widget](#home-screen-widget)). | Decided |
| Install floor | Android 14 blocks installing apps that target API < 23 and Android 15 blocks < 24 (`INSTALL_FAILED_DEPRECATED_SDK_VERSION`). | Verified ([Android 15 changes, all apps][a15-all], Medium, accessed 2026-11-21) |
| `minSdk` | **Design proposal:** 29 (Android 10). It covers the separate background-location permission model, needs fewer code paths, and is above the API 24 floor of `zxing-android-embedded` 4.3.0. Can be lowered if required. | ZXing floor: Verified ([zxing-android-embedded][zxing-emb], accessed 2026-11-21) |
| Silent updates | Obtainium silent updates need Android 12+, a "recent" target API, the app originally installed by Obtainium, and background updates enabled. The exact targetSdk threshold is **Unverified**. | Verified ([Obtainium: app tracking][obt-track], accessed 2026-11-21) |

QR scanning library choice (part of the APK's dependency set): **ZXing** (`zxing:core` with `zxing-android-embedded`, or behind CameraX) is Apache-licensed and fully on device, but "in maintenance mode". Verified ([ZXing][zxing], [zxing-android-embedded][zxing-emb], accessed 2026-11-21). The alternatives depend on Google: unbundled ML Kit and the Google code scanner download their models or modules through Play services, and ML Kit collects usage data even in bundled mode. Verified ([ML Kit barcode scanning][mlkit], [Google code scanner][codescanner], [ML Kit data disclosure][mlkit-data], accessed 2026-11-21). ZXing is therefore the default. The Google code scanner **may** be used optionally when Play services are present, because it needs no camera permission.

> **Decided ([OQ-012](open-questions.md#oq-012), 2026-11-21):** A **full** Android developer account is required. The package name and signing key **must** be registered in the Android Developer Console before the 2027 global rollout of developer verification.

Background: Android developer verification applies to certified devices running Android 8+. Since 30 Sep 2026 it has been enforced only for participating stores in four countries, with a **global rollout in 2027** that also covers direct installs. Unregistered apps then need each user to complete an "advanced flow" (developer options, 24 h wait, biometric confirmation; ADB is exempt), and updates fail if that flow is later disabled ([Android developer verification FAQ][devverif], accessed 2026-11-21). A full account (identity verification) allows sharing beyond the 20-device limit of a limited-distribution account. Non-certified ROMs are presumably unaffected (inference).

---

## Version handshake (client)

The server side (endpoint path, response schema) is owned by [04 – API version endpoint](04-ha-integration.md#api-version-endpoint). Compatibility rules are owned by [11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake). This section defines only what the Android app does.

- **Scope.** An update through HACS (the HA Marketplace from 2026.11) replaces the integration and the bundled web UI together ([DC-7](design-constraints.md#dc-7)). The web UI detects its own skew between update and restart by comparing `integration_version` with its build version ([05 – UI states](05-web-ui.md#ui-states), [11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates)). The native handshake protects only the **native ↔ integration** contract, versioned by `api_version`: webhook message bodies, actions and the QR format.
- **Negotiated version.** After a compatible handshake the app computes the negotiated version = min(app `api_version`, integration `api_version`) ([11 – Compatibility rule](11-updates-and-versioning.md#compatibility-rule)) and **caches** it with the handshake result. Every webhook body carries the negotiated version in `api_version` and uses that version's schema, so a newer app keeps working with an older integration. The app keeps serializers for every contract version from its minimum server API up to its own `api_version`. Features that need a newer contract than the negotiated one are hidden.
- **Endpoint.** `GET <base URL>/api/heatwise/version`, **unauthenticated** (a `HomeAssistantView` with `requires_auth=False`; feasibility Verified ([HA helpers/http.py][ha-views], accessed 2026-11-21)). It needs no token, so it works before login and from background workers, which never use HA tokens. The response contains no secrets, for example `{"integration_version": "1.4.0", "api_version": 3, "min_client_api_version": 2}`. The schema is owned by [04](04-ha-integration.md#api-version-endpoint).
- **Request.** The app sends its own integer `api_version` in the form defined in [04](04-ha-integration.md#api-version-endpoint), and its app version in the `User-Agent` (see [WebView settings](#webview-settings)). No secrets and no personal data in the URL.
- **When.** On cold start, after scanning a pairing QR (before `pair_confirm`), on resume if the last successful check is older than 6 h, during each `status` revocation check (see [Revocation](#revocation)), and whenever a webhook response reports an `api_version` different from the cached one or a message is rejected with `unsupported_api_version`.

| Outcome | App behaviour |
|---|---|
| Compatible | Proceed silently. Cache the result and the negotiated version with a timestamp. |
| **App too old** (the app's `api_version` is below the server's `min_client_api_version`) | Native dialog/banner "Update the app" with a link to the GitHub release page (Obtainium users update there). Native messages that the integration would reject are paused, but transition events stay queued (up to the cap) so nothing is lost if the user updates soon. The WebView stays usable. |
| **Integration too old** (the server's `api_version` is below the minimum the app supports) | Banner "Update the Heatwise integration in HACS (the HA Marketplace from 2026.11)". Same pausing rule. The WebView stays usable. |
| Minor difference that [11](11-updates-and-versioning.md#api-compatibility-handshake) defines as compatible | Proceed. Optional fields the other side does not know are ignored. |
| Endpoint returns 404 while the base URL is reachable | Treat as "integration missing or too old": show "Heatwise integration not found at this address". |
| TLS error | Never proceed. Show the "Certificate problem" screen. |
| Unreachable (timeout, DNS, offline) | **Do not block.** Use the cached result. Show no handshake banner. The WebView shows the web UI's own "Home Assistant unreachable" state from its service-worker cache ([05](05-web-ui.md#ui-states)), or the native offline screen if nothing is cached. Retry on the next resume or network change. Delivery workers keep using the last known compatible state. |

The exact definitions of "too old", "compatible" and the version format are not repeated here. They are in [11](11-updates-and-versioning.md#api-compatibility-handshake).

---

## Phasing

The Android app ships in **P2** (Away and geofencing, [00 – Delivery phases](00-overview.md#delivery-phases)). Within the app:

| Element | Phase |
|---|---|
| WebView wrapper, QR pairing (with "Paste pairing text"), geofencing, event queue, `status`, version handshake, permission onboarding | P2 |
| Quick Settings tiles (Away and Boost all), widget, notification Resume action (native `action` channel, [OQ-004](open-questions.md#oq-004) decided) | P2 |
| `presence` and `app_status` notifications (generated locally) | P2 |
| `device_changes` notifications ("set on the device", with Resume) | P2: in-app, and as system notifications only when piggy-backed on a webhook response (option E, [OQ-013](open-questions.md#oq-013)); UnifiedPush delivery Backlog |
| `heating_alerts` (window open) | P3 (window handling), same delivery rules |
| Browser login (Auth Tab) with native refresh token ([OQ-038](open-questions.md#oq-038)) | P2 |
| UnifiedPush opt-in | Backlog |

---

## Sources

All accessed 2026-11-21. Labels are reused from [research/android.md](research/android.md) (S#), [research/auth.md](research/auth.md) ([#]) and [research/ha-internals.md](research/ha-internals.md).

[geo]: https://developer.android.com/develop/sensors-and-location/location/geofencing
[gbuilder]: https://developers.google.com/android/reference/com/google/android/gms/location/Geofence.Builder
[gstatus]: https://developers.google.com/android/reference/com/google/android/gms/location/GeofenceStatusCodes
[bgloc-limits]: https://developer.android.com/about/versions/oreo/background-location-limits
[loc-perm]: https://developer.android.com/develop/sensors-and-location/location/permissions
[bg-perm]: https://developer.android.com/develop/sensors-and-location/location/permissions/background
[target-sdk]: https://developer.android.com/google/play/requirements/target-sdk
[a17-target]: https://developer.android.com/about/versions/17/behavior-changes-17
[lnp]: https://developer.android.com/privacy-and-security/local-network-permission
[nsc]: https://developer.android.com/privacy-and-security/security-config
[ha-nsc]: https://github.com/home-assistant/android/blob/main/app/src/main/res/xml/network_security_config.xml
[graphene]: https://grapheneos.org/usage
[microg]: https://github.com/microg/GmsCore/wiki/Implementation-Status
[ha-flavors]: https://developers.home-assistant.io/docs/android/app_flavors
[locmgr]: https://developer.android.com/reference/android/location/LocationManager
[aosp-settings]: https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/location/injector/SystemSettingsHelper.java
[wm-define]: https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work
[wm-manage]: https://developer.android.com/develop/background-work/background-tasks/persistent/how-to/manage-work
[wm-req]: https://developer.android.com/reference/androidx/work/WorkRequest
[power]: https://developer.android.com/topic/performance/power/power-details
[buckets]: https://developer.android.com/topic/performance/appstandby
[doze]: https://developer.android.com/training/monitoring-device-state/doze-standby
[broadcasts]: https://developer.android.com/develop/background-work/background-tasks/broadcasts
[a16-all]: https://developer.android.com/about/versions/16/behavior-changes-all
[a15-target]: https://developer.android.com/about/versions/15/behavior-changes-15
[a15-all]: https://developer.android.com/about/versions/15/behavior-changes-all
[a14-target]: https://developer.android.com/about/versions/14/behavior-changes-14
[hibernation]: https://developer.android.com/topic/performance/app-hibernation
[powermgr]: https://developer.android.com/reference/android/os/PowerManager
[settings]: https://developer.android.com/reference/android/provider/Settings
[dkma]: https://dontkillmyapp.com/
[cookies]: https://developer.android.com/reference/android/webkit/CookieManager
[websettings]: https://developer.android.com/reference/android/webkit/WebSettings
[ext-auth]: https://contributors.home-assistant.io/frontend/reference/external-auth/
[cm-webview]: https://developer.android.com/identity/sign-in/credential-manager-webview
[passkey-arch]: https://developer.android.com/identity/passkeys/architecture
[authtab]: https://developer.chrome.com/docs/android/custom-tabs/guide-auth-tab
[google-webview]: https://developers.googleblog.com/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/
[webviewclient]: https://developer.android.com/reference/android/webkit/WebViewClient
[bridges]: https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges
[webviewcompat]: https://developer.android.com/reference/androidx/webkit/WebViewCompat
[chromeclient]: https://developer.android.com/reference/android/webkit/WebChromeClient
[swc]: https://developer.android.com/reference/android/webkit/ServiceWorkerController
[manage-webview]: https://developer.android.com/develop/ui/views/layout/webapps/managing-webview
[qs]: https://developer.android.com/develop/ui/views/quicksettings-tiles
[widget]: https://developer.android.com/develop/ui/views/appwidgets/advanced
[glance]: https://developer.android.com/develop/ui/compose/glance
[notif-perm]: https://developer.android.com/develop/ui/views/notifications/notification-permission
[fgs-types]: https://developer.android.com/develop/background-work/services/fgs/service-types
[comp-push]: https://companion.home-assistant.io/docs/notifications/notification-local/
[unifiedpush]: https://unifiedpush.org/
[mlkit]: https://developers.google.com/ml-kit/vision/barcode-scanning/android
[codescanner]: https://developers.google.com/ml-kit/vision/barcode-scanning/code-scanner
[mlkit-data]: https://developers.google.com/ml-kit/android-data-disclosure
[zxing]: https://github.com/zxing/zxing
[zxing-emb]: https://github.com/journeyapps/zxing-android-embedded
[sec-crypto]: https://developer.android.com/jetpack/androidx/releases/security
[keystore]: https://developer.android.com/privacy-and-security/keystore
[autobackup]: https://developer.android.com/identity/data/autobackup
[obt-track]: https://wiki.obtainium.imranr.dev/app_tracking
[obt-sources]: https://wiki.obtainium.imranr.dev/sources
[versioning]: https://developer.android.com/studio/publish/versioning
[signing]: https://developer.android.com/studio/publish/app-signing
[devverif]: https://developer.android.com/developer-verification/guides/faq
[twa]: https://developer.chrome.com/docs/android/trusted-web-activity/overview
[cap-android]: https://capacitorjs.com/docs/android
[cap-config]: https://capacitorjs.com/docs/config
[ghsa-bridge]: https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf
[ha-webhook]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/webhook/__init__.py
[ha-webhook-blob]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py
[ha-http-const]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/const.py
[ha-auth]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/__init__.py
[indieauth]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/indieauth.py
[oidc-welcome]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/welcome.py
[oidc-finish]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/finish.py
[oidc-provider]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/provider.py
[ha-views]: https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/http.py

- Android developer docs: geofencing ([geo]), `Geofence.Builder` ([gbuilder]), `GeofenceStatusCodes` ([gstatus]), background location limits ([bgloc-limits]), location permissions ([loc-perm], [bg-perm]), target API ([target-sdk]), Android 14–17 behaviour changes ([a14-target], [a15-target], [a15-all], [a16-all], [a17-target]), local network permission ([lnp]), network security config ([nsc]), WorkManager ([wm-define], [wm-manage], [wm-req]), power limits ([power]), standby buckets ([buckets]), Doze ([doze]), broadcasts ([broadcasts]), hibernation ([hibernation]), `PowerManager` ([powermgr]), `Settings` ([settings]), WebView ([websettings], [cookies], [webviewclient], [chromeclient], [swc], [manage-webview], [webviewcompat], [bridges]), Credential Manager ([cm-webview], [passkey-arch]), QS tiles ([qs]), widgets ([widget], [glance]), notifications ([notif-perm]), FGS types ([fgs-types]), Keystore ([keystore]), security-crypto ([sec-crypto]), Auto Backup ([autobackup]), versioning ([versioning]), signing ([signing]), developer verification ([devverif]), `LocationManager` ([locmgr]).
- AOSP source: [aosp-settings] (rejected proximity-alert fallback).
- Home Assistant: webhook component ([ha-webhook], [ha-webhook-blob]), http const ([ha-http-const]), auth ([ha-auth], [indieauth]), `helpers/http.py` ([ha-views]), external auth ([ext-auth]), Android flavours ([ha-flavors]), Companion NSC ([ha-nsc]), Companion local push ([comp-push]), advisory GHSA-7jp2-p2fw-mgvf ([ghsa-bridge]).
- `auth_oidc` source: [oidc-welcome], [oidc-finish], [oidc-provider].
- Third party: TWA ([twa]), Capacitor ([cap-android], [cap-config]), Auth Tab ([authtab]), Google OAuth WebView policy ([google-webview]), GrapheneOS ([graphene]), microG ([microg]), UnifiedPush ([unifiedpush]), ML Kit ([mlkit], [codescanner], [mlkit-data]), ZXing ([zxing], [zxing-emb]), Obtainium ([obt-track], [obt-sources]), Don't kill my app ([dkma], *secondary*).
