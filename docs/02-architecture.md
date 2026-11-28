# 02 – Architecture

**Summary.** This document shows how Heatwise fits together: the system context (people, phones, Authentik, Home Assistant, the Tado bridge and devices), the internal components of the `heatwise` integration, the end-to-end data flows as sequence diagrams, the deployment view and the trust boundaries. It owns the **component model** and the **end-to-end flows** only. Behaviour inside each step is defined by its owning document, and this document links there instead of repeating it: control logic in [09](09-control-logic.md), commands, Store and entities in [04](04-ha-integration.md), UI and service worker in [05](05-web-ui.md), payloads and the Android side in [06](06-android-app.md), HMAC and exposure in [07](07-auth-and-networking.md), Tado/HomeKit behaviour in [08](08-hardware-tado-homekit.md), failure modes in [10](10-resilience-and-backup.md) and versioning in [11](11-updates-and-versioning.md). Terms follow the [glossary](00-overview.md#glossary).

**Related documents**

- [00 – Overview](00-overview.md) – vision, goals, roles, glossary
- [04 – HA integration](04-ha-integration.md) – packaging, Store schema, WebSocket commands, entities, webhook and version endpoints
- [05 – Web UI](05-web-ui.md) – screens, UI states, service worker, authentication in the UI
- [06 – Android app](06-android-app.md) – wrapper, geofencing, payloads, pairing, event queue
- [07 – Auth and networking](07-auth-and-networking.md) – public exposure, Authentik, HMAC signing, threat model
- [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md) – HomeKit Controller, exposed capabilities, limitations
- [09 – Control logic](09-control-logic.md) – effective target, overrides, external changes, lease, presence, window, preheat, reconciliation, write rules
- [10 – Resilience and backup](10-resilience-and-backup.md) – failure modes
- [11 – Updates and versioning](11-updates-and-versioning.md) – releases, migrations, compatibility handshake
- ADRs: [ADR-001](adr/ADR-001-hacs-custom-integration.md), [ADR-003](adr/ADR-003-config-flow-and-single-store.md), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md), [ADR-009](adr/ADR-009-qr-pairing-webhook-hmac.md), [ADR-011](adr/ADR-011-tado-via-homekit-controller.md), [ADR-012](adr/ADR-012-lease-pattern.md), [ADR-013](adr/ADR-013-external-change-detection.md), [ADR-016](adr/ADR-016-versioning-and-migrations.md), [ADR-017](adr/ADR-017-reconcile-before-write.md), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md)

---

## Architectural principles

