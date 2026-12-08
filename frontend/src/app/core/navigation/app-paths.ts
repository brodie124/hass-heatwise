// URL helpers for the route table of 05 § URL routes. Routes contain no personal data (NAV-06): only room UUIDs.
export const APP_PATHS = {
  home: '/',
  settings: '/settings',
  settingsGeneral: '/settings/general',
  defaults: '/settings/defaults',
  lease: '/settings/lease',
  presence: '/settings/presence',
  manageRooms: '/settings/rooms',
  newRoom: '/settings/rooms/new',
  backup: '/settings/backup',
  noAccess: '/no-access',
  room: (roomId: string): string => `/room/${roomId}`,
  schedule: (roomId: string): string => `/room/${roomId}/schedule`,
  roomSettings: (roomId: string): string => `/settings/room/${roomId}`,
  manageRoom: (roomId: string): string => `/settings/rooms/${roomId}`,
  splitRoom: (roomId: string): string => `/settings/rooms/${roomId}/split`,
};
