import { ActivatedRouteSnapshot, ViewTransitionInfo } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { createViewTransitionHandler, shouldSkipViewTransition, snapshotPath } from './app-view-transitions';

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

type Info = ViewTransitionInfo & { skip: ReturnType<typeof vi.fn> };

function info(from: ActivatedRouteSnapshot, to: ActivatedRouteSnapshot): Info {
  const skip = vi.fn();
  const transition = { skipTransition: skip } as unknown as ViewTransition;
  return { transition, from, to, skip };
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
    const a = info(root('a'), root('b'));
    createViewTransitionHandler(() => false)(a);
    expect(a.skip).not.toHaveBeenCalled();
    const b = info(root('a'), root('b'));
    createViewTransitionHandler(() => true)(b);
    expect(b.skip).toHaveBeenCalledOnce();
  });
});
