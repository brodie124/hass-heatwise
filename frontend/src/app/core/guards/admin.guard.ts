import { inject } from '@angular/core';
import { CanActivateFn, Router } from '@angular/router';
import { toObservable } from '@angular/core/rxjs-interop';
import { firstValueFrom, timeout } from 'rxjs';
import { filter } from 'rxjs/operators';
import { HeatwiseStore } from '../state/heatwise-store';
import { UiStateService } from '../ui-state/ui-state.service';

export const ROLE_WAIT_MS = 5000;
export const NO_ACCESS_PATH = '/no-access';

// NAV-03: admin routes opened by a non-admin show "Only Home Assistant administrators can open this page".
// The role comes from the snapshot, so on a deep link the guard waits until it is known (cached or live).
// Hiding is cosmetic; the server enforces `require_admin` (S-05).
export const adminGuard: CanActivateFn = async () => {
  const store = inject(HeatwiseStore);
  const router = inject(Router);
  const ui = inject(UiStateService);

  if (!store.userKnown()) {
    const settled = toObservable(store.userKnown).pipe(
      filter(known => known),
      timeout({ first: ROLE_WAIT_MS }),
    );
    try {
      await firstValueFrom(settled);
    } catch {
      // No role after 5 s (unreachable and nothing cached, or still loading): let the page open in its
      // disabled/loading state; the server still refuses admin commands.
      return ui.state() === 'signed-out' ? router.parseUrl(NO_ACCESS_PATH) : true;
    }
  }
  return store.isAdmin() ? true : router.parseUrl(NO_ACCESS_PATH);
};
