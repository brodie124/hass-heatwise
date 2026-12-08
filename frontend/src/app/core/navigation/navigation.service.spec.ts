import { Location } from '@angular/common';
import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { Router, provideRouter } from '@angular/router';
import { SettingsCacheService } from '../state/settings-cache.service';
import { NavigationService } from './navigation.service';

@Component({ selector: 'hw-test-page', template: '' })
class TestPageComponent {}

describe('FR-534 / NAV-07 / NAV-10 navigation', () => {
  let navigation: NavigationService;
  let router: Router;
  let location: Location;

  beforeEach(() => {
    TestBed.configureTestingModule({
      providers: [
        provideRouter([
          { path: '', component: TestPageComponent },
          { path: 'room/:id', component: TestPageComponent },
          { path: 'room/:id/schedule', component: TestPageComponent },
          { path: 'settings', component: TestPageComponent },
          { path: 'settings/rooms/:id', component: TestPageComponent },
        ]),
      ],
    });
    navigation = TestBed.inject(NavigationService);
    router = TestBed.inject(Router);
    location = TestBed.inject(Location);
  });

  it('NAV-07: arriving by deep link, Back replaces the entry with the logical parent', async () => {
    await router.navigateByUrl('/room/abc/schedule');
    expect(navigation.hasInAppHistory).toBe(false);
    const back = vi.spyOn(location, 'back');

    await navigation.goBackAsync('/room/abc');

    expect(back).not.toHaveBeenCalled();
    expect(router.url).toBe('/room/abc');
  });

  it('NAV-07: after in-app navigation, Back uses history.back()', async () => {
    await router.navigateByUrl('/');
    await router.navigateByUrl('/room/abc');
    expect(navigation.hasInAppHistory).toBe(true);
    const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);

    await navigation.goBackAsync('/');

    expect(back).toHaveBeenCalledTimes(1);
  });

  it('NAV-10: replaceQueryParams does not add a history entry', async () => {
    await router.navigateByUrl('/room/abc/schedule');
    const pushed = vi.spyOn(location, 'go');
    const replaced = vi.spyOn(location, 'replaceState');

    await navigation.replaceQueryParamsAsync({ day: 'tue' });

    expect(router.url).toBe('/room/abc/schedule?day=tue');
    expect(pushed).not.toHaveBeenCalled();
    expect(replaced).toHaveBeenCalled();
  });

  it('NAV-10: pushQueryParams adds one history entry and historyBack pops it', async () => {
    await router.navigateByUrl('/room/abc/schedule');
    const replaced = vi.spyOn(location, 'replaceState');

    await navigation.pushQueryParamsAsync({ day: 'tue' });

    expect(router.url).toBe('/room/abc/schedule?day=tue');
    expect(replaced).not.toHaveBeenCalled();
    expect(navigation.hasInAppHistory).toBe(true);

    const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);
    navigation.historyBack();
    expect(back).toHaveBeenCalledTimes(1);
  });

  it('NAV-10: after a pushed day, the header Back uses history.back even if the schedule was a deep link', async () => {
    await router.navigateByUrl('/room/abc/schedule');
    expect(navigation.hasInAppHistory).toBe(false);
    await navigation.pushQueryParamsAsync({ day: 'tue' });
    expect(navigation.hasInAppHistory).toBe(true);
    const back = vi.spyOn(location, 'back').mockImplementation(() => undefined);

    await navigation.goBackAsync('/room/abc');

    expect(back).toHaveBeenCalledTimes(1);
  });

  it('NAV-07: the settings read cache is kept inside the settings section and cleared when leaving it', async () => {
    const cache = TestBed.inject(SettingsCacheService);
    await router.navigateByUrl('/settings');
    cache.setRooms([], false);
    await router.navigateByUrl('/settings/rooms/abc?x=1');
    expect(cache.rooms()).not.toBeNull();

    await router.navigateByUrl('/room/abc');
    expect(cache.rooms()).toBeNull();
  });
});
