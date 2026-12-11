import { InjectionToken, inject } from '@angular/core';
import { DOCUMENT } from '@angular/common';
import { ActivatedRouteSnapshot, Router, ViewTransitionInfo, withViewTransitions } from '@angular/router';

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

export type NavDirection = 'forward' | 'back' | 'none';

// Attribute on <html> while a page transition runs; _motion.less picks the slide direction from it.
export const NAV_ATTRIBUTE = 'data-hw-nav';
// Custom properties for the old page's scroll offset and the content's document offset (see _motion.less).
export const NAV_SCROLL_PROPERTY = '--hw-nav-scroll';
export const NAV_TOP_PROPERTY = '--hw-nav-top';

// Route depth = number of url segments (`` home 0, `room/1` 2, `room/1/schedule` 3, `settings/rooms/1` 3).
export function pathDepth(path: string): number {
  return path.split('/').filter(Boolean).length;
}

// Pages push (deeper) or pop (shallower). Equal depth is a sibling move: it only slides as a back when the browser
// history (`popstate`: back button, edge swipe) says so, otherwise it does not animate.
export function navigationDirection(from: string, to: string, popstate: boolean): NavDirection {
  const delta = pathDepth(to) - pathDepth(from);
  if (delta > 0)
    return 'forward';

  if (delta < 0 || popstate)
    return 'back';

  return 'none';
}

// Pages animate only on a real route change: not with reduced motion, and not when only the query params or the
// fragment change on the same path (in-page state, no animation).
export function shouldSkipViewTransition(info: ViewTransitionInfo, reducedMotion: boolean): boolean {
  return reducedMotion || snapshotPath(info.from) === snapshotPath(info.to);
}

export function createViewTransitionHandler(
  reducedMotion: () => boolean,
  isPopstate: () => boolean = () => false,
  root?: HTMLElement,
): (info: ViewTransitionInfo) => void {
  let generation = 0;
  const reset = () => {
    root?.removeAttribute(NAV_ATTRIBUTE);
    root?.style.removeProperty(NAV_SCROLL_PROPERTY);
    root?.style.removeProperty(NAV_TOP_PROPERTY);
  };
  return info => {
    const direction = shouldSkipViewTransition(info, reducedMotion())
      ? 'none'
      : navigationDirection(snapshotPath(info.from), snapshotPath(info.to), isPopstate());
    if (direction === 'none') {
      generation++;
      reset();
      info.transition.skipTransition();
      return;
    }

    if (root) {
      // Measured now: the router calls this before the DOM update, so the old page is still in place.
      const content = root.ownerDocument.querySelector('.content');
      const scroll = root.ownerDocument.defaultView?.scrollY ?? 0;
      const top = (content?.getBoundingClientRect().top ?? 0) + scroll;
      root.style.setProperty(NAV_SCROLL_PROPERTY, `${scroll}px`);
      root.style.setProperty(NAV_TOP_PROPERTY, `${Math.max(top, 0)}px`);
      root.setAttribute(NAV_ATTRIBUTE, direction);
    }

    // Only the latest transition may clear: a late settlement of an earlier (skipped) one must not wipe the
    // attribute a newer navigation just set.
    const mine = ++generation;
    const clear = () => {
      if (mine === generation)
        reset();
    };
    // `finished` settles when the animation ends or the transition is skipped.
    void info.transition.finished?.then(clear, clear);
  };
}

// `withViewTransitions` for the page push/pop, but the FIRST navigation (load / reload) bypasses it completely.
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
    onViewTransitionCreated: info => {
      const router = inject(Router);
      createViewTransitionHandler(
        inject(PREFERS_REDUCED_MOTION),
        () => router.currentNavigation()?.trigger === 'popstate',
        inject(DOCUMENT).documentElement,
      )(info);
    },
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
