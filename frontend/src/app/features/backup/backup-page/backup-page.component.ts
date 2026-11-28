import { DOCUMENT } from '@angular/common';
import { ChangeDetectionStrategy, Component, computed, inject, signal } from '@angular/core';
import { ApiError, isUnauthorized } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { ImportDryRunResult } from '../../../core/api/models/commands';
import { ImportMode, ImportSummary } from '../../../core/api/models/config';
import { APP_PATHS } from '../../../core/navigation/app-paths';
import { HeatwiseStore } from '../../../core/state/heatwise-store';
import { STRINGS } from '../../../core/strings/strings';
import { UiStateService } from '../../../core/ui-state/ui-state.service';
import {
  BannerComponent,
  ButtonComponent,
  DialogService,
  FileButtonComponent,
  PageHeaderComponent,
  SelectComponent,
  SelectOption,
  ToastService,
  ToggleComponent,
} from '../../../shared/ui';
import {
  MAX_IMPORT_BYTES,
  SummaryLine,
  downloadJson,
  exportDate,
  importViolationLines,
  isPlainObject,
  readFileText,
  summaryLines,
} from '../model/backup-model';

// The "skip this device" choice of a re-mapping row; real choices are entity ids.
const SKIP = '__skip__';

interface ImportProblem {
  title: string;
  hint: string | null;
  lines: string[];
}

interface RemapRow {
  entityId: string;
  label: string;
  options: SelectOption[];
}

