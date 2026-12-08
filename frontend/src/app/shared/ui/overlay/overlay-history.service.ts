import { DOCUMENT } from '@angular/common';
import { DestroyRef, Injectable, inject } from '@angular/core';
import { Observable, firstValueFrom } from 'rxjs';

interface OverlayEntry {
  id: number;
  onBack: () => void;
  // False while the pushState is deferred behind an in-flight pop of another entry.
  pushed: boolean;
}

interface ClosableRef {
  close(): void;
  readonly closed: Observable<unknown>;
}

const STATE_KEY = 'hwOverlay';
const SETTLE_TIMEOUT_MS = 1000;

// Shared by every service instance so entry ids never collide on one window.
let nextEntryId = 1;

// NAV-08: an open dialog or sheet owns ONE extra history entry (same URL, marked `history.state.hwOverlay`), so the
// browser / PWA / Android Back button closes the overlay instead of leaving the screen.
//
// Router interplay: pushState does not fire popstate and the router does not see it. When Back pops our entry the
// browser fires popstate for the SAME URL; the Angular router treats that as a same-URL navigation and skips it
// (default `onSameUrlNavigation: 'ignore'`, no NavigationStart is emitted), so no route change happens. Our own
// programmatic pop (`history.back()` after the overlay was closed from code) is marked and its popstate ignored.
//
// Our own programmatic pop is also hidden from the router (our listener is registered first and calls
// `stopImmediatePropagation`; the app initializer in app.config.ts builds this service before the router starts).
// Normally the router ignores it anyway (same URL), but while an unsaved-changes guard has a dialog open the router
// has a navigation pending, and a popstate would cancel it.
//
// Callers that navigate right after closing an overlay must wait for `whenSettled()` (or use `afterClosedAsync`),
// because the asynchronous history traversal would otherwise undo the new navigation.
@Injectable({ providedIn: 'root' })
export class OverlayHistoryService {
  private readonly _window = inject(DOCUMENT).defaultView as Window;
  private readonly _destroyRef = inject(DestroyRef);
  private readonly _stack: OverlayEntry[] = [];
  private readonly _onPopState = (event: Event): void => {
    // The pop that follows our own `history.back()` is none of the router's business: while a navigation is pending
    // (an unsaved-changes guard that opened a dialog) the router would treat it as a new navigation, cancel the
    // pending one, and "Discard" would not leave the screen (NAV-BUG-1, NAV-BUG-2).
    if (this._suppressed > 0)
      event.stopImmediatePropagation();

    this.handlePopState();
  };

  private _listening = false;
  private _suppressed = 0;
  private _settle: Promise<void> | null = null;
  private _resolveSettle: (() => void) | null = null;
  private _settleTimer: ReturnType<typeof setTimeout> | null = null;

  constructor() {
    // Listening from the start (the app initializer builds this service first) puts our listener ahead of the
    // router's: listeners on the window run in registration order, and the router registers its own when it starts.
    this.listen();
  }

  public get openCount(): number {
    return this._stack.length;
  }

  // Pushes the entry. `onBack` is called when the user presses Back; the returned function releases the entry when
  // the overlay was closed by other means.
  public register(onBack: () => void): () => void {
    this.listen();
    const entry: OverlayEntry = { id: nextEntryId++, onBack, pushed: false };
    this._stack.push(entry);
    this.pushWhenIdle(entry);
    return () => this.release(entry);
  }

  // Ties an overlay ref to a history entry for its lifetime.
  // `closing` (optional) emits when an exit animation starts: the entry is released then, not after dispose, so an
  // overlay opened during the exit does not end up above a stale entry.
  public bind(ref: ClosableRef, closing?: Observable<void>): void {
    const release = this.register(() => ref.close());
    ref.closed.subscribe({ complete: release, next: release });
    closing?.subscribe(release);
  }

  public whenSettled(): Promise<void> {
    return this._settle ?? Promise.resolve();
  }

  public async afterClosedAsync<R>(ref: { readonly closed: Observable<R | undefined> }): Promise<R | undefined> {
    const result = await firstValueFrom(ref.closed, { defaultValue: undefined });
    await this.whenSettled();
    return result;
  }

  private listen(): void {
    if (this._listening)
      return;

    this._listening = true;
    // Registered before the router's listener (see the constructor), so `stopImmediatePropagation` hides our own pop
    // from it. (The capture flag does not help: at the target, listeners run in registration order.)
    this._window.addEventListener('popstate', this._onPopState);
    this._destroyRef.onDestroy(() => this._window.removeEventListener('popstate', this._onPopState));
  }

  // `history.back()` is asynchronous: pushing now would land above the entry that is still being popped, and the
  // traversal would then end on that stale entry. So while a pop is in flight the push waits for it to settle.
  private pushWhenIdle(entry: OverlayEntry): void {
    if (this._suppressed > 0) {
      void this.whenSettled().then(() => this.pushWhenIdle(entry));
      return;
    }

    // Released (or already pushed) in the meantime.
    if (entry.pushed || !this._stack.includes(entry))
      return;

    this._window.history.pushState({ ...this.currentState(), [STATE_KEY]: entry.id }, '');
    entry.pushed = true;
  }

  private release(entry: OverlayEntry): void {
    const index = this._stack.indexOf(entry);
    if (index < 0)
      return;

    this._stack.splice(index, 1);
    if (entry.pushed && this.currentOverlayId() === entry.id)
      this.popOwnEntry();
  }

  private handlePopState(): void {
    if (this._suppressed > 0) {
      this._suppressed--;
      this.endSettle();
      return;
    }

    const landedOn = this.currentOverlayId();
    let closedAny = false;
    while (this._stack.length > 0 && this._stack[this._stack.length - 1].id > landedOn) {
      const top = this._stack.pop();
      top?.onBack();
      closedAny = true;
    }

    // Landed on an entry whose overlay was already closed out of order: hop over it.
    if (!closedAny && landedOn !== 0 && !this._stack.some(entry => entry.id === landedOn))
      this.popOwnEntry();
  }

  private popOwnEntry(): void {
    this._suppressed++;
    this.beginSettle();
    this._window.history.back();
  }

  private beginSettle(): void {
    if (!this._settle) {
      this._settle = new Promise<void>(resolve => {
        this._resolveSettle = resolve;
      });
    }

    if (this._settleTimer)
      clearTimeout(this._settleTimer);

    // popstate should always follow history.back(); the timeout only guards against a lost event.
    this._settleTimer = setTimeout(() => {
      this._suppressed = 0;
      this.endSettle();
    }, SETTLE_TIMEOUT_MS);
  }

  private endSettle(): void {
    if (this._suppressed > 0)
      return;

    if (this._settleTimer)
      clearTimeout(this._settleTimer);

    this._settleTimer = null;
    this._resolveSettle?.();
    this._resolveSettle = null;
    this._settle = null;
  }

  private currentState(): Record<string, unknown> {
    const state: unknown = this._window.history.state;
    return typeof state === 'object' && state !== null ? (state as Record<string, unknown>) : {};
  }

  private currentOverlayId(): number {
    const id = this.currentState()[STATE_KEY];
    return typeof id === 'number' ? id : 0;
  }
}
