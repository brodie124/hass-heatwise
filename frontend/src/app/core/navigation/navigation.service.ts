import { Location } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { NavigationEnd, NavigationStart, Params, Router } from '@angular/router';
import { SettingsCacheService } from '../state/settings-cache.service';
import { APP_PATHS } from './app-paths';

// NAV-07 (logical back), NAV-10 (replaceState for day/range switches; one pushed entry for week -> day).
@Injectable({ providedIn: 'root' })
export class NavigationService {
  private readonly _router = inject(Router);
  private readonly _location = inject(Location);
  private readonly _settingsCache = inject(SettingsCacheService);

  // Number of in-app history entries pushed since the app loaded. 0 = arrived by deep link.
  private _depth = 0;
  private _lastNavigationId = 0;
  private _pendingTrigger: 'imperative' | 'popstate' | 'hashchange' | null = null;
  private _pendingReplace = false;
  private _pendingRestoredId: number | null = null;

  constructor() {
    this._router.events.subscribe(event => {
      if (event instanceof NavigationStart) {
        this._pendingTrigger = event.navigationTrigger ?? 'imperative';
        this._pendingRestoredId = event.restoredState?.navigationId ?? null;
        this._pendingReplace = this._router.getCurrentNavigation()?.extras.replaceUrl === true;
      } else if (event instanceof NavigationEnd) {
        this.recordNavigation(event.id);
        // The settings read cache lives only while the user is inside the settings section.
        if (!isInSettings(event.urlAfterRedirects))
          this._settingsCache.clear();
      }
    });
  }

  public get hasInAppHistory(): boolean {
    return this._depth > 0;
  }

  // NAV-07: use history.back() when the user arrived by in-app navigation, otherwise replace the
  // current entry with the logical parent so Back never leaves the app unexpectedly.
  public async goBackAsync(parentUrl: string | string[]): Promise<void> {
    if (this.hasInAppHistory) {
      this._location.back();
      return;
    }

    await this._router.navigate(typeof parentUrl === 'string' ? [
      parentUrl,
    ] : parentUrl, { replaceUrl: true });
  }

  // NAV-10: switching a day tab or history range must not add history entries.
  public async replaceQueryParamsAsync(queryParams: Params): Promise<boolean> {
    return this._router.navigate([], {
      queryParams,
      queryParamsHandling: 'merge',
      replaceUrl: true,
    });
  }

  // NAV-10: opening a day from the week overview adds exactly one history entry so Back returns to the week.
  public async pushQueryParamsAsync(queryParams: Params): Promise<boolean> {
    return this._router.navigate([], {
      queryParams,
      queryParamsHandling: 'merge',
    });
  }

  // Pops the entry pushed by pushQueryParamsAsync.
  public historyBack(): void {
    this._location.back();
  }

  private recordNavigation(navigationId: number): void {
    if (this._pendingTrigger === 'popstate' || this._pendingTrigger === 'hashchange') {
      const restored = this._pendingRestoredId ?? navigationId;
      this._depth = restored < this._lastNavigationId ? Math.max(0, this._depth - 1) : this._depth + 1;
      this._lastNavigationId = restored;
    } else if (!this._pendingReplace && this._lastNavigationId !== 0) {
      this._depth += 1;
      this._lastNavigationId = navigationId;
    } else {
      this._lastNavigationId = navigationId;
    }

    this._pendingTrigger = null;
    this._pendingReplace = false;
    this._pendingRestoredId = null;
  }
}

function isInSettings(url: string): boolean {
  const path = url.split(/[?#]/)[0];
  return path === APP_PATHS.settings || path.startsWith(`${APP_PATHS.settings}/`);
}
