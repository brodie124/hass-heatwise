import { join } from 'node:path';
import type { Page } from '@playwright/test';
import { expect, test } from '../fixtures/smoke';
import { RoomNavigation, RoutePage } from '../pages/evidence/screens';
import { HomePage } from '../pages/smoke/home.page';

/**
 * Evidence, not a baseline: screenshots of the MVP UI, one folder per project (viewport x colour scheme) under
 * e2e/evidence/<set>/ (set = $HW_EVIDENCE_SET: `before` was captured before the UI fixes of this run, `after` by
 * `npm run evidence:after`). The assertions only make sure the screen finished rendering before the picture is taken.
 */
const OUT = join(__dirname, process.env['HW_EVIDENCE_SET'] ?? 'before');

async function shot(page: Page, project: string, name: string): Promise<void> {
  await page.screenshot({ path: join(OUT, project, `${name}.png`), fullPage: true, animations: 'disabled', caret: 'hide' });
}

test.describe('Evidence screenshots', { tag: ['@e2e', '@critical'] }, () => {
  /**
   * @scenario Home lists the rooms
   * @given the household has three rooms
   * @when the admin opens Heatwise
   * @then the room tiles are shown
   */
  test('Home screen (S-01, FR-123)', async ({ adminPage }, testInfo) => {
    const home = await new HomePage(adminPage).goto();
    await expect(home.roomTiles).toHaveCount(3);
    await shot(adminPage, testInfo.project.name, '01-home');
  });

  /**
   * @scenario Room detail shows the dial
   * @given the Lounge room is following its schedule
   * @when the admin opens it
   * @then the dial and status are shown
   */
  test('Room detail (S-02, IR-21)', async ({ adminPage }, testInfo) => {
    const home = await new HomePage(adminPage).goto();
    const room = await home.openRoom('Lounge');
    await expect(room.dial).toBeVisible();
    await shot(adminPage, testInfo.project.name, '02-room-detail');
  });

  /**
   * @scenario Schedule week overview
   * @given the Lounge room has the default schedule
   * @when the admin opens its schedule
   * @then the seven day strips are shown
   */
  test('Schedule week overview (S-03)', async ({ adminPage }, testInfo) => {
    const schedule = await new RoomNavigation(adminPage).openSchedule('Lounge');
    await expect(schedule.weekOverview).toBeVisible();
    await shot(adminPage, testInfo.project.name, '03-schedule-week');
  });

  /**
   * @scenario Day editor with the block sheet open
   * @given the Lounge schedule is open
   * @when the admin opens Monday and taps the daytime block
   * @then the block sheet is shown over the day editor
   */
  test('Day editor with block sheet (S-03)', async ({ adminPage }, testInfo) => {
    const schedule = await new RoomNavigation(adminPage).openSchedule('Lounge');
    await schedule.openDay('Monday');
    await schedule.openBlock(1);
    await expect(schedule.blockSheet).toBeVisible();
    await shot(adminPage, testInfo.project.name, '04-day-editor-block-sheet');
  });

  /**
   * @scenario Settings
   * @given the admin is signed in
   * @when they open Settings
   * @then the settings sections are shown
   */
  test('Settings (S-05)', async ({ adminPage }, testInfo) => {
    await new RoutePage(adminPage, 'settings', 'Settings').goto();
    await expect(adminPage.getByRole('region', { name: 'Manual changes per room' })).toBeVisible();
    await shot(adminPage, testInfo.project.name, '05-settings');
  });

  /**
   * @scenario Room management
   * @given two thermostats have no area
   * @when the admin opens Manage rooms
   * @then the new-thermostat suggestions and the room list are shown
   */
  test('Room management (S-06, FR-124)', async ({ adminPage }, testInfo) => {
    await new RoutePage(adminPage, 'settings/rooms', 'Manage rooms').goto();
    await expect(adminPage.getByRole('region', { name: /new thermostats? needs? a room/i })).toBeVisible();
    await shot(adminPage, testInfo.project.name, '06-room-management');
  });

  /**
   * @scenario Backup
   * @given the admin is signed in
   * @when they open Backup
   * @then export and restore are shown
   */
  test('Backup (S-07, FR-101)', async ({ adminPage }, testInfo) => {
    await new RoutePage(adminPage, 'settings/backup', 'Backup').goto();
    await expect(adminPage.getByRole('region', { name: 'Export' })).toBeVisible();
    await shot(adminPage, testInfo.project.name, '07-backup');
  });

  /**
   * @scenario Setup empty state
   * @given every room was deleted
   * @when the admin opens Heatwise
   * @then the "no rooms" state is shown instead of the room list
   * @remarks The rooms are soft-deleted and restored in a finally block, so later tests see them again.
   */
  test('Setup empty state (S-08, FR-110, FR-111)', async ({ adminPage, ha }, testInfo) => {
    const { rooms } = await ha.ws.heatwise<{ rooms: { id: string; name: string }[] }>('rooms/list');
    const deleted: string[] = [];
    try {
      for (const room of rooms) {
        await ha.ws.heatwise('rooms/delete', { room_id: room.id });
        deleted.push(room.id);
      }
      const home = await new HomePage(adminPage).goto();
      await expect(home.roomTiles).toHaveCount(0);
      await expect(adminPage.getByRole('main')).toHaveAttribute('aria-busy', 'false');
      await shot(adminPage, testInfo.project.name, '08-setup-empty-state');
    } finally {
      for (const id of deleted) await ha.ws.heatwise('rooms/restore', { room_id: id });
    }
  });
});
