export const COMMON_STRINGS = {
  appName: 'Heatwise',
  save: 'Save',
  cancel: 'Cancel',
  delete: 'Delete',
  retry: 'Retry',
  reload: 'Reload',
  home: 'Home',
  off: 'Off',
  on: 'On',
  unknownTemperature: '—',
  comingSoon: 'This screen is not built yet.',
  backToHome: 'Back to Home',
  viewOnly: 'View only',
  // NAV-09 / IR-11
  discardChangesTitle: 'Discard changes?',
  discardChangesMessage: 'You have unsaved changes. If you leave now they are lost.',
  discard: 'Discard changes',
  keepEditing: 'Keep editing',
  // IR-17: durations in short forms
  durationHoursMinutes: (hours: number, minutes: number) =>
    minutes === 0 ? `${hours} h` : `${hours} h ${minutes} min`,
  durationMinutes: (minutes: number) => `${minutes} min`,
};
