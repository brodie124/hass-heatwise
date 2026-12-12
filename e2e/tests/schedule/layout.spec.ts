import type { Locator } from '@playwright/test';
import { expect, test, FLAT_DAY, STANDARD_DAY, week } from '../../fixtures/schedule';

/**
 * @feature S-03 layout on phones (UX issue 1) and the period sheet's row alignment (UX issue 5)
 * No horizontal scroll, nothing outside the viewport, controls on a consistent grid at 360/390/412 px and at 200 %
 * text (the project decides the viewport); the Split button sits in its "Split at" row.
 */
test.describe('S-03 layout', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario The week view fits the viewport
   * @given a schedule with five blocks a day
   * @when the admin opens the week view
   * @then the page does not scroll sideways and every day chip is inside the viewport
   */
  test('Week view fits the viewport with no horizontal scroll (IR-25, IR-19, FR-518, issue 1)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    await schedule.showEachDay(); // the day chips only exist in the Each day view
    await expect(schedule.dayChip('mon')).toBeVisible();

    const { page: sideways, offenders } = await schedule.overflow();
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);
    expect(offenders).toEqual([]);

    const viewport = page.viewportSize();
    for (const day of ['mon', 'sun'] as const) {
      const box = await schedule.dayChip(day).boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
    }
  });

  /**
   * @scenario The day bar fits the viewport, with its handles at both ends of the day
   * @given the Monday view with five periods
   * @when the admin selects the first and the last period
   * @then the page does not scroll sideways, the day chips are inside the viewport and the handles never leave it
   */
  test('Day bar fits the viewport and its handles never leave it (IR-25, IR-22, FR-518, issue 1)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    const { page } = schedule;
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    await schedule.open();
    await schedule.selectOnBar('00:00', '06:30');
    await expect(schedule.handles).toHaveCount(2);

    let { page: sideways, offenders } = await schedule.overflow();
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);
    expect(offenders).toEqual([]);

    const viewport = page.viewportSize()?.width ?? 0;
    for (const day of ['mon', 'sun'] as const) {
      const box = await schedule.dayChip(day).boundingBox();
      expect(box?.x, `${day} chip left`).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0), `${day} chip right`).toBeLessThanOrEqual(viewport);
    }

    for (const [from, to] of [['00:00', '06:30'], ['22:30', '24:00']] as const) {
      await schedule.selectOnBar(from, to);
      for (const n of [1, 2]) {
        const box = await schedule.handle(n).boundingBox();
        expect(box?.x, `${from} handle ${n} left`).toBeGreaterThanOrEqual(-0.5);
        expect((box?.x ?? 0) + (box?.width ?? 0), `${from} handle ${n} right`).toBeLessThanOrEqual(viewport + 0.5);
      }
    }

    ({ page: sideways, offenders } = await schedule.overflow());
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);
    expect(offenders).toEqual([]);
  });

  /**
   * @scenario Period rows are never cut off
   * @given a day with long and short periods
   * @when the admin looks at the periods list
   * @then every row's time range and temperature are inside the row
   */
  test('A period row shows its range and temperature whole, never clipped (IR-23, IR-25, FR-518, issue 1)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open();
    const rows = schedule.page.locator('hw-period-list button, hw-period-list a');
    expect(await rows.count()).toBeGreaterThan(0);
    const clipped = await rows.evaluateAll((items) =>
      items.flatMap((row) => {
        const outer = row.getBoundingClientRect();
        const bad = Array.from(row.querySelectorAll<HTMLElement>('*')).some((child) => {
          const box = child.getBoundingClientRect();
          return box.width > 0 && (box.left < outer.left - 0.5 || box.right > outer.right + 0.5);
        });
        return bad ? [row.getAttribute('aria-label')] : [];
      }),
    );
    expect(clipped).toEqual([]);
  });

  /**
   * @scenario The period sheet fits and the Split row is aligned
   * @given the Monday view
   * @when the admin opens the 08:00-17:00 period
   * @then nothing scrolls sideways, every sheet control is inside the viewport and the Split button is on the same row as its time stepper (or below it at 200 % text)
   */
  test('Period sheet: controls fit and the Split button is aligned with its stepper (issue 5, IR-20, IR-25, FR-518)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    const sheet = await schedule.openBlock('08:00', '17:00');
    await expect(sheet.splitButton).toBeVisible();

    const group = await sheet.splitGroup.boundingBox();
    const button = await sheet.splitButton.boundingBox();
    expect(group).not.toBeNull();
    expect(button).not.toBeNull();
    if (group === null || button === null) return;
    // The button is as tall as a touch target (IR-20: 44 px) and stays inside the Split row.
    expect(button.height).toBeGreaterThanOrEqual(43.5);
    expect(button.x).toBeGreaterThanOrEqual(group.x - 0.5);
    expect(button.x + button.width).toBeLessThanOrEqual(group.x + group.width + 0.5);

    const { page: sideways, offenders } = await schedule.overflow();
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);

    const viewport = page.viewportSize()?.width ?? 0;
    const controls: Locator[] = [
      sheet.doneButton, sheet.deleteButton, sheet.raise, sheet.lower, sheet.startEarlier, sheet.startLater, sheet.endEarlier,
      sheet.endLater, sheet.splitEarlier, sheet.splitLater, sheet.splitButton, sheet.respectPresenceToggle,
    ];
    for (const control of controls) {
      await control.scrollIntoViewIfNeeded();
      const box = await control.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport + 0.5);
      expect(box?.height).toBeGreaterThanOrEqual(43.5);
    }
  });

  /**
   * @scenario The copy sheet fits the viewport
   * @given the Different each day view on Monday
   * @when the admin opens "Copy Monday to other days"
   * @then the shortcuts, the day list and the Copy button are inside the viewport and the page does not scroll sideways
   */
  test('Copy-to sheet fits the viewport (IR-25, IR-20, FR-519, issue 1)', { tag: '@critical' }, async ({ schedule, serverSchedule }) => {
    const { page } = schedule;
    await serverSchedule.set(week(STANDARD_DAY, { sun: FLAT_DAY }));
    await schedule.open();
    await schedule.dayChip('mon').click();
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();
    await schedule.settled(schedule.copySheet.root);

    const { page: sideways } = await schedule.overflow();
    expect(sideways).toBeLessThanOrEqual(0);
    const viewport = page.viewportSize()?.width ?? 0;
    for (const control of [schedule.copySheet.weekdays, schedule.copySheet.weekend, schedule.copySheet.allDays, schedule.copySheet.day('sun'), schedule.copySheet.copyButton]) {
      const box = await control.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport + 0.5);
    }
  });
});
