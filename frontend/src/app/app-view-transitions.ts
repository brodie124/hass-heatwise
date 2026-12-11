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
// Custom properties on <html> while a transition runs (see _motion.less): the content's viewport rect (left, width,
// the visible top below any sticky banner) and the vertical offset of the old and the new page inside that rect.
export const NAV_PROPERTIES = [
  '--hw-nav-left',
  '--hw-nav-width',
  '--hw-nav-top',
  '--hw-nav-old-y',
  '--hw-nav-new-y',
] as const;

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

// The visible part of the page starts at the top of the viewport, or below a sticky banner.
function visibleTop(doc: Document): number {
  const slot = doc.querySelector('.banner-slot');
  const sticky = slot && doc.defaultView?.getComputedStyle(slot).position === 'sticky';
  return sticky ? Math.max(slot.getBoundingClientRect().bottom, 0) : 0;
}

export function createViewTransitionHandler(
  reducedMotion: () => boolean,
  isPopstate: () => boolean = () => false,
  root?: HTMLElement,
): (info: ViewTransitionInfo) => void {
  let generation = 0;
  // Scroll position per page path: going back restores it, going forward starts at the top (iOS push/pop).
  const scrolls = new Map<string, number>();
  const reset = () => {
    root?.removeAttribute(NAV_ATTRIBUTE);
    for (const name of NAV_PROPERTIES)
      root?.style.removeProperty(name);
  };
  return info => {
    const from = snapshotPath(info.from);
    const to = snapshotPath(info.to);
    const doc = root?.ownerDocument;
    const view = doc?.defaultView;
    const queryOnly = from === to;
    const direction = shouldSkipViewTransition(info, reducedMotion()) ? 'none' : navigationDirection(from, to, isPopstate());
    const content = doc?.querySelector('main.content') ?? null;
    if (!queryOnly)
      scrolls.set(from, view?.scrollY ?? 0);

    // Measured now: the router calls this before the DOM update, so the old page is still in place.
    const oldRect = content?.getBoundingClientRect();
    const top = Math.max(oldRect?.top ?? 0, doc ? visibleTop(doc) : 0);
    // The scroll change runs right after the DOM update and before the new page is captured, so the new snapshot
    // matches the page that settles.
    void info.transition.updateCallbackDone?.then(() => {
      if (queryOnly)
        return;

      view?.scrollTo(0, direction === 'back' ? (scrolls.get(to) ?? 0) : 0);
      const newRect = content?.getBoundingClientRect();
      if (direction !== 'none')
        root?.style.setProperty('--hw-nav-new-y', `${(newRect?.top ?? top) - top}px`);
    });

    if (direction === 'none') {
      generation++;
      reset();
      info.transition.skipTransition();
      return;
    }

    if (root) {
      root.style.setProperty('--hw-nav-left', `${oldRect?.left ?? 0}px`);
      root.style.setProperty('--hw-nav-width', `${oldRect?.width ?? 0}px`);
      root.style.setProperty('--hw-nav-top', `${top}px`);
      root.style.setProperty('--hw-nav-old-y', `${(oldRect?.top ?? 0) - top}px`);
      root.style.setProperty('--hw-nav-new-y', '0px');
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
  // The handler restores the scroll position itself (forward: top, back: where the page was left). The browser's own
  // restoration on popstate would move the scroll before the old page is measured and capture the wrong offset.
  if (typeof document !== 'undefined' && 'startViewTransition' in document && 'scrollRestoration' in history)
    history.scrollRestoration = 'manual';

  let handler: ((info: ViewTransitionInfo) => void) | undefined;
  const feature = withViewTransitions({
    skipInitialTransition: true,
    // One handler for the app's lifetime: it keeps the scroll positions and the "latest transition" counter.
    onViewTransitionCreated: info => {
      const router = inject(Router);
      handler ??= createViewTransitionHandler(
        inject(PREFERS_REDUCED_MOTION),
        () => router.currentNavigation()?.trigger === 'popstate',
        inject(DOCUMENT).documentElement,
      );
      handler(info);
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
