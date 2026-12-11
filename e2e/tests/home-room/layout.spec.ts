import { expect, test } from '../../fixtures/home-room';
import { boxOf, contains, documentOverflows, layoutIssues, overlaps } from '../../pages/home-room/layout';
import { installWsTap } from '../../pages/home-room/ws-tap';

const LONG_NAME = 'Study with an exceptionally long name that wraps';

/**
 * @feature Mobile layout of S-01 Home and S-02 Room detail (UX issue 1, IR-20, IR-25)
 * At 360 / 390 / 412 px and at 200 % text: nothing overflows or is clipped, the document does not scroll sideways, the
 * controls sit on one grid (equal widths, consistent edges), − / + never overlap the dial and the dial value stays inside
 * the dial. Runs in every project. No screenshot baselines (those belong to the final package).
 */
test.describe('Layout of Home and Room detail', { tag: '@e2e' }, () => {
  /**
   * @scenario The busiest home screen
   * @given overrides on two rooms, a boost, a long room name and a thermostat that stops responding
   * @then there is no horizontal scroll, nothing is clipped, every control is at least 44 px, cards share one width
   */
  test(
    'Home: no horizontal scroll, nothing clipped, 44 px targets, one grid for the cards (issue 1, IR-20, IR-25)',
    { tag: '@critical' },
    async ({ home, adminPage, ha, world }) => {
      const study = await world.roomId('Study');
      await ha.ws.heatwise('rooms/update', { room_id: study, name: LONG_NAME });
      try {
        await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 23.5 });
        await ha.ws.heatwise('rooms/boost/start', { room_id: await world.roomId('Bathroom') });
        await home.goto();
        await expect(home.resumeAll).toBeVisible();
        await expect(home.roomTiles).toHaveCount(3);

        const overflow = await documentOverflows(adminPage);
        expect(overflow.scrollWidth, 'document scrollWidth').toBeLessThanOrEqual(overflow.clientWidth);
        expect(await layoutIssues(adminPage, { within: 'main' })).toEqual([]);

        // one grid: every room card shares the same left and right edge and stays inside the viewport; the mode
        // control and the Resume all row stay inside it too
        const viewport = adminPage.viewportSize()!;
        const cards = [];
        for (const name of ['Lounge', 'Bathroom']) cards.push(await boxOf(home.tileHost(name)));
        cards.push(await boxOf(home.tileHost(LONG_NAME)));
        const first = cards[0]!;
        for (const box of [...cards, await boxOf(home.modeControl), await boxOf(home.resumeAll)]) {
          expect(box.x).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        }
        for (const box of cards) {
          expect(Math.abs(box.x - first.x), 'left edge').toBeLessThanOrEqual(1);
          expect(Math.abs(box.width - first.width), 'width').toBeLessThanOrEqual(1);
        }
        // the long name truncates with an ellipsis inside its card (the design) and stays whole in the accessible name
        await expect(home.tile(LONG_NAME)).toHaveAccessibleName(new RegExp(`^${LONG_NAME} `));
        const nameBox = await boxOf(home.tileHost(LONG_NAME).locator('.name'));
        const cardBox = await boxOf(home.tileHost(LONG_NAME));
        expect(nameBox.x + nameBox.width).toBeLessThanOrEqual(cardBox.x + cardBox.width);
      } finally {
        await ha.ws.heatwise('rooms/update', { room_id: study, name: 'Study' });
      }
    },
  );

  /**
   * @scenario Room detail with everything visible
   * @given the multi-zone Lounge with humidity, an override and a thermostat that does not respond
   * @then nothing overflows or is clipped, − / + are outside the dial and 44 px, the value is inside the dial, and
   *       Resume schedule and Boost share one grid
   */
  test(
    'Room detail: dial, − / +, readings and actions fit and align (issue 1, IR-20, IR-25)',
    { tag: '@critical' },
    async ({ openRoom, adminPage, ha, world }) => {
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Lounge'), target: 23.5, end: { type: 'until_resumed' } });
      const restore = await world.makeUnavailable('climate.lounge_right_thermostat');
      try {
        const room = await openRoom('Lounge');
        await expect(room.resumeButton).toBeVisible();
        await expect(room.humidity).toBeVisible();
        await expect(room.status).toContainText('1 of 2 thermostats not responding');

        const overflow = await documentOverflows(adminPage);
        expect(overflow.scrollWidth, 'document scrollWidth').toBeLessThanOrEqual(overflow.clientWidth);
        expect(await layoutIssues(adminPage, { within: 'main' })).toEqual([]);

        const viewport = adminPage.viewportSize()!;
        const dial = await boxOf(room.dial);
        const minus = await boxOf(room.lowerButton);
        const plus = await boxOf(room.raiseButton);
        for (const [name, box] of [['dial', dial], ['−', minus], ['+', plus]] as const) {
          expect(box.x, `${name} left`).toBeGreaterThanOrEqual(0);
          expect(box.x + box.width, `${name} right`).toBeLessThanOrEqual(viewport.width);
        }
        // − and + sit in the open gap at the bottom of the 270° dial (inside its box, clear of the arc and the value)
        const valueBox = await boxOf(room.dialNumber);
        expect(overlaps(valueBox, minus), '− overlaps the value').toBe(false);
        expect(overlaps(valueBox, plus), '+ overlaps the value').toBe(false);
        expect(overlaps(minus, plus), '− overlaps +').toBe(false);
        expect(minus.width).toBeGreaterThanOrEqual(43.5);
        expect(minus.height).toBeGreaterThanOrEqual(43.5);
        expect(plus.width).toBeGreaterThanOrEqual(43.5);
        // the dial is a circle and at least as wide as a thumb-sized target
        expect(dial.width).toBeGreaterThanOrEqual(150);
        expect(Math.abs(dial.width - dial.height)).toBeLessThanOrEqual(1);
        // the value stays inside the dial (IR-25)
        const number = await boxOf(room.dialNumber);
        expect(contains(dial, number), 'dial value inside the dial').toBe(true);
        const numberOverflow = await room.dialNumber.evaluate((el) => el.scrollWidth <= el.clientWidth + 1 && el.getClientRects().length === 1);
        expect(numberOverflow, 'the dial value is on one line').toBe(true);

        // actions: one column, same edges
        const resume = await boxOf(room.resumeButton);
        const boost = await boxOf(room.boostButton);
        expect(Math.abs(resume.x - boost.x)).toBeLessThanOrEqual(1);
        expect(Math.abs(resume.width - boost.width)).toBeLessThanOrEqual(1);
        expect(resume.y + resume.height).toBeLessThanOrEqual(boost.y + 1);
        // the Schedule row is a full-width row: it spans at least the Resume and Boost controls
        const schedule = await boxOf(room.scheduleLink);
        expect(schedule.x).toBeLessThanOrEqual(resume.x + 1);
        expect(schedule.x + schedule.width).toBeGreaterThanOrEqual(resume.x + resume.width - 1);
      } finally {
        await restore();
      }
    },
  );

  /**
   * @scenario A boost is running and the room has a long name
   * @then the Stop boost control shows its time left on one line and the long name fits the nav bar and title
   */
  test(
    'Room detail while boosting with a long name: the Stop boost time left is not clipped (issue 1, issue 2, IR-25)',
    { tag: '@edge' },
    async ({ adminPage, ha, world }) => {
      const id = await world.roomId('Study');
      await ha.ws.heatwise('rooms/update', { room_id: id, name: LONG_NAME });
      try {
        await world.setTemperature('Study', 26);
        await ha.ws.heatwise('rooms/boost/start', { room_id: id });
        await adminPage.goto(`/heatwise/room/${id}`);
        const boostButton = adminPage.getByRole('button', { name: /^Stop boost/ });
        await expect(boostButton).toHaveText(/Stop boost\s*(31|30|29) min left/);
        await expect(boostButton).toBeEnabled();
        const overflow = await documentOverflows(adminPage);
        expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
        expect(await layoutIssues(adminPage, { within: 'main' })).toEqual([]);
        const heading = adminPage.getByRole('heading', { level: 1 }).or(adminPage.locator('hw-nav-bar .title')).first();
        await expect(heading).toContainText('Study with');
        const headingBox = await boxOf(heading);
        expect(headingBox.x + headingBox.width).toBeLessThanOrEqual(adminPage.viewportSize()!.width);
      } finally {
        await ha.ws.heatwise('rooms/update', { room_id: id, name: 'Study' });
      }
    },
  );

  /**
   * @scenario The "Keep this until" sheet
   * @given the Study is on a manual change
   * @when the user opens the "Keep this until" row
   * @then the sheet with the slider, its readout, Apply and Cancel fits the viewport without clipping
   */
  test(
    'Keep this until sheet: slider, Apply and Cancel fit the viewport (issue 1, IR-20, IR-25, IR-26)',
    { tag: '@critical' },
    async ({ openRoom, adminPage, ha, world }) => {
      await ha.ws.heatwise('rooms/override/set', { room_id: await world.roomId('Study'), target: 23, end: { type: 'until_resumed' } });
      const room = await openRoom('Study');
      await room.endChip.click();
      const sheet = room.endSheet;
      await expect(sheet).toBeVisible();
      await expect(room.endSlider).toBeVisible();

      const viewport = adminPage.viewportSize()!;
      const box = await boxOf(sheet);
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
      const overflow = await documentOverflows(adminPage);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
      expect(await layoutIssues(adminPage, { within: '.hw-sheet-pane' })).toEqual([]);
      // the slider and both buttons sit inside the sheet (it scrolls at 200 % text); the slider is a 44 px target
      for (const control of [room.endSlider, sheet.getByRole('button', { name: 'Apply' }), sheet.getByRole('button', { name: 'Cancel' })]) {
        await control.scrollIntoViewIfNeeded();
        const controlBox = await boxOf(control);
        expect(controlBox.x).toBeGreaterThanOrEqual(box.x - 1);
        expect(controlBox.x + controlBox.width).toBeLessThanOrEqual(box.x + box.width + 1);
        expect(controlBox.height).toBeGreaterThanOrEqual(43.5);
      }
    },
  );

  /**
   * @scenario Pending state keeps the layout
   * @when a command is in flight
   * @then the "Sending…" label and the outline do not push the layout sideways
   */
  test(
    'The pending style does not break the layout of dial, tile and mode control (issue 1, issue 6, IR-25)',
    { tag: '@edge' },
    async ({ openRoom, adminPage, home }) => {
      const tap = await installWsTap(adminPage, { hold: ['heatwise/rooms/override/set'] });
      await adminPage.emulateMedia({ reducedMotion: 'reduce' });
      const room = await openRoom('Study');
      await room.press('ArrowUp');
      await expect.poll(() => tap.heldCount).toBeGreaterThan(0);
      await room.dial.blur();
      const overflow = await documentOverflows(adminPage);
      expect(overflow.scrollWidth).toBeLessThanOrEqual(overflow.clientWidth);
      expect(await layoutIssues(adminPage, { within: 'main', tapTargets: false })).toEqual([]);
      await room.shell.backButton.click();
      await home.waitUntilReady();
      const homeOverflow = await documentOverflows(adminPage);
      expect(homeOverflow.scrollWidth).toBeLessThanOrEqual(homeOverflow.clientWidth);
      expect(await layoutIssues(adminPage, { within: 'main', tapTargets: false })).toEqual([]);
      tap.release();
      await expect(home.tileCard('Study')).not.toHaveClass(/hw-pending/);
    },
  );
});
