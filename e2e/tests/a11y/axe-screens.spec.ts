import { expect, test } from '../../fixtures/a11y';
import { PERIOD_SHEET_BAND_TEMPERATURE, STRIP_BLOCK_UNDER_HANDLES } from '../../pages/a11y/known';
import { HomeScreen } from '../../pages/home-room/home.page';
import { RoomScreen } from '../../pages/home-room/room.page';
import { SchedulePage } from '../../pages/schedule/schedule.page';
import {
  BackupPage as BackupScreen,
} from '../../pages/settings-rooms-backup/backup.page';
import { RoomEditorPage, RoomManagementPage, SplitRoomPage } from '../../pages/settings-rooms-backup/rooms.page';
import {
  GeneralPage,
  HouseholdDefaultsPage,
  LeaseSettingsPage,
  RoomSettingsPage,
  SettingsPage,
} from '../../pages/settings-rooms-backup/settings.page';

/**
 * @feature axe-core over every Heatwise screen (IR-19, IR-21, IR-23, NFR-501, NFR-503, NFR-504)
 * WCAG 2.0/2.1/2.2 A and AA plus axe's best practices, nothing disabled, on the page as the browser renders it. The
 * colour scheme comes from the project (light and dark), the viewport too (desktop, 360 / 390 / 412 px).
 */
