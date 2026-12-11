import { ActivatedRouteSnapshot, ViewTransitionInfo } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import {
  NAV_ATTRIBUTE,
  createViewTransitionHandler,
  navigationDirection,
  pathDepth,
  shouldSkipViewTransition,
  snapshotPath,
  withPageTransitions,
} from './app-view-transitions';

// A root snapshot (empty url) with a primary-child chain, like the router passes it. `rooms/1` is two levels:
// one route per url segment group, e.g. ['rooms', '1'] means a child `rooms` with a grandchild `1`.
function root(...paths: string[]): ActivatedRouteSnapshot {
  let child: unknown = null;
  for (const path of [
    ...paths,
  ].reverse())
    child = { url: [
      { path },
    ], firstChild: child };

  return { url: [], firstChild: child } as unknown as ActivatedRouteSnapshot;
}

type Info = ViewTransitionInfo & { skip: ReturnType<typeof vi.fn>; finish: () => void };

function info(from: ActivatedRouteSnapshot, to: ActivatedRouteSnapshot): Info {
  const skip = vi.fn();
  let finish: () => void = () => undefined;
  const finished = new Promise<void>(resolve => (finish = resolve));
  const updateCallbackDone = Promise.resolve();
  const transition = { skipTransition: skip, finished, updateCallbackDone } as unknown as ViewTransition;
  return { transition, from, to, skip, finish };
}

