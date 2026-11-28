// User-facing text for API error codes (04 § Conventions). Screens use `s.errors.forCode(code)` for a default
// message and branch on the code first when they have something more specific to say.
const MESSAGES = {
  unauthorized: 'You need to be a Home Assistant administrator to do this',
  notLive: 'Not connected right now. Try again when Heatwise is back online.',
  generic: 'Something went wrong. Try again.',
  revisionConflict: 'This was changed elsewhere.',
  invalidSchedule: 'This schedule is not valid.',
  invalidTarget: 'That temperature is not allowed for this room.',
  invalidSetting: 'One of the settings is not valid.',
  nameConflict: 'A room with this name already exists.',
  zoneInUse: 'A thermostat is already used by another room.',
  roomDisabled: 'This room is disabled.',
  phaseDisabled: 'This is not available in this version of Heatwise.',
  roomNotFound: 'This room no longer exists.',
  notSetUp: 'Heatwise is not set up in Home Assistant yet.',
};

function forCode(code: string): string {
  switch (code) {
    case 'unauthorized':
      return MESSAGES.unauthorized;
    case 'not_live':
    case 'not_connected':
    case 'connection_lost':
    case 'command_timeout':
      return MESSAGES.notLive;
    case 'revision_conflict':
      return MESSAGES.revisionConflict;
    case 'invalid_schedule':
      return MESSAGES.invalidSchedule;
    case 'invalid_target':
      return MESSAGES.invalidTarget;
    case 'invalid_setting':
      return MESSAGES.invalidSetting;
    case 'name_conflict':
      return MESSAGES.nameConflict;
    case 'zone_in_use':
      return MESSAGES.zoneInUse;
    case 'room_disabled':
      return MESSAGES.roomDisabled;
    case 'phase_disabled':
      return MESSAGES.phaseDisabled;
    case 'room_not_found':
      return MESSAGES.roomNotFound;
    default:
      return MESSAGES.generic;
  }
}

export const ERROR_STRINGS = {
  ...MESSAGES,
  // IR-06: "Not sent – Living room is still 21°"
  notSent: (roomName: string, value: string) => `Not sent – ${roomName} is still ${value}`,
  forCode,
};
