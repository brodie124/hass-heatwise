# 07 – Auth and networking

**Summary.** This document covers how Heatwise is reached and secured. Home Assistant (HA) is publicly reachable over HTTPS behind a TLS-terminating reverse proxy. Interactive users log in to HA through Authentik via the community `auth_oidc` integration, and after that they hold ordinary HA access and refresh tokens. The Android app logs in through the browser (Auth Tab) and keeps its refresh token in native code. One local HA admin account remains as the [break-glass account](00-overview.md#glossary). Phones send presence [transition events](00-overview.md#glossary) without any interactive login: they POST to a per-device HA webhook and sign each request with a per-device HMAC key. QR pairing hands over a short-lived pairing key, and the long-term key arrives in the signed pairing confirmation. This document is the single owner of: the public exposure model and HA `http` hardening, the security facts of HA OAuth for the web UI, the security rules of the Android browser login, the `auth_oidc`/Authentik setup, reverse proxy rules, the **webhook HMAC signing scheme**, the security side of the **pairing secret lifecycle**, break-glass access, and the threat model. Wording from [DC-6](design-constraints.md#dc-6) is authoritative. Where research adds constraints, this document keeps the decision and raises a flag.

**Related documents**
- [00 – Overview](00-overview.md) (glossary)
- [02 – Architecture](02-architecture.md)
- [04 – HA integration](04-ha-integration.md): [Webhook endpoint](04-ha-integration.md#webhook-endpoint), [WebSocket commands](04-ha-integration.md#websocket-commands), [Store schema](04-ha-integration.md#store-schema), [API version endpoint](04-ha-integration.md#api-version-endpoint), [Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel), [Repairs](04-ha-integration.md#repairs)
- [05 – Web UI](05-web-ui.md): [Authentication in the UI](05-web-ui.md#authentication-in-the-ui)
- [06 – Android app](06-android-app.md): [Wrapper architecture](06-android-app.md#wrapper-architecture), [Geofence event payload](06-android-app.md#geofence-event-payload), [Pairing](06-android-app.md#pairing), [Event queue](06-android-app.md#event-queue), [Native extras](06-android-app.md#native-extras)
- [09 – Control logic](09-control-logic.md): [Presence and away](09-control-logic.md#presence-and-away)
- [10 – Resilience and backup](10-resilience-and-backup.md): [Failure modes](10-resilience-and-backup.md#failure-modes), [Backup](10-resilience-and-backup.md#backup)
- [11 – Updates and versioning](11-updates-and-versioning.md): [API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake)
- [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md) (QR pairing, per-device webhook and HMAC signing), [ADR-010](adr/ADR-010-public-exposure-authentik.md) (public exposure, Authentik via `auth_oidc`, break-glass admin), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md) (bundled PWA and sidebar panel)
- Research: [research/auth.md](research/auth.md), [research/android.md](research/android.md)

Key words **must**, **should** and **may** are used as in RFC 2119. Every external technical claim has a status: Verified, Contradicted or Unverified. Sources are listed in [Sources](#sources).

---

## Public exposure

### Exposure model

Decision ([DC-6](design-constraints.md#dc-6), authoritative): HA is **publicly reachable**. A WireGuard-only setup was considered and rejected as the primary path, because phones are often off the VPN and geofence events must still be delivered. The Android app's background features must need only a **base URL and a webhook secret**, so the app does not care how HA is reached (public DNS, split-horizon DNS, VPN, or anything else). Its HA login runs separately in the browser ([Android app login](#android-app-login-browser-login); [DC-6](design-constraints.md#dc-6) amended, [OQ-038](open-questions.md#oq-038)).

```mermaid
flowchart LR
  subgraph Internet
    P[Phone: Android app<br/>WebView + WorkManager]
    B[Browser / PWA]
    C[HA Companion app]
  end
  RP[Reverse proxy<br/>TLS termination, X-Forwarded-For<br/>no forward-auth on HA host]
  subgraph LAN
    HA[Home Assistant<br/>http + auth_oidc + heating integration]
    BR[Tado Internet Bridge]
  end
  AK[Authentik IdP]
  P -- "HTTPS: /heatwise/, /auth/*, /api/websocket" --> RP
  P -- "HTTPS: POST /api/webhook/ID (HMAC)" --> RP
  B --> RP
  C --> RP
  RP --> HA
  HA -. "OIDC discovery/JWKS/token (login only)" .-> AK
  B -. "top-level redirect at login" .-> AK
  P -. "login in Auth Tab / Custom Tab (browser)" .-> AK
  HA -- "HomeKit (local)" --> BR
```

Rules:

1. HA **must** be reached over HTTPS on a single public hostname (for example `https://ha.example.com`). The base URL **may** carry a reverse-proxy path prefix ([06](06-android-app.md#qr-content)). The webhook signature always uses the fixed canonical path `/api/webhook/<id>` without that prefix (see [HS-1](#request-format)).
2. TLS **should** be terminated at a reverse proxy, which also forwards `X-Forwarded-For` (see [Reverse proxy rules](#reverse-proxy-rules)). Terminating TLS in HA itself is also allowed. The rest of this document assumes a proxy.
3. The integration **must not** use the webhook `local_only` option for phone webhooks, because phones send over mobile data. `local_only` rejects non-local `request.remote` and all HA Cloud connections. Verified ([HA webhook source][ha-webhook], accessed 2026-11-21).
4. Because HA is public, the operator **must** apply HA core, `auth_oidc` and Authentik security updates promptly. HA has published several remotely exploitable advisories, and the 2023 Supervisor advisory advised not exposing HA if you cannot upgrade. Verified ([GHSA-2j8f-h4mr-qr25][ghsa-2j8f]; [HA core advisories index][ha-advisories], accessed 2026-11-21).

### Exposed surface

| Path | Authentication | Used by | Notes |
|---|---|---|---|
| `/heatwise/` (static app, manifest, service worker) | None (static assets) | Browser, PWA, Android WebView | Serving is owned by [04](04-ha-integration.md#static-ui-serving-and-panel). Must contain no secrets. |
| `/auth/authorize`, `/auth/login_flow`, `/auth/providers`, `/auth/token`, `/auth/revoke`, `/.well-known/oauth-authorization-server` | OAuth flow or refresh token | All interactive clients, including the Android app's native login component (authorize in the Auth Tab; token exchange, refresh and revoke from native code, see [Android app login](#android-app-login-browser-login)) | HA's standard OAuth endpoints. Verified ([HA Authentication API][ha-auth-api], accessed 2026-11-21). |
| `/auth/oidc/*`, `/static/auth_oidc/*` | OIDC flow | Interactive login via Authentik | Added by `auth_oidc`. Verified ([auth_oidc `__init__.py`][oidc-init]; [injected auth page][oidc-injected], accessed 2026-11-21). |
| `/api/websocket` | HA access token in the WS `auth` message | Web UI (browser, PWA, WebView); HA's own frontend | Admin checks for configuration commands are owned by [04](04-ha-integration.md#websocket-commands). |
| `/api/...` (REST) | Bearer access token | Companion app, other HA clients | — |
| `GET /api/heatwise/version` | **None** (`requires_auth=False`) | Android app, web UI, uptime monitor | Defined in [04](04-ha-integration.md#api-version-endpoint), rules in [11](11-updates-and-versioning.md#api-compatibility-handshake). It **must** return only version numbers (`integration_version`, `api_version`, `min_client_api_version`). It **must never** return secrets, user, room or device data. It reveals the integration version to anyone, which is an accepted fingerprinting risk. |
| `/api/webhook/<webhook_id>` | **None at HA level.** Heatwise adds per-device HMAC. | Android app: one webhook per paired device. Body `type` is `pair_confirm`, `geofence`, `status` or `action`. | `requires_auth = False`. Verified ([HA webhook source][ha-webhook], accessed 2026-11-21). |

### HA `http` hardening

| Setting | HA default | Required / recommended value | Notes | Status |
|---|---|---|---|---|
| `use_x_forwarded_for` | Effectively off | **Must** be `true` behind a proxy | Must be set together with `trusted_proxies`. A request carrying `X-Forwarded-For` while this is off, or arriving from an untrusted proxy, gets **400** and an error is logged. `request.remote` becomes the rightmost untrusted IP. | Verified ([HA http `__init__.py`][ha-http-init]; [HA `forwarded.py`][ha-http-forwarded], accessed 2026-11-21) |
| `trusted_proxies` | None | **Must** list the proxy's address or network | Network/mask notation (`192.168.1.0/24`, not `192.168.1.50/24`). A network cannot be both a trusted proxy and in `trusted_networks`. | Verified ([HA HTTP docs][ha-http-docs]; [HA auth providers docs][ha-auth-providers], accessed 2026-11-21) |
| `ip_ban_enabled` | `true` | Keep `true` | Bans are stored in `ip_bans.yaml`, never expire, and block **every** request from that IP, including webhooks, with 403. Each failed login creates a persistent notification. | Verified ([HA `ban.py`][ha-http-ban]; [HA HTTP docs][ha-http-docs], accessed 2026-11-21) |
| `login_attempts_threshold` | **`-1`** (no bans) | **Should** be set, for example 5–10, **only after** `trusted_proxies` is correct | With the default, bans never trigger even though `ip_ban_enabled` is `true`. If `trusted_proxies` is wrong, the proxy's own IP gets banned and HA becomes unreachable for everyone. Failed attempts are counted from login-flow `invalid_auth`/`invalid_code`, WS `auth_invalid` and `HTTPUnauthorized` responses. | Verified ([HA http `const.py`][ha-http-const]; [HA `ban.py`][ha-http-ban]; [HA login flow][ha-login-flow], accessed 2026-11-21) |
| `use_x_frame_options` | `true` | Keep `true` | Clickjacking protection, added after CVE-2023-41897. | Verified ([HA http `__init__.py`][ha-http-init]; [HA core advisories index][ha-advisories], accessed 2026-11-21) |
| Configuration method | — | — | The 2026 HTTP docs present these settings as UI options: saving restarts HA, and an admin must confirm within 5 minutes or HA reverts. The docs also say the default port is 80 on HA OS from 2026.8. Neither was cross-checked against release notes. | Unverified (single source: [HA HTTP docs][ha-http-docs], accessed 2026-11-21) |

Further rules:

- Unbanning means editing `ip_bans.yaml` and restarting. The operator **should** know how to do this before setting a threshold, and **should** check the "Login attempt failed" notifications from time to time.
- Mobile carriers often put many users behind one CGNAT address. A ban triggered by an attacker on the same address could also block a household phone. This is an accepted residual risk of a finite threshold. Webhook verification failures never feed the ban counter (see [Rate limiting and logging](#rate-limiting-and-logging)).

### Transport security for the Android app

These rules are requirements on [06](06-android-app.md#wrapper-architecture). They are listed here because they are security controls.

| Rule | Basis |
|---|---|
| The app **must** require `https://` for a public base URL. Cleartext **may** be allowed only if [06](06-android-app.md) explicitly supports `http://` LAN URLs. Cleartext is disabled by default for API 28+ targets. | Verified ([Android network security config][android-nsc], accessed 2026-11-21) |
| The app **should** trust system and user CA certificates, so self-hosters with a private CA can install their root on the phone. The app **must not** pin certificates: every user's HA has a different, often rotated, certificate, and a pin without a backup pin breaks connectivity until an app update. | Verified facts ([Android network security config][android-nsc], accessed 2026-11-21). The no-pinning choice is a recommendation. |
| `onReceivedSslError` **must** cancel and never proceed or prompt. | Verified ([Android WebViewClient][android-wvclient], accessed 2026-11-21) |
| The WebView navigation allow-list **must** contain only the HA origin. Login runs in an Auth Tab or Custom Tab, never in the WebView ([Android app login](#android-app-login-browser-login)), so the identity-provider origin is not allow-listed. All other URLs open in the system browser. | Design rule. Allow-listing scheme and host is Google's advice. Verified ([Android insecure WebView native bridges][android-insecure-bridges], accessed 2026-11-21) |
| For API 37+ targets (the app targets 37, [06](06-android-app.md#network-security-configuration)), Certificate Transparency is on by default and is skipped automatically for `user` and inline trust anchors. A private CA **should** therefore be installed as a user CA. Heatwise does not opt out of CT. | Verified ([Android network security config][android-nsc], accessed 2026-11-21) |

---

## HA OAuth for the web UI

The web UI logs in with HA's standard OAuth flow through `home-assistant-js-websocket` ([DC-3](design-constraints.md#dc-3)). Inside the Android app the same UI does not run this flow itself: it receives access tokens from native code ([Android app login](#android-app-login-browser-login)). UI behaviour (redirects, banners, the signed-out state) is owned by [05 – Authentication in the UI](05-web-ui.md#authentication-in-the-ui). This section owns the **security facts and rules**.

| Topic | Fact | Status |
|---|---|---|
| `client_id` / `redirect_uri` | `client_id` must be an http(s) URL. If `redirect_uri` has the same scheme, host and port as `client_id`, HA accepts it without fetching anything. Custom URL schemes are hard-coded only for the official iOS and Android client IDs. | Verified ([HA `indieauth.py`][ha-indieauth]; [HA Authentication API][ha-auth-api], accessed 2026-11-21) |
| Auth code | Single use, valid for 10 minutes. PKCE supports only `S256`. Token responses send `Cache-Control: no-store`. HA's OAuth uses no cookies. | Verified ([HA auth component][ha-auth-comp], accessed 2026-11-21) |
| Access token lifetime | 30 minutes (`expires_in` 1800). | Verified ([HA auth `const.py`][ha-auth-const], accessed 2026-11-21) |
| Refresh token lifetime | OAuth-issued ("normal") refresh tokens **expire after 90 days without use**. Each use moves the expiry to last use + 90 days. Long-lived tokens have no expiry timer (default lifespan 10 years). | Verified ([HA auth `const.py`][ha-auth-const]; [HA `auth_store.py`][ha-auth-store]; [HA auth `__init__.py`][ha-auth-init], accessed 2026-11-21) |
| Rotation | A refresh response contains **no new refresh token**: HA does not rotate refresh tokens. On refresh, `client_id` must equal the token's stored `client_id`. | Verified ([HA auth component][ha-auth-comp], accessed 2026-11-21) |
| Revocation | `POST /auth/revoke` revokes the refresh token and every access token issued from it. Deactivating a user deletes all of that user's refresh tokens. | Verified ([HA Authentication API][ha-auth-api]; [HA auth `__init__.py`][ha-auth-init], accessed 2026-11-21) |
| `limitHassInstance` | When `true`, `getAuth` rejects a callback whose `hassUrl`/`clientId` in `state` does not match. This defends against CVE-2023-41896, where an attacker-supplied `hassUrl` pointed the frontend at a fake WebSocket server. | Verified ([js-websocket `auth.ts`][haws-auth]; [GHSA-cr83-q7r2-7f5q][ghsa-cr83], accessed 2026-11-21) |
| `hassTokens` | The HA frontend keeps its tokens in `localStorage["hassTokens"]`, and only when "keep me logged in" was used. The format is internal. Sharing it would share one refresh token between both apps. | Verified ([HA frontend `token_storage.ts`][fe-token-storage], accessed 2026-11-21) |
| `local_only` users | Rejected on every bearer and signed-path request from a non-local IP, not only at login. | Verified ([HA `auth.py`][ha-http-auth]; [HA `auth_util.py`][ha-http-authutil], accessed 2026-11-21) |

Rules:

- **OA-1** The web UI **must** call `getAuth` with `limitHassInstance: true`.
- **OA-2** The web UI **must** use a same-origin `client_id` that identifies the app, `<origin>/heatwise/`, and a same-origin `redirect_uri` under `/heatwise/`. This lets users and admins tell Heatwise sessions apart in Profile → Security and revoke them on their own. Recommendation (Medium), derived from [HA `indieauth.py`][ha-indieauth]. In the Android app the web UI does not hold a refresh token at all: **native code holds the HA refresh token** under the app's own `client_id` (AL-2, AL-6) and gives the WebView UI only access tokens.
- **OA-3** The web UI **must** store tokens under its own `localStorage` key (`heatwise.tokens`). It **must not** read, write or revoke `hassTokens`.
- **OA-4** After the OAuth callback, `code` and `state` **must** be removed from the URL, because the library does not remove them. Verified ([js-websocket `auth.ts`][haws-auth], accessed 2026-11-21).
- **OA-5** Our own OAuth **must** run only as a top-level navigation, never inside a frame. With `auth_oidc` the flow redirects to Authentik, which is reported to send `X-Frame-Options: DENY`. Unverified (secondary: search snippet of [goauthentik#9712][ak-9712], accessed 2026-11-21). The sidebar panel (url_path `heatwise-panel`) is **link-only**: it shows an "Open Heatwise" button that opens `/heatwise/` in a new browser tab, where the web UI runs its normal standalone login. The panel never embeds the app, never uses `hass.connection`, holds no tokens and never frames Authentik ([OQ-005](open-questions.md#oq-005); specified in [04](04-ha-integration.md#static-ui-serving-and-panel) and [05](05-web-ui.md#sidebar-panel-embedded-mode)).
- **OA-6** HA tokens **must never** flow from the WebView to native code. In the Android app only the native login component holds an HA refresh token ([Android app login](#android-app-login-browser-login)); the tile, widget and notification actions **must not** use HA tokens at all and talk to HA only through the signed webhook ([Native tile and widget actions](#native-tile-and-widget-actions)).

> **Decided ([OQ-005](open-questions.md#oq-005), 2026-11-22):** the sidebar panel is link-only ([05 – Sidebar panel](05-web-ui.md#sidebar-panel-embedded-mode), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md)). Security view: the panel creates no session, stores no tokens and frames nothing; the web UI it opens has the same security properties as when opened directly. The panel element is still integration code running inside HA's frontend, so it stays minimal: a fixed explanation and the button, with no user-controlled strings rendered. The embedded variants (`panel_custom` with `hass.connection`, iframe panel) are dropped.

---

## Authentik and auth_oidc

Decision ([DC-6](design-constraints.md#dc-6), authoritative): **Authentik** provides login through the community OIDC integration **`auth_oidc`**. Authentik is involved **only at login**, and standard HA access and refresh tokens keep working for the web UI and the Android app (whose login moved to the browser, [DC-6](design-constraints.md#dc-6) amended, [OQ-038](open-questions.md#oq-038)).

> **Decided ([OQ-033](open-questions.md#oq-033), 2026-11-21):** Keep `auth_oidc`, pin the installed version to a tested release, and test login with each HA update (AU-1, AU-2). Break-glass and existing HA tokens cover a breakage.

### Component facts

| Fact | Status |
|---|---|
| Name "OpenID Connect/SSO Authentication". Repo `christiaangoossens/hass-oidc-auth`. Domain `auth_oidc`. MIT licence. Config flow supported. Requirements `aiofiles`, `joserfc`. | Verified ([hass-oidc-auth repository][oidc-repo]; [manifest.json][oidc-manifest], accessed 2026-11-21) |
| It is in the **HACS default list**. Install **only releases** (HACS, or the `hass-oidc-auth.zip` asset), never `main`. | Verified ([HACS default list][hacs-default]; [auth_oidc FAQ][oidc-faq], accessed 2026-11-21) |
| First stable release v1.0.1 on 2026-04-20. Latest **v1.2.1 on 2026-08-19**. Single maintainer, about 1.2k stars. No release for about 3 months as of 2026-11-21. | Verified ([auth_oidc releases][oidc-releases], accessed 2026-11-21) |
| Advisory **GHSA-gg9c-6c2r-6x28** (Moderate): open redirect and origin-level XSS on `/auth/oidc/welcome`, fixed in **v1.2.0**. No independent security audit found (searched the repo, README, FAQ and advisories). | Verified ([auth_oidc advisories][oidc-advisories], accessed 2026-11-21). Absence of an audit: Unverified. |
| It relies on **private HA internals**: it modifies `hass.auth._providers` and replaces the core `/auth/authorize` route, so an HA core update can break login. | Verified ([auth_oidc `__init__.py`][oidc-init]; [injected auth page][oidc-injected], accessed 2026-11-21) |

Requirements:

- **AU-1** The installed `auth_oidc` version **must** be ≥ 1.2.0 and **must** be pinned to a release that was tested with the running HA version. It **should** be the latest such release.
- **AU-2** The operator **should** read `auth_oidc` release notes and test login after every HA core update. The break-glass account covers a breakage (see [Break-glass access](#break-glass-access)).

### HA-side configuration

| Setting | Recommended value | Reason | Status |
|---|---|---|---|
| Config method | UI config flow (Settings → Devices & services, "OpenID Connect/SSO Authentication", Authentik preset) **or** YAML, **not both**. Some advanced options are YAML-only. | — | Verified ([auth_oidc configuration guide][oidc-config], accessed 2026-11-21) |
| Changes take effect | After an HA **restart** (`async_unload_entry` returns `False`) | Plan maintenance windows | Verified ([auth_oidc `__init__.py`][oidc-init], accessed 2026-11-21) |
| Client type | **Public** client with PKCE (`disable_rfc7636: false`, the default). Confidential also works. | No client secret to manage | Verified ([auth_oidc configuration guide][oidc-config]; [auth_oidc README][oidc-repo], accessed 2026-11-21) |
| `id_token` checks | JWKS signature, alg (default RS256), `iss`, `aud`, `sub`, `exp`/`nbf`/`iat` (5 s leeway), nonce. OIDC access and refresh tokens are **not stored**. | — | Verified ([auth_oidc `oidc_client.py`][oidc-client], accessed 2026-11-21) |
| `roles.admin` | A dedicated Authentik group, for example `ha-admins`. The default `admins` does not match Authentik's built-in admin group. | Least privilege | Verified ([auth_oidc configuration guide][oidc-config], accessed 2026-11-21) |
| `roles.user` | A group, for example `ha-users`. When set, users in none of the role groups are **rejected**. | Only household members can log in | Verified ([auth_oidc configuration guide][oidc-config], accessed 2026-11-21) |
| `automatic_user_linking` | **`false`** (the default). Enable only temporarily while migrating existing local users. | The docs warn of account takeover / MFA bypass | Verified ([auth_oidc configuration guide][oidc-config]; [Authentik HA integration guide][ak-ha], accessed 2026-11-21) |
| `features.default_redirect` | **`false`** (recommended) | Keeps the welcome page with its "other" link to the local login reachable from every client, including the Android app's Auth Tab, at the cost of one extra click | Facts Verified ([auth_oidc `welcome.py`][oidc-welcome]; [auth_oidc configuration guide][oidc-config], accessed 2026-11-21). Choice: recommendation (Medium). |
| `include_groups_scope` | Default (`true`). Set `false` if Authentik rejects the unknown `groups` scope. | Authentik has no `groups` scope. The `groups` claim comes from the `profile` scope mapping. How Authentik treats the unknown scope is Unverified. | Verified for scopes ([Authentik OAuth2 provider docs][ak-oauth2]; [Authentik blueprint][ak-blueprint], accessed 2026-11-21) |
| MFA | Enforce in **Authentik** (authenticator stage in the flow). The provider reports `support_mfa = False`, so HA MFA does not apply to OIDC users. | — | Verified ([auth_oidc `provider.py`][oidc-provider]; [HA MFA docs][ha-mfa], accessed 2026-11-21) |

### Authentik-side configuration

| Setting | Value | Status |
|---|---|---|
| Object | Applications → Create with Provider → **OAuth2/OpenID Connect** | Verified ([auth_oidc Authentik guide][oidc-authentik]; [Authentik HA integration guide][ak-ha], accessed 2026-11-21) |
| Redirect URI | **Strict**: `https://<ha-host>/auth/oidc/callback` | Verified ([auth_oidc Authentik guide][oidc-authentik], accessed 2026-11-21) |
| Signing key | Select a certificate key pair, which gives **RS256** with JWKS. Without one, Authentik uses HS256 with the client secret. | Verified ([Authentik OAuth2 provider docs][ak-oauth2]; [auth_oidc Authentik guide][oidc-authentik], accessed 2026-11-21) |
| Discovery URL | `https://<authentik>/application/o/<slug>/.well-known/openid-configuration` | Verified ([auth_oidc Authentik guide][oidc-authentik], accessed 2026-11-21) |
| Access policy | Bind the allowed group(s) or users to the application, in addition to `roles.user` on the HA side | Verified ([auth_oidc configuration guide][oidc-config]; [auth_oidc Authentik guide][oidc-authentik], accessed 2026-11-21) |
| "Block other login methods" | **Never enable.** It would lock out the break-glass account. | Lockout warning Verified ([Authentik HA integration guide][ak-ha], accessed 2026-11-21) |

### Login flows

**Web UI and PWA.** `auth_oidc` treats only `client_id`s that start with `https://home-assistant.io/` as mobile, so Heatwise clients (including the Android app's browser login below) take the desktop path. Heatwise receives a **normal HA auth code** at its own `redirect_uri`. Verified from source, not run end to end ([injected auth page][oidc-injected]; [welcome.py][oidc-welcome]; [finish.py][oidc-finish]; [callback.py][oidc-callback]; [provider.py][oidc-provider], accessed 2026-11-21). v1.1.1 explicitly "restores login for external OAuth2 apps", which supports this. Verified ([auth_oidc releases][oidc-releases], accessed 2026-11-21).

```mermaid
sequenceDiagram
  autonumber
  participant UI as Web UI (/heatwise/)
  participant HA as HA /auth/authorize (patched by auth_oidc)
  participant OI as auth_oidc /auth/oidc/*
  participant AK as Authentik
  UI->>HA: GET /auth/authorize?client_id=<origin>/heatwise/&redirect_uri=...&code_challenge=...
  HA->>OI: redirect /auth/oidc/welcome?redirect_uri=<b64 authorize URL>
  Note over OI: Welcome page: "Login with Authentik" + "other" link<br/>(skipped if default_redirect: true)
  OI->>AK: /auth/oidc/redirect → Authentik authorize (PKCE, nonce)
  AK-->>OI: /auth/oidc/callback?code=... (user authenticated + MFA in Authentik)
  OI->>HA: /auth/oidc/finish POSTs back to /auth/authorize?...&skip_oidc_redirect=true
  HA-->>UI: redirect_uri?code=<HA auth code>&state=...
  UI->>HA: POST /auth/token (code + code_verifier)
  HA-->>UI: HA access token (30 min) + refresh token (90 days unused)
```

Facts that affect the flow:

- `auth_oidc` binds its login state to the **client IP** through a 5-minute first-party `auth_oidc_state` cookie. A phone that switches between Wi-Fi and mobile data in the middle of a login may have to retry. Verified ([auth_oidc `provider.py`][oidc-provider], accessed 2026-11-21).
- If Authentik federates to **Google** sign-in, Google blocks embedded WebViews (`disallowed_useragent`). Verified ([Google Developers Blog][google-webview-oauth], accessed 2026-11-21). No Heatwise client logs in inside a WebView any more (the Android app uses the browser, below), so this no longer limits Heatwise logins.

#### Android app login (browser login)

> **Decided ([OQ-038](open-questions.md#oq-038), 2026-11-21):** The Android app signs in to HA in the browser (Auth Tab, Custom Tab fallback) and keeps the HA refresh token in native code, encrypted with a Keystore key; the WebView UI gets only access tokens over the origin-restricted, top-frame-only bridge. The [DC-6](design-constraints.md#dc-6) rule that HA tokens keep working for the web UI and WebView is amended accordingly.

This section owns the security rules of the Android login. The client steps (screens, bridge messages, storage layout) are in [06 – Login in the browser](06-android-app.md#login-in-the-browser).

Facts the design relies on:

| Fact | Status |
|---|---|
| Google recommends **Auth Tab** for OAuth/OIDC identity providers. It returns either through a custom scheme (no Digital Asset Links needed) or through an https URL (Digital Asset Links required), and falls back to a Custom Tab on browsers without Auth Tab support. Clients follow RFC 8252 (PKCE, `state`). | Verified ([Auth Tab guide][authtab], accessed 2026-11-21) |
| HA's own frontend supports an "external auth" mode in which the native app keeps the login and hands access tokens to the page through `getExternalAuth` / `revokeExternalAuth` callbacks (on Android via `externalAppV2`, which needs WebView message-listener support). | Verified ([HA external auth][ha-ext-auth], accessed 2026-11-21) |
| `addWebMessageListener` injects the bridge only into frames whose origin matches `allowedOriginRules`. | Verified ([AndroidX WebViewCompat][android-wvcompat], accessed 2026-11-21) |
| The listener can tell whether a message came from the main frame, so native code can answer only the top-level frame. | Unverified (API detail not covered by the cited research); confirm in the prototype ([OQ-034](open-questions.md#oq-034)) |
| Token exchange, refresh (no refresh-token rotation, `client_id` must match), 30-minute access tokens, 90-day sliding refresh expiry, and `POST /auth/revoke` | Verified (see [HA OAuth for the web UI](#ha-oauth-for-the-web-ui)) |

```mermaid
sequenceDiagram
  autonumber
  participant WV as WebView UI (/heatwise/)
  participant N as Native login component
  participant KS as Android Keystore
  participant AT as Auth Tab / Custom Tab (browser)
  participant HA as HA /auth/* (patched by auth_oidc)
  participant AK as Authentik
  WV->>N: bridge get_external_auth (no token yet)
  N->>AT: open /auth/authorize?client_id=…&redirect_uri=…&state=…&code_challenge=… (S256)
  AT->>HA: GET /auth/authorize
  HA->>AK: auth_oidc welcome → Authentik login (password, TOTP or passkey in the real browser)
  AK-->>HA: /auth/oidc/callback → /auth/oidc/finish → /auth/authorize?…&skip_oidc_redirect=true
  HA-->>AT: redirect_uri?code=<HA auth code>&state=…
  AT-->>N: redirect delivered to the app (custom scheme or App Link, Unverified which)
  N->>N: check state
  N->>HA: POST /auth/token (code + code_verifier, client_id)
  HA-->>N: access token (30 min) + refresh token
  N->>KS: encrypt refresh token with non-exportable AES-GCM key, store in no-backup storage
  N-->>WV: bridge reply {access_token, expires_in} (top frame, HA origin only)
  Note over WV: home-assistant-js-websocket uses an external-auth object:<br/>token kept in memory, asks native again before expiry
  WV->>N: get_external_auth (later)
  N->>HA: POST /auth/token (grant_type=refresh_token, same client_id)
  HA-->>N: new access token
  N-->>WV: {access_token, expires_in}
```

Rules:

- **AL-1** The Android app **must** sign in to HA only through an Auth Tab, with a Custom Tab as fallback, opening `<base URL>/auth/authorize` with PKCE `S256` and a fresh random `state`. It **must not** run the HA login inside the WebView. Login is offered only after pairing, because the base URL comes from the QR.
- **AL-2** Native code **must** exchange the code at `/auth/token` and keep the refresh token only in no-backup app storage, encrypted with a non-exportable Android Keystore AES-GCM key (Verified that Keystore keys can be non-exportable, [Android Keystore][android-keystore], accessed 2026-11-21). The refresh token **must never** be logged, written to crash reports, included in backups or device transfer, or passed to JavaScript.
- **AL-3** Access tokens **must** reach the WebView UI only as replies on the `addWebMessageListener` bridge restricted to the paired HA origin, and only to messages from the top-level frame. The web UI **must** keep them in memory, not in `localStorage`. `addJavascriptInterface` remains forbidden.
- **AL-4** The refresh token **must never** enter the WebView. Tile, widget and notification code **must not** use any HA token (OA-6); they use only the signed webhook.
- **AL-5** Sign-out (from the web UI through the bridge, or from native settings), "Forget pairing" and a signed revocation ([06 – Revocation](06-android-app.md#revocation)) **must** `POST` the refresh token to `/auth/revoke`, which also ends every access token issued from it, and then delete it. If HA is unreachable, the app **should** keep the encrypted token only to retry the revoke later, and **must** stop using it at once.
- **AL-6** The Android app **must** use its own `client_id`, distinct from the web UI's (OA-2), so its session can be told apart and revoked on its own in Profile → Security and by [Revocation](#revocation) step 4.

**`client_id` and `redirect_uri` (Unverified).** HA accepts a `redirect_uri` without any fetch only when it has the same scheme, host and port as the `client_id`; otherwise it fetches the `client_id` page (first 10 KB) and looks for `<link rel="redirect_uri">`. Custom URL schemes are hard-coded only for the official iOS and Android client IDs. Verified ([HA `indieauth.py`][ha-indieauth], accessed 2026-11-21). Two options remain, and neither is confirmed:

| Option | How | Open points |
|---|---|---|
| **A. Custom scheme** (preferred if the prototype passes) | `client_id` = an https page the integration serves under `/heatwise/`, carrying `<link rel="redirect_uri">` with an app-specific custom-scheme URI. The Auth Tab returns through that scheme, which needs no Digital Asset Links. | **Unverified** whether HA's IndieAuth checks accept a custom-scheme `redirect_uri` found through the link tag for a non-official `client_id`, and whether HA can fetch its own public `client_id` URL from behind the proxy. Another app could register the same scheme; PKCE makes an intercepted code useless without the verifier. |
| **B. App Link on the HA host** | `redirect_uri` = an https URL on the HA host (same host as `client_id`, so HA accepts it without a fetch). | An https Auth Tab return needs Digital Asset Links on the HA host. **Unverified** whether the integration can serve `/.well-known/assetlinks.json` there; it reintroduces the per-host asset-links file that ruled out TWA. |

The choice **must** be settled by a prototype test, tracked with the other WebView and PWA prototype cases in [OQ-034](open-questions.md#oq-034). Like those cases, it runs during MVP development and must pass, with its result logged, before the first release that relies on it (the P2 Android app).

**Security consequence.** The earlier design kept every HA token out of native code, because bridging tokens to native code is the pattern behind GHSA-7jp2-p2fw-mgvf (Verified, [GHSA-7jp2-p2fw-mgvf][ghsa-7jp2], accessed 2026-11-21). Native code now **holds an HA refresh token**. It grants everything the signed-in HA user can do, not just Heatwise control, and for an admin user that means admin rights (own analysis). What changes:

- **Better:** a same-origin XSS inside the WebView can no longer read a long-lived refresh token from `localStorage`. It can only ask the bridge for 30-minute access tokens while the app is open (T-06, T-07). Passkeys and Google-federated Authentik logins work, because the login runs in the real browser (expected; confirm in the prototype).
- **New exposure:** code running inside the app's process, for example on a rooted or compromised phone, can use the refresh token. Keystore keeps the key material out of the process but does not stop the app's own process from decrypting (T-17).
- **Mitigations:** AL-2 to AL-6, the bridge restrictions in [Client obligations](#client-obligations-summary-for-06), backup exclusion, revocation on sign-out, forget and signed revoke, the 90-day expiry of unused refresh tokens, and the [offboarding procedure](#role-mapping-and-user-lifecycle), which deletes all of a user's refresh tokens.

**HA Companion app.** It uses a **device-code flow**: the app shows a code, the user logs in through Authentik in the phone's browser and enters the code on `/auth/oidc/finish`, and the app continues on its own. After login the Companion app holds normal HA tokens, and existing Companion sessions are unaffected. Verified ([auth_oidc FAQ][oidc-faq]; [welcome.py][oidc-welcome]; [auth_oidc releases][oidc-releases], accessed 2026-11-21). Heatwise does not depend on the Companion app.

**Local login (break-glass).** Use the welcome page's "other" link, or `https://<ha-host>/?skip_oidc_redirect=true` (needed when `default_redirect: true`). See [Break-glass access](#break-glass-access).

### Role mapping and user lifecycle

- The groups claim (default `groups`) is mapped as follows: `roles.admin` → `system-admin`, `roles.read_only` → `system-read-only`, `roles.user` → `system-users`. Admin takes precedence. Verified ([auth_oidc configuration guide][oidc-config]; [auth_oidc `oidc_client.py`][oidc-client], accessed 2026-11-21).
- **Roles are applied only when the HA user is first created.** Later group changes in Authentik are **not** synced. To promote or demote someone, an admin **must** change the user's group in HA as well. Verified ([auth_oidc FAQ][oidc-faq]; [auth_oidc configuration guide][oidc-config], accessed 2026-11-21).
- The credential stores only the OIDC `sub` and is matched on it. A new `sub` creates a **new HA user**, plus a `person` by default (`automatic_person_creation: true`). If Authentik is rebuilt and users get new `sub` values, duplicate HA users appear. Verified ([auth_oidc `provider.py`][oidc-provider]; [auth_oidc configuration guide][oidc-config], accessed 2026-11-21). Backup implications are in [10](10-resilience-and-backup.md#backup).
- Heatwise admin checks use the HA user's admin flag (see [04](04-ha-integration.md#websocket-commands)). Authentik group membership matters only at first login.

**Offboarding (must).** There is no session management and no front-channel or back-channel logout. A user disabled in Authentik **stays logged in to HA** until their refresh token expires or they log out. Because refresh tokens slide forward by 90 days on every use, an active client stays logged in indefinitely. Verified ([auth_oidc FAQ][oidc-faq]; [HA `auth_store.py`][ha-auth-store], accessed 2026-11-21). To remove a person, an admin **must**:

1. Deactivate or delete the HA user. This deletes all of the user's refresh tokens. Verified ([HA auth `__init__.py`][ha-auth-init], accessed 2026-11-21).
2. Delete any long-lived tokens the user created.
3. Revoke every [paired device](00-overview.md#glossary) whose `owner_user_id` is that user (see [Revocation](#revocation)).
4. Disable the user in Authentik, so they cannot create a new session.

### Effect on tokens and existing clients

- Existing `homeassistant`-provider credentials, their refresh tokens and long-lived tokens are untouched. HA tokens are never tied to Authentik tokens, and refresh never contacts Authentik. Verified (code reading: [auth_oidc `__init__.py`][oidc-init]; [provider.py][oidc-provider]; [oidc_client.py][oidc-client], accessed 2026-11-21).
- Webhooks are unaffected: `WebhookView.requires_auth = False`, and `auth_oidc` touches only `/auth/authorize` and `/auth/oidc/*`. Verified ([HA webhook source][ha-webhook]; [auth_oidc `__init__.py`][oidc-init], accessed 2026-11-21).
- If `auth_oidc` is **removed**, refreshing the tokens of OIDC-only users fails (`InvalidProvider`), while unexpired access tokens still pass. Verified, Medium-High (code reading: [HA auth `__init__.py`][ha-auth-init], accessed 2026-11-21).
- `trusted_networks` can coexist with OIDC since v1.1.0. If it comes first and the client is on a trusted network, the OIDC redirect is skipped. HA MFA does not apply to `trusted_networks` logins. Verified ([auth_oidc releases][oidc-releases]; [HA auth providers docs][ha-auth-providers], accessed 2026-11-21). Heatwise does not require `trusted_networks` and **should not** rely on it.

### Authentik outage

[DC-6](design-constraints.md#dc-6) says an Authentik outage should only block new logins. **Verified**, with caveats:

| Keeps working | Blocked | Basis |
|---|---|---|
| Every client that already holds an HA refresh token: web UI, PWA, the Android app (refresh token in native code), Companion app. Access tokens (30 min) are refreshed by HA alone, and the refresh token stays valid as long as it was used within the last 90 days. | New OIDC logins on **all** clients, including Companion device-code logins. | Verified ([HA auth `const.py`][ha-auth-const]; [HA auth component][ha-auth-comp]; [auth_oidc `oidc_client.py`][oidc-client], accessed 2026-11-21) |
| Webhooks (presence events, pairing confirmation) | Pairing a **new** phone if nobody is logged in to the web UI (pairing needs an authenticated session) | Derived |
| Break-glass login via the "other" link or `?skip_oidc_redirect=true` | — | Verified ([welcome.py][oidc-welcome]; [auth_oidc configuration guide][oidc-config], accessed 2026-11-21) |
| HA restart while Authentik is down: the provider still registers, because the discovery document is fetched lazily | — | Medium: inferred from [auth_oidc `oidc_client.py`][oidc-client] and [`__init__.py`][oidc-init], not tested |

A client unused for more than 90 days needs a fresh login. During an outage that means the break-glass account. Failure-mode handling is in [10](10-resilience-and-backup.md#failure-modes).

---

## Reverse proxy rules

Decision ([DC-6](design-constraints.md#dc-6), authoritative): "If any reverse-proxy forward-auth is placed in front of HA, `/api/webhook/*` must bypass it; document this."

Rules for the reverse proxy in front of HA:

- **RP-1** The proxy **must** terminate TLS, forward `X-Forwarded-For` (and `X-Forwarded-Proto`/`-Host`), and support WebSocket upgrade on `/api/websocket`.
- **RP-2** The proxy's address **must** be in HA's `trusted_proxies` (see [HA `http` hardening](#ha-http-hardening)).
- **RP-3** `/api/webhook/*` **must** bypass any forward-auth or other authentication layer ([DC-6](design-constraints.md#dc-6)). The proxy **must** pass the request body unmodified and **must not** strip `X-Heatwise-*` headers, because the HMAC covers the raw body bytes and these headers.
- **RP-4** The proxy **must not** cache `/api/`, `/auth/`, `/heatwise/index.html` or the service worker. Versioned static assets under `/heatwise/` **may** be cached. Verified for HA's own paths ([HA HTTP docs][ha-http-docs], accessed 2026-11-21). Applying it to `/heatwise/` is derived.
- **RP-5** Proxy access logs contain webhook IDs in URLs. They **should** be treated as sensitive, kept for a short time, or have `/api/webhook/<id>` masked. Request and response bodies **must not** be logged: responses carry ring configuration with the home coordinates, and the `pair_confirm` response carries the device's long-term key ([Confirmation](#confirmation)). `/auth/token` request and response bodies (codes, refresh and access tokens) **must not** be logged either.
- **RP-6** The proxy **may** add rate limits on `/auth/*` and `/api/webhook/*` and **may** geo-block. Limits **must** leave room for legitimate WorkManager retry bursts (see [06](06-android-app.md#event-queue)).

> **Decided ([OQ-007](open-questions.md#oq-007), 2026-11-21):** The only supported setup is **no forward-auth on the HA host**: the proxy does TLS and `X-Forwarded-For` only, and authentication is HA + `auth_oidc` + Authentik MFA. The [DC-6](design-constraints.md#dc-6) webhook-bypass rule (RP-3) stays as the minimum for anyone who keeps forward-auth anyway, and such setups are unsupported, with the bypass list below.

Why bypassing only `/api/webhook/*` is not enough: forward-auth (for example the Authentik proxy outpost) authenticates with the browser's Authentik session cookie and answers everything else with a login redirect. The Heatwise web UI, PWA and Android app use HA bearer tokens on `/auth/token`, `/api/websocket` and `/api/*`, the Companion apps do the same, and background requests cannot complete an interactive login. Authentik's proxy docs describe no bearer-token pass-through ([Authentik proxy provider docs][ak-proxy], accessed 2026-11-21). The `auth_oidc` FAQ says a proxy authentication layer "should" be removed after installing it ([auth_oidc FAQ][oidc-faq], accessed 2026-11-21). Community reports say whole-host proxy auth breaks the Companion app unless `/api/webhook/` is excluded (secondary: [N. Colomer blog][ncolomer]; [HA community mTLS guide][ha-community-mtls], accessed 2026-11-21).

Minimum bypass list if forward-auth is kept anyway (unsupported; derived, Medium):

| Path(s) | Why |
|---|---|
| `/api/webhook/` | Phone presence events, pairing confirmation ([DC-6](design-constraints.md#dc-6)) |
| `/api/websocket` | Web UI / PWA / WebView (and HA's own frontend), using bearer tokens in the WS auth message |
| `/api/` | Bearer REST (Companion app), and the unauthenticated Heatwise version endpoint `/api/heatwise/version` ([04](04-ha-integration.md#api-version-endpoint)) |
| `/auth/token`, `/auth/revoke` | Token exchange and refresh (form POST without cookies) |
| `/auth/authorize`, `/auth/login_flow`, `/auth/providers`, `/auth/oidc/` | Otherwise the user logs in twice, and background clients fail |
| `/.well-known/oauth-authorization-server` | PKCE discovery by `home-assistant-js-websocket` |
| `/static/auth_oidc/` | `auth_oidc` injection script |
| `/manifest.json`, HA service-worker files, `/heatwise/` (including its manifest and service worker) | Fetched without credentials |

Authentik's "Unauthenticated Paths" are regexes matched against the path (proxy / single-app mode) or the **full URL** (domain-level mode). A regex that fails to compile is **skipped with only a warning**. Verified ([Authentik proxy provider docs][ak-proxy], accessed 2026-11-21). If a domain-level outpost protects other apps on the same domain, the HA host **must** be excluded entirely.

---

## Webhook HMAC signing

This section is the single definition of the per-device signing scheme ([DC-5](design-constraints.md#dc-5), [DC-6](design-constraints.md#dc-6)). The **message bodies** (`pair_confirm`, `geofence`, `status`, `action`) and the response body fields are owned by [06 – Geofence event payload](06-android-app.md#geofence-event-payload). What the integration **does** with a verified event (stale-event thresholds, home/away decisions) is owned by [09 – Presence and away](09-control-logic.md#presence-and-away). Webhook registration mechanics are owned by [04 – Webhook endpoint](04-ha-integration.md#webhook-endpoint).

### Goals

- **Authenticity and integrity, both directions:** only the paired phone can produce an accepted request, only the integration can produce a response the phone trusts, and neither body can be altered.
- **Replay resistance:** a captured request cannot be re-sent later.
- **Least information:** an authentication failure does not tell the caller which check failed.
- Not a goal: **confidentiality**. That comes from TLS. Phone-to-server bodies carry no coordinates, only ring and enter/exit ([DC-5](design-constraints.md#dc-5)). Server-to-phone ring configuration contains the home coordinates and relies on TLS for confidentiality.

### HA webhook behaviour the scheme must account for

| HA behaviour | Consequence for Heatwise | Status |
|---|---|---|
| The webhook ID is HA's only built-in credential. `async_generate_id()` returns `secrets.token_hex(32)` (256 bits). HA's own mobile_app docs say the webhook ID "is the credential". | The ID leaks easily (URLs, proxy logs). The HMAC key is a separate secret that never appears in a URL. | Verified ([HA webhook source][ha-webhook]; [HA mobile app docs][mobile-app-sending], accessed 2026-11-21) |
| **Default allowed methods are POST and PUT.** GET/HEAD must be enabled explicitly. Other methods get 405. | The integration **must** register each webhook with `allowed_methods` = POST only. | Verified ([HA webhook source][ha-webhook], accessed 2026-11-21) |
| **Unknown webhook IDs get an empty `200`** (so as not to reveal whether a hook exists). | An empty 200 is **not** proof of delivery. The client **must** require a valid signed JSON response (see [Responses](#responses)), and uses the `status` message to ask whether it is still paired ([06](06-android-app.md#revocation)). | Verified ([HA webhook source][ha-webhook], accessed 2026-11-21) |
| **Every exception raised in a webhook handler is caught and turned into HTTP 200**, including `HTTPUnauthorized`. So webhooks never reach `ban_middleware`, and **HA applies no rate limiting to webhooks**. | The handler **must return** its responses explicitly and never raise. A raised error would look like an empty 200 to the client and log a stack trace. There is therefore no "500 JSON" for handler faults: the client treats any unsigned or empty response as "not delivered". Rate limiting and replay protection **must** be implemented in the integration. | Verified ([HA webhook source (blob)][ha-webhook-blob]; [HA `ban.py` (blob)][ha-ban-blob], accessed 2026-11-21) |
| WS command **`webhook/handle`** lets **any authenticated HA user** trigger any webhook with any body and headers. | A non-admin HA user who learns a device's webhook ID could spoof that device's presence. HMAC is what stops this. | Verified ([HA webhook source][ha-webhook], accessed 2026-11-21) |
| Admin-only WS command `webhook/list` shows registered webhook IDs with their domain and name. | Admins can read every device's webhook ID. The HMAC key **must** be stored separately and **must never** be returned by any WebSocket command after the pairing payload. | Verified ([HA webhook source (blob)][ha-webhook-blob], accessed 2026-11-21) |
| The handler receives the full aiohttp request (raw body, headers, `request.remote` after `X-Forwarded-For` processing) and may return any response. Registering an ID that already exists raises `ValueError`. | HMAC verification (and response signing) is done entirely inside the integration. No HA core changes are needed. | Verified ([HA webhook source][ha-webhook], accessed 2026-11-21) |
| `MAX_UNAUTHENTICATED_BODY_SIZE` = 64 KiB is defined. Where it is enforced was not traced. | The handler enforces its own smaller limit. | Defined: Verified ([HA http `const.py`][ha-http-const], accessed 2026-11-21). Enforcement: Unverified. |

### Keys and identifiers

| Item | Format | Where it lives | Notes |
|---|---|---|---|
| `device_id` | UUID | Store, phone, every body | Stable identity of the paired device. It survives "re-pair this device" ([06](06-android-app.md#re-pairing)). Never a secret. |
| `webhook_id` | 64 hex characters (256 bits, `async_generate_id()`) | Store, phone, URL | **One HA webhook per paired device**, registered POST-only with `local_only=False`. Replaced only on re-pairing. Separate from the key. Appears in URLs, logs and `webhook/list`. Confidential, but not sufficient on its own. |
| `pairing_kid` | Short string, distinct from every `kid` of the device (for example `p1`) | Store (`devices.pairing_kid`, or `repair.pairing_kid` for a re-pair) until the device is active, QR, header of `pair_confirm` | Identifies the pairing key. Set to null when the device becomes active. |
| Pairing key `K_p` (QR field `pairing_key`) | **32 random bytes** from a CSPRNG, base64url without padding (43 characters) | Store (`devices.pairing_key`, or `repair.pairing_key`) until active. QR. Android Keystore only until `K` is stored. | Short-lived. Accepted **only** for signing `pair_confirm` and its response while the device is `pending` or `confirming`. Deleted when the device becomes active and never accepted again ([Confirmation](#confirmation)). |
| `kid` | Short string (for example `k1`, `k2`) | Store, phone, header | Identifies the long-term key generation. Issued in the `pair_confirm` response. Changes on every re-pairing. |
| HMAC key `K` (response field `key`) | **32 random bytes** from a CSPRNG, base64url without padding (43 characters) | Store (server). Android Keystore (phone). | The device's long-term key. Generated on a valid `pair_confirm` and delivered only in its signed response. Equal to the HMAC-SHA256 output length. RFC 2104 strongly discourages keys shorter than the output length and requires random keys. Verified ([RFC 2104][rfc2104], accessed 2026-11-21). |

### Request format

Every request from a paired phone to its webhook **must** be an HTTPS `POST` with `Content-Type: application/json` and a UTF-8 JSON body. The server rejects bodies over **4 KiB**; [06](06-android-app.md#geofence-event-payload) keeps bodies under 2 KB. Each request carries these headers:

| Header | Value |
|---|---|
| `X-Heatwise-Key-Id` | `kid` of the key used (`pairing_kid` for `pair_confirm`) |
| `X-Heatwise-Timestamp` | Signing time: integer Unix seconds, decimal ASCII. It **should** be the same instant as the body's `sent_at` ([06](06-android-app.md#geofence-event-payload)). |
| `X-Heatwise-Nonce` | 16 random bytes, base64url without padding (22 characters). Fresh for every request, **including every retry**. |
| `X-Heatwise-Signature` | `v1=` followed by 64 lowercase hex characters |

**Request canonical string** (fields joined with a single `\n`, no trailing newline):

```
v1
<kid>
<timestamp>
<nonce>
POST
/api/webhook/<webhook_id>
<lowercase hex SHA-256 of the raw request body bytes>
```

`signature = hex(HMAC-SHA256(K, canonical_string))`, where `K` is the key named by `<kid>`: the pairing key `K_p` for `pair_confirm`, otherwise the long-term key.

Rules:

- **HS-1** Both sides build the canonical path from the literal `/api/webhook/` plus the `webhook_id`. It is **not** read from the request line, and it never includes a reverse-proxy path prefix that the `base_url` may contain ([06](06-android-app.md#qr-content)). Proxy rewriting therefore cannot break verification.
- **HS-2** The body hash is computed over the **raw bytes as received**, before any JSON parsing. Pattern: Verified ([GitHub webhook validation][gh-webhooks]; [Stripe webhooks][stripe-webhooks], accessed 2026-11-21).
- **HS-3** The **signing timestamp** is the send time. The client **must** re-sign every retry with a new timestamp and nonce (Stripe re-signs each retry; Verified, [Stripe webhooks][stripe-webhooks], accessed 2026-11-21). Event time (`occurred_at`), `event_id`/`message_id` and `seq` are fields inside the signed body ([06](06-android-app.md#geofence-event-payload)), evaluated by [09](09-control-logic.md#presence-and-away).
- **HS-4** Only scheme `v1` exists. A server **must** reject unknown scheme versions rather than fall back, to prevent downgrade. Verified pattern ([Stripe webhooks][stripe-webhooks], accessed 2026-11-21).

### Response signing

**Decision of this document: yes, responses are signed.** Every JSON response to a request that passed signature verification **must** carry `X-Heatwise-Signature: v1=<hex>` and `X-Heatwise-Key-Id: <kid>`, computed with the **same key** as the request (so the `pair_confirm` response is signed with `K_p` and carries `pairing_kid`). The phone acts on response contents, so it needs to trust them: `key` in the `pair_confirm` response becomes its long-term key, `paired: false` makes it delete its pairing, ring configuration moves its geofences ([06](06-android-app.md#ring-configuration-delivery)), and `state` updates the tile and widget. An unsigned response could be forged by anything between the phone and the integration's handler that can terminate TLS: a misconfigured proxy, a captive portal with a user-installed CA, or a compromised proxy host.

**Response canonical string:**

```
v1
resp
<kid>
<request nonce>
<HTTP status code>
<lowercase hex SHA-256 of the raw response body bytes>
```

- **HS-5** Including the request nonce binds the response to exactly one request, so a recorded response cannot be replayed to answer another request.
- **HS-6** The app **must** verify the signature in constant time before using any field. A response with a missing or invalid signature is treated as an **empty response** ("not delivered"), as [06 – Responses](06-android-app.md#responses) requires.
- **HS-7** Responses to requests that failed authentication (401) and HA's own empty 200s are unsigned by nature. The app never acts on their contents.
- **HS-8** Signed responses **must** carry `Cache-Control: no-store`, and their body **must** include `device_id` and `id` (the `event_id`/`message_id` of the request) so the app can check that the response is for its own message.

### Verification procedure

The handler **must** run these steps in order and stop at the first failure:

| # | Check | On failure |
|---|---|---|
| 1 | Method is POST | HA itself returns 405 (POST-only registration) |
| 2 | Webhook ID belongs to a device record in state **pending**, **confirming**, **active** or **revoked** (during its tombstone period). A revoked device accepts only `status`. | Unknown IDs never reach the handler: HA returns its empty 200. |
| 3 | Per-webhook rate limit not exceeded | 429 with `Retry-After` |
| 4 | Body ≤ 4 KiB. All four headers present and well formed. Scheme is `v1`. `kid` names a key the device's state accepts: `pairing_kid` while **pending** or **confirming**; the long-term `kid` while **confirming**, **active** or **revoked**. After activation `pairing_kid` is unknown. | Uniform auth failure (401) |
| 5 | `abs(server_now − timestamp) ≤ 300 s` | Uniform auth failure |
| 6 | Compute the expected signature and compare in **constant time** (`hmac.compare_digest`), never with `==`. Verified ([GitHub webhook validation][gh-webhooks]; [Stripe webhooks][stripe-webhooks], accessed 2026-11-21) | Uniform auth failure |
| 7 | `(device_id, nonce)` not in the nonce cache. Insert it **only after** step 6 succeeds, so unauthenticated requests cannot fill the cache. | Uniform auth failure |
| 8 | Parse the JSON and validate it against the [06 schemas](06-android-app.md#webhook-message-types). Body `device_id` equals the record's. `type` and key are allowed in the device's state: a request signed with `K_p` must be `pair_confirm`. **Pending** allows only `pair_confirm`. **Confirming** allows a `pair_confirm` signed with `K_p` (PS-7) and, signed with `K`, everything **active** allows; the first `K`-signed request moves the device to **active** (PS-8) before it is processed. **Active** allows `geofence`, `status` and `action` (only allow-listed actions, see [Native tile and widget actions](#native-tile-and-widget-actions)). After activation `K_p` no longer exists, so a `pair_confirm` signed with it already failed at step 4 (401); a `pair_confirm` signed with `K` is rejected with `invalid_payload`. **Revoked** allows `status` only. | Signed 200 with `result: rejected` and a `reason` ([06](06-android-app.md#responses)) |
| 9 | Idempotency: an `event_id`/`message_id` already processed for this device (see [Replay protection](#replay-protection)). Exception: a retried `pair_confirm` with the accepted `message_id` gets the cached `pair_confirm` response again (PS-7). | Signed 200 `result: duplicate`, not re-applied |
| 10 | Revoked + `status` | Signed 200 `result: rejected`, `paired: false` |
| 11 | Dispatch with `Context(user_id = owner_user_id)` (the device's owner, see [Generation](#generation)), update `last_seen` | Signed 200 `result: accepted` (body per [06](06-android-app.md#responses)) |

```mermaid
sequenceDiagram
  autonumber
  participant Ph as Phone (WorkManager / sender)
  participant RP as Reverse proxy
  participant WH as HA webhook view
  participant H as heating webhook handler
  participant CL as Control logic (09)
  Ph->>Ph: body (06 schema), ts=now, nonce=random<br/>sig = HMAC(K, request canonical string)
  Ph->>RP: POST /api/webhook/<id> + X-Heatwise-* headers
  RP->>WH: forward unchanged (no forward-auth)
  alt unknown webhook ID (never paired, expired pairing, integration not loaded)
    WH-->>Ph: 200 (empty body)
    Note over Ph: unsigned → NOT delivered → retry, then status check (06)
  else registered
    WH->>H: aiohttp request (raw body, headers)
    H->>H: rate limit, headers/size/kid, |now - ts| ≤ 300 s
    H->>H: constant-time compare, nonce unseen → remember (600 s)
    alt any auth check fails
      H-->>Ph: 401 (empty, identical for every cause)
    else authentic
      H->>H: parse + validate (06), type allowed for state, idempotency
      opt active device, accepted
        H->>CL: event/action + Context(user_id=owner_user_id)
      end
      H-->>Ph: 200 JSON {result, id, device_id, paired, ...}<br/>+ X-Heatwise-Signature over (nonce, status, body)
      Ph->>Ph: verify response signature before using any field
    end
  end
```

### Responses

This section is the **authority for webhook response status codes and signing**. The body fields (`result`, `reason`, `id`, `device_id`, `paired`, `server_time`, `api_version`, `config_version`, `state`, ring configuration) and the client behaviour are defined in [06 – Responses](06-android-app.md#responses). This table lists the server-side rules. There is **no 410**, **no `ok`/`ack` envelope**, **no 400** for invalid payloads and **no 500 JSON** for handler faults.

| Situation | Status | Signed? | Notes |
|---|---|---|---|
| Accepted, duplicate, or rejected (invalid payload, unsupported API version, action not allowed, action expired, pairing already confirmed) | 200 JSON, `result: accepted \| duplicate \| rejected` (+ `reason` when rejected) | **Yes** | The caller is authenticated, so a precise `reason` reveals nothing. Events [09](09-control-logic.md#presence-and-away) records as stale are `accepted`, not rejected: they were delivered. |
| `status` from a revoked device (tombstone period) | 200 JSON, `result: rejected`, `paired: false` | **Yes**, with the revoked key | This is how a revoked phone learns, authenticated, that it was removed. A signed `paired: false` is the **only** response that means "revoked" ([06 – Revocation](06-android-app.md#revocation)). |
| Any authentication failure (headers, `kid`, timestamp, signature, nonce replay) | **401** | No | **Empty and byte-for-byte identical for every cause.** It **should** take similar time; the constant-time compare covers the dominant path. Clock-skew diagnosis uses `server_time` from earlier signed responses ([06](06-android-app.md#responses)). |
| Rate limited | **429** + `Retry-After` (whole seconds) | No | The app honours `Retry-After`: it waits within the same WorkManager run if the value is ≤ 60 s, otherwise it reschedules. It keeps the message and does not run a `status` check ([06 – Responses](06-android-app.md#responses)). |
| Unknown ID / integration not loaded / HA starting / handler raised | 200 (HA), empty | No | **Not delivered.** An unsigned or empty response never means "revoked" ([06 – Revocation](06-android-app.md#revocation)). |

### Replay protection

- **Timestamp window:** ±300 s (Stripe's default tolerance; it must never be 0). Verified ([Stripe webhooks][stripe-webhooks], accessed 2026-11-21). Phones are expected to be NTP-synced.
- **Nonce cache:** kept in memory per device, entries held for **600 s** (2 × tolerance), at most 256 entries per device. If the cache is full, the request is rejected (fail closed). With the rate limit below, a legitimate device cannot fill it.
- **Idempotency:** the server **must** treat a repeated `geofence` `event_id` as a duplicate ([06](06-android-app.md#geofence-event-payload)). It keeps the processed `event_id`s per device **in the Store** (bound: `recent_event_ids` in the [04 constants](04-ha-integration.md#settings-object)), so they survive restarts, and it rejects `seq ≤ last_seq` as a duplicate ([09 – Event timing](09-control-logic.md#event-timing-skew-staleness-and-ordering)). This closes the window after an HA restart, when the in-memory nonce cache is empty and a request captured in the previous 5 minutes could otherwise be replayed.
- **Actions:** besides the ±300 s signing window, the server **must** reject an `action` whose `expires_at − issued_at` exceeds **30 s**, and an `action` that has expired (`result: rejected`, `reason: expired`, [06](06-android-app.md#native-control-channel)). Expiry is evaluated in the **server's time base**, so that a phone clock that is a little slow does not get every action rejected and a fast one does not stretch the window: the server shifts the body's `expires_at` by the device's last measured clock offset (receive time − `sent_at` of its most recent earlier accepted request, the same estimate [09](09-control-logic.md#event-timing-skew-staleness-and-ordering) uses for events). Without an earlier offset, it uses the raw `expires_at`. `message_id`s of actions are de-duplicated in memory for **600 s**; a repeat gets a signed `result: duplicate` and is not re-applied. Actions are never queued or retried by the client.

### Rate limiting and logging

- **RL-1** HA does not rate-limit webhooks, so the integration **must**. Each webhook ID has a token bucket of **burst 20, refill 1 per 2 s**, so that a device can drain the [06 event queue](06-android-app.md#queue-cap-and-maximum-age) cap of 100 events within one WorkManager run (about 3 minutes, well inside the 10-minute run limit). `action` messages are additionally limited to **1 per 5 s**. The bucket applies to all requests to that ID, authenticated or not. A limited request gets 429 with `Retry-After` in whole seconds ([Responses](#responses)). Verified that HA has no webhook rate limiting ([HA webhook source (blob)][ha-webhook-blob]; [HA `ban.py` (blob)][ha-ban-blob], accessed 2026-11-21).
- **RL-2** Verification failures never feed HA's IP ban: handler exceptions are swallowed into 200, and returned responses do not pass through the ban logic. This is intended. A phone with a wrong clock behind carrier CGNAT must not get the household's shared IP banned. The handler **must** return its 401/429 responses explicitly and **must not** raise. Optional proxy rate limits (RP-6) are the only IP-level control on this path.
- **RL-3** At **10 or more failed verifications for one device within 10 minutes**, the integration **should** raise a persistent notification or Repairs issue ([04](04-ha-integration.md#repairs)) naming the device. It **must not** auto-revoke, because that would let an attacker with a leaked ID lock out a phone.
- **RL-4** Logs **must never** contain keys, signatures or full webhook IDs. Log the `device_id`/device label, the internal failure cause, and `request.remote`. Warnings **should** be throttled to one per device per 10 minutes. Successful deliveries are logged at debug level only.
- **RL-5** Brute force is not a practical threat: the attacker must guess a 256-bit ID **and** a 256-bit key.

### Key rotation

- **KR-1** Rotation **is** re-pairing ([06 – Re-pairing](06-android-app.md#re-pairing)), and re-pairing uses the same pairing flow ([Confirmation](#confirmation)). "Re-pair this device" issues a QR with the **same `device_id`**, a fresh `webhook_id`, a fresh pairing key `K_p` and `pairing_kid` (held in the device's `repair` object). The `pair_confirm` on the new webhook returns a fresh long-term key and `kid`. The old webhook and key stay valid until the first request signed with the new key arrives on the new webhook. Then the new credentials replace the old ones, the new `K_p` is deleted, the old webhook ID is unregistered (it is not tombstoned: the phone has already switched) and the old key is deleted. The presence entity continues. If the re-pair window expires first, only the new credentials are discarded.
- **KR-2** Keys reach the phone **only** inside a pairing payload: `K_p` in the QR (or its "Show as text" form), and `K` in the signed `pair_confirm` response. A key is never sent in any other response, WebSocket message or log.
- **KR-3** Scheduled rotation is not required for v1. Re-pairing is **required** after suspected exposure: a leaked backup, a lost phone that was recovered, or a leaked QR.

<a id="native-tile-and-widget-actions-if-adopted"></a>

### Native tile and widget actions

Native components (Quick Settings tile, widget, notification "Resume") never use HA tokens. Handing tokens to native code through a JS bridge is the pattern behind the 2026 Companion advisory GHSA-7jp2-p2fw-mgvf (CVE-2026-44698). Verified ([GHSA-7jp2-p2fw-mgvf][ghsa-7jp2], accessed 2026-11-21). The refresh token held by the native login component ([Android app login](#android-app-login-browser-login)) is not available to them either (AL-4). [06 – Native control channel](06-android-app.md#native-control-channel) sends signed `action` messages on the device's own webhook, recorded in [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md). This section sets the security requirements.

> **Decided ([OQ-004](open-questions.md#oq-004), 2026-11-21):** The webhook `action` type is adopted exactly as specified: 30 s maximum lifetime, 600 s `message_id` de-duplication, never queued or retried, 1 per 5 s, default allow-list `set_global_mode`, `boost`, `resume_schedule` (restrictable per device), executed as the device's `owner_user_id`. This widens what a device key can do from spoofing presence to limited heating control, under NA-1 to NA-6; the [DC-5](design-constraints.md#dc-5) rule never to queue control commands stays absolute.

- **NA-1** Per-device **allow-list** of actions, stored with the device in the Store. A newly paired device gets `devices.default_allowed_actions` ([04 – `settings` object](04-ha-integration.md#settings-object)), whose default is **all three actions** in [06](06-android-app.md#native-control-channel) (`set_global_mode`, `boost`, `resume_schedule`). Reason: a paired phone can already force Away through its presence events, so the extra risk is small, and the tile, widget and notification features of [DC-5](design-constraints.md#dc-5) must work out of the box. An admin may restrict the list per device. Any action outside the list gets `result: rejected`, `reason: not_allowed`.
- **NA-2** An action executes with `Context(user_id = owner_user_id)`, the HA user the phone belongs to, chosen at pairing ([Generation](#generation)). It **must** pass the same permission checks as that user's WebSocket control commands. Control commands are open to any authenticated non-read-only user, structural commands to admins only ([04 – Permissions](04-ha-integration.md#permissions)). An action never performs a structural change. A phone owned by a read-only user can therefore send no action.
- **NA-3** **Never queued:** the client sends once, with no retry ([DC-5](design-constraints.md#dc-5)). The server enforces the 30 s lifetime in its own time base and de-duplicates `message_id` for 600 s (see [Replay protection](#replay-protection)), so a delayed delivery is rejected rather than applied late and a repeat is never applied twice.
- **NA-4** The signed response returns the resulting compact `state`. `status` with `want: ["state"]` returns the minimum needed for the tile and widget. Anyone holding the key can read this data.
- **NA-5** On a locked phone the client **must** require unlock (`unlockAndRun`) before sending an action. Verified that the API exists ([Android Quick Settings tiles][android-qs-tile], accessed 2026-11-21).
- **NA-6** Revoking the device, or removing an action from the allow-list, takes effect on the next request. No cached authorisation exists on the phone.

### Client obligations (summary for 06)

- Store `K` only in Android Keystore (no user-authentication requirement, so background signing works while the phone is locked). Delete `K_p` as soon as `K` is stored. Never pass `K`, `K_p` or the HA refresh token into WebView JavaScript, and never log them.
- Re-sign every attempt. Verify every response signature. Treat a message as delivered **only** on a validly signed JSON response whose `device_id` and `id` match the message. Treat any unsigned or empty response as "not delivered".
- Honour 429 `Retry-After` (wait within the run if ≤ 60 s, otherwise reschedule).
- Detect revocation through `status` as [06](06-android-app.md#revocation) specifies. **Only** a signed `paired: false` means revoked; repeated unsigned or empty answers put the app in its *Not recognised* state, never in *Revoked*.
- Expose any WebView ↔ native bridge only via `WebViewCompat.addWebMessageListener` restricted to the HA origin, never via `addJavascriptInterface`. `addJavascriptInterface` injects into every frame without an origin check. Verified ([Android insecure WebView native bridges][android-insecure-bridges]; [AndroidX WebViewCompat][android-wvcompat], accessed 2026-11-21). Ring configuration, keys, webhook IDs and the HA refresh token never cross that bridge. The only secret that crosses it is a short-lived HA access token, sent native → JS in reply to a top-frame request (AL-3).

---

## Pairing secret lifecycle

This section is the **owner of the pairing key model and device states**. The QR schema and the phone-side flow (scan, version check, Keystore import, `pair_confirm`, the "Show as text" paste fallback) are owned by [06 – Pairing](06-android-app.md#pairing). The device record fields are part of [04 – `devices` map](04-ha-integration.md#devices-map).

### Who may pair

Pairing starts from an **authenticated web UI session** through a WebSocket command ([04](04-ha-integration.md#websocket-commands)). Rules:

> **Decided ([OQ-003](open-questions.md#oq-003), 2026-11-21):** Pairing, re-pairing and revoking phones are **admin-only**. A setting that lets household members pair their own phones is not shipped in MVP or P2; it is in the Backlog together with household schedule editing ([04 – Permissions](04-ha-integration.md#permissions)).

- Only HA **admins** **may** pair, re-pair and revoke phones, and change action allow-lists. Non-admin and `system-read-only` users **must not**; the server checks this on every pairing command ([04 – WebSocket commands](04-ha-integration.md#websocket-commands)).
- Every device has an **owner** (`owner_user_id`): the HA user the phone belongs to. The admin selects it when starting the pairing (default: the pairing admin). The owner **must** be an active HA user; otherwise the pairing command fails with `invalid_owner` ([04 – Conventions](04-ha-integration.md#conventions)). The admin who started the pairing is recorded separately as `paired_by_user_id` for audit. Actions run as the owner ([NA-2](#native-tile-and-widget-actions)), and offboarding revokes the owner's devices ([Role mapping and user lifecycle](#role-mapping-and-user-lifecycle)).

### Generation

When a pairing is started, the integration **must**:

1. Create a device record in state **pending** with a fresh `device_id` (or, for "re-pair this device", fill the existing device's `repair` object), the owner's `owner_user_id`, and `pending_expires_at = now + 10 min` (a constant).
2. Generate the device's `webhook_id` (`async_generate_id()`), the pairing key `K_p` (32 bytes from a CSPRNG) and its `pairing_kid`, stored as `pairing_key` and `pairing_kid`. The long-term key `K` does **not** exist yet.
3. Register the webhook (POST only, `local_only=False`). While pending, it accepts only `pair_confirm` signed with `K_p`.
4. Persist with an immediate `async_save`, not a delayed save.
5. Return the pairing payload to the requesting session only. The WebSocket response **must not** be logged, and no other command may return `K_p` later.

### QR contents (security constraints)

The QR schema (`kind`, `v`, `base_url`, `webhook_id`, `pairing_key`, `pairing_kid`, `device_id`, `api_version`, `expires_at`) is defined in [06 – QR content](06-android-app.md#qr-content). Security constraints:

- The QR **must not** contain HA access or refresh tokens, user names, passwords or the long-term key `K`. Its only secret is the short-lived pairing key `K_p` ([DC-5](design-constraints.md#dc-5) webhook ID and secret, amended, [OQ-043](open-questions.md#oq-043)).
- `base_url` **must** be `https`. Nothing in the QR widens the WebView allow-list beyond the HA origin ([Transport security](#transport-security-for-the-android-app)).
- `expires_at` equals the server's `pending_expires_at`.
- The QR is scanned only inside the app, never through a URL scheme, so no other app can intercept it ([06](06-android-app.md#qr-content)).

### Display and expiry

- **PS-1** The web UI **must** show the QR (and the "Show as text" fallback) only after an explicit user action ("Pair a phone"), with a visible countdown. It **must** hide them when pairing completes, when it expires, or when the user leaves the screen. It **should** warn the user not to screenshot or share them.
- **PS-2** A pairing that has not reached **active** **must** expire at `pending_expires_at`, 10 minutes after creation (a constant). This applies in both **pending** and **confirming**. Expiry deletes the record (or, for a re-pair, only the new credentials in `repair`), unregisters the new webhook (HA's empty 200 applies afterwards; no tombstone) and discards `K_p` and any `K` already issued.
- **PS-3** The QR is rendered client-side from the WebSocket response. It **must not** be placed in a URL, a query string or a server-side image cache.

### Confirmation

> **Decided ([OQ-043](open-questions.md#oq-043), 2026-11-21):** Rotate-on-confirm is part of `api_version` 1. The QR carries only a short-lived pairing key `K_p`; the signed `pair_confirm` response delivers the device's long-term key `K`, and `K_p` is deleted once the phone uses `K`. A photographed QR is useful only inside the 10-minute window and only if it is used before the real phone.

```mermaid
sequenceDiagram
  autonumber
  actor U as Admin (logged-in web UI)
  participant UI as Web UI
  participant I as heatwise integration
  participant Ph as Android app
  participant KS as Android Keystore
  U->>UI: "Pair a phone" (name, owner)
  UI->>I: WS pairing command (admin only, 04)
  I->>I: state = pending: device_id, owner_user_id, webhook_id,<br/>K_p (pairing_key), pairing_kid, pending_expires_at = now + 10 min<br/>register webhook (POST only), async_save
  I-->>UI: pairing payload (06 QR schema)
  UI-->>U: QR + countdown
  Ph->>UI: scan QR in app (or paste the text form)
  Ph->>I: GET /api/heatwise/version (unauthenticated, no secrets)
  Ph->>KS: import K_p (alias per pairing_kid)
  Ph->>I: POST /api/webhook/<webhook_id> {type: pair_confirm, message_id, device_label, ...}<br/>signed with K_p (X-Heatwise-Key-Id = pairing_kid)
  I->>I: verify (pending, not expired), generate K + kid,<br/>remember message_id, state = confirming, async_save
  I-->>Ph: signed (K_p, bound to request nonce) 200<br/>{result: accepted, device_id, paired: true, kid, key: K, ring configuration} (no-store)
  I-->>UI: device event on heatwise/subscribe: "Paired: <name> – reported as <device_label>. Is this the phone you just scanned?"
  Ph->>Ph: verify response signature with K_p
  Ph->>KS: import K (alias per kid), delete K_p
  Ph->>I: {type: status} signed with K
  I->>I: first K-signed request: state = active,<br/>delete K_p (pairing_key, pairing_kid = null), create device_tracker (04), async_save
  I-->>Ph: signed (K) 200 {result: accepted, paired: true, ...}
```

**Device states** (stored as `devices.state`, [04 – `devices` map](04-ha-integration.md#devices-map)): `pending` → `confirming` → `active` → `revoked`. A valid `pair_confirm` signed with `K_p` moves `pending` → `confirming` and issues `K`. The first request signed with `K` moves `confirming` → `active`, deletes `K_p` and creates the `device_tracker`. `revoked` is the tombstone state described in [Revocation](#revocation). A pending or confirming record that expires is discarded (PS-2). No other states exist.

- **PS-4** A pending pairing can move to **confirming** exactly once, and a confirming one to **active** exactly once. Each transition **must** be persisted with an immediate `async_save`; the transition to confirming saves `K`, `kid` and the accepted `pair_confirm` `message_id` together, so a retry after an HA restart still gets the same answer (PS-7).
- **PS-5** The web UI **must** show the confirmed device's self-reported `device_label` (sent as soon as `pair_confirm` is accepted) and ask the admin to verify it ("Is this the phone you just scanned?"). If the admin answers no, the UI revokes the device with "revoke and forget" ([Revocation](#revocation)).
- **PS-6** The QR's only secret is `K_p`. It authorises nothing except `pair_confirm` and is never accepted again once the device is active. The long-term key `K` reaches the phone only in the `pair_confirm` response, which is signed with `K_p` and bound to the request nonce ([Response signing](#response-signing)), inside TLS. Every later response is signed with `K`. Recorded in [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md).
- **PS-7** **Retries and conflicts.** A `pair_confirm` signed with `K_p` that carries the **same `message_id`** as the accepted one (a retry after a lost response) gets the cached response again: the same body with the same `K` and `kid`, signed with `K_p` over the new request nonce. A `pair_confirm` with a **different `message_id`** while the device is **confirming** (that is, while `K_p` still exists) is rejected (`result: rejected`, `reason: pairing_already_confirmed`), is never answered with a key, and **must** raise the admin notice `pairing_already_confirmed` naming the device ([04 – Repairs](04-ha-integration.md#repairs)). Resolving it needs a re-pair. Once the device is **active**, `K_p` and `pairing_kid` are deleted, so a later `pair_confirm` fails verification and gets the uniform 401 (no notice of its own; repeated failures count towards RL-3).
- **PS-8** **Activation.** The device becomes **active** on the first request that passes verification with `K`. The app **must** send a `status` request immediately after storing `K` in the Keystore, so activation does not wait for the first geofence event. If no `K`-signed request arrives before `pending_expires_at`, the device is discarded (PS-2) and the phone, whose next request gets HA's empty 200, shows that pairing did not complete ([06 – Pairing flow](06-android-app.md#pairing-flow)).

What a leaked QR still allows: someone who photographs the QR or copies the "Show as text" payload and uses it **before** the real phone, within the 10-minute window, can confirm the pairing and receive `K`. The real phone's `pair_confirm` (a different `message_id`) is then rejected with `pairing_already_confirmed`, the admin is notified, and PS-5 shows an unknown `device_label` if the attacker's device reaches active first. Once the real phone is active, the QR is worthless. PS-1, PS-2, PS-5 and PS-7 together make the race visible ([T-02](#threats)).

### Storage at rest

**Server.** Device records live in the integration's single Store file ([DC-1](design-constraints.md#dc-1)), key `heatwise`, at `.storage/heatwise`. Their fields are defined in [04 – `devices` map](04-ha-integration.md#devices-map). HMAC verification and response signing need the raw key, so keys **cannot be hashed**. The Store is a plain JSON envelope on disk. The whole config directory, including `.storage/`, goes into HA core backups. Verified ([HA `storage.py`][ha-storage]; [HA backup `const.py`][ha-backup-const], accessed 2026-11-21).

- **SS-0** The Store **should** be created with `private=True` (file mode 0600) and `atomic_writes=True`. Pairing, every device state change (pending, confirming, active, revoked), re-pairing and revocation **must** be persisted with an immediate `async_save`. `pairing_key` and `pairing_kid` **must** be null once a device is active. Verified that these options exist ([HA `storage.py`][ha-storage], accessed 2026-11-21).
- **SS-1** Anyone with read access to the HA config directory or a backup can impersonate every paired phone, and can forge responses to them. Backups **must** be encrypted and kept off-site ([10](10-resilience-and-backup.md#backup)).
- **SS-2** After a suspected backup or host compromise, all devices **must** be re-paired.
- **SS-3** The optional Tado cloud refresh token for the [schedule mirror](00-overview.md#glossary) is also a credential in the Store and in backups. Tado refresh tokens rotate and last up to 30 days. Verified ([Tado REST API authentication][tado-auth], accessed 2026-11-21).

**Phone.** Storage rules are owned by [06 – Secure storage](06-android-app.md#secure-storage). The security requirements behind them:

| Rule | Basis |
|---|---|
| Import `K_p` and then `K` into **Android Keystore** as non-exportable HMAC-SHA256 keys, and delete `K_p` once `K` is stored. Keystore key material never enters the app process. Fallback: an AES-GCM Keystore key that encrypts the key at rest. Whether HMAC key import works on every API level in the `minSdk` range is Unverified. | Verified ([Android Keystore][android-keystore], accessed 2026-11-21) |
| Keep the HA refresh token encrypted with a non-exportable AES-GCM Keystore key in no-backup storage (AL-2). | Verified ([Android Keystore][android-keystore], accessed 2026-11-21) |
| Do **not** use `EncryptedSharedPreferences`/`security-crypto`. All its APIs are deprecated in favour of the platform Keystore. | Verified ([AndroidX Security releases][android-security-crypto], accessed 2026-11-21) |
| Exclude pairing data and the HA refresh token from cloud backup **and** device transfer. On some OEMs `allowBackup=false` alone does not stop device-to-device transfer on Android 12+. Restoring onto a new phone must require re-pairing and a new login. | Verified ([Android Auto Backup][android-autobackup], accessed 2026-11-21) |
| Never expose `K`, `K_p` or the HA refresh token to WebView JavaScript. | Verified risk ([GHSA-7jp2-p2fw-mgvf][ghsa-7jp2], accessed 2026-11-21) |

### Revocation

Revoking a device (from the paired-devices list, [DC-5](design-constraints.md#dc-5)) **must**, as one operation persisted with an immediate save:

1. Move the record to state **revoked** for a tombstone period of **30 days** (a constant). The key stops authorising anything immediately. The webhook stays registered, but only `status` is accepted, and it is answered with a **signed** `paired: false` ([Responses](#responses)). The revoked key is kept **only** to sign these answers.
2. Delete the action allow-list. Stop counting the device's presence. Handling of its `device_tracker` entity is owned by [04](04-ha-integration.md#entities), and presence consequences by [09](09-control-logic.md#presence-and-away).
3. When the tombstone period ends, unregister the webhook and delete the key. HA's empty 200 then applies. A phone that has not checked in by then never gets an authenticated answer: it stays in its *Not recognised* state until its user chooses "Forget pairing" ([06 – Revocation](06-android-app.md#revocation)). An unsigned response never counts as revocation.
4. In the UI, offer to also revoke that user's Heatwise HA sessions. The Android app on a lost phone holds an HA refresh token in native code, which its own `client_id` makes identifiable (AL-6; the web UI's is `<origin>/heatwise/`, [OA-2](#ha-oauth-for-the-web-ui)). Revoking it ends every access token issued from it. A phone that receives the signed `paired: false` also revokes its own refresh token (AL-5). Verified ([HA Authentication API][ha-auth-api], accessed 2026-11-21).

For a **stolen** phone, or when the user answers "no" to the PS-5 check, the admin **may** choose "revoke and forget": the tombstone is skipped, the webhook is unregistered and the key deleted at once. The phone then gets no authenticated confirmation of revocation either.

### Device lifecycle

```mermaid
stateDiagram-v2
  [*] --> Pending: pairing started by admin (QR with K_p shown)
  Pending --> Expired: pending_expires_at (10 min) without valid pair_confirm, or pairing cancelled
  Pending --> Confirming: valid pair_confirm signed with K_p / issue K + kid in signed response
  Confirming --> Confirming: retried pair_confirm, same message_id / cached response (same K)
  Confirming --> Confirming: pair_confirm, other message_id / rejected pairing_already_confirmed + admin notice
  Confirming --> Expired: pending_expires_at reached before any K-signed request, or pairing cancelled
  Expired --> [*]: discard record, K_p and any K; unregister webhook
  Confirming --> Active: first request signed with K (app sends status) / delete K_p, create device_tracker
  Active --> Active: re-pair this device (same device_id; same flow on a new webhook_id with new K_p, then new K + kid; old removed on first new-K request)
  Active --> Revoked: revoke (admin, offboarding); status answered with signed paired=false
  Active --> [*]: revoke and forget (stolen phone, failed PS-5 check)
  Revoked --> [*]: after 30 days, unregister webhook and delete key
```

---

## Break-glass access

Decision ([DC-6](design-constraints.md#dc-6), authoritative): keep **one local HA admin account as a break-glass login** in case Authentik is down.

Requirements:

- **BG-1** At least one `homeassistant`-provider user **must** be kept as an administrator for break-glass use. Other local admin accounts **should** be removed after the migration to OIDC. The `homeassistant` provider **must never** be removed from `auth_providers`, and Authentik's or `auth_oidc`'s "block other login methods" option **must never** be enabled. Lockout warning Verified ([HA auth providers docs][ha-auth-providers]; [Authentik HA integration guide][ak-ha], accessed 2026-11-21).
- **BG-2** The account **must** have a long random password and **TOTP MFA** enabled. HA MFA works with the `homeassistant` provider. Verified ([HA MFA docs][ha-mfa], accessed 2026-11-21).
- **BG-3** The password and the TOTP recovery material **must** be stored offline (for example a sealed paper copy) or in a password manager that does not depend on HA or Authentik being up.
- **BG-4** The username **must not** match any Authentik username. It would become a takeover target if `automatic_user_linking` were ever enabled. Keep `automatic_user_linking: false`. Verified ([auth_oidc configuration guide][oidc-config]; [Authentik HA integration guide][ak-ha], accessed 2026-11-21).
- **BG-5** The account **should not** be marked `local_only`. The scenario it covers (Authentik is down while the user is away from home) needs remote use. `local_only` is enforced on every request from a non-local IP. Verified ([HA `auth_util.py`][ha-http-authutil], accessed 2026-11-21). This is a trade-off: `local_only` is safer but useless off the LAN.
- **BG-6** The account **should not** be used day to day. Its HA refresh tokens **should** be revoked after each emergency use.

How to reach the local login when Authentik is down:

| Client | Path |
|---|---|
| Browser / PWA | `https://<ha-host>/?skip_oidc_redirect=true`, or the welcome page's "other" link (shown when `default_redirect` is `false`). Verified ([welcome.py][oidc-welcome]; [auth_oidc configuration guide][oidc-config], accessed 2026-11-21) |
| Heatwise web UI / Android app | The Heatwise OAuth redirect (in the browser, or in the Android app's Auth Tab) lands on the `auth_oidc` welcome page. With the recommended `default_redirect: false`, the "other" link leads to the local login, and the normal HA auth code then returns to the client's `redirect_uri`. |
| Companion app | Its "alternative method" login. Verified (restored in v1.1.1, [auth_oidc releases][oidc-releases], accessed 2026-11-21) |

Hygiene:

- **BG-7** Test the break-glass login **periodically** (suggested: quarterly), and after every HA core or `auth_oidc` update, from outside the LAN.
- **BG-8** Review persistent "Login attempt failed" notifications. A ban on the break-glass path is lifted by editing `ip_bans.yaml` (see [HA `http` hardening](#ha-http-hardening)).

---

## Threat model

Scope: a single household with a public HA, the integration, the bundled web UI, the Android app, Authentik and the Tado bridge on the LAN. The attacker is remote and unauthenticated unless the row says otherwise.

### Assets

| Asset | Where it lives |
|---|---|
| HA access and refresh tokens (web UI and PWA sessions) | Browser / PWA `localStorage` on the HA origin |
| HA refresh token of the Android app | Native no-backup storage, encrypted with a Keystore key (AL-2). Its access tokens: native memory and WebView JavaScript memory |
| Device HMAC keys `K`, webhook IDs | Store (server), Android Keystore / app storage (phone), backups |
| Pairing QR / "Show as text" payload (contains `K_p`, never `K`) | Screen, for at most 10 minutes; useless once the device is active |
| Break-glass credentials | Offline storage |
| Authentik admin and user accounts | Authentik |
| Optional Tado cloud refresh token | Store, backups |
| Heating control and presence data | Integration |

### Threats

| ID | Asset | Threat | Mitigation | Residual risk |
|---|---|---|---|---|
| T-01 | Device key, HA refresh token | **Stolen or lost phone** | Phone lock screen. `K` non-exportable in Keystore. Refresh token encrypted with a Keystore key (AL-2). Per-device [revocation](#revocation) ("revoke and forget" for theft) plus revoking the app's HA session (Revocation step 4). Native actions need unlock (NA-5). | Until revocation, the thief can spoof that person's presence, send allow-listed actions from the unlocked phone, and use the app's HA session as that user. Medium impact. Short window if the household reacts. |
| T-02 | `K_p` (in QR or text fallback) | **Leaked QR** (photo, screenshot, copied "Show as text", shoulder-surfing) | `K_p` authorises only `pair_confirm` and is deleted on activation (PS-6). Shown only on demand, with countdown (PS-1). Expiry 10 minutes after creation, also while confirming (PS-2). A second `pair_confirm` is rejected with `pairing_already_confirmed` and raises an admin notice (PS-7). The admin verifies the device label (PS-5). | A photographed QR is useful only within the 10-minute window **and** only if used before the real phone confirms. The race is visible to the admin (rejected real phone, notice, unknown label). An attacker who holds `K_p` **and** can break TLS could also read `K` from the `pair_confirm` response. Low. |
| T-03 | Presence integrity | **Webhook replay** (captured request re-sent) | Timestamp window ±300 s, nonce cache, `event_id` idempotency persisted in the Store, 30 s `expires_at` for actions, TLS. | A captured action could be replayed within its 30 s if HA restarted in between (in-memory caches empty). Needs a TLS break or phone access. Very low. |
| T-04 | Webhook ID | **Webhook ID leak** (proxy logs, screenshots, a QR photographed after pairing completed, admins reading `webhook/list`) | The ID alone is useless without `K` (HMAC). Masked or short-retention proxy logs (RP-5). Rate limit (RL-1). Repairs alert on repeated failures (RL-3). | Noise and log spam; a 429 could briefly delay legitimate events. Low. |
| T-05 | Presence integrity | **Compromised or curious HA user invokes the webhook via WS `webhook/handle`** (any authenticated user, no admin check) | HMAC: without `K`, a forged request fails at step 6. | None beyond T-04. |
| T-06 | HA tokens | **WebView JS bridge token theft.** The 2026 Companion advisory (GHSA-7jp2-p2fw-mgvf): `addJavascriptInterface` is reachable from cross-origin iframes. | No `addJavascriptInterface`. Any bridge via `addWebMessageListener` limited to the HA origin, answering access-token requests only from the top-level frame (AL-3). `K`, `K_p` and the refresh token never in JS (AL-4). Navigation allow-list: HA origin only. Verified ([GHSA-7jp2-p2fw-mgvf][ghsa-7jp2]; [AndroidX WebViewCompat][android-wvcompat], accessed 2026-11-21) | An XSS in the HA origin's top frame can still ask the bridge for a 30-minute access token while the app is open (see T-07), but never for the refresh token. Keep the bridge surface minimal. Low-Medium. |
| T-07 | HA tokens (all apps on the origin) | **XSS in the bundled UI**, or XSS elsewhere on the HA origin (HA has had several stored-XSS advisories in cards and graphs, 2025–2026) | No `innerHTML` with room, entity or device names. Validate import files (see [10](10-resilience-and-backup.md#json-export-format)). Minimal dependencies. A strict CSP **should** be served for `/heatwise/` if HA's static serving allows custom headers (Unverified; otherwise via a custom view, [04](04-ha-integration.md#static-ui-serving-and-panel)). Verified history ([HA core advisories index][ha-advisories], accessed 2026-11-21) | Same origin = shared trust boundary. Any XSS on the HA origin can read the browser and PWA Heatwise tokens, and the reverse. In the Android app it gets only short-lived access tokens (no refresh token in the WebView). An XSS in our UI with an admin logged in exposes HA admin rights. Medium. |
| T-08 | Accounts | **Public login brute force** | `login_attempts_threshold` set with correct `trusted_proxies`. MFA in Authentik for OIDC users. TOTP on break-glass. Optional proxy rate limits or geo-blocking. | Distributed attacks evade per-IP bans. Bans can hit shared CGNAT IPs. Strong passwords + MFA make success unlikely. Low. |
| T-09 | Everything in HA | **Authentik compromise** (admin takeover or IdP vulnerability) | Patch Authentik. MFA for Authentik admins. Keep the `roles.admin` group small. Set `roles.user` to restrict login. `automatic_user_linking: false`. Watch for unexpected new HA users (a new `sub` creates a user). | An attacker controlling Authentik can log in as any mapped admin. High impact, likelihood depends on Authentik hygiene. Recovery: deactivate the affected HA users, use break-glass. |
| T-10 | Login availability and integrity | **`auth_oidc` patches private HA internals; maturity** (single maintainer, first stable 2026-04, one published XSS advisory, no audit found) | Version ≥ 1.2.0, pinned to a tested release (AU-1, [OQ-033](open-questions.md#oq-033) decided). Install only releases. Test login after HA updates (AU-2). Break-glass. Existing HA tokens are unaffected if it breaks. | An HA core update may break OIDC login until a fix ships. Future advisories are likely. Medium. |
| T-11 | Heating configuration | **Non-admin user invokes admin WS commands** (restructuring rooms, pairing or revoking phones, changing action allow-lists) | Server-side admin checks on every configuration command ([04](04-ha-integration.md#websocket-commands)). The UI hiding controls is not a control. Webhook actions use the device owner's permissions (NA-2). | Bugs in permission checks. Mitigated by tests in 04. Low. |
| T-12 | Device keys, Tado token | **Backup leak or host compromise** | Encrypted off-site backups ([10](10-resilience-and-backup.md#backup)). Rotate or re-pair all devices and re-authenticate the Tado mirror after a suspected leak (SS-2). | Keys are plaintext in the Store by design (HMAC needs the raw key). Medium. |
| T-16 | Phone behaviour | **Forged webhook response** (an intermediary that terminates TLS fakes `paired: false`, ring configuration or tile state) | Signed responses bound to the request nonce (HS-5, HS-6). Ring configuration and keys never cross the JS bridge. | Only an attacker who has `K`. Low. |
| T-13 | Webhook handler availability | **Request flood on a known webhook ID.** HA has no webhook rate limiting, and exceptions are swallowed. | Per-device token bucket (RL-1). Cheap checks before the HMAC (verification steps 2–5). Optional proxy rate limits (RP-6). | A flood can delay that device's events (429). It cannot forge events. Low. |
| T-14 | Login, all clients | **Forward-auth misconfiguration** (bypass regex fails to compile and is skipped, or the bypass list is incomplete) | No forward-auth on the HA host (the only supported setup, [OQ-007](open-questions.md#oq-007) decided). | Only in an unsupported setup that keeps forward-auth. |
| T-15 | Presence | **Offboarded user keeps access** (no OIDC back-channel logout, sliding refresh tokens) | [Offboarding procedure](#role-mapping-and-user-lifecycle): deactivate the HA user (which also deletes the Android app's refresh token), delete long-lived tokens, revoke devices, disable in Authentik. | Procedural. The risk is forgetting a step. |
| T-17 | HA refresh token of the Android app | **Refresh token used from a compromised app process** (rooted phone, malware with code execution in the app, debugging of a stolen unlocked phone). Native code holds this token since the browser-login decision ([OQ-038](open-questions.md#oq-038)); the earlier design kept HA tokens out of native code. | Encrypted with a non-exportable Keystore key in no-backup storage (AL-2). Never in the WebView, logs or crash reports (AL-2, AL-4). Not used by tile, widget or notifications (OA-6). Revoked on sign-out, "Forget pairing" and signed revocation (AL-5). Identifiable `client_id` for targeted revocation (AL-6). 90-day expiry when unused. | Whoever controls the app's process can obtain access tokens with the user's full HA rights (admin rights for an admin) until the token is revoked. Medium impact, low likelihood. |
| T-18 | Login integrity | **Authorization code interception** on the Android redirect (another app registers the same custom scheme, if option A is chosen) | PKCE `S256` and `state` checked by native code (AL-1). Auth codes are single use and valid for 10 minutes. | An intercepted code is useless without the verifier. Low. |

---

## Sources

All accessed 2026-11-21. Reused from [research/auth.md](research/auth.md), [research/android.md](research/android.md) and [research/tado-app.md](research/tado-app.md).

- [HA contributors docs – Authentication API][ha-auth-api]
- [HA core – `auth/indieauth.py`][ha-indieauth] · [`auth/const.py`][ha-auth-const] · [`auth/__init__.py`][ha-auth-init] · [`auth/auth_store.py`][ha-auth-store] · [`components/auth/__init__.py`][ha-auth-comp] · [`components/auth/login_flow.py`][ha-login-flow]
- [HA core – `http/auth.py`][ha-http-auth] · [`http/auth_util.py`][ha-http-authutil] · [`http/__init__.py`][ha-http-init] · [`http/ban.py`][ha-http-ban] · [`http/const.py`][ha-http-const] · [`http/forwarded.py`][ha-http-forwarded]
- [HA core – `webhook/__init__.py`][ha-webhook] (also read via [blob URL][ha-webhook-blob]) · [`http/ban.py` (blob)][ha-ban-blob] · [`helpers/storage.py`][ha-storage] · [`backup/const.py`][ha-backup-const] (from [research/ha-internals.md](research/ha-internals.md))
- [home-assistant-js-websocket – `lib/auth.ts`][haws-auth] · [HA frontend – `token_storage.ts`][fe-token-storage]
- [HA docs – HTTP integration][ha-http-docs] · [Authentication providers][ha-auth-providers] · [Multi-factor authentication][ha-mfa]
- [HA contributors docs – mobile app: sending data][mobile-app-sending]
- [hass-oidc-auth repository][oidc-repo] · [FAQ][oidc-faq] · [configuration guide][oidc-config] · [Authentik guide][oidc-authentik] · [releases][oidc-releases] · [security advisories][oidc-advisories] · [`__init__.py`][oidc-init] · [`injected_auth_page.py`][oidc-injected] · [`welcome.py`][oidc-welcome] · [`finish.py`][oidc-finish] · [`callback.py`][oidc-callback] · [`provider.py`][oidc-provider] · [`oidc_client.py`][oidc-client] · [`manifest.json`][oidc-manifest]
- [HACS default integration list][hacs-default]
- [Authentik integrations – Home Assistant][ak-ha] · [Authentik OAuth2 provider][ak-oauth2] · [Authentik OAuth2 scopes blueprint][ak-blueprint] · [Authentik proxy provider][ak-proxy] · [goauthentik/authentik #9712 (secondary, snippet only)][ak-9712]
- [HA core security advisories index][ha-advisories] · [GHSA-7jp2-p2fw-mgvf][ghsa-7jp2] · [GHSA-cr83-q7r2-7f5q][ghsa-cr83] · [GHSA-2j8f-h4mr-qr25][ghsa-2j8f]
- [GitHub Docs – validating webhook deliveries][gh-webhooks] · [Stripe Docs – webhooks][stripe-webhooks] · [RFC 2104][rfc2104]
- [AndroidX WebViewCompat][android-wvcompat] · [Android insecure WebView native bridges][android-insecure-bridges] · [Android WebViewClient][android-wvclient] · [Android Keystore][android-keystore] · [AndroidX Security releases][android-security-crypto] · [Android Auto Backup][android-autobackup] · [Android network security config][android-nsc] · [Android Credential Manager in WebView][android-cm-webview] · [Android Quick Settings tiles][android-qs-tile]
- [Google Developers Blog – OAuth in embedded webviews][google-webview-oauth]
- [Chrome for Developers – Auth Tab guide][authtab] · [HA contributors docs – Frontend external authentication][ha-ext-auth] (from [research/android.md](research/android.md))
- [Tado – How do I authenticate to access the REST API?][tado-auth]
- Secondary: [N. Colomer – Companion app with SSO-protected instance][ncolomer] · [HA community – mTLS guide][ha-community-mtls]

[ha-auth-api]: https://contributors.home-assistant.io/core/internals/auth-api/
[ha-indieauth]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/indieauth.py
[ha-auth-const]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/const.py
[ha-auth-init]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/__init__.py
[ha-auth-store]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/auth_store.py
[ha-auth-comp]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/__init__.py
[ha-login-flow]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/login_flow.py
[ha-http-auth]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/auth.py
[ha-http-authutil]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/auth_util.py
[ha-http-init]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/__init__.py
[ha-http-ban]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/ban.py
[ha-http-const]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/const.py
[ha-http-forwarded]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/forwarded.py
[ha-webhook]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/webhook/__init__.py
[ha-webhook-blob]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py
[ha-ban-blob]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/ban.py
[ha-storage]: https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py
[ha-backup-const]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/backup/const.py
[haws-auth]: https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts
[fe-token-storage]: https://raw.githubusercontent.com/home-assistant/frontend/dev/src/common/auth/token_storage.ts
[ha-http-docs]: https://www.home-assistant.io/integrations/http/
[ha-auth-providers]: https://www.home-assistant.io/docs/authentication/providers/
[ha-mfa]: https://www.home-assistant.io/docs/authentication/multi-factor-auth/
[mobile-app-sending]: https://contributors.home-assistant.io/companion/mobile-app-api/sending-data/
[oidc-repo]: https://github.com/christiaangoossens/hass-oidc-auth
[oidc-faq]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md
[oidc-config]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/configuration.md
[oidc-authentik]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/provider-configurations/authentik.md
[oidc-releases]: https://github.com/christiaangoossens/hass-oidc-auth/releases
[oidc-advisories]: https://github.com/christiaangoossens/hass-oidc-auth/security/advisories
[oidc-init]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/__init__.py
[oidc-injected]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/injected_auth_page.py
[oidc-welcome]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/welcome.py
[oidc-finish]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/finish.py
[oidc-callback]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/callback.py
[oidc-provider]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/provider.py
[oidc-client]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/tools/oidc_client.py
[oidc-manifest]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/manifest.json
[hacs-default]: https://raw.githubusercontent.com/hacs/default/master/integration
[ak-ha]: https://integrations.goauthentik.io/miscellaneous/home-assistant/
[ak-oauth2]: https://docs.goauthentik.io/add-secure-apps/providers/oauth2/
[ak-blueprint]: https://raw.githubusercontent.com/goauthentik/authentik/main/blueprints/system/providers-oauth2.yaml
[ak-proxy]: https://docs.goauthentik.io/add-secure-apps/providers/proxy/
[ak-9712]: https://github.com/goauthentik/authentik/issues/9712
[ha-advisories]: https://github.com/home-assistant/core/security/advisories
[ghsa-7jp2]: https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf
[ghsa-cr83]: https://github.com/home-assistant/core/security/advisories/GHSA-cr83-q7r2-7f5q
[ghsa-2j8f]: https://github.com/home-assistant/core/security/advisories/GHSA-2j8f-h4mr-qr25
[gh-webhooks]: https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
[stripe-webhooks]: https://docs.stripe.com/webhooks
[rfc2104]: https://www.rfc-editor.org/rfc/rfc2104
[android-wvcompat]: https://developer.android.com/reference/androidx/webkit/WebViewCompat
[android-insecure-bridges]: https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges
[android-wvclient]: https://developer.android.com/reference/android/webkit/WebViewClient
[android-keystore]: https://developer.android.com/privacy-and-security/keystore
[android-security-crypto]: https://developer.android.com/jetpack/androidx/releases/security
[android-autobackup]: https://developer.android.com/identity/data/autobackup
[android-nsc]: https://developer.android.com/privacy-and-security/security-config
[android-cm-webview]: https://developer.android.com/identity/sign-in/credential-manager-webview
[android-qs-tile]: https://developer.android.com/develop/ui/views/quicksettings-tiles
[google-webview-oauth]: https://developers.googleblog.com/2021/06/upcoming-security-changes-to-googles-oauth-2.0-authorization-endpoint.html
[authtab]: https://developer.chrome.com/docs/android/custom-tabs/guide-auth-tab
[ha-ext-auth]: https://contributors.home-assistant.io/frontend/reference/external-auth/
[tado-auth]: https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api
[ncolomer]: https://ncolomer.github.io/home-automation/security/home-assistant/2025/01/07/home-assistant-sso-companion-app.html
[ha-community-mtls]: https://community.home-assistant.io/t/guide-secure-remote-mtls-and-local-ha-access/1003197
