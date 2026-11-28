import { Routes } from '@angular/router';
import { adminGuard } from '../../core/guards/admin.guard';
import { EN_STRINGS } from '../../core/strings/en/en';
import { BackupPageComponent } from './backup-page/backup-page.component';

// Eager routes only (ADR-020, SW-03): components are imported directly, nothing is lazy-loaded.
export const backupRoutes: Routes = [
  {
    path: 'settings/backup',
    title: EN_STRINGS.backup.title,
    component: BackupPageComponent,
    canActivate: [
      adminGuard,
    ],
  },
];
