import { signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { ActivatedRouteSnapshot, Router, RouterStateSnapshot, UrlTree } from '@angular/router';
import { UnsavedChangesService } from '../navigation/unsaved-changes.service';
import { HeatwiseStore } from '../state/heatwise-store';
import { makeSnapshot } from '../testing/fixtures';
import { UiStateService } from '../ui-state/ui-state.service';
import { DialogService } from '../../shared/ui';
import { NO_ACCESS_PATH, ROLE_WAIT_MS, adminGuard } from './admin.guard';
import { unsavedChangesGuard } from './unsaved-changes.guard';

const ROUTE = {} as ActivatedRouteSnapshot;
const STATE = {} as RouterStateSnapshot;

describe('FR-534 / NAV-03 admin guard', () => {
  let store: HeatwiseStore;

  beforeEach(() => {
    store = TestBed.inject(HeatwiseStore);
  });

  function run(): Promise<boolean | UrlTree> {
    return TestBed.runInInjectionContext(() => adminGuard(ROUTE, STATE)) as Promise<boolean | UrlTree>;
  }

  it('lets an admin through', async () => {
    store.applySnapshot(makeSnapshot({ user: { id: 'u', is_admin: true, can_control: true } }));
    expect(await run()).toBe(true);
  });

  it('sends a non-admin to the "Only Home Assistant administrators" page', async () => {
    store.applySnapshot(makeSnapshot({ user: { id: 'u', is_admin: false, can_control: true } }));

    const result = await run();

    expect(result instanceof UrlTree).toBe(true);
    expect(TestBed.inject(Router).serializeUrl(result as UrlTree)).toBe(NO_ACCESS_PATH);
  });

  it('waits for the role on a deep link, then decides', async () => {
    const pending = run();
    store.applySnapshot(makeSnapshot({ user: { id: 'u', is_admin: false, can_control: false } }));
    // toObservable() emits from an effect: flush it now instead of relying on the scheduler (which starves under load
    // and let the guard's 5 s role wait expire first).
    TestBed.tick();
    expect((await pending) instanceof UrlTree).toBe(true);
  });

  it('lets the page open (server enforces) when the role never becomes known', async () => {
    vi.useFakeTimers();
    try {
      const pending = run();
      await vi.advanceTimersByTimeAsync(ROLE_WAIT_MS);
      expect(await pending).toBe(true);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('FR-520 / NAV-09 unsaved-changes guard', () => {
  const component = { unsavedChangesKey: 'schedule:r1' };

  function setup(confirmed: boolean): { confirm: ReturnType<typeof vi.fn>; unsaved: UnsavedChangesService } {
    const confirm = vi.fn().mockResolvedValue(confirmed);
    TestBed.configureTestingModule({
      providers: [
        { provide: DialogService, useValue: { confirmAsync: confirm } },
        { provide: UiStateService, useValue: { state: signal('connected') } },
      ],
    });
    return { confirm, unsaved: TestBed.inject(UnsavedChangesService) };
  }

  function run(): Promise<boolean> {
    return TestBed.runInInjectionContext(() => unsavedChangesGuard(component, ROUTE, STATE, STATE)) as Promise<boolean>;
  }

  it('does not ask when nothing is unsaved', async () => {
    const { confirm } = setup(true);
    expect(await run()).toBe(true);
    expect(confirm).not.toHaveBeenCalled();
  });

  it('asks "Discard changes?" with a destructive confirm when the editor is dirty', async () => {
    const { confirm, unsaved } = setup(false);
    unsaved.setDirty('schedule:r1', true);

    expect(await run()).toBe(false);
    expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ title: 'Discard changes?', destructive: true }));
    expect(unsaved.isDirty('schedule:r1')).toBe(true);
  });

  it('leaves and clears the dirty flag when the user confirms', async () => {
    const { unsaved } = setup(true);
    unsaved.setDirty('schedule:r1', true);

    expect(await run()).toBe(true);
    expect(unsaved.hasUnsavedChanges()).toBe(false);
  });

  it('tracks several editors independently', () => {
    const unsaved = TestBed.inject(UnsavedChangesService);
    unsaved.setDirty('a', true);
    unsaved.setDirty('b', true);
    unsaved.setDirty('a', false);
    expect(unsaved.hasUnsavedChanges()).toBe(true);
    unsaved.setDirty('b', false);
    expect(unsaved.hasUnsavedChanges()).toBe(false);
  });
});
