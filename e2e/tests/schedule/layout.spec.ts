import type { Locator } from '@playwright/test';
import { expect, test, STANDARD_DAY, week } from '../../fixtures/schedule';

/**
 * @feature S-03 layout on phones (UX issue 1) and the block sheet's field + action alignment (UX issue 5)
 * No horizontal scroll, nothing outside the viewport, controls on a consistent grid at 360/390/412 px and at 200 %
 * text (the project decides the viewport); the Split button shares the control box of its "Split at" select.
 */
test.describe('S-03 layout', { tag: '@e2e' }, () => {
  test.beforeEach(async ({ serverSchedule }) => {
    await serverSchedule.set(week(STANDARD_DAY));
  });

  /**
   * @scenario The week view fits the viewport
   * @given a schedule with five blocks a day
   * @when the admin opens the week view
   * @then the page does not scroll sideways and every day strip is inside the viewport
   */
  test('Week view fits the viewport with no horizontal scroll (IR-25, IR-19, FR-518, issue 1)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open();
    await expect(schedule.dayStrip('mon')).toBeVisible();

    const { page: sideways, offenders } = await schedule.overflow();
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);
    expect(offenders).toEqual([]);

    const viewport = page.viewportSize();
    for (const day of ['mon', 'sun'] as const) {
      const box = await schedule.dayStrip(day).boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport?.width ?? 0);
    }
  });

  /**
   * @scenario The day editor fits the viewport, including the time flag at both ends of the strip
   * @given the Monday editor with five blocks
   * @when the admin focuses the first and the last boundary and points at both ends of the split control
   * @then the page does not scroll sideways, the day chips are inside the viewport and the time flag never clips
   */
  test('Day editor fits the viewport and its time flags never clip (IR-25, IR-22, FR-518, issue 1)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open('mon');
    await expect(schedule.handles).toHaveCount(4);

    let { page: sideways, offenders } = await schedule.overflow();
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);
    expect(offenders).toEqual([]);

    const viewport = page.viewportSize()?.width ?? 0;
    for (const day of ['mon', 'sun'] as const) {
      const box = await schedule.dayChip(day).boundingBox();
      expect(box?.x, `${day} chip left`).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0), `${day} chip right`).toBeLessThanOrEqual(viewport);
    }

    for (const n of [1, 4]) {
      await schedule.handle(n).focus();
      await expect(schedule.readout).toBeVisible();
      const flag = await schedule.readout.boundingBox();
      expect(flag?.x).toBeGreaterThanOrEqual(-0.5);
      expect((flag?.x ?? 0) + (flag?.width ?? 0)).toBeLessThanOrEqual(viewport + 0.5);
    }

    for (const minutes of [15, 1425]) {
      await schedule.hoverSplitAt(minutes);
      await expect(schedule.splitMarker).toBeVisible();
      const flag = await schedule.readout.boundingBox();
      expect(flag?.x, `split flag at ${minutes} left`).toBeGreaterThanOrEqual(-0.5);
      expect((flag?.x ?? 0) + (flag?.width ?? 0), `split flag at ${minutes} right`).toBeLessThanOrEqual(viewport + 0.5);
    }

    ({ page: sideways, offenders } = await schedule.overflow());
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);
    expect(offenders).toEqual([]);
  });

  /**
   * @scenario Block labels are never cut off
   * @given a day with a long and a short block
   * @when the admin looks at the strips
   * @then a block shows its temperature label only when the label fits inside the block
   */
  test('A block label is shown only when it fits, never clipped (IR-23, IR-25, FR-518, issue 1)', { tag: '@edge' }, async ({ schedule }) => {
    await schedule.open('mon');
    const labels = schedule.strip.locator('button.block .value');
    expect(await labels.count()).toBeGreaterThan(0);
    const clipped = await schedule.strip.locator('button.block').evaluateAll((blocks) =>
      blocks.flatMap((block) => {
        const label = block.querySelector<HTMLElement>('.value');
        if (label === null || getComputedStyle(label).display === 'none') return [];
        const outer = block.getBoundingClientRect();
        const inner = label.getBoundingClientRect();
        return inner.left < outer.left - 0.5 || inner.right > outer.right + 0.5 ? [block.getAttribute('aria-label')] : [];
      }),
    );
    expect(clipped).toEqual([]);
  });

  /**
   * @scenario The block sheet fits and the Split button shares the select's control box
   * @given the Monday editor
   * @when the admin opens the 08:00–17:00 block
   * @then nothing scrolls sideways, the sheet buttons are inside the viewport
   * @and the Split button is aligned with the "Split at" select (same row beside it, or stacked at the same width)
   */
  test('Block sheet: Split is aligned with the "Split at" select (issue 5, IR-20, IR-25, FR-518)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open('mon');
    const sheet = await schedule.openBlock('08:00', '17:00');
    await sheet.openSplit();
    await expect(sheet.splitButton).toBeVisible();

    const select = await sheet.splitSelect.boundingBox();
    const button = await sheet.splitButton.boundingBox();
    expect(select).not.toBeNull();
    expect(button).not.toBeNull();
    if (select === null || button === null) return;

    // The button is as tall as the control box (IR-20: 48 px minimum) ...
    expect(select.height).toBeGreaterThanOrEqual(47.5);
    expect(button.height).toBeGreaterThanOrEqual(47.5);
    const beside = button.x >= select.x + select.width - 0.5;
    if (beside) {
      // ... and beside it the two boxes have the same top and bottom edges.
      expect(Math.abs(button.y - select.y), 'top edges').toBeLessThanOrEqual(1);
      expect(Math.abs(button.y + button.height - (select.y + select.height)), 'bottom edges').toBeLessThanOrEqual(1);
    } else {
      // Stacked (narrow sheet or 200 % text): under the select, the same left edge and width.
      expect(button.y, 'below the select').toBeGreaterThanOrEqual(select.y + select.height - 0.5);
      expect(Math.abs(button.x - select.x), 'left edges').toBeLessThanOrEqual(1);
      expect(Math.abs(button.width - select.width), 'widths').toBeLessThanOrEqual(1);
    }

    const { page: sideways, offenders } = await schedule.overflow();
    expect(sideways, `document scrolls sideways (${offenders.join(', ')})`).toBeLessThanOrEqual(0);

    const viewport = page.viewportSize()?.width ?? 0;
    const inside = async (controls: Locator[]): Promise<void> => {
      for (const control of controls) {
        const box = await control.boundingBox();
        expect(box?.x).toBeGreaterThanOrEqual(0);
        expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport + 0.5);
      }
    };
    // The split screen hides Done and Delete, so check the two screens one after the other.
    await inside([sheet.splitSelect, sheet.splitButton]);
    await sheet.closeSplit();
    for (const control of [sheet.doneButton, sheet.deleteButton, sheet.startSelect, sheet.endSelect]) {
      const box = await control.boundingBox();
      expect(box?.x).toBeGreaterThanOrEqual(0);
      expect((box?.x ?? 0) + (box?.width ?? 0)).toBeLessThanOrEqual(viewport + 0.5);
    }
  });

  /**
   * @scenario The copy sheet fits the viewport
   * @given the Monday editor
   * @when the admin opens "Copy to…"
   * @then the shortcuts, the day list and the Copy button are inside the viewport and the page does not scroll sideways
   */
  test('Copy-to sheet fits the viewport (IR-25, IR-20, FR-519, issue 1)', { tag: '@critical' }, async ({ schedule }) => {
    const { page } = schedule;
    await schedule.open('mon');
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
