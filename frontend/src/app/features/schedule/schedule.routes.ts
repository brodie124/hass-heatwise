import { Routes } from '@angular/router';
import { unsavedChangesGuard } from '../../core/guards/unsaved-changes.guard';
import { EN_STRINGS } from '../../core/strings/en/en';
import { SchedulePageComponent } from './schedule-page/schedule-page.component';

// Eager routes only (ADR-020, SW-03): components are imported directly, nothing is lazy-loaded.
export const scheduleRoutes: Routes = [
  {
    path: 'room/:id/schedule',
    title: EN_STRINGS.schedule.title,
    component: SchedulePageComponent,
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
];
