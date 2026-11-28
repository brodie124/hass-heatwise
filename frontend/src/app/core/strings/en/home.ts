// S-01 Home (05 § S-01, IR-10, IR-13, IR-21).
export const HOME_STRINGS = {
  title: 'Heatwise',
  modeLabel: 'Heating mode',
  modeHome: 'Home',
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
