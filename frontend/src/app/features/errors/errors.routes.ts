import { Routes } from '@angular/router';
import { EN_STRINGS } from '../../core/strings/en/en';
import { NoAccessPageComponent } from './no-access-page/no-access-page.component';
import { NotFoundPageComponent } from './not-found-page/not-found-page.component';

// NAV-03 target of the admin guard, and the catch-all NAV-01 route. Must stay last in app.routes.ts.
export const errorsRoutes: Routes = [
  {
    path: 'no-access',
    title: EN_STRINGS.shell.noAccess.title,
    component: NoAccessPageComponent,
  },
  {
    path: '**',
    title: EN_STRINGS.shell.notFound.title,
    component: NotFoundPageComponent,
  },
];
