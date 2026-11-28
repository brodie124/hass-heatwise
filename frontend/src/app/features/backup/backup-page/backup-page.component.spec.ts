import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { ImportDryRunResult } from '../../../core/api/models/commands';
import { DialogService, ToastService } from '../../../shared/ui';
import { buttonByText, goLive, isDisabled, normalise, pickOption, selectedText, settle } from '../../settings/testing/spec-helpers';
import { MAX_IMPORT_BYTES } from '../model/backup-model';
import { BackupPageComponent } from './backup-page.component';

const EXPORT_DOCUMENT = { format: 'heatwise-export', format_version: 1, rooms: {}, schedules: {}, settings: {} };

function dryRun(overrides: Partial<ImportDryRunResult> = {}): ImportDryRunResult {
  return {
    summary: { rooms_added: 1, rooms_updated: 2, rooms_disabled: 0 },
    remap_required: [],
    warnings: [],
    ...overrides,
  };
}

function makeApi() {
  return {
    exportAsync: vi.fn((_includeArchived?: boolean) => Promise.resolve(success<unknown>(EXPORT_DOCUMENT))),
    importDryRunAsync: vi.fn((_params: unknown) => Promise.resolve(success(dryRun()))),
    importAsync: vi.fn((_params: unknown) =>
      Promise.resolve(success({ summary: { rooms_added: 1, rooms_updated: 2, entities_remapped: 1 } })),
    ),
  };
}

