# Changelog

All notable changes to Heatwise are recorded here, one entry per release, newest first.
Each entry uses the sections *Added*, *Changed*, *Fixed*, *Removed* and *Compatibility*
where they apply ([docs/11 – Changelog](docs/11-updates-and-versioning.md#changelog)).
Versions are computed from git ([docs/11 – Computed version](docs/11-updates-and-versioning.md#computed-version));
add notes under `## [Unreleased]` and the Prepare release workflow turns it into the release entry.

## [1.0.0-beta.77] - 2026-12-12

### Added

- "Use automatic" under Home, Away and Off when the mode was set by hand. It hands the mode back to presence: Away while everyone is away, otherwise Home.
- A "Heatwise is starting…" screen while Home Assistant or Heatwise is still starting, in place of the "not set up" screen. The app checks again every few seconds and opens on its own once Heatwise is ready.

### Changed

- Moving between screens now slides like iOS: a new screen pushes in from the right, Back slides it away, and screens no longer overlap while they change. Going forward starts at the top of the page, and Back returns to where you were.
- "Keep this until" on a room uses a slider again, from 5 minutes to 12 hours, then Next schedule change and Until I change it.
- Shorter presence captions on a schedule period, such as "16° when everyone's away."

### Fixed

- An admin whose Heatwise entry is disabled now sees the "not set up" screen instead of "starting".
- "Keep editing" after the browser's Back button no longer opens the "Discard changes?" dialog twice.
- "Use automatic" keeps a 4.5 to 1 contrast while a mode change is being sent.

### Removed

- The week overview on the schedule.
- The "Heating is off outside these times" sentence under the schedule.
- The "Heatwise is starting…" banner and toast on the "not set up" screen.
- The Custom length in "Keep this until", which the slider replaces.

### Compatibility

- New websocket command `heatwise/mode/auto` (control permission) returns the global mode to presence. Stored data is unchanged.

## [1.0.0-beta.70] - 2026-12-11

### Added

- Day-bar editing on the schedule: tap a period on the 24-hour bar to select it, then drag its two handles (or use the arrow keys) to move its start or end in 15-minute steps, and tap an empty part of the bar to add a 2-hour period there.
- Repeat views on the schedule: Same every day, Weekdays and weekend, or Different each day. The view follows from the days you have, and editing a group changes every day in it.
- Week overview on the schedule, with a flag on days that have no heating or that differ from their Weekdays, Weekend or Every day group, and a tap to open that day.
- Undo on the schedule: an Undo button next to Save steps back through your edits, and deleting a period or copying a day shows an Undo toast.
- "Split at", "Merge with previous" and "Merge with next" in the period sheet, and "Copy Monday to other days" with a day picker.
- A Custom length in "Keep this until" on a room, from 5 minutes to 12 hours.
- A Boost countdown on a room: the button reads "Stop boost" with the minutes left.
- Status chips on the Home room cards for Manual (in the app, on the device, found on the device, in Home Assistant), Boost, Arriving and Away, and clear Unavailable, stale reading and "Setting to" states.
- A light and a dark theme with new design tokens. Dark is the default, and Settings still offers System, Light and Dark.

### Changed

- Home, Room and Schedule are redesigned in the new Simple (iOS-style) look: a large Home title, room cards with a status line, a 270 degree dial on Room, and a periods list with a 24-hour bar on Schedule.
- Resume all on Home now appears only when 2 or more rooms are on manual. A single manual room has Resume schedule on its own card.
- "Keep this until" on a room now shows only while the room is on manual.
- Off on the schedule is now the gap between periods. Heatwise still saves it as off blocks, so existing schedules load unchanged.
- New schedule periods follow presence by default ("Only when someone's home" is on).

### Fixed

- The room card on Home said "Setting to" the old target while a new one was being sent. It now names the target being sent.
- The back arrow on a screen went forward in the browser history instead of back.
- Room cards, schedule rows and the "Keep this until" choices are now announced by the text you see, and text on screens that are not live is no longer faded, so contrast stays above 4.5 to 1.
- Chips, "Resume all", status lines, week flags, the dial temperature and long room names no longer break or leave the screen at 200 % text size.
- The schedule's day-bar handles are now 44 pixels wide, and Home temperatures, the schedule title and the "Keep this until" custom row no longer break or overflow at 200 % text size.

### Removed

- The Off switch in the schedule block sheet: delete or shorten a period to turn a stretch off.
- The seven day strips and the draggable block boundaries on the schedule, replaced by the day bar and its handles.

## [1.0.0-beta.49] - 2026-12-10

### Added

- Schedule blocks follow presence by default, so they drop to the away temperature while everyone is away. To keep a block heating even when nobody is home (for example while a cleaner or dog-walker is in), open the block, tap "More options" and turn off "Only when someone's home". Blocks set this way show a small house icon on the schedule strip and an "Ignores presence" label in the block editor.

### Compatibility

- Schedule blocks accept an optional `respect_presence` boolean in `heatwise/schedules/set` (missing means `true`; any other type is rejected with rule SCH-8). Existing schedules need no migration.

## [1.0.0-beta.45] - 2026-12-08

### Added

- Presence (geofencing) using Home Assistant people. A new Presence settings page lets you choose who counts, an optional approach zone and an approach timeout (10–240 minutes, default 60) after which someone who has not arrived counts as away again. With "Switch Home and Away automatically" on, the house goes Away when everyone has left and Home when someone returns; when someone enters the approach zone, rooms that follow presence go back to their schedule before arrival.
- Away mode: Home has an Away option next to Home and Off, and Home Assistant gets an "Away" switch, an Away option on the Mode select and a "House presence" sensor (disabled by default). Away set by hand holds until you change it; approaching home does not lift it.
- Away temperature: a "Default away temperature" in Household defaults (5–21 °C, default 16 °C), and in each room's settings an optional "Away temperature" and a "Follow presence" switch.
- Home shows a one-line caption explaining the current mode, for example that someone is on the way home, or that the mode was set by hand and presence could change it.

### Changed

- Drawers slide up when opened and slide back down when closed, including when closed with the phone's Back button; dialogs fade in and out, and the dimmed background fades with them. Buttons in a closing drawer or dialog no longer respond to taps.
- Moving between pages briefly cross-fades the page content; the header and navigation stay still. Changes within the same page don't fade, and the first page load doesn't either.
- Room tiles fade to their new colour when a room starts or stops heating, instead of switching instantly. Chips, temperature readouts, the segmented control and selected schedule blocks fade their colours the same way.
- Notifications (toasts) slide in and fade out, and the banner at the top fades in and out.
- All of these are brief (0.15–0.25 s) and are switched off when the device is set to reduce motion.
- Room tiles no longer grow when the house goes Away or someone is on the way home: a small "Away" or "Arriving" chip appears next to the room name instead of an extra line, and the away temperature is shown once, in the tile's target.

### Fixed

- At 200 % text, words such as "Unknown" and "recommended" on the Presence settings page and in drop-down values no longer break in the middle; the person's state wraps onto its own line instead.
- On a tablet or wider screen, Manage rooms and the other settings, rooms, schedule and backup pages now have the same width as the main Settings page, so the content no longer shifts sideways when moving between them.

### Compatibility

- This release migrates your data (Store 1.1 → 1.2, adding the away temperature default and the presence settings); create a backup first.
- New admin WebSocket command `heatwise/presence/candidates`; `heatwise/mode/set` now accepts `away`. `api_version` is unchanged.
- New entities: the "Away" switch and the "House presence" sensor (disabled by default).

## [1.0.0-beta.17] - 2026-12-08

### Fixed

- Schedule: the page heading is now the room name with "Schedule" underneath, instead of "Room · Schedule" with a "Week overview" line. The day editor shows the day's name at its top.
- Schedule: Undo and Cancel stay side by side on one row instead of wrapping onto separate rows.
- Schedule: going back from a day you opened from the week view (browser Back or the arrow at the top) returns to all days instead of leaving the schedule; going back again leaves as before.
- Schedule: in a block's sheet, "Split this block…" now opens its own screen with the split time, Split and a Back button, instead of unfolding beside Done and Delete block.
- Duration picker: the ∞ ("until the next schedule change") mark now sits centred on its line on the slider instead of to the left of it.
- Room settings: the "When a room is changed by hand" option that follows the household setting now reads just "Use household default", without the "(currently: …)" note.

## [1.0.0-beta.10] - 2026-12-08

### Changed

- Version numbers are computed from git history (`version.json` plus the number of commits) instead of being typed in when preparing a release. Release builds get the plain version; other builds add the commit, e.g. `1.0.0-beta.9+g1a2b3c4`. The Prepare release workflow no longer asks for a version.
- Room detail: while a new target is being sent, the dial shows a small spinner and "Applying..." under the number instead of a pulsing disc behind the whole dial, which flickered on quick replies. The indicator stays at least 0.6 s once shown. The dial stays usable meanwhile, and the latest value you set is the one saved.

## [1.0.0-beta.8] - 2026-12-08

### Fixed

- Release build: `1.0.0-beta.7` was tagged but never published because the release checks failed (Python lint and two tests still expecting the old 15-minute minimum). This release contains everything listed under `1.0.0-beta.7`.

### Added

- Releases are prepared with the "Prepare release" GitHub Actions workflow, which bumps the version, builds and tests, and leaves a draft GitHub release for review.

### Compatibility

- Same as `1.0.0-beta.7`.

## [1.0.0-beta.7] - 2026-12-08

### Changed

- Room page: the "Until …" sheet is now a single slider instead of a list of options. It runs from 5 minutes to 12 hours, then "Until next schedule change", then "Until I resume", and shows when the change will end (with the day only when it crosses midnight). The sheet keeps the same height whatever you pick.
- Manual changes can now last as little as 5 minutes (was 15), in the room page slider and in each room's "For a set time" setting.
- Segmented controls (Home/Off, the block sheet) use a rounded-rectangle highlight, so longer labels no longer get clipped.
- Tado reminder: the banner now says the settings live in the tado° app and opens an in-app checklist instead of the manual-control timer page. "I've checked these" dismisses it, and Settings has "tado° app checklist" and "Remind me again" rows when a room uses a Tado HomeKit thermostat.
- Settings pages open from a cache and refresh quietly in the background, so moving in and out of settings no longer flickers. The cache is cleared when you leave Settings.

### Fixed

- Room settings and Household defaults no longer ask "Discard changes?" when nothing was changed, for example for a room whose stored policy has no duration or uses a retired policy type.
- Room page: the text in the "Until …" pill is centred.
- The Tado reminder could only be dismissed from Home Assistant's Repairs dialog; the Heatwise app can now acknowledge it.

### Compatibility

- New admin WebSocket command `heatwise/notices/reset`; `heatwise/rooms/override/set` and the room override policy accept `duration_min` from 5 to 720. `api_version` is unchanged. Otherwise the same as `1.0.0-beta.6`.

## [1.0.0-beta.6] - 2026-11-28

### Fixed

- Schedule editor: dragging a boundary no longer makes the timeline jump. The "Unsaved changes" indicator keeps its space whether or not there are changes, and the validation banner sits below the day timeline.
- Schedule editor: short blocks can be selected again. Boundary handles are now grabbed by a tab below the bar, so they no longer cover narrow blocks, and the handles still have a 48 px touch target.
- Schedule editor: the "Copy to" sheet no longer shifts when the first day is ticked or unticked.
- Room page: touch-scrolling over the temperature dial no longer changes the target temperature. Touch adjusts the dial only when the drag starts on its thumb, a cancelled drag reverts without sending anything, and the mouse wheel adjusts the dial only while it has focus.

### Changed

- Block sheet: splitting a block is now behind a collapsed "Split this block" control.

### Compatibility

- Same as `1.0.0-beta.5`.

## [1.0.0-beta.5] - 2026-11-28

### Fixed

- Release build: the repository uses immutable GitHub releases, so `1.0.0-beta.4` was published without `heatwise.zip` attached. The release workflow now creates a draft release, attaches the ZIP, then publishes it. `1.0.0-beta.5` contains everything listed under `1.0.0-beta.4`.

### Changed

- The repository moved to <https://github.com/brodie124/hass-heatwise>; the manifest's documentation and issue links and the config flow's Tado checklist link point there.

### Compatibility

- Same as `1.0.0-beta.4`.

## [1.0.0-beta.4] - 2026-11-27

### Fixed

- Release build: a timing-dependent backend test (room-removed signal) failed in the release run, so `1.0.0-beta.3` was tagged but never published. `1.0.0-beta.4` contains everything listed under `1.0.0-beta.3`.

### Compatibility

- Same as `1.0.0-beta.3`.

## [1.0.0-beta.3] - 2026-11-27

### Added

- Room settings: a room can use the household default for manual changes ("Use household default (currently …)"). It follows later changes to the default. New rooms use it unless a policy is chosen.

### Changed

- Settings: the room list is now "Manual changes per room" with a short explanation, and "Manage rooms" has its own "Rooms and thermostats" section.
- "Tado lease" is now "Tado manual-control timer". The page explains why Heatwise re-sends temperatures, and its modes, fields and help text are in plain language.
- Admin notices: the banner is no longer shown on Home (the settings button's dot covers it). Elsewhere it says what the notice is and links to the page that resolves it, and it scrolls with the page instead of staying pinned.
- Manage rooms: new-thermostat cards are marked "Action needed", the heading shows how many need a room, and the buttons are laid out consistently.

### Fixed

- "Discard changes?" no longer appears when leaving a new room opened from a new-thermostat suggestion without editing it.
- The confirm dialog has even spacing above and below its buttons.

### Compatibility

- No data migration. Existing rooms keep their own manual-change policy. `api_version` is unchanged (1); `override_policy` on a room may now be `null`, meaning "use the household default".
- Downgrading to `1.0.0-beta.2` after a room is set to the household default is not supported: restore a backup made before the upgrade instead.

## [1.0.0-beta.2] - 2026-11-25

### Fixed

- Release build: an order-dependent frontend test (overlay history) failed in CI, so `1.0.0-beta.1` was tagged but never published. `1.0.0-beta.2` is the first published pre-release and contains everything listed under `1.0.0-beta.1`.
- Validation: the HACS check is skipped while the repository is private, because the HACS action can only validate public repositories.

### Compatibility

- No data migration, no backup needed. `api_version` and `min_client_api_version` are unchanged (1).

## [1.0.0-beta.1] - 2026-11-24

### Added

- First MVP release: Home Assistant custom integration `heatwise` (config flow, single config entry, Store-based data, `climate`-entity control logic).
- Bundled web app served at `/heatwise/` with its own hand-written service worker (versioned cache, offline start from the cached shell, update toast) and web app manifest.
- Link-only sidebar panel that opens the app in a new browser tab.
- Release tooling: CI (Python, frontend, version consistency), hassfest and HACS validation, and a release workflow that publishes `heatwise.zip`.

### Compatibility

- First release; there is no earlier version to migrate from. No data migration, no backup needed.
- `api_version` 1 (initial). `min_client_api_version` 1 (initial).
- Minimum Home Assistant version: 2026.11.0.
