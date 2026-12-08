# Coverage: presence / geofencing (package p5)

Screens: S-01 Home (Home | Away | Off, caption, tile note), S-05b room settings (away temperature, Follow presence), S-05c household
defaults (default away temperature), S-05d Presence settings (ADR-021). **Simulated only**: two `person` entities and a zone in a
disposable Home Assistant; no phone, no hardware (HV-01..HV-17 need real Tado hardware).

## Seed

`dev/e2e/config-template/configuration.yaml` + `lib/sim-data.ts` (kept in sync; env:up fails when one is missing):

| Entity | Role |
|---|---|
| `person.e2e_alice` ("E2E Alice"), `person.e2e_bob` ("E2E Bob") | tracked by `device_tracker.e2e_alice_phone` / `e2e_bob_phone` |
| `zone.near_home` ("Near home", about 5 km north of `zone.home`, radius 1.5 km) | the approach zone |

No login or companion app is needed: a spec moves a person by writing the **tracker state through REST** (`POST /api/states`,
`Presence.move()` in `fixtures/presence.ts`): `home`, `Near home` (the zone's name, what a tracker inside a zone reports) or `not_home`.
HA derives a zone's `persons` list from the person's `in_zones`, which a person copies from its tracker's `in_zones` attribute, so
`TRACKER_ATTRS` (`lib/sim-data.ts`) sets `in_zones` and the coordinates per whereabouts. The bootstrap puts both persons at home; both
persons being home and `presence.participants` being `[]` is the default of every other group, so nothing else changes.

## Specs → IDs

Spec: `tests/presence/presence.spec.ts`; page objects `pages/presence/` (`presence-settings.page.ts`, `presence-home.page.ts`,
`away-settings.page.ts`); fixture `fixtures/presence.ts` (extends the settings group's `world`). All 9 projects.

| Journey | What it covers | IDs |
|---|---|---|
| (a) Configure | Presence page: both persons listed unticked, auto mode on, zone list offers *Near home* and not `zone.home`; tick both, pick the zone, Save; `settings/get` holds the person ids and `zone.near_home`; the live status lists both and `house_presence` is home | FR-330..FR-333, FR-311 |
| (b) Both leave | Home: *Away* selected, caption "Everyone's away", every tile an "Away" chip with a 16° target; server `mode away / mode_source presence / house_presence away / everyone_away` | FR-302, FR-310, FR-311, FR-333 |
| (c) Approach | one person enters the zone: caption "Someone is on the way home · following schedule", tiles an "Arriving" chip, rooms' reason `arriving` and target not the away target; `house_presence arriving` | FR-313, FR-310, FR-330, FR-333 |
| (d) One home | one person gets home: *Home* selected, no caption, no away note | FR-310, FR-311, FR-302 |
| (e) Manual hold | *Away* picked while presence says home: caption "Set manually", `mode_source manual`, survives a reload; the next home→away change hands control to presence ("Everyone's away"), away→home switches to Home | FR-312, FR-301, FR-311 |
| (f) Away temperatures | household default 15 (Household defaults), Lounge's own 14, Follow presence off for Study: each saved (`settings/get`, `rooms/list`), then with both persons away Bathroom Away with 15°, Lounge Away with 14°, Study no chip | FR-302, FR-303, FR-241, FR-333 |

State between tests: `presence` fixture puts both persons home first and afterwards clears the participants, sets the mode to Home and
moves the persons home; the `world` fixture then restores settings and room fields (`away_temp`, `presence_enabled`).

## Not covered here

The approach **timeout** (10 to 240 minutes of real time), unknown/unavailable persons and `presence.auto_mode` off. The HA entities (Away switch,
mode select with `away`, house presence sensor disabled by default) are checked in `tests/ha/entities.spec.ts` (catalogue, registry); driving the
Away switch from HA is covered by the backend tests. The Presence page is in the shared `SCREENS` list, so it gets axe, keyboard, target-size,
text-scale and visual coverage with the other settings pages.

## Bugs found

None.
