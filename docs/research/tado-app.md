# Research: Tado app & product

**Track:** Tado app & product. Answers [A-3](../design-constraints.md#a-3), [A-4](../design-constraints.md#a-4) and [A-5](../design-constraints.md#a-5), and gives a feature catalogue of the official Tado app for `03-tado-app-analysis.md`.
**Access date for all sources:** 2026-11-21
**Status legend:** `Verified` / `Contradicted` / `Unverified`, each with confidence `High` / `Medium` / `Low`. Sources are numbered in [Sources](#sources); `[n]` refers to that list. Community, forum and GitHub-issue evidence is labelled **(secondary)**.

> Note on the Tado Community forum: every `community.tado.com/...` discussion URL now returns `301` to `https://tado.com/help`, and `tado.vanillacommunities.com` no longer resolves (checked 2026-11-21). Where a forum post is cited below, the content comes from search-engine excerpts only, so it has **Low** confidence.

---

> **Numbering.** "Item N" headings below follow the assumption list in the design constraints: Item N checks assumption A-N ([A-3](../design-constraints.md#a-3), [A-4](../design-constraints.md#a-4), [A-5](../design-constraints.md#a-5)).

## Summary

- **Item 3 (manual-control duration and HomeKit): partly verified, not proven for the Timer option.**
  - Tado's own help article says *all* changes made through a smart-home integration (HomeKit, Google, Alexa) "will automatically activate Manual Control on the tado° device" [1].
  - The same article says that if you want the schedule to resume later, the per-room duration has to be set **before** you interact with the devices [1]. That implies HomeKit changes follow the per-room **"Manual Control on tado° device"** setting (Settings > Rooms & Devices > room). The options are *Until next automatic change*, *Timer* and *Until you resume schedule* [1].
  - No primary source says outright that a HomeKit write gets the **Timer** termination.
  - One community maintainer (secondary) reports that HomeKit writes carry no termination, so Tado's servers apply a server-side default. One user saw that default turn out to be the *last termination used in the app* (a 20-minute timer) [16].
  - **The lease pattern is plausible but must be tested on real hardware** (test plan below).
- **The lease has an unverified prerequisite.** Nobody has confirmed whether re-sending an *unchanged* setpoint over HomeKit starts a new Tado overlay (which resets the timer) or is ignored as a no-op. This is the biggest open risk to [DC-9](../design-constraints.md#dc-9).
- **HomeKit cannot hand control back to the Tado schedule** ("Auto"/resume is cloud-only [16]). A HomeKit setpoint on a zone that is **Off** does not turn the zone on; HVAC mode must be set to Heat [19] (secondary). When HA is up, Tado only gets its schedule back through timer expiry or a cloud call.
- **Item 4 (offline):**
  - While online, the schedule is run from the cloud.
  - V3+ has an **Offline Smart Schedule** that is stored on the device. It runs on V3+ *Measuring Devices* only, and the rollout is "ongoing" [4][5]. Community posts say V3+ owners had to request it, with activation planned for summer 2025 [46] (Low).
  - The Offline Smart Schedule takes over when devices go offline in Manual Control, but **only if the duration is Timer or Until next time block**. With *Until you resume schedule* the device keeps the last manual temperature [5]. The Timer choice ([DC-9](../design-constraints.md#dc-9)) therefore helps the failsafe.
  - The dial always works. The bridge must stay powered for Extension Kit / Wireless Receiver boiler control. Without the bridge, only manual control on the receiver is left [4].
  - Hot water schedules are reported **not** to run offline [46] (Low).
  - HomeKit local control without internet is reported to work [47][14] (secondary, Medium-Low). It is unknown how this interacts with the Offline Smart Schedule.
- **Item 5 (API):**
  - Daily REST limits are **100 requests/day without Auto-Assist** and **20,000/day with Auto-Assist / AI Assist** [8][10]. This includes older V3 systems with Auto-Assist bundled free [10].
  - The limits were announced on 2025-08-27 with a six-month ramp-down [10]. Users observed 5,000/day from about 2026-01-16, then 1,000/day from about 2026-02-19 to 28 [11]. As of 2026-10-30, one user still reports 1,000/day [10] (secondary).
  - Usage is reported in a `ratelimit` response header [8]. Over-limit calls are reported to fail with HTTP 429 [11] (secondary). The quota resets at about 12:00 CET [12].
  - Authentication has used the **OAuth 2.0 device-code grant** since March 2025, and the password grant was removed [9]. Refresh tokens **rotate** and last at most **30 days** [9].
- **Free tier compared with Auto-Assist:**
  - Free: schedules, manual control and Quick Actions. Open-window detection and geofencing only *notify* you (Quick Action buttons).
  - Auto-Assist: automatic geofencing, Preheat Before Arrival, automatic open-window action, 13 months of history (1 day free), Energy IQ, enhanced Care & Protect, and multiple homes [27][29][30][39].
- **Conflicts with the design constraints** (details below):
  - None is a hard contradiction.
  - Five flags need a design decision or a hardware test: lease renewal, Tado-originated setpoint changes looking like external changes, internet-outage behaviour, refresh-token expiry for the schedule mirror, and the rate-limit budget.

---

## Item 3

**Question:** Does Tado's manual-control default duration (until next automatic change / until you resume schedule / timer) apply to HomeKit-originated changes? Where is the setting? Do HomeKit setpoints become "until cancelled" regardless?

### 3.1 Where the setting lives

| Claim | Status | Source |
|---|---|---|
| The setting is **per room**: tado° app > **Settings > Rooms & Devices** > select the room > **Manual Control on the tado° Device** > choose a duration. "Every duration must be set in advance for that particular room." | Verified, High | [1] (article dated 2026-04-01) |
| The options for V3+ are **Until Next Automatic Change**, **Timer** and **Until you resume schedule**. | Verified, High | [1] |
| *Until Next Automatic Change* lasts until the next Smart Schedule block **with a different temperature**, or until Home/Away switches. Early Start does not trigger with this option. | Verified, High | [1] |
| *Timer*: Smart Schedule and geofencing are ignored until the timer ends. | Verified, High | [1] |
| *Until you resume schedule*: lasts until it is ended on the device ("activating Home Mode") or cancelled in the app. | Verified, High | [1] |
| A separate per-change duration is chosen in the app when you change the temperature on the room screen (pencil icon, horizontal slider). The app timer goes up to **12 h**. | Verified, High | [2] |
| The device setting's timer range (minimum, maximum, step) is not documented. | Unverified | Searched [1], [2], [3]; nothing found |
| Tado X has the same three options under the same path (*Until next time block*, *Timer*, *Until you resume schedule*). | Verified, High | [3] (2026-10-08) |
| In the cloud API, the per-zone default is the zone's `defaultOverlay` (termination types `MANUAL`, `TIMER`, `TADO_MODE`). It applies to overlays created on the device without a termination. | Verified (third-party API docs), Medium | [22][23][24] |

### 3.2 Does the setting apply to HomeKit-originated changes?

| Claim | Status | Source |
|---|---|---|
| "All changes made via a Smart Home integration will automatically activate Manual Control on the tado° device." The section is headed "Using Smart Home integrations" and names HomeKit, Google Home and Amazon Alexa. | Verified, High | [1] |
| The next paragraph ("Please note", under "Adjusting the duration of the Manual Control") says the per-room duration must be set **before** interacting with the devices if you want Smart Schedule to resume later. Read together, this implies smart-home changes **use the per-room "Manual Control on tado° device" setting**. | Verified as Tado's guidance, but **indirect**: the article does not say "HomeKit changes use the Timer". Medium | [1] |
| Tado X says the same: changes from Smart Home integrations and changes on the device "are both types of Manual Control". | Verified, High (still indirect about which duration applies) | [3] |
| HomeKit writes carry no overlay-termination information, so Tado's servers apply a termination they "remember". In one user's case that was a **20-minute timer used earlier in the Tado app**. The user saw a `set_hvac_mode` sent over HomeKit take on that 20-minute duration. | **(secondary)** maintainer statement and one user report, Medium-Low | [16] (tado_ce discussion #219, 2026-04-26/28) |
| A third-party integration (tado_ce) only routes writes through HomeKit when the zone's override behaviour is "Until you resume schedule" or "Tado Default". Otherwise it uses the cloud, "since HomeKit writes don't carry their termination". | **(secondary)**, Medium | [15][17] |
| An Apple Home review says the duration is set only in the Tado app and cannot be chosen per change from HomeKit. | **(secondary)**, Medium (2023) | [25] |
| Reports that HomeKit setpoints become "until cancelled" **regardless** of the setting | **Not found.** No report shows HomeKit ignoring a Timer or Next-block setting. Two reports show HomeKit writes being *Manual Control* (overlays) [19][21], but neither names the termination type. | Unverified |

**Interpretation (Medium confidence).** Over HomeKit the Tado servers decide the termination. The best-supported reading is that they use the room's **"Manual Control on tado° device"** default, which is the same default used for dial changes [1][22]. One secondary report [16] suggests the server-side default may be **changed by per-change durations chosen in the Tado app**. If that is true, a household member who uses the Tado app could silently change how long HA's HomeKit writes last.

### 3.3 Related facts that affect the lease pattern

| Claim | Status | Source |
|---|---|---|
| HomeKit has no "resume schedule"/Auto. Resuming the Tado schedule is cloud-only. | **(secondary)**, Medium | [16] (2026-04-09), [15] |
| A HomeKit target-temperature write to a zone that is **Off** only stores the number and does not turn the zone on. HVAC mode must be set to Heat. | **(secondary)**, Medium | [19] (2026-08-17), [15] |
| A bridge accepts only one HomeKit controller connection at a time. | **(secondary)**, Medium (consistent with [DC-8](../design-constraints.md#dc-8)) | [15][16] |
| Re-sending an **identical** setpoint over HomeKit creates a fresh overlay and restarts the Tado timer. | **Unverified**. No source found. Searched Tado support, tado_ce and tado_hijack issues and discussions, HA community. | — |
| Child Lock makes the device ignore dial changes. The schedule and Home/Away are unaffected. Whether HomeKit writes still apply is not stated. | Verified (dial), High; HomeKit Unverified | [35] |

### 3.4 Verdict and test plan

- **Verdict:** Indirectly verified that HomeKit changes are Manual Control and that the per-room device setting is Tado's intended control. **Not verified** that the *Timer* termination applies to HomeKit writes. **Not verified** that re-sending the same value renews the timer.
- **Recommended hardware test.** The drafter of `08-hardware-tado-homekit.md` should include this as a mandatory commissioning check:
  1. Set one room's *Manual Control on tado° device* to **Timer = 15 min** (short for the test).
  2. From HA (HomeKit Controller), set a target that differs from the schedule. In the Tado app, check that the room shows Manual with a countdown, and check the countdown length.
  3. After 10 min, re-send the **same** value from HA. Check whether the countdown restarts.
  4. Repeat step 3 with a *different* value, then back again.
  5. In the Tado app, make an app change with a different per-change duration (for example 1 h), cancel it, then repeat step 2. Check whether the HomeKit write now inherits 1 h (the [16] behaviour).
  6. Let the timer expire. Check that the room returns to the Tado schedule and that HA sees the new target as an external change.
- **If step 3 fails** (identical value does not renew), the lease needs an alternative, for example a minimal nudge. That must be decided in `09-control-logic.md`. The documented fallback ([DC-9](../design-constraints.md#dc-9)) (align Tado block boundaries) still applies.

---

## Item 4

**Question:** What happens when the Internet Bridge loses internet, or HA disappears? Where does the schedule run? Is there an offline mode, and what still works?

### 4.1 Where the schedule runs

| Claim | Status | Source |
|---|---|---|
| V3+ Smart Thermostats and Smart Radiator Thermostats **store heating schedules locally** and keep following the Smart Schedule if the connection is lost, "depending on region and hardware revision". Rollout is **ongoing**. | Verified, High | [4] (2025-01-29), [5] (2024-09-02) |
| The Offline Smart Schedule only works on devices that are the room's **Measuring Device**. Other devices in the room follow it only while they keep a radio link to the Measuring Device **and the Internet Bridge**. | Verified, High | [5] |
| Devices switch to the Offline Smart Schedule "as soon as they go offline", in Home or Away Mode. The source does not say whether the stored schedule is the Home or Away schedule. | Verified, High (source silent on Home/Away) | [5] |
| Devices that go offline **while in Manual Control** also switch to the Offline Smart Schedule, *as long as the duration is **Timer** or **Until next time block***. With **Until you resume schedule** the offline schedule does not activate and the device **keeps the last manual temperature**. The article does not say whether the switch is immediate or happens at timer expiry. | Verified, High (timing Unverified) | [5] |
| Manual changes made while offline are **lost** when the device reconnects. | Verified, High | [5] |
| While online, schedule execution is cloud-driven. The local schedule is a fallback. | Inferred from [5] ("switch to the Offline Smart Schedule as soon as they go offline") and the history of the community "basic backup schedule" feature request [46]. Medium | [5][46] |
| V3+ owners had to **request** Offline Schedule through a form (open to community members with V3+ kits). Implementation was expected in **summer 2025** and was not done by firmware update. **Hot water schedules cannot be offline.** One user reported constant boiler calls when a TRV went offline. | **(secondary)**, Low (search excerpts only; forum now offline) | [46] |
| **Tado X**: devices store the schedule locally and keep following it offline. They can be installed and run without internet. Community reports say the Wireless Receiver X may not engage heating offline. | Verified (official), High; receiver caveat secondary, Low | [6] |

### 4.2 What works offline (bridge has power, no internet)

| Function | Behaviour | Status | Source |
|---|---|---|---|
| Physical dial / device UI | Works. Changes sync to the app on reconnect (offline changes are later discarded per [5]). | Verified, High | [4][5] |
| Tado app / web app remote control | Does not work. Rooms show "offline". Setting changes wait for reconnection. | Verified, High | [4] |
| Smart Schedule (V3+) | Runs from the Offline Smart Schedule if enabled on that hardware (Measuring Device only, rollout ongoing). Otherwise not guaranteed. | Verified, High | [4][5] |
| Boiler control via Extension Kit / Wireless Receiver | The Internet Bridge **must be powered**. If it is not, "you'll only be able to manually control your Wireless Receiver". Whether room demand reaches the boiler while the bridge has power but no internet is implied but not stated. | Verified (power requirement), High; demand path Unverified | [4] |
| Hot water schedule | Reported **not** to run offline. | **(secondary)**, Low | [46] |
| HomeKit local control (HA via HomeKit Controller) | Reported to work with the bridge's internet blocked at the router (a "sealed" V3+ thermostat set up with HA HomeKit, no Tado account). HA community users describe the same setup. tado_ce issue #384 reported failure during an ISP outage, but the cause was traced to that integration's cloud token refresh, not shown to be the bridge. | **(secondary)**, Medium-Low | [47][14][20] |
| Open-window detection | Not documented for offline. It runs on the Measuring Device [29], but automatic action needs Auto-Assist (cloud). | Unverified | [29] |
| Geofencing / Away | Cloud and phone-app feature; not available offline. | Inferred, Medium | [4] |
| Overlay timer expiry when offline | Not documented whether the timer is held on the device/bridge or in the cloud. [5] suggests devices handle the Timer and Next-block cases locally by switching to the Offline Smart Schedule. | Unverified | [5] |

### 4.3 When HA disappears (internet still up)

- Tado keeps running. The last HomeKit setpoint stays as a Manual Control overlay until its termination. If the room's device setting is Timer and Item 3 holds, the room reverts to the Tado schedule when the timer runs out. This matches [DC-8](../design-constraints.md#dc-8)/[DC-9](../design-constraints.md#dc-9).
- Status: follows from [1]. **Unverified end-to-end** until the Item 3 test is done.
- With *Until you resume schedule* the room would keep HA's last setpoint indefinitely [1]. **Users must not pick that option** if they want the failsafe.

### 4.4 Implications

- The **Timer** choice is also what lets the Offline Smart Schedule take over after an internet loss [5]. This strengthens the decision.
- A further failure mode is not covered by the design constraints: **internet down, HA up**. Devices in Manual Control with Timer may switch to their Offline Smart Schedule [5]. HA would then see setpoints it did not command. Under the [DC-9](../design-constraints.md#dc-9) default policy that becomes "Manual – set on device" until the next block, and HA would stop asserting its schedule. On reconnect, offline changes (possibly including HA's HomeKit writes during the outage) are discarded [5]. See Conflict C3.

---

## Item 5

**Question:** What are the Tado REST API rate limits (with and without Auto-Assist), what is the OAuth device-code requirement, and what does the free tier include compared with Auto-Assist? What does this mean for the optional schedule mirror?

### 5.1 Rate limits

| Claim | Status | Source |
|---|---|---|
| Standard accounts: **100 requests/day**. **Auto-Assist and AI Assist** subscribers: **20,000 requests/day**. | Verified, High | [8] (article dated 2026-01-27), [10] |
| Tado says the 100/day limit still covers basic use cases that local APIs (**HomeKit** for V3/V3+, **Matter** for Tado X) do not. | Verified, High | [8] |
| Remaining quota is shown in the `ratelimit` response header: `"perday";r=123` means 123 requests left. `"perday";r=0;t=123` means none left, refilling in 123 s. | Verified, High | [8] |
| Announced by Tado on GitHub on **2025-08-27** with a **six-month ramp-down** to the final values. No start date was given. | Verified, High (official Tado account on GitHub) | [10] |
| Users with the **free Auto-Assist bundled with older V3 systems** also get 20,000/day (Tado, 2025-09-02). | Verified, High (official Tado account) | [10] |
| Early emails mentioned 200/day for non-Auto-Assist users. That was corrected to 100. | **(secondary)**, Low | [13] |
| Limits observed by users: **5,000/day** from about 2026-01-16, **1,000/day** from about 2026-02-19 to 28. As of **2026-10-30** one user still reports 1,000/day and expects 100 eventually. tado_ce documents tiers of "100 / 1,000 / 20,000 calls per day depending on tier". | **(secondary)**, Medium | [11][10][15] |
| Over-limit calls fail with HTTP **429** or empty/malformed responses. | **(secondary)**, Medium | [11] |
| The quota resets at about **12:00 CET**. | Verified (HA docs), Medium (not stated by Tado) | [12] |
| The HA core Tado integration polls every 5 minutes by default (8 + devices + zones calls per cycle), which is far above 100/day. | Verified (HA docs) for the 5-minute default; per-cycle estimate secondary | [12][11] |
| Exactly which requests count (for example whether `login.tado.com` token refreshes count) | Unverified. [9] mentions a separate rate limit on the authorization endpoint without numbers. | [8][9] |

### 5.2 Authentication (2025 change)

| Claim | Status | Source |
|---|---|---|
| Tado removed the **password grant** and switched to the **OAuth 2.0 device-code grant**. The help article is dated 2025-03-04. Libraries give the cut-over as 15 or 21 March 2025. | Verified, High (article); cut-over date Medium | [9][49] |
| Flow: POST `https://login.tado.com/oauth2/device_authorize` with the public `client_id` given in [9] and `scope=offline_access`. The user opens `verification_uri_complete` and logs in. The client polls `https://login.tado.com/oauth2/token` with `grant_type=urn:ietf:params:oauth:grant-type:device_code` at `interval` = 5 s. The device code expires after 300 s. | Verified, High | [9] |
| The access token has `expires_in` 3599 s in the sample. The article text says 10 minutes, which contradicts the sample. | Verified, High (discrepancy noted) | [9] |
| The **refresh token lasts up to 30 days or until used**, and **rotates**: each refresh revokes the old token. | Verified, High | [9] |
| The HA core Tado integration uses the device-code flow and asks for re-authentication through it. | Verified, High | [12] |

### 5.3 Free tier compared with Auto-Assist (V3+ and older)

| Feature | Free app | With Auto-Assist | Source / status |
|---|---|---|---|
| Rooms, manual control, Quick Actions (Boost, Turn OFF, Resume Schedule) | Yes | Yes | [30][38], Verified High |
| Smart Schedule (Home/Away tabs, day groupings) | Yes | Yes | [31], Verified High (no subscription mentioned) |
| Minimum Away Temperature | Yes | Yes | [31], Verified High |
| Geofencing | **Notification/manual**: "Switch to Home/Away" Quick Action buttons appear when the state doesn't match. A manual choice holds until changed. | **Automatic** Home/Away, plus a "Switch to Auto" button | [30][27], Verified High |
| Preheat Before Arrival (Eco / Balance / Comfort) | No | Yes (V3+; needs geofencing) | [27][31][32], Verified High |
| Open Window Detection | Detection plus push notification; user taps the "Turn Heating OFF" Quick Action | Automatic shut-off for the configured duration | [29], Verified High |
| Early Start | Yes (no subscription mentioned) | Yes | [34], Verified Medium |
| Climate history (Climate Report) | **1 day** | **13 months** | [27], Verified High |
| Energy IQ (consumption and cost from meter readings and tariffs) | Monthly Savings summary only | Full Energy IQ | [38][39], Verified Medium-High |
| Care & Protect | Basic alerts when the system isn't heating as expected | Enhanced: Self Fix Guides, heating activity by day, week, month and year | [27][38], Verified Medium |
| Multiple homes | Geofencing and notifications only for the signed-in home | Stay signed in to up to 5 homes | [27][29][30], Verified High |
| Flow temperature optimisation (automated with local weather) | No | Yes | [27], Verified High |
| REST API quota | 100/day | 20,000/day | [8], Verified High |
| Price | — | Monthly or annual (e.g. €3.99/month, €29.99/year on the App Store). One-off **5-year pass €99.99** (V3+ only). | [28] plus App Store excerpts, Medium |
| **Tado X** | — | **AI Assist** replaces Auto-Assist (Adaptive Heating, Preheat Before Arrival, Energy IQ, Holiday Mode). Tado X Auto-Assist subscribers were upgraded automatically. V3+ keeps Auto-Assist. | [45][27], Verified Medium-High |

### 5.4 Implications for the optional schedule mirror ([DC-8](../design-constraints.md#dc-8), ADR-015)

1. **Budget.** Schedule writes are per zone, per timetable, per day type. Third-party docs give timetable types `ONE_DAY` (Mon–Sun), `THREE_DAY` (Mon–Fri, Sat, Sun) and `SEVEN_DAY`, and blocks are PUT per `dayType` [48][49] (third-party, Medium). Worst case is 7 writes plus about 2 reads per zone, so 8 zones × 9 ≈ 72 calls, plus `me`/`homes` lookups. That fits inside 100/day for **one** full push but leaves little margin. A second bulk edit on the same day could hit the limit. The mirror should:
   - read the `ratelimit` header,
   - write only zones and day types that changed,
   - queue the rest until after the ~12:00 CET reset,
   - show "mirror pending" in the app rather than retrying in a loop.
2. **Token lifetime.** Refresh tokens expire **30 days** after issue if unused and rotate on every use [9]. A mirror that runs "after edits only" would often need the user to log in again through the device-code flow. Options:
   - refresh the token on a timer (for example weekly) and persist the rotated token immediately in the `Store`. Whether this costs REST quota is unverified; it hits `login.tado.com`, not the REST API.
   - accept re-authentication via a Repairs issue.
   This is a design choice for `04-ha-integration.md` and ADR-015.
3. **Secret storage.** The rotating refresh token is a credential. It would live in the single `Store` file ([DC-1](../design-constraints.md#dc-1)), so it is included in HA backups. Document this in `07-auth-and-networking.md`.
4. **Manual alternative.** Setting the fallback schedule by hand in the Tado app ([DC-8](../design-constraints.md#dc-8)) costs no API calls and remains the recommended default. Day groupings and block rules are below.

---

## Tado app feature catalogue

Scope: official tado° app for **V3+** radiator thermostats with the Internet Bridge, with Tado X differences noted. Navigation as documented in [38] (dated 2026-10-21): bottom tabs **Home**, **Settings**, **More**. "Sub?" means a subscription is required.

### Home screen / rooms view
- **What:** The top section holds **Quick Actions**. Below it is a list of **room tiles**. Each tile shows the **current temperature (large)**, the **target temperature (small)** and humidity (the humidity display can be turned off in Appearance). The tile colour shows the state: energy-saving, higher temperature, or off/frost protection. Below the rooms are **Skills** tiles (Air Comfort, Geofencing, Energy IQ, Care & Protect), which can be reordered or hidden with *Edit* [38]. Verified, High.
- **UX patterns:** Large current temperature with a small target matches [DC-3](../design-constraints.md#dc-3). Colour coding replaces text. Quick Actions are *contextual*: buttons appear only when relevant, for example "Switch to Away" only when the home state doesn't match where people are, "Resume Schedule" only when some room is off-schedule, and "Turn heating off" only when an open window is detected [30]. Verified, High.
- **Sub?** No, except the "Switch to Auto" Quick Action and some skills.

### Quick Actions (home-wide)
- **Boost Heating:** all heating rooms go to "the maximum temperature" for **30 min**. Pressing again restarts the 30 min. Rooms then return to schedule. Smart AC rooms and hot water are not affected [30]. V3+ has no per-room boost in the app. Community requests for one exist [51] (Low). On Tado X, a device Quick Action button can be assigned *Boost Heating* (30 min) per device [51] (search excerpt, Low).
- **Turn OFF:** all rooms go to frost protection until *Resume Schedule* or a manual change [30].
- **Resume Schedule:** every room returns to its Smart Schedule [30].
- **Switch to Home / Away** (free) or **Switch to Auto** (Auto-Assist) [30].
- **Turn heating off** for each room with a detected open window (free tier) [29][30].
- Verified, High. Relevance: maps to the global Home/Away/Off strip ([DC-3](../design-constraints.md#dc-3)) and to a "Resume all" action.

### Room detail
- **What:**
  - Drag the **slider** up or down and let go to set a temperature. This creates Manual Control.
  - The **pencil icon** opens a horizontal slider to choose this change's duration: Timer (up to 12 h), Until next time block, or Until you resume schedule [2].
  - The room screen also opens the room's **Smart Schedule** (icon at top right), **Climate Report**, and the manual-duration editor [31][38].
  - When the room is under manual control, the app offers cancelling it, which resumes the schedule [1][2].
- **Device-originated changes:** follow the per-room *Manual Control on tado° device* default (see Item 3) [1].
- **UX patterns:** One control per room. Duration is a secondary choice. The default durations are set in settings, not asked on every change. This matches [DC-3](../design-constraints.md#dc-3) "override until next block + Resume".
- **Sub?** No. Verified, High.

### Smart Schedule editor
- **Model:**
  - Each room has **Home** and **Away** tabs. Each day is a 24-hour bar from 00:00 to 24:00. The start of the first block and the end of the last block are fixed.
  - **Add time block** sets a start and end. Overlapping blocks are adjusted or deleted automatically.
  - Each block is either **heating off** (frost protection, **5 °C**) or **on** with a target temperature.
  - The **minimum block length is 15 min** for each additional block. A day must have at least one block [31].
  - Each block has a **Geofencing** switch under *Advanced Settings*, on by default. When off, the block runs whatever the Home/Away state, for example for a cleaner or children without phones [31][33].
- **Day groupings:** Mon–Sun, Mon–Fri + Sat + Sun, or each day separately [31]. Community excerpts say all three timetables are stored, so users can switch between them [31-search] (Low).
- **Copy/paste:**
  - Between **days**: copy icon, then paste. Paste cannot be undone, but works across grouping types [31].
  - Between **rooms**: icon next to the gear. Replaces the target rooms' schedules; heating rooms only [31].
- **Temperature step:** not documented ("scroll to adjust") [31]. Unverified. Device range is 5–25 °C [snippet of tado.com product page; Low].
- **Gear icon (schedule settings):** contains **Early Start** on/off [34].
- **UX patterns worth copying:** the 24-hour strip with fixed ends, automatic overlap resolution, the 15-minute minimum, copy day to day, and copy room to room. [DC-3](../design-constraints.md#dc-3) already asks for a per-day strip plus copy. *Off* blocks are frost protection, not true off.
- **Relevance:** if the user sets the fallback schedule by hand ([DC-8](../design-constraints.md#dc-8)), these rules are the constraints. To align with the lease fallback ([DC-9](../design-constraints.md#dc-9)) ("align Tado's block boundaries with the integration's"), the integration's blocks should also use 15-minute granularity. Recommendation for `09-control-logic.md`.
- **Sub?** No. Verified, High.

### Home/Away, geofencing and Preheat
- **What:**
  - The Away tab sets a per-room **Minimum Away Temperature**, the lowest the room may fall to in Away Mode [31].
  - With Auto-Assist, **Preheat Before Arrival** has three levels. **Eco** reaches the target only after arrival. **Balance** is a trade-off. **Comfort** reaches the target shortly before arrival. The system picks the away temperature and the start time. With Preheat off, the minimum away temperature is held until Home Mode [31][32].
  - A manual Home/Away choice turns off automatic geofencing and Preheat until the user switches back to **Auto** [31][32].
  - Geofencing uses one radius for both directions, reported default about **400 m** [50] (secondary, Low).
  - Android needs Wi-Fi scanning on (joining home Wi-Fi counts as home). iOS needs background app refresh [search excerpts of support articles 3387195 / 360031639411, Low-Medium].
- **UX patterns:** a single home state shared by all members ("last person leaves / first arrives") [27]. Preheat is a simple three-level choice, not raw numbers. Without Auto-Assist, presence is *advisory*: the app shows a button instead of acting.
- **Relevance:** maps to the two-ring geofencing ([DC-5](../design-constraints.md#dc-5)) (approach ring = preheat, home ring = home). The Eco/Balance/Comfort control is a good UX model for the integration's preheat aggressiveness.
- **Sub?** Automatic geofencing and Preheat: **Auto-Assist**. Manual Home/Away: free [27][30]. Verified, High.

### Early Start
- **What:** starts heating before a block so the room reaches the target by the block start. Tado says it is "designed for slow heating systems" (underfloor). Radiators usually don't need it. Turn it off under Smart Schedule settings (gear icon) [34]. Community posts say it can start far too early, and a Tado reply advised turning it off for radiator-only zones [34-search] (Low).
- **Relevance:** if HA does preheat ([DC-4](../design-constraints.md#dc-4)), Tado's Early Start should be **off**. Early Start only acts on the Tado schedule, which runs only when HA is gone, so the conflict is small. Still, list it in `08-hardware-tado-homekit.md` as a recommended setting (Should).
- **Sub?** Not mentioned [34]. Verified, Medium.

### Open Window Detection
- **What:** detects "sudden changes in temperature or humidity" on the room's **Measuring Device**.
  - Turn it on or off **per room** in **Settings > Open Window Detection**.
  - The shut-off duration defaults to **15 min** and can be changed (range not stated).
  - Cancel the shut-off in the app or by turning the dial. After a shut-off, detection is blocked for 15 min.
  - No notification if the room is Off or the home is in Away.
  - [29] (2026-09-03).
- **Free:** notification plus the "Turn Heating OFF" Quick Action. **Auto-Assist:** automatic shut-off [29].
- **Relevance to [DC-8](../design-constraints.md#dc-8):** the constraint says to turn off Tado's own detection. Turning it **off per room** under Settings > Open Window Detection is documented [29], so the decision is feasible. On the free tier Tado never acts by itself (notification only), so the conflict is mainly duplicate notifications. With Auto-Assist, a Tado shut-off would also look like an external change to HA. Verified, High.

### Temperature offset and measuring device
- **What:** Settings > Rooms & Devices > room > **Temperature Offset**, adjusted with up/down arrows and confirmed. It applies to the room's **Measuring Device**. In the same menu the user can choose which device measures the room [37][38]. Range and step are not documented [37] (Unverified).
- **Relevance:** the alternative to external sensors ([DC-8](../design-constraints.md#dc-8)). Whether the offset changes the current temperature that HomeKit reports is **Unverified** (see [homekit-tado.md](homekit-tado.md)).
- **Sub?** No. Verified, High.

### Child lock
- **What:** Settings > Rooms & Devices > select the **thermostat** > Child Lock on, per Smart Radiator Thermostat. The device ignores dial changes. Schedule and Home/Away are unaffected [35]. If the device can't connect, the lock is removed by taking the head off the radiator [36]. On Tado X the lock re-engages when the display goes idle [search excerpt, Low].
- **Relevance:** the "always revert" per-room policy ([DC-9](../design-constraints.md#dc-9)) is a soft child lock in software. A hardware child lock prevents dial changes entirely. Mention it as an option in `08`.
- **Sub?** No. Verified, High.

### Frost protection / Off
- **What:** an "Off" block or "Turn OFF" holds frost protection at **5 °C** [30][31]. Verified, High.
- **Relevance:** HomeKit "Off" probably maps to this, but that is unconfirmed here (see [homekit-tado.md](homekit-tado.md)).

### Care & Protect
- **What:** monitors heating behaviour and alerts if the system isn't heating as expected. Auto-Assist adds Self Fix Guides and heating activity by day, week, month and year [27]. Verified, Medium.
- **Relevance:** out of scope for the MVP. A possible backlog idea is a "valve not reaching target" alert from HA history.

### Energy IQ, reports and Savings
- **What:**
  - **Energy IQ** estimates consumption and cost from meter readings or bills and tariffs (*Energy IQ > Increase accuracy*) [39][40].
  - All users get a monthly **Savings** summary: hours in Away via geofencing and hours at energy-saving schedule temperatures [38][39].
  - A **Cost Simulator** estimates savings from lowering a room's temperature, based on 30 days of history [39-search].
- **Sub?** Full Energy IQ needs **Auto-Assist** [38][39]. Verified, Medium-High.
- **Relevance:** backlog (energy price, [DC-4](../design-constraints.md#dc-4)).

### History / Climate Report
- **What:**
  - A per-room chart of room temperature, outside temperature and weather, and **heat request** (wavy-line levels, grey shading).
  - Colour bands: **green** = Away, **light grey** = Manual Control, **dark grey** = offline, **black** = open window. Gaps in the curve show connectivity problems.
  - Tap, hold and slide to inspect values [41].
  - History covers **13 months with Auto-Assist, 1 day without** [27][41].
- **Relevance:** directly informs the history charts in [DC-4](../design-constraints.md#dc-4). Copy the coloured mode bands and the heating-demand shading. Verified, High for features; history depth Verified, High.

### Hot water (Extension Kit / Wireless Receiver V3+)
- **What:**
  - A **Hot Water tile** with its own Smart Schedule (Home/Away tabs and blocks). Most systems are **on/off** only. Some support a temperature per block, depending on the boiler connection [42].
  - The Extension Kit needs the V3+ Internet Bridge plus a Wireless Temperature Sensor or Smart Thermostat. There can be at most one Extension Kit or Wireless Receiver per home [shop listing, Medium].
  - Boost does not apply to hot water [30].
  - Hot water is **cloud-only** (not in HomeKit for V3+) per Tado [10] and community reports [14].
  - It reportedly does not run offline [46] (Low).
- **Relevance:** the design keeps the boiler and hot water with Tado, so hot water is out of scope. The Tado app stays the only place to manage it. Document this in `03` as "dropped, stays in Tado app".

### Multi-user and home sharing
- **What:**
  - The person who creates the home is the **Admin**, and there is exactly one per home.
  - The Admin invites users by email (Settings > People), revokes access, and can transfer the Admin role. Regular users view and control.
  - Only the Admin can buy Auto-Assist [43][44][27].
  - Auto-Assist allows staying signed in to up to five homes [27].
- **Relevance:** mirrors the admin (configure) and non-admin (control) split ([DC-2](../design-constraints.md#dc-2)). Verified, High (roles per [43]; search excerpt), Medium.

### Notifications
- **What:**
  - Settings > Notifications to choose alerts [38].
  - Documented alerts include open window (free tier), geofencing state prompts, and low battery (symbol in Rooms & Devices; also push/email per community) [29][38][search excerpts].
  - Notifications only work for the signed-in home without Auto-Assist [29].
  - The exact current list of toggles is not documented (Unverified).
- **Relevance:** the planned Android notifications ([DC-5](../design-constraints.md#dc-5)) (window open, set on device + Resume) go beyond Tado. Tado has no "changed on device" notification.

### Settings (V3+)
- **What:**
  - **Rooms & Devices**: rename, manual-change duration, temperature offset, zone controller, device details, child lock, installation, Matter connections.
  - **Home details** and **People**.
  - **Skills**: Auto-Assist, AI Assist, Geofencing, Flow Temperature Optimisation.
  - **Notifications** and **Appearance** (System, Dark or Light; humidity on tiles) [38].
- Verified, High.

### Auto-Assist summary
- Covered in [5.3](#53-free-tier-compared-with-auto-assist-v3-and-older). For Tado X, **AI Assist** adds Adaptive Heating (learned heat-up and cool-down per room), Preheat, Energy IQ and Holiday Mode [45].

### Settings the user must configure for <project> (input for `08-hardware-tado-homekit.md`)

| Setting | Path | Recommended value | Why | Source |
|---|---|---|---|---|
| Manual Control on tado° device (each room) | Settings > Rooms & Devices > room | **Timer, 2 h** ([DC-9](../design-constraints.md#dc-9)) | Lease pattern. Also lets the Offline Smart Schedule take over after an internet loss. **Never** "Until you resume schedule". | [1][5] |
| Open Window Detection (each room) | Settings > Open Window Detection > room | **Off** | [DC-8](../design-constraints.md#dc-8). Avoids duplicate or conflicting actions. | [29] |
| Early Start (each room's schedule) | Smart Schedule > gear | Off (recommended) | HA owns preheat. Tado says radiators rarely need it. | [34] |
| Smart Schedule (each room) | Room > schedule icon | Hand-set fallback that matches the HA schedule roughly (15-minute minimum blocks) | [DC-8](../design-constraints.md#dc-8) manual alternative to the mirror | [31] |
| Temperature Offset | Settings > Rooms & Devices > room | As needed | [DC-8](../design-constraints.md#dc-8) (no external sensors) | [37] |
| Offline Smart Schedule | Not a user toggle. Availability depends on hardware revision and region; historically requested via Tado [46]. | Check with Tado support | Internet-outage fallback | [4][5][46] |
| Avoid per-change durations in the Tado app | Room > pencil | Household guidance | Possible effect on HomeKit termination [16] | [16] (secondary) |

---

## Conflicts with the design constraints

None of the findings forces a decision to change. Each item below should become an `OQ-TBD` flag. The decisions stay as stated.

**C1: Lease renewal is unproven ([DC-9](../design-constraints.md#dc-9) lease pattern, [DC-8](../design-constraints.md#dc-8) failsafe).**
- *Evidence:* Tado says HomeKit changes activate Manual Control and that per-room durations must be set in advance [1]. That *supports* step 1 of the lease. No source confirms that (a) the Timer termination is applied to HomeKit writes, or (b) re-sending an identical setpoint restarts the timer. One secondary report says HomeKit writes inherit a server-side "remembered" termination that a per-change app duration can change [16].
- *Recommendation:*
  - Keep the decision.
  - Make the [Item 3 test plan](#34-verdict-and-test-plan) a commissioning step in `08`.
  - In `09`, specify what to do if identical re-sends don't renew the timer, for example renewal by a minimal setpoint nudge and restore, or the documented fallback of aligning Tado block boundaries.
  - Tell household members not to use the Tado app for overrides.

**C2: Tado-originated setpoint changes can look like external changes ([DC-9](../design-constraints.md#dc-9) external-change detection and default policy).**
- *Evidence:* Several Tado mechanisms change setpoints without a user touching anything:
  - timer expiry if a lease renewal fails;
  - the Offline Smart Schedule after an internet loss [5];
  - discarding offline changes on reconnect [5];
  - Tado open-window shut-off (if not disabled, Auto-Assist) [29];
  - Boost or Turn OFF Quick Actions from the Tado app [30].
  The [DC-9](../design-constraints.md#dc-9) default would label all of these "Manual – set on device" until the next block, and HA would stop asserting its schedule.
- *Recommendation:* keep the policy. In `09-control-logic.md`, add a rule: an external change whose new target equals the **Tado fallback schedule value** for that time (when the schedule is known, for example from the mirror or user input), or that happens right after a lease renewal failed, is treated as "Tado fallback". HA then re-asserts on the next write, rather than holding it as a user override. Otherwise, document the limitation.

**C3: Internet down, HA up ([DC-10](../design-constraints.md#dc-10) failure modes, [DC-8](../design-constraints.md#dc-8) local control).**
- *Evidence:* [DC-10](../design-constraints.md#dc-10) only covers "HA offline". With the Timer setting ([DC-9](../design-constraints.md#dc-9)), V3+ devices that go offline in Manual Control switch to their Offline Smart Schedule [5]. Changes made while offline are discarded on reconnect [5]. Whether HomeKit writes from HA still apply during the outage is reported to work in sealed setups [47][14] but is **unverified** together with the Offline Smart Schedule.
- *Recommendation:* add an "Internet down, HA up" row to the failure-modes table in `10-resilience-and-backup.md`. The expected behaviour is "uncertain: Tado may run its fallback schedule; HA keeps re-sending at lease intervals". Add a test case to `08`.

**C4: Schedule-mirror token lifetime ([DC-8](../design-constraints.md#dc-8) optional mirror, ADR-015).**
- *Evidence:* the device-code flow needs the user in a browser. Refresh tokens rotate and expire after 30 days if unused [9]. "After edits only" may often find the token expired.
- *Recommendation:* keep the opt-in and after-edits-only design. In `04`/ADR-015, either schedule a light token refresh (for example weekly) and persist rotated tokens in the `Store`, or raise a Repairs issue asking for re-authentication when a mirror push is needed. Note that the token is in backups (`07`).

**C5: Rate-limit numbers ([DC-8](../design-constraints.md#dc-8) "the API is rate-limited for non-subscribers").**
- *Evidence:* this is consistent with the design constraints. The official numbers are 100/day free and 20,000/day Auto-Assist [8]. During the ramp-down many free accounts still see 1,000/day [10][11][15].
- *Recommendation:* keep the decision. The design must budget for **100/day**: diff-only writes, honour the `ratelimit` header, defer until after the ~12:00 CET reset, and do no polling of the cloud at all.

**Consistent with the design constraints (no flag needed):**
- [DC-8](../design-constraints.md#dc-8) turning off Tado open-window detection is feasible per room [29].
- [DC-8](../design-constraints.md#dc-8) temperature offset is available per room / measuring device [37].
- [DC-8](../design-constraints.md#dc-8) boiler stays with Tado: the bridge must stay powered for receiver control [4].
- [DC-3](../design-constraints.md#dc-3) room tile layout matches Tado's own tiles [38].

---

## Remaining unknowns

1. Whether the **Timer** termination is applied to HomeKit writes, and whether an **identical** re-sent setpoint restarts it (test plan in Item 3).
2. Whether per-change durations chosen in the Tado app change the server-side default used for HomeKit writes [16].
3. The timer range and step for the device setting. The app timer goes to 12 h [2]; the device setting is undocumented.
4. Whether Tado's overlay timer is tracked in the cloud or on the device/bridge, and when exactly the Offline Smart Schedule takes over from a timed manual overlay (immediately on going offline, or at expiry) [5].
5. Whether HomeKit writes from HA are applied while the bridge has no internet, and whether the Offline Smart Schedule overrides them.
6. Whether a specific installation has the V3+ Offline Smart Schedule activated, and how a user can check. There is no in-app indicator documented. The request process went through the now-offline community forum [46].
7. Whether room demand still reaches the boiler (Extension Kit / Wireless Receiver) when the bridge has power but no internet [4].
8. Which requests count toward the REST quota (token refreshes?), and the final date on which free accounts drop from 1,000 to 100.
9. The temperature step in the Tado app and schedule editor, and the temperature-offset range.
10. Whether Child Lock blocks HomeKit writes (it blocks the dial [35]).

---

## Sources

All accessed **2026-11-21**. Dates in parentheses are the article dates shown on the page, where available. **(secondary)** = community, forum, third-party or review.

1. Tado Support, "Can I adjust my heating/cooling manually on my devices? How long does this manual change stay active?" (2026-04-01) – https://support.tado.com/en/articles/3405564-can-i-adjust-my-heating-cooling-manually-on-my-devices-how-long-does-this-manual-change-stay-active
2. Tado Support, "Can I adjust the temperature manually on my app? How long does this manual change stay active?" – https://support.tado.com/en/articles/3405566-can-i-adjust-the-temperature-manually-on-my-app-how-long-does-this-manual-change-stay-active
3. Tado Help (X), "Can I adjust my heating manually on my tado° X devices? How long does a manual change stay active?" (2026-10-08) – https://help.tado.com/en/articles/9230283-can-i-adjust-my-heating-manually-on-my-tado-x-devices-how-long-does-a-manual-change-stay-active
4. Tado Support, "What happens when the internet connection is temporarily lost? …" (2025-01-29) – https://support.tado.com/en/articles/3477781-what-happens-when-the-internet-connection-is-temporarily-lost-can-i-still-control-my-heating-or-air-conditioning-using-tado
5. Tado Support, "How does Offline Smart Schedule work for V3+ devices?" (2024-09-02) – https://support.tado.com/en/articles/9691629-how-does-offline-smart-schedule-work-for-v3-devices
6. Tado Help (X), "How can I install and operate my tado° X devices without an Internet connection?" (search excerpt) – https://help.tado.com/en/articles/9405303-how-can-i-install-and-operate-my-tado-x-devices-without-an-internet-connection
7. Tado Help (X), "The Bridge X has disconnected from the internet. How can I fix this?" (2026-03-11) – https://help.tado.com/en/articles/9019394
8. Tado Support, "Limitation for REST API usage" (2026-01-27) – https://support.tado.com/en/articles/12165739-limitation-for-rest-api-usage
9. Tado Help, "How do I authenticate to access the REST API?" (2025-03-04) – https://help.tado.com/en/articles/8565472-how-do-i-authenticate-to-access-the-rest-api
10. GitHub home-assistant/core #151223, "Upcoming changes to the tado° API" (opened by the official `tado-com` account 2025-08-27; Tado reply 2025-09-02; user comment 2026-10-30) – https://github.com/home-assistant/core/issues/151223
11. GitHub home-assistant/core #162858, "tado Integration API Rate Limits – proposal for solutions" (2026-02-12 to 2026-06-17) **(secondary)** – https://github.com/home-assistant/core/issues/162858
12. Home Assistant docs, Tado integration – https://www.home-assistant.io/integrations/tado/
13. openHAB Community, "Tado API limits & HomeKit binding" (2025-09) **(secondary)** – https://community.openhab.org/t/tado-api-limits-homekit-binding/166127
14. Home Assistant Community, "Tado rate limiting API calls", page 2 (2025-09/10) **(secondary)** – https://community.home-assistant.io/t/tado-rate-limiting-api-calls/928751?page=2
15. hiall-fyi/tado_ce README **(secondary)** – https://github.com/hiall-fyi/tado_ce
16. hiall-fyi/tado_ce Discussion #219, "HomeKit Local Control – Looking for Early Testers" (2026-04/05; see `?sort=new` view for the 2026-04-26/28 comments) **(secondary)** – https://github.com/hiall-fyi/tado_ce/discussions/219?sort=new
17. hiall-fyi/tado_ce Issue #380 (2026-10-16 to 2026-11-02) **(secondary)** – https://github.com/hiall-fyi/tado_ce/issues/380
18. hiall-fyi/tado_ce Issue #392 (2026-10-28) **(secondary)** – https://github.com/hiall-fyi/tado_ce/issues/392
19. hiall-fyi/tado_ce Issue #335 (2026-08-16 to 2026-09-06) **(secondary)** – https://github.com/hiall-fyi/tado_ce/issues/335
20. hiall-fyi/tado_ce Issue #384 (2026-10-17 to 2026-10-20) **(secondary)** – https://github.com/hiall-fyi/tado_ce/issues/384 (body and comments via https://api.github.com/repos/hiall-fyi/tado_ce/issues/384)
21. banter240/tado_hijack Issue #163 (2026-10-23) **(secondary)** – https://github.com/banter240/tado_hijack/issues/163
22. openHAB tado° binding documentation **(secondary)** – https://www.openhab.org/addons/bindings/tado/
23. Go package `github.com/clambin/tado` (Get/SetDefaultOverlay) **(secondary)** – https://pkg.go.dev/github.com/clambin/tado/v2
24. Community OpenAPI spec `tado-api.yaml` (termination types) **(secondary)** – https://github.com/fguiraldelli/openhab2-addons/blob/master/bundles/org.openhab.binding.tado/src/main/api/tado-api.yaml
25. 9to5Mac, "UK HomeKit: Tado offers a solid smart home thermostat ecosystem…" (2023-11-14) **(secondary)** – https://9to5mac.com/2023/11/14/uk-homekit-tado-smart-home-thermostat/
26. homebridge-plugins/homebridge-tado README (MANUAL / AUTO / TIMER modes) **(secondary)** – https://github.com/homebridge-plugins/homebridge-tado
27. Tado Support, "What is Auto-Assist?" (2026-10-22) – https://support.tado.com/en/articles/3387221-what-is-auto-assist
28. Tado Shop, "Auto-Assist 5-year pass" (search excerpt) – https://shop.tado.com/en/products/auto-assist-5-year-pass
29. Tado Support, "How does Open Window Detection work?" (2026-09-03) – https://support.tado.com/en/articles/3387308-how-does-open-window-detection-work
30. Tado Support, "What are Quick Actions for tado° V3+?" – https://support.tado.com/en/articles/4996736-what-are-quick-actions-for-tado-v3
31. Tado Support, "How do I set up my tado° Room Smart Schedule?" (2024-09-04) – https://support.tado.com/en/articles/3387209-how-do-i-set-up-my-tado-room-smart-schedule
32. Tado Help, "What is Preheat Before Arrival?" (search excerpt) – https://help.tado.com/en/articles/12381323-what-is-preheat-before-arrival
33. Tado Support, "What does the Geofencing switch do for a time block in my Smart Schedule?" (2024-08-28) – https://support.tado.com/en/articles/3477795-what-does-the-geofencing-switch-do-for-a-time-block-in-my-smart-schedule
34. Tado Support, "Why does my tado° start heating before the time I have set in the Smart Schedule?" (Early Start, 2022-09-20) – https://support.tado.com/en/articles/3478195-why-does-my-tado-start-heating-before-the-time-i-have-set-in-the-smart-schedule
35. Tado Support, "What is Child Lock?" (2024-06-27) – https://support.tado.com/en/articles/4849684-what-is-child-lock
36. Tado Support, "How can I deactivate Child Lock when the Smart Radiator Thermostat can't connect to the app?" (search excerpt) – https://support.tado.com/en/articles/4849690-how-can-i-deactivate-child-lock-when-the-smart-radiator-thermostat-can-t-connect-to-the-app
37. Tado Support, "I think that the real inside temperature is higher/lower than what tado° is showing…" (temperature offset, 2024-07-15) – https://support.tado.com/en/articles/3405606-i-think-that-the-real-inside-temperature-is-higher-lower-than-what-tado-is-showing-what-can-i-do
38. Tado Support, "How can I get started with the tado° app?" (2026-10-21) – https://support.tado.com/en/articles/4190245-how-can-i-get-started-with-the-tado-app
39. Tado Support, Energy IQ article (search excerpt) – https://support.tado.com/en/articles/6185879
40. Tado Help, "How do I add my consumption data for Energy IQ?" (search excerpt) – https://help.tado.com/en/articles/7188026-how-do-i-add-my-consumption-data-for-energy-iq
41. Tado Support, "Where can I find a history of my heating or cooling activity?" (search excerpt) – https://support.tado.com/en/articles/5086312-where-can-i-find-a-history-of-my-heating-or-cooling-activity
42. Tado Support, hot water Smart Schedule (search excerpt) – https://support.tado.com/en/articles/3387223
43. Tado Help, "What user roles can be assigned in my tado° Home?" (search excerpt) – https://help.tado.com/en/articles/14121259-what-user-roles-can-be-assigned-in-my-tado-home
44. Tado Support, inviting users (search excerpt) – https://support.tado.com/en/articles/3436237
45. Tado press release, "From Automation to Intelligence: tado° Turns 15 Years of Data Into AI-Powered Heating Savings" (search excerpt) – https://www.tado.com/en/press/from-automation-to-intelligence-tadodeg-turns-15-years-of-data-into-ai-powered-heating-savings
46. tado° Community, "V3+ users can now request Offline Schedule" and "[Released] Develop a 'basic backup schedule' mode…" (search excerpts only; URLs now redirect to tado.com/help) **(secondary, Low)** – https://community.tado.com/en-gb/discussion/23792/v3-users-can-now-request-offline-schedule ; https://community.tado.com/en-gb/discussion/comment/6363
47. Bas on Tech, "Tado° smart thermostat in Home Assistant without internet or cloud app" (2024-01-11) **(secondary)** – https://basontech.com/blog/tado-smart-thermostat-in-home-assistant-without-internet-or-cloud-app/
48. PyTado API documentation (timetable IDs) **(secondary)** – https://wmalgadey.github.io/PyTado/api
49. libtado documentation (authentication, schedule blocks by `dayType`) **(secondary)** – https://libtado.readthedocs.io/en/latest/api/authentication/ ; https://libtado.readthedocs.io/en/latest/faq/
50. tado° Community, "Geofencing radius" (search excerpt) **(secondary, Low)** – https://community.tado.com/en-gb/discussion/17467/geofencing-radius
51. Tado Help (X), Quick Action button on X devices (search excerpt) and community "Boost individual room" (search excerpt) **(secondary, Low)** – https://help.tado.com/en/articles/16785173 ; https://community.tado.com/en-gb/discussion/8776/boost-individual-room