describe('S-09 backup (FR-801..FR-804, FR-536, FR-517)', () => {
  let fixture: ComponentFixture<BackupPageComponent>;
  let root: HTMLElement;
  let api: ReturnType<typeof makeApi>;
  let toast: { show: ReturnType<typeof vi.fn> };
  let dialogs: { confirmAsync: ReturnType<typeof vi.fn> };
  let downloads: { name: string; href: string }[];
  let blobs: Blob[];

  async function create(options: { live?: boolean; admin?: boolean } = {}): Promise<void> {
    api = makeApi();
    toast = { show: vi.fn() };
    dialogs = { confirmAsync: vi.fn(() => Promise.resolve(true)) };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: HeatwiseApiService, useValue: api },
        { provide: ToastService, useValue: toast },
        { provide: DialogService, useValue: dialogs },
      ],
    });
    goLive(
      { time_zone: 'Europe/London', user: { id: 'u1', is_admin: options.admin ?? true, can_control: true } },
      options.live ?? true,
    );
    fixture = TestBed.createComponent(BackupPageComponent);
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  beforeEach(() => {
    downloads = [];
    blobs = [];
    vi.useFakeTimers({ toFake: [
      'Date',
    ] });
    vi.setSystemTime(new Date('2026-11-22T10:30:00Z'));
    URL.createObjectURL = vi.fn((blob: Blob) => {
      blobs.push(blob);
      return 'blob:heatwise-test';
    });
    URL.revokeObjectURL = vi.fn();
    vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) {
      downloads.push({ name: this.download, href: this.href });
    });
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const exportButton = (): HTMLButtonElement | null => buttonByText(root, 'Download backup');
  const previewButton = (): HTMLButtonElement | null => buttonByText(root, 'Preview');
  const replaceButton = (): HTMLButtonElement | null => buttonByText(root, 'Replace rooms and schedules');
  const mergeButton = (): HTMLButtonElement | null => buttonByText(root, 'Merge into Heatwise');
  const text = (): string => normalise(root);
  const chooseMode = (label: string): Promise<void> => pickOption(fixture, root, 'How to restore', label);

  async function chooseFile(content: string, name = 'backup.json'): Promise<void> {
    const input = root.querySelector<HTMLInputElement>('input[type="file"]') as HTMLInputElement;
    const file = new File([
      content,
    ], name, { type: 'application/json' });
    Object.defineProperty(input, 'files', { value: [
      file,
    ], configurable: true });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await settle(fixture);
  }

  const validFile = (): string => JSON.stringify(EXPORT_DOCUMENT);

  describe('export', () => {
    it('FR-801: downloads the export as heatwise-export-YYYY-MM-DD.json (HA date)', async () => {
      await create();

      exportButton()?.click();
      await settle(fixture);

      expect(api.exportAsync).toHaveBeenCalledWith(false);
      expect(downloads).toHaveLength(1);
      expect(downloads[0].name).toBe('heatwise-export-2026-11-22.json');
      expect(downloads[0].href).toBe('blob:heatwise-test');
      expect(blobs[0].type).toBe('application/json');
      expect(JSON.parse(await blobs[0].text())).toEqual(EXPORT_DOCUMENT);
      expect(toast.show).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'Saved heatwise-export-2026-11-22.json.' }),
      );
    });

    it('IR-25: the archived-rooms switch is labelled beside it, not inside the kit toggle, and keeps its name', async () => {
      await create();

      const row = root.querySelector('.toggle-row');
      expect(row?.querySelector('.toggle-label')?.textContent).toContain('Include archived rooms');
      expect(row?.querySelector('hw-toggle button')?.getAttribute('aria-label')).toBe('Include archived rooms');
    });

    it('FR-801: asks for archived rooms only when the toggle is on', async () => {
      await create();

      root.querySelector<HTMLButtonElement>('hw-toggle button')?.click();
      await settle(fixture);
      exportButton()?.click();
      await settle(fixture);

      expect(api.exportAsync).toHaveBeenCalledWith(true);
    });

    it('FR-536: says in plain words what the export does not include', async () => {
      await create();

      const excluded = normalise(root.querySelector('.excluded') as Element);
      expect(excluded).toContain('What is not in the file');
      for (const item of [
        'Paired phones',
        'Passwords, tokens',
        'Home Assistant users',
        'live state',
        'Your home location',
      ])
        expect(excluded).toContain(item);
    });

    it('05 offline cache: the export document is never written to browser storage', async () => {
      await create();
      const local = vi.spyOn(Storage.prototype, 'setItem');

      exportButton()?.click();
      await settle(fixture);

      expect(local).not.toHaveBeenCalled();
      expect(JSON.stringify(Object.keys(localStorage))).not.toContain('export');
      expect(JSON.stringify(Object.keys(sessionStorage))).not.toContain('export');
    });

    it('IR-14: shows `unauthorized` and does not download', async () => {
      await create();
      api.exportAsync.mockResolvedValueOnce(failure('unauthorized'));

      exportButton()?.click();
      await settle(fixture);

      expect(downloads).toHaveLength(0);
      expect(toast.show).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'You need to be a Home Assistant administrator to do this' }),
      );
    });

    it('reports a failed export without downloading anything', async () => {
      await create();
      api.exportAsync.mockResolvedValueOnce(failure('home_assistant_error'));

      exportButton()?.click();
      await settle(fixture);

      expect(downloads).toHaveLength(0);
      expect(toast.show).toHaveBeenCalledWith(
        expect.objectContaining({ message: 'The backup could not be created.', tone: 'alert' }),
      );
    });

    it('IR-08: disables export while the connection is not live', async () => {
      await create({ live: false });

      expect(isDisabled(exportButton())).toBe(true);
    });
  });

  describe('import: file picking', () => {
    it('IM-2: refuses a file over 1 MiB without reading or sending it', async () => {
      await create();

      await chooseFile('x'.repeat(MAX_IMPORT_BYTES + 1));

      expect(text()).toContain('This file is too large.');
      expect(previewButton()).toBeNull();
      expect(api.importDryRunAsync).not.toHaveBeenCalled();
    });

    it('rejects a file that is not JSON', async () => {
      await create();

      await chooseFile('not json {');

      expect(text()).toContain('This file is not valid JSON.');
      expect(previewButton()).toBeNull();
    });

    it('rejects JSON that is not an object', async () => {
      await create();

      await chooseFile('[1, 2]');

      expect(text()).toContain('This file is not a Heatwise export.');
      expect(previewButton()).toBeNull();
    });

    it('shows the chosen file and offers the modes and Preview', async () => {
      await create();

      await chooseFile(validFile(), 'my-backup.json');

      expect(text()).toContain('my-backup.json');
      expect(selectedText(root, 'How to restore')).toBe('Replace everything');
      expect(previewButton()).not.toBeNull();
      expect(replaceButton()).toBeNull();
    });
  });

  describe('import: dry-run preview', () => {
    it('FR-536: shows the integration preview (summary and warnings) before anything is confirmed', async () => {
      await create();
      api.importDryRunAsync.mockResolvedValueOnce(
        success(
          dryRun({
            summary: { rooms_added: 1, rooms_updated: 2, rooms_disabled: 0, fields_ignored: [
              'devices',
              'mirror',
            ] },
            warnings: [
              'Unknown field "foo" ignored',
            ],
          }),
        ),
      );
      await chooseFile(validFile());

      previewButton()?.click();
      await settle(fixture);

      expect(api.importDryRunAsync).toHaveBeenCalledWith({ document: EXPORT_DOCUMENT, mode: 'replace' });
      expect(api.importAsync).not.toHaveBeenCalled();
      const lines = new Map(
        Array.from(root.querySelectorAll('.summary .line')).map(line => [
          normalise(line.querySelector('dt') as Element),
          normalise(line.querySelector('dd') as Element),
        ]),
      );
      expect(lines.get('Rooms added')).toBe('1');
      expect(lines.get('Rooms updated')).toBe('2');
      expect(lines.get('Rooms switched off')).toBe('0');
      expect(lines.get('Fields ignored')).toBe('devices, mirror');
      expect(text()).toContain('Warnings');
      expect(text()).toContain('Unknown field "foo" ignored');
      expect(replaceButton()).not.toBeNull();
    });

    it('IM-7: names and messages from the file are shown as plain text, never as HTML', async () => {
      await create();
      api.importDryRunAsync.mockResolvedValueOnce(
        success(dryRun({ warnings: [
          'Room <b>Bold</b> <img src=x onerror=alert(1)>',
        ], summary: { 'x<i>y': 'a<u>b' } })),
      );
      await chooseFile(validFile());

      previewButton()?.click();
      await settle(fixture);

      expect(root.querySelector('b, i, u, img')).toBeNull();
      expect(text()).toContain('Room <b>Bold</b> <img src=x onerror=alert(1)>');
    });

    it('a preview belongs to its mode: switching the mode discards it and the next preview uses the new mode', async () => {
      await create();
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);
      expect(replaceButton()).not.toBeNull();

      await chooseMode('Merge');
      expect(replaceButton()).toBeNull();
      expect(mergeButton()).toBeNull();

      previewButton()?.click();
      await settle(fixture);
      expect(api.importDryRunAsync).toHaveBeenLastCalledWith({ document: EXPORT_DOCUMENT, mode: 'merge' });
      expect(mergeButton()).not.toBeNull();
    });

    it('FR-804: shows the "update the integration" message for `import_unsupported_version`', async () => {
      await create();
      api.importDryRunAsync.mockResolvedValueOnce(failure('import_unsupported_version'));
      await chooseFile(validFile());

      previewButton()?.click();
      await settle(fixture);

      expect(text()).toContain('This file was made by a newer version of Heatwise. Update the integration');
      expect(replaceButton()).toBeNull();
    });

    it('IM-4: lists the violations of `import_invalid` and offers no confirmation', async () => {
      await create();
      api.importDryRunAsync.mockResolvedValueOnce(
        failure('import_invalid', 'invalid', {
          violations: [
            { rule: 'name_too_long', room: 'abc' },
            { rule: 'schedule_gap' },
            'plain text violation',
          ],
        }),
      );
      await chooseFile(validFile());

      previewButton()?.click();
      await settle(fixture);

      const banner = normalise(root.querySelector('[role="alert"]') as Element);
      expect(banner).toContain('The file was not accepted.');
      expect(banner).toContain('Nothing was changed.');
      expect(banner).toContain('name_too_long (room: abc)');
      expect(banner).toContain('schedule_gap');
      expect(banner).toContain('plain text violation');
      expect(replaceButton()).toBeNull();
      expect(api.importAsync).not.toHaveBeenCalled();
    });

    it('IR-14: shows `unauthorized` for a dry run', async () => {
      await create();
      api.importDryRunAsync.mockResolvedValueOnce(failure('unauthorized'));
      await chooseFile(validFile());

      previewButton()?.click();
      await settle(fixture);

      expect(text()).toContain('You need to be a Home Assistant administrator to do this');
    });
  });

  describe('import: entity re-mapping (IM-5)', () => {
    const REMAP = dryRun({
      remap_required: [
        { entity_id: 'climate.old_lounge', role: 'zone', candidates: [
          'climate.new_a',
          'climate.new_b',
        ] },
        { entity_id: 'sensor.gone', role: 'temperature', candidates: [] },
      ],
    });

    async function previewWithRemap(): Promise<void> {
      await create();
      api.importDryRunAsync.mockResolvedValueOnce(success(REMAP));
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);
    }

    it('FR-802: lists each missing device with its candidates and blocks the import until it is decided', async () => {
      await previewWithRemap();

      expect(text()).toContain('Some devices were not found');
      expect(text()).toContain('Thermostat: climate.old_lounge');
      expect(text()).toContain('Temperature sensor: sensor.gone');
      // A device without candidates can only be skipped, so it is decided for the user.
      expect(text()).toContain('Choose a replacement or skip for 1 more device.');
      expect(isDisabled(replaceButton())).toBe(true);
    });

    it('sends the chosen replacement and `null` for a skipped device as entity_map', async () => {
      await previewWithRemap();

      await pickOption(fixture, root, 'Thermostat: climate.old_lounge', 'climate.new_b');
      expect(isDisabled(replaceButton())).toBe(false);
      expect(text()).not.toContain('more device');

      replaceButton()?.click();
      await settle(fixture);

      expect(api.importAsync).toHaveBeenCalledWith({
        document: EXPORT_DOCUMENT,
        mode: 'replace',
        entity_map: { 'climate.old_lounge': 'climate.new_b', 'sensor.gone': null },
      });
    });

    it('lets the user skip a device that has candidates', async () => {
      await previewWithRemap();

      await pickOption(fixture, root, 'Thermostat: climate.old_lounge', 'Skip this one');
      replaceButton()?.click();
      await settle(fixture);

      expect(api.importAsync).toHaveBeenCalledWith(
        expect.objectContaining({ entity_map: { 'climate.old_lounge': null, 'sensor.gone': null } }),
      );
    });
  });

  describe('import: confirmed run', () => {
    it('IR-11 / FR-517: replace mode asks for a destructive confirmation and does nothing if it is declined', async () => {
      await create();
      dialogs.confirmAsync.mockResolvedValueOnce(false);
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);

      replaceButton()?.click();
      await settle(fixture);

      expect(dialogs.confirmAsync).toHaveBeenCalledTimes(1);
      const options = dialogs.confirmAsync.mock.calls[0][0] as {
        title: string;
        message: string;
        confirmLabel: string;
        destructive: boolean;
      };
      expect(options.destructive).toBe(true);
      expect(options.confirmLabel).toBe('Replace rooms and schedules');
      expect(options.message).toContain('cannot be undone');
      expect(api.importAsync).not.toHaveBeenCalled();
      expect(replaceButton()).not.toBeNull();
    });

    it('FR-802: a confirmed replace sends the document without entity_map and reports the result (IM-10)', async () => {
      await create();
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);

      replaceButton()?.click();
      await settle(fixture);

      expect(api.importAsync).toHaveBeenCalledWith({ document: EXPORT_DOCUMENT, mode: 'replace' });
      expect(text()).toContain('Restore finished');
      expect(text()).toContain('The file was restored.');
      const lines = new Map(
        Array.from(root.querySelectorAll('.summary .line')).map(line => [
          normalise(line.querySelector('dt') as Element),
          normalise(line.querySelector('dd') as Element),
        ]),
      );
      expect(lines.get('Rooms added')).toBe('1');
      expect(lines.get('Devices replaced')).toBe('1');
      // The file is gone from memory and the picker is replaced by the result.
      expect(root.querySelector('input[type="file"]')).toBeNull();
    });

    it('FR-802: merge mode runs without the replace confirmation', async () => {
      await create();
      await chooseFile(validFile());
      await chooseMode('Merge');
      previewButton()?.click();
      await settle(fixture);

      mergeButton()?.click();
      await settle(fixture);

      expect(dialogs.confirmAsync).not.toHaveBeenCalled();
      expect(api.importAsync).toHaveBeenCalledWith({ document: EXPORT_DOCUMENT, mode: 'merge' });
      expect(text()).toContain('Restore finished');
    });

    it('FR-804: shows `import_unsupported_version` from the real run and keeps the preview', async () => {
      await create();
      api.importAsync.mockResolvedValueOnce(failure('import_unsupported_version'));
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);

      replaceButton()?.click();
      await settle(fixture);

      expect(text()).toContain('Update the integration');
      expect(text()).not.toContain('Restore finished');
      expect(replaceButton()).not.toBeNull();
    });

    it('IM-4: shows `import_invalid` violations from the real run', async () => {
      await create();
      api.importAsync.mockResolvedValueOnce(
        failure('import_invalid', 'invalid', { violations: [
          { rule: 'duplicate_room_name', name: 'Bedroom' },
        ] }),
      );
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);

      replaceButton()?.click();
      await settle(fixture);

      expect(normalise(root.querySelector('[role="alert"]') as Element)).toContain(
        'duplicate_room_name (name: Bedroom)',
      );
      expect(text()).not.toContain('Restore finished');
    });

    it('"Done" returns to the start of the import flow', async () => {
      await create();
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);
      replaceButton()?.click();
      await settle(fixture);

      buttonByText(root, 'Done')?.click();
      await settle(fixture);

      expect(text()).not.toContain('Restore finished');
      expect(root.querySelector('input[type="file"]')).not.toBeNull();
      expect(previewButton()).toBeNull();
    });

    it('Cancel discards the preview and the file', async () => {
      await create();
      await chooseFile(validFile());
      previewButton()?.click();
      await settle(fixture);

      buttonByText(root, 'Cancel')?.click();
      await settle(fixture);

      expect(replaceButton()).toBeNull();
      expect(previewButton()).toBeNull();
    });

    it('IR-08: cannot choose a file or preview while the connection is not live', async () => {
      await create({ live: false });

      expect(isDisabled(buttonByText(root, 'Choose file…'))).toBe(true);
    });
  });
});
