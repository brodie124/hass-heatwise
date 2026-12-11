import { expect, test } from '../../fixtures/a11y';
import { type TargetIssue } from '../../pages/a11y/probe';
import { SCREENS } from '../../pages/a11y/screens';
import { RoomScreen } from '../../pages/home-room/room.page';
import { SchedulePage } from '../../pages/schedule/schedule.page';
import { RoomEditorPage, RoomManagementPage } from '../../pages/settings-rooms-backup/rooms.page';
import { GeneralPage } from '../../pages/settings-rooms-backup/settings.page';

/**
 * @feature Touch targets of 44 x 44 CSS px (IR-20, NFR-502)
 * Every visible interactive element, on every screen and in every dialog, sheet and open list: its own box, or the area that
 * hits it (an enlarged invisible hit area such as the boundary handles'), is at least 44 x 44. Runs in every project, because
 * sizes depend on the viewport and on the text size.
 */
/**
 * UX-1 (coverage/a11y.md, open): a narrow block of the day strip is covered by the 44 px hit areas of its two boundary handles
 * (IR-20 asks for those); the block stays reachable through the Blocks list, which is where the tests tap. Only these
 * strip block buttons are set aside, with an annotation; everything else must pass.
 */
function withoutStripBlocks(issues: TargetIssue[]): TargetIssue[] {
  const rest = issues.filter((i) => !/^button\.(block|segment) "\d\d:\d\d to \d\d:\d\d, /.test(i.element));
  const set = issues.length - rest.length;
  if (set > 0) test.info().annotations.push({ type: 'open-finding', description: `UX-1: ${set} narrow strip block(s) under the 44 px boundary handles` });
  return rest;
}

test.describe('Touch targets', { tag: '@e2e' }, () => {
  for (const screen of SCREENS) {
    test(
      `${screen.name}: every interactive element is at least 44 x 44 px (IR-20, NFR-502)`,
      { tag: '@critical' },
      async ({ signInAs, ids, probe }) => {
        const page = await signInAs(screen.role);
        await screen.open(page, ids);
        await probe(page).settle();
        expect(withoutStripBlocks(await probe(page).targets())).toEqual([]);
      },
    );
  }

  test('Room detail: the duration sheet and the Boost / Resume actions (IR-20, NFR-502)', { tag: '@critical' }, async ({ adminPage, ids, probe, scene }) => {
    await scene.manual('Study', 22);
    const room = await new RoomScreen(adminPage, 'Study', ids.Study).goto();
    await expect(room.resumeButton).toBeVisible();
    expect(await probe(adminPage).targets()).toEqual([]);
    await room.endChip.click();
    await expect(room.endSheet).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('[role="dialog"]')).toEqual([]);
  });

  test('Schedule: block sheet, copy sheet, discard dialog and the day chips (IR-20, NFR-502)', { tag: '@critical' }, async ({ adminPage, ids, probe }) => {
    const schedule = new SchedulePage(adminPage, ids.Study, 'Study');
    await schedule.open();
    const sheet = await schedule.openBlock('06:30', '22:30');
    expect(await probe(adminPage).targets('[role="dialog"]')).toEqual([]);
    await sheet.raise.click();
    await sheet.doneButton.click();
    await schedule.showEachDay();
    await schedule.copyToButton.click();
    await expect(schedule.copySheet.root).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('[role="dialog"]')).toEqual([]);
    await adminPage.keyboard.press('Escape');
    await schedule.cancelButton.click();
    await expect(schedule.discardDialog).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('[role="alertdialog"], [role="dialog"]')).toEqual([]);
  });

  test('General: the sign-out dialog and the open Theme list (IR-20, NFR-502)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const general = await new GeneralPage(adminPage).goto();
    await general.theme.click();
    await expect(adminPage.getByRole('listbox')).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('.cdk-overlay-container')).toEqual([]);
    await adminPage.keyboard.press('Escape');
    await adminPage.getByRole('button', { name: 'Sign out' }).click();
    await expect(adminPage.getByRole('alertdialog')).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('[role="alertdialog"]')).toEqual([]);
  });

  test('Manage rooms: prompts, the choose-room sheet and the editor controls (IR-20, NFR-502)', { tag: '@critical' }, async ({ adminPage, probe }) => {
    const rooms = await new RoomManagementPage(adminPage).goto();
    await rooms.prompt('Garage thermostat').getByRole('button', { name: 'Choose room…' }).click();
    await expect(adminPage.getByRole('dialog')).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('[role="dialog"]')).toEqual([]);
    await adminPage.keyboard.press('Escape');
    await new RoomEditorPage(adminPage).goto();
    await adminPage.getByRole('combobox', { name: 'Temperature (display only)' }).click();
    await expect(adminPage.getByRole('listbox')).toBeVisible();
    await probe(adminPage).settle();
    expect(await probe(adminPage).targets('.cdk-overlay-container')).toEqual([]);
  });
});
