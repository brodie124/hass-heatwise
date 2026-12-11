// S-08 Setup and empty states (05 § S-08).
export const SETUP_STRINGS = {
  // Not set up or not loaded
  notSetUpTitle: 'Heatwise is not set up in Home Assistant yet.',
  notSetUpAdminMessage: 'Add the Heatwise integration in Home Assistant, then come back to this page.',
  notSetUpNonAdmin: 'Heatwise is not set up yet. Ask a Home Assistant administrator.',
  notSetUpStarting: 'If Home Assistant has just started, this page checks again every few seconds.',
  openSetup: 'Set up Heatwise',
  // Starting: Home Assistant (re)started and Heatwise is not answering yet
  startingTitle: 'Heatwise is starting…',
  startingMessage: 'This usually takes a few seconds.',
  // 05 S-08: My Home Assistant redirect (domain heatwise)
  configFlowStartUrl: 'https://my.home-assistant.io/redirect/config_flow_start/?domain=heatwise',

  // No rooms
  noRoomsTitle: 'Add your first room',
  noRoomsAdminHint:
    'One Home Assistant area per heating room; levels such as Upstairs belong in HA floors. If an area covers several rooms, untick it and create those rooms yourself.',
  noRoomsNonAdmin: 'No rooms yet. Ask a Home Assistant administrator to add them.',
  importFromAreas: 'Import from areas',
  createRoom: 'Create room',
  newThermostats: 'New thermostats',
  newThermostatsRow: (count: number) => (count === 1 ? '1 thermostat is waiting' : `${count} thermostats are waiting`),

  // Data reset (acknowledge)
  dataResetAcknowledged: 'Notice acknowledged',
  dataResetAckFailed: 'The notice could not be acknowledged.',
};
