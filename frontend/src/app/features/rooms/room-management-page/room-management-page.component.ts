import { CdkDrag, CdkDragDrop, CdkDragHandle, CdkDropList } from '@angular/cdk/drag-drop';
import { ChangeDetectionStrategy, Component, computed, effect, inject, signal, untracked } from '@angular/core';
import { Router } from '@angular/router';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { Room, Suggestion } from '../../../core/api/models/config';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { SettingsCacheService } from '../../../core/state/settings-cache.service';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  BannerComponent,
  BottomSheetService,
  ButtonComponent,
  EmptyStateComponent,
  IconButtonComponent,
  IconComponent,
  ListRowComponent,
  PageHeaderComponent,
  SkeletonComponent,
  ToastService,
} from '../../../shared/ui';
import {
  CHOOSE_ROOM_TITLE_ID,
  ChooseRoomSheetComponent,
  ChooseRoomSheetData,
} from '../choose-room-sheet/choose-room-sheet.component';
import { ImportAreasService } from '../import-areas/import-areas.service';
import { RoomEditorSeedService } from '../model/room-editor-seed.service';
import { activeRooms, archiveExpiry, archivedRooms, formatDate, moveId, sameOrder } from '../model/room-helpers';
import { SuggestionCardComponent } from '../suggestion-card/suggestion-card.component';

type LoadState = 'loading' | 'ready' | 'failed';

