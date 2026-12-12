import { ApplicationConfig, inject, provideAppInitializer, provideBrowserGlobalErrorListeners } from '@angular/core';
import { provideRouter, withComponentInputBinding } from '@angular/router';
import { AuthService } from './core/auth/auth.service';
import { ConnectionService } from './core/connection/connection.service';
import { BeforeUnloadGuard } from './core/guards/unsaved-changes.guard';
import { NavigationService } from './core/navigation/navigation.service';
import { ServiceWorkerService } from './core/pwa/service-worker.service';
import { ThemeService } from './core/theme/theme.service';
import { OverlayHistoryService } from './shared/ui';
import { providePageScroll, withPageTransitions } from './app-view-transitions';
import { routes } from './app.routes';

export const appConfig: ApplicationConfig = {
  providers: [
    provideBrowserGlobalErrorListeners(),
    // Page push/pop (styles/_motion.less) and scroll handling (providePageScroll). Overlay Back (NAV-08) pops a same-URL history entry that the router
    // ignores, so it never starts a navigation and never a view transition.
    provideRouter(
      routes,
      withComponentInputBinding(),
      withPageTransitions(),
    ),
    // NAV-08: first of all, so its popstate listener runs before the router's (it hides the pop of its own history
    // entries from the router, which would otherwise cancel a navigation that waits on a "Discard changes?" dialog).
    provideAppInitializer(() => {
      inject(OverlayHistoryService);
    }),
    // After the overlay history: this initializer injects the Router, and the router's popstate listener must not
    // come before the overlay's (NAV-BUG-1 / NAV-BUG-2).
    providePageScroll(),
    // Theme next, so there is no flash of the wrong theme.
    provideAppInitializer(() => inject(ThemeService).init()),
    // Awaited: the OAuth code exchange and the NAV-04 cleanup of the URL finish before the router starts.
    provideAppInitializer(async () => {
      await inject(AuthService).initAsync();
    }),
    // NAV-07: the history depth is counted from the first router event, so the service must exist before the router
    // starts. Left to lazy injection (the page header of the target page) it misses the navigation that created it.
    provideAppInitializer(() => {
      inject(NavigationService);
    }),
    // Not awaited: the shell renders its Booting/Loading states while the connection comes up.
    provideAppInitializer(() => {
      inject(BeforeUnloadGuard).start();
      void inject(ServiceWorkerService).registerAsync();
      void inject(ConnectionService).startAsync();
    }),
  ],
};
