import { AUTH_STRINGS } from './auth';
import { BACKUP_STRINGS } from './backup';
import { COMMON_STRINGS } from './common';
import { ERROR_STRINGS } from './errors';
import { HOME_STRINGS } from './home';
import { KIT_STRINGS } from './kit';
import { ROOMS_STRINGS } from './rooms';
import { ROOM_STRINGS } from './room';
import { SCHEDULE_STRINGS } from './schedule';
import { SETTINGS_STRINGS } from './settings';
import { SETUP_STRINGS } from './setup';
import { SHELL_STRINGS } from './shell';

// One section file per area so packages do not edit the same file.
export const EN_STRINGS = {
  common: COMMON_STRINGS,
  kit: KIT_STRINGS,
  shell: SHELL_STRINGS,
  auth: AUTH_STRINGS,
  errors: ERROR_STRINGS,
  home: HOME_STRINGS,
  room: ROOM_STRINGS,
  schedule: SCHEDULE_STRINGS,
  settings: SETTINGS_STRINGS,
  rooms: ROOMS_STRINGS,
  backup: BACKUP_STRINGS,
  setup: SETUP_STRINGS,
};
