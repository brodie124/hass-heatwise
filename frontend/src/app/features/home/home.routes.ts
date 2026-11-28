import { Routes } from '@angular/router';
import { EN_STRINGS } from '../../core/strings/en/en';
import { HomePageComponent } from './home-page/home-page.component';

// Eager routes only (ADR-020, SW-03): components are imported directly, nothing is lazy-loaded.
export const homeRoutes: Routes = [
  {
    path: '',
    title: EN_STRINGS.home.title,
    component: HomePageComponent,
  },
];
