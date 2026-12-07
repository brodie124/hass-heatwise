// App shell, UI-state banners (05 § UI states, ST-02/ST-03), splash, not-found and no-access pages.
export const SHELL_STRINGS = {
  splashLabel: 'Starting Heatwise',
  loadingData: 'Loading rooms',
  noRecentData: 'No recent data',
  // 05 SW-09
  updatedReload: 'Heatwise was updated',
  updatedTo: (version: string) => `Updated to ${version}`,
  // ST-03
  lastUpdated: (time: string) => `Last updated ${time}`,
  justNow: 'just now',
  minutesAgo: (minutes: number) => (minutes === 1 ? '1 minute ago' : `${minutes} minutes ago`),
  hoursAgo: (hours: number) => (hours === 1 ? '1 hour ago' : `${hours} hours ago`),
  daysAgo: (days: number) => (days === 1 ? '1 day ago' : `${days} days ago`),
  banner: {
    reconnecting: 'Reconnecting…',
    stale: 'Updating…',
    unreachable: 'Home Assistant unreachable',
    notSetUp: 'Heatwise is starting…',
    versionUpdating: 'Updating Heatwise…',
    versionRestartPending: 'Restart Home Assistant to finish updating Heatwise',
    versionReloadToUpdate: 'Reload to update',
    dataReset: 'Your Heatwise data was reset. Restore from a Home Assistant backup or a JSON export.',
    dataResetNonAdmin: 'Heating setup is being repaired',
    adminNotice: {
      'tado-settings': 'Check a few settings in the tado° app so Heatwise can control your thermostats.',
      'store-problem': 'Heatwise could not load its saved data.',
      'zones-unavailable': 'A thermostat in one of your rooms is unavailable.',
      'new-thermostat': 'A new thermostat needs a room.',
      lease: 'Heatwise could not keep a thermostat under control.',
      'write-failing': 'Heatwise could not send settings to a thermostat.',
      unknown: 'Heatwise has a notice for administrators.',
    },
    adminNoticeMore: (count: number) => (count === 1 ? ' And 1 more notice.' : ` And ${count} more notices.`),
    adminNoticeAction: {
      'tado-settings': 'Show checklist',
      'store-problem': 'Open backup',
      'zones-unavailable': 'Manage rooms',
      'new-thermostat': 'Manage rooms',
      lease: 'Open lease settings',
      'write-failing': 'Open lease settings',
      unknown: 'Open settings',
    },
    openBackup: 'Open backup',
    tadoChecklist: {
      title: 'Check the tado° app',
      intro:
        'This is a one-time reminder. These settings live in the tado° app, not in Heatwise, and Heatwise cannot check them for you.',
      items: [
        'Manual Control on the tado° device: set to Timer, 2 hours, in every room. Never "Until you resume schedule".',
        'Smart Schedule: set one in every room, with no Off blocks. Use a heating block at your frost protection temperature instead, and enter the same schedule in Heatwise.',
        'Open Window Detection: turn it off in rooms where Heatwise handles open windows.',
        'Geofencing and automatic Home/Away: turn them off, and leave the home set to Home.',
        'Early Start: turn it off in every room.',
      ],
      leaseLink: 'Open the manual-control timer settings',
      confirm: "I've checked these",
      later: 'Not now',
      ackFailed: 'Could not save that. Try again.',
    },
    signedOut: 'You were signed out',
    signIn: 'Sign in',
  },
  // 05 S-08 "not set up" fallback shown by the shell until the setup package replaces it.
  notFound: {
    title: 'Page not found',
    message: 'There is nothing at this address.',
  },
  noAccess: {
    // The screen's h1 is short: "Administrators" does not fit one line at 200 % text on a 360 px phone (IR-25).
    pageTitle: 'No access',
    title: 'Administrators only',
    message: 'Only Home Assistant administrators can open this page',
  },
  signedOut: {
    title: 'You were signed out',
    firstLaunch: 'Taking you to the Home Assistant login…',
    signIn: 'Sign in',
    // AUTH-03
    stableConnectionHint: 'If sign-in fails, try again on a stable connection.',
    // AUTH-04
    breakGlassHint: 'Authentik down? Choose the other login option on the next page.',
    otherTab: 'You signed out in another tab.',
  },
};