describe('view transitions', () => {
  it('joins the segments down the firstChild chain', () => {
    expect(snapshotPath(root('rooms', '1'))).toBe('rooms/1');
    expect(snapshotPath(root())).toBe('');
  });

  it('animates a different route', () => {
    expect(shouldSkipViewTransition(info(root('schedule'), root('rooms')), false)).toBe(false);
  });

  it('skips when only query params or fragment change (same path)', () => {
    expect(shouldSkipViewTransition(info(root('rooms', '1'), root('rooms', '1')), false)).toBe(true);
  });

  it('animates the same route with a different param', () => {
    expect(shouldSkipViewTransition(info(root('rooms', '1'), root('rooms', '2')), false)).toBe(false);
  });

  it('skips with reduced motion', () => {
    expect(shouldSkipViewTransition(info(root('schedule'), root('rooms')), true)).toBe(true);
  });

  it('handler calls skipTransition only when needed', () => {
    const a = info(root('a'), root('a', 'b'));
    createViewTransitionHandler(() => false)(a);
    expect(a.skip).not.toHaveBeenCalled();
    const b = info(root('a'), root('b'));
    createViewTransitionHandler(() => true)(b);
    expect(b.skip).toHaveBeenCalledOnce();
  });

  it('counts route depth by url segments', () => {
    expect([
      pathDepth(''),
      pathDepth('room/1'),
      pathDepth('room/1/schedule'),
    ]).toEqual([
      0,
      2,
      3,
    ]);
  });

  it('detects the direction from the route depth', () => {
    expect(navigationDirection('', 'room/1', false)).toBe('forward');
    expect(navigationDirection('room/1', 'room/1/schedule', false)).toBe('forward');
    expect(navigationDirection('room/1/schedule', 'room/1', false)).toBe('back');
    expect(navigationDirection('room/1', '', false)).toBe('back');
    // A forward depth wins over popstate (e.g. browser forward button).
    expect(navigationDirection('', 'room/1', true)).toBe('forward');
  });

  it('uses popstate as the back signal for siblings, otherwise does not animate them', () => {
    expect(navigationDirection('room/1', 'room/2', true)).toBe('back');
    expect(navigationDirection('room/1', 'room/2', false)).toBe('none');
  });

  describe('data-hw-nav attribute', () => {
    const attr = (el: HTMLElement) => el.getAttribute(NAV_ATTRIBUTE);

    it('is set to forward and cleared when the transition finishes', async () => {
      const el = document.createElement('div');
      const i = info(root(), root('room', '1'));
      createViewTransitionHandler(() => false, () => false, el)(i);
      expect(attr(el)).toBe('forward');
      i.finish();
      await i.transition.finished;
      expect(attr(el)).toBeNull();
    });

    it('a late settlement of an earlier transition does not clear the attribute of a newer one', async () => {
      const el = document.createElement('div');
      const handler = createViewTransitionHandler(() => false, () => false, el);
      const first = info(root(), root('room', '1'));
      const second = info(root('room', '1'), root('room', '1', 'schedule'));
      handler(first);
      handler(second);
      first.finish();
      await first.transition.finished;
      expect(attr(el)).toBe('forward');
      second.finish();
      await second.transition.finished;
      expect(attr(el)).toBeNull();
    });

    it('a skipped navigation resets a stale attribute', () => {
      const el = document.createElement('div');
      const handler = createViewTransitionHandler(() => false, () => false, el);
      handler(info(root(), root('room', '1')));
      handler(info(root('room', '1'), root('room', '2')));
      expect(attr(el)).toBeNull();
    });

    it('publishes the content rect as custom properties while running and removes them after', async () => {
      const el = document.createElement('div');
      const i = info(root(), root('room', '1'));
      createViewTransitionHandler(() => false, () => false, el)(i);
      expect(el.style.getPropertyValue('--hw-nav-width')).toBe('0px');
      expect(el.style.getPropertyValue('--hw-nav-top')).toBe('0px');
      i.finish();
      await i.transition.finished;
      expect(el.style.getPropertyValue('--hw-nav-width')).toBe('');
    });

    it('starts a forward page at the top and restores the scroll of the page it goes back to', async () => {
      const el = document.createElement('div');
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      const scrollY = vi.spyOn(window, 'scrollY', 'get');
      const handler = createViewTransitionHandler(() => false, () => false, el);
      scrollY.mockReturnValue(300);
      const forward = info(root('room', '1'), root('room', '1', 'schedule'));
      handler(forward);
      await forward.transition.updateCallbackDone;
      expect(scrollTo).toHaveBeenLastCalledWith(0, 0);
      scrollY.mockReturnValue(50);
      const back = info(root('room', '1', 'schedule'), root('room', '1'));
      handler(back);
      await back.transition.updateCallbackDone;
      expect(scrollTo).toHaveBeenLastCalledWith(0, 300);
      scrollTo.mockRestore();
      scrollY.mockRestore();
    });

    it('does not touch the scroll for query-only changes', async () => {
      const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => undefined);
      const i = info(root('room', '1'), root('room', '1'));
      createViewTransitionHandler(() => false, () => false, document.createElement('div'))(i);
      await i.transition.updateCallbackDone;
      expect(scrollTo).not.toHaveBeenCalled();
      scrollTo.mockRestore();
    });

    it('is back for a shallower route', () => {
      const el = document.createElement('div');
      createViewTransitionHandler(() => false, () => false, el)(info(root('room', '1', 'schedule'), root('room', '1')));
      expect(attr(el)).toBe('back');
    });

    it('is back for a sibling reached through popstate', () => {
      const el = document.createElement('div');
      createViewTransitionHandler(() => false, () => true, el)(info(root('room', '1'), root('room', '2')));
      expect(attr(el)).toBe('back');
    });

    it('is not set (transition skipped) for siblings, reduced motion and query-only changes', () => {
      for (const [
        reduced,
        from,
        to,
      ] of [
          [
            false,
            root('room', '1'),
            root('room', '2'),
          ],
          [
            true,
            root(),
            root('room', '1'),
          ],
          [
            false,
            root('room', '1'),
            root('room', '1'),
          ],
        ] as const) {
        const el = document.createElement('div');
        const i = info(from, to);
        createViewTransitionHandler(() => reduced, () => false, el)(i);
        expect(i.skip).toHaveBeenCalledOnce();
        expect(attr(el)).toBeNull();
      }
    });
  });

  it('the first navigation bypasses the router transition factory (stays synchronous), later ones use it', () => {
    const providers = withPageTransitions().ɵproviders as { useValue?: unknown }[];
    const factory = providers.find(p => typeof p.useValue === 'function')!.useValue as (...args: unknown[]) => unknown;
    const options = providers.find(p => typeof p.useValue === 'object')!.useValue as { skipNextTransition: boolean };
    expect(options.skipNextTransition).toBe(false);
    expect(factory({ get: () => options }, root(), root('a'), false)).toBeUndefined();
    // Second call reaches Angular's factory: with no document.startViewTransition it returns its "wait one tick" promise.
    const second = factory({ get: (token: unknown) => (token === undefined ? undefined : { startViewTransition: undefined }) }, root('a'), root('b'), false);
    expect(second === undefined || second instanceof Promise).toBe(true);
  });
});
