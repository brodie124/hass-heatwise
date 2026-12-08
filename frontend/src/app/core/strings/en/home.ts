// S-01 Home (05 § S-01, IR-10, IR-13, IR-21).
export const HOME_STRINGS = {
  title: 'Heatwise',
  modeLabel: 'Heating mode',
  modeHome: 'Home',
  modeAway: 'Away',
  modeOff: 'Off',
  // IR-10: "Heating off · Undo" for 8 s.
  heatingOff: 'Heating off',
  undo: 'Undo',
  modeNotChanged: (mode: string) => `Mode not changed – it is still ${mode}`,
  modeUnsupported: 'This mode cannot be set here yet.',
  resumeAll: 'Resume all',
  roomsOnManual: (count: number) => (count === 1 ? '1 room on manual' : `${count} rooms on manual`),
  resumeAllFailed: 'Could not resume the schedules. Try again.',
  settings: 'Settings',
  settingsNeedsAttention: 'Settings, needs attention',
  // One-line caption under the mode control (05 § S-01, IR-01: wording keyed off the server's reason_text_key).
  captionEveryoneAway: "Everyone's away",
  captionSomeoneArriving: 'Someone is on the way home · following schedule',
  captionSetManually: 'Set manually',
  captionArriving: 'Someone is on the way home',
  // Tile chip in the header row (05 § Per-room states). Short, so the tile keeps its size; the target is already in the
  // readout and the mode caption explains the arriving state in full.
  tileAway: 'Away',
  tileArriving: 'Arriving',
  roomList: 'Rooms',
  roomsLoading: 'Loading rooms',
  disabled: 'Disabled',
  // Accessible names of the status glyphs (05 § S-01 table).
  glyphUnavailable: 'Thermostat not responding',
  glyphManualOnDevice: 'Manual – set on device',
  glyphManualFoundOnDevice: 'Manual – found on device',
  glyphBoost: 'Boost',
  glyphManual: 'Manual',
  glyphManualInHa: 'Manual – set in Home Assistant',
  heating: 'heating',
  currentTemperature: 'Current temperature',
  targetTemperature: 'Target',
  // One announcement per tile (IR-21): "Living room, 20.8 degrees, target 23 degrees, Manual, heating".
  tileLabel: (parts: readonly string[]) => parts.join(', '),
  readingStale: (age: string) => `Last reading ${age} ago`,
};
