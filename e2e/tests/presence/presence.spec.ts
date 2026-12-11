import { expect, test } from '../../fixtures/presence';
import { PresenceHomeScreen } from '../../pages/presence/presence-home.page';
import { PresenceSettingsPage } from '../../pages/presence/presence-settings.page';
import { AwayDefaultPage, RoomAwayPage } from '../../pages/presence/away-settings.page';
import { APPROACH_ZONE, PERSONS } from '../../lib/sim-data';

const ROOMS = ['Lounge', 'Study', 'Bathroom'];

/**
 * @feature Geofencing from HA person entities (ADR-021, docs/05 § S-01, S-05b..S-05d, docs/09 § Presence and away)
 * Two seed persons (person.e2e_alice, person.e2e_bob) follow device trackers the specs write through REST; the approach
 * zone is zone.near_home. Simulated only: no phone, no hardware. Every journey asserts the server's own answer
 * (`heatwise/state/get`, `settings/get`, `rooms/list`) next to what the UI shows.
 */
test.describe('Presence (geofencing)', { tag: '@e2e' }, () => {
  /**
   * @scenario The admin chooses who counts and the approach zone
   * @given two persons at home, no participants configured
   * @when the admin opens Settings > Presence, ticks both persons, picks the approach zone and saves
   * @then the server stores both person ids and zone.near_home, and zone.home is not offered
   */
  test('Admin picks the participants and the approach zone on the Presence page and saves (FR-330, FR-331, FR-332, FR-333, FR-311)', { tag: '@critical' }, async ({ adminPage, ha, presence }) => {
    const page = new PresenceSettingsPage(adminPage);
    await page.goto();
    await expect(page.participant(PERSONS.alice.name)).toBeVisible();
    await expect(page.participant(PERSONS.alice.name)).not.toBeChecked();
    await expect(page.participant(PERSONS.bob.name)).not.toBeChecked();
    await expect(page.autoMode).toBeChecked();
    await expect(page.statusRow(PERSONS.alice.name)).toHaveCount(0);

    await page.participant(PERSONS.alice.name).check();
    await page.participant(PERSONS.bob.name).check();
    await page.zone.click();
    await expect(adminPage.getByRole('option', { name: /^Near home/ })).toBeVisible();
    await expect(adminPage.getByRole('option', { name: /^Home/ })).toHaveCount(0);
    await adminPage.keyboard.press('Escape');
    await page.chooseZone('Near home');
    await page.save.click();
    await expect(page.shell.toast('Presence settings saved.')).toBeVisible();

    const saved = (await ha.ws.heatwise<{ settings: { presence: { participants: string[]; approach_zone: string | null; auto_mode: boolean } } }>('settings/get')).settings.presence;
    expect([...saved.participants].sort()).toEqual([PERSONS.alice.person, PERSONS.bob.person]);
    expect(saved.approach_zone).toBe(APPROACH_ZONE.entityId);
    expect(saved.auto_mode).toBe(true);

    // The live status lists both participants and the house is Home.
    await expect(page.statusRow(PERSONS.alice.name)).toBeVisible();
    await expect(page.statusRow(PERSONS.bob.name)).toBeVisible();
    await expect(page.houseLine).toContainText('Home');
    expect((await presence.global()).phones.map((p) => p.device_id).sort()).toEqual([PERSONS.alice.person, PERSONS.bob.person]);
  });

  /**
   * @scenario Everyone leaves: the house goes Away by itself
   * @given both persons are participants and at home
   * @when both leave
   * @then Home shows Away selected with 'Everyone’s away' and each room tile shows an "Away" chip and a 16° target (the household default)
   */
  test('Both persons leave: Home shows Away, the everyone-away caption and the away temperature on the tiles (FR-302, FR-310, FR-311, FR-333)', { tag: '@critical' }, async ({ adminPage, presence }) => {
    await presence.configure(['alice', 'bob']);
    const home = new PresenceHomeScreen(adminPage);
    await home.goto();
    await expect(home.mode('Home')).toBeChecked();
    await expect(home.presenceNote('Lounge')).toHaveCount(0);

    await presence.move('alice', 'away');
    await presence.move('bob', 'away');

    await expect(home.mode('Away')).toBeChecked();
    await expect(home.caption).toHaveText('Everyone’s away');
    for (const room of ROOMS) {
      await expect(home.presenceNote(room)).toHaveText('Away');
      await expect(home.readoutTarget(room)).toContainText('16.0°');
    }
    const g = await presence.global();
    expect([g.mode, g.mode_source, g.house_presence, g.reason_text_key]).toEqual(['away', 'presence', 'away', 'everyone_away']);
  });

  /**
   * @scenario Someone enters the approach zone: arrival lift
   * @given the house is Away because both persons left, an approach zone is configured
   * @when one person enters zone.near_home
   * @then the caption and the tiles say someone is on the way home and the rooms follow the schedule again
   */
  test('One person enters the approach zone: arriving caption and rooms back on schedule (FR-313, FR-310, FR-330, FR-333)', { tag: '@critical' }, async ({ adminPage, ha, presence }) => {
    await presence.configure(['alice', 'bob']);
    const home = new PresenceHomeScreen(adminPage);
    await home.goto();
    await presence.move('alice', 'away');
    await presence.move('bob', 'away');
    await expect(home.caption).toHaveText('Everyone’s away');

    await presence.move('alice', 'near');

    await expect(home.caption).toHaveText('Someone is on the way home, following schedule');
    for (const room of ROOMS) await expect(home.presenceNote(room)).toHaveText('Arriving');
    const g = await presence.global();
    expect([g.house_presence, g.reason_text_key]).toEqual(['arriving', 'someone_arriving']);
    // Rooms are back on the schedule (reason "arriving"), not on the away target.
    const state = await ha.ws.heatwise<{ rooms: { name: string; reason: string; effective_target: number | null }[] }>('state/get');
    const mine = state.rooms.filter((r) => ROOMS.includes(r.name));
    expect(mine.map((r) => r.reason)).toEqual(['arriving', 'arriving', 'arriving']);
    for (const r of mine) expect(r.effective_target).not.toBe(16);
  });

  /**
   * @scenario Someone gets home: the house is Home again
   * @given the house is Away because both persons left
   * @when one person arrives at home
   * @then Home shows Home selected, the automatic caption and no away note on the tiles
   */
  test('One person comes home: the house is Home, the away notes disappear (FR-310, FR-311, FR-302)', { tag: '@critical' }, async ({ adminPage, presence }) => {
    await presence.configure(['alice', 'bob']);
    const home = new PresenceHomeScreen(adminPage);
    await home.goto();
    await presence.move('alice', 'away');
    await presence.move('bob', 'away');
    await expect(home.mode('Away')).toBeChecked();

    await presence.move('bob', 'home');

    await expect(home.mode('Home')).toBeChecked();
    await expect(home.caption).toHaveText('Automatic, follows who’s home');
    await expect(home.presenceNote('Lounge')).toHaveCount(0);
    const g = await presence.global();
    expect([g.mode, g.house_presence]).toEqual(['home', 'home']);
  });

  /**
   * @scenario A manual Away is held until the next home/away change
   * @given a participant is at home
   * @when the user picks Away on Home
   * @then Away stays although presence says Home ("Set manually"), also after a reload, until the person leaves and returns
   */
  test('Manual Away holds while presence says home, until the next home/away change (FR-312, FR-301, FR-311)', { tag: '@critical' }, async ({ adminPage, presence }) => {
    await presence.configure(['alice']);
    const home = new PresenceHomeScreen(adminPage);
    await home.goto();

    await home.chooseAway();
    await expect(home.mode('Away')).toBeChecked();
    await expect(home.caption).toHaveText('Set manually');
    let g = await presence.waitFor('manual Away', (s) => s.mode === 'away');
    expect([g.mode_source, g.house_presence]).toEqual(['manual', 'home']);
    await expect(home.presenceNote('Lounge')).toHaveText('Away');

    // Presence still says home: the hold survives a reload.
    await adminPage.reload();
    await home.waitUntilReady();
    await expect(home.mode('Away')).toBeChecked();
    await expect(home.caption).toHaveText('Set manually');

    // The next change (home -> away) hands control back to presence.
    await presence.move('alice', 'away');
    g = await presence.waitFor('presence takes over', (s) => s.mode_source === 'presence');
    expect(g.mode).toBe('away');
    await expect(home.caption).toHaveText('Everyone’s away');

    // And back: away -> home switches the house to Home again.
    await presence.move('alice', 'home');
    await expect(home.mode('Home')).toBeChecked();
    expect((await presence.global()).mode).toBe('home');
  });

  /**
   * @scenario The away temperatures are edited and reflected
   * @given both persons are participants
   * @when the admin sets the household default to 15, Lounge's own away temperature to 14 and turns Follow presence off for Study, then both persons leave
   * @then Bathroom shows Away with a 15° target, Lounge Away with 14° and Study no away note; the server holds the values
   */
  test('Away temperature default, per-room away temperature and the presence toggle are saved and reflected (FR-302, FR-303, FR-241, FR-333)', { tag: '@critical' }, async ({ adminPage, world, presence }) => {
    const defaults = new AwayDefaultPage(adminPage);
    await defaults.goto();
    await expect(defaults.awayDefault).toHaveValue('16');
    await defaults.awayDefault.fill('15');
    await defaults.save.click();
    await expect(defaults.shell.toast('Household defaults saved.')).toBeVisible();
    expect(((await world.settings())['general'] as Record<string, unknown>)['away_temp_default']).toBe(15);

    const lounge = await world.room('Lounge');
    const loungePage = new RoomAwayPage(adminPage, lounge.id, 'Lounge');
    await loungePage.goto();
    await expect(loungePage.followPresence).toBeChecked();
    await loungePage.awayTemp.fill('14');
    await loungePage.save.click();
    await expect(loungePage.shell.toast('Room settings saved.')).toBeVisible();
    expect((await world.room('Lounge')).away_temp).toBe(14);

    const study = await world.room('Study');
    const studyPage = new RoomAwayPage(adminPage, study.id, 'Study');
    await studyPage.goto();
    await expect(studyPage.awayTemp).toHaveValue('');
    await studyPage.followPresence.click();
    await expect(studyPage.followPresence).not.toBeChecked();
    await studyPage.save.click();
    await expect(studyPage.shell.toast('Room settings saved.')).toBeVisible();
    expect((await world.room('Study')).presence_enabled).toBe(false);

    await presence.configure(['alice', 'bob']);
    const home = new PresenceHomeScreen(adminPage);
    await home.goto();
    await presence.move('alice', 'away');
    await presence.move('bob', 'away');
    await expect(home.mode('Away')).toBeChecked();
    await expect(home.presenceNote('Bathroom')).toHaveText('Away');
    await expect(home.readoutTarget('Bathroom')).toContainText('15.0°');
    await expect(home.presenceNote('Lounge')).toHaveText('Away');
    await expect(home.readoutTarget('Lounge')).toContainText('14.0°');
    await expect(home.presenceNote('Study')).toHaveCount(0);
  });
});
