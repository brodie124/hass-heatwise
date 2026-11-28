import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { Suggestion } from '../../../core/api/models/config';
import { STRINGS } from '../../../core/strings/strings';
import {
  BannerComponent,
  ButtonComponent,
  CheckboxComponent,
  HwDialogRef,
  SheetHeaderComponent,
  SkeletonComponent,
} from '../../../shared/ui';

export const IMPORT_SHEET_TITLE_ID = 'hw-import-areas-title';

interface AreaRow {
  suggestionId: string;
  areaName: string;
  devices: string;
}

type LoadState = 'loading' | 'ready' | 'failed';

// "Import from areas" (S-06, S-08, 04 Config flow): lists the HA areas that contain thermostats and are not rooms
// yet, each with the device names of its thermostats, all ticked. One click creates the ticked rooms by accepting
// their `new_room` suggestions (04 `suggestions/accept`). Closes with the number of rooms created.
@Component({
  selector: 'hw-import-areas-sheet',
  imports: [
    BannerComponent,
    ButtonComponent,
    CheckboxComponent,
    SheetHeaderComponent,
    SkeletonComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './import-areas-sheet.component.html',
  styleUrl: './import-areas-sheet.component.less',
})
export class ImportAreasSheetComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _ref = inject<HwDialogRef<number, ImportAreasSheetComponent>>(HwDialogRef);

  private readonly _state = signal<LoadState>('loading');
  private readonly _rows = signal<AreaRow[]>([]);
  private readonly _unticked = signal<ReadonlySet<string>>(new Set<string>());
  private readonly _busy = signal(false);
  private readonly _failed = signal<readonly string[]>([]);
  private readonly _createdCount = signal(0);

  protected readonly s = inject(STRINGS).rooms;
  protected readonly common = inject(STRINGS).common;
  protected readonly created = this._createdCount.asReadonly();
  protected readonly titleId = IMPORT_SHEET_TITLE_ID;
  protected readonly state = this._state.asReadonly();
  protected readonly rows = this._rows.asReadonly();
  protected readonly busy = this._busy.asReadonly();
  protected readonly failed = this._failed.asReadonly();
  protected readonly selectedCount = computed(
    () => this._rows().filter(row => !this._unticked().has(row.suggestionId)).length,
  );

  constructor() {
    void this.loadAsync();
  }

  protected isTicked(row: AreaRow): boolean {
    return !this._unticked().has(row.suggestionId);
  }

  protected tick(row: AreaRow, ticked: boolean): void {
    const next = new Set(this._unticked());
    if (ticked)
      next.delete(row.suggestionId);
    else
      next.add(row.suggestionId);

    this._unticked.set(next);
  }

  protected label(row: AreaRow): string {
    return this.s.importRow(row.areaName, row.devices);
  }

  protected async createAsync(): Promise<void> {
    const chosen = this._rows().filter(row => !this._unticked().has(row.suggestionId));
    if (chosen.length === 0 || this._busy())
      return;

    this._busy.set(true);
    const failed: string[] = [];
    const remaining: AreaRow[] = [];
    for (const row of chosen) {
      const result = await this._api.acceptSuggestionAsync({ suggestion_id: row.suggestionId });
      if (result.ok)
        this._createdCount.update(count => count + 1);
      else {
        failed.push(row.areaName);
        remaining.push(row);
      }
    }

    this._busy.set(false);
    if (failed.length === 0) {
      this._ref.close(this._createdCount());
      return;
    }

    // Rooms that were created stay created; the failed areas stay listed (ticked) so the admin can retry.
    this._rows.set(remaining);
    this._unticked.set(new Set<string>());
    this._failed.set(failed);
  }

  protected retryLoad(): void {
    this._state.set('loading');
    void this.loadAsync();
  }

  protected finish(): void {
    this._ref.close(this._createdCount());
  }

  private async loadAsync(): Promise<void> {
    const [
      rescan,
      candidates,
    ] = await Promise.all([
      this._api.rescanSuggestionsAsync(true),
      this._api.getEntityCandidatesAsync(),
    ]);
    if (!rescan.ok || !candidates.ok) {
      this._state.set('failed');
      return;
    }

    const climates = candidates.value.climates;
    this._rows.set(
      rescan.value.pending
        .filter((suggestion: Suggestion) => suggestion.kind === 'new_room' && suggestion.area_id !== null)
        .map(suggestion => ({
          suggestionId: suggestion.id,
          areaName: suggestion.area_name ?? suggestion.area_id ?? '',
          devices: climates
            .filter(climate => climate.area_id === suggestion.area_id && climate.assigned_room_id === null)
            .map(climate => climate.device_name ?? climate.name)
            .join(', '),
        })),
    );
    this._state.set('ready');
  }
}
