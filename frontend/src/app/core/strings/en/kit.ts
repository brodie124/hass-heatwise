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
  readoutCurrentAndTarget: (current: string, target: string) => `Current ${current}, target ${target}`,
};
