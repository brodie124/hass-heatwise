import { ActivatedRouteSnapshot, ViewTransitionInfo } from '@angular/router';
import { describe, expect, it, vi } from 'vitest';
import { createViewTransitionHandler, shouldSkipViewTransition } from './app-view-transitions';

function snapshot(...paths: string[]): ActivatedRouteSnapshot {
  const root = { url: [], pathFromRoot: [] as unknown[] };
  const nodes = paths.map(path => ({ url: path ? [
    { path },
  ] : [], pathFromRoot: [] as unknown[] }));
  const chain = [
    root,
    ...nodes,
  ];
  chain.forEach(n => (n.pathFromRoot = chain));
  return chain[chain.length - 1] as unknown as ActivatedRouteSnapshot;
}

function info(from: string[], to: string[]): ViewTransitionInfo & { skip: ReturnType<typeof vi.fn> } {
  const skip = vi.fn();
  const transition = { skipTransition: skip } as unknown as ViewTransition;
  return { transition, from: snapshot(...from), to: snapshot(...to), skip };
}

describe('view transitions', () => {
  it('animates a real route change', () => {
    expect(shouldSkipViewTransition(info([
      'schedule',
    ], [
      'rooms',
    ]), false)).toBe(false);
  });

  it('skips when only query params or fragment change (same path)', () => {
    expect(shouldSkipViewTransition(info([
      'rooms',
      '1',
    ], [
      'rooms',
      '1',
    ]), false)).toBe(true);
  });

  it('skips with reduced motion', () => {
    expect(shouldSkipViewTransition(info([
      'schedule',
    ], [
      'rooms',
    ]), true)).toBe(true);
  });

  it('handler calls skipTransition only when needed', () => {
    const a = info([
      'a',
    ], [
      'b',
    ]);
    createViewTransitionHandler(() => false)(a);
    expect(a.skip).not.toHaveBeenCalled();
    const b = info([
      'a',
    ], [
      'b',
    ]);
    createViewTransitionHandler(() => true)(b);
    expect(b.skip).toHaveBeenCalledOnce();
    const c = info([
      'a',
    ], [
      'a',
    ]);
    createViewTransitionHandler(() => false)(c);
    expect(c.skip).toHaveBeenCalledOnce();
  });
});