// S-06 Room management (05 § S-06, FR-101..FR-110, IR-13, IR-22): new-thermostat prompts, the reorderable list of
// active rooms (CDK drag-drop plus Move up / Move down for keyboard and screen-reader users), archived rooms with
// Restore, and the entry points to the editor, the split page and "Import from areas". Admin only (NAV-03); every
// command is disabled while the UI is not live (IR-08).
@Component({
  selector: 'hw-room-management-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    CdkDrag,
    CdkDragHandle,
    CdkDropList,
    EmptyStateComponent,
    IconButtonComponent,
    IconComponent,
    ListRowComponent,
    PageHeaderComponent,
    SkeletonComponent,
    SuggestionCardComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './room-management-page.component.html',
  styleUrl: './room-management-page.component.less',
})
export class RoomManagementPageComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _toast = inject(ToastService);
  private readonly _cache = inject(SettingsCacheService);
  private readonly _sheets = inject(BottomSheetService);
  private readonly _router = inject(Router);
  private readonly _seed = inject(RoomEditorSeedService);
  private readonly _imports = inject(ImportAreasService);

  // Seeded from the settings cache so a second visit renders at once; the load revalidates quietly. The cached
  // retention days come with the cached settings; suggestions are not cached and arrive with the revalidation.
  private readonly _loadState = signal<LoadState>(this._cache.roomsWithArchived() === null ? 'loading' : 'ready');
  private readonly _rooms = signal<readonly Room[]>(this._cache.roomsWithArchived() ?? []);
  private readonly _suggestions = signal<readonly Suggestion[]>([]);
  private readonly _retentionDays = signal<number | null>(
    this._cache.settings()?.general.archive_retention_days ?? null,
  );
  // The new order while a reorder command is in flight (shown at once, rolled back when it fails).
  private readonly _pendingOrder = signal<readonly string[] | null>(null);
  private readonly _busyId = signal<string | null>(null);
  private readonly _announcement = signal('');
  private _loaded = this._cache.roomsWithArchived() !== null;
  private _lastConfigSeq = 0;
  private _lastPending = -1;
  private _lastSuggestionsSeq = 0;

  protected readonly s = inject(STRINGS).rooms;
  protected readonly common = inject(STRINGS).common;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly paths = APP_PATHS;

  protected readonly loadState = this._loadState.asReadonly();
  protected readonly suggestions = this._suggestions.asReadonly();
  protected readonly busyId = this._busyId.asReadonly();
  protected readonly announcement = this._announcement.asReadonly();
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  // IR-08 / DF-03: nothing is sent unless the UI is live and the user is an admin.
  protected readonly canAct = computed(() => this.isAdmin() && this._ui.controlsLive());
  protected readonly reordering = computed(() => this._pendingOrder() !== null);
  protected readonly active = computed<Room[]>(() => {
    const rooms = activeRooms(this._rooms());
    const order = this._pendingOrder();
    if (order === null)
      return rooms;

    return [
      ...rooms,
    ].sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id));
  });
  protected readonly archived = computed(() => archivedRooms(this._rooms()));

  constructor() {
    // A read needs a connection (05 UI states): load once the UI is live, again after a config or suggestions change.
    effect(() => {
      const live = this._ui.controlsLive();
      const seq = this._store.configChange()?.seq ?? 0;
      const pending = this._store.pendingSuggestions();
      const suggestionsSeq = this._store.suggestionsChange();
      untracked(() => {
        if (!live)
          return;

        const changed =
          seq !== this._lastConfigSeq || pending !== this._lastPending || suggestionsSeq !== this._lastSuggestionsSeq;
        this._lastConfigSeq = seq;
        this._lastPending = pending;
        this._lastSuggestionsSeq = suggestionsSeq;
        if (!this._loaded || changed)
          void this.loadAsync();
      });
    });
  }

  protected retry(): void {
    void this.loadAsync();
  }

  // --- Row helpers ---------------------------------------------------------------------------------------------

  protected rowText(room: Room): string {
    return room.name;
  }

  protected rowSecondary(room: Room): string {
    const parts: string[] = [
      this.s.zoneCount(room.zones.length),
    ];
    if (!room.enabled)
      parts.push(this.s.disabledRoom);

    if (this.hasUnavailableZone(room))
      parts.push(this.s.zoneUnavailable);

    return parts.join(' · ');
  }

  // The warning icon (never colour alone: icon plus the text in the row's secondary line, IR-23).
  protected hasUnavailableZone(room: Room): boolean {
    return this._store.roomById(room.id)?.zones.some(zone => !zone.available) ?? false;
  }

  protected archivedSecondary(room: Room): string {
    const timeZone = this._store.timeZone();
    const deleted = room.deleted_at ?? '';
    const days = this._retentionDays();
    const deletedText = formatDate(deleted, timeZone);
    return days === null
      ? this.s.archivedDates(deletedText, '–')
      : this.s.archivedDates(deletedText, formatDate(archiveExpiry(deleted, days), timeZone));
  }

  protected targetRoomName(suggestion: Suggestion): string | null {
    if (suggestion.kind !== 'add_to_room' || suggestion.target_room_id === null)
      return null;

    return this.active().find(room => room.id === suggestion.target_room_id)?.name ?? null;
  }

  // --- Reorder (FR-103: drag handle and keyboard alternative, IR-22) -----------------------------------------

  protected onDrop(event: CdkDragDrop<Room[]>): void {
    void this.moveAsync(event.previousIndex, event.currentIndex);
  }

  protected moveUp(index: number): void {
    void this.moveAsync(index, index - 1);
  }

  protected moveDown(index: number): void {
    void this.moveAsync(index, index + 1);
  }

  protected async moveAsync(from: number, to: number): Promise<void> {
    if (!this.canAct() || this.reordering())
      return;

    const before = this.active().map(room => room.id);
    const after = moveId(before, from, to);
    if (sameOrder(before, after))
      return;

    this._pendingOrder.set(after);
    const moved = this.active().find(room => room.id === before[from]);
    const result = await this._api.reorderRoomsAsync(after);
    if (result.ok) {
      const updated = new Map(result.value.rooms.map(room => [
        room.id,
        room,
      ] as const));
      this._rooms.update(rooms => rooms.map(room => updated.get(room.id) ?? room));
      this.cacheRooms(this._rooms());
      this._pendingOrder.set(null);
      if (moved !== undefined)
        this._announcement.set(this.s.moved(moved.name, after.indexOf(moved.id) + 1, after.length));
      return;
    }

    // Rolled back to the server's order (no automatic retry).
    this._pendingOrder.set(null);
    this._toast.show({ message: this.s.reorderFailed, tone: 'alert' });
  }

  // --- Restore -------------------------------------------------------------------------------------------------

  protected async restoreAsync(room: Room): Promise<void> {
    if (!this.canAct() || this._busyId() !== null)
      return;

    this._busyId.set(room.id);
    const result = await this._api.restoreRoomAsync(room.id);
    this._busyId.set(null);
    if (result.ok) {
      const dropped = result.value.dropped_zones;
      this._toast.show({
        message:
          dropped.length > 0 ? this.s.restoredDropped(room.name, dropped.join(', ')) : this.s.restored(room.name),
        tone: 'neutral',
      });
      await this.loadAsync();
      return;
    }

    this._toast.show({
      message:
        result.error.code === 'name_conflict' ? this.s.restoreNameConflict(room.name) : this.s.restoreFailed(room.name),
      tone: 'alert',
    });
  }

  // --- Prompts (new-thermostat suggestions) --------------------------------------------------------------------

  protected async addToTargetAsync(suggestion: Suggestion): Promise<void> {
    if (suggestion.target_room_id !== null)
      await this.acceptIntoRoomAsync(suggestion, suggestion.target_room_id);
  }

  protected async chooseRoomAsync(suggestion: Suggestion): Promise<void> {
    if (!this.canAct())
      return;

    const data: ChooseRoomSheetData = { rooms: this.active(), roomId: suggestion.target_room_id };
    const ref = this._sheets.open<ChooseRoomSheetComponent, string, ChooseRoomSheetData>(ChooseRoomSheetComponent, {
      data,
      ariaLabelledBy: CHOOSE_ROOM_TITLE_ID,
    });
    const roomId = await this._sheets.closedAsync(ref);
    if (roomId !== undefined)
      await this.acceptIntoRoomAsync(suggestion, roomId);
  }

  // A prompt that creates a room continues in the editor, pre-filled (name = area or device name, the thermostat as
  // its zone). With no area (area_id null) the name is the device name (04 § Evaluation step 4).
  protected createRoomAsync(suggestion: Suggestion): void {
    if (!this.canAct())
      return;

    this._seed.set({
      suggestionId: suggestion.id,
      name:
        suggestion.area_id === null
          ? (suggestion.device_name ?? suggestion.entity_name ?? suggestion.entity_id)
          : (suggestion.area_name ?? suggestion.device_name ?? ''),
      areaId: suggestion.area_id,
      entityId: suggestion.entity_id,
    });
    void this._router.navigateByUrl(APP_PATHS.newRoom);
  }

  protected async ignoreAsync(suggestion: Suggestion): Promise<void> {
    if (!this.canAct() || this._busyId() !== null)
      return;

    this._busyId.set(suggestion.id);
    const result = await this._api.dismissSuggestionAsync(suggestion.id);
    this._busyId.set(null);
    if (result.ok) {
      this._suggestions.update(list => list.filter(item => item.id !== suggestion.id));
      this._toast.show({ message: this.s.suggestionIgnored, tone: 'neutral' });
      return;
    }

    await this.handleSuggestionErrorAsync(result.error.code);
  }

  protected async importFromAreasAsync(): Promise<void> {
    if (!this.canAct())
      return;

    const created = await this._imports.openAsync();
    if (created > 0) {
      this._toast.show({ message: this.s.importDone(created), tone: 'neutral' });
      await this.loadAsync();
    }
  }

  protected addRoom(): void {
    if (this.canAct())
      void this._router.navigateByUrl(APP_PATHS.newRoom);
  }

  private async acceptIntoRoomAsync(suggestion: Suggestion, roomId: string): Promise<void> {
    if (!this.canAct() || this._busyId() !== null)
      return;

    this._busyId.set(suggestion.id);
    const result = await this._api.acceptSuggestionAsync({ suggestion_id: suggestion.id, room_id: roomId });
    this._busyId.set(null);
    if (result.ok) {
      this._toast.show({ message: this.s.addedToRoom(result.value.room.name), tone: 'neutral' });
      await this.loadAsync();
      return;
    }

    await this.handleSuggestionErrorAsync(result.error.code);
  }

  private async handleSuggestionErrorAsync(code: string): Promise<void> {
    if (code === 'suggestion_not_found') {
      this._toast.show({ message: this.s.suggestionGone, tone: 'alert' });
      await this.loadAsync();
      return;
    }

    this._toast.show({
      message: code === 'unauthorized' ? this.errors.unauthorized : this.s.suggestionFailed,
      tone: 'alert',
    });
  }

  // Keeps both cached room lists in step with what this page now shows.
  private cacheRooms(rooms: readonly Room[]): void {
    this._cache.setRooms(rooms, true);
    this._cache.setRooms(activeRooms(rooms), false);
  }

  private async loadAsync(): Promise<void> {
    if (!this._loaded)
      this._loadState.set('loading');

    const [
      rooms,
      suggestions,
      settings,
    ] = await Promise.all([
      this._api.listRoomsAsync(true),
      this._api.listSuggestionsAsync(),
      this._api.getSettingsAsync(),
    ]);
    if (!rooms.ok || !suggestions.ok) {
      // A failed refresh keeps what is shown; only the first load shows the failure state.
      if (!this._loaded)
        this._loadState.set('failed');

      return;
    }

    this._rooms.set(rooms.value.rooms);
    this.cacheRooms(rooms.value.rooms);
    this._suggestions.set(suggestions.value.pending);
    if (settings.ok) {
      this._cache.setSettings(settings.value.settings);
      this._retentionDays.set(settings.value.settings.general.archive_retention_days);
    }

    this._loaded = true;
    this._loadState.set('ready');
  }
}
