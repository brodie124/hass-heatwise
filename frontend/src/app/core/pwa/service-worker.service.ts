import { DOCUMENT } from '@angular/common';
import { Injectable, effect, inject, signal } from '@angular/core';
import { UI_VERSION } from '../version';
import { UnsavedChangesService } from '../navigation/unsaved-changes.service';
import { STRINGS } from '../strings/strings';
import { ToastService } from '../../shared/ui';
import { StorageLike, localStore, readItem, sessionStore, writeItem } from '../platform/safe-storage';

export const SW_URL = '/heatwise/sw.js';
export const SW_SCOPE = '/heatwise/';
export const LAST_VERSION_KEY = 'heating.lastVersion';
export const RELOADED_FOR_KEY = 'heatwise.reloadedFor';
export const UPDATE_CHECK_AFTER_HIDDEN_MS = 60 * 60 * 1000;
export const FORCED_UPDATE_TIMEOUT_MS = 10_000;

export type ForcedUpdateOutcome = 'reloaded' | 'deferred' | 'no-update' | 'unsupported';

// Page side of the hand-written service worker (05 § Service worker; the worker itself is `static/sw.js`).
// SW-01 registration, SW-06 update detection, SW-09 controllerchange toast, SW-10 forced update.
@Injectable({ providedIn: 'root' })
export class ServiceWorkerService {
  private readonly _document = inject(DOCUMENT);
  private readonly _toast = inject(ToastService);
  private readonly _unsaved = inject(UnsavedChangesService);
  private readonly _strings = inject(STRINGS);

  private _registration: ServiceWorkerRegistration | null = null;
  private _lastUpdateCheckAt = Date.now();
  private _hiddenSince: number | null = null;
  // True once a new worker took over this page (a controlled page follows the registration's active worker, so
  // `active === controller` afterwards even though the page still runs the old UI).
  private _controllerChanged = false;
  private readonly _updatePending = signal(false);

  constructor() {
    // SW-09: when the "updated" toast was held back by unsaved edits, show it once they are gone.
    effect(() => {
      if (this._updatePending() && !this._unsaved.hasUnsavedChanges()) {
        this._updatePending.set(false);
        this.showUpdatedToast();
      }
    });
  }

  private get container(): ServiceContainer | null {
    const navigator = this._document.defaultView?.navigator;
    return navigator !== undefined && 'serviceWorker' in navigator ? navigator.serviceWorker : null;
  }

  // SW-01: register /heatwise/sw.js with scope /heatwise/ in both hosts.
  public async registerAsync(): Promise<void> {
    this.announceVersionChange();
    const container = this.container;
    if (container === null) {
      return;
    }
    container.addEventListener('controllerchange', () => this.onControllerChange());
    try {
      this._registration = await container.register(SW_URL, { scope: SW_SCOPE });
    } catch {
      // The UI works (only slower, 05 Android WebView) without its worker.
    }
  }

  // SW-06: called when the page becomes visible. Updates when hidden for more than one hour.
  public visibilityChanged(visible: boolean): void {
    if (!visible) {
      this._hiddenSince = Date.now();
      return;
    }
    const hiddenFor = this._hiddenSince === null ? 0 : Date.now() - this._hiddenSince;
    this._hiddenSince = null;
    if (hiddenFor > UPDATE_CHECK_AFTER_HIDDEN_MS) {
      void this.checkForUpdateAsync();
    }
  }

  // SW-06: also after every successful reconnect (an HA restart is when a Marketplace update takes effect).
  public async checkForUpdateAsync(): Promise<void> {
    this._lastUpdateCheckAt = Date.now();
    try {
      await this._registration?.update();
    } catch {
      // Offline or the worker script is momentarily unavailable; the next check retries.
    }
  }

  public get lastUpdateCheckAt(): number {
    return this._lastUpdateCheckAt;
  }

  // SW-10: update, wait up to 10 s for the new worker to activate, reload once per integration version.
  public async forceUpdateAsync(integrationVersion: string): Promise<ForcedUpdateOutcome> {
    const registration = this._registration;
    if (registration === null || this.container === null) {
      return 'unsupported';
    }
    if (readItem(sessionStore(), RELOADED_FOR_KEY) === integrationVersion) {
      return 'no-update';
    }

    const waiter = this.waitForActivation(registration);
    await this.checkForUpdateAsync();
    // The install can finish before update() returns (and before we started waiting): look again.
    waiter.recheck();
    if (!(await waiter.activated)) {
      return 'no-update';
    }
    if (this._unsaved.hasUnsavedChanges()) {
      return 'deferred';
    }
    this.reloadOnce(integrationVersion);
    return 'reloaded';
  }

  public reloadOnce(integrationVersion: string): void {
    writeItem(sessionStore(), RELOADED_FOR_KEY, integrationVersion);
    this._document.defaultView?.location.reload();
  }

  public reload(): void {
    this._document.defaultView?.location.reload();
  }

  // SW-09: "Updated to x" once, when the running UI version differs from the last one stored.
  private announceVersionChange(store: StorageLike | null = localStore()): void {
    const last = readItem(store, LAST_VERSION_KEY);
    if (last !== null && last !== UI_VERSION) {
      this._toast.show({ message: this._strings.shell.updatedTo(UI_VERSION), tone: 'neutral' });
    }
    writeItem(store, LAST_VERSION_KEY, UI_VERSION);
  }

  private onControllerChange(): void {
    this._controllerChanged = true;
    if (this._unsaved.hasUnsavedChanges()) {
      this._updatePending.set(true);
      return;
    }
    this.showUpdatedToast();
  }

  private showUpdatedToast(): void {
    this._toast.show({
      message: this._strings.shell.updatedReload,
      tone: 'neutral',
      durationMs: 0,
      action: { label: this._strings.common.reload, handler: () => this.reload() },
    });
  }

  // A new version that took over before we looked (its install usually finishes while the connection is still being
  // set up, so no state change is left to wait for): either it took over this page (controllerchange) or it is active
  // but does not control the page (a page that was not controlled yet).
  private newerWorkerActive(registration: ServiceWorkerRegistration): boolean {
    const active = registration.active;
    if (active === null || active === undefined) {
      return false;
    }
    return this._controllerChanged || active !== this.container?.controller;
  }

  private waitForActivation(registration: ServiceWorkerRegistration): {
    activated: Promise<boolean>;
    recheck: () => void;
  } {
    let settle: (activated: boolean) => void = () => undefined;
    const activated = new Promise<boolean>(resolve => {
      const timer = setTimeout(() => resolve(false), FORCED_UPDATE_TIMEOUT_MS);
      settle = value => {
        clearTimeout(timer);
        resolve(value);
      };
    });
    const watch = (worker: ServiceWorker | null): void => {
      if (worker === null) {
        return;
      }
      worker.addEventListener('statechange', () => {
        if (worker.state === 'activated') {
          settle(true);
        }
      });
    };
    watch(registration.installing);
    watch(registration.waiting);
    registration.addEventListener('updatefound', () => watch(registration.installing));
    const recheck = (): void => {
      if (this.newerWorkerActive(registration)) {
        settle(true);
      }
    };
    recheck();
    return { activated, recheck };
  }
}

type ServiceContainer = ServiceWorkerContainer;
