# ADR-010: Public exposure with Authentik via `auth_oidc` and break-glass admin

- **Status:** Accepted (2026-11-21). Related resolved questions: [OQ-055](../open-questions.md#oq-055): Offboarding and role sync under `auth_oidc`; [OQ-056](../open-questions.md#oq-056): Login attempt threshold
- **Amended 2026-11-21:** no forward-auth on the HA host is the only supported setup ([OQ-007](../open-questions.md#oq-007)); keep `auth_oidc`, pinned and tested with each HA update ([OQ-033](../open-questions.md#oq-033)); the Android app logs in through the browser and keeps its refresh token in native code ([OQ-038](../open-questions.md#oq-038), see [ADR-007](ADR-007-android-webview-wrapper.md))
- **Design constraint:** [DC-6](../design-constraints.md#dc-6)
- **Related documents:** [07 – Public exposure](../07-auth-and-networking.md#public-exposure) · [07 – Authentik and auth_oidc](../07-auth-and-networking.md#authentik-and-auth_oidc) · [07 – Reverse proxy rules](../07-auth-and-networking.md#reverse-proxy-rules) · [07 – Break-glass access](../07-auth-and-networking.md#break-glass-access) · [07 – Threat model](../07-auth-and-networking.md#threat-model) · [10 – Failure modes](../10-resilience-and-backup.md#failure-modes) · [ADR-006](ADR-006-bundled-pwa-and-panel.md) · [ADR-009](ADR-009-qr-pairing-webhook-hmac.md)

## Context

Geofence events must reach HA from mobile data at any time ([ADR-008](ADR-008-two-ring-geofencing.md)). Phones are often off the VPN. The reference deployment already uses Authentik for single sign-on and uses it for HA logins, but heating must not stop working when Authentik is down. The app must stay agnostic to how HA is reached.

## Decision

- HA **will** be publicly reachable (over HTTPS through a reverse proxy). The Android app's background features (geofencing, tile, widget, notifications) **must** still need only a base URL and a webhook secret; its HA login is separate ([ADR-007](ADR-007-android-webview-wrapper.md)) ([ADR-009](ADR-009-qr-pairing-webhook-hmac.md)).
- Interactive login **is** provided by **Authentik via the community `auth_oidc` integration**; the only other login path is the break-glass account. Authentik is involved only at login, and HA's own access/refresh tokens keep working for the web UI and the Android app afterwards (the app now signs in through the browser, [DC-6](../design-constraints.md#dc-6) amended, [OQ-038](../open-questions.md#oq-038)).
- Webhooks **must** work without interactive login and are protected by per-device HMAC.
- The only supported setup has **no forward-auth on the HA host** ([OQ-007](../open-questions.md#oq-007)). If forward-auth is placed in front of HA anyway (unsupported), `/api/webhook/*` **must** bypass it ([DC-6](../design-constraints.md#dc-6)), together with the full bypass list in [07 – Reverse proxy rules](../07-auth-and-networking.md#reverse-proxy-rules).
- One local HA admin account **must** be kept as a **break-glass** login (HA's `homeassistant` provider) for when Authentik is unavailable. An Authentik outage should only block new logins.
- The installed `auth_oidc` version **must** be pinned to a release tested with the running HA version and re-tested after each HA update ([OQ-033](../open-questions.md#oq-033)).
- Heatwise itself **must not** depend on `auth_oidc` ([ADR-002](ADR-002-no-custom-component-dependencies.md)). It works with any HA auth provider.

## Alternatives considered

| Alternative | Why rejected |
|---|---|
| WireGuard-only access | Rejected as the primary path because phones are often off the VPN, which matters for geofence delivery ([DC-6](../design-constraints.md#dc-6)). It remains a valid way to reach HA, since the app is agnostic. |
| Authentik forward-auth (proxy outpost) in front of HA | Research: forward-auth uses the browser's Authentik cookie and breaks token clients (PWA and Android app `/auth/token` and `/api/websocket`, Companion apps, webhooks). The `auth_oidc` FAQ says to remove such a layer. Verified ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md), accessed 2026-11-21); ([source](https://docs.goauthentik.io/add-secure-apps/providers/proxy/), accessed 2026-11-21). |
| HA local accounts only (no SSO) | Works, but loses central identity and IdP-enforced MFA. Authentik was chosen instead. |
| Alternative OIDC integration (`cavefire/hass-openid`) | Research: exists and is documented by Authentik. Not evaluated, because [DC-6](../design-constraints.md#dc-6) fixes `auth_oidc`. Verified (existence) ([source](https://integrations.goauthentik.io/miscellaneous/home-assistant/), accessed 2026-11-21). |
| Nabu Casa remote UI | A paid relay that does not provide Authentik SSO by itself. Compatible with the app's agnostic design, but not the chosen setup. |

## Consequences

**Positive**
- `auth_oidc` patches `/auth/authorize` and then issues a **normal HA auth code** to the app's `redirect_uri`, so the PWA and the Android app (browser login) work as ordinary HA OAuth clients. Verified (source reading, not run end-to-end) ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/injected_auth_page.py), accessed 2026-11-21).
- Refresh never contacts Authentik, so an outage blocks only new OIDC logins. Verified ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/tools/oidc_client.py), accessed 2026-11-21). Break-glass is reachable via the welcome page's "other" link or `?skip_oidc_redirect=true`. Verified ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/configuration.md), accessed 2026-11-21).
- Webhooks are untouched by `auth_oidc`. Verified ([source](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/webhook/__init__.py), accessed 2026-11-21).

**Negative**
- `auth_oidc` does not support HA MFA, so MFA must be enforced in Authentik, and the break-glass account must have TOTP. Verified ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/provider.py), accessed 2026-11-21); ([source](https://www.home-assistant.io/docs/authentication/multi-factor-auth/), accessed 2026-11-21).
- Public exposure means patching HA promptly. Same-origin XSS advisories in the HA frontend affect the app's tokens too ([07 – Threat model](../07-auth-and-networking.md#threat-model)).

## Research flags

> **Decided ([OQ-007](../open-questions.md#oq-007), 2026-11-21):** "No forward-auth on the HA host" is the only supported setup; the proxy does TLS and `X-Forwarded-For` only. Bypassing only `/api/webhook/*` is not enough, because the PWA and Android app also use `/auth/token`, `/auth/authorize`, `/api/websocket` and `/api/heatwise/version` with bearer tokens or no credentials. Verified ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md), accessed 2026-11-21). The [DC-6](../design-constraints.md#dc-6) webhook-bypass rule plus the full bypass list stay in [07 – Reverse proxy rules](../07-auth-and-networking.md#reverse-proxy-rules) as an unsupported fallback.

> **Decided ([OQ-033](../open-questions.md#oq-033), 2026-11-21):** Keep `auth_oidc`, pin the version, and test login with each HA update; rely on break-glass plus existing tokens if it breaks. Basis: single maintainer, first stable release v1.0.1 (2026-04-20), latest v1.2.1 (2026-08-19), one advisory fixed in v1.2.0, and it modifies private HA internals (`hass.auth._providers`, the core `/auth/authorize` route). Verified ([source](https://github.com/christiaangoossens/hass-oidc-auth/releases), accessed 2026-11-21); ([source](https://github.com/christiaangoossens/hass-oidc-auth/security/advisories), accessed 2026-11-21); ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/__init__.py), accessed 2026-11-21).

> **Flag ([OQ-055](../open-questions.md#oq-055): Offboarding and role sync under `auth_oidc`):** Roles from the Authentik groups claim are applied **only when the HA user is first created**, and later group changes are not synced. There is no back-channel logout, so disabling a user in Authentik does not end their HA sessions, and normal refresh tokens slide forward 90 days on every use. Verified ([source](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/configuration.md), accessed 2026-11-21); ([source](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/__init__.py), accessed 2026-11-21). **Recommendation:** document an offboarding procedure: deactivate or delete the HA user, which revokes their refresh tokens, delete their long-lived tokens, and revoke their paired phones. Changing a role means editing it in HA.

> **Flag ([OQ-056](../open-questions.md#oq-056): Login attempt threshold):** `ip_ban_enabled` defaults to true, but `login_attempts_threshold` defaults to **-1**, so no bans ever trigger. Verified ([source](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/http/const.py), accessed 2026-11-21); ([source](https://www.home-assistant.io/integrations/http/), accessed 2026-11-21). **Recommendation:** set a threshold (e.g. 5–10), and only after `trusted_proxies` is correct, otherwise the proxy itself gets banned.
