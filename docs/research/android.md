# Research: Android ([A-10](../design-constraints.md#a-10))

> Research notes for the Android topic. Item 10 below checks assumption A-10. Input for `06-android-app.md`, `07-auth-and-networking.md`, `11-updates-and-versioning.md` and ADR-007/008/009/018. Not a design document.
>
> **Citation convention.** Every claim carries `Status [S#] (Confidence)`. `S#` refers to the numbered **Sources** list at the end; every source was accessed **2026-11-21**. Status is one of **Verified**, **Contradicted** or **Unverified**. Confidence is **High / Medium / Low**. Forum, blog and third-party sources are marked *(secondary)* and lower the confidence. Text marked **Inference** is reasoning from the cited facts, not a sourced fact.

## Summary

As of late 2026 the current Android release is **Android 17 (API 37)**, stable since 16 June 2026. Google Play requires new apps and updates to target **API 36** from 31 August 2026. Play rules do not bind a GitHub/Obtainium app, but they show what "current" means. The Android constraints ([DC-5](../design-constraints.md#dc-5)) can be built with current APIs, with these caveats:

1. **Geofencing API (Google Play services).** Limit 100 geofences per app. Google recommends a radius of at least 100–150 m. Typical alert latency is under 2 min, about 2–3 min under background limits, and up to 6 min when the device has been stationary. There is no native "exit dwell", so it has to be built client-side. Geofences are lost on reboot, app reinstall, app or Play-services data clear, and `GEOFENCE_NOT_AVAILABLE`, and must then be re-registered.
2. **Background location.** This needs `ACCESS_FINE_LOCATION`, plus `ACCESS_BACKGROUND_LOCATION` granted separately on the system Settings page ("Allow all the time", Android 11+). If the user grants only approximate location, geofencing fails.
3. **De-Googled phones** are probably common among Obtainium users. On them the Geofencing API is absent or unreliable: microG lists Geofencing as "None", and on GrapheneOS it works only if sandboxed Play is installed. The AOSP fallback (`LocationManager.addProximityAlert`) is throttled by default to roughly one location check per **30 min** in the background. This is a real gap against [DC-5](../design-constraints.md#dc-5) (see Conflicts C-1).
4. **WorkManager** fits "queue and retry timestamped presence events". It persists work and retries with exponential backoff (default 30 s, minimum 10 s). Doze and standby buckets can delay delivery, which the server-side staleness rule already handles.
5. **WebView auth.** HA tokens held by `home-assistant-js-websocket` in `localStorage` need `setDomStorageEnabled(true)`, which is off by default. **Passkeys/WebAuthn on Authentik inside a WebView** only work with `androidx.webkit` WebAuthn support, Credential Manager and a Digital Asset Links file on the Authentik domain. Without those, passkey login inside the WebView fails (C-4).
6. **New platform constraints since the design constraints were written:** Android 17 targets (API 37) get **local-network permission** (`ACCESS_LOCAL_NETWORK`) when HA resolves to a LAN IP, plus **Certificate Transparency on by default**. **Developer verification** for sideloaded apps has been enforced since 30 Sep 2026, but only for participating stores in BR/ID/SG/TH. A global rollout in 2027 will also cover direct APK and Obtainium installs on certified devices (C-3).
7. **TWA rejection is confirmed:** a TWA needs Digital Asset Links on the origin. The Kotlin WebView wrapper decision stands.

---

## Item 10 — Android

### 10.1 Geofencing API (`GeofencingClient`, Google Play services location)

#### Facts

| Topic | Finding | Status |
|---|---|---|
| Max geofences | "a limit of 100 per app, per device user". Exceeding it returns `GEOFENCE_TOO_MANY_GEOFENCES` (1001). A single `addGeofences()` call accepts at most 5 distinct `PendingIntent`s (`GEOFENCE_TOO_MANY_PENDING_INTENTS`, 1002). | Verified [S1][S3] (High) |
| Recommended radius | "the minimum radius of the geofence should be set between 100 - 150 meters". Wi-Fi location accuracy is usually 20–50 m. Without Wi-Fi (for example rural driving) accuracy "can be as large as several hundred meters to several kilometers", so use larger radii there. A larger radius for places like home reduces how often the service checks. | Verified [S1] (High) |
| Location source | "On most devices, the geofence service uses only network location for geofence triggering". Having Wi-Fi off can mean geofence alerts never arrive, depending on radius, device and Android version. Wi-Fi scan-only mode helps. With no data connection, alerts might not be generated. | Verified [S1] (High) |
| Latency | "Usually the latency is less than 2 minutes, even less when the device has been moving." Under Background Location Limits (Android 8+) it averages about 2–3 min, and can reach about 6 min if the device was stationary for a long time. Android 8 background limits apply to all apps on Android 8+, regardless of targetSdk. | Verified [S1][S4] (High) |
| `setNotificationResponsiveness(ms)` | Default 0. Bigger values (for example 5 min) "can save power significantly". Small values don't guarantee faster alerts. | Verified [S1][S2] (High) |
| Transitions | `ENTER`, `EXIT`, `DWELL`. `setLoiteringDelay(ms)` applies only when the transition types include DWELL, and fires after the device has been inside for that long (for example 300 000 ms). There is **no exit-dwell** transition. | Verified [S1][S2] (High) |
| Initial trigger | `INITIAL_TRIGGER_ENTER` fires ENTER if the device is already inside when the fence is added. `INITIAL_TRIGGER_DWELL` is suggested to reduce "alert spam". | Verified [S1] (High) |
| Expiration | `setExpirationDuration`: "By default the geofence will never expire". Use `NEVER_EXPIRE` or omit it. | Verified [S2] (High) |
| `PendingIntent` flags | The official sample uses `FLAG_UPDATE_CURRENT`, plus `FLAG_MUTABLE` on Android 12 (S)+: "Starting on Android S+ the pending intent has to be mutable." The intent must be explicit (targeting the app's own receiver class). Android 14 throws if a *mutable* `PendingIntent` wraps an implicit intent. | Verified [S1][S33] (High) |
| Handler | A `BroadcastReceiver` is recommended. Don't start an activity from the transition. | Verified [S1] (High) |
| Restored automatically | After a Play services upgrade, after Play services is killed and restarted, and after the location process crashes. | Verified [S1] (High) |
| Must re-register | After **device reboot** (listen for boot completed), app uninstall and reinstall, **app data cleared**, **Google Play services data cleared**, and after receiving **`GEOFENCE_NOT_AVAILABLE`** ("typically happens after NLP … is disabled"). | Verified [S1] (High) |
| `GEOFENCE_NOT_AVAILABLE` (1000) | Returned when device location is off or, on Android 9+, when "Location Accuracy" is off. | Verified [S3] (High) |
| Other errors | `GEOFENCE_INSUFFICIENT_LOCATION_PERMISSION` (1004) and `GEOFENCE_REQUEST_TOO_FREQUENT` (1005, adding geofences too often). | Verified [S3] (High) |
| Permissions | `ACCESS_FINE_LOCATION`, plus `ACCESS_BACKGROUND_LOCATION` when targeting API 29+. | Verified [S1] (High) |
| Battery Saver | Since Android 12, `PowerManager.getLocationPowerSaveMode()` reports the OEM's Battery Saver location policy. The modes are `NO_CHANGE`, `GPS_DISABLED_WHEN_SCREEN_OFF`, `ALL_DISABLED_WHEN_SCREEN_OFF`, `FOREGROUND_ONLY` and `THROTTLE_REQUESTS_WHEN_SCREEN_OFF`. Under `ALL_DISABLED_WHEN_SCREEN_OFF` or `FOREGROUND_ONLY`, background geofencing would be expected to stop while Battery Saver is on and the screen is off. | Verified (modes) [S35][S5] (High). Effect on Play-services geofencing specifically: **Unverified** (Medium) |
| Doze | Doze "doesn't perform Wi-Fi scans" and suspends network access. Because geofencing relies mainly on network/Wi-Fi location, alerts can be delayed while the device is stationary in Doze. Deep Doze requires the device to be stationary, which is rarely true while travelling home. | Verified (Doze rules) [S27] (High). Effect on geofencing: **Inference** (Medium) |
| HA Companion precedent | The official HA Companion app uses Google's location service for zone geofences (100-geofence limit). Its "minimal" (no Play services) flavor has **no location tracking for presence**. | Verified [S16][S17] (High) |

#### Implications for the two rings (approach 2–5 km, home ~100–300 m)

- **Home ring.** Google recommends at least 100–150 m and network-location accuracy is about 50 m, so **150–300 m is the sensible range** and 100 m sits at the edge. Recommend a default of 200 m [S1]. *(Recommendation, Medium.)*
- **Approach ring (2–5 km).** A large radius is fine for accuracy. The rural guidance even says to use larger radii [S1]. The catch is **lead time**: with 2–3 min average alert latency (up to about 6 min) [S1], a 2 km ring at urban driving speed may fire only a few minutes before arrival. **Inference:** for meaningful preheat the approach radius should be configurable well beyond 5 km, and the control logic should treat approach as "best effort". → Flag C-2.
- **Re-registration after reboot** fires ENTER again if `INITIAL_TRIGGER_ENTER` is used, so the app should keep the last known in/out state per ring and suppress duplicate events. *(Recommendation.)*
- **Budget:** 2 fences per paired home is far below the 100 limit [S1].

#### Client-side "exit dwell" (no native support)

There is no `EXIT`+loitering combination in the API [S2]. Two complementary patterns:

1. **Delayed confirmation (pseudocode)**
   ```
   on EXIT(home):
       record exit_at = event time (or the fence trigger location's time)
       enqueue unique work "home-exit-confirm" with initialDelay = dwell (e.g. 5–10 min), policy REPLACE
   on ENTER(home):
       cancelUniqueWork("home-exit-confirm")   // jitter: no event sent
   worker runs:
       if still outside (last state == out): queue "exit" event {occurred_at: exit_at, confirmed_at: now}
   ```
   `setInitialDelay` and unique work with `REPLACE` / `cancelUniqueWork` are standard WorkManager features [S22][S23]. **Caveat:** in Doze, jobs are deferred to a maintenance window [S27], so the effective dwell can be longer than configured. For away logic that is acceptable (late "away" is safer than a false one). `AlarmManager.setAndAllowWhileIdle` fires in Doze but at most once per 9 min per app [S27].
2. **Hysteresis fences.** Use a smaller "enter-home" fence (for example 150 m) and a larger "exit-home" fence (for example 300–500 m), and send `exit` only on EXIT of the larger fence. Built only from documented ENTER/EXIT semantics [S1]. *(Recommendation.)*

#### Dependency on Google Play services and de-Googled ROMs

| Environment | Geofencing API availability | Status |
|---|---|---|
| Stock Android with Play services | Available | Verified [S1] (High) |
| **GrapheneOS + sandboxed Google Play** | Play location requests are "by default … rerouted to a reimplementation of the Play geolocation service provided by GrapheneOS". The guide doesn't say whether `GeofencingClient` is part of that reimplementation. GrapheneOS's own network location is opt-in (Apple's service or a GrapheneOS proxy, needs Wi-Fi scanning). | Rerouting: Verified [S14], forum [S21] *(secondary)* (High). Geofencing under rerouting: **Unverified** (Low). Searched the usage guide and forum, no statement found |
| **GrapheneOS without sandboxed Play** | No Play services, so `GeofencingClient` is unavailable. Play APIs are only usable by apps in the same profile as sandboxed Play. | Verified [S14] (Medium) |
| **microG** (LineageOS for microG, /e/OS, etc.) | microG's implementation-status wiki (edited May 2025) lists **Geofencing: "❌ None"** and fused location "✔️ Full". HA forum users on LineageOS + microG report no working location in the Companion app *(secondary)*. | Verified [S15] (High); forum [S80] (Low) |
| **LineageOS without GApps/microG** | No Play services, so `GeofencingClient` is unavailable. | **Inference** from [S1] (High) |

**Alternatives without Play services**

- **`LocationManager.addProximityAlert`** (AOSP, API 1). Fires a `PendingIntent` with `KEY_PROXIMITY_ENTERING` on enter or exit. Needs `ACCESS_FINE_LOCATION` (API 17+). It can miss brief passes and give false fires near the boundary [S18]. In current AOSP, `GeofenceManager` requests updates from `FUSED_PROVIDER` with interval `max(backgroundThrottleProximityAlertInterval, distanceToNearestFence / 100 m/s)`, capped at 2 h [S19]. The throttle default is **30 min** [S20]. Registrations are held in memory only, so they must be re-added after reboot [S19] (**Inference**, Medium). **Result:** background responsiveness of tens of minutes. Workable for a 5 km+ approach ring at best. Poor for the home ring.
- **Foreground service with `location` type, requesting periodic `LocationManager` updates.** Foreground location isn't throttled the same way [S4][S5], but it needs a persistent notification and costs battery. The "never continuous location *sent*" rule ([DC-5](../design-constraints.md#dc-5)) still holds, because positions would stay on device. *(Option, not recommended as default.)*
- **Wi-Fi SSID / connection-based home detection.** HA community users use this as a workaround on Play-free phones *(secondary)* [S17]. It can't provide the approach ring.

**Recommendation.** Keep `GeofencingClient` as the primary engine, as decided. Add a pluggable **"geofence provider" abstraction** with a degraded AOSP provider (`addProximityAlert`). Detect Play-services availability at runtime and show the user which mode is active and its expected latency. Record this as an open question (C-1).

---

### 10.2 Background location permission flow

| Topic | Finding | Status |
|---|---|---|
| Android 10 (API 29) | `ACCESS_BACKGROUND_LOCATION` introduced. Geofencing apps targeting API 29+ must declare and request it. On Android 10 the system dialog offers "Allow all the time". | Verified [S5][S6] (High) |
| Android 11 (API 30)+ | Foreground and background location must be requested **separately**. The dialog no longer offers "Allow all the time", so the user must enable it on a **Settings page**. Use `PackageManager.getBackgroundPermissionOptionLabel()` to show the localised label. If `shouldShowRequestPermissionRationale()` is true, show educational UI that explains why, names the setting, and lets the user decline. The app must keep working if the user declines. | Verified [S6][S7] (High) |
| Precise vs approximate (Android 12, API 31) | Users can grant approximate only. Apps must request `ACCESS_COARSE_LOCATION` whenever they request `FINE`. If only approximate is granted in the foreground, background is approximate too. Approximate accuracy is about 3 km². **Geofencing requires FINE** [S1], so with approximate only, the app must ask the user to upgrade to precise. | Verified [S5][S6][S7] (High) |
| Reminder | On Android 10+ the system shows a notification reminding the user that the app has "all the time" access the first time it uses location in the background. | Verified [S5] (High) |
| POST_NOTIFICATIONS (Android 13, API 33) | Runtime permission. Notifications are **off by default** on fresh installs. An app targeting 13+ chooses when to ask. Foreground-service notices still appear in Task Manager if denied. | Verified [S56] (High) |
| Android 14 (API 34) | Foreground services must declare types. `TileService.startActivityAndCollapse(Intent)` throws, so use the `PendingIntent` overload. Mutable `PendingIntent`s wrapping implicit intents throw. Runtime-registered receivers must declare whether they are exported. Apps targeting below 23 can't be installed. | Verified [S33] (High), except the min-target claim, which is Verified via [S32] summary (Medium) |
| Android 15 (API 35) | Apps targeting **below API 24 can't be installed** (`INSTALL_FAILED_DEPRECATED_SDK_VERSION`). `dataSync` foreground services are limited to 6 h per 24 h. `BOOT_COMPLETED` receivers can't start `dataSync`, `mediaPlayback`, `camera`, `phoneCall` or `mediaProjection` foreground services. TLS 1.0/1.1 disallowed. | Verified [S31][S32] (High/Medium) |
| Android 16 (API 36) | JobScheduler/WorkManager **runtime quotas now apply** also in the active bucket, to jobs started while the app is on top, and to jobs running alongside a foreground service. Predictive back and edge-to-edge are mandatory for 36 targets. Local-network permission is opt-in only. **No geofencing-specific change found.** | Verified [S29][S30] (High) |
| Android 17 (API 37, June 2026) | For targets of 37: **`ACCESS_LOCAL_NETWORK`** runtime permission (NEARBY_DEVICES group) for any TCP/UDP to LAN addresses (RFC1918 / link-local on Wi-Fi or Ethernet; VPN and cellular are excluded). WebView traffic inherits the app's grant. Certificate Transparency on by default. ECH on by default. Widget bitmap memory cap. Android 17 also adds a system location button for session-only precise location. **No change to background location or geofencing found.** | Verified [S8][S10][S11][S12] (High) |
| Play target requirement | From 31 Aug 2026, new apps and updates on Play must target API 36. Not binding outside Play. | Verified [S7] (High) |
| Hibernation / permission auto-reset | Targets of 30+: after "a few months" without use, runtime permissions (including background location) are reset. On 31+ targets the app also can't run jobs or alarms. **Usage includes widget interaction, notification interaction, and "broadcast receivers … receiving an explicit broadcast from an external package"**. Jobs and alarms don't count. Users can turn off "Pause app activity if unused" via `IntentCompat.createManageUnusedAppRestrictionsIntent()`. Geofence transitions arrive as explicit broadcasts from Play services, so they likely count as usage (**Inference**, Medium). | Verified [S34] (High) |
| Restricted standby bucket | Apps **granted `ACCESS_BACKGROUND_LOCATION`** and apps with **active widgets** are exempt from the Restricted bucket. | Verified [S26] (High) |
| Battery optimisation exemption | `ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` needs the `REQUEST_IGNORE_BATTERY_OPTIMIZATIONS` permission. The docs say "most applications should *not* use this". The Play **policy** restricts direct requests to listed use cases (task automation and safety are "acceptable"). That is Play policy only. **Outside Play there's no store reviewer**, and the API works the same. Exempt apps can use the network and partial wakelocks during Doze. `ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS` opens the list without the permission. | Verified [S27][S36] (High). "Fine outside Play": **Inference** (High) |
| OEM battery killers | Samsung ("Never sleeping apps"), OnePlus (advanced optimisation, settings reset after firmware updates), Xiaomi (autostart off by default) and others kill background apps beyond AOSP rules *(secondary)*. | Verified secondary [S37] (Medium) |

**Recommended permission sequence** *(Recommendation)*. Ask in context, one step per screen:

1. Fine + coarse location, while in use.
2. Explain, then "Allow all the time" in Settings, using `getBackgroundPermissionOptionLabel()`.
3. If only approximate was granted, ask to upgrade to precise.
4. Notifications (13+).
5. Optional: battery-optimisation exemption and "Pause app activity if unused" off.
6. A per-OEM help link (dontkillmyapp).

Show a status checklist screen with the live state of each item, plus Location Accuracy and Wi-Fi scanning, because `GEOFENCE_NOT_AVAILABLE` follows from those [S3].

---

### 10.3 WorkManager

| Topic | Finding | Status |
|---|---|---|
| One-time + network constraint | `OneTimeWorkRequest` with `Constraints.setRequiredNetworkType(CONNECTED)`. If a constraint becomes unmet while running, the worker stops and retries later. On 34+ targets, JobScheduler network constraints need `ACCESS_NETWORK_STATE`, which WorkManager uses. | Verified [S22][S33] (High) |
| Backoff | Default `EXPONENTIAL`, 30 s (`DEFAULT_BACKOFF_DELAY_MILLIS = 30000`). Minimum 10 s (`MIN_BACKOFF_MILLIS`). `LINEAR` is also available. Delays are inexact but never below the initial delay. `MAX_BACKOFF_MILLIS` exists, but the page shows no value. The commonly cited value is 5 h, but only from a third-party page. | Verified [S22][S24] (High). Max = 5 h: **Unverified** (Medium) |
| Expedited (`setExpedited`) | WorkManager 2.7+. Uses a quota by standby bucket: Active 30 min/24 h, Working set 15, Frequent 10, Rare 10, Restricted 5. `OutOfQuotaPolicy.RUN_AS_NON_EXPEDITED_WORK_REQUEST` or `DROP_WORK_REQUEST`. Before Android 12 it may run as a foreground service, so implement `getForegroundInfo()`. On 12+ it is an expedited job. Power restrictions are "less likely" to affect it. | Verified [S22][S25] (High) |
| FGS restrictions (Android 12+) | Apps targeting 12+ can't start foreground services from the background except in special cases. Use expedited work instead. | Verified [S7][S22] (High) |
| Unique work / ordering | `enqueueUniqueWork(name, policy, request)` with `REPLACE`, `KEEP`, `APPEND` or `APPEND_OR_REPLACE`. Under `APPEND`, a failed or cancelled prerequisite also fails or cancels later work. `APPEND_OR_REPLACE` runs regardless. Cancel by name, tag or id. | Verified [S23] (High) |
| Persistence | Work is stored and survives reboot (WorkManager is "persistent" work). After hibernation exit, WorkManager reschedules automatically. | Verified [S34] (Medium: the hibernation page explicitly recommends WorkManager for rescheduling) |
| Execution limits | 10-min execution deadline per run, then stopped and retried. Doze defers jobs to maintenance windows (WorkManager tasks don't run in Doze). Bucket limits for regular jobs: Active 20 min per 60 min, Working set 10 min per 4 h, Frequent 10 min per 12 h, Rare 10 min per 24 h, Restricted once per day. **Network is "Disabled" in the Rare and Restricted buckets.** Charging lifts most limits. | Verified [S23][S25][S27] (High) |
| From a geofence `BroadcastReceiver` | `onReceive` runs on the main thread and must return quickly. `goAsync()` allows moving work off-thread but should finish "under 10 seconds". For longer work, schedule a job (WorkManager). The process may be killed right after `onReceive`. | Verified [S28] (High) |

**Fit for "queue and retry timestamped presence events; never queue control commands"** *(assessment)*:

- **Good fit.** Persisted, retried, network-constrained. Use **expedited** for the first attempt, with `RUN_AS_NON_EXPEDITED_WORK_REQUEST` as fallback.
- Use **one unique chain per device** (`APPEND_OR_REPLACE`) so events keep their order and a single failure doesn't poison later ones. Each event carries `occurred_at` and a monotonic sequence number, and the server drops stale events, as [DC-5](../design-constraints.md#dc-5) already says.
- **Delivery latency is unbounded** in Doze and in the Rare bucket [S25][S27]. That is exactly why server-side staleness thresholds are needed (owned by `09-control-logic.md`).
- **Control commands** (QS tile Boost/Away, widget, notification "Resume") should be sent **synchronously while the user is present**, from a short foreground action or an expedited job **with `DROP_WORK_REQUEST` and no retry**. Show failure to the user. That matches "never queue control commands". *(Recommendation.)*
- The `ACCESS_BACKGROUND_LOCATION` grant keeps the app out of the Restricted bucket [S26], but the Rare bucket (network disabled) is still possible if the app is rarely opened [S25][S26]. A placed widget doesn't by itself change the bucket (**Unverified**).

---

### 10.4 WebView auth and session persistence

| Topic | Finding | Status |
|---|---|---|
| Cookies | `CookieManager` accepts cookies by default. `flush()` "Ensures all cookies currently accessible through the getCookie API are written to persistent storage" (blocking I/O). Third-party cookies are off by default for API 21+ targets. `removeSessionCookies` removes cookies without expiry. | Verified [S38] (High) |
| DOM storage | `setDomStorageEnabled`: "The default value is `false`." It must be enabled for `localStorage`. JavaScript is also off by default. `setDatabaseEnabled` (WebSQL) is deprecated in API 35. `setAllowFileAccess` defaults to false for API 30+ targets. Mixed content is never allowed for API 21+ targets. | Verified [S39] (High) |
| localStorage persistence across restarts | Not stated explicitly in the docs. Chromium WebView stores it in the app's private data directory. It persists until app data is cleared or `WebStorage.deleteAllData()` is called. | **Unverified** from primary docs (Medium: widely relied upon) |
| HAWS token storage | `home-assistant-js-websocket`'s `getAuth()` takes app-supplied `saveTokens`/`loadTokens` callbacks. Where tokens are stored is the web app's choice (typically `localStorage`). | Verified [S40] (High) |
| HA "external auth" pattern | HA's own frontend can run with `?external_auth=1`. It then asks the native app for access tokens through `window.externalAppV2` (Android, recommended, needs WebView **message-listener** support) or `window.externalApp`, via `getExternalAuth` / `revokeExternalAuth` callbacks. The Companion apps use this to "keep the login itself". | Verified [S41] (High) |
| `auth_oidc` login | Callback URL is `<HA URL>/auth/oidc/callback`. "You should automatically be sent to the OIDC login page(s) if you open Home Assistant (web or app)." | Verified [S46] (Medium: the README is short) |
| Google sign-in in WebView | Google blocks its OAuth endpoint in embedded WebViews (`disallowed_useragent`). Only relevant if Authentik federates to Google. | Verified [S45] (High) |
| Passkeys/WebAuthn in WebView | Supported only via `androidx.webkit` ≥ 1.12.0: `WebViewFeature.WEB_AUTHENTICATION` plus `WebSettingsCompat.setWebAuthenticationSupport(…, WEB_AUTHENTICATION_SUPPORT_FOR_APP)`, which bridges to **Credential Manager**. The sample also adds `credentials-play-services-auth`. It **requires Digital Asset Links (`assetlinks.json`) on the relying-party domain**, so it "can't be used with external or third-party IdPs". No Conditional UI. Cookies aren't shared with Chrome. | Verified [S42][S43] (High) |
| Auth Tab / Custom Tabs | Google recommends **Auth Tab** (Chrome 137+, `androidx.browser` 1.9.0) for OAuth/OIDC IdPs. It redirects back via a custom scheme (no DAL) or an https URL (DAL required), and falls back to a Custom Tab on other browsers. Follow RFC 8252: PKCE, `state`, `nonce`. | Verified [S43][S44] (High) |
| Navigation control | `shouldOverrideUrlLoading(WebView, WebResourceRequest)`: return `true` to abort, `false` to continue. It is **not** called for `loadUrl()` navigations or **POST** requests. Don't call `loadUrl` with the same URL. Google advises allow-listing scheme and host and opening other links in the browser. | Verified [S47][S48] (High) |
| TLS errors | `onReceivedSslError`: "should always call `SslErrorHandler#cancel()` and never proceed". Don't prompt the user. | Verified [S47] (High) |
| JS bridge | `addJavascriptInterface` injects into **every frame** with no origin check. `WebViewCompat.addWebMessageListener(webView, name, allowedOriginRules, listener)` (feature `WEB_MESSAGE_LISTENER`) restricts the bridge to allowed origins. With `postMessage`, never use `*` as the target origin. | Verified [S48][S49] (High) |
| File chooser | Default behaviour: "WebView will cancel all file requests". The app must override `WebChromeClient.onShowFileChooser` (needed for JSON import). | Verified [S50] (High) |
| Other WebView defaults | `onPermissionRequest` is denied if not overridden. `onCreateWindow` returns false by default. | Verified [S50] (High) |
| Service workers | `ServiceWorkerController` (API 24+) manages service workers in WebView. Optional `ServiceWorkerClient.shouldInterceptRequest`. | Verified [S51] (High). Full SW cache behaviour parity with Chrome: **Unverified** (Medium) |
| WebView updates | The WebView provider is updatable and selectable from Android 7 (`WebViewCompat.getCurrentWebViewPackage`). Safe Browsing on by default. Handle `onRenderProcessGone`. Opt out of metrics via `android.webkit.WebView.MetricsOptOut`. | Verified [S52] (High) |

**Implications** *(Inference / Recommendation)*

- An HA OAuth login done entirely **inside the WebView** (HA login page → `auth_oidc` → Authentik → back to HA → the PWA's `redirect_uri`) works for password/TOTP flows. The resulting HAWS tokens sit in WebView `localStorage`, provided DOM storage is enabled. The navigation allow-list must include the **Authentik origin**, otherwise the redirect breaks. Keep everything else in the system browser.
- **Passkeys on Authentik inside the WebView** need the user to host an `assetlinks.json` for this app's package and signing certificate on their Authentik domain, plus Credential Manager (which pulls `play-services-auth`, a Play-services dependency). An alternative is to do the login in **Auth Tab/Custom Tab**. But tokens obtained there land in the browser's storage, not the WebView's, so the app would need a native token handover. The HA **external-auth** bridge [S41] is an existing pattern for that, but it adds native token storage. → Flag C-4.
- Call `CookieManager.flush()` in `onPause` so session cookies (Authentik) survive process death. *(Recommendation, Medium.)*

---

### 10.5 Quick Settings tile

| Topic | Finding | Status |
|---|---|---|
| Basics | `TileService` declared with `BIND_QUICK_SETTINGS_TILE` and the `QS_TILE` intent filter. Label up to 18 chars. 24 dp white vector icon. Google recommends at most 2 tiles per app. | Verified [S53] (High) |
| Active mode | `META_DATA_ACTIVE_TILE=true`. Bound only for add/remove, taps, or when the app calls `TileService.requestListeningState()`. In active mode the app can update the tile "exactly once" before `onStopListening`. "Recommended". | Verified [S53] (High) |
| Toggleable | `TOGGLEABLE_TILE` metadata for two-state switches. | Verified [S53] (High) |
| Launch activity | `startActivityAndCollapse(PendingIntent)`. The Intent overload throws for 34+ targets. | Verified [S33][S53] (High) |
| Locked device | Check `isSecure()`, and use `unlockAndRun()` for unsafe actions. | Verified [S53] (High) |
| Add prompt | `StatusBarManager.requestAddTileService()` (Android 13+). The system may stop showing it after repeated denials. | Verified [S53] (High) |

**Implications** *(Recommendation)*. Boost/Away are control commands, so: on tap, use `unlockAndRun` if the device is secure, then a direct HTTPS call (expedited, no retry). Update the tile state from the server response. Show `STATE_UNAVAILABLE` when offline. Ask the user to add the tile right after pairing.

---

### 10.6 Home screen widget

| Topic | Finding | Status |
|---|---|---|
| `updatePeriodMillis` | Values below 30 min aren't supported (0 disables periodic updates). For custom frequencies use WorkManager, which is also subject to bucket limits. | Verified [S54] (High) |
| Event-driven updates | `AppWidgetManager.updateAppWidget` can be called from anywhere in the app's UID: from an activity, a receiver, or a worker. Clicks use `PendingIntent`s, and `FLAG_RECEIVER_FOREGROUND` raises broadcast priority. Receivers get 10 s before ANR, so use `goAsync` or WorkManager. | Verified [S54] (High) |
| Glance | Jetpack Glance builds widgets with Compose-style APIs on the Compose runtime. "In active development". Not interoperable with regular Compose UI. | Verified [S55] (High) |
| Android 17 | For 37+ targets, a `RemoteViews` bitmap memory cap (6 × width × height bytes). Updates that exceed it throw. | Verified [S10] (High) |
| Side benefits | Widget interaction counts as usage against hibernation. Active widgets exempt the app from the Restricted bucket. | Verified [S34][S26] (High) |

**Implications** *(Recommendation)*. Glance or classic `AppWidgetProvider` both work. Show last-known state with a timestamp. Refresh on app open, after any control command, after a delivered presence event, and on an optional WorkManager periodic job (≥15 min [S22]). Don't rely on `updatePeriodMillis` for freshness.

---

### 10.7 Notifications

| Topic | Finding | Status |
|---|---|---|
| Channels | Required since Android 8. Interruption properties are set per channel. | Verified [S7] (High) |
| Permission | `POST_NOTIFICATIONS` on 13+, off by default for new installs. | Verified [S56] (High) |
| Action buttons | Must not use notification **trampolines** (starting an activity from a service or receiver on tap) on 12+ targets. Use an activity `PendingIntent` directly, or a broadcast that does background work only. | Verified [S7] (High) |
| Without FCM | Doze and App Standby suspend network for normal apps. Google's answer is FCM, which requires Play services and a Firebase project. | Verified [S27] (High) |

**Options for server-to-phone events while backgrounded** (decision not changed; constraints only):

| Option | How | Constraints | Status |
|---|---|---|---|
| A. No push | Notifications only while the app/WebView is open (from WebSocket state). | Simplest. Misses "window open" alerts when closed. | **Inference** |
| B. Persistent WebSocket + foreground service | Like HA Companion "Persistent Connection", which needs a persistent notification and costs battery. Companion recommends "Always" for its minimal flavor, plus background (battery) access. | Foreground-service type: `dataSync` is limited to 6 h/24 h on 35+ targets and can't start from `BOOT_COMPLETED` [S31]. `remoteMessaging` is described as "Transfer text messages from one device to another" [S57]. `specialUse` must justify itself (Play-reviewed only). Choosing a type is a design risk. | Verified [S57][S58][S31] (High) |
| C. UnifiedPush (ntfy, Sunup, NextPush …) | The app server posts to the user's chosen distributor, which wakes the app. "Works on de-Googled Android devices". | User must install a distributor app. The integration needs a UnifiedPush/Web-Push sender. HA has no built-in UnifiedPush sender (**Unverified**, not searched in depth). | Verified [S59] (Medium) |
| D. FCM | Firebase project, Play services, `RemoteNotification` messages wake the app in Doze. | Doesn't work on de-Googled phones. The self-hoster must own a Firebase project, or the developer must run a relay (HA Companion uses a relay; not researched here). | Verified [S27] (High) |

*(Recommendation.)* Offer A by default and C as an opt-in. Avoid B unless a suitable foreground-service type is confirmed. Leave the final choice as an open question for `06-android-app.md`.

---

### 10.8 QR scanning without heavy GMS dependency

| Option | Facts | Status |
|---|---|---|
| ML Kit **bundled** (`com.google.mlkit:barcode-scanning`) | Model statically linked (about +2.4 MB), available immediately. ML Kit collects diagnostic and usage data (device info, package, performance, per-installation ids), **including bundled features**, with no general opt-out documented. Whether it runs without Play services isn't stated. Proprietary. | Verified [S60][S62] (High). Runs without GMS: **Unverified** (Medium) |
| ML Kit **unbundled** (`play-services-mlkit-barcode-scanning`) | About +200 KB. Model downloaded via Play services, so it doesn't work without them. | Verified [S60] (High) |
| **Google code scanner** (`play-services-code-scanner`) | Scanning delegated to Play services. No camera permission needed. Module downloaded before first use. minSdk 23. | Verified [S61] (High) |
| **ZXing** (`zxing:core`) + `zxing-android-embedded` | Apache-licensed and fully on device. `zxing` is "in maintenance mode". `zxing-android-embedded` 4.3.0 needs API 24+ by default (core 3.4.x). | Verified [S63][S64] (High) |
| CameraX + ZXing core analyser | CameraX is Jetpack (AOSP-based). An analyser decodes frames with `zxing:core`. Combination not separately verified. | **Inference** (Medium) |

*(Recommendation.)* Use **ZXing core**, embedded or behind CameraX, as the default, because it has no GMS dependency and no telemetry. Optionally use Google code scanner when Play services are present, for the no-camera-permission UX. Always offer manual entry of URL + webhook ID/secret as a fallback, since the QR only carries those values.

---

### 10.9 Secure storage of the webhook secret

| Topic | Finding | Status |
|---|---|---|
| Jetpack Security Crypto | `security-crypto` 1.1.0-alpha07 (Apr 2025) and 1.1.0 stable (30 Jul 2025): "Deprecated all APIs in favour of existing platform APIs and direct use of Android Keystore". This covers `EncryptedSharedPreferences`, `EncryptedFile` and `MasterKey`. | Verified [S65] (High) |
| Android Keystore | Key material never enters the app process. It can be bound to TEE or StrongBox, and is non-exportable. Supports `Mac` (HMAC) among others. Keys can require user authentication. Android 17 adds per-app key count limits (50 000 for 37+ targets), irrelevant here. | Verified [S66][S9] (High) |
| Backup | Auto Backup (on by default, `allowBackup=true`) includes shared prefs, files and databases, but excludes `cache`, `code_cache` and `no_backup`. For 31+ targets use `dataExtractionRules` with `<cloud-backup>` and `<device-transfer>`, plus `fullBackupContent` for ≤ Android 11. On some OEMs `allowBackup=false` doesn't stop device-to-device transfer on 12+. | Verified [S67] (High) |
| Recommended replacement | Google's notes point to the platform Keystore. Tink + DataStore is a common community replacement, but this page doesn't name it. | Keystore: Verified [S65] (High). Tink/DataStore as "official" replacement: **Unverified** (Low) |

*(Recommendation.)* Import the per-device HMAC secret **into Android Keystore as an HMAC-SHA256 key** (purpose SIGN). The app then never stores the raw secret, and the key is non-exportable and not backed up. Keep the webhook ID and base URL in DataStore or SharedPreferences. **Exclude** pairing data from cloud backup and device transfer in `dataExtractionRules` and `fullBackupContent`, or keep it in `noBackupFilesDir`. Restoring a backup onto a new phone must require re-pairing (new secret), which matches per-device revoke. Whether Keystore supports *importing* an HMAC key on all API levels in scope: **Unverified** in detail (Medium). Fallback: an AES-GCM Keystore key that encrypts the secret at rest.

---

### 10.10 Network security

| Topic | Finding | Status |
|---|---|---|
| Cleartext | Disabled by default for API 28+ targets. Opt in per domain via the network security config (NSC). Android 17 announces a future **deprecation of `usesCleartextTraffic`** in favour of NSC. Android 17 adds an implicit localhost config. | Verified [S12][S9] (High) |
| User-installed CAs | Since API 24, apps trust only system CAs by default. Trust user CAs with `<certificates src="user"/>` in NSC trust anchors, or bundle a CA (`@raw/...`, not practical for an app shared by many self-hosters). | Verified [S12] (High) |
| WebView and NSC trust anchors | Not stated in the primary docs. The **HA Companion app** (WebView-based) ships a `base-config` trusting `system` + `user` CAs, and cleartext permitted. | **Unverified** from primary docs. Precedent: Verified [S13] (Medium) |
| Certificate Transparency | Available from Android 16 (opt-in). **On by default for API 37+ targets**. CT verification is skipped when trust anchors are `user` or inline. Opt-out per domain or globally. | Verified [S12][S10] (High) |
| ECH | Enabled by default for 37+ targets if the network library supports it. `<domainEncryption>` controls it. | Verified [S12][S10] (High) |
| Pinning | `pin-set` with SHA-256 SPKI pins. Always include a backup pin. Optional expiration. Without a backup pin, a key or CA change bricks connectivity until an app update. | Verified [S12] (High) |
| Local network (Android 17) | For 37+ targets, any connection to RFC1918, link-local or CGNAT addresses on Wi-Fi/Ethernet, or to `.local` names, needs `ACCESS_LOCAL_NETWORK`. VPN interfaces are excluded. WebView inherits the grant. Below 37 it is implicitly granted. | Verified [S11][S30] (High) |

*(Recommendations.)*

- **No pinning.** Each user's HA has a different, often Let's Encrypt-rotated, certificate, so pins can't be shipped in the APK.
- Trust **system + user** CAs so self-hosters with a private CA can install their root on the phone.
- Permit cleartext only if the design explicitly allows `http://` LAN URLs. Otherwise require HTTPS, since [DC-6](../design-constraints.md#dc-6) says HA is public.
- When targeting 37: declare and request `ACCESS_LOCAL_NETWORK` only if the paired base URL resolves to a private address (split-horizon DNS or a LAN URL). Handle denial with a clear error (TCP to LAN times out [S11]).
- A private CA via user trust anchors disables CT automatically [S12].

---

### 10.11 Obtainium compatibility and sideloading rules

**Obtainium**

| Topic | Finding | Status |
|---|---|---|
| Sources | GitHub, GitLab, Codeberg/Forgejo, F-Droid, IzzyOnDroid and others. Direct APK links and HTML scraping. | Verified [S68] (High) |
| Version detection | Compares Android's `versionName` with the source version string only if both match a "standard" format (`x.y.z` / `x.y`). It can strip a leading `v` or suffixes like `-beta` from the *source* string, never from the OS-reported version. Otherwise version detection is disabled. Options: "Use Version Code as OS Version" and "Release Date as Version". | Verified [S69] (High) |
| APK selection | Regex filters narrow multiple APKs. **Silent background updates need the filters to reduce the choice to exactly one APK.** A global APK filter regex setting exists. | Verified [S69][S70] (High) |
| Silent updates | Need Android 12+, a "recent target API level", the app originally installed by Obtainium, and background updates enabled. Best effort. | Verified [S69] (High). Exact targetSdk threshold: **Unverified** (Medium) |
| GitHub options | "Verify Latest Tag" (uses the release marked latest), "Use Latest Asset Date as Release Date", sort methods, Personal Access Token for rate limits. | Verified [S70] (High) |
| Update checks | WorkManager by default, or an optional foreground service. Can be limited to Wi-Fi or charging. | Verified [S69] (High) |
| Hibernation | Third-party installer apps are exempt from hibernation. | Verified [S34] (High) |

**Android install rules relevant to sideloading**

| Rule | Finding | Status |
|---|---|---|
| Signing | An update installs only if its certificate matches the installed version. A different key needs a different package name. A lost key means no more updates. Key validity of 25+ years is recommended. Play-only key upgrade doesn't apply here. | Verified [S72] (High) |
| versionCode | Must increase. The system blocks downgrades. | Verified [S71] (High) |
| Minimum targetSdk | Android 14 blocks installs of apps targeting below 23. Android 15 blocks below 24. No further raise found for 16 or 17. | Verified [S32] (Medium); 16/17: no change found in [S29][S9] (Medium) |

**Android developer verification (sideloaded apps)**

| Topic | Finding (official FAQ, entries updated up to 10 Nov 2026) | Status |
|---|---|---|
| Scope | Applies to **certified Android devices running Android 8+**, enforced via Google Play services. | Verified [S73] (High) |
| Timeline | Enforcement began **30 Sep 2026**, only for apps from **participating stores** in Brazil, Indonesia, Singapore and Thailand. "If users sideload your app directly, these new verification requirements won't apply to your app yet." **Global rollout in 2027.** | Verified [S73] (High) |
| Account types | **Limited distribution**: no ID, no fee, "up to 20 specific devices" for testing and personal use. **Full distribution**: $25 and identity verification (D-U-N-S for organisations). Package names and signing keys are registered in the Android Developer Console (API available for CI). Multiple keys per package allowed. A lost key means the package can't be registered. | Verified [S73] (High) |
| Advanced flow (users) | Since **Aug 2026**: enable developer options, confirm no coaching, restart and reauthenticate, **24 h wait**, then biometric/PIN. Allowed for 7 days or indefinitely. Updates to unregistered apps **fail** if the advanced flow is later disabled. **ADB is exempt.** Developer options needn't stay on. | Verified [S73] (High) |
| Non-certified devices | The FAQ talks only about certified devices. GrapheneOS and most custom ROMs aren't Play-certified, so the checks presumably don't run there. | **Inference** (Medium) |

**Impact.** Until the 2027 global rollout, GitHub/Obtainium installs are unaffected. After it, users on certified devices need either (a) the developer to register the package and signing key (limited account: max 20 devices; full account: $25 + ID), or (b) each user to enable the advanced flow. → Flag C-3.

**Release checklist** *(Recommendation)*:

- One universal APK per release (or a filter-friendly naming such as `<project>-<version>-universal.apk`) attached to a GitHub Release.
- Tag `vX.Y.Z` equal to `versionName` `X.Y.Z`.
- Strictly increasing `versionCode`.
- A single long-lived signing key, backed up offline and kept out of CI logs. Publish its SHA-256 fingerprint in the README.
- Mark the release "latest". Avoid pre-releases for stable builds.
- Target the current API level (36 now; 37 once LNP/CT handling is in place).

---

### 10.12 Alternatives and context

| Topic | Finding | Status |
|---|---|---|
| TWA needs Digital Asset Links | TWA trust "is verified using Digital Asset Links". Content is rendered by the user's browser (Chrome 72+), and the host app can't access cookies or localStorage. | Verified [S75] (High). **Confirms the rejection reason in [DC-5](../design-constraints.md#dc-5).** |
| Capacitor | v8 docs current (v9 "next"). minSdk 24. Uses the Android System WebView. Native plugins in Java/Kotlin. Managed via Android Studio. **`server.url` (load an external URL) is "not intended for use in production"**, and so is `allowNavigation`. Capacitor's model is bundled local assets. | Verified [S76][S77] (High) |
| Comparison *(assessment)* | The web UI is served by each user's own HA, so the app must load a **remote, user-specific origin**. Capacitor's production model is bundled assets, and its remote-URL option is officially dev-only, so it is a poor fit. A plain Kotlin WebView (with `androidx.webkit`) gives full control of origin allow-listing, `addWebMessageListener`, WebAuthn, file chooser and NSC. **Supports the brief's choice.** | **Inference** (High) |
| HA Companion already does zone presence | Zone-based geofences via Google's location service (100-zone limit). The minimal flavor has no location presence. **Context only, the decision stands.** | Verified [S16][S17] (High) |

---

## Conflicts with the design constraints

Decisions are unchanged. Each item gives evidence and a recommendation (`OQ-TBD`).

**C-1: [DC-5](../design-constraints.md#dc-5) "Geofencing with Android's Geofencing API" vs the Obtainium / de-Googled audience.**
- *Evidence:* `GeofencingClient` is Play-services-only [S1]. microG: Geofencing "None" [S15]. GrapheneOS: Play APIs only with sandboxed Play, and geofencing under its rerouting is unverified [S14]. HA's own minimal flavor drops location presence [S17]. The AOSP fallback `addProximityAlert` is throttled to about 30 min in the background by default [S19][S20].
- *Recommendation:* Keep the decision. Add a **geofence-provider abstraction** with a documented **degraded mode** (AOSP proximity alerts; optional foreground-service location for users who accept a persistent notification). Detect Play services at runtime and show the active mode and expected latency. Record as `OQ-TBD: geofencing on devices without Google Play services`.

**C-2: [DC-5](../design-constraints.md#dc-5) approach ring "roughly 2–5 km" vs geofence latency (flag, not a contradiction).**
- *Evidence:* Typical latency is under 2 min, about 2–3 min under background limits, up to 6 min [S1]. Doze and network location reduce precision [S1][S27].
- *Recommendation:* Keep "configurable". Allow larger radii (for example up to 10–20 km) and document that approach-triggered preheat is best effort, with only a few minutes of lead at 2 km. `09-control-logic.md` should cancel the preheat if no home ENTER follows within N minutes. `OQ-TBD: default approach radius`.

**C-3: [DC-5](../design-constraints.md#dc-5) "GitHub Releases + Obtainium, no Play Store requirement" vs Android developer verification (2027).**
- *Evidence:* Global rollout in 2027 for certified devices. Unregistered apps then need the advanced flow (24 h wait) or ADB, and updates fail if the advanced flow is disabled [S73].
- *Recommendation:* Keep the decision. Plan to **register the package name and signing key** in the Android Developer Console before 2027. A limited account (≤20 devices, free, no ID) suits a single household. A full account ($25 + ID) is needed for wider sharing. Otherwise document the advanced-flow steps. Note the one-way limited → full migration [S73]. `OQ-TBD: developer verification account type`.

**C-4: [DC-6](../design-constraints.md#dc-6) "Authentik via `auth_oidc` … tokens keep working for the web UI and WebView" vs passkeys in WebView.**
- *Evidence:* WebAuthn in WebView needs `setWebAuthenticationSupport` + Credential Manager + `assetlinks.json` on the relying-party (Authentik) domain [S42][S43]. Google recommends Auth Tab for OIDC IdPs [S43][S44].
- *Recommendation:* Keep the decision (in-WebView login works for password/TOTP). Document that **passkey login inside the app needs the user to publish `assetlinks.json` on the Authentik host**, or to use a browser login with a native token handover (for example the HA external-auth pattern [S41]). `OQ-TBD: Authentik passkeys in the Android WebView`.

**C-5: [DC-6](../design-constraints.md#dc-6) "App needs only base URL + webhook secret" vs Android 17 local-network permission (flag).**
- *Evidence:* For 37+ targets, LAN-address connections need `ACCESS_LOCAL_NETWORK`. This includes WebView traffic and split-horizon DNS resolving HA to RFC1918 [S11].
- *Recommendation:* The decision stands, because the data needed is unchanged. Add a conditional runtime permission, or stay on API 36 until handled. `OQ-TBD: targetSdk 37 and local network access`.

No contradiction found for: TWA rejection (confirmed [S75]), WorkManager queue/retry (fits), QS tile/widget/notifications (feasible), QR pairing (feasible without GMS).

---

## Recommendations for design (flagged as recommendations)

- **R-1** Default home radius 200 m (minimum 150 m). Approach radius configurable, default ≥5 km, allow up to about 20 km. Use `setNotificationResponsiveness` 0 for home and up to several minutes for approach.
- **R-2** Exit dwell = hysteresis (bigger exit fence) **plus** delayed confirmation via unique delayed work that is cancelled on re-ENTER. Send `occurred_at` (the exit time) and `confirmed_at`.
- **R-3** Re-register geofences on: app start, `BOOT_COMPLETED` (and `LOCKED_BOOT_COMPLETED` if needed), `MY_PACKAGE_REPLACED` (cheap insurance even though app update isn't listed as clearing fences), Play-services or location-provider changes, and `GEOFENCE_NOT_AVAILABLE` recovery. Keep per-ring last state to drop duplicate initial-trigger events.
- **R-4** Geofence receiver: parse the event, persist it, enqueue an **expedited** unique chain (`APPEND_OR_REPLACE`, `RUN_AS_NON_EXPEDITED_WORK_REQUEST`, network CONNECTED, exponential backoff), then return. Never do network I/O in `onReceive`.
- **R-5** Control actions (tile, widget, notification "Resume") are sent immediately, with no retry and a visible failure. They are never queued.
- **R-6** Onboarding checklist covering: precise location, "Allow all the time", Location Accuracy / Wi-Fi scanning, notifications, battery-optimisation exemption (permitted outside Play), "Pause app activity if unused" off, and an OEM link.
- **R-7** Geofence-provider abstraction (Play → AOSP proximity alert), with the active mode shown in settings (C-1).
- **R-8** WebView: JS and DOM storage on. Strict origin allow-list (HA base URL + configured IdP origin). Everything else opens in the browser. `addWebMessageListener` restricted to the HA origin for any native bridge (theme, haptics, "open settings"). No `addJavascriptInterface`. `onShowFileChooser` implemented. `onReceivedSslError` → cancel. `onRenderProcessGone` handled. Metrics opt-out. `CookieManager.flush()` on pause.
- **R-9** Store the HMAC secret as a non-exportable Keystore HMAC key. Exclude pairing data from backup and device transfer. Don't use deprecated `EncryptedSharedPreferences`.
- **R-10** NSC: system + user trust anchors, no pinning, cleartext off unless the design allows LAN http.
- **R-11** QR: ZXing core (no GMS, no telemetry) with manual-entry fallback. Optional Google code scanner when Play services are present.
- **R-12** Notifications: default to in-app only. Opt-in UnifiedPush. Avoid a persistent-connection foreground service until a suitable FGS type is chosen.
- **R-13** Releases: universal APK, `vX.Y.Z` tag = `versionName`, increasing `versionCode`, single backed-up signing key with its fingerprint published, target the current API. Prepare developer-verification registration before 2027.
- **R-14** targetSdk 36 now. Before moving to 37: LNP permission flow, CT behaviour with private CAs, widget bitmap budget, and the large-screen resizability rules (the wrapper must be resizable).

## Remaining unknowns

1. Whether GrapheneOS's sandboxed-Play location rerouting implements the **Geofencing** API, and with what latency. Needs a device test.
2. Whether microG has added geofencing since the May 2025 wiki edit. Check the GmsCore releases.
3. The exact effect of OEM Battery Saver location modes on Play-services geofencing.
4. Whether Chromium WebView honours NSC `user`/raw trust anchors in every case. Only precedent found (HA Companion); test with a private CA.
5. WorkManager `MAX_BACKOFF_MILLIS` exact value (commonly 5 h; only a third-party page found).
6. Obtainium's exact targetSdk threshold for silent updates, and how platform `setRequireUserAction` rules evolve per Android version.
7. Whether Android Keystore HMAC key **import** works on all API levels in the chosen `minSdk` range.
8. A suitable foreground-service type for an optional persistent HA WebSocket (`remoteMessaging` vs `specialUse` vs `dataSync` 6 h cap). HA Companion's choice wasn't checked.
9. Whether HA (core or a HACS integration) can send UnifiedPush/Web-Push without a custom sender in `heating`.
10. Developer verification details for the 2027 global phase (dates, regions, effect on Obtainium as installer).
11. Whether Android 17 QPR releases (expected Q4 2026, *secondary* reports [S78]) change any of the above.

## Sources

All accessed 2026-11-21.

- S1. Android Developers: Create and monitor geofences. https://developer.android.com/develop/sensors-and-location/location/geofencing
- S2. Google Play services reference: `Geofence.Builder`. https://developers.google.com/android/reference/com/google/android/gms/location/Geofence.Builder
- S3. Google Play services reference: `GeofenceStatusCodes`. https://developers.google.com/android/reference/com/google/android/gms/location/GeofenceStatusCodes
- S4. Android Developers: Background Location Limits (Android 8.0). https://developer.android.com/about/versions/oreo/background-location-limits
- S5. Android Developers: Request location permissions. https://developer.android.com/develop/sensors-and-location/location/permissions
- S6. Android Developers: Request background location. https://developer.android.com/develop/sensors-and-location/location/permissions/background
- S7. Android Developers: Meet Google Play's target API level requirement. https://developer.android.com/google/play/requirements/target-sdk
- S8. Android Developers Blog: "Android 17 is Here" (16 Jun 2026). https://developer.android.com/blog/posts/android-17-is-here
- S9. Android Developers: Android 17 behavior changes, all apps. https://developer.android.com/about/versions/17/behavior-changes-all
- S10. Android Developers: Android 17 behavior changes, apps targeting 17. https://developer.android.com/about/versions/17/behavior-changes-17
- S11. Android Developers: Local network permission. https://developer.android.com/privacy-and-security/local-network-permission
- S12. Android Developers: Network security configuration. https://developer.android.com/privacy-and-security/security-config
- S13. home-assistant/android: `network_security_config.xml`. https://github.com/home-assistant/android/blob/main/app/src/main/res/xml/network_security_config.xml
- S14. GrapheneOS usage guide (sandboxed Google Play, location). https://grapheneos.org/usage
- S15. microG GmsCore wiki: Implementation Status (edited 15 May 2025). https://github.com/microg/GmsCore/wiki/Implementation-Status
- S16. HA Companion docs: Location. https://companion.home-assistant.io/docs/core/location/
- S17. HA Developer docs: Android app flavors. https://developers.home-assistant.io/docs/android/app_flavors
- S18. Android reference: `LocationManager` (`addProximityAlert`). https://developer.android.com/reference/android/location/LocationManager
- S19. AOSP source: `GeofenceManager.java`. https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/location/geofence/GeofenceManager.java
- S20. AOSP source: `SystemSettingsHelper.java`. https://android.googlesource.com/platform/frameworks/base/+/refs/heads/main/services/core/java/com/android/server/location/injector/SystemSettingsHelper.java
- S21. *(secondary)* GrapheneOS forum: "Reroute location requests to the OS". https://discuss.grapheneos.org/d/17635-reroute-location-requests-to-the-os
- S22. Android Developers: WorkManager, define work requests. https://developer.android.com/develop/background-work/background-tasks/persistent/getting-started/define-work
- S23. Android Developers: WorkManager, managing work. https://developer.android.com/develop/background-work/background-tasks/persistent/how-to/manage-work
- S24. Android reference: `androidx.work.WorkRequest`. https://developer.android.com/reference/androidx/work/WorkRequest
- S25. Android Developers: Power management resource limits. https://developer.android.com/topic/performance/power/power-details
- S26. Android Developers: App Standby Buckets. https://developer.android.com/topic/performance/appstandby
- S27. Android Developers: Optimize for Doze and App Standby. https://developer.android.com/training/monitoring-device-state/doze-standby
- S28. Android Developers: Broadcasts overview. https://developer.android.com/develop/background-work/background-tasks/broadcasts
- S29. Android Developers: Android 16 behavior changes, all apps. https://developer.android.com/about/versions/16/behavior-changes-all
- S30. Android Developers: Android 16 behavior changes, apps targeting 16. https://developer.android.com/about/versions/16/behavior-changes-16
- S31. Android Developers: Android 15 behavior changes, apps targeting 15. https://developer.android.com/about/versions/15/behavior-changes-15
- S32. Android Developers: Android 15 behavior changes, all apps (minimum installable target SDK; via search summary). https://developer.android.com/about/versions/15/behavior-changes-all
- S33. Android Developers: Android 14 behavior changes, apps targeting 14. https://developer.android.com/about/versions/14/behavior-changes-14
- S34. Android Developers: App hibernation. https://developer.android.com/topic/performance/app-hibernation
- S35. Android reference: `PowerManager` (location power save modes). https://developer.android.com/reference/android/os/PowerManager
- S36. Android reference: `Settings` (`ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS`). https://developer.android.com/reference/android/provider/Settings
- S37. *(secondary)* Don't kill my app! https://dontkillmyapp.com/
- S38. Android reference: `CookieManager`. https://developer.android.com/reference/android/webkit/CookieManager
- S39. Android reference: `WebSettings`. https://developer.android.com/reference/android/webkit/WebSettings
- S40. home-assistant-js-websocket README. https://github.com/home-assistant/home-assistant-js-websocket
- S41. HA contributors docs: Frontend external authentication. https://contributors.home-assistant.io/frontend/reference/external-auth/
- S42. Android Developers: Authenticate users with WebView (Credential Manager). https://developer.android.com/identity/sign-in/credential-manager-webview
- S43. Android Developers: Choose the right passkey implementation (architecture). https://developer.android.com/identity/passkeys/architecture
- S44. Chrome for Developers: Auth Tab guide. https://developer.chrome.com/docs/android/custom-tabs/guide-auth-tab
- S45. Google Developers Blog: OAuth 2.0 in embedded webviews (2021). https://developers.googleblog.com/upcoming-security-changes-to-googles-oauth-20-authorization-endpoint-in-embedded-webviews/
- S46. hass-oidc-auth (`auth_oidc`) README. https://github.com/christiaangoossens/hass-oidc-auth
- S47. Android reference: `WebViewClient`. https://developer.android.com/reference/android/webkit/WebViewClient
- S48. Android Developers: Insecure WebView native bridges. https://developer.android.com/privacy-and-security/risks/insecure-webview-native-bridges
- S49. Android reference: `androidx.webkit.WebViewCompat`. https://developer.android.com/reference/androidx/webkit/WebViewCompat
- S50. Android reference: `WebChromeClient`. https://developer.android.com/reference/android/webkit/WebChromeClient
- S51. Android reference: `ServiceWorkerController`. https://developer.android.com/reference/android/webkit/ServiceWorkerController
- S52. Android Developers: Manage WebView objects. https://developer.android.com/develop/ui/views/layout/webapps/managing-webview
- S53. Android Developers: Create custom Quick Settings tiles. https://developer.android.com/develop/ui/views/quicksettings-tiles
- S54. Android Developers: Create an advanced widget. https://developer.android.com/develop/ui/views/appwidgets/advanced
- S55. Android Developers: Jetpack Glance. https://developer.android.com/develop/ui/compose/glance
- S56. Android Developers: Notification runtime permission. https://developer.android.com/develop/ui/views/notifications/notification-permission
- S57. Android Developers: Foreground service types. https://developer.android.com/develop/background-work/services/fgs/service-types
- S58. HA Companion docs: Local push / persistent connection. https://companion.home-assistant.io/docs/notifications/notification-local/
- S59. UnifiedPush. https://unifiedpush.org/
- S60. ML Kit: Barcode scanning on Android. https://developers.google.com/ml-kit/vision/barcode-scanning/android
- S61. ML Kit: Google code scanner. https://developers.google.com/ml-kit/vision/barcode-scanning/code-scanner
- S62. ML Kit: Android data disclosure. https://developers.google.com/ml-kit/android-data-disclosure
- S63. ZXing repository. https://github.com/zxing/zxing
- S64. zxing-android-embedded repository. https://github.com/journeyapps/zxing-android-embedded
- S65. AndroidX releases: Security (security-crypto deprecation). https://developer.android.com/jetpack/androidx/releases/security
- S66. Android Developers: Android Keystore system. https://developer.android.com/privacy-and-security/keystore
- S67. Android Developers: Back up user data with Auto Backup. https://developer.android.com/identity/data/autobackup
- S68. Obtainium README. https://github.com/ImranR98/Obtainium
- S69. Obtainium wiki: How apps are tracked. https://wiki.obtainium.imranr.dev/app_tracking
- S70. Obtainium wiki: App sources. https://wiki.obtainium.imranr.dev/sources
- S71. Android Developers: Version your app. https://developer.android.com/studio/publish/versioning
- S72. Android Developers: Sign your app. https://developer.android.com/studio/publish/app-signing
- S73. Android Developers: Android developer verification FAQ. https://developer.android.com/developer-verification/guides/faq
- S74. Android Developers: Android developer verification guides (overview). https://developer.android.com/developer-verification/guides
- S75. Chrome for Developers: Trusted Web Activity overview. https://developer.chrome.com/docs/android/trusted-web-activity/overview
- S76. Capacitor docs: Android. https://capacitorjs.com/docs/android
- S77. Capacitor docs: Config (`server.url`, `allowNavigation`). https://capacitorjs.com/docs/config
- S78. *(secondary)* Android Authority: Android 17 (release timeline, QPR projection). https://www.androidauthority.com/android-17-3561251/
- S79. Obtainium wiki home. https://wiki.obtainium.imranr.dev/
- S80. *(secondary)* HA Community: Location tracking without Google apps (microG). https://community.home-assistant.io/t/location-tracking-without-google-apps-microg/292720
