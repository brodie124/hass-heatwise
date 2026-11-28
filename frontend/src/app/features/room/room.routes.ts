import { Routes } from '@angular/router';
import { EN_STRINGS } from '../../core/strings/en/en';
import { RoomDetailPageComponent } from './room-detail-page/room-detail-page.component';

// Eager routes only (ADR-020, SW-03): components are imported directly, nothing is lazy-loaded.
export const roomRoutes: Routes = [
  {
    path: 'room/:id',
    title: EN_STRINGS.room.title,
    component: RoomDetailPageComponent,
  },
];
