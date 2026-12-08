import { Routes } from '@angular/router';
import { adminGuard } from '../../core/guards/admin.guard';
import { unsavedChangesGuard } from '../../core/guards/unsaved-changes.guard';
import { EN_STRINGS } from '../../core/strings/en/en';
import { SettingsPageComponent } from './settings-page/settings-page.component';
import { SettingsGeneralPageComponent } from './settings-general-page/settings-general-page.component';
import { RoomSettingsPageComponent } from './room-settings-page/room-settings-page.component';
import { HouseholdDefaultsPageComponent } from './household-defaults-page/household-defaults-page.component';
import { LeaseSettingsPageComponent } from './lease-settings-page/lease-settings-page.component';
import { PresenceSettingsPageComponent } from './presence-settings-page/presence-settings-page.component';

// Eager routes only (ADR-020, SW-03): components are imported directly, nothing is lazy-loaded.
export const settingsRoutes: Routes = [
  {
    path: 'settings',
    title: EN_STRINGS.settings.title,
    component: SettingsPageComponent,
  },
  {
    path: 'settings/general',
    title: EN_STRINGS.settings.generalTitle,
    component: SettingsGeneralPageComponent,
  },
  {
    path: 'settings/room/:id',
    title: EN_STRINGS.settings.roomTitle,
    component: RoomSettingsPageComponent,
    canActivate: [
      adminGuard,
    ],
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
  {
    path: 'settings/defaults',
    title: EN_STRINGS.settings.defaultsTitle,
    component: HouseholdDefaultsPageComponent,
    canActivate: [
      adminGuard,
    ],
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
  {
    path: 'settings/lease',
    title: EN_STRINGS.settings.leaseTitle,
    component: LeaseSettingsPageComponent,
    canActivate: [
      adminGuard,
    ],
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
  {
    path: 'settings/presence',
    title: EN_STRINGS.settings.presenceTitle,
    component: PresenceSettingsPageComponent,
    canActivate: [
      adminGuard,
    ],
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
];
