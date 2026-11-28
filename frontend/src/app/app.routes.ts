import { Routes } from '@angular/router';
import { backupRoutes } from './features/backup/backup.routes';
import { errorsRoutes } from './features/errors/errors.routes';
import { homeRoutes } from './features/home/home.routes';
import { roomRoutes } from './features/room/room.routes';
import { roomsRoutes } from './features/rooms/rooms.routes';
import { scheduleRoutes } from './features/schedule/schedule.routes';
import { settingsRoutes } from './features/settings/settings.routes';

// 05 § URL routes (MVP). All routes are eager (ADR-020, SW-03). The P2/Backlog routes (history, fallback
// editor, presence, devices) are not part of the MVP table. The catch-all is last (NAV-01).
export const routes: Routes = [
  ...homeRoutes,
  ...roomRoutes,
  ...scheduleRoutes,
  ...settingsRoutes,
  ...roomsRoutes,
  ...backupRoutes,
  ...errorsRoutes,
];
