import { DialogRef } from '@angular/cdk/dialog';
import { Observable, Subject } from 'rxjs';

// Must cover the longest exit animation (--hw-motion-fast, 150 ms) plus a little slack, so close can never hang.
export const EXIT_FALLBACK_MS = 200;
const CLOSING_CLASS = 'hw-overlay-closing';
const BACKDROP_SHOWING_CLASS = 'cdk-overlay-backdrop-showing';

// The CDK disposes the overlay synchronously in `DialogRef.close` and has no exit-animation hook. This wraps `close`
// on the ref instance (Escape, backdrop click, history Back and programmatic closes all call `this.close`): it marks
// the container as closing (the exit keyframes live in overlay-container.component.less), fades the backdrop, waits
// for `animationend` (or a timeout), then runs the original close, which disposes and emits `closed`. Only
// transform/opacity animate. A second close during the exit is a no-op; no wait happens when the user prefers
// reduced motion or when no exit animation is defined for the container.
//
// Returns `closing`, which emits when an exit starts, so the history entry can be released then: another overlay may
// open while this one is still animating out, and a stale entry on the stack would be popped out of order. (Focus is
// not stolen by the exiting overlay: the CDK only restores focus when focus is still inside the closing container.)
export function enableExitAnimation<R, C>(ref: DialogRef<R, C>): Observable<void> {
  const closingSubject = new Subject<void>();
  const originalClose = ref.close.bind(ref);
  let closing = false;

  ref.close = (result, options) => {
    if (closing)
      return;

    const container = ref.containerInstance as { _elementRef?: { nativeElement: HTMLElement } } | null;
    const element = container?._elementRef?.nativeElement;
    if (!element || !ref.overlayRef.hostElement || !shouldAnimate(element)) {
      originalClose(result, options);
      return;
    }

    // Respect closePredicate: only start the exit when the original close would go ahead.
    if (!(ref as unknown as { _canClose(r: unknown): boolean })._canClose(result))
      return;

    closing = true;
    closingSubject.next();
    let finished = false;
    const finish = (): void => {
      if (finished)
        return;

      finished = true;
      clearTimeout(timer);
      element.removeEventListener('animationend', onEnd);
      originalClose(result, options);
    };
    const onEnd = (event: AnimationEvent): void => {
      if (event.target === element)
        finish();
    };

    const timer = setTimeout(finish, EXIT_FALLBACK_MS);
    element.addEventListener('animationend', onEnd);
    element.classList.add(CLOSING_CLASS);
    ref.overlayRef.backdropElement?.classList.remove(BACKDROP_SHOWING_CLASS);
  };

  return closingSubject.asObservable();
}

function shouldAnimate(element: HTMLElement): boolean {
  const view = element.ownerDocument.defaultView;
  if (!view || view.matchMedia?.('(prefers-reduced-motion: reduce)').matches)
    return false;

  // The exit keyframes only exist while the container is closing; probe them by adding the class briefly.
  element.classList.add(CLOSING_CLASS);
  const name = view.getComputedStyle(element).animationName;
  element.classList.remove(CLOSING_CLASS);
  return name !== '' && name !== 'none';
}
