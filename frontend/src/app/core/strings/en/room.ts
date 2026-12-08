// S-02 Room detail (05 § S-02, § Per-room state mapping, IR-21, IR-26, NAV-02).
export const ROOM_STRINGS = {
  title: 'Room',
  loading: 'Loading room',
  // NAV-02
  notFoundTitle: 'This room no longer exists',
  deletedTitle: (name: string) => `${name} was deleted`,
  restore: 'Restore',
  openRoomManagement: 'Open room management',
  restoreFailed: 'Could not restore the room. Try again.',
  restored: (name: string) => `${name} was restored`,
  // Dial (IR-21): accessible name and value text.
  targetLabel: (name: string) => `${name} target temperature`,
  degrees: (value: string) => `${value} degrees`,
  off: 'Off',
  unknownTarget: 'Target unknown',
  decrease: 'Lower the target temperature',
  increase: 'Raise the target temperature',
  currentTemperature: 'Current temperature',
  humidity: (percent: string) => `Humidity ${percent}%`,
  // IR-06: under the dial while a change is being sent to Home Assistant. Three full stops, not '…': the UI font draws
  // the ellipsis glyph at mid-height, and the dots should sit on the baseline.
  applying: 'Applying...',
  settings: 'Room settings',
  // Status line (server state, presented per 05 § Per-room states).
  following: 'Following schedule',
  awayHeadline: (target: string) => `Away · ${target}`,
  arrivingHeadline: 'Someone is on the way home',
  arrivingDetail: 'following schedule',
  followingDetail: (target: string, until: string | null, next: string | null) => {
    if (until === null)
      return target;

    return next === null ? `${target} until ${until}` : `${target} until ${until}, then ${next}`;
  },
  offUntil: (time: string) => `Off until ${time}`,
  heatingOffForHome: 'Heating is off for the whole home',
  frostProtection: (value: string) => `Raised to frost protection (${value})`,
  roomDisabled: 'This room is disabled',
  manual: 'Manual',
  manualInHa: 'Manual – set in Home Assistant',
  manualOnDevice: 'Manual – set on device',
  manualFoundOnDevice: 'Manual – found on device',
  endUntil: (time: string) => `until ${time}`,
  endFor: (duration: string) => `for ${duration}`,
  endUntilResumed: 'until you resume',
  thenTarget: (target: string) => `then ${target}`,
  boostLeft: (duration: string) => `Boost · ${duration} left`,
  boostActive: 'Boost',
  unavailableAll: 'Thermostat not responding',
  unavailableSome: (count: number, total: number) => `${count} of ${total} thermostats not responding`,
  lastReading: (age: string) => `Last reading ${age} ago`,
  statusJoin: (headline: string, detail: string | null) => (detail === null ? headline : `${headline} · ${detail}`),
  // Actions
  resumeSchedule: 'Resume schedule',
  boost: 'Boost',
  boostFor: (duration: string) => `Boost ${duration}`,
  schedule: 'Schedule',
  controlsDisabled: 'Controls are off while Heatwise is not connected.',
  // Time zone note (IR-16)
  timeZoneNote: (zone: string) => `Times shown in Home Assistant's time zone (${zone})`,
  // Failures (IR-06)
  resumeFailed: (name: string) => `Not sent – ${name} is still on manual`,
  boostFailed: (name: string) => `Not sent – ${name} was not boosted`,
  // Duration picker (IR-26)
  endChipLabel: 'Ends',
  endPolicyDefault: 'Room default',
  endUntilNext: 'Until next change',
  endUntilTime: (time: string) => `Until ${time}`,
  endForDuration: (duration: string) => `For ${duration}`,
  endUntilIResume: 'Until I resume',
  endSheetTitle: 'When should this change end?',
  endSliderLabel: 'How long the change lasts',
  endReadoutUntil: (when: string) => `Until ${when}`,
  // Stopwatch-style duration with leading zeroes, as Tado shows it: "4h 00m 00s".
  endReadoutDuration: (hours: number, minutes: number) => `${hours}h ${String(minutes).padStart(2, '0')}m 00s`,
  endReadoutNext: 'Until next schedule change',
  endReadoutResume: 'Until I resume',
  endTickHour: (hours: number) => `${hours} h`,
  endTickNext: 'Next',
  endTickResume: '∞',
  endApply: 'Apply',
};
