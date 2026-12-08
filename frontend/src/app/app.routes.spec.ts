import { Route } from '@angular/router';
import { adminGuard } from './core/guards/admin.guard';
import { unsavedChangesGuard } from './core/guards/unsaved-changes.guard';
import { routes } from './app.routes';

function flatten(list: Route[]): Route[] {
  return list.flatMap(route => [
    route,
    ...flatten(route.children ?? []),
  ]);
}

const all = flatten(routes);
const byPath = (path: string): Route | undefined => all.find(route => route.path === path);

describe('FR-534 / NFR-515 route table (05 § URL routes)', () => {
  it('has every MVP route of 05', () => {
    for (const path of [
      '',
      'room/:id',
      'room/:id/schedule',
      'settings',
      'settings/general',
      'settings/room/:id',
      'settings/defaults',
      'settings/lease',
      'settings/rooms',
      'settings/rooms/new',
      'settings/rooms/:id',
      'settings/rooms/:id/split',
      'settings/backup',
      'settings/presence',
    ]) {
      expect(byPath(path), path).toBeDefined();
    }
  });

  it('has no P2 / Backlog routes: history, fallback editor, devices', () => {
    const paths = all.map(route => route.path ?? '');
    for (const path of paths) {
      expect(path).not.toMatch(/history|fallback|devices/);
    }
  });

  it('ADR-020 / SW-03: all routes are eager (no lazy routes)', () => {
    for (const route of all) {
      expect(Object.keys(route).filter(key => key.startsWith('load')), route.path).toEqual([]);
      expect(route.component, route.path).toBeDefined();
    }
  });

  it('gives every route a title', () => {
    for (const route of all) {
      expect(route.title, route.path).toBeTruthy();
    }
  });

  it('NAV-03: admin routes are guarded, general routes are not', () => {
    for (const path of [
      'settings/room/:id',
      'settings/defaults',
      'settings/lease',
      'settings/rooms',
      'settings/rooms/new',
      'settings/rooms/:id',
      'settings/rooms/:id/split',
      'settings/backup',
    ]) {
      expect(byPath(path)?.canActivate, path).toContain(adminGuard);
    }
    for (const path of [
      '',
      'room/:id',
      'room/:id/schedule',
      'settings',
      'settings/general',
    ]) {
      expect(byPath(path)?.canActivate, path).toBeUndefined();
    }
  });

  it('NAV-09: the schedule and room editors guard unsaved changes', () => {
    for (const path of [
      'room/:id/schedule',
      'settings/rooms/new',
      'settings/rooms/:id',
    ]) {
      expect(byPath(path)?.canDeactivate, path).toContain(unsavedChangesGuard);
    }
  });

  it('NAV-01: the catch-all comes last, and "new" is matched before ":id"', () => {
    expect(routes[routes.length - 1]?.path).toBe('**');
    const paths = routes.map(route => route.path);
    expect(paths.indexOf('settings/rooms/new')).toBeLessThan(paths.indexOf('settings/rooms/:id'));
  });
});
