/**
 * The Heatwise screens an accessibility journey walks through: one entry per route (docs/05 § URL routes), opened by URL
 * and awaited through the page objects of the screen's own group. Owns no assertions.
 */
import { expect, type Page } from '@playwright/test';
import type { Role } from '../../lib/instance';
import { HomeScreen } from '../home-room/home.page';
import { RoomScreen } from '../home-room/room.page';
import { PresenceSettingsPage } from '../presence/presence-settings.page';
import { SchedulePage } from '../schedule/schedule.page';
import { BackupPage } from '../settings-rooms-backup/backup.page';
import { RoomEditorPage, RoomManagementPage, SplitRoomPage } from '../settings-rooms-backup/rooms.page';
import {
  GeneralPage,
  HouseholdDefaultsPage,
  LeaseSettingsPage,
  RoomSettingsPage,
  SettingsPage,
} from '../settings-rooms-backup/settings.page';

export interface RoomIds {
  Lounge: string;
  Study: string;
  Bathroom: string;
}

export interface ScreenCase {
  /** Short name used in test titles. */
  name: string;
  role: Role;
  open: (page: Page, ids: RoomIds) => Promise<void>;
}

export const SCREENS: readonly ScreenCase[] = [
  {
    name: 'Home',
    role: 'admin',
    open: async (page) => {
      const home = await new HomeScreen(page).goto();
      await expect(home.roomTiles).toHaveCount(3);
    },
  },
  {
    name: 'Room detail',
    role: 'admin',
    open: async (page, ids) => {
      await new RoomScreen(page, 'Study', ids.Study).goto();
    },
  },
  {
    name: 'Schedule',
    role: 'admin',
    open: async (page, ids) => {
      const schedule = new SchedulePage(page, ids.Study, 'Study');
      await schedule.open();
      await expect(schedule.weekOverview).toBeVisible();
    },
  },
  {
    name: 'Schedule period selected',
    role: 'admin',
    open: async (page, ids) => {
      const schedule = new SchedulePage(page, ids.Study, 'Study');
      await schedule.open();
      await schedule.blocks.first().click();
      await expect(schedule.handles).toHaveCount(2);
    },
  },
  {
    name: 'Settings',
    role: 'admin',
    open: async (page) => {
      await new SettingsPage(page).goto();
    },
  },
  {
    name: 'Settings (non-admin)',
    role: 'user',
    open: async (page) => {
      await new SettingsPage(page).goto();
    },
  },
  {
    name: 'General',
    role: 'admin',
    open: async (page) => {
      await new GeneralPage(page).goto();
    },
  },
  {
    name: 'Household defaults',
    role: 'admin',
    open: async (page) => {
      await new HouseholdDefaultsPage(page).goto();
    },
  },
  {
    name: 'Presence',
    role: 'admin',
    open: async (page) => {
      await new PresenceSettingsPage(page).goto();
    },
  },
  {
    name: 'Tado manual-control timer',
    role: 'admin',
    open: async (page) => {
      await new LeaseSettingsPage(page).goto();
    },
  },
  {
    name: 'Room settings',
    role: 'admin',
    open: async (page, ids) => {
      await new RoomSettingsPage(page, ids.Study, 'Study').goto();
    },
  },
  {
    name: 'Manage rooms',
    role: 'admin',
    open: async (page) => {
      const rooms = await new RoomManagementPage(page).goto();
      // The heading renders before the room list and the prompts are loaded; a Tab walk or an axe scan that starts earlier sees the
      // page replaced under it (the walk then reports every control as unreached).
      await expect(rooms.activeRooms).toHaveCount(3);
      await expect(rooms.promptsRegion).toBeVisible();
    },
  },
  {
    name: 'New room',
    role: 'admin',
    open: async (page) => {
      await new RoomEditorPage(page).goto();
    },
  },
  {
    name: 'Edit room',
    role: 'admin',
    open: async (page, ids) => {
      await new RoomEditorPage(page, ids.Lounge).goto();
    },
  },
  {
    name: 'Split room',
    role: 'admin',
    open: async (page, ids) => {
      await new SplitRoomPage(page, ids.Lounge).goto();
    },
  },
  {
    name: 'Backup',
    role: 'admin',
    open: async (page) => {
      await new BackupPage(page).goto();
    },
  },
];
