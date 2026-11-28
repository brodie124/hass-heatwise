# Heatwise dev environment

A real Home Assistant 2026.11 in Docker with four simulated thermostats, the integration mounted
live from `custom_components/heatwise`, and the built UI served at `/heatwise/`. For local
development only — nothing here ships, and nothing here is Tado hardware (no HV test can be run
with it).

## Start

From the repo root (needs Docker Desktop running and Node):

```powershell
powershell -ExecutionPolicy Bypass -File dev/up.ps1
```

This builds the UI (`frontend` → `custom_components/heatwise/www/`), then starts or restarts the
`heatwise-dev-ha` container. After a Python change, restart HA (`docker restart heatwise-dev-ha`);
after a UI change, run `dev/up.ps1` again (or `-SkipBuild` to just restart).

## First run

1. Open <http://localhost:8123> and create the owner account (onboarding).
2. Optional but recommended: Settings → Areas, create areas (Living room, Kitchen, Bedroom,
   Office) and assign each `climate.*_thermostat` entity to its area. Heatwise imports one room
   per area; thermostats without an area show up as "new thermostat" suggestions instead.
3. Settings → Devices & Services → Add integration → **Heatwise**.
4. Open <http://localhost:8123/heatwise/> (or the Heatwise sidebar link).

## Simulating things

| To simulate | Do this in Home Assistant |
|---|---|
| Room temperature changes | Move the `input_number.*_temp` slider |
| A change on the thermostat itself | Change the thermostat's target in HA's own climate card |
| A thermostat going offline | Developer tools → States → set the climate entity to `unavailable` |
| A new thermostat | Add another `generic_thermostat` to `dev/config/configuration.yaml` and restart |

`generic_thermostat` is not the Tado HomeKit profile; to exercise the lease, set a room's zone
profile to `tado_homekit` in the room editor.

## Reset

```powershell
docker compose -f dev/docker-compose.yml down
```

Delete everything in `dev/config/` except `configuration.yaml` to start from a fresh HA.