1. **One process, one integration.** All Heatwise logic runs inside HA core as the `heatwise` custom integration ([ADR-001](adr/ADR-001-hacs-custom-integration.md), [ADR-002](adr/ADR-002-no-custom-component-dependencies.md)). There is no separate server, database or add-on.
2. **One source of truth.** All persistent state lives in one Store file, `.storage/heatwise` ([ADR-003](adr/ADR-003-config-flow-and-single-store.md), [04 – Store schema](04-ha-integration.md#store-schema)). In-memory state is rebuilt from it at startup.
3. **One choke point for device writes.** Every write to a zone goes through the **writer** component. No other component calls `climate` services.
4. **Hardware behind standard entities.** The integration reads and writes only standard HA `climate` entities and optional sensors. HomeKit Controller is an ordinary HA integration it talks to through the HA state machine and service calls ([ADR-011](adr/ADR-011-tado-via-homekit-controller.md)).
5. **Push, not poll, towards clients.** The web UI subscribes over HA's WebSocket API and receives state pushes. The Android app pushes transition events to a webhook; it never polls for control.
6. **Compare before write.** After startup or a zone reconnect, nothing is written until reconciliation has compared actual and expected state ([ADR-017](adr/ADR-017-reconcile-before-write.md)).

## System context

```mermaid
flowchart LR
    user(["Household member / admin"])
    browser["Browser or installed PWA<br/>web UI at /heatwise/"]
    subgraph phone["Android phone"]
        apk["Android app<br/>WebView wrapper + native extras"]
    end
    proxy["Reverse proxy<br/>TLS termination (optional)"]
    authentik["Authentik<br/>OIDC provider"]
    subgraph hahost["Home Assistant host"]
        core["HA core<br/>http, auth, websocket_api, webhook, frontend"]
        oidc["auth_oidc<br/>community integration"]
        integ["heatwise integration<br/>(this project)"]
        hkc["HomeKit Controller"]
        rec["Recorder"]
    end
    bridge["Tado Internet Bridge"]
    valves["Tado V3+ devices<br/>radiator thermostats"]
    receiver["Tado receiver / wired thermostat"]
    boiler["Boiler"]
    tadocloud["Tado cloud<br/>(optional schedule mirror only)"]
    github["GitHub Releases"]

    user --> browser
    user --> apk
    browser -- "HTTPS: UI, OAuth, WebSocket" --> proxy
    apk -- "HTTPS: UI in WebView, signed webhooks, version check" --> proxy
    proxy --> core
    browser -. "login redirect" .-> authentik
    apk -. "login redirect (Auth Tab)" .-> authentik
    oidc -- "discovery, JWKS" --> authentik
    core --- oidc
    core --- integ
    integ -- "climate services, state events" --> hkc
    integ -- "history, statistics" --> rec
    hkc -- "HAP over LAN" --> bridge
    bridge -- "Tado radio" --> valves
    valves -- "heat demand (via Tado)" --> receiver
    receiver --> boiler
    bridge -- "Tado's own cloud link" --> tadocloud
    integ -. "opt-in REST, after schedule edits" .-> tadocloud
    core -. "Marketplace update checks" .-> github
    apk -. "Obtainium update checks" .-> github
```

Notes on the context:

- **HomeKit Controller** pairs with the Tado Internet Bridge and exposes one `climate` entity per Tado device (a [zone](00-overview.md#glossary)), not per Tado room. Verified ([HA issue #160136 diagnostics](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). Capabilities and setup: [08 – Exposed capabilities](08-hardware-tado-homekit.md#exposed-capabilities).
- **Boiler control stays with Tado.** HomeKit exposes thermostat services only, with no boiler or receiver service. Verified ([HA issue #37093](https://github.com/home-assistant/core/issues/37093), accessed 2026-11-21). The bridge must stay powered for receiver-based boiler control. Verified ([Tado: internet connection lost](https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado), accessed 2026-11-21).
- **Tado cloud** is used by Heatwise only for the opt-in [schedule mirror](adr/ADR-015-optional-tado-cloud-schedule-mirror.md). The bridge keeps its own cloud link for Tado's features and fallback schedule; that link is not under Heatwise's control.
- **Authentik** is involved only during login; afterwards clients use normal HA tokens ([07 – Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc)).
- **The web UI has two hosts**: the browser or installed PWA, and the Android app's WebView. HA's sidebar panel is **link-only**: an "Open Heatwise" button that opens `/heatwise/` in a new browser tab, so it adds no host and needs no edge of its own above. The app is never embedded in HA's frontend ([04 – Sidebar panel](04-ha-integration.md#sidebar-panel), [ADR-006](adr/ADR-006-bundled-pwa-and-panel.md)).

> **Decided ([OQ-005](open-questions.md#oq-005), 2026-11-22):** link-only sidebar panel; the embedded mode (`panel_custom` mounting the app, or a built-in iframe panel) is dropped.

## Components

### Component diagram

```mermaid
flowchart TB
    subgraph entry["Entry points (registered with HA)"]
        cf["Config flow"]
        ws["WebSocket API<br/>heatwise/* commands + subscribe"]
        wh["Webhook handler<br/>+ HMAC verifier"]
        vv["Version view<br/>GET /api/heatwise/version"]
        static["Static UI and panel server<br/>/heatwise/ + link-only sidebar panel"]
    end

    subgraph state["Persistent state"]
        store["Store manager<br/>.storage/heatwise"]
        rooms["Room registry"]
        pairing["Device pairing manager"]
    end

    subgraph engines["Decision engines"]
        sched["Schedule engine"]
        ovr["Override manager"]
        pres["Presence manager"]
        win["Window manager"]
        pre["Preheat and learning"]
        eff["Effective-target engine"]
    end

    subgraph device["Device interface"]
        recon["Reconciler"]
        ecd["External-change detector"]
        lease["Lease manager"]
        writer["Writer<br/>(single choke point)"]
    end

    subgraph haface["HA-facing outputs"]
        ents["Entity platforms"]
        ndd["New-device detector"]
        rep["Repairs"]
        mirror["Cloud schedule mirror<br/>(optional)"]
    end

    hkc[("HomeKit Controller<br/>climate entities")]
    sm[("HA state machine<br/>and registries")]

    cf --> store
    ws --> rooms
    ws --> sched
    ws --> ovr
    ws --> pairing
    eff -. "state pushes" .-> ws
    wh --> pres
    wh -. "native actions (boost, resume, global mode)" .-> ovr
    pairing --> wh

    store <--> rooms
    store <--> sched
    store <--> ovr
    store <--> pairing
    store <--> pre

    sched --> eff
    ovr --> eff
    pres --> eff
    win --> eff
    pre --> eff
    eff --> writer
    lease --> writer
    recon --> writer
    recon --> ovr
    writer -- "climate services, own Context" --> hkc
    writer -- "commanded value registry" --> ecd
    sm -- "state_changed" --> ecd
    sm -- "state_changed" --> win
    sm -- "state_changed" --> recon
    ecd --> ovr
    ecd --> lease
    writer --> lease

    rooms -- "dispatcher signals" --> ents
    pres --> ents
    eff --> ents
    sm -- "registry events" --> ndd
    ndd --> rep
    ndd -. "prompt" .-> ws
    sched -. "after edits" .-> mirror
    sm -- "recorder history (bootstrap)" --> pre
```

Dotted edges are optional or event-only paths. The engines communicate through in-process calls and HA dispatcher signals; nothing here is a separate service.

### Component responsibilities

| Component | One-line responsibility | Owning section |
|---|---|---|
| Config flow | Creates the single config entry and optionally imports suggested rooms from HA areas. | [04 – Config flow](04-ha-integration.md#config-flow) |
| Store manager | Loads, migrates and saves the one Store file; debounced saves for edits, immediate saves for pairing and revocation. | [04 – Store schema](04-ha-integration.md#store-schema), [04 – Migrations](04-ha-integration.md#migrations) |
| Room registry | Holds rooms (UUID, zones, sensors, settings, archived state) and announces runtime changes without reload. | [04 – Runtime room changes](04-ha-integration.md#runtime-room-changes) |
| Device pairing manager | Creates paired devices (`pending`, with a short-lived pairing key for the QR), issues the long-term key on a valid `pair_confirm` (`confirming`), activates them on the first request signed with that key (`active`), re-pairs them (new webhook ID and keys, same device ID) and revokes them (30-day tombstone or "revoke and forget"); holds each device's owner (`owner_user_id`), webhook ID and HMAC keys. | [07 – Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle), [06 – Pairing](06-android-app.md#pairing) |
| Schedule engine | Computes each room's scheduled target and plans the next block transition in local time. | [09 – Schedule model](09-control-logic.md#schedule-model) |
| Override manager | Creates, ends and persists overrides according to the room's override policy; implements Resume schedule and boost. | [09 – Override semantics](09-control-logic.md#override-semantics), [09 – Override policies](09-control-logic.md#override-policies) |
| Presence manager | Applies transition events (with staleness check), maintains per-phone and house presence, drives Away. | [09 – Presence and away](09-control-logic.md#presence-and-away) |
| Window manager | Watches window contact sensors and requests Off/restore for rooms. | [09 – Window handling](09-control-logic.md#window-handling) |
| Preheat and learning | Learns per-room heating rates incrementally and requests early starts. | [09 – Preheat](09-control-logic.md#preheat) |
| Effective-target engine | Combines global mode, window, override, away, preheat and schedule into one effective target per room. | [09 – Effective target computation](09-control-logic.md#effective-target-computation) |
| Reconciler | At startup and on zone reconnect, compares actual and expected state before any write. | [09 – Reconciliation](09-control-logic.md#reconciliation) |
| External-change detector | Separates echoes from external changes (context, echo window, debounce, plausibility filter) and classifies Tado-originated changes. | [09 – External-change detection](09-control-logic.md#external-change-detection) |
| Lease manager | Tracks per-zone lease age and requests renewals about every 90 minutes. | [09 – Lease pattern](09-control-logic.md#lease-pattern) |
| Writer | The **only** component that calls `climate` services: per-zone serialisation, own Context, commanded-value registry, heat-before-setpoint, timeout, verification. | [09 – Write rules](09-control-logic.md#write-rules) |
| WebSocket API | Registers `heatwise/*` commands (admin-gated where structural) and the state subscription. | [04 – WebSocket commands](04-ha-integration.md#websocket-commands) |
| Webhook handler + HMAC verifier | Receives per-device webhooks, verifies signatures, rate-limits, checks the negotiated API version, dispatches by message type and returns signed responses. | [04 – Webhook endpoint](04-ha-integration.md#webhook-endpoint), [07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing), [06 – Geofence event payload](06-android-app.md#geofence-event-payload) |
| Version view | Serves the unauthenticated version document used by the compatibility handshake. | [04 – API version endpoint](04-ha-integration.md#api-version-endpoint), [11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake) |
| Static UI and panel server | Serves the bundled web UI at `/heatwise/` and registers the link-only sidebar panel (an "Open Heatwise" button that opens `/heatwise/` in a new tab; it embeds nothing and uses no HA connection). | [04 – Static UI serving and panel](04-ha-integration.md#static-ui-serving-and-panel), [05 – Service worker](05-web-ui.md#service-worker) |
| Entity platforms | Exposes optional power-user entities (room climate, away switch, mode select, presence trackers, statistics sensors); never required. | [04 – Entities](04-ha-integration.md#entities), [ADR-019](adr/ADR-019-entities-optional-power-user-surface.md) |
| New-device detector | Watches entity and device registry events for new climate entities (in an area or with none) and prompts in the app. | [04 – New-device detection](04-ha-integration.md#new-device-detection) |
| Repairs | Raises and clears HA Repairs issues (new device, unavailable zones, lease and write failures, Store migration and version problems, outdated or deprecated paired apps, re-authentication for the mirror). | [04 – Repairs](04-ha-integration.md#repairs) |
| Cloud schedule mirror (optional) | Pushes the fallback schedule to the Tado cloud after edits, within the rate limit. | [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md), [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings) |

### Platform facts the component model relies on

| Fact | Consequence for the design | Status |
|---|---|---|
| WebSocket commands are registered process-wide and cannot be unregistered. | Commands, views and static paths are registered once in `async_setup`; handlers must cope with "no loaded entry". | Verified ([core `websocket_api/__init__.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/websocket_api/__init__.py), accessed 2026-11-21) |
| Static paths are served without authentication. | The UI bundle and version document must contain no secrets; all data flows over authenticated WebSocket or signed webhooks. | Verified ([core `http/auth.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/http/auth.py), accessed 2026-11-21) |
| A HomeKit Controller `climate.set_temperature` call updates HA state optimistically inside the call, so the new state carries the caller's context. | The writer's own Context identifies echoes; see flow (c). | Verified ([core `homekit_controller/climate.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/climate.py), [aiohomekit `pairing.py`](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21) |
| An entity keeps a service call's context for 5 s; device-originated updates inside that window inherit it. | Context alone cannot classify changes; the detector also compares values and uses the echo window. | Verified ([core `helpers/entity.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/entity.py), accessed 2026-11-21) |
| HomeKit Controller receives HAP events and polls every 60 s as a backstop. | External changes arrive as pushes; the 60 s poll bounds the worst case when an event is missed. | Verified ([aiohomekit `pairing.py`](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py), accessed 2026-11-21) |
| `EVENT_HOMEASSISTANT_STARTED` does not guarantee that slow integrations (such as HomeKit Controller) have finished setting up. | Reconciliation waits per zone for availability, not just for HA start. | Verified, inference from code ([core `bootstrap.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/bootstrap.py), accessed 2026-11-21) |

## Data flows

Each flow below is a summary. The linked sections define the rules; if a diagram and an owning section disagree, the owning section wins.

### (a) Web UI and integration

The web UI authenticates with HA's own OAuth flow (via `auth_oidc` and Authentik), opens HA's WebSocket, subscribes to `heatwise` state and sends commands. HA accepts a `redirect_uri` on the same host as the `client_id` without fetching anything. Verified ([core `auth/indieauth.py`](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/auth/indieauth.py), accessed 2026-11-21). `auth_oidc` replaces the `/auth/authorize` page and sends non-mobile clients through the identity provider. Verified ([hass-oidc-auth `injected_auth_page.py`](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/endpoints/injected_auth_page.py), accessed 2026-11-21). Client rules: [05 – Authentication in the UI](05-web-ui.md#authentication-in-the-ui). Command catalogue: [04 – WebSocket commands](04-ha-integration.md#websocket-commands).

```mermaid
sequenceDiagram
    autonumber
    actor U as User
    participant UI as Web UI (browser, PWA or WebView)
    participant HA as HA http and auth
    participant OIDC as auth_oidc
    participant AK as Authentik
    participant INT as heatwise integration

    U->>UI: Open /heatwise/
    UI->>HA: GET /api/heatwise/version (handshake, see flow g)
    HA-->>UI: integration_version, api_version, min_client_api_version
    alt No stored tokens
        UI->>HA: Redirect to /auth/authorize (client_id origin/heatwise/, PKCE)
        HA->>OIDC: Patched authorize page
        OIDC->>AK: Redirect to Authentik login
        AK-->>OIDC: Callback with OIDC code
        OIDC->>HA: Finish, back to /auth/authorize
        HA-->>UI: Redirect to redirect_uri with HA auth code
        UI->>HA: POST /auth/token (code, verifier)
        HA-->>UI: Access token (30 min) and refresh token
        UI->>UI: Save tokens under the app's own storage key
    end
    UI->>HA: Open /api/websocket, auth with access token
    HA-->>UI: auth_ok
    UI->>INT: heatwise/subscribe (ui_version = UI build version)
    alt ui_version differs from the running integration_version
        INT-->>UI: Error ui_version_mismatch (UI follows doc 11 skew rules)
    else Versions match
        INT-->>UI: Result and initial snapshot (rooms, targets, modes)
    end
    U->>UI: Turn room dial
    UI->>INT: heatwise/rooms/override/set (room, target)
    INT->>INT: Permission check, override manager, effective target
    INT->>INT: Writer writes zones (flow c)
    INT-->>UI: Command result
    INT-->>UI: Subscription event with updated room state
    Note over UI,HA: Token refresh and reconnect are handled by home-assistant-js-websocket.<br/>Invalid auth means log in again. Lost connection means read-only "unreachable" banner.
```

Access tokens last 30 minutes and are refreshed by the client library. Verified ([core `auth/const.py`](https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/const.py), accessed 2026-11-21). The UI never reads or writes HA's own `hassTokens`. Structural commands are refused for non-admins ([00 – Users and roles](00-overview.md#users-and-roles)).

**Inside the Android app** the login above does not run in the WebView ([OQ-038](open-questions.md#oq-038)). Native code opens HA's `/auth/authorize` in an **Auth Tab** (Custom Tab fallback), so `auth_oidc`, Authentik and passkeys run in the real browser. It receives the authorization code on a redirect, exchanges it at `/auth/token` and keeps the **refresh token in native code** (Keystore-encrypted). The WebView UI gets only access tokens, through the origin-restricted, top-frame-only bridge (an "external auth" callback used with home-assistant-js-websocket); the refresh token never enters the WebView. Sign-out and unpair revoke it. Which `client_id`/`redirect_uri` the app uses, and whether HA's IndieAuth checks accept it, is Unverified and settled by a prototype test ([06 – Wrapper architecture](06-android-app.md#wrapper-architecture)).

### (b) Phone to webhook: geofence transition

A ring transition is persisted on the phone, delivered by WorkManager with retries, verified by the integration, checked for staleness and only then applied to presence. Payload: [06 – Geofence event payload](06-android-app.md#geofence-event-payload). Queueing: [06 – Event queue](06-android-app.md#event-queue). Signature: [07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing). Staleness and presence rules: [09 – Presence and away](09-control-logic.md#presence-and-away).

```mermaid
sequenceDiagram
    autonumber
    participant GF as Geofencing API
    participant APP as Android app (native)
    participant WM as WorkManager
    participant RP as Reverse proxy
    participant WH as Webhook handler
    participant VER as HMAC verifier
    participant PM as Presence manager
    participant ETE as Effective-target engine
    participant WR as Writer

    GF->>APP: Ring transition (exit confirmed after dwell delay)
    APP->>APP: Persist event with event timestamp
    APP->>WM: Enqueue unique expedited work
    loop Until delivered (backoff)
        WM->>RP: POST /api/webhook/(device webhook ID), signed at send time
        RP->>WH: Forward unchanged
    end
    WH->>VER: Rate limit, then verify signature over raw body, timestamp window, nonce
    alt Rate limit exceeded
        WH-->>WM: 429 + Retry-After (unsigned), retry later
    else Authentication fails
        VER-->>WH: Reject
        WH-->>WM: 401 (empty, identical for every cause)
    else Device revoked (tombstone)
        WH-->>WM: Signed 200, result rejected, paired false (status only)
    else Signature valid, device active
        WH->>WH: Parse body, check negotiated api_version (doc 11), dedupe, dispatch on type
        WH->>PM: Transition event (device, ring, enter or exit, event timestamp)
        alt Event older than staleness threshold
            PM->>PM: Record only, no action
        else Fresh event
            PM->>PM: Update phone presence, tracker entity, house presence
            PM->>ETE: House presence changed
            ETE->>WR: New effective targets for affected rooms
            WR->>WR: Write zones (flow c)
        end
        WH-->>WM: Signed 200 JSON, result accepted (also for stale events) or duplicate
    end
    Note over WM,WH: Any unsigned or empty 200 (unknown ID, HA starting, handler error) means "not delivered": keep and retry (doc 06)
```

Control actions from the Quick Settings tile, widget or a notification are **never** placed in this queue; they are sent once, immediately, and fail visibly ([06 – Native extras](06-android-app.md#native-extras)). HA answers unknown webhook IDs with an empty 200 and applies no authentication of its own to webhooks. Verified ([core `webhook/__init__.py`](https://github.com/home-assistant/core/blob/dev/homeassistant/components/webhook/__init__.py), accessed 2026-11-21). That is why a `status` message type exists and why HMAC is mandatory.

### (c) Integration to HomeKit Controller to Tado: setpoint write

All zone writes pass through the writer. Each write uses a Context the integration created, is recorded in the commanded-value registry shared with the external-change detector, and starts or renews the Tado [lease](00-overview.md#glossary). Tado treats every HomeKit change as Manual Control. Verified ([Tado: HomeKit](https://support.tado.com/en/articles/3387320-how-does-tado-work-with-apple-homekit), accessed 2026-11-21). A setpoint written to a Tado device that is Off is reverted to Off, so heating requires `hvac_mode: heat` before the setpoint. Verified as reported behaviour with a quoted Tado support reply, secondary evidence ([HA issue #160136](https://github.com/home-assistant/core/issues/160136), accessed 2026-11-21). Rules: [09 – Write rules](09-control-logic.md#write-rules), [09 – Lease pattern](09-control-logic.md#lease-pattern).

```mermaid
sequenceDiagram
    autonumber
    participant ETE as Effective-target engine
    participant WR as Writer
    participant ECD as External-change detector
    participant LM as Lease manager
    participant HKC as HomeKit Controller
    participant SM as HA state machine
    participant BR as Tado bridge
    participant V as Tado device

    ETE->>WR: Set zone target (zone, target, reason)
    WR->>WR: Serialise per zone, create own Context
    WR->>ECD: Register commanded value, time, context id
    opt Target is not Off and heat must be asserted
        WR->>HKC: climate.set_hvac_mode heat (blocking, timeout)
        HKC->>BR: HAP write target heating state
        BR-->>HKC: OK
        HKC->>SM: Optimistic state with own Context
    end
    WR->>HKC: climate.set_temperature (blocking, timeout)
    HKC->>BR: HAP write target temperature
    BR-->>HKC: OK
    HKC->>SM: Optimistic state with own Context
    SM->>ECD: state_changed (own context, commanded value)
    ECD->>ECD: Classify as echo, no override
    BR->>V: Tado radio, device applies setpoint
    Note over BR,V: Tado starts its manual-control timer (the lease)
    WR->>LM: Lease started for zone
    WR->>SM: After about 10 to 15 s, read back mode and target
    alt Reverted to Off or different value
        WR->>WR: Retry once, then report problem (doc 09, doc 10)
    end
    loop About every 90 min while HA runs
        LM->>WR: Renew lease (re-send current effective target)
    end
```

Whether re-sending an **identical** setpoint restarts Tado's timer is Unverified (no source found; see [08 – Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)). A later HAP event carrying the same value produces no new HA state, so renewal cannot be confirmed through HA. Verified ([aiohomekit `characteristic.py`](https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/model/characteristics/characteristic.py), accessed 2026-11-21).

### (d) External change from a valve dial

A dial turn reaches HA as HAP events. The detector filters implausible values, discards echoes, debounces intermediate values (~10 s) and only then classifies the final value. A person's dial change is never reverted: it becomes an override whose end follows the room's override policy, which is also the default end for changes made in the app or through the room entity ([DC-3](design-constraints.md#dc-3), amended ([OQ-025](open-questions.md#oq-025), [OQ-026](open-questions.md#oq-026))). Rules: [09 – External-change detection](09-control-logic.md#external-change-detection), [09 – Override policies](09-control-logic.md#override-policies).

```mermaid
sequenceDiagram
    autonumber
    actor P as Person at radiator
    participant V as Tado device
    participant BR as Tado bridge
    participant HKC as HomeKit Controller
    participant SM as HA state machine
    participant ECD as External-change detector
    participant OM as Override manager
    participant ETE as Effective-target engine
    participant WR as Writer
    participant UI as Web UI and Android app

    P->>V: Turn dial (19.5, 20, 20.5)
    V->>BR: Tado radio
    BR->>HKC: HAP events (or 60 s poll)
    HKC->>SM: State updates (fresh user-less context, or ours within 5 s of our call)
    SM->>ECD: state_changed
    ECD->>ECD: Drop implausible values and updates inside the settle window
    ECD->>ECD: Own context and value equals commanded value means echo, ignore
    ECD->>ECD: Restart debounce timer (about 10 s)
    Note over ECD: No further update for about 10 s
    alt Reliably attributed to Tado (P15: value equals the recorded fallback target and Tado timing holds)
        ECD->>WR: Re-assert effective target (doc 09)
    else External change (including any uncertain attribution)
        ECD->>OM: External override (room, value, source device)
        OM->>OM: Apply room override policy and persist
        OM->>ETE: Recompute room
        ETE->>WR: Align other zones of the room only (write rules)
        OM-->>UI: Push "Manual - set on device" with Resume
    end
```

Android notifications for this event ("Living room set to 24° on the device" with Resume) depend on the notification delivery mechanism defined in [06 – Native extras](06-android-app.md#native-extras).

### (e) Startup reconciliation

On startup the integration loads and migrates its data, rebuilds state, and keeps the writer locked for each zone until that zone is available, has passed the settle window and has been compared with the expected state. Rules: [09 – Reconciliation](09-control-logic.md#reconciliation), [ADR-017](adr/ADR-017-reconcile-before-write.md). Migration mechanics: [04 – Migrations](04-ha-integration.md#migrations).

```mermaid
sequenceDiagram
    autonumber
    participant HA as HA core
    participant INT as Integration setup
    participant ST as Store manager
    participant REC as Reconciler
    participant SM as HA state machine
    participant OM as Override manager
    participant WR as Writer
    participant LM as Lease manager

    HA->>INT: async_setup (register commands, views, static paths once)
    HA->>HA: Migrate config entry if its version differs
    HA->>INT: async_setup_entry
    INT->>ST: Load Store (migrate if its version differs)
    alt Store missing after corruption
        ST-->>INT: No data
        INT->>INT: Do not re-seed silently, raise Repairs and app banner (doc 10)
    else Data loaded
        ST-->>INT: Rooms, schedules, overrides, devices, settings
    end
    INT->>INT: Rebuild state, create entities, panel, webhooks, timers
    Note over INT,WR: Writer is locked for every zone. No writes yet.
    HA->>INT: HA started (async_at_started)
    loop For each zone
        INT->>SM: Wait until state is not unavailable or unknown (with timeout)
        INT->>INT: Wait for settle window after availability
        REC->>REC: Compute expected effective target (including restored overrides)
        REC->>SM: Read actual mode and target
        alt Actual matches expected
            REC->>WR: Unlock zone
            REC->>LM: Schedule lease renewal (doc 09)
        else Actual differs
            REC->>OM: Reconciled override until next block (replaces a restored override whose target differs), no write
            REC->>WR: Unlock zone without writing
        else Timeout, still unavailable
            REC->>REC: Not dirty: flag reconcile_pending, keep zone locked
            REC->>REC: When available and settled, run this same startup comparison
        end
    end
    Note over REC,SM: At runtime every unavailable to available transition compares before writing, including zones marked dirty (doc 09 Reconnect). No zone is ever written without a comparison.
```

### (f) Pairing a phone by QR code

Pairing starts in an authenticated web UI session (admin-only, [04 – Permissions](04-ha-integration.md#permissions)); the admin chooses which HA user the phone belongs to (`owner_user_id`, default the pairing admin). The QR carries only a short-lived **pairing key** and its `pairing_kid`; the long-term HMAC key is delivered in the signed `pair_confirm` response (rotate-on-confirm, part of `api_version` 1, [OQ-043](open-questions.md#oq-043)), so a photographed QR is useless once the phone is active. The QR code carries everything the app needs; no token is typed. Client side: [06 – Pairing](06-android-app.md#pairing). Secret handling and revocation: [07 – Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle). Webhook registration: [04 – Webhook endpoint](04-ha-integration.md#webhook-endpoint).

```mermaid
sequenceDiagram
    autonumber
    actor A as User
    participant UI as Web UI
    participant INT as Integration (pairing manager)
    participant ST as Store manager
    participant HW as HA webhook component
    participant APP as Android app
    participant KS as Android Keystore

    A->>UI: Settings, pair this phone
    UI->>INT: Pairing command over WebSocket (permission per doc 04)
    INT->>INT: New device UUID (state pending), webhook ID, pairing key K_p and pairing_kid, expiry now + 10 min
    INT->>ST: Save immediately
    INT->>HW: Register device webhook (POST only, not local-only)
    INT-->>UI: QR payload (base URL, webhook ID, K_p, pairing_kid, format version)
    UI->>A: Show QR code until confirmed or expired
    A->>APP: Scan QR code
    APP->>INT: GET /api/heatwise/version (handshake, doc 11)
    APP->>HW: POST pair_confirm signed with K_p
    HW->>INT: Handler, verify HMAC with K_p
    INT->>INT: State pending to confirming, generate long-term key K and kid, store device_label
    INT->>ST: Save immediately
    INT-->>APP: 200 signed with K_p (bound to request nonce): accepted, paired true, key K, kid, ring configuration
    INT-->>UI: Push device confirming with device_label
    APP->>KS: Store K as non-exportable key, discard K_p
    APP->>HW: POST status signed with K
    HW->>INT: Handler, verify HMAC with K
    INT->>INT: State confirming to active, delete K_p and pairing_kid, owner = owner_user_id (chosen at pairing)
    INT->>INT: Create presence tracker entity
    INT->>ST: Save immediately
    INT-->>APP: Signed (K) 200, result accepted, paired true
    INT-->>UI: Push device active with device_label
    UI->>A: "Is this the phone you just scanned?" (doc 07 PS-5)
    APP->>APP: Register geofences (doc 06)
    Note over INT,APP: Retry of pair_confirm with the same message_id gets the same response (same K). A different message_id while confirming is rejected (pairing_already_confirmed) and needs a re-pair. Confirming expires with the pairing (10 min) (doc 07)
    Note over INT,HW: Revoke: the key stops authorising at once; the webhook stays a 30-day tombstone that answers status with a signed paired false, then is unregistered and the key deleted ("revoke and forget" skips the tombstone) (doc 07)
```

### (g) Update through HACS (the HA Marketplace from 2026.11)

A release replaces the integration code and the bundled UI together. HA must restart to load the new code; clients then detect the new version and update themselves. The Marketplace raises a Repairs issue with a restart button after updating a loaded integration. Verified ([Marketplace guide: custom integrations](https://contributors.home-assistant.io/marketplace/guides/integrations/), accessed 2026-11-21). Version detection and release cadence: Verified ([Marketplace guide: releases](https://contributors.home-assistant.io/marketplace/guides/releases/), accessed 2026-11-21). Rules: [11 – Release process](11-updates-and-versioning.md#release-process), [11 – UI cache updates](11-updates-and-versioning.md#ui-cache-updates), [11 – API compatibility handshake](11-updates-and-versioning.md#api-compatibility-handshake).

```mermaid
sequenceDiagram
    autonumber
    participant CI as Maintainer and CI
    participant GH as GitHub
    participant MP as HACS / Marketplace
    actor AD as Admin
    participant HA as HA core
    participant INT as heatwise integration
    participant UI as Web UI and service worker
    participant APP as Android app

    CI->>GH: Publish release X.Y.Z (tag equals manifest version, ZIP with built UI attached)
    MP->>GH: Periodic release check
    MP->>HA: Update entity offers X.Y.Z with release notes
    AD->>MP: Install update
    MP->>HA: Replace custom_components/heatwise (code and UI)
    MP->>HA: Repairs issue, restart required
    Note over HA,UI: Restart pending: new UI files on disk, old code still running (doc 11)
    AD->>HA: Restart
    HA->>INT: Setup with config entry and Store migrations, then reconciliation (flow e)
    UI->>UI: WebSocket lost, read-only banner, reconnect
    UI->>INT: GET /api/heatwise/version
    INT-->>UI: integration_version X.Y.Z differs from UI build version
    UI->>UI: Update service worker, new cache named for X.Y.Z, delete old caches
    UI->>UI: Reload into the new UI
    APP->>INT: On next start or resume, GET /api/heatwise/version
    INT-->>APP: Versions
    APP->>APP: Compatible, or show "update the app" / "update the integration"
```

## Deployment view

### Where things run

| Element | Runs on | Notes |
|---|---|---|
| `heatwise` integration and bundled web UI files | HA host, inside HA core (`custom_components/heatwise/`) | Any HA installation type that supports custom integrations; not limited to HA OS ([ADR-001](adr/ADR-001-hacs-custom-integration.md)). Data in `.storage/heatwise`. |
| HomeKit Controller, Recorder, `auth_oidc` | HA host, inside HA core | `auth_oidc` is installed separately for login; the integration does not depend on it. |
| Web UI (runtime) | User's browser, installed PWA, or the Android app's WebView | Same origin as HA. Service worker scoped to `/heatwise/` ([05 – Service worker](05-web-ui.md#service-worker)). Never embedded in HA's frontend; the sidebar panel only opens it in a new tab. |
| Android app | Household phones | Native code holds the base URL, webhook ID and HMAC key (Keystore) and the HA refresh token from the Auth Tab login (Keystore-encrypted); the WebView gets only access tokens through the restricted bridge ([06 – Wrapper architecture](06-android-app.md#wrapper-architecture), [OQ-038](open-questions.md#oq-038)). Tiles, widget and notifications use only the signed webhook, never the HA token. |
| Reverse proxy (optional) | The deployment's edge (router, VPS or the HA host) | TLS termination and `X-Forwarded-For`; no forward-auth on the HA host ([07 – Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules)). |
| Authentik | A server of its own (separate from HA recommended) | Needed only for new logins. |
| Tado Internet Bridge | Home LAN, same network segment as HA | HomeKit discovery needs mDNS on the LAN. Verified ([HA docs: HomeKit Device](https://www.home-assistant.io/integrations/homekit_controller/), accessed 2026-11-21). Paired to HA only, removed from Apple Home ([08 – HomeKit Controller setup](08-hardware-tado-homekit.md#homekit-controller-setup)). |
| Tado devices, receiver, boiler | Home | Controlled by Tado; HA never switches the boiler. |
| Tado cloud | Internet | Used by Heatwise only for the opt-in schedule mirror. |
| GitHub | Internet | Integration releases (HACS/Marketplace) and APK releases (Obtainium). |

### What must be reachable

| From | To | What | Required for |
|---|---|---|---|
| Phones (mobile data, anywhere) | HA public base URL | `/api/webhook/<id>` (POST), `/api/heatwise/version` | Geofence delivery, pairing, handshake |
| Browsers, the Android WebView and the Android app's Auth Tab | HA public base URL | `/heatwise/*`, `/auth/*` (including `/auth/oidc/*`), `/api/websocket`, `/api/heatwise/version` | Web UI, login, control |
| Browsers and the Android app's Auth Tab | Authentik | Login flow pages | New logins only |
| HA | Authentik | OIDC discovery document and JWKS | Validating new logins |
| HA | Tado Internet Bridge (LAN) | HAP over IP, mDNS | All device control |
| HA | Tado cloud | REST API and `login.tado.com` | Only if the schedule mirror is enabled |
| HA | GitHub | Release metadata and downloads | Integration updates |
| Phones | GitHub | Release assets | APK updates through Obtainium |

Public exposure must not put interactive (cookie-based) authentication in front of the HA host, because token clients and webhooks cannot complete it; the supported setup and the full analysis are in [07 – Public exposure](07-auth-and-networking.md#public-exposure) and [07 – Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules).

[DC-6](design-constraints.md#dc-6) requires only that `/api/webhook/*` bypass any forward-auth. The deployment view above additionally needs `/auth/*`, `/api/websocket` and `/api/heatwise/version` to reach HA without interactive authentication, because Authentik forward-auth is cookie-based. Verified ([hass-oidc-auth FAQ](https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/docs/faq.md), [Authentik proxy provider](https://docs.goauthentik.io/add-secure-apps/providers/proxy/), accessed 2026-11-21). The conflict is resolved in [07 – Reverse proxy rules](07-auth-and-networking.md#reverse-proxy-rules).

> **Decided ([OQ-007](open-questions.md#oq-007), 2026-11-21):** no forward-auth on the HA host is the only supported setup; the full bypass list is documented as unsupported.

## Trust boundaries

Short summary; the threat model is owned by [07 – Threat model](07-auth-and-networking.md#threat-model).

| Boundary | Crossing | Protection |
|---|---|---|
| Internet to HA | Browsers, WebViews and phones reach HA over the public URL | TLS at the proxy or HA; HA authentication for UI and WebSocket; HMAC-signed per-device webhooks with replay protection ([07 – Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing)); IP-ban threshold. |
| Identity provider to HA | Authentik asserts identity to `auth_oidc` | OIDC with signed ID tokens; roles mapped at first login only; deprovisioning must happen in HA ([07 – Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc)). |
| Shared HA origin | `/heatwise/` shares an origin with the HA frontend and any custom card or panel | Same-origin script can read any app's stored tokens; the UI avoids injecting untrusted names as HTML and keeps dependencies minimal. Heatwise's own sidebar panel is a link-only element: it holds no token, does not use the HA frontend's connection and frames nothing. |
| Admin to household member | Structural vs control WebSocket commands | `require_admin` on structural commands ([04 – WebSocket commands](04-ha-integration.md#websocket-commands)). |
| Android native code to WebView | Native extras and the web UI in the same app | The HMAC key stays in the Keystore and is never passed to JavaScript. Native code now holds an HA refresh token (a deliberate change, [OQ-038](open-questions.md#oq-038)): it is Keystore-encrypted, never enters the WebView, and is revoked on sign-out and unpair. The WebView receives only short-lived access tokens through an origin-restricted, top-frame-only bridge ([06 – Wrapper architecture](06-android-app.md#wrapper-architecture), [07 – Threat model](07-auth-and-networking.md#threat-model)). |
| HA to Tado bridge | HAP over the LAN | HomeKit pairing (single controller); anything on the LAN that can reach the bridge cannot control it without the pairing keys. |
| Integration to Tado cloud (optional) | Schedule mirror | Rotating Tado refresh token stored in the Store and therefore in backups ([07 – Threat model](07-auth-and-networking.md#threat-model)). |
| Integration to other HA integrations | Service calls and state events in one process | Trusted; other automations' changes are treated as external changes, not as attacks. |
