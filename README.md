# Heatwise

> [!NOTE]
> **Built with AI.** Heatwise's specification was written by its human maintainer; the code, tests and other documentation were written by AI coding agents working under the maintainer's direction. Treat it accordingly. Read the code and try it on your own setup before you rely on it to heat your home.

[![Open in HACS / Marketplace](https://my.home-assistant.io/badges/marketplace_repository.svg)](https://my.home-assistant.io/redirect/marketplace_repository/?owner=brodie124&repository=hass-heatwise&category=integration)
[![Add integration](https://my.home-assistant.io/badges/config_flow_start.svg)](https://my.home-assistant.io/redirect/config_flow_start/?domain=heatwise)

Source, releases and issues: <https://github.com/brodie124/hass-heatwise>

Heatwise is a Home Assistant custom integration for heating control, with its own small web app that feels like the Tado app instead of like Home Assistant. It is meant to keep a Tado V3+ home heating simply and predictably without the Tado app, the Tado cloud or a subscription.

- **Home Assistant is the brain.** Heating decisions are made inside Home Assistant, from standard `climate` entities. Tado's own fallback schedule remains the safety net when Home Assistant is not running.
- **A Tado-like app.** Rooms, temperatures and one dial. It is a web app (installable as a PWA on Android and desktop browsers) served by the integration at `/heatwise/`.
- **A sidebar link.** Heatwise adds a sidebar entry in Home Assistant that opens the app in a new browser tab.
- **No YAML, no other custom components.** Set-up is a short config flow.

The full design is in [`docs/`](docs/README.md).

> **Status:** pre-release (beta) for testing (see [CHANGELOG.md](CHANGELOG.md)). It has not been verified on real heating hardware.

## Requirements

- Home Assistant **2026.11.0 or newer**.
- Thermostats available to Home Assistant as `climate` entities.
- **One Home Assistant area per heating room.** Put levels such as Upstairs and Downstairs in Home Assistant *floors*, not areas, and assign every thermostat to its room's area. Heatwise uses the areas to suggest rooms during set-up.

## Installation

Heatwise installs through HACS (the Home Assistant Marketplace from 2026.11).

1. Click the **Open in HACS / Marketplace** badge above, or search for Heatwise in HACS / the Marketplace, and download it.
2. Restart Home Assistant.
3. Click the **Add integration** badge above, or go to *Settings → Devices & services → Add integration → Heatwise*, and follow the short set-up wizard.
4. Open Heatwise from the new sidebar entry, or go to `https://<your Home Assistant address>/heatwise/` directly.

Only one Heatwise entry can exist: a second attempt to set it up is refused with `single_instance_allowed`.

## Updating

Update from HACS / the Marketplace and restart Home Assistant. The web app updates itself on the next load. Until the restart has finished, the app may tell you to restart Home Assistant to finish updating Heatwise.

## Uninstalling

To uninstall, first delete the Heatwise integration entry (*Settings → Devices & services*), then remove it in HACS / Marketplace.

Deleting the entry first lets Heatwise remove its data (`.storage/heatwise`). If you remove the integration in HACS / Marketplace first, that file is left behind and can be deleted by hand.

## Development

Heatwise lives in one repository:

| Path | Contents |
|---|---|
| `custom_components/heatwise/` | The integration (Python). `www/` is the built web app: build output, never committed |
| `frontend/` | The Angular web app source; `frontend/static/` holds the hand-written service worker, sidebar panel, manifest and icons |
| `scripts/` | Node scripts that assemble and check the release |
| `docs/` | The specification and decision records |

### Commands

Python (Python 3.14; the project runs the Python tooling in WSL, see `scripts/dev/`):

```
pip install -r requirements_test.txt
ruff check .
ruff format --check .
pytest
```

Web app (Node 24 LTS, from `frontend/`):

```
npm ci
npm run lint
npm test
npm run build
```

Assemble the built app into the integration (writes `custom_components/heatwise/www/`, then prints the size report against the 5 MiB / 500 file budget):

```
node scripts/build-ui.mjs
```

Checks and script tests (Node only, no packages to install):

```
node scripts/check-versions.mjs
node --test scripts/test/
```

`node scripts/gen-icons.mjs` regenerates the icons in `frontend/static/icons/`.

### Versions

Versions are computed from git, not typed in: `version.json` holds a template such as `1.0.0-beta.{height}`, and `{height}` is the number of commits since `version.json` last changed ([docs/11 – Computed version](docs/11-updates-and-versioning.md#computed-version)). `node scripts/version.mjs get` prints the version of the current commit, and `node scripts/version.mjs stamp` writes it into `manifest.json` before `scripts/build-ui.mjs` copies it into the UI. The committed `manifest.json`, `frontend/package.json` and `UI_VERSION` hold the placeholder `0.0.0-dev`; `node scripts/check-versions.mjs` (and CI) fail otherwise. Release tags are exactly the version, for example `1.0.0`. To release, add notes under `## [Unreleased]` in `CHANGELOG.md` and run the Prepare release workflow.

### Releases

Pushing a version tag runs `.github/workflows/release.yml`. It builds the web app in production mode, runs the full test suite against the built tree and attaches `heatwise.zip` (the contents of `custom_components/heatwise/`, built web app included) to the GitHub release.

If a shipped service worker turns out to be broken, `node scripts/build-ui.mjs --kill-switch` assembles the tree with a worker that deletes the Heatwise caches and unregisters itself, for use in a patch release ([docs/05 SW-12](docs/05-web-ui.md#service-worker)).

## License

See [LICENSE](LICENSE) once it has been added.
