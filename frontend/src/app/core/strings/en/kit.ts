// Strings used by the shared UI kit (src/app/shared/ui). Owned by the kit.
export const KIT_STRINGS = {
  close: 'Close',
  back: 'Back',
  cancel: 'Cancel',
  confirm: 'Confirm',
  loading: 'Loading',
  dismiss: 'Dismiss',
  selectPlaceholder: 'Select…',
  selectOptions: (label: string) => `${label} options`,
  required: 'This field is required.',
  invalidValue: 'This value is not valid.',
  minValue: (min: number | string) => `Enter ${min} or more.`,
  maxValue: (max: number | string) => `Enter ${max} or less.`,
  minLength: (min: number | string) => `Use at least ${min} characters.`,
  maxLength: (max: number | string) => `Use at most ${max} characters.`,
  notifications: 'Notifications',
  switchOn: 'On',
  switchOff: 'Off',
  // Pending state (IR-06): visually hidden while motion is allowed, shown as a small label under reduced motion.
  sending: 'Sending…',
  // Temperature readout (IR-15, IR-21): "Current 21.4°C, target 24°C".
  readoutUnknown: 'unknown',
  readoutCurrent: (current: string) => `Current ${current}`,
  // Redesign kit (design system v1.1).
  done: 'Done',
  save: 'Save',
  undo: 'Undo',
  settings: 'Settings',
  settingsWithAlert: 'Settings, 1 alert',
  alert: 'Alert',
  // "Back, Home": the visible text is the previous screen's title; this is the accessible name.
  backTo: (title: string) => `Back to ${title}`,
  // Name of the nav bar landmark when the bar has no centred title (axe landmark-unique: a screen can have two navs).
  navBar: 'Screen navigation',
  // Humidity readout: "48 percent humidity".
  humidity: (percent: number | string) => `${percent} percent humidity`,
  humiditySuffix: '%',
  // Day chip: "Monday", "Monday, today".
  today: 'today',
  dayChipLabel: (day: string, isToday: boolean) => (isToday ? `${day}, today` : day),
  // Action sheet / popover menu.
  currentChoice: 'Current choice',
  menu: 'Menu',
  // Pending dot (the label is spoken only; the text next to it says what is pending).
  pendingDot: 'Waiting for the thermostat',
  readoutCurrentAndTarget: (current: string, target: string) => `Current ${current}, target ${target}`,
};
