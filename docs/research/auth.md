# Research: Auth, public exposure and webhook security

Track: **Auth** ([A-8](../design-constraints.md#a-8) and [A-9](../design-constraints.md#a-9) plus reverse proxy, webhook security and threat model inputs). Target consumer: `07-auth-and-networking.md`, ADR-006, ADR-009, ADR-010, and parts of `04-ha-integration.md`, `05-web-ui.md`, `06-android-app.md`.
All sources accessed **2026-11-21**. Status: **Verified** / **Contradicted** / **Unverified**. Confidence: **High** / **Medium** / **Low**. Source numbers refer to [Sources](#sources).

> Note for the other research notes: `developers.home-assistant.io/docs/...` now answers with **301 redirects to `contributors.home-assistant.io/...`** (e.g. `/docs/auth_api` → `/core/internals/auth-api/`) [1][22]. Cite the new URLs.

---

> **Numbering.** "Item N" headings below follow the assumption list in the design constraints: Item N checks assumption A-N ([A-8](../design-constraints.md#a-8), [A-9](../design-constraints.md#a-9)).

## Summary

- **HA OAuth for an app on the HA origin works without any registration.** `client_id` is any http(s) URL. If `redirect_uri` has the same scheme+host+port as `client_id`, HA accepts it straight away and fetches nothing. Endpoints: `/auth/authorize` (frontend page), `/auth/token`, `/auth/revoke`, plus discovery at `/.well-known/oauth-authorization-server`. PKCE S256 is supported. Access tokens last **30 min**. OAuth-issued ("normal") refresh tokens **expire after 90 days of non-use**, and every use pushes that back another 90 days. Long-lived tokens last 10 years and never expire on the 90-day timer. (Verified, High [1][2][3][4][5][6])
- **`home-assistant-js-websocket` covers the whole client side**: `getAuth()` (PKCE when available), refresh on reconnect, auto-reconnect with backoff, auto-resubscribe, and `sendMessagePromise`/`subscribeMessage` for custom `heating/*` commands. `ERR_INVALID_AUTH` is terminal: clear the tokens and log in again. A network or 5xx error during refresh is **not** `ERR_INVALID_AUTH`. (Verified, High [16][17][18][19])
- **Do not reuse the HA frontend's `hassTokens`** as the main mechanism. The format is internal and only persisted if "keep me logged in" was used. The refresh token would be shared, so our logout would log the user out of HA as well. It never exists in our WebView. (Verified facts, Medium recommendation [20][21])
- **Sidebar panel: our own OAuth cannot run inside an iframe once `auth_oidc` is in use.** Authentik reportedly sends `X-Frame-Options: DENY`. The panel should be a `panel_custom` web component that uses the `hass.connection` HA hands it, not an iframe that logs in separately. (Medium [22][47])
- **`auth_oidc` = `christiaangoossens/hass-oidc-auth`**, domain `auth_oidc`, in the **HACS default store**. It is stable since **v1.0.1 (2026-04-20)**, latest **v1.2.1 (2026-08-19)**, with UI config flow or YAML (not both) and about 1.2k stars. One published advisory (open redirect / XSS on `/auth/oidc/welcome`, fixed in v1.2.0). No independent security audit was found. (Verified, High [27][30][32][33][42])
- **How it logs in:** it patches `/auth/authorize` and sends non-mobile clients (including our PWA/WebView) automatically through Authentik, then back into HA's normal OAuth flow. It does not replace HA's tokens. The Companion apps use a **device code** flow: the app shows a code, and you enter it in the phone's browser. The local `homeassistant` provider stays available via the welcome page's "other" link or `?skip_oidc_redirect=true`. (Verified, High/Medium [34][35][36][37][39])
- **Authentik outage → only new OIDC logins fail.** HA's refresh tokens are HA-internal and Authentik is never contacted on refresh. The flip side: **disabling a user in Authentik does not log them out of HA**, because there is no back-channel logout and the refresh token keeps sliding forward. Removal must be done in HA. (Verified, High/Medium [4][5][29][40])
- **Do not put Authentik forward-auth in front of HA.** It breaks every token-based client: our PWA/WebView (`/auth/token`, `/api/websocket`), the Companion apps, and webhooks. The auth_oidc FAQ says to remove such a layer. Bypassing only `/api/webhook/*` ([DC-6](../design-constraints.md#dc-6)) is **not enough** if forward-auth is kept. (Medium/High [29][46])
- **Webhooks:** the webhook ID is the only built-in secret. Default methods are **POST and PUT**. Unknown IDs get an empty `200`. `local_only` is optional. The handler receives the full aiohttp request (raw body and headers), so per-device HMAC (Stripe-style `t=` + `v1=`, ±5 min window, nonce cache, constant-time compare, two-key rotation) can be built entirely inside the integration. (Verified, High [15][56][57][58])

---

## Item 8 — HA OAuth2 flow for the bundled web app

### 8.1 Protocol rules

| Topic | Finding | Status / confidence / source |
|---|---|---|
| `client_id` | Must be an `http`/`https` URL with a hostname, with no `.`/`..` path segments, fragment, or userinfo. Domain names (including `localhost`) and local/private IPs are accepted. A public IP is accepted only if it matches the request's own scheme+host+port. | Verified, High [2] |
| `redirect_uri` | Accepted without any fetch if its scheme+netloc (host and port) matches `client_id`. Otherwise HA fetches the `client_id` URL (5 s timeout, first **10 KB** only) and looks for `<link rel="redirect_uri" href="...">`. If there are no link tags, it reads a **JSON client metadata document** (`client_id` must equal the URL, `redirect_uris` list, https URL with a path, direct 200 with no redirects). The `homeassistant://auth-callback` scheme is hard-coded **only** for the client IDs `https://home-assistant.io/iOS` and `https://home-assistant.io/android`. | Verified, High [1][2] |
| Consequence for `<project>` | For `https://ha.example.com/heating/`, use `client_id = https://ha.example.com/heating/` (or the library default `https://ha.example.com/`) and `redirect_uri = https://ha.example.com/heating/?auth_callback=1`. Same host, so no fetch, no `<link>` tag and no metadata document are needed. | Verified (derived from [2]), High |
| Choice of `client_id` | The library default is `${location.protocol}//${location.host}/` [17], which is the **same value the HA frontend uses**. The refresh-token list in the user profile would then show our app the same way as the HA frontend. **Recommendation:** pass `clientId: "<origin>/heating/"` explicitly so the sessions can be told apart. This is allowed because only same-host matters [2]. | Recommendation, Medium |
| Authorize | `GET /auth/authorize?response_type=code&client_id=…&redirect_uri=…&state=…[&code_challenge=…&code_challenge_method=S256]`. This is the HA frontend login page. Its login API is `/auth/login_flow`, which checks `client_id` when the flow starts and `redirect_uri` when it finishes ("Invalid redirect URI", 403). | Verified, High [1][7] |
| Token | `POST /auth/token` (form-encoded). `grant_type=authorization_code` (+`code`, `client_id`, `code_verifier` if PKCE was used) or `grant_type=refresh_token` (+`refresh_token`, `client_id`). On refresh, `client_id` **must equal** the token's stored `client_id`. The refresh response contains **no new refresh_token**, so HA does not rotate refresh tokens. Auth codes are single-use and last **10 min**. Responses send `Cache-Control: no-store`. HA uses no cookies. | Verified, High [1][6] |
| PKCE | Only `S256`. If a challenge was stored, the verifier is required. A verifier sent without a stored challenge is rejected. | Verified, High [1][6] |
| Access token lifetime | `ACCESS_TOKEN_EXPIRATION = 30 min` (`expires_in` = 1800). Bad or expired token: HTTP 401, or WS `auth_invalid` followed by a closed socket. | Verified, High [1][3] |
| Refresh token lifetime | `REFRESH_TOKEN_EXPIRATION = 90 days`, applied **only to `normal` tokens** (those issued by the OAuth flow). Each use moves `expire_at` to last use + 90 days, so the expiry slides. A one-shot timer deletes expired tokens. WS `auth/refresh_token_set_expiry` can turn expiry on or off per token. System and long-lived tokens have `expire_at = None`. Tokens stored before expiry existed are not migrated and keep `None`. | Verified, High [3][4][5][6][26] |
| Revocation | `POST /auth/revoke` with `token=<refresh_token>` revokes the refresh token **and every access token issued from it**. It always returns 200 (RFC 7009). `action=revoke` on `/auth/token` still works but is deprecated. WS commands: `auth/delete_refresh_token`, `auth/delete_all_refresh_tokens`. Deactivating a user deletes all their refresh tokens, and reactivating does not bring them back. Removing a credential revokes the tokens linked to that credential. | Verified, High [1][4][6] |
| Revocation and live WS | When a WS connection authenticates, HA registers a revoke callback for its refresh token (`conn.async_auth_revoked`). The connection is only authenticated once, at connect, and access-token expiry is not re-checked while it stays open. | Verified (callback registration), Medium (exact close behaviour) [14] |
| Long-lived tokens | Created in Profile → Security, or over WS `auth/long_lived_access_token` (`client_name`, `lifespan` in days). Default is 10 years. Shown only once. Not subject to the 90-day expiry. | Verified, High [1][4][5] |
| Signed paths | `auth/sign_path` (default 30 s). Invalid after HA restarts or once the refresh token is deleted. Useful for chart image or CSV export links. | Verified, High [1][8] |
| `local_only` users | `async_user_not_allowed_do_auth` rejects inactive users, and rejects `local_only` users connecting from a non-local IP or via HA Cloud. It runs **on every bearer and signed-path request**, not only at login. | Verified, High [8][9] |

### 8.2 `home-assistant-js-websocket` usage

| Aspect | Finding | Status |
|---|---|---|
| `getAuth({hassUrl, clientId, redirectUrl, saveTokens, loadTokens, authCode, limitHassInstance})` | Defaults: `clientId` = page origin + `/`, `redirectUrl` = current URL. Loads tokens via `loadTokens`. If none, it redirects to `/auth/authorize`, adding `auth_callback=1` to the redirect URL, with `state = base64({hassUrl, clientId[, nonce]})`. Uses **S256 PKCE** when `/.well-known/oauth-authorization-server` advertises it and `crypto.subtle` is available. The verifier is kept in `sessionStorage` under `hass_oauth_state_<nonce>`. On the callback it checks the state and exchanges the code. **It does not remove `code`/`state` from the URL.** | Verified, High [16][17] |
| `limitHassInstance` | When `true`, a callback whose `hassUrl`/`clientId` do not match is rejected (`ERR_INVALID_AUTH_CALLBACK`). The HA frontend itself uses `limitHassInstance: true` [21]. This relates to the 2023 "fake WS server" advisory (CVE-2023-41896, fixed in js-websocket 8.2.0), where an attacker-supplied `hassUrl` in `state` pointed the frontend at a malicious WebSocket server [50]. **Must be set to `true`.** | Verified, High [16][17][21][50] |
| Token object | `{hassUrl, clientId, access_token, refresh_token, expires_in, expires}` where `expires = now + expires_in*1000`. Where it is stored is up to the app (`saveTokens`/`loadTokens`). `auth.expired`, `auth.refreshAccessToken()`, `auth.revoke()` (POSTs `/auth/revoke`, then `saveTokens(null)`). | Verified, High [16][17] |
| Refresh errors | A refresh failing with HTTP **400/403** throws `ERR_INVALID_AUTH`. Any other failure (network, 5xx) throws a generic `"Unable to fetch tokens"` error. | Verified, High [17] |
| `createConnection({auth, setupRetry, connectTimeout, createSocket})` | Refreshes first if the token has expired. `auth_invalid` → `ERR_INVALID_AUTH`, with no retry. Initial retries: `setupRetry` (default 0; `-1` = retry forever), fixed 1 s apart. `connectTimeout` default 10 s. | Verified, High [16][18] |
| Reconnect | Automatic. Delay is `min(tries,5)` seconds (0,1,2,3,4,5,5…). Subscriptions are re-established unless `resubscribe:false`. In-flight commands reject with `ERR_CONNECTION_LOST` (`isConnectionLost()`). Calls made while disconnected wait for the reconnect. `ERR_INVALID_AUTH` during reconnect stops reconnecting and fires `reconnect-error`. Other events: `ready`, `disconnected`. There is no keepalive timer (`conn.ping()` is manual) and no handling of page visibility. `suspendReconnectUntil()` and `suspend()` exist. | Verified, High [16][19] |
| Entities | `subscribeEntities` (renamed `subscribeEntityStates`) and `entityStatesColl`. | Verified, High [16] |
| Custom commands | `conn.sendMessagePromise({type:"heating/rooms/list"})` for request/response. `conn.subscribeMessage(cb, {type:"heating/subscribe"}, {resubscribe:true})` for pushed updates. It returns an unsubscribe function and is restored after reconnect. | Verified, High [16][19] |
| Long-lived token auth | `createLongLivedTokenAuth(hassUrl, token)` exists, but the README advises browsers to use `getAuth()` instead. | Verified, High [16] |

**Recommended client behaviour (design input for `05-web-ui.md`):**
1. Call `getAuth` with `limitHassInstance: true`, an explicit `clientId: <origin>/heating/`, `redirectUrl: <origin>/heating/`, and `saveTokens`/`loadTokens` under a key of our own (e.g. `heatingTokens`), never `hassTokens`.
2. After the callback, use `history.replaceState` to remove `auth_callback`, `code` and `state` from the URL [17].
3. `ERR_INVALID_AUTH` (on connect or via `reconnect-error`) means: clear our tokens, show "Signed out", then call `getAuth()` again. This matches what the HA frontend does [21].
4. `ERR_CANNOT_CONNECT`, `ERR_CONNECTION_LOST`, or a non-auth refresh error means: show the **"Home Assistant unreachable"** banner with read-only last-known values ([DC-3](../design-constraints.md#dc-3)). **Never** treat these as a logout.
5. Optionally call `conn.ping()` every 30–60 s while the page is visible, to notice a half-open socket (the library has no keepalive [19]). This should be validated in the prototype.

### 8.3 Reusing the HA frontend's stored tokens (`hassTokens`)

Facts: the HA frontend stores its tokens in `localStorage["hassTokens"]` **only when writing is enabled**, i.e. when `storeToken=true` was in the URL ("keep me logged in") or tokens already existed. Otherwise the tokens live only in memory (`window.__tokenCache`) [20]. The frontend's `clientId` is the origin + `/` [17][21]. HA does not rotate refresh tokens [6], so two clients sharing one refresh token both keep working.

| Pros | Cons / risks |
|---|---|
| No second login when the user already uses the HA frontend in the same browser profile (same origin, so same `localStorage`). | `hassTokens` is an **undocumented internal format** that can change without notice [20]. |
| | Present only if "keep me logged in" was used. Never present in our Android WebView (the HA frontend never runs there) or in a fresh PWA install. |
| | **Shared refresh token.** Our "log out" (`auth.revoke()`) would also log the user out of the HA frontend, and the reverse is true too. If the frontend clears `hassTokens` after `ERR_INVALID_AUTH`, our app loses its session [21]. |
| | Sessions cannot be told apart in Profile → Security, so per-app revocation is impossible. |
| | Nothing is gained in security: the same origin already gives each app's JS full access to the other's storage (see threat model). |

**Recommendation:** use our own token key, and optionally fall back to reading `hassTokens` read-only on first load if present. Even that fallback is optional, adds coupling, and should be treated as a "could". Never write to or revoke `hassTokens`. (Medium)

### 8.4 Inside an HA sidebar panel

- **Panel types:** `panel_custom` registers a web component. HA sets `hass`, `narrow`, `route` and `panel` (with `panel.config`) on it, and sets `hass` again on every state change. `embed_iframe: true` renders the panel inside an iframe, isolated from the frontend's CSS/JS. `require_admin` hides the panel from non-admins. Integrations call `panel_custom.async_register_panel(...)`, using `webcomponent_name`, `frontend_url_path`, `module_url`, `embed_iframe`, `trust_external`, `require_admin` [22]. (Verified, High)
- **Iframe "webpage" panel pointing at `/heating/`:** the app would run its own `getAuth()` redirect inside the iframe. HA sends `X-Frame-Options` by default (`use_x_frame_options: true` [10]; value assumed to be SAMEORIGIN, not confirmed in source), so HA's own login page can be framed from the same origin. **But with `auth_oidc` the flow redirects to Authentik**, and Authentik is reported to send `X-Frame-Options: DENY` (feature request goauthentik/authentik#9712, seen only via search snippet [47]). So the first login inside the panel would fail. (Medium/Low: we did not test this ourselves.)
- **Recommendation:** make the panel a `panel_custom` element. It can be a small wrapper that loads the same app bundle in "embedded mode" and uses `hass.connection` (an already authenticated `home-assistant-js-websocket` `Connection`) and `hass.user` instead of running `getAuth()`. With `embed_iframe: true` HA passes `hass` into the iframe, which keeps our CSS isolated. Whether `hass` is delivered into the embed iframe should be confirmed in the prototype (Medium). The HA frontend also exposes `window.hassConnection` (a promise of `{auth, conn}`) in the main window [21], so a same-origin iframe could read `window.parent.hassConnection`. That is an undocumented internal and only a fallback. (Medium)
- [DC-3](../design-constraints.md#dc-3) says "sidebar panel link". A panel that only contains an "Open app" button (opening `/heating/` top-level) is also valid and avoids the problem entirely, at a UX cost.

### 8.5 Standalone PWA and Android WebView

- **PWA:** OAuth navigates to `/auth/authorize` and then to the Authentik host, both outside the PWA scope `/heating/`. Browsers show out-of-scope pages in an in-app browser UI and return to the app on the `redirect_uri`. This is normal PWA behaviour, not verified against a specific source here (Unverified, Medium). Our manifest is served from an unauthenticated static path, which is fine. If it ever sat behind cookie auth it would need `crossorigin="use-credentials"`, because MDN says this attribute is needed when the manifest requires credentials, even on the same origin [62]. (Verified, High)
- **Android WebView:** JavaScript and DOM storage are **off by default**, so the wrapper must call `setJavaScriptEnabled(true)` and `setDomStorageEnabled(true)` [59], otherwise `localStorage` (where our tokens live) does not work. Cookies are accepted by default. `CookieManager.flush()` writes them to persistent storage. Third-party cookies are off by default for targetSdk ≥ 21 [60]. HA's OAuth uses no cookies [6]. `auth_oidc` uses a first-party, 5-minute `auth_oidc_state` cookie on the HA host [39], and Authentik uses its own first-party session cookie during top-level navigation. Neither needs third-party cookies. (Verified for API defaults, High. End-to-end flow in WebView: Unverified, Medium.)
- Our `redirect_uri` is an https URL on the HA host, so **no custom scheme or deep link is needed** (custom schemes are hard-coded only for the official apps [2]). The wrapper's `shouldOverrideUrlLoading` must keep the **HA host and the Authentik host** inside the WebView and open everything else externally. (Design input)
- If Authentik is set up to federate to **Google** sign-in, Google blocks embedded WebViews (`disallowed_useragent`) [63][64]. Local Authentik password/TOTP flows are not affected. Passkey/WebAuthn support inside Android WebView was not checked (Unverified).
- **JS bridge hardening:** the 2026 Companion-app advisory GHSA-7jp2-p2fw-mgvf (CVE-2026-44698, High) showed that `addJavascriptInterface()` injects the bridge into **all frames**, including cross-origin iframes such as Webpage cards, and that this allowed access-token theft [49]. If our wrapper exposes any native bridge (QS tile state, pairing data, the webhook secret), it **should** use `WebViewCompat.addWebMessageListener(webView, name, allowedOriginRules, listener)`, which injects only into frames whose origin matches the rules [61]. It should also never pass the webhook secret into JS. (Verified, High)

### 8.6 Effect of `auth_oidc` on this flow

`auth_oidc` replaces the `GET /auth/authorize` route with a patched copy of the HA frontend page that injects `/static/auth_oidc/injection.js` [35]. If the request has a `redirect_uri` and no skip flag, it redirects to `/auth/oidc/welcome?redirect_uri=<base64 of the whole authorize URL>` [35]. The welcome page treats only `client_id`s starting with `https://home-assistant.io/` as mobile [36]. **Our PWA and WebView are therefore treated as desktop:** they are sent automatically to `/auth/oidc/redirect`, then Authentik, then `/auth/oidc/callback`, then `/auth/oidc/finish`. The finish page POSTs back to the original `/auth/authorize?...&skip_oidc_redirect=true` [36][37][38]. The HA login flow then completes through the OIDC provider using the state cookie and issues a **normal HA auth code to our `redirect_uri`** [39]. v1.1.1 explicitly "restores login for external OAuth2 apps (Music Assistant, EVCC)" [32], which supports the claim that third-party `client_id`s work. (Verified from source, Medium-High. Not run end-to-end.)

Note: `auth_oidc` binds its login state to the **client IP** [39]. A phone switching between Wi-Fi and mobile data in the middle of a login (within 5 minutes) may need to retry. (Medium)

---

## Item 9 — Community OIDC integration (`auth_oidc`)

| Question | Finding | Status / confidence / source |
|---|---|---|
| Name / repo / domain | **"OpenID Connect/SSO Authentication"**, repo `christiaangoossens/hass-oidc-auth`, domain `auth_oidc`, MIT licence, `config_flow: true`, `integration_type: service`, requirements `aiofiles`, `joserfc`, version 1.2.1. | Verified, High [27][41] |
| Install | HACS. The repo is in the **HACS default list**. The FAQ says to install **only releases** (HACS or the `hass-oidc-auth.zip` asset), never `main`. | Verified, High [29][42] |
| Configuration | **UI config flow** (Settings → Devices & Services → "OpenID Connect/SSO Authentication", with presets for Authentik, Authelia, Pocket ID) **or** YAML (`auth_oidc:`), **not both**. Some advanced options are YAML-only. Changes need a **restart**: `async_unload_entry` returns `False`. | Verified, High [27][30][32][34] |
| Maturity | 21 releases. Pre-alpha/alpha from 2024-12-24 to 2026-02-06. RCs 2026-04-13 to 15. **v1.0.1 (2026-04-20) first stable**, v1.1.0 (2026-05-14), v1.1.1 (2026-06-08), **v1.2.0 / v1.2.1 (2026-08-19, latest)**. About 1.2k stars, 65 forks, 7 open issues, single maintainer (codeowner). There has been no release for about 3 months as of 2026-11-21. | Verified, High [27][32][41] |
| Security record | **GHSA-gg9c-6c2r-6x28** (Moderate, published 2026-08-21): "Unauthenticated open redirect and origin-level XSS via unvalidated redirect_uri on /auth/oidc/welcome". Fixed in **v1.2.0** ("update as soon as possible"). v0.6.5-alpha fixed a "potential XSS". v1.1.1 fixed "possible extra argument injection". The project says it focuses on automated security tests. **No independent audit found.** It relies on **private HA APIs**: it modifies `hass.auth._providers` and swaps out the core `/auth/authorize` route, so HA core updates could break it. | Verified, High (facts). Audit absence: Unverified (searched repo, README, FAQ, advisories) [32][33][34][35] |
| Login UX | Desktop/PWA/WebView: automatic redirect to the IdP. The welcome page is skipped when no other providers exist or when `features.default_redirect: true`. Otherwise it shows "Login with …" plus an "other" link to the normal login. **Mobile (official apps): device code.** The app shows a code. You open Chrome/Safari, log in, and enter the code on `/auth/oidc/finish`, and the app continues on its own (it listens via SSE). Direct in-app OIDC was abandoned until the HA apps add Custom Tabs, ASWebAuthenticationSession and a deep link. | Verified, High [29][30][36][37] |
| Coexists with HA login? | Yes. OIDC is inserted **first** in the provider list, after `trusted_networks` if that is first. The `homeassistant` provider remains. The welcome page shows the "other" link when other providers exist, and with `default_redirect` you reach the normal login with `?skip_oidc_redirect=true`. Authentik's integration guide warns: enable "Block other login methods" only after OIDC is confirmed working, or you can lock yourself out. | Verified, High [30][34][35][36][43] |
| User creation / linking | The credential stores only `{"sub": …}` and is matched on `sub`. A new `sub` creates a **new HA user** (plus a `person`, `automatic_person_creation: true` by default). `automatic_user_linking` (default **false**) links by username to an existing `homeassistant`-provider user. The docs warn about **account takeover / MFA bypass**, and Authentik's guide says to enable it only while migrating. `require_existing_user` blocks creating new users. | Verified, High [30][39][43] |
| Roles | The groups claim (default `groups`) is mapped as follows: `roles.admin` (default **`admins`**) → `system-admin`, `roles.read_only` → `system-read-only`, `roles.user` → `system-users` (if `roles.user` is set, users in none of these groups are **rejected**). Admin takes precedence. **Roles are applied only when the HA user is first created.** Later group changes in Authentik are not synced. | Verified, High [29][30][40] |
| MFA | The provider reports `support_mfa = False`, so MFA belongs at the IdP (Authentik). | Verified, High [39] |
| Token validation | The discovery document is fetched lazily and cached. `id_token` checks: JWKS signature, configured alg (default RS256), `iss`, `aud`, `sub`, `exp`/`nbf`/`iat` (5 s leeway), and nonce. Userinfo is used only to fill missing claims. **OIDC access/refresh tokens are not stored.** PKCE is on by default (`disable_rfc7636: false`). | Verified, High [30][40] |
| Session management | **Not implemented:** no session management, front-channel or back-channel logout. "A user disabled at the IdP stays logged in to HA until their refresh token expires or they log out." Logging out of HA does not log the user out of Authentik. | Verified, High [29] |
| Existing users / tokens | Existing `homeassistant` credentials, their refresh tokens and **long-lived tokens are untouched**. The integration only adds a provider and creates or links users when someone logs in via OIDC [34][39]. HA tokens are never tied to Authentik tokens [40], so all existing HA clients keep working. **Risk:** if `auth_oidc` is removed, refreshing tokens of OIDC-only users fails with `InvalidProvider`, while unexpired access tokens still pass [4]. | Verified (code reading), Medium-High |
| Companion apps | Supported via the device code flow (login in the system browser, code entered). v1.1.1 restored the mobile "alternative method" login. After login the app holds normal HA tokens. Existing Companion sessions are unaffected. | Verified, Medium-High [29][32][36] |
| Our WebView / PWA | Treated as desktop clients with full redirect, see §8.6. | Verified (code), Medium |
| Webhooks | Unaffected. `WebhookView.requires_auth = False` [15], and `auth_oidc` touches only `/auth/authorize` and `/auth/oidc/*` [34][35]. | Verified, High |
| Trusted networks | Supported alongside OIDC since v1.1.0. If trusted networks come first and the client is on a trusted network, the OIDC redirect is skipped. | Verified, High [32][35][39] |
| Alternatives | `cavefire/hass-openid` (domain `openid`), also documented by Authentik. Not evaluated, because [DC-6](../design-constraints.md#dc-6) fixes `auth_oidc`. | Verified (existence), High [43] |

### 9.1 Authentik configuration (for `07-auth-and-networking.md`)

| Setting | Value | Source |
|---|---|---|
| Authentik object | Applications → **Create with Provider** → **OAuth2/OpenID Connect** | [31][43] |
| Client type | **Public** recommended by auth_oidc (PKCE, no secret). Confidential is also supported (`client_secret` via `!secret`). | [27][30][44] |
| Redirect URI | **Strict**, `https://<ha-host>/auth/oidc/callback` (Authorization type; Authentik ≥ 2026.5 separates post-logout URIs) | [31][43] |
| Signing key | Pick any certificate key pair, which gives **RS256** with JWKS (matches the default `id_token_signing_alg: RS256`). Without one Authentik uses HS256 with the client secret. | [31][44] |
| Discovery URL | `https://<authentik>/application/o/<slug>/.well-known/openid-configuration` | [31][43] |
| Scopes / groups | auth_oidc requests `openid profile` + `groups` (unless `include_groups_scope: false`). Authentik's built-in scopes are `openid, email, profile, entitlements, offline_access, goauthentik.io/api, goauthentik.io/oidc/dcr, bound_key`. **There is no `groups` scope.** The **`groups` claim (list of group names) comes from the `profile` scope mapping.** So the default claim name matches. How Authentik treats the unknown `groups` scope was not documented (Unverified). Setting `include_groups_scope: false` is the safe choice if login errors appear. | [30][44][45] |
| Admin mapping | Create an Authentik group (e.g. `ha-admins`) and set `roles.admin: ha-admins`, because the default `admins` will not match Authentik's built-in "authentik Admins". Optionally set `roles.user: ha-users` so that only members of that group can log in. | [30][40] |
| Access control | Bind a policy, group or user to the Authentik application. auth_oidc's `roles.user` also enforces this on the HA side. | [30][31] |
| Break-glass reach | Welcome page "other" link, or `https://<ha-host>/?skip_oidc_redirect=true` (needed when `default_redirect: true`). | [30][36] |

---

## Reverse proxy & public exposure

### HA `http` settings

| Key | Default | Notes | Source |
|---|---|---|---|
| `use_x_forwarded_for` | effectively `false` | Must be set **together with** `trusted_proxies`. If `X-Forwarded-For` arrives while it is off, or from an untrusted proxy, the request gets **400** and an error is logged. `request.remote` becomes the **rightmost untrusted** IP. `X-Forwarded-Proto`/`-Host` are also processed. HA Cloud requests skip this. | [10][13] |
| `trusted_proxies` | none | Use network/mask notation (`192.168.1.0/24`, not `192.168.1.50/24`). A network cannot be both a trusted proxy and in `trusted_networks`. | [23][24] |
| `ip_ban_enabled` | `true` | Bans are stored in `ip_bans.yaml`, never expire, and block **every** request (including webhooks) with 403. Each failed attempt creates a persistent notification ("Login attempt failed", "Banning IP address"). | [10][11][23] |
| `login_attempts_threshold` | **`-1`** (`NO_LOGIN_ATTEMPT_THRESHOLD`) | So bans do **not** trigger by default even though `ip_ban_enabled: true`. **Recommend setting a value (e.g. 5–10)**, and only after `trusted_proxies` is correct, otherwise the proxy IP itself gets banned. Failed logins come from login-flow `invalid_auth`/`invalid_code`, WS `auth_invalid`, and `HTTPUnauthorized` responses. | [7][11][12][14] |
| `use_x_frame_options` | `true` | Clickjacking protection, added after CVE-2023-41897 [48]. | [10][48] |
| UI config | The 2026 `http` docs present these settings as **UI options** (saving restarts HA, and an admin must confirm within 5 minutes or HA reverts). They also state the default port is **80 on HA OS from 2026.8** and 8123 on Container. Not cross-checked against release notes. | [23] (Medium) |
| Caching | Do not cache `/api/`, `/auth/`, HTML or service worker files. `/frontend_latest/`, `/frontend_es5/`, `/static/` may be cached. The same principle applies to `/heating/` (versioned assets cacheable, `index.html` and `sw.js` not). | [23] |

### Forward-auth (Authentik proxy outpost) in front of HA

- **Why it breaks token clients:** forward-auth authenticates using the **browser's Authentik session cookie** and answers anything else with a redirect to the Authentik login. Our PWA/WebView, the Companion apps and webhooks authenticate with **HA bearer tokens** (`Authorization` header on `/api/*`, `access_token` inside the WS auth message, form POSTs to `/auth/token`) or with **no credentials at all** (`/api/webhook/*`, manifest fetches [62]). Background requests (WorkManager, Companion sensor updates) cannot complete an interactive login. Authentik's proxy docs do not describe accepting HA bearer tokens [46]. The auth_oidc FAQ explicitly says that if your proxy already handles authentication, you "should remove this authentication layer after installing this integration" [29]. Community reports confirm that whole-host proxy auth or mTLS rules break the Companion app unless `/api/webhook/` is excluded [64][65]. (Medium-High)
- **If forward-auth is kept anyway**, the bypass list would have to cover at least: `/api/webhook/` ([DC-6](../design-constraints.md#dc-6)), `/api/websocket`, `/api/` (bearer REST: Companion app, version-handshake endpoint), `/auth/token`, `/auth/revoke`, `/auth/authorize` + `/auth/login_flow` + `/auth/providers` + `/auth/oidc/` (otherwise the login runs twice), `/.well-known/oauth-authorization-server`, `/manifest.json`, `/sw-modern.js`/service worker files, `/heating/` static files and `/heating/manifest.webmanifest`, and the auth_oidc static path `/static/auth_oidc/`. That is essentially everything, so forward-auth would add nothing but breakage. (Derived, Medium)
- **Authentik setting:** "Unauthenticated Paths" (proxy / single-app forward-auth: regexes matched against the **path**; domain-level forward-auth: matched against the **full URL**). One regex per line, Rust `regex` syntax, and **a pattern that fails to compile is skipped with only a warning** [46]. (Verified, High)
- **Recommendation for `07`:** the reverse proxy does TLS and `X-Forwarded-For` only. No forward-auth on the HA host. Authentication is HA + `auth_oidc` (+ Authentik MFA). Protect against abuse with HA's IP ban threshold and optionally proxy rate-limits or geo-blocking. If forward-auth is used for other apps on the same domain-level outpost, the HA host must be excluded.

---

## Webhook security

### HA webhook model (Verified, High [15])

- Registered with `webhook.async_register(hass, domain, name, webhook_id, handler, *, local_only=False, allowed_methods=None)`. **Default methods `POST` and `PUT`**, and GET/HEAD can be allowed explicitly. Endpoint `/api/webhook/{webhook_id}`, `requires_auth = False`, CORS allowed.
- **The webhook ID is the only built-in credential.** `async_generate_id()` returns `secrets.token_hex(32)` (256 bits). HA's own mobile_app docs say "the webhook ID is the credential. Treat it like a password" [55].
- **Unknown ID → empty 200** ("not give away if a hook exists"). HEAD on a registered hook that does not allow HEAD → 200. Any other disallowed method → 405. Exceptions in the handler are logged and answered with 200.
- `local_only=True` rejects non-local `request.remote` and **all HA Cloud connections** (it silently returns 200). It depends on correct `trusted_proxies`, because the proxy's LAN IP would otherwise look local. Compare CVE-2023-41894, where Nabu Casa's SniTun made remote requests look like 127.0.0.1 [52]. **Geofence webhooks must not be `local_only`** (phones send from mobile data).
- The **handler receives the full aiohttp `Request`**: `request.headers`, raw body (`await request.read()`), query, and `request.remote` (after X-Forwarded-For processing). It may return any `Response` (e.g. 401/410/JSON), and returning `None` gives 200.
- WS command **`webhook/handle`** lets *any authenticated HA user* trigger any webhook with arbitrary body and headers (no admin check; only `webhook/list` needs admin). So HMAC is also what stops a non-admin HA user who learns a device's webhook ID from spoofing that device's presence.
- HA defines `MAX_UNAUTHENTICATED_BODY_SIZE = 64 KiB` [12]. Where it is enforced was not traced (Unverified). Geofence payloads are far smaller anyway.
- Precedent: HA's mobile_app webhooks use optional payload encryption and return **410 Gone** for deleted registrations so the app knows to re-register [55].

### Design inputs for the per-device HMAC scheme (owned by `07-auth-and-networking.md`)

| Element | Recommendation | Basis |
|---|---|---|
| Separation | The webhook ID (in the URL, ends up in proxy logs) and the HMAC key (never sent after pairing) are **separate random values** per device. | [15][56] |
| Key | ≥ 32 random bytes (HMAC-SHA256 output length L = 32; RFC 2104: keys shorter than L are "strongly discouraged", keys must be random, refresh periodically). Store server-side in the `Store`. Store it in the phone's Keystore/EncryptedSharedPreferences, never in WebView JS. | [58][49] |
| Signature | HMAC-SHA256 over a canonical string, e.g. `v1\n<timestamp>\n<nonce>\n<METHOD>\n<path>\n<sha256(raw body)>`. Send it in headers such as `X-Heating-Timestamp`, `X-Heating-Nonce`, `X-Heating-Signature: v1=<hex>`. Verify against the **raw body bytes** before parsing JSON. Ignore unknown scheme versions (prevents downgrade). | Stripe [57], GitHub [56] |
| Comparison | Constant-time (`hmac.compare_digest`), never `==`. | [56][57] |
| Replay window | Reject if `|now − timestamp| > 300 s` (Stripe's default tolerance; never 0). The **signing timestamp is the send time and is re-signed on each WorkManager retry** (Stripe re-signs every retry). The **event timestamp** (when the geofence transition happened) is a separate signed field in the body, used by the stale-event logic in `09-control-logic.md`. | [57] |
| Nonce / sequence | Reject reused nonces within the window: keep an in-memory set per device for 2 × tolerance. After an HA restart the cache is empty, but the timestamp window still limits replay to 5 min. Optionally also use a per-device monotonic counter persisted in the `Store`, which gives stronger guarantees at the cost of a write per event and needs care after a phone reinstall. Stripe also advises dedup by event ID. | [57] |
| Responses | A valid ID with a bad signature or timestamp → 401 (the caller already knows the ID). A revoked device → **410** (mirrors mobile_app) via a tombstone handler kept until restart or for N days, so the app can show "re-pair". A truly unknown ID → HA's own empty 200. | [15][55] |
| Rotation | Allow **two active keys per device** with a key-ID header (`kid`). The server accepts either during a grace period (Stripe allows up to 7 days), and the app switches after a rotation round-trip. Rotation is optional for v1. Revoke = delete key + unregister webhook ID + tombstone. | [57][58] |
| Authorisation | Pairing happens from an authenticated web UI session, so the integration knows the pairing **HA user**. Store `user_id` with the device and create `Context(user_id=…)` for actions triggered by the webhook (audit trail). Limit what a device key may do (presence events; plus QS tile/widget actions if routed this way — see conflicts). | Design input |
| Transport | HTTPS only (public HA). HMAC provides integrity and authenticity but **not confidentiality**. Payloads carry no location coordinates, only enter/exit and ring ID ([DC-5](../design-constraints.md#dc-5)). | — |
| Brute force | IP bans do **not** apply to webhook 200/401 responses unless they raise `HTTPUnauthorized`. A 256-bit ID plus a 256-bit key makes brute force infeasible anyway. | [11][15] |

---

## Threat model inputs

### Exposure history (HA auth/http/frontend, 2023–2026)

| Advisory | Summary | Fixed | Relevance |
|---|---|---|---|
| GHSA-2j8f-h4mr-qr25 / CVE-2023-27482 (Critical, 2023-03-08) | Supervisor API authentication bypass, remotely exploitable (HA OS/Supervised). The advisory advised not exposing HA if you cannot upgrade. | Supervisor 2023.03.3, Core 2023.3.2 | Public exposure = patch quickly [51] |
| GHSA-jvxq-x42r-f7mv / CVE-2023-41895 (Critical, 2023-10-19) | Full takeover via `javascript:` URI in auth_callback login | 2023.9 | OAuth `redirect_uri` handling [48] |
| GHSA-qhhj-7hrc-gqj5 / CVE-2023-41893 (Low, 2023-10-19) | Account takeover via auth_callback login (`redirect_uri`/`client_id` alterable) | 2023.9.0 | [48] |
| GHSA-cr83-q7r2-7f5q / CVE-2023-41896 (Critical) | Fake WS server via `state.hassUrl` | Core 2023.8.0, js-websocket 8.2.0 | Use `limitHassInstance` [50] |
| GHSA-935v-rmg9-44mw / CVE-2023-41897 (Critical) | No X-Frame-Options → clickjacking | 2023.9 | [48] |
| GHSA-wx3j-3v2j-rf45 / CVE-2023-41894 (Low) | `local_only` webhooks reachable via Nabu Casa SniTun | 2023.9.0 | `local_only` relies on the source IP [52] |
| GHSA-jqpc-rc7g-vf83 (Moderate, 2023-12-14) | User accounts disclosed to unauthenticated actors on the LAN | — | [48] |
| GHSA-m3pm-rpgg-5wj6 (High, 2025-02-18) | Outgoing SSL validation incorrect | — | [48] |
| GHSA-mq77-rv97-285m (High, 2025-10-14), GHSA-46j8-vpx8-6p72, GHSA-r584-6283-p7xc (Mod., 2026-03-27), GHSA-wx4m-69m9-gx3m (High, 2026-09-16) | Stored XSS in frontend cards/graphs via entity/device names | — | **Same-origin XSS can steal tokens of any app on the HA origin, ours included** [48] |
| GHSA-7jp2-p2fw-mgvf / CVE-2026-44698 (High, 2026-05-11) | Companion apps: WebView JS bridge reachable from cross-origin iframes → access-token theft | Android 2026.4.4, iOS 2026.4.1 | **Directly relevant to our WebView wrapper** [49] |
| GHSA-gh5m-4m97-c95h (Critical, 2026-03-27) | Unauthenticated add-on endpoints exposed to LAN via host network mode | — | [48] |
| GHSA-gg9c-6c2r-6x28 (Moderate, 2026-08-21, **auth_oidc**) | Open redirect + origin-level XSS on `/auth/oidc/welcome` | auth_oidc v1.2.0 | Keep auth_oidc updated [33] |

(Advisories list read from pages 1–3 of the HA core advisories index [48]. Fixed versions given only where an advisory page was opened.)

### Key threat-model points

1. **Same origin = shared trust boundary.** `/heating/` runs on the HA origin, so its `localStorage` tokens are readable by any XSS in the HA frontend or in any other custom panel/card, and an XSS in our app exposes HA (admin tokens if an admin is logged in). Mitigations: no `innerHTML` with entity, room or device names. Consider serving `index.html` through a view that sets a strict CSP, since static paths may not allow custom headers (Unverified). Keep the dependency footprint minimal.
2. **MFA:** HA offers TOTP (loaded by default) and notify MFA modules per user, and MFA works with any provider [25]. It does **not** apply to `trusted_networks` logins [24], and `auth_oidc` does not support HA MFA [39], so **MFA for OIDC users must be enforced in Authentik** (flow with an authenticator stage). The **break-glass `homeassistant` account must have TOTP enabled.**
3. **Authentik outage ([DC-6](../design-constraints.md#dc-6)):** existing HA refresh and access tokens keep working, because they are HA-internal and refresh never contacts Authentik [4][6][40]. The discovery document is fetched lazily [40], so the provider still registers if HA restarts while Authentik is down (Medium: inferred from `oidc_client.py` and `__init__.py`, not tested). Blocked: new OIDC logins on all clients, including Companion device-code logins. Available: break-glass via "other" link or `?skip_oidc_redirect=true` [30][36].
4. **Deprovisioning gap:** disabling a user in Authentik does **not** end their HA sessions [29]. Normal refresh tokens slide forward by 90 days on every use [5], so an active client stays logged in indefinitely. Group or role changes are not synced after first login [30]. **Offboarding procedure:** deactivate or delete the HA user, which revokes all their refresh tokens [4], and delete their long-lived tokens.
5. **Break-glass hygiene:** one `homeassistant`-provider admin with a long random password and TOTP, stored offline or in a password manager. Its username must **not collide with any Authentik username** (it would be an automatic-linking takeover target if `automatic_user_linking` is ever enabled [30]). Keep `automatic_user_linking: false` after migration [43]. Never remove `type: homeassistant` from `auth_providers` and never enable "Block other login methods" (lockout risk [24][43]). Optional: mark break-glass `local_only` [9], which is safer but useless off-LAN. Recommend **not** making it local_only, because the scenario is "Authentik down while away". Review persistent "Login attempt failed" notifications [11].
6. **Brute force:** set `login_attempts_threshold` (default −1 = no bans) [12], with correct `trusted_proxies` [13].
7. **Dependency risk:** `auth_oidc` patches private HA internals [34][35], so an HA core update could break login. Then the break-glass account (and the unaffected existing tokens) keep the household running. Pin or test updates.
8. **Webhook threats:** URL leaks via proxy logs → mitigated by HMAC. Replay → timestamp + nonce. Lost or stolen phone → per-device revoke (also revoke that user's HA refresh tokens). Any HA user can call `webhook/handle` → HMAC [15].

---

## Conflicts with the design constraints (evidence + recommendation)

Decisions are kept as stated. The items below are flags for `docs/open-questions.md`.

1. **[DC-6](../design-constraints.md#dc-6) "If any reverse-proxy forward-auth is placed in front of HA, `/api/webhook/*` must bypass it" — incomplete.** Evidence: the PWA/WebView use `/auth/token` and `/api/websocket` with bearer tokens, the Companion apps use `/api/*`, and the version handshake uses an HTTP API. The auth_oidc FAQ says to remove any proxy auth layer [29]. Authentik forward-auth uses cookies and documents no bearer-token pass-through [46]. **Recommendation:** document "no forward-auth on the HA host" as the supported setup. If forward-auth is used anyway, document the full bypass list from [Reverse proxy](#forward-auth-authentik-proxy-outpost-in-front-of-ha) and warn that it is unsupported. (Flag OQ-TBD "Forward-auth on HA host")
2. **[DC-3](../design-constraints.md#dc-3) "sidebar panel that links to the same app" + [DC-3](../design-constraints.md#dc-3) "HA OAuth via home-assistant-js-websocket" — the iframe variant breaks under `auth_oidc`.** Evidence: Authentik is reported to send `X-Frame-Options: DENY` [47], so an iframe can't navigate to it, and an iframe panel would run its own OAuth. **Recommendation:** implement the panel as a `panel_custom` element that reuses `hass.connection` [22], or as a "link-out" panel. No change to the decision itself. (Flag OQ-TBD "Panel auth mode")
3. **[DC-5](../design-constraints.md#dc-5)/[DC-6](../design-constraints.md#dc-6) "app needs only base URL + webhook secret" vs native QS tile (Boost/Away) and widget.** Evidence: native components run outside the WebView and have no HA tokens. Only the WebView's JS (`localStorage`) holds them, and passing them to native code via a JS bridge is the pattern behind GHSA-7jp2 [49]. **Recommendation:** route QS tile and widget actions and widget state reads through the same per-device **HMAC-signed webhook** (immediate, never queued, per [DC-5](../design-constraints.md#dc-5)), with an explicit allow-list of actions per device and a `Context(user_id=pairing user)`. This widens the webhook's scope from "presence only" to "limited control", so ADR-009 must cover it. (Flag OQ-TBD "Native actions channel")
4. **[DC-6](../design-constraints.md#dc-6) "Authentik involved only at login; HA tokens keep working" — Verified**, but with the deprovisioning caveat (threat point 4). Not a conflict. Add an explicit offboarding requirement.
5. **[DC-6](../design-constraints.md#dc-6) "An Authentik outage should only block new logins" — Verified** for HA token clients [4][40]. Caveat: Companion-app device-code logins are blocked too, and break-glass needs the "other" link or `?skip_oidc_redirect=true`. Not a conflict.

---

## Remaining unknowns

- End-to-end test of the `auth_oidc` redirect with a non-HA `client_id` (`/heating/`) in a real browser, PWA and Android WebView. The source reading and the v1.1.1 note suggest it works.
- Whether `panel_custom` with `embed_iframe: true` delivers `hass` into the iframe in current HA, and the exact `hass.connection` contract (frontend internal).
- Authentik's current `X-Frame-Options`/CSP defaults (only the issue snippet [47]), and how it handles the unknown `groups` scope requested by auth_oidc.
- Passkey/WebAuthn support for Authentik flows inside Android WebView.
- Whether HA's static path registration allows custom response headers (CSP) or needs a custom view.
- Where `MAX_UNAUTHENTICATED_BODY_SIZE` is enforced.
- Exact behaviour of `conn.async_auth_revoked` (closes the socket?), and whether long-open WS connections survive access-token expiry (assumed yes).
- `auth_oidc` maintenance going forward (single maintainer, no release since 2026-08-19).
- The HA `http` UI-config change and the "port 80 on HA OS from 2026.8" statement [23] should be confirmed against release notes in the packaging/networking docs.

---

## Sources

All accessed 2026-11-21.

1. HA contributors docs, Authentication API — https://contributors.home-assistant.io/core/internals/auth-api/ (redirected from https://developers.home-assistant.io/docs/auth_api)
2. home-assistant/core `homeassistant/components/auth/indieauth.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/indieauth.py
3. home-assistant/core `homeassistant/auth/const.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/const.py
4. home-assistant/core `homeassistant/auth/__init__.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/__init__.py
5. home-assistant/core `homeassistant/auth/auth_store.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/auth_store.py
6. home-assistant/core `homeassistant/components/auth/__init__.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/__init__.py
7. home-assistant/core `homeassistant/components/auth/login_flow.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/login_flow.py
8. home-assistant/core `homeassistant/components/http/auth.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/auth.py
9. home-assistant/core `homeassistant/components/http/auth_util.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/auth_util.py
10. home-assistant/core `homeassistant/components/http/__init__.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/__init__.py
11. home-assistant/core `homeassistant/components/http/ban.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/ban.py
12. home-assistant/core `homeassistant/components/http/const.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/const.py
13. home-assistant/core `homeassistant/components/http/forwarded.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/forwarded.py
14. home-assistant/core `homeassistant/components/websocket_api/auth.py` (and `http.py`) — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/websocket_api/auth.py
15. home-assistant/core `homeassistant/components/webhook/__init__.py` — https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/webhook/__init__.py
16. home-assistant-js-websocket README — https://github.com/home-assistant/home-assistant-js-websocket
17. home-assistant-js-websocket `lib/auth.ts` — https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/auth.ts
18. home-assistant-js-websocket `lib/socket.ts` — https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/socket.ts
19. home-assistant-js-websocket `lib/connection.ts` — https://raw.githubusercontent.com/home-assistant/home-assistant-js-websocket/master/lib/connection.ts
20. home-assistant/frontend `src/common/auth/token_storage.ts` — https://raw.githubusercontent.com/home-assistant/frontend/dev/src/common/auth/token_storage.ts
21. home-assistant/frontend `src/entrypoints/core.ts` — https://raw.githubusercontent.com/home-assistant/frontend/dev/src/entrypoints/core.ts
22. HA contributors docs, Custom panel — https://contributors.home-assistant.io/frontend/custom-ui/panel/
23. HA docs, HTTP integration — https://www.home-assistant.io/integrations/http/
24. HA docs, Authentication providers — https://www.home-assistant.io/docs/authentication/providers/
25. HA docs, Multi-factor authentication — https://www.home-assistant.io/docs/authentication/multi-factor-auth/
26. HA docs, Authentication — https://www.home-assistant.io/docs/authentication/
27. christiaangoossens/hass-oidc-auth repository — https://github.com/christiaangoossens/hass-oidc-auth
28. hass-oidc-auth README — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/README.md
29. hass-oidc-auth FAQ — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md
30. hass-oidc-auth configuration guide — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/configuration.md
31. hass-oidc-auth Authentik guide — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/provider-configurations/authentik.md
32. hass-oidc-auth releases (GitHub API + releases page) — https://api.github.com/repos/christiaangoossens/hass-oidc-auth/releases?per_page=30 ; https://github.com/christiaangoossens/hass-oidc-auth/releases
33. hass-oidc-auth security advisories — https://github.com/christiaangoossens/hass-oidc-auth/security/advisories
34. hass-oidc-auth `custom_components/auth_oidc/__init__.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/__init__.py
35. hass-oidc-auth `endpoints/injected_auth_page.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/injected_auth_page.py
36. hass-oidc-auth `endpoints/welcome.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/welcome.py
37. hass-oidc-auth `endpoints/finish.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/finish.py
38. hass-oidc-auth `endpoints/callback.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/callback.py
39. hass-oidc-auth `provider.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/provider.py
40. hass-oidc-auth `tools/oidc_client.py` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/tools/oidc_client.py
41. hass-oidc-auth `manifest.json` — https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/manifest.json
42. HACS default integration list — https://raw.githubusercontent.com/hacs/default/master/integration
43. Authentik integrations: Home Assistant — https://integrations.goauthentik.io/miscellaneous/home-assistant/
44. Authentik docs, OAuth2 provider — https://docs.goauthentik.io/add-secure-apps/providers/oauth2/
45. Authentik blueprint `blueprints/system/providers-oauth2.yaml` — https://raw.githubusercontent.com/goauthentik/authentik/main/blueprints/system/providers-oauth2.yaml
46. Authentik docs, Proxy provider — https://docs.goauthentik.io/add-secure-apps/providers/proxy/
47. goauthentik/authentik issue #9712 (X-Frame-Options: deny; seen via search-result snippet only, not opened — **secondary, Low-Medium**) — https://github.com/goauthentik/authentik/issues/9712
48. home-assistant/core security advisories index, pages 1–3 — https://github.com/home-assistant/core/security/advisories (and `?page=2`, `?page=3`)
49. GHSA-7jp2-p2fw-mgvf (Companion WebView JS bridge) — https://github.com/home-assistant/core/security/advisories/GHSA-7jp2-p2fw-mgvf
50. GHSA-cr83-q7r2-7f5q (fake WS server, CVE-2023-41896) — https://github.com/home-assistant/core/security/advisories/GHSA-cr83-q7r2-7f5q
51. GHSA-2j8f-h4mr-qr25 (Supervisor auth bypass, CVE-2023-27482) — https://github.com/home-assistant/core/security/advisories/GHSA-2j8f-h4mr-qr25
52. GHSA-wx3j-3v2j-rf45 (local_only webhooks via SniTun, CVE-2023-41894) — https://github.com/home-assistant/core/security/advisories/GHSA-wx3j-3v2j-rf45
53. NVD / secondary listings for CVE-2023-41893/41895/41897 (search results; NVD pages did not render) — https://nvd.nist.gov/vuln/detail/CVE-2023-41893
54. home-assistant-js-websocket security advisories (none published) — https://github.com/home-assistant/home-assistant-js-websocket/security/advisories
55. HA contributors docs, mobile app: sending data — https://contributors.home-assistant.io/companion/mobile-app-api/sending-data/
56. GitHub Docs, Validating webhook deliveries — https://docs.github.com/en/webhooks/using-webhooks/validating-webhook-deliveries
57. Stripe Docs, Webhooks (signature verification, replay, secret rolling) — https://docs.stripe.com/webhooks
58. RFC 2104, HMAC — https://www.rfc-editor.org/rfc/rfc2104
59. Android `WebSettings` — https://developer.android.com/reference/android/webkit/WebSettings
60. Android `CookieManager` — https://developer.android.com/reference/android/webkit/CookieManager
61. AndroidX `WebViewCompat` (`addWebMessageListener`, `allowedOriginRules`) — https://developer.android.com/reference/androidx/webkit/WebViewCompat
62. MDN, Web app manifests (`crossorigin="use-credentials"`) — https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps/Manifest
63. Google Developers Blog, OAuth in embedded webviews (2021) — https://developers.googleblog.com/2021/06/upcoming-security-changes-to-googles-oauth-2.0-authorization-endpoint.html
64. N. Colomer blog, Companion app with SSO-protected instance (**secondary**) — https://ncolomer.github.io/home-automation/security/home-assistant/2025/01/07/home-assistant-sso-companion-app.html
65. HA community forum, mTLS guide noting `/api/webhook/` exclusion (**secondary**, via search snippet) — https://community.home-assistant.io/t/guide-secure-remote-mtls-and-local-ha-access/1003197