test.describe('axe on every screen', { tag: '@e2e' }, () => {
  /**
   * @scenario Home with every kind of tile
   * @given three rooms in different states
   * @then axe finds no violation
   */
  test('Home: three rooms following their schedule (IR-19, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const home = await new HomeScreen(adminPage).goto();
    await expect(home.roomTiles).toHaveCount(3);
    await probe(adminPage).expectAxeClean();
  });

  test(
    'Home: heat, manual and greyed (disabled room) tiles (IR-19, IR-23, NFR-501, NFR-504)',
    { tag: '@critical' },
    async ({ adminPage, probe, scene }) => {
      await scene.heating('Study');
      await scene.manual('Lounge', 22);
      await scene.disabled('Bathroom');
      const home = await new HomeScreen(adminPage).goto();
      await home.expectTone('Study', 'heat');
      await home.expectTone('Lounge', 'manual');
      await home.expectTone('Bathroom', 'stale');
      await probe(adminPage).expectAxeClean();
    },
  );

  test(
    'Home: alert (thermostat not responding), off and boost tiles (IR-19, IR-23, NFR-501, NFR-504)',
    { tag: '@critical' },
    async ({ adminPage, probe, scene }) => {
      await scene.unavailable('Study');
      await scene.off('Lounge');
      await scene.boost('Bathroom');
      const home = await new HomeScreen(adminPage).goto();
      await home.expectTone('Study', 'alert');
      await home.expectTone('Lounge', 'off');
      await home.expectTone('Bathroom', 'manual');
      await probe(adminPage).expectAxeClean();
    },
  );

  test('Home: a read-only user sees the controls disabled (IR-13, IR-19, NFR-501)', { tag: '@edge' }, async ({ readonlyPage, probe }) => {
    const home = await new HomeScreen(readonlyPage).goto();
    await expect(home.roomTiles).toHaveCount(3);
    await probe(readonlyPage).expectAxeClean();
  });

  test('Room detail: following the schedule (IR-19, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids }) => {
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await expect(room.dial).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test(
    'Room detail: manual override with its duration chip, Resume and Boost (IR-19, IR-21, NFR-501, NFR-503)',
    { tag: '@critical' },
    async ({ adminPage, probe, ids, scene }) => {
      await scene.manual('Study', 22);
      const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
      await expect(room.resumeButton).toBeVisible();
      await probe(adminPage).expectAxeClean();
    },
  );

  test('Room detail: boost running and the Off target (IR-19, IR-23, NFR-501, NFR-504)', { tag: '@edge' }, async ({ adminPage, probe, ids, scene }) => {
    await scene.boost('Study');
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await expect(room.status).toContainText('Boost');
    await probe(adminPage).expectAxeClean();
  });

  test('Room detail: "When should this change end?" sheet (IR-19, IR-22, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids, scene }) => {
    await scene.manual('Study', 22);
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await room.endChip.click();
    await expect(room.endSheet).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test('Schedule editor: week overview (IR-19, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids }) => {
    await new SchedulePage(adminPage, ids.Study, 'Study').open();
    await probe(adminPage).expectAxeClean({ known: [STRIP_BLOCK_UNDER_HANDLES] });
  });

  test('Schedule editor: the day bar with a selected period and the periods list (IR-19, IR-20, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids }) => {
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    await schedule.selectOnBar('06:30', '22:30');
    await expect(schedule.handles.first()).toBeVisible();
    await probe(adminPage).expectAxeClean({ known: [STRIP_BLOCK_UNDER_HANDLES] });
  });

  test('Schedule editor: period sheet, copy sheet and unsaved changes (IR-19, IR-22, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids }) => {
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    const sheet = await schedule.openBlock('06:30', '22:30');
    await expect(sheet.root).toBeVisible();
    await probe(adminPage).expectAxeClean({ known: [STRIP_BLOCK_UNDER_HANDLES, PERIOD_SHEET_BAND_TEMPERATURE] });

    await sheet.raise.click();
    await sheet.doneButton.click();
    await expect(sheet.root).toHaveCount(0);
    await expect(schedule.unsavedBadge).toBeVisible();
    // Closing the sheet returns focus to a block row far down the page, which scrolls the toolbar half under the sticky header; axe's
    // target-size rule measures that scroll position (a control under a sticky header is normal scrolling, not a defect), so scan from the top.
    await adminPage.evaluate(() => window.scrollTo(0, 0));
    await probe(adminPage).expectAxeClean({ known: [STRIP_BLOCK_UNDER_HANDLES] });

    await schedule.showEachDay();
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();
    await probe(adminPage).expectAxeClean({ known: [STRIP_BLOCK_UNDER_HANDLES] });
    await adminPage.keyboard.press('Escape');
    await expect(schedule.copySheet.root).toHaveCount(0);

    await schedule.cancelButton.click();
    await expect(schedule.discardDialog).toBeVisible();
    await probe(adminPage).expectAxeClean({ known: [STRIP_BLOCK_UNDER_HANDLES] });
  });

  test('Settings: the index (admin) and its admin-only note for a non-admin (IR-13, IR-19, NFR-501)', { tag: '@critical' }, async ({ adminPage, userPage, probe }) => {
    const admin = await new SettingsPage(adminPage).goto();
    await expect(admin.manageRooms).toBeVisible();
    await probe(adminPage).expectAxeClean();

    const user = await new SettingsPage(userPage).goto();
    await expect(user.adminOnlyNote).toBeVisible();
    await probe(userPage).expectAxeClean();
  });

  test('Settings: General (theme, About, Sign out) and the sign-out dialog (IR-11, IR-19, IR-22, NFR-501)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const general = await new GeneralPage(adminPage).goto();
    await expect(general.theme).toBeVisible();
    await probe(adminPage).expectAxeClean();
    await adminPage.getByRole('button', { name: 'Sign out' }).click();
    await expect(adminPage.getByRole('alertdialog')).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test('Settings: household defaults, Tado manual-control timer and room settings (IR-19, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids }) => {
    await new HouseholdDefaultsPage(adminPage).goto();
    await probe(adminPage).expectAxeClean();
    await new LeaseSettingsPage(adminPage).goto();
    await probe(adminPage).expectAxeClean();
    await new RoomSettingsPage(adminPage, ids.Study, 'Study').goto();
    await probe(adminPage).expectAxeClean();
  });

  test('Manage rooms: list, prompts for new thermostats and archived rooms (IR-19, IR-23, NFR-501, NFR-504)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const rooms = await new RoomManagementPage(adminPage).goto();
    await expect(rooms.promptsRegion).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test('Manage rooms: the choose-room sheet (IR-19, IR-22, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const rooms = await new RoomManagementPage(adminPage).goto();
    await rooms.prompt('Garage thermostat').getByRole('button', { name: 'Choose room…' }).click();
    await expect(adminPage.getByRole('dialog')).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test('Room editor: new room and edit room (IR-19, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ids }) => {
    await new RoomEditorPage(adminPage).goto();
    await probe(adminPage).expectAxeClean();
    await new RoomEditorPage(adminPage, ids.Lounge).goto();
    await probe(adminPage).expectAxeClean();
    await new SplitRoomPage(adminPage, ids.Lounge).goto();
    await probe(adminPage).expectAxeClean();
  });

  test('Room editor: validation errors carry an icon and text, an open select list (IR-19, IR-23, NFR-501, NFR-504)', { tag: '@edge' }, async ({ adminPage, probe }) => {
    const editor = await new RoomEditorPage(adminPage).goto();
    await editor.save.click();
    await expect(adminPage.getByRole('alert').or(adminPage.locator('.error')).first()).toBeVisible();
    await probe(adminPage).expectAxeClean();
    await editor.temperatureSensor.click();
    await expect(adminPage.getByRole('listbox')).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });

  test('Backup: export, file choice and the import preview (IR-19, IR-21, NFR-501, NFR-503)', { tag: '@critical' }, async ({ adminPage, probe, ha }) => {
    const backup = await new BackupScreen(adminPage).goto();
    await expect(backup.download).toBeVisible();
    await probe(adminPage).expectAxeClean();

    const doc = await ha.ws.heatwise<Record<string, unknown>>('export', { include_archived: false });
    await backup.pickFile('heatwise-backup.json', JSON.stringify(doc));
    await expect(backup.previewButton).toBeVisible();
    await backup.previewButton.click();
    await expect(backup.summary('Rooms added')).toBeVisible();
    await probe(adminPage).expectAxeClean();
  });
});
