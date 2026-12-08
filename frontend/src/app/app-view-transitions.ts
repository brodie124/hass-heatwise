import { InjectionToken, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { ActivatedRouteSnapshot, ViewTransitionInfo, withViewTransitions } from '@angular/router';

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

// `withViewTransitions` for the page cross-fade, but the FIRST navigation (load / reload) bypasses it completely.
// Angular's own `skipInitialTransition` still returns a `setTimeout` promise for that navigation, which delays the
// first render by one macrotask. That changes the order in which the first render, the sticky banner and the load event
// happen, so the browser's scroll anchoring (banner inserted above already-rendered content) no longer behaves as
// without transitions (visible at 200 % text: the page stayed at the top instead of under the banner). Returning
// nothing from the router's transition factory is its "no transition" path and keeps the navigation synchronous.
// The factory and the options sit in the feature's provider list; when that shape is not found (Angular changed it)
// the built-in `skipInitialTransition` stays in force instead (correct, one macrotask later).
export function withPageTransitions() {
  const feature = withViewTransitions({
    skipInitialTransition: true,
    onViewTransitionCreated: info => createViewTransitionHandler(inject(PREFERS_REDUCED_MOTION))(info),
  });
  const providers = feature.ɵproviders as { useValue?: unknown }[];
  const factory = providers.find(p => typeof p.useValue === 'function');
  const options = providers.find(
    p => typeof p.useValue === 'object' && p.useValue !== null && 'skipNextTransition' in p.useValue,
  );
  if (!factory || !options)
    return feature;

  const create = factory.useValue as (...args: unknown[]) => unknown;
  (options.useValue as { skipNextTransition: boolean }).skipNextTransition = false;
  let first = true;
  factory.useValue = (...args: unknown[]) => {
    if (first) {
      first = false;
      return undefined;
    }

    return create(...args);
  };
  return feature;
}
