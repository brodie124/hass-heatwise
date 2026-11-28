import { TestBed } from '@angular/core/testing';
import { failure, success } from '../../../core/api/api-error';
import { HeatwiseApiService } from '../../../core/api/heatwise-api.service';
import { HwDialogRef } from '../../../shared/ui';
import { makeCandidates, makeClimate, makeSuggestion } from '../testing/room-fixtures';
import { ImportAreasSheetComponent } from './import-areas-sheet.component';

async function setup(failFirstLoad = false) {
  const api = {
    rescanSuggestionsAsync: vi.fn(() =>
      Promise.resolve(
        success({
          pending: [
            makeSuggestion('s1', { area_id: 'up', area_name: 'Upstairs', entity_id: 'climate.bed' }),
            makeSuggestion('s2', { area_id: 'down', area_name: 'Downstairs', entity_id: 'climate.lounge' }),
            // Not an area import: a thermostat with no area, and an add_to_room prompt.
            makeSuggestion('s3'),
            makeSuggestion('s4', { kind: 'add_to_room', area_id: 'up', area_name: 'Upstairs' }),
          ],
        }),
      ),
    ),
    getEntityCandidatesAsync: vi.fn(() =>
      Promise.resolve(
        success(
          makeCandidates({
            climates: [
              makeClimate('climate.bed', 'Bedroom Thermostat', { area_id: 'up', area_name: 'Upstairs' }),
              makeClimate('climate.study', 'Study TRV', { area_id: 'up', area_name: 'Upstairs' }),
              makeClimate('climate.lounge', 'Lounge TRV', { area_id: 'down', area_name: 'Downstairs' }),
              makeClimate('climate.taken', 'Taken TRV', { area_id: 'down', assigned_room_id: 'r9' }),
            ],
          }),
        ),
      ),
    ),
    acceptSuggestionAsync: vi.fn((_params: { suggestion_id: string }) =>
      Promise.resolve(success({ room: { name: 'x' } })),
    ),
  };
  if (failFirstLoad)
    api.rescanSuggestionsAsync.mockResolvedValueOnce(failure('timeout'));

  const ref = { close: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: HeatwiseApiService, useValue: api },
      { provide: HwDialogRef, useValue: ref },
    ],
  });
  const fixture = TestBed.createComponent(ImportAreasSheetComponent);
  const settle = async () => {
    for (let i = 0; i < 5; i++) {
      await new Promise(resolve => setTimeout(resolve, 0));
      fixture.detectChanges();
    }
  };
  fixture.detectChanges();
  await settle();
  return { fixture, api, ref, settle, el: fixture.nativeElement as HTMLElement };
}

const rows = (el: HTMLElement) =>
  Array.from(el.querySelectorAll('.areas hw-checkbox')).map(row => row.textContent?.trim());
const create = (el: HTMLElement) => el.querySelector<HTMLButtonElement>('.footer hw-button button')!;

describe('FR-522 S-06 / S-08 import from areas', () => {
  it('asks for an area import and lists each area with the device names of its free thermostats', async () => {
    const { api, el } = await setup();
    expect(api.rescanSuggestionsAsync).toHaveBeenCalledWith(true);
    expect(api.getEntityCandidatesAsync).toHaveBeenCalledTimes(1);
    expect(rows(el)).toEqual([
      'Upstairs – Bedroom Thermostat, Study TRV',
      'Downstairs – Lounge TRV',
    ]);
  });

  it('shows the one-area-per-room hint', async () => {
    const { el } = await setup();
    expect(el.textContent).toContain(
      'One area per heating room; levels such as Upstairs belong in HA floors. If an area covers several rooms, untick it and create those rooms here.',
    );
  });

  it('creates all ticked areas with one click by accepting their suggestions and closes with the count', async () => {
    const { api, ref, el, settle } = await setup();
    expect(create(el).textContent).toContain('Create 2 rooms');
    create(el).click();
    await settle();
    expect(api.acceptSuggestionAsync.mock.calls.map(call => call[0])).toEqual([
      { suggestion_id: 's1' },
      { suggestion_id: 's2' },
    ]);
    expect(ref.close).toHaveBeenCalledWith(2);
  });

  it('skips an unticked area', async () => {
    const { api, ref, el, settle } = await setup();
    el.querySelector<HTMLInputElement>('.areas li:first-child input')!.click();
    await settle();
    expect(create(el).textContent).toContain('Create 1 room');
    create(el).click();
    await settle();
    expect(api.acceptSuggestionAsync.mock.calls.map(call => call[0])).toEqual([
      { suggestion_id: 's2' },
    ]);
    expect(ref.close).toHaveBeenCalledWith(1);
  });

  it('cannot create with nothing ticked', async () => {
    const { el, settle } = await setup();
    el.querySelectorAll<HTMLInputElement>('.areas input').forEach(input => input.click());
    await settle();
    expect(create(el).disabled).toBe(true);
    expect(el.textContent).toContain('Select at least one area.');
  });

  it('keeps a failed area listed for another try and stays open', async () => {
    const { api, ref, el, settle } = await setup();
    api.acceptSuggestionAsync.mockResolvedValueOnce(failure('name_conflict'));
    create(el).click();
    await settle();
    expect(ref.close).not.toHaveBeenCalled();
    expect(el.textContent).toContain('Upstairs could not be created');
    expect(rows(el)).toEqual([
      'Upstairs – Bedroom Thermostat, Study TRV',
    ]);
  });

  it('shows a retryable failure when the areas cannot be loaded', async () => {
    const { api, el, settle } = await setup(true);
    expect(el.textContent).toContain('Areas could not be loaded.');
    el.querySelector<HTMLButtonElement>('hw-banner button')!.click();
    await settle();
    expect(api.rescanSuggestionsAsync).toHaveBeenCalledTimes(2);
  });
});
