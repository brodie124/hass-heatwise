// S-05 Settings (index, general, room settings, household defaults, Tado manual-control timer).
export const SETTINGS_STRINGS = {
  title: 'Settings',
  generalTitle: 'General',
  roomTitle: 'Room settings',
  defaultsTitle: 'Household defaults',
  leaseTitle: 'Tado manual-control timer',
  presenceTitle: 'Presence',

  // --- S-05 index (05 wireframe) ---
  sectionGeneral: 'General',
  sectionRooms: 'Manual changes per room',
  roomsNote: 'How long a temperature you set by hand lasts in each room.',
  sectionManage: 'Rooms and thermostats',
  sectionHousehold: 'Household',
  appearance: 'Appearance',
  about: 'About',
  manageRooms: 'Manage rooms',
  manageRoomsHint: 'Add, rename, split or archive rooms',
  newThermostat: 'New thermostat found',
  newThermostatsCount: (count: number) => (count === 1 ? '1 new thermostat' : `${count} new thermostats`),
  defaultsRow: 'Defaults (frost, boost, override)',
  leaseRow: 'Tado manual-control timer',
  presenceRow: 'Presence',
  presenceRowHint: 'Automatic Home and Away',
  tadoChecklistRow: 'tado° app checklist',
  tadoChecklistHint: 'Settings to check in the tado° app',
  tadoChecklistRemind: 'Remind me again',
  tadoChecklistRemindHint: 'Show the reminder banner again',
  tadoChecklistReminded: 'The reminder will show again.',
  tadoChecklistRemindFailed: 'Could not reset the reminder. Try again.',
  leaseValueRenewSame: 'Re-sends the same temperature',
  leaseValueRenewNudge: 'Nudges, then restores',
  leaseValueAligned: 'Matches the Tado schedule',
  leaseValueDisabled: 'Off (not using Tado)',
  backupRow: 'Backup (export / import)',
  // 05 S-05: shown to non-admins instead of the admin sections.
  adminOnlyNote: 'More settings are available to Home Assistant administrators.',
  roomsLoading: 'Loading room settings',

  // --- S-05a General ---
  themeLabel: 'Theme',
  themeSystem: 'System',
  themeLight: 'Light',
  themeDark: 'Dark',
  themeHint: 'This is saved on this device only.',
  aboutHeading: 'About',
  aboutUiVersion: 'App version',
  aboutIntegrationVersion: 'Integration version',
  aboutApiVersion: 'API version',
  aboutHaUrl: 'Home Assistant address',
  aboutUnknown: 'Not available',
  // FR-004: the uninstall order.
  uninstallNote: 'To remove Heatwise, delete its integration in Home Assistant first, then remove it in HACS.',
  signOut: 'Sign out',
  signOutLabel: 'Sign out of Heatwise',

  // --- override policy (05 S-05b / S-05c, FR-218) ---
  policyLabel: 'When a room is changed by hand',
  policyHint: 'This is how long a change made in the app, on a thermostat or in Home Assistant lasts.',
  policyUntilNextBlock: 'Until next schedule change',
  policyFixedDuration: 'For a set time',
  policyUntilResumed: 'Until I resume',
  policyDurationLabel: 'Duration',
  policyDurationHint: '5 to 720 minutes',
  policyDurationSuffix: 'min',
  policyDurationRange: 'Enter a whole number of minutes from 5 to 720.',
  // Index row value, for example "Manual: next block".
  policyValueUntilNextBlock: 'Manual: next block',
  policyValueFixedDuration: (minutes: number) => `Manual: ${minutes} min`,
  policyValueUntilResumed: 'Manual: until resumed',
  // Use-household-default choice (a room with no policy of its own follows the household default).
  policyInherit: 'Use household default',
  policyCurrentFixedDuration: (minutes: number) => `For ${minutes} min`,
  policyValueInherited: (current: string) => `Household default · ${current}`,

  // --- S-05b Room settings ---
  roomHeading: (name: string) => `${name} settings`,
  roomLoadFailed: 'Could not load this room.',
  roomNotFound: 'This room no longer exists.',
  roomSave: 'Save',
  roomSaved: 'Room settings saved.',
  roomConflictTitle: 'This room was changed elsewhere.',
  roomConflictMessage: 'Someone else saved new settings for this room. Your changes were not saved.',
  roomConflictAction: 'Show latest',
  roomViewOnly: 'Only Home Assistant administrators can change room settings.',

  // --- S-05c Household defaults ---
  defaultsLoadFailed: 'Could not load the household defaults.',
  frostLabel: 'Frost protection temperature',
  frostHint: (min: string, max: string, unit: string) =>
    `The lowest temperature any room is heated to. ${min} to ${max} ${unit}.`,
  boostTempLabel: 'Boost temperature',
  boostTempHint: (min: string, max: string, unit: string) => `${min} to ${max} ${unit}.`,
  boostDurationLabel: 'Boost duration',
  boostDurationHint: '5 to 180 minutes',
  defaultPolicyHeading: 'Default override policy',
  defaultPolicyHint:
    'Applies to every room set to "Use household default", now and after any change here. Rooms with their own policy keep it.',
  defaultsSave: 'Save',
  defaultsSaved: 'Household defaults saved.',

  // --- S-05e Tado manual-control timer ---
  leaseIntro:
    'Tado treats every temperature Heatwise sends as a manual change that ends when the timer set in the Tado app runs out. Heatwise re-sends the temperature before then so it keeps control. If Home Assistant stops, the timer ends and Tado goes back to its own schedule.',
  leaseLoadFailed: 'Could not load the Tado timer settings.',
  leaseModeLabel: 'How Heatwise keeps control',
  leaseModeRenewSame: 'Re-send the same temperature (recommended)',
  leaseModeRenewNudge: 'Briefly nudge, then restore',
  leaseModeAligned: 'Match the Tado schedule (no re-sends)',
  leaseModeDisabled: 'Off (not using Tado)',
  leaseModeHintRenewSame: 'Sends the current temperature again before the timer ends. This is the default.',
  leaseModeHintRenewNudge:
    'Lowers the temperature by 0.5 °C for a few seconds, then restores it. Use this if re-sending the same value does not restart the timer.',
  leaseModeHintAligned:
    'Sends nothing extra and writes changes a little after each schedule change. Needs a Tado fallback schedule with the same blocks.',
  leaseModeHintDisabled: 'Heatwise does not keep the timer running. Only for thermostats that are not Tado.',
  // 05 S-05e: the warnings next to the timer settings (08 Tado app settings, item 1).
  leaseTimerWarning:
    'The timer length below must match "Manual Control on the tado° device" in the Tado app, set to Timer in every room. If they differ, rooms can fall back to the Tado schedule too early or too late.',
  leaseAlignedWarning:
    'Every room’s Tado fallback schedule must have exactly the same block boundaries as its Heatwise schedule, and the Tado app must be set to "Until next automatic change".',
  leaseDisabledWarning: 'Choose Off only for thermostats that are not Tado. Tado rooms need the timer kept running.',
  leaseTimerLabel: 'Timer set in the Tado app',
  leaseTimerHint: 'Must be the same as in the Tado app. 60 to 720 minutes.',
  leaseIntervalLabel: 'Re-send every',
  leaseIntervalHint: '30 minutes or more, and at least 20 minutes less than the timer.',
  leaseJitterLabel: 'Random spread between thermostats',
  leaseJitterHint:
    '0 to 15 minutes, so thermostats are not all re-sent at once. Re-send every minus the spread must be at least 25.',
  leaseNudgeDeltaLabel: 'Nudge size',
  leaseNudgeDeltaHint: '0.1 to 1.0 °C',
  leaseNudgeHoldLabel: 'Nudge hold time',
  leaseNudgeHoldHint: '2 to 30 seconds',
  leaseAlignedDelayLabel: 'Delay after a schedule change',
  leaseAlignedDelayHint: '0 to 600 seconds before Heatwise writes the new temperature',
  leaseFailureLabel: 'Warn after this many failed re-sends',
  leaseFailureHint: '1 to 10 in a row',
  minutesSuffix: 'min',
  secondsSuffix: 's',
  leaseSave: 'Save',
  leaseSaved: 'Tado timer settings saved.',
  errLeaseTimer: 'Enter a whole number of minutes from 60 to 720.',
  errLeaseInterval: 'Enter a whole number of minutes from 30 to 20 less than the timer set in the Tado app.',
  errLeaseJitter: 'Enter a whole number of minutes from 0 to 15.',
  errLeaseSpread: 'The re-send interval minus the random spread must be at least 25 minutes.',
  errLeaseNudgeDelta: 'Enter a size from 0.1 to 1.0 °C in steps of 0.1.',
  errLeaseNudgeHold: 'Enter a whole number of seconds from 2 to 30.',
  errLeaseAlignedDelay: 'Enter a whole number of seconds from 0 to 600.',
  errLeaseFailure: 'Enter a whole number from 1 to 10.',

  // --- S-05b away temperature / presence, S-05c default away temperature ---
  roomAwayTempLabel: 'Away temperature',
  roomAwayTempHint: (current: string) => `Leave empty to use the household default (${current}).`,
  roomAwayTempHintNoDefault: 'Leave empty to use the household default.',
  roomPresenceLabel: 'Follow presence',
  roomPresenceHint: 'Switch to the away temperature when the house is empty.',
  errAwayRange: (min: string, max: string, unit: string) => `Enter a value from ${min} to ${max} ${unit}, or leave it empty.`,
  awayDefaultLabel: 'Default away temperature',
  awayDefaultHint: (min: string, max: string, unit: string) =>
    `Used by rooms without their own away temperature. ${min} to ${max} ${unit}.`,

  // --- S-05d Presence (ADR-021) ---
  presenceIntro: 'Heatwise can switch the house to Away when everyone is out, using the people you choose below.',
  presenceCandidatesFailed: "Couldn't load the list of people and zones from Home Assistant. Showing what is saved.",
  presenceLoadFailed: 'Could not load the presence settings.',
  presenceSave: 'Save',
  presenceSaved: 'Presence settings saved.',
  presenceViewOnly: 'Only Home Assistant administrators can change presence settings.',
  presenceCurrent: 'Right now',
  presenceHouse: (state: string) => `House: ${state}`,
  presenceHouseHome: 'Home',
  presenceHouseArriving: 'Someone is on the way home',
  presenceHouseAway: 'Away',
  presenceHouseUnknown: 'Unknown',
  presenceAutoLabel: 'Switch Home and Away automatically',
  presenceAutoHint: 'When off, you set Home and Away yourself.',
  presenceParticipantsHeading: 'Who counts',
  presenceParticipantsHint: 'The house is Away when none of these people is home.',
  presenceState: (state: string) => {
    switch (state) {
      case 'home':
        return 'Home';
      case 'approaching':
        return 'On the way home';
      case 'away':
      case 'not_home':
        return 'Away';
      case 'unknown':
      case 'unavailable':
        return 'Unknown';
      default:
        return state;
    }
  },
  presenceStale: 'not heard from recently',
  presenceNoPersons: 'No people found in Home Assistant',
  presenceNoPersonsHint: 'Add a person in Home Assistant (Settings, People) and come back.',
  presenceNoParticipants: 'No one selected yet.',
  presenceZoneLabel: 'Approach zone',
  presenceZoneHint: 'Entering this zone counts as "on the way home". Optional.',
  presenceZoneNone: 'None',
  presenceZoneRadius: (radius: number) => `${radius} m`,
  presenceTimeoutLabel: 'Approach timeout',
  presenceTimeoutHint: 'How long someone can stay in the approach zone before it stops counting. 10 to 240 minutes.',
  errPresenceTimeout: 'Enter a whole number of minutes from 10 to 240.',
  presenceStatusHeading: 'Current status',
  presenceStatusEmpty: 'No participants selected.',

  // --- shared form text ---
  errWholeNumber: 'Enter a whole number.',
  errStep: 'Use steps of 0.5.',
  errRange: (min: string, max: string, unit: string) => `Enter a value from ${min} to ${max} ${unit}.`,
  errBoostDuration: 'Enter a whole number of minutes from 5 to 180.',
  // invalid_setting / invalid_format from the server (FR-012). One line per violation we cannot place on a field.
  serverRejectedTitle: 'The server did not accept these settings.',
  serverViolation: (rule: string) => `Rejected: ${rule}`,
  serverFieldViolation: (rule: string) => `Not accepted: ${rule}`,
  notLive: 'Settings can only be changed while Heatwise is connected.',
};
