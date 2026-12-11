import type { Page } from '@playwright/test';
import { expect, test } from '../../fixtures/a11y';
import { PendingScenes } from '../../pages/a11y/pending';
import { SCREENS } from '../../pages/a11y/screens';
import { RoomScreen } from '../../pages/home-room/room.page';
import { SchedulePage } from '../../pages/schedule/schedule.page';

/** Elements (and pseudo-elements) whose computed transition or animation lasts longer than a frame-skipping 0.01 ms. */
async function motionOffenders(page: Page): Promise<string[]> {
  return page.evaluate(() => {
    const seconds = (value: string): number[] => value.split(',').map((v) => (v.trim().endsWith('ms') ? Number.parseFloat(v) / 1000 : Number.parseFloat(v)));
    const out: string[] = [];
    for (const el of Array.from(document.querySelectorAll('*'))) {
      for (const pseudo of [null, '::before', '::after']) {
        const style = getComputedStyle(el, pseudo);
        const transitions = seconds(style.transitionDuration).some((d) => d > 0.00001) && style.transitionProperty !== 'none';
        const animates = style.animationName !== 'none' && seconds(style.animationDuration).some((d) => d > 0.00001);
        const infinite = style.animationName !== 'none' && style.animationIterationCount.includes('infinite');
        if (transitions || animates || infinite) out.push(`${el.tagName.toLowerCase()}.${String(el.className).split(' ')[0] ?? ''}${pseudo ?? ''}: transition ${style.transitionDuration} animation ${style.animationName} ${style.animationDuration}`);
      }
      if (getComputedStyle(el).scrollBehavior === 'smooth') out.push(`${el.tagName.toLowerCase()}: scroll-behavior smooth`);
    }
    return out;
  });
}

/**
 * @feature Reduced motion (IR-24, NFR-504)
 * With `prefers-reduced-motion: reduce` the pending pulse switches to its static variant (a dashed outline and a visible
 * "Sending…" label), sheets do not slide, and no transition or animation lasts longer than a tick anywhere. The baseline in
 * the second group proves the same page does move when motion is allowed, so the checks are not vacuous.
 */
test.describe('Reduced motion', { tag: '@e2e' }, () => {
  test.use({ reducedMotion: 'reduce' });

  for (const screen of SCREENS.filter((s) => ['Home', 'Room detail', 'Schedule', 'Settings', 'General'].includes(s.name))) {
    test(`${screen.name}: nothing animates or transitions (IR-24, NFR-504)`, { tag: '@critical' }, async ({ signInAs, ids, probe }) => {
      const page = await signInAs(screen.role);
      await screen.open(page, ids);
      await expect.poll(() => page.evaluate(() => matchMedia('(prefers-reduced-motion: reduce)').matches)).toBe(true);
      expect(await motionOffenders(page), 'transitions and animations longer than a tick').toEqual([]);
      expect(await probe(page).animations(), 'running animations').toEqual([]);
    });
  }

  test('Sheets and dialogs do not slide in (IR-24, NFR-504)', { tag: '@critical' }, async ({ adminPage, ids, probe, scene }) => {
    await scene.manual('Study', 22);
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await room.endChip.click();
    await expect(room.endSheet).toBeVisible();
    expect(await adminPage.locator('.hw-overlay-container').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
    expect(await probe(adminPage).animations()).toEqual([]);
    await adminPage.keyboard.press('Escape');

    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    await schedule.openBlock('06:30', '22:30');
    expect(await adminPage.locator('.hw-overlay-container').evaluate((el) => getComputedStyle(el).animationName)).toBe('none');
    expect(await motionOffenders(adminPage)).toEqual([]);
  });

  test('Dial keys and the − / + buttons move the value without animating it (IR-24, IR-22, NFR-504)', { tag: '@critical' }, async ({ adminPage, ids, probe, scene }) => {
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    scene.touch();
    try {
      await room.raiseButton.click();
      expect(await probe(adminPage).animations(), 'animations after a step').toEqual([]);
      await room.dial.focus();
      await adminPage.keyboard.press('ArrowUp');
      expect(await probe(adminPage).animations(), 'animations after an arrow key').toEqual([]);
    } finally {
      // the debounced command (IR-03) must have arrived before the home is put back
      await expect.poll(async () => (await scene.world.room('Study')).override, { timeout: 15_000 }).not.toBeNull();
    }
  });

  /**
   * @scenario Pending under reduced motion
   * @given a command whose result is held
   * @then no pulse: a dashed outline in the dulled state colour and the visible "Sending…" label carry the state
   */
  test('Pending: the pulse becomes a static dashed outline with a visible "Sending…" label (IR-24, IR-23, IR-06, NFR-504)', { tag: '@critical' }, async ({ adminPage, ha, probe }) => {
    const scenes = new PendingScenes(adminPage);
    const { tap, host } = await scenes.modeControl();
    try {
      expect(await host.evaluate((el) => getComputedStyle(el).animationName), 'no pulse').toBe('none');
      expect(await host.evaluate((el) => getComputedStyle(el).outlineStyle), 'static dashed outline').toBe('dashed');
      const label = host.locator('.hw-pending-label');
      await expect(label).toHaveText('Sending…');
      await expect(label).toBeVisible();
      const box = await label.boundingBox();
      expect(box?.width ?? 0, 'the label is really visible, not the 1 px screen-reader version').toBeGreaterThan(20);
      expect(await probe(adminPage).animations(), 'running animations while pending').toEqual([]);
      await probe(adminPage).expectAxeClean();
    } finally {
      tap.release();
      await ha.ws.heatwise('mode/set', { mode: 'home' });
    }
  });
});

test.describe('Reduced motion baseline: motion allowed', { tag: '@e2e' }, () => {
  test.use({ reducedMotion: 'no-preference' });

  test('Pending pulses and sheets slide when motion is allowed (IR-24 baseline)', { tag: '@edge' }, async ({ adminPage, ha, ids, scene }) => {
    const scenes = new PendingScenes(adminPage);
    const { tap, host } = await scenes.modeControl();
    try {
      expect(await host.evaluate((el) => getComputedStyle(el).animationName), 'the pulse').toBe('hw-pending-pulse');
      expect(await host.evaluate((el) => getComputedStyle(el).outlineStyle), 'no dashed outline').not.toBe('dashed');
    } finally {
      tap.release();
      await ha.ws.heatwise('mode/set', { mode: 'home' });
    }
    await scene.manual('Study', 22);
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await room.endChip.click();
    await expect(room.endSheet).toBeVisible();
    expect(await adminPage.locator('.hw-overlay-container').evaluate((el) => getComputedStyle(el).animationName)).toBe('hw-sheet-in');
  });
});
