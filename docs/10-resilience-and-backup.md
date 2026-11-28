# 10 – Resilience and backup

**Summary.** This document describes what happens to heating when parts of the system fail, and how to back up and restore Heatwise. It is the single owner of the **failure-modes table**, the backup and restore procedures, and the **JSON export format**. Heating must stay safe without HA: Tado valves keep their last setpoint, Tado falls back to its own schedule when the [lease](00-overview.md#glossary) lapses, the physical dial always works, and boiler control stays with Tado ([DC-8](design-constraints.md#dc-8), [DC-10](design-constraints.md#dc-10)). HA has no real clustering, so the operational recommendations focus on **prevention** (external uptime monitor, SSD, UPS, automatic restart) rather than recovery. How the integration behaves when a component comes back (reconciliation, lease renewal) is defined in [09](09-control-logic.md#reconciliation) and only linked here.

**Related documents**
- [00 – Overview](00-overview.md) (glossary)
- [02 – Architecture](02-architecture.md)
- [04 – HA integration](04-ha-integration.md): [Store schema](04-ha-integration.md#store-schema), [Entities](04-ha-integration.md#entities), [Repairs](04-ha-integration.md#repairs), [API version endpoint](04-ha-integration.md#api-version-endpoint), [WebSocket commands](04-ha-integration.md#websocket-commands), [New-device detection](04-ha-integration.md#new-device-detection)
- [05 – Web UI](05-web-ui.md): [UI states](05-web-ui.md#ui-states)
- [06 – Android app](06-android-app.md): [Event queue](06-android-app.md#event-queue), [Pairing](06-android-app.md#pairing), [Geofencing design](06-android-app.md#geofencing-design)
- [07 – Auth and networking](07-auth-and-networking.md): [Webhook HMAC signing](07-auth-and-networking.md#webhook-hmac-signing), [Pairing secret lifecycle](07-auth-and-networking.md#pairing-secret-lifecycle), [Break-glass access](07-auth-and-networking.md#break-glass-access), [Authentik and auth_oidc](07-auth-and-networking.md#authentik-and-auth_oidc)
- [08 – Hardware: Tado via HomeKit](08-hardware-tado-homekit.md): [HomeKit Controller setup](08-hardware-tado-homekit.md#homekit-controller-setup), [Tado app settings](08-hardware-tado-homekit.md#tado-app-settings), [Hardware validation tests](08-hardware-tado-homekit.md#hardware-validation-tests)
- [09 – Control logic](09-control-logic.md): [Reconciliation](09-control-logic.md#reconciliation), [Lease pattern](09-control-logic.md#lease-pattern), [Presence and away](09-control-logic.md#presence-and-away), [External-change detection](09-control-logic.md#external-change-detection), [Preheat](09-control-logic.md#preheat), [Schedule model](09-control-logic.md#schedule-model), [Write rules](09-control-logic.md#write-rules)
- [11 – Updates and versioning](11-updates-and-versioning.md): [Migration policy](11-updates-and-versioning.md#migration-policy)
- ADRs: [ADR-003](adr/ADR-003-config-flow-and-single-store.md) (single Store), [ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md) (stable UUIDs), [ADR-012](adr/ADR-012-lease-pattern.md) (lease), [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md) (schedule mirror), [ADR-017](adr/ADR-017-reconcile-before-write.md) (reconcile before write)
- Research: [research/tado-app.md](research/tado-app.md) (item 4), [research/homekit-tado.md](research/homekit-tado.md), [research/ha-internals.md](research/ha-internals.md), [research/auth.md](research/auth.md), [research/android.md](research/android.md)

Key words **must**, **should** and **may** are used as in RFC 2119. Every external technical claim has a status: Verified, Contradicted or Unverified. Sources are listed in [Sources](#sources).

---

## Baseline facts the table relies on

The hardware facts are owned by 08 ([Mode and write semantics](08-hardware-tado-homekit.md#mode-and-write-semantics), [Offline behaviour summary](08-hardware-tado-homekit.md#offline-behaviour-summary), [Reliability: transient bogus values](08-hardware-tado-homekit.md#reliability-transient-bogus-values), [Limitations](08-hardware-tado-homekit.md#limitations)). They are repeated here in short form only so the failure modes can cite them by number; where they differ, 08 wins.

| # | Fact | Status |
|---|---|---|
| B1 | Every setpoint written over HomeKit switches the Tado room to Manual Control. The per-room "Manual Control on tado° device" duration (Until next automatic change / **Timer** / Until you resume schedule) is Tado's control for this, and must be set in advance. That the Timer applies to HomeKit writes, and that an identical re-send restarts it, is **not proven**. A hardware test is required ([08](08-hardware-tado-homekit.md#hardware-validation-tests)). | Verified as Tado guidance, indirect ([Tado manual control article][tado-manual], accessed 2026-11-21). Timer for HomeKit and renewal: Unverified. |
| B2 | V3+ devices have an **Offline Smart Schedule** stored on the device. It runs on the room's **Measuring Device** only (other devices follow while they have radio contact with the Measuring Device and the bridge), and the rollout is "ongoing". | Verified ([Tado Offline Smart Schedule][tado-offline], accessed 2026-11-21) |
| B3 | Devices that go offline **in Manual Control** switch to the Offline Smart Schedule **only if the duration is Timer or Until next time block**. With "Until you resume schedule" they keep the last manual temperature. Whether the switch happens at once or at timer expiry is not stated. | Verified; timing Unverified ([Tado Offline Smart Schedule][tado-offline], accessed 2026-11-21) |
| B4 | **Manual changes made while offline are lost when the device reconnects.** | Verified ([Tado Offline Smart Schedule][tado-offline], accessed 2026-11-21) |
| B5 | The physical dial always works. The Internet Bridge **must be powered** for Extension Kit / Wireless Receiver boiler control. Without it, "you'll only be able to manually control your Wireless Receiver". Whether room demand reaches the boiler while the bridge has power but no internet is implied but not stated. | Verified (power requirement); demand path Unverified ([Tado: internet connection lost][tado-internet-lost], accessed 2026-11-21) |
| B6 | HomeKit local control from HA works with the bridge's internet blocked. | Unverified: secondary evidence only, Medium-Low ([Bas on Tech][basontech]; [HA community, Tado rate limiting][ha-community-tado-rl], accessed 2026-11-21). How it interacts with the Offline Smart Schedule is unknown. |
| B7 | HomeKit cannot resume Tado's own schedule (no Auto mode). Tado's schedule comes back only through timer expiry, the Tado app or the cloud API. | Verified ([HA issue #160136][hk-160136]; [HA community, no hvac_mode auto][hk-community-auto], accessed 2026-11-21) |
| B8 | HomeKit Controller polls IP accessories every 60 s as a backstop and marks an entity unavailable after 3 consecutive poll failures. After a reconnect, entities can briefly report bogus values (100 °C, 100 %, wrong mode). | Verified (code: [HA homekit_controller `connection.py`][hk-connection]; [aiohomekit `pairing.py`][aiohomekit-pairing], accessed 2026-11-21). Glitches: Verified, secondary ([HA issue #102660][hk-102660]; [HA community 803429][hk-community-803429], accessed 2026-11-21) |
| B9 | HA answers unknown webhook IDs, and handler exceptions, with an empty 200. | Verified ([HA webhook source][ha-webhook], accessed 2026-11-21). Client handling is in [07](07-auth-and-networking.md#responses). |

---

## Failure modes

Columns: **Trigger** · **What keeps working** · **What is lost** · **Detection** · **Mitigation / recovery** · **Links**. When a component returns, the integration always follows [reconciliation](09-control-logic.md#reconciliation) (compare before writing) and resumes the [lease](09-control-logic.md#lease-pattern). This table does not redefine either.

| ID | Trigger | What keeps working | What is lost | Detection | Mitigation / recovery | Links |
|---|---|---|---|---|---|---|
| FM-01 | **HA down or restarting** | Valves hold the last setpoint. When the lease lapses (Timer, e.g. 2 h), Tado follows its [fallback schedule](00-overview.md#glossary) (B1, B7; Unverified until tested). Dial (B5). Boiler control by Tado. Phones queue `geofence` events and retry ([06](06-android-app.md#event-queue)). The web UI shows last-known values read-only behind the "Home Assistant unreachable" banner. | HA schedules, presence/away, window handling, preheat, app control. Native actions fail visibly and are never queued ([DC-5](design-constraints.md#dc-5)). | External uptime monitor on `/api/heatwise/version`. UI banner. | Automatic restart (see [Operational recommendations](#operational-recommendations)). On start: [reconciliation](09-control-logic.md#reconciliation) before any write, then lease renewal. Queued events arriving late are judged by the [stale-event rules](09-control-logic.md#presence-and-away) (stale events are recorded, never acted on). While webhooks are not yet registered, phones get an empty 200, treat it as "not delivered" and retry (B9); an empty 200 never counts as revocation ([06 – Revocation](06-android-app.md#revocation)). The failsafe itself depends on [HV-12](08-hardware-tado-homekit.md#hv-12-ha-down-tado-fallback); if HV-12 fails, Tado does not hand control back and this row's "What keeps working" does not hold (open question in [09 – Lease pattern](09-control-logic.md#lease-pattern)). | [05](05-web-ui.md#ui-states), [09](09-control-logic.md#lease-pattern) |
| FM-02 | **Integration crashed, failed to load or disabled** (HA up) | HA itself. Tado as in FM-01. Climate entities can still be used directly in HA. | As FM-01. WS commands fail. Webhooks are unregistered (empty 200), so phones keep retrying ([07](07-auth-and-networking.md#responses)). Repeated unanswered `status` checks put the app into its *Not recognised* state (queue paused, key and pairing kept, banner and notification after 24 h); only a **signed** `paired: false` means revoked, so a long integration outage never wipes pairings ([06 – Revocation](06-android-app.md#revocation)). | Config entry shows a setup error. `/api/heatwise/version` fails while HA's own frontend answers. The monitor should check both. | Fix, or roll back through HACS ([11](11-updates-and-versioning.md#migration-policy)). **Corrupt Store:** HA renames the file to `heatwise.corrupt.<timestamp>`, raises a CRITICAL Repairs issue and the load returns nothing. Verified ([HA `storage.py`][ha-storage], accessed 2026-11-21). The integration **must not** silently re-seed. It **must** show "data reset – restore from backup or JSON export" (see [Restore](#restore)). | [04](04-ha-integration.md#repairs) |
| FM-03 | **Tado Internet Bridge down or unpowered** | Valve dials. A Measuring Device may run its Offline Smart Schedule if that is enabled on the hardware (B2). HA and the web UI (state can be computed but not applied). | **All** HomeKit control (climate entities become unavailable). Tado app control. **Boiler control via Extension Kit / Wireless Receiver, leaving only manual control on the receiver** (B5). | Climate entities `unavailable` after 3 failed 60-s polls (B8). The integration raises a Repairs issue when every zone of a room is unavailable for longer than `detection.zones_unavailable_issue_min` (default 15 min), and `all_zones_unavailable` when every zone of every room is ([04 – Repairs](04-ha-integration.md#issues-raised-by-heatwise)). | UPS covering the bridge. Bridge on a labelled, reliable socket. Household knows how to use the receiver's manual mode. On return: filter bogus post-reconnect values ([09](09-control-logic.md#external-change-detection)), then reconcile. | [08](08-hardware-tado-homekit.md#limitations) |
| FM-04 | **Bridge internet down, HA and LAN up** (not covered by [DC-10](design-constraints.md#dc-10)) | HomeKit local control is **reported** to keep working (B6, Unverified). Dial. HA logic. | Tado app and cloud. [Schedule mirror](00-overview.md#glossary). **Possibly HA's own writes:** zones in Manual Control with Timer may switch to the Offline Smart Schedule (B3), and changes made offline may be discarded on reconnect (B4). It is unknown whether this includes HomeKit writes from HA. | HA cannot see the bridge's internet status directly (Unverified). Symptoms: setpoint changes HA did not command (they often match fallback-schedule values) show up as external changes. A burst of changes when the internet returns. | HA keeps renewing at lease intervals. Tado-originated changes are re-asserted by [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes) only when they can reliably be attributed to Tado (TF-1 to TF-3: the value equals the recorded Tado fallback-schedule target **and** a Tado-specific timing condition holds, [OQ-010](open-questions.md#oq-010)). Without a fallback schedule recorded in Heatwise nothing is re-asserted, and every Tado-originated change is handled as a manual change under the room policy. A burst of changes after reconnect (at least half the Tado zones within 2 min) is handled as reconciliation for 3 minutes (burst handling in the same section). Behaviour is uncertain until HV-13 has run (see Flag below). | [08 – HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up) |
| FM-05 | **Whole internet down** (HA, LAN, bridge up) | HA, integration, schedules, window handling, HomeKit control (with the FM-04 uncertainty). Web UI and phones on home Wi-Fi **only if the base URL resolves to HA on the LAN** (split-horizon DNS). | Remote web UI. `geofence` events from phones away from home are queued and arrive late, so arrival preheat is lost and stale events are recorded but not acted on ([09](09-control-logic.md#presence-and-away)). New logins if Authentik is hosted off-site (FM-07). Tado cloud and mirror. | External uptime monitor (alerts from outside the home). | Optional split-horizon DNS so the base URL works on the LAN. The app (targetSdk 37) then requests the local-network permission at runtime, because the base URL resolves to a private address, and shows a clear error if it is denied ([06](06-android-app.md#pairing), [OQ-042](open-questions.md#oq-042)). Prefer Authentik on the LAN. Household may set the [global mode](00-overview.md#glossary) manually. | FM-04 |
| FM-06 | **Tado cloud down, or REST API rate-limited** | HomeKit local control. Tado says the free REST quota (100/day) covers use cases that the local APIs (HomeKit) do not, so local control is not quota-bound. Verified ([Tado REST API limits][tado-ratelimit], accessed 2026-11-21). Behaviour when the cloud is down but the bridge is online: Unverified (schedule execution is cloud-driven while online, so it may resemble FM-04). | Schedule mirror pushes. Tado app control. | Mirror sees HTTP 429 or a `ratelimit` header with `r=0`. Verified for the header ([Tado REST API limits][tado-ratelimit], accessed 2026-11-21). 429: secondary ([HA issue #162858][ha-162858], accessed 2026-11-21). | Mirror writes only diffs, honours the header, defers until after the ~12:00 CET reset (Verified, HA docs, Medium: [HA Tado integration docs][ha-tado-docs], accessed 2026-11-21), and shows "mirror pending". Fallback schedule may be maintained by hand in the Tado app ([08](08-hardware-tado-homekit.md#tado-app-settings)). Mirror token: refresh tokens rotate and expire after 30 days unused ([Tado REST API authentication][tado-auth], accessed 2026-11-21), so re-authentication goes through Repairs. | [ADR-015](adr/ADR-015-optional-tado-cloud-schedule-mirror.md) |
| FM-07 | **Authentik down** | Every client that already has an HA refresh token: access tokens (30 min) are refreshed by HA alone, and refresh tokens stay valid if used within 90 days. Webhooks. Break-glass login. | New OIDC logins, including Companion device-code logins. Pairing a new phone when nobody is logged in. | Uptime monitor on Authentik. Failed logins. | [Break-glass access](07-auth-and-networking.md#break-glass-access). Restore Authentik from **its own** backup: users are matched on OIDC `sub`, so a rebuilt Authentik with new `sub` values creates duplicate HA users. Verified ([auth_oidc `provider.py`][oidc-provider]; [HA auth `const.py`][ha-auth-const], accessed 2026-11-21) | [07](07-auth-and-networking.md#authentik-outage) |
| FM-08 | **Phone offline, or geofence delayed** | All server-side logic. Other phones. | Timely presence for that person. Geofence alerts typically arrive in under 2 min, 2–3 min under background limits, up to 6 min when stationary. Verified ([Android geofencing][android-geofencing], accessed 2026-11-21). In the Rare/Restricted standby buckets the network is disabled for jobs. Verified ([Android power limits][android-power], accessed 2026-11-21). | Device `last_seen` in the paired-devices list. Stale events recorded by [09](09-control-logic.md#presence-and-away). | WorkManager retries with re-signed requests ([06](06-android-app.md#event-queue), [07](07-auth-and-networking.md#webhook-hmac-signing)). The server records stale events without acting on them. House presence follows the other phones ([09](09-control-logic.md#presence-and-away)). Manual global mode. | — |
| FM-09 | **Phone dead, lost, reset or app uninstalled** | Other members' presence. Heating per schedule. | That person's presence updates. How a silent device's last state is treated is defined in [09](09-control-logic.md#presence-and-away). If lost: security exposure ([07](07-auth-and-networking.md#threats)). | `last_seen` age. | Lost: revoke the device (30-day tombstone) and that user's Heatwise HA sessions. Stolen: "revoke and forget" (no tombstone) ([07](07-auth-and-networking.md#revocation)). New phone: pair again. Pairing data is excluded from Android backup and device transfer, so it cannot be restored. Verified that the mechanism exists ([Android Auto Backup][android-autobackup], accessed 2026-11-21). | [06](06-android-app.md#pairing) |
| FM-10 | **HomeKit pairing lost** (bridge HomeKit reset, HA HomeKit Controller entry removed, bridge replaced, bridge paired to Apple Home again) | Tado follows its fallback schedule after the lease lapses. Dial. Boiler via Tado. | All control from HA. | Climate entities unavailable or removed. Entity registry remove events ([04](04-ha-integration.md#new-device-detection)). Repairs. | Remove the bridge from Apple Home if present. Reset and re-pair per [08 – Resetting the bridge's HomeKit pairing](08-hardware-tado-homekit.md#resetting-the-bridges-homekit-pairing) and [08 – Pairing procedure](08-hardware-tado-homekit.md#pairing-procedure); this needs the setup code printed on the bridge, which cannot be regenerated (see [What is NOT in the backup](#what-is-not-in-the-heatwise-backup)). Then check zone entity IDs and re-map rooms if they changed (Unverified whether HomeKit Controller unique IDs survive re-pairing). | [08](08-hardware-tado-homekit.md#homekit-controller-setup) |
| FM-11 | **HA host disk failure / SD card corruption** | Heating as in FM-01. | HA entirely until restored. Changes since the last backup. | Uptime monitor. | Prevention: SSD, not SD. Recovery: [Restore](#restore) procedure R-2 (new hardware). | [Backup](#backup) |
| FM-12 | **Power cut (house)** | Battery-powered valves and their dials (B5). | HA, bridge (so boiler control falls back to manual-only, B5), router, internet. When power returns, components come back in an uncontrolled order (HA may boot before the internet). | Uptime monitor (from outside). | UPS covering HA host + router/switch + Tado bridge. HA host set to power on automatically. On return: bogus post-reconnect values filtered (B8, [09](09-control-logic.md#external-change-detection)), reconciliation, transient FM-04/FM-05 behaviour until the internet is back. | — |
| FM-13 | **Recorder purge or missing history** | Control is unaffected. Learned heating rates live in the Store (incremental learning), not in history ([09](09-control-logic.md#preheat)). Hourly long-term statistics are never purged. | Raw history older than `purge_keep_days` (default **10**). Climate entities have **no long-term statistics**. A backup taken with "exclude database" has no history at all. Verified ([HA recorder `__init__.py`][ha-recorder-init]; [HA recorder `purge.py`][ha-recorder-purge]; [HA climate component][ha-climate]; [HA sensor recorder][ha-sensor-recorder]; [HA backup `const.py`][ha-backup-const], accessed 2026-11-21) | Charts show gaps. | The three per-room statistics sensors ship in MVP (decided, see below, [04](04-ha-integration.md#statistics-sensors-p10)), so long-term statistics accumulate before the Backlog history charts exist. `purge_keep_days` may be raised. Preheat bootstraps from history only when no learned value exists. | [09](09-control-logic.md#preheat) |
| FM-14 | **Lease renewal stops while HA is up** (integration paused, repeated HomeKit write failures) | Tado falls back to its schedule when the timer expires (B1). | HA schedule assertion for the affected zones. | Write failures logged; Repairs issue `lease_renewal_failing_<entity_id>` ([04](04-ha-integration.md#issues-raised-by-heatwise)). Tado-originated setpoint changes arrive as external changes. | [09](09-control-logic.md#lease-pattern) defines renewal. In the renewal modes, a lapse after a failed renewal is recognised by TF-1 and re-asserted with the next successful write, but only when the changed value equals the recorded fallback-schedule target ([09 – Tado-originated changes](09-control-logic.md#tado-originated-changes)); otherwise it stays a manual change under the room policy. | [09](09-control-logic.md#external-change-detection) |
| FM-15 | **Reverse proxy, TLS certificate or public DNS failure** | Heating logic. LAN access with split-horizon DNS. | Remote web UI. Webhooks from outside, which queue and may go stale. The Android app refuses invalid certificates ([07](07-auth-and-networking.md#transport-security-for-the-android-app)). | External uptime monitor, including certificate expiry. | Automated certificate renewal, monitored. | [07](07-auth-and-networking.md#reverse-proxy-rules) |
| FM-16 | **`auth_oidc` broken by an HA core update** | Existing HA tokens. Webhooks. Break-glass. | New OIDC logins. | Login failures after an update. | Break-glass. Roll back or wait for a fix. Test login after each update ([07](07-auth-and-networking.md#authentik-and-auth_oidc)). | [07](07-auth-and-networking.md#threats) |
| FM-17 | **Lease shorter than configured** (conditional: only if [HV-05](08-hardware-tado-homekit.md#hv-05-tado-app-per-change-duration-inheritance) fails, i.e. a Tado-app per-change duration changes the termination Tado applies to HomeKit writes) | HA logic; Tado fallback | HA's schedule assertion between Tado's early revert and the next write | Tado-originated changes earlier than `lease.timer_min` after a write | Household rule: do not use per-change durations in the Tado app ([08 – Tado app settings, item 10](08-hardware-tado-homekit.md#tado-app-settings)); 09's Tado-originated-change rules re-assert where they apply. | [08 – HV-05](08-hardware-tado-homekit.md#hv-05-tado-app-per-change-duration-inheritance) |

> **Flag ([OQ-015](open-questions.md#oq-015): Internet down, HA up):** [DC-10](design-constraints.md#dc-10) covers only the case where HA is offline. With the Timer setting [DC-9](design-constraints.md#dc-9) requires, V3+ devices that lose the cloud while in Manual Control may switch to their Offline Smart Schedule (B3), and changes made offline are discarded on reconnect (B4) ([Tado Offline Smart Schedule][tado-offline], accessed 2026-11-21). HomeKit control without internet is supported only by secondary evidence (B6). In this state Tado and HA could fight, and HA's writes could be silently undone after the internet returns. Recommendation: keep [DC-10](design-constraints.md#dc-10) and document FM-04 as above. The commissioning test is [HV-13](08-hardware-tado-homekit.md#hv-13-internet-down-ha-up), run during MVP development; behaviour stays uncertain until it has run. The best-effort approach was decided on 2026-11-22 (keep renewals, rely on fallback-value matching and burst handling, no extra internet-loss signal); the question stays open until HV-13 has run.

> **Decided ([OQ-008](open-questions.md#oq-008), 2026-11-21):** the three per-room statistics sensors (room temperature, effective target, heating demand, `state_class: measurement`) ship in MVP, so charts beyond the 10-day raw history (FM-13) can use long-term statistics; the history charts themselves are Backlog, first among the extras. The sensor set is owned by [04 – Statistics sensors](04-ha-integration.md#statistics-sensors-p10).

Tado-originated changes (FM-04, FM-14, FM-17) are handled by [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes) (TF-1 to TF-3, plus burst handling). A change is re-asserted only when it can reliably be attributed to Tado; when attribution is uncertain, and always without a recorded Tado fallback schedule, it remains "Manual – set on device" under the room policy ([OQ-010](open-questions.md#oq-010)).

### Household guidance (must be given to every household member)

- The valve dial **always** works, even if HA, the internet or the app is down. A dial change shows up in the app as "Manual – set on device" with **Resume** (default [override policy](09-control-logic.md#override-policies)).
- Heatwise never undoes a dial change. It lasts as the room's override policy says (by default until the next schedule change), and **Resume** in the app returns to the schedule ([DC-10](design-constraints.md#dc-10), [OQ-026](open-questions.md#oq-026)). A room that must not be changed at the radiator needs Tado's hardware Child Lock at the device, subject to [08 – HV-14](08-hardware-tado-homekit.md#hv-14-child-lock-and-homekit-writes).
- If the boiler does not fire and the bridge has no power, use the receiver's manual control (B5).
- Where the bridge is, and that it must stay plugged in.
- Who holds the break-glass credentials.

---

## Backup

### What an HA backup contains

| Item | In HA core backup? | Status |
|---|---|---|
| The integration's Store file `.storage/heatwise` (rooms, schedules, settings, paired devices **including HMAC keys**, learned heating rates, optional Tado mirror token) | **Yes.** The whole config directory, including `.storage/` and `custom_components/`, is backed up. The core backup excludes only caches, logs, nested backup tars and similar files. | Verified ([HA backup `const.py`][ha-backup-const], accessed 2026-11-21) |
| Integration code (`custom_components/heatwise/`, including the bundled UI) | Yes, so the restored code matches the restored Store version | Verified ([HA backup `const.py`][ha-backup-const], accessed 2026-11-21) |
| HA auth data (users, refresh tokens), config entries, entity registry | Yes (they live under `.storage/`) | Verified that `.storage/` is included ([HA backup `const.py`][ha-backup-const], accessed 2026-11-21) |
| HomeKit Controller pairing data | Probably yes, if it is stored in HA's config entries under `.storage/`. Where HomeKit Controller keeps its pairing keys was not researched. | Unverified |
| Recorder database (history) | Yes, unless "exclude database" is chosen | Verified ([HA backup `const.py`][ha-backup-const], accessed 2026-11-21) |

### What is NOT in the Heatwise backup

| Item | Where it lives | How to protect it |
|---|---|---|
| Tado-side settings: manual-control **Timer** per room, Open Window Detection (off once Heatwise window handling is enabled), Early Start off, temperature offsets, the fallback schedule, Offline Smart Schedule activation | Tado cloud and devices | Keep a written record of the values from [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings). Re-check them after any Tado reset or bridge replacement. |
| Phone pairing secrets | Android Keystore, deliberately excluded from Android backup ([07](07-auth-and-networking.md#storage-at-rest)) | Not backed up by design. A replaced phone **must** pair again. |
| Phone-side settings (ring radii, permissions) | Android app ([06](06-android-app.md#geofencing-design)) | Re-done during onboarding |
| Tado bridge HomeKit setup code | Label on the bridge; it cannot be regenerated ([Tado HomeKit setup][tado-hk-setup], accessed 2026-11-21) | Photograph it and store the photo offline with the break-glass credentials |
| Authentik configuration and users | Authentik's own database | Back up Authentik separately. Its users' `sub` values link to HA users (FM-07). |
| Reverse proxy, DNS and certificate configuration | Proxy host | Back up separately |
| Break-glass credentials | Offline ([07](07-auth-and-networking.md#break-glass-access)) | Stored offline, never only inside HA |

### Requirements

- **BK-1** Automatic HA backups **should** run at least daily, with a retention period that covers at least one week.
- **BK-2** At least one copy **must** be kept **off-site** (on other hardware and in another location), and that copy **must** be **encrypted**. The Store holds every paired phone's HMAC key in plaintext (HMAC needs the raw key), so a readable backup lets anyone impersonate every phone ([07](07-auth-and-networking.md#storage-at-rest)). Whether and how HA's backup feature encrypts backups was not covered by the research (Unverified). If HA's own encryption is not used, the off-site storage itself must encrypt.
- **BK-3** The backup encryption key or password **must** be stored offline, separately from the backups.
- **BK-4** A **restore test** (onto spare hardware or a VM) **should** be done at least once a year.
- **BK-5** The app's [JSON export](#json-export-format) is a complement, not a substitute. It contains no paired devices, no secrets and no history.
- **BK-6** After a suspected backup leak, all phones **must** be re-paired (key rotation is re-pairing, [07 – Key rotation](07-auth-and-networking.md#key-rotation)), and the Tado mirror re-authorised ([07](07-auth-and-networking.md#threats), T-12).

---

## Restore

All procedures end with [reconciliation](09-control-logic.md#reconciliation): the integration compares each zone's actual state with the expected state before writing anything.

### R-1 Restore an HA backup onto the same hardware

1. Restore the full backup (configuration, including `.storage/` and `custom_components/`).
2. On start, the integration loads `.storage/heatwise`. If it was written by an older integration version, it is migrated ([11](11-updates-and-versioning.md#migration-policy)). A Store whose **major** version is newer than the installed code can read raises `UnsupportedStorageVersionError`. Verified ([HA `storage.py`][ha-storage], accessed 2026-11-21). The restored `custom_components/` normally prevents this mismatch.
3. Paired phones keep working, because their keys are in the restored Store. The nonce cache starts empty, which is acceptable ([07](07-auth-and-networking.md#replay-protection)).
4. **Security check (must):** an older backup brings back devices that were **revoked after the backup was taken** as active again (their keys authorise requests again), restores tombstones that have since expired, and loses devices **paired after** it and any re-pairing done since (the restored record holds the old webhook ID and key). An admin **must** review the paired-devices list and revoke anything that should not be there ([07 – Revocation](07-auth-and-networking.md#revocation)). Phones whose pairing is not in the restored Store get only HA's unsigned empty 200. They never treat that as revocation: after repeated checks they enter the *Not recognised* state (queue paused, key kept, banner and notification after 24 h), and the user chooses "Forget pairing" and pairs again ([06 – Revocation](06-android-app.md#revocation), [07 – Responses](07-auth-and-networking.md#responses)). The restored stale record of such a phone **should** be revoked with "revoke and forget".
5. Likewise, HA users or refresh tokens deactivated after the backup come back. Repeat any offboarding done since the backup ([07](07-auth-and-networking.md#role-mapping-and-user-lifecycle)).

### R-2 Restore onto new hardware

1. Install HA on the new host (SSD). Restore the latest backup during onboarding or from the backup UI.
2. Update the reverse proxy target and HA's `trusted_proxies` if the host's IP changed ([07](07-auth-and-networking.md#ha-http-hardening)). If the public hostname is unchanged, the Authentik redirect URI and the phones' base URL stay valid.
3. **HomeKit pairing:** treat re-pairing the bridge as possibly required (see the decision below). If HomeKit Controller's pairing data was in the backup and the bridge still trusts that controller identity, HA may reconnect without action; this is **Unverified** until the first restore drill. If the climate entities stay unavailable: reset the bridge's HomeKit data and re-pair with the printed code (FM-10). Then check that the zone `entity_id`s match the rooms. If they changed, re-map them.
4. Verify the lease and control on one room ([08](08-hardware-tado-homekit.md#hardware-validation-tests)).

> **Decided ([OQ-044](open-questions.md#oq-044), 2026-11-22):** HomeKit re-pairing after a restore onto new hardware is treated as possibly required. Whether the pairing survives depends on where HomeKit Controller stores its pairing keys and on whether the bridge identifies the controller by those keys alone, and neither was researched. Keep the bridge setup code safe (it cannot be regenerated, [Tado HomeKit setup][tado-hk-setup], accessed 2026-11-21), and verify the behaviour in the first restore drill (BK-4).

### R-3 Rebuild from the JSON export (no usable HA backup)

1. Fresh HA. Pair the Tado bridge with HomeKit Controller ([08](08-hardware-tado-homekit.md#homekit-controller-setup)).
2. Install the integration and finish the minimal setup without auto-importing rooms.
3. Import the JSON export as an admin and complete the entity re-mapping step ([Import rules](#import-rules)).
4. **Every phone must pair again**, because the export never contains secrets. Until then each phone shows *Not recognised*; the user chooses "Forget pairing" and scans a new QR ([06 – Revocation](06-android-app.md#revocation)). Every user logs in again.
5. Tado's fallback schedule and settings are unaffected (they live in Tado). The copy of it recorded in Heatwise (`kind = fallback` schedules, used to recognise Tado-originated changes) comes back with the export.

### R-4 Corrupt Store (FM-02)

1. HA has renamed the file to `.storage/heatwise.corrupt.<timestamp>` and raised a Repairs issue ([HA `storage.py`][ha-storage], accessed 2026-11-21).
2. The integration starts empty but **must not** overwrite anything silently. It shows "data reset".
3. Preferred: restore `.storage/heatwise` from the most recent HA backup (R-1). Alternative: JSON import (R-3, steps 3–4).

### R-5 Phone replaced or reset

Use "Re-pair this device" on the old device record: it keeps the same `device_id` and presence entity and issues a new webhook ID, key and `kid` ([07 – Key rotation](07-auth-and-networking.md#key-rotation), [06 – Re-pairing](06-android-app.md#re-pairing)). Alternatively pair the new phone as a new device ([06](06-android-app.md#pairing)) and revoke the old record.

---

## JSON export format

The JSON export is a **portable, versioned** copy of rooms, schedules and settings, for quick copies and rebuilds ([DC-10](design-constraints.md#dc-10)). It uses **the same names and nesting as the Store**, key-for-key, for the three parts it carries: the [`settings` object](04-ha-integration.md#settings-object), the [`rooms` map](04-ha-integration.md#rooms-map) and the [`schedules` map](04-ha-integration.md#schedules-map) of [04 – Store schema](04-ha-integration.md#store-schema), minus secrets, devices and runtime state. There is therefore one vocabulary, owned by 04; this section only defines the envelope, what is left out and how imports work. The export has its own `format_version`, so an export file stays readable after the Store changes: a Store change that renames, removes or restructures an exported field **must** increase `format_version` and add an export upgrade step (see [Import rules](#import-rules)). Field semantics (blocks, targets, override policies) follow [09 – Schedule model](09-control-logic.md#schedule-model) and [09 – Override policies](09-control-logic.md#override-policies).

### Mapping to the Store

| Export key | Store source ([04](04-ha-integration.md#store-schema)) | Left out |
|---|---|---|
| `settings` | `data.settings`, same groups and keys | `devices` (whole group); `presence.rings.home` (home coordinates; on import the existing value, or HA's configured home location, is kept); `presence.rings.config_version` (incremented automatically when the import changes the rings) |
| `rooms` | `data.rooms`, same map keyed by room UUID, same fields | `revision`, `created_at`, `updated_at` |
| `schedules` | `data.schedules`, same map keyed by schedule UUID, same fields; includes `kind = fallback` schedules (the recorded Tado fallback schedule, which [09 – Tado-originated changes](09-control-logic.md#tado-originated-changes) needs after a rebuild) | `revision`, `updated_at`, `updated_by_user_id` |
| `format`, `format_version`, `exported_at`, `exported_by_integration_version` | Envelope, export only | — |

Every other part of the Store is excluded (see [Explicitly excluded](#explicitly-excluded)).

### Example (`format_version` 1)

The example shows only two of the `settings` groups; a real export contains every group of the Store `settings` object except `devices`, with every key.

```json
{
  "format": "heatwise-export",
  "format_version": 1,
  "exported_at": "2026-11-21T10:15:00Z",
  "exported_by_integration_version": "1.4.0",
  "settings": {
    "general": {
      "temp_min": 5.0, "temp_max": 25.0, "frost_protection_temp": 10.0,
      "off_strategy": "hvac_off",
      "default_override_policy": { "type": "until_next_block", "duration_min": 120 },
      "boost_temp": 25.0, "boost_duration_min": 30,
      "away_temp_default": 16.0,
      "archive_retention_days": 30,
      "new_device_repairs_issue": false,
      "statistics_sensors": true,
      "default_schedule": {
        "mon": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
        "tue": "copy:mon", "wed": "copy:mon", "thu": "copy:mon", "fri": "copy:mon", "sat": "copy:mon", "sun": "copy:mon"
      }
    },
    "lease": {
      "mode": "renew_same", "timer_min": 120, "interval_min": 90, "jitter_min": 5,
      "nudge_delta_c": 0.5, "nudge_hold_s": 5, "aligned_write_delay_s": 120,
      "failure_issue_after": 3
    }
  },
  "rooms": {
    "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10": {
      "id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
      "name": "Living room",
      "enabled": true,
      "sort_order": 0,
      "area_id": "living_room",
      "zones": [
        { "entity_id": "climate.tado_smart_radiator_thermostat_va1234567890", "profile": "tado_homekit" },
        { "entity_id": "climate.tado_smart_radiator_thermostat_va0987654321", "profile": "tado_homekit" }
      ],
      "zone_write_mode": "all",
      "primary_zone": null,
      "sensors": {
        "temperature": "sensor.living_room_temperature",
        "humidity": null,
        "window_contacts": ["binary_sensor.living_room_window"]
      },
      "schedule_id": "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65",
      "fallback_schedule_id": "c1a7e3d2-4b6f-4e9a-8d0c-2f5b7a9e1c34",
      "override_policy": { "type": "fixed_duration", "duration_min": 120 },
      "away_temp": null,
      "presence_enabled": true,
      "window_enabled": true,
      "preheat_enabled": true,
      "preheat_level": "comfort",
      "deleted_at": null
    }
  },
  "schedules": {
    "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65": {
      "id": "9d4e2f10-7b3a-4c58-a1e2-6f0b9c8d7e65",
      "room_id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
      "kind": "room",
      "days": {
        "mon": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "08:30", "target": 18.0 }, { "start": "17:00", "target": 21.0 }, { "start": "22:30", "target": 17.0 }],
        "tue": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "08:30", "target": 18.0 }, { "start": "17:00", "target": 21.0 }, { "start": "22:30", "target": 17.0 }],
        "wed": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "22:30", "target": 17.0 }],
        "thu": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "22:30", "target": 17.0 }],
        "fri": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.5 }, { "start": "22:30", "target": 17.0 }],
        "sat": [{ "start": "00:00", "target": 17.0 }, { "start": "08:00", "target": 21.0 }, { "start": "23:00", "target": "off" }],
        "sun": [{ "start": "00:00", "target": "off" }, { "start": "08:00", "target": 21.0 }, { "start": "22:30", "target": 17.0 }]
      },
      "deleted_at": null
    },
    "c1a7e3d2-4b6f-4e9a-8d0c-2f5b7a9e1c34": {
      "id": "c1a7e3d2-4b6f-4e9a-8d0c-2f5b7a9e1c34",
      "room_id": "3b0f6c1e-5a2d-4f7e-9c11-8d2b7a4e6f10",
      "kind": "fallback",
      "days": {
        "mon": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
        "tue": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
        "wed": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
        "thu": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
        "fri": [{ "start": "00:00", "target": 17.0 }, { "start": "06:30", "target": 20.0 }, { "start": "22:30", "target": 17.0 }],
        "sat": [{ "start": "00:00", "target": 17.0 }, { "start": "08:00", "target": 20.0 }, { "start": "23:00", "target": 10.0 }],
        "sun": [{ "start": "00:00", "target": 10.0 }, { "start": "08:00", "target": 20.0 }, { "start": "22:30", "target": 17.0 }]
      },
      "deleted_at": null
    }
  }
}
```

Notes:

- Names, types, constraints and defaults of every field are those of [04 – Store schema](04-ha-integration.md#store-schema). Every setting in the 04 settings table except the `devices` group **must** be exported. A setting added to the Store in a minor version is exported under its Store key without a `format_version` change; on import into an older release it is ignored with a warning (IM-3).
- Temperatures are in °C, as in the Store; there is no unit field. `target` is a number or the string `"off"` (not allowed in `kind = fallback` schedules, which use the frost protection temperature `general.frost_protection_temp`, default 10 °C, instead, as in the example; [08 – Tado app settings](08-hardware-tado-homekit.md#tado-app-settings)). Each day's blocks start at `00:00`, are ordered by `start`, and cover the whole day ([09](09-control-logic.md#schedule-model)).
- Schedules are written fully expanded, as in the Store. Importers **must** also accept the `"copy:<day>"` shorthand in `days` (as `general.default_schedule` already does), so hand-edited files can use it.
- Room and schedule `id`s are the Store UUIDs. Keeping them on re-import into the same instance preserves entity `unique_id`s and history ([ADR-005](adr/ADR-005-stable-uuid-identity-and-soft-delete.md)).
- Archived (soft-deleted) rooms, and their schedules, are exported only when the user asks for them; they keep their `deleted_at`.

### Explicitly excluded

The exporter **must never** include, and the importer **must** ignore with a warning if present:

- Paired devices (`devices`), webhook IDs, HMAC keys, pairing state, tombstones, and the pairing settings `settings.devices` ([07](07-auth-and-networking.md#pairing-secret-lifecycle))
- The Tado mirror (`mirror`), including its credentials (refresh token)
- HA users, tokens or user IDs (for example `updated_by_user_id`)
- `meta`, and runtime state: `global` (global mode), `overrides`, `zone_state` (lease timers, last-commanded setpoints), `presence`, `suggestions`, window-open state
- Learned heating rates (`heating_model`). These are hardware- and house-specific. A later `format_version` **may** add them as an optional, clearly marked section.
- The home location `settings.presence.rings.home`

### Import rules

- **IM-1** Import is an **admin-only** WebSocket command ([04](04-ha-integration.md#websocket-commands)).
- **IM-2** Size limit (for example 1 MiB). It must be JSON with `"format": "heatwise-export"`.
- **IM-3** `format_version`: versions the code knows are upgraded step by step to the current one with the export upgrade steps defined here (forward-only, chained and pure, the same principles as [11 – Migration policy](11-updates-and-versioning.md#migration-policy)). A **newer** version is rejected with "update the integration" (error `import_unsupported_version`). Unknown fields within a known version are ignored with a warning.
- **IM-4** **Validate everything before changing anything.** The import is all-or-nothing. Validation uses the 04 constraints: settings are validated as a whole, as `heatwise/settings/set` does; rooms and schedules as the room and schedule commands do (block ordering and coverage, temperature ranges, policy types, name lengths and uniqueness, `schedule_id` and `fallback_schedule_id` references, no `"off"` in `kind = fallback`). Failures return `import_invalid` with the violations.
- **IM-5** **Entity re-mapping step:** for every referenced `entity_id`, check that it exists and has the right domain (`climate` for zones, `sensor`/`binary_sensor` for sensors). Missing or mismatched entities are listed in a re-mapping screen with candidates (same area first, then the same domain). The user may map, or skip. A room left with no zones is imported with `enabled: false`.
- **IM-6** Modes: **replace all** (restore) or **merge** (by room `id`: update existing, add new). "Import as copy" assigns new UUIDs to rooms and schedules and rewrites `schedule_id`, `fallback_schedule_id` and `room_id` to match.
- **IM-7** Names and all strings are treated as **plain text** on display, never as HTML, because the import file is untrusted input ([07](07-auth-and-networking.md#threats), T-07).
- **IM-8** Import **never** writes to devices directly. Afterwards the normal effective-target computation and [write rules](09-control-logic.md#write-rules) apply, starting with reconciliation.
- **IM-9** Secrets are **never** imported, even if a hand-edited file contains them (see Explicitly excluded).
- **IM-10** After import, show a summary: rooms added, updated and disabled, entities re-mapped, fields ignored.

---

## Operational recommendations

HA has no real clustering, so **prevention beats recovery** ([DC-10](design-constraints.md#dc-10)).

| # | Recommendation | Why |
|---|---|---|
| OP-1 | **External uptime monitor on separate hardware**, for example Uptime Kuma. It **should** check: (a) `GET https://<public-host>/api/heatwise/version` from **outside** the LAN (public path, TLS certificate validity and expiry, integration loaded), (b) HA's own front page (to tell FM-01 from FM-02), (c) Authentik's health. Alerts **must** go through a channel that does not depend on HA. | Detects FM-01, FM-02, FM-05, FM-07, FM-15. The version endpoint is unauthenticated and carries no secrets ([07](07-auth-and-networking.md#exposed-surface)). |
| OP-2 | Inside HA: a notification or Repairs issue when a room's zones are all unavailable, when renewal writes fail, or when a paired phone has been silent for an unusually long time. | Detects FM-03, FM-10, FM-14, FM-09 ([04](04-ha-integration.md#repairs)) |
| OP-3 | Run HA from an **SSD, not an SD card**. | FM-11 |
| OP-4 | A **small UPS** covering the HA host, router/switch **and the Tado bridge**. | The bridge must be powered for boiler control (B5). FM-03, FM-12 |
| OP-5 | **Automatic restart:** HA restarts after crashes, and the host powers on after a power cut (firmware "restore on AC power" setting or equivalent; the exact mechanism depends on the install type). | FM-01, FM-12 |
| OP-6 | Patch HA core, `auth_oidc` and Authentik promptly. Test login and one room's control after each update. | Public exposure ([07](07-auth-and-networking.md#public-exposure)). FM-16 |
| OP-7 | Keep the Tado fallback schedule in line with the HA schedule (by hand or through the mirror), and enter the same fallback schedule in the app (`kind = fallback`) so Tado-originated changes are recognised. In `aligned` lease mode the block boundaries **must** be **identical** to Heatwise's, not merely close ([09 – Lease modes](09-control-logic.md#lease-modes)). Use heating blocks at the frost protection temperature (`general.frost_protection_temp`, default 10 °C) instead of Off blocks. | Determines what happens in FM-01/FM-04/FM-14 ([08](08-hardware-tado-homekit.md#tado-app-settings)) |
| OP-8 | Make sure every household member knows the physical controls (see [Household guidance](#household-guidance-must-be-given-to-every-household-member)). A one-page printed card is recommended. | Physical valve controls always work ([DC-10](design-constraints.md#dc-10)) |
| OP-9 | Encrypted off-site backups plus a yearly restore test (BK-2, BK-4). Keep an offline record of the bridge's HomeKit code and the Tado settings. | FM-10, FM-11 |
| OP-10 | Test break-glass login quarterly ([07](07-auth-and-networking.md#break-glass-access)). | FM-07, FM-16 |

---

## Sources

All accessed 2026-11-21. Reused from the research files.

- Tado: [Manual control on devices][tado-manual] · [Offline Smart Schedule (V3+)][tado-offline] · [Internet connection lost][tado-internet-lost] · [REST API limits][tado-ratelimit] · [REST API authentication][tado-auth] · [HomeKit setup][tado-hk-setup] · [HomeKit reset][tado-hk-reset]
- HA: [webhook source][ha-webhook] · [`helpers/storage.py`][ha-storage] · [`backup/const.py`][ha-backup-const] · [recorder `__init__.py`][ha-recorder-init] · [recorder `purge.py`][ha-recorder-purge] · [climate component][ha-climate] · [sensor recorder][ha-sensor-recorder] · [auth `const.py`][ha-auth-const] · [Tado integration docs][ha-tado-docs] · [homekit_controller `connection.py`][hk-connection]
- [aiohomekit `pairing.py`][aiohomekit-pairing] · [auth_oidc `provider.py`][oidc-provider]
- Android: [Geofencing][android-geofencing] · [Power management limits][android-power] · [Auto Backup][android-autobackup]
- Secondary: [HA issue #160136][hk-160136] · [HA issue #102660][hk-102660] · [HA community: no hvac_mode auto][hk-community-auto] · [HA community: HomeKit + Tado][hk-community-803429] · [HA issue #162858][ha-162858] · [HA community: Tado rate limiting][ha-community-tado-rl] · [Bas on Tech][basontech]

[tado-manual]: https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active
[tado-offline]: https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices
[tado-internet-lost]: https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado
[tado-ratelimit]: https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage
[tado-auth]: https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api
[tado-hk-setup]: https://support.tado.com/en/articles/3387324-how-do-i-set-up-tado-with-apple-homekit
[tado-hk-reset]: https://support.tado.com/en/articles/3387334-how-can-i-reset-the-homekit-configuration-of-the-internet-bridge
[ha-webhook]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/components/webhook/__init__.py
[ha-storage]: https://github.com/home-assistant/core/blob/dev/homeassistant/helpers/storage.py
[ha-backup-const]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/backup/const.py
[ha-recorder-init]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/__init__.py
[ha-recorder-purge]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/recorder/purge.py
[ha-climate]: https://github.com/home-assistant/core/tree/dev/homeassistant/components/climate
[ha-sensor-recorder]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/sensor/recorder.py
[ha-auth-const]: https://raw.githubusercontent.com/home-assistant/core/dev/homeassistant/auth/const.py
[ha-tado-docs]: https://www.home-assistant.io/integrations/tado/
[hk-connection]: https://github.com/home-assistant/core/blob/dev/homeassistant/components/homekit_controller/connection.py
[aiohomekit-pairing]: https://github.com/Jc2k/aiohomekit/blob/main/aiohomekit/controller/ip/pairing.py
[oidc-provider]: https://raw.githubusercontent.com/christiaangoossens/hass-oidc-auth/main/custom_components/auth_oidc/provider.py
[android-geofencing]: https://developer.android.com/develop/sensors-and-location/location/geofencing
[android-power]: https://developer.android.com/topic/performance/power/power-details
[android-autobackup]: https://developer.android.com/identity/data/autobackup
[hk-160136]: https://github.com/home-assistant/core/issues/160136
[hk-102660]: https://github.com/home-assistant/core/issues/102660
[hk-community-auto]: https://community.home-assistant.io/t/tado-via-homekit-controller-no-hvac-mode-auto/252623
[hk-community-803429]: https://community.home-assistant.io/t/strange-problem-with-homekit-controller-tado-radiator-thermostats/803429
[ha-162858]: https://github.com/home-assistant/core/issues/162858
[ha-community-tado-rl]: https://community.home-assistant.io/t/tado-rate-limiting-api-calls/928751?page=2
[basontech]: https://basontech.com/blog/tado-smart-thermostat-in-home-assistant-without-internet-or-cloud-app/
