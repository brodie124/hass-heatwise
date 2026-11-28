import { Routes } from '@angular/router';
import { adminGuard } from '../../core/guards/admin.guard';
import { unsavedChangesGuard } from '../../core/guards/unsaved-changes.guard';
import { EN_STRINGS } from '../../core/strings/en/en';
import { RoomManagementPageComponent } from './room-management-page/room-management-page.component';
import { RoomEditorNewPageComponent } from './room-editor-new-page/room-editor-new-page.component';
import { RoomEditorPageComponent } from './room-editor-page/room-editor-page.component';
import { SplitRoomPageComponent } from './split-room-page/split-room-page.component';

// Eager routes only (ADR-020, SW-03): components are imported directly, nothing is lazy-loaded.
export const roomsRoutes: Routes = [
  {
    path: 'settings/rooms',
    title: EN_STRINGS.rooms.title,
    component: RoomManagementPageComponent,
    canActivate: [
      adminGuard,
    ],
  },
  {
    path: 'settings/rooms/new',
    title: EN_STRINGS.rooms.newTitle,
    component: RoomEditorNewPageComponent,
    canActivate: [
      adminGuard,
    ],
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
  {
    path: 'settings/rooms/:id',
    title: EN_STRINGS.rooms.editTitle,
    component: RoomEditorPageComponent,
    canActivate: [
      adminGuard,
    ],
    canDeactivate: [
      unsavedChangesGuard,
    ],
  },
  {
    path: 'settings/rooms/:id/split',
    title: EN_STRINGS.rooms.splitTitle,
    component: SplitRoomPageComponent,
    canActivate: [
      adminGuard,
    ],
  },
];
