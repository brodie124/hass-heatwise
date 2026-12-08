import { InjectionToken, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { ActivatedRouteSnapshot, ViewTransitionInfo } from '@angular/router';

// True when the user asked for reduced motion. A token so unit tests (no matchMedia) can swap it.
export const PREFERS_REDUCED_MOTION = new InjectionToken<() => boolean>('PREFERS_REDUCED_MOTION', {
  providedIn: 'root',
  factory: () => {
    const view = inject(DOCUMENT).defaultView;
    return () => view?.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
  },
});

// The router hands over the ROOT snapshots (empty url): the path is every url segment down the primary
// `firstChild` chain, without query params and fragment.
export function snapshotPath(root: ActivatedRouteSnapshot): string {
  const segments: string[] = [];
  for (let node: ActivatedRouteSnapshot | null = root; node; node = node.firstChild)
    segments.push(...node.url.map(s => s.path));

  return segments.join('/');
}

// Pages cross-fade only on a real route change: not with reduced motion, and not when only the query params or the
// fragment change on the same path (in-page state, no animation).
export function shouldSkipViewTransition(info: ViewTransitionInfo, reducedMotion: boolean): boolean {
  return reducedMotion || snapshotPath(info.from) === snapshotPath(info.to);
}

export function createViewTransitionHandler(reducedMotion: () => boolean): (info: ViewTransitionInfo) => void {
  return info => {
    if (shouldSkipViewTransition(info, reducedMotion()))
      info.transition.skipTransition();
  };
}