// S-09 Export and import (05 § S-09, FR-801..FR-804, FR-536, FR-517, IR-11, IM-1..IM-10 of 10). Export downloads
// `heatwise-export-YYYY-MM-DD.json` straight from memory; nothing is cached or stored. Import is a three-step flow:
// pick a file, preview the integration's dry run (summary, warnings, entity re-mapping), then confirm. Replace mode
// asks for a destructive confirmation (IR-11). All file contents are shown as plain text (IM-7).
@Component({
  selector: 'hw-backup-page',
  imports: [
    BannerComponent,
    ButtonComponent,
    FileButtonComponent,
    PageHeaderComponent,
    SelectComponent,
    ToggleComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './backup-page.component.html',
  styleUrl: './backup-page.component.less',
})
export class BackupPageComponent {
  private readonly _api = inject(HeatwiseApiService);
  private readonly _store = inject(HeatwiseStore);
  private readonly _ui = inject(UiStateService);
  private readonly _toast = inject(ToastService);
  private readonly _dialogs = inject(DialogService);
  private readonly _document = inject(DOCUMENT);

  private readonly _includeArchived = signal(false);
  private readonly _exporting = signal(false);
  private readonly _ready = signal(false);
  private readonly _file = signal<{ name: string; size: number } | null>(null);
  private readonly _mode = signal<ImportMode>('replace');
  private readonly _previewing = signal(false);
  private readonly _importing = signal(false);
  private readonly _preview = signal<ImportDryRunResult | null>(null);
  private readonly _choices = signal<Record<string, string | undefined>>({});
  private readonly _problem = signal<ImportProblem | null>(null);
  private readonly _result = signal<ImportSummary | null>(null);
  // The parsed file is held in memory only, until the import finishes or is abandoned.
  private _importDocument: unknown = null;

  protected readonly s = inject(STRINGS).backup;
  protected readonly errors = inject(STRINGS).errors;
  protected readonly backUrl = APP_PATHS.settings;

  protected readonly modeOptions: SelectOption[] = [
    { value: 'replace', label: this.s.modeReplace },
    { value: 'merge', label: this.s.modeMerge },
  ];

  protected readonly includeArchived = this._includeArchived.asReadonly();
  protected readonly exporting = this._exporting.asReadonly();
  protected readonly ready = this._ready.asReadonly();
  protected readonly file = this._file.asReadonly();
  protected readonly mode = this._mode.asReadonly();
  protected readonly previewing = this._previewing.asReadonly();
  protected readonly importing = this._importing.asReadonly();
  protected readonly preview = this._preview.asReadonly();
  protected readonly problem = this._problem.asReadonly();
  protected readonly result = this._result.asReadonly();

  protected readonly live = computed(() => this._ui.controlsLive());
  protected readonly isAdmin = computed(() => this._store.isAdmin());
  protected readonly canAct = computed(() => this.live() && this.isAdmin());
  protected readonly modeHint = computed(() =>
    this._mode() === 'replace' ? this.s.modeReplaceHint : this.s.modeMergeHint,
  );
  protected readonly fileLabel = computed(() => {
    const file = this._file();
    return file === null ? null : this.s.importFileLabel(file.name, (file.size / 1024).toFixed(1));
  });
  protected readonly previewLines = computed<SummaryLine[]>(() => {
    const preview = this._preview();
    return preview === null ? [] : summaryLines(preview.summary, this.s);
  });
  protected readonly resultLines = computed<SummaryLine[]>(() => {
    const result = this._result();
    return result === null ? [] : summaryLines(result, this.s);
  });
  protected readonly warnings = computed(() => this._preview()?.warnings ?? []);
  protected readonly remapRows = computed<RemapRow[]>(() =>
    (this._preview()?.remap_required ?? []).map(row => ({
      entityId: row.entity_id,
      label: `${this.s.remapRole(row.role)}: ${row.entity_id}`,
      options: [
        ...row.candidates.map(candidate => ({ value: candidate, label: candidate })),
        { value: SKIP, label: this.s.remapSkip },
      ],
    })),
  );
  protected readonly pendingRemaps = computed(
    () => this.remapRows().filter(row => this._choices()[row.entityId] === undefined).length,
  );
  protected readonly canConfirm = computed(
    () => this.canAct() && this._preview() !== null && this.pendingRemaps() === 0 && !this._importing(),
  );
  protected readonly confirmLabel = computed(() =>
    this._mode() === 'replace' ? this.s.confirmReplaceButton : this.s.confirmMergeButton,
  );

  // --- Export ----------------------------------------------------------------------------------------------------

  protected setIncludeArchived(value: boolean): void {
    this._includeArchived.set(value);
  }

  protected async exportAsync(): Promise<void> {
    if (!this.canAct() || this._exporting())
      return;

    this._exporting.set(true);
    const result = await this._api.exportAsync(this._includeArchived());
    this._exporting.set(false);

    if (!result.ok) {
      this._toast.show({ message: this.exportErrorMessage(result.error), tone: 'alert' });
      return;
    }

    const fileName = this.s.exportFileName(exportDate(new Date(), this._store.timeZone()));
    downloadJson(this._document, fileName, result.value);
    this._toast.show({ message: this.s.exportDone(fileName), tone: 'neutral' });
  }

  // --- Import: pick a file ---------------------------------------------------------------------------------------

  protected async fileChosenAsync(file: File | null): Promise<void> {
    if (file === null)
      return;

    this.clearImport();
    this._file.set({ name: file.name, size: file.size });
    if (file.size > MAX_IMPORT_BYTES) {
      this.fail(this.s.importTooLarge);
      return;
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(await readFileText(file));
    } catch (error) {
      this.fail(error instanceof SyntaxError ? this.s.importNotJson : this.s.importReadFailed);
      return;
    }

    if (!isPlainObject(parsed)) {
      this.fail(this.s.importNotObject);
      return;
    }

    this._importDocument = parsed;
    this._ready.set(true);
  }

  protected setMode(value: unknown): void {
    if (value !== 'replace' && value !== 'merge')
      return;

    if (value === this._mode())
      return;

    // The preview belongs to the mode it was made for.
    this._mode.set(value);
    this._preview.set(null);
    this._choices.set({});
    this._problem.set(null);
  }

  // --- Import: dry-run preview -----------------------------------------------------------------------------------

  protected async previewAsync(): Promise<void> {
    if (!this.canAct() || this._importDocument === null || this._previewing())
      return;

    this._previewing.set(true);
    this._problem.set(null);
    const result = await this._api.importDryRunAsync({ document: this._importDocument, mode: this._mode() });
    this._previewing.set(false);

    if (!result.ok) {
      this._preview.set(null);
      this._problem.set(this.describeProblem(result.error));
      return;
    }

    this._preview.set(result.value);
    // A device without any candidate can only be skipped, so that choice is made for the user.
    const choices: Record<string, string | undefined> = {};
    for (const row of result.value.remap_required) {
      if (row.candidates.length === 0)
        choices[row.entity_id] = SKIP;
    }

    this._choices.set(choices);
  }

  protected choice(entityId: string): string | null {
    return this._choices()[entityId] ?? null;
  }

  protected choose(entityId: string, value: unknown): void {
    if (typeof value === 'string')
      this._choices.update(choices => ({ ...choices, [entityId]: value }));
  }

  // --- Import: confirmed run -------------------------------------------------------------------------------------

  protected async confirmAsync(): Promise<void> {
    if (!this.canConfirm() || this._importDocument === null)
      return;

    // IR-11 / FR-517: replace mode names the object and the consequence; the destructive button is never the
    // default focus (DialogService guarantees that).
    if (this._mode() === 'replace') {
      const confirmed = await this._dialogs.confirmAsync({
        title: this.s.confirmReplaceTitle,
        message: this.s.confirmReplaceMessage,
        confirmLabel: this.s.confirmReplaceButton,
        destructive: true,
      });
      if (!confirmed)
        return;
    }

    this._importing.set(true);
    this._problem.set(null);
    const entityMap = this.entityMap();
    const result = await this._api.importAsync({
      document: this._importDocument,
      mode: this._mode(),
      ...(entityMap === undefined ? {} : { entity_map: entityMap }),
    });
    this._importing.set(false);

    if (!result.ok) {
      this._problem.set(this.describeProblem(result.error));
      return;
    }

    this._result.set(result.value.summary);
    this._preview.set(null);
    this._importDocument = null;
    this._ready.set(false);
    this._file.set(null);
  }

  protected cancelImport(): void {
    this.clearImport();
  }

  protected finish(): void {
    this.clearImport();
  }

  // --- helpers ---------------------------------------------------------------------------------------------------

  // `{old_entity_id: new_entity_id | null}`: null skips the device (10 IM-5).
  private entityMap(): Record<string, string | null> | undefined {
    const rows = this.remapRows();
    if (rows.length === 0)
      return undefined;

    const map: Record<string, string | null> = {};
    for (const row of rows) {
      const choice = this._choices()[row.entityId];
      map[row.entityId] = choice === undefined || choice === SKIP ? null : choice;
    }

    return map;
  }

  private clearImport(): void {
    this._importDocument = null;
    this._ready.set(false);
    this._file.set(null);
    this._preview.set(null);
    this._choices.set({});
    this._problem.set(null);
    this._result.set(null);
  }

  private fail(title: string): void {
    this._problem.set({ title, hint: null, lines: [] });
  }

  private exportErrorMessage(error: ApiError): string {
    return isUnauthorized(error) ? this.errors.unauthorized : this.s.exportFailed;
  }

  private describeProblem(error: ApiError): ImportProblem {
    switch (error.code) {
      case 'import_invalid':
        return { title: this.s.importInvalidTitle, hint: this.s.importInvalidHint, lines: importViolationLines(error) };
      case 'import_unsupported_version':
        return { title: this.s.importUnsupportedVersion, hint: null, lines: [] };
      case 'unauthorized':
        return { title: this.errors.unauthorized, hint: null, lines: [] };
      case 'not_live':
      case 'not_connected':
      case 'connection_lost':
      case 'command_timeout':
        return { title: this.errors.notLive, hint: null, lines: [] };
      default:
        return { title: this.s.importFailed, hint: null, lines: [] };
    }
  }
}
