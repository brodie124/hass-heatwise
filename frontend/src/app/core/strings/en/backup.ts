// S-09 Export and import.
export const BACKUP_STRINGS = {
  title: 'Backup',

  // --- Export (FR-801, FR-536) ---
  exportHeading: 'Export',
  exportIntro: 'Save your rooms, schedules and settings to a file you can keep or use to rebuild Heatwise later.',
  exportIncludeArchived: 'Include archived rooms',
  exportIncludeArchivedHint: 'Rooms you deleted recently are kept for a while. Tick this to include them.',
  exportButton: 'Download backup',
  exportExcludedHeading: 'What is not in the file',
  // FR-536 / 10 § Explicitly excluded: stated in plain words.
  exportExcluded: [
    'Paired phones, their keys and pairing codes.',
    'Passwords, tokens and any Tado cloud login.',
    'Home Assistant users.',
    'The current mode, manual changes and other live state.',
    'What Heatwise has learned about how quickly each room heats.',
    'Your home location.',
  ],
  exportDone: (fileName: string) => `Saved ${fileName}.`,
  exportFailed: 'The backup could not be created.',
  exportFileName: (date: string) => `heatwise-export-${date}.json`,

  // --- Import (FR-802, FR-804) ---
  importHeading: 'Restore from file',
  importIntro: 'Choose a Heatwise export. You will see a preview before anything changes.',
  importPick: 'Choose file…',
  importPickAnother: 'Choose another file…',
  importFileLabel: (name: string, sizeKb: string) => `${name} (${sizeKb} KB)`,
  importTooLarge: 'This file is too large. Heatwise exports are smaller than 1 MB.',
  importNotJson: 'This file is not valid JSON.',
  importNotObject: 'This file is not a Heatwise export.',
  importReadFailed: 'The file could not be read.',
  modeLabel: 'How to restore',
  modeReplace: 'Replace everything',
  modeMerge: 'Merge',
  modeReplaceHint: 'Rooms and schedules in Heatwise are replaced by the ones in the file.',
  modeMergeHint: 'Rooms in the file update the rooms with the same identity and add the new ones. Other rooms stay.',
  previewButton: 'Preview',
  previewHeading: 'Preview',
  previewNothing: 'The file has no changes to report.',
  warningsHeading: 'Warnings',
  summaryHeading: 'What will change',
  resultHeading: 'Restore finished',
  resultSummaryHeading: 'What changed',
  resultBanner: 'The file was restored. Rooms appear in the app without a restart.',
  done: 'Done',
  cancel: 'Cancel',

  // --- entity re-mapping (10 IM-5) ---
  remapHeading: 'Some devices were not found',
  remapIntro:
    'These devices from the file are not in this Home Assistant. Choose a replacement for each, or skip it. A room left without thermostats is imported switched off.',
  remapPlaceholder: 'Choose…',
  remapSkip: 'Skip this one',
  remapPending: (count: number) =>
    count === 1
      ? 'Choose a replacement or skip for 1 more device.'
      : `Choose a replacement or skip for ${count} more devices.`,
  remapRole: (role: string) => {
    switch (role) {
      case 'zone':
        return 'Thermostat';
      case 'temperature':
      case 'temperature_sensor':
        return 'Temperature sensor';
      case 'humidity':
      case 'humidity_sensor':
        return 'Humidity sensor';
      case 'window_contact':
      case 'window_contacts':
        return 'Window or door sensor';
      default:
        return role;
    }
  },

  // --- confirmation (IR-11) ---
  confirmReplaceTitle: 'Replace rooms and schedules?',
  confirmReplaceMessage:
    'Every room and schedule in Heatwise is replaced by the ones in this file. Anything not in the file is removed. This cannot be undone.',
  confirmReplaceButton: 'Replace rooms and schedules',
  confirmMergeButton: 'Merge into Heatwise',

  // --- errors (04 § Conventions: import_invalid, import_unsupported_version) ---
  importInvalidTitle: 'The file was not accepted.',
  importInvalidHint: 'Nothing was changed. Fix these problems in the file or choose another file.',
  importUnsupportedVersion:
    'This file was made by a newer version of Heatwise. Update the integration, then try again.',
  importFailed: 'The restore failed. Nothing was changed.',
  violationLine: (text: string) => text,
  notLive: 'You can only back up or restore while Heatwise is connected.',

  // --- summary labels (10 IM-10); unknown keys fall back to a readable form of the key ---
  summaryLabels: {
    rooms_added: 'Rooms added',
    rooms_created: 'Rooms added',
    rooms_updated: 'Rooms updated',
    rooms_disabled: 'Rooms switched off',
    rooms_unchanged: 'Rooms left as they are',
    rooms_removed: 'Rooms removed',
    rooms_archived: 'Rooms archived',
    schedules_added: 'Schedules added',
    schedules_updated: 'Schedules updated',
    schedules_affected: 'Schedules affected',
    entities_remapped: 'Devices replaced',
    entities_skipped: 'Devices skipped',
    fields_ignored: 'Fields ignored',
    settings_updated: 'Settings updated',
  } as Record<string, string>,
  summaryYes: 'Yes',
  summaryNo: 'No',
};
