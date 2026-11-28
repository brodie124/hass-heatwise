import { TestBed } from '@angular/core/testing';
import { HW_DIALOG_DATA, HwDialogRef } from '../../../shared/ui';
import { makeRoom } from '../testing/room-fixtures';
import { ChooseRoomSheetComponent, ChooseRoomSheetData } from './choose-room-sheet.component';

function setup(data: ChooseRoomSheetData) {
  const ref = { close: vi.fn() };
  TestBed.configureTestingModule({
    providers: [
      { provide: HwDialogRef, useValue: ref },
      { provide: HW_DIALOG_DATA, useValue: data },
    ],
  });
  const fixture = TestBed.createComponent(ChooseRoomSheetComponent);
  fixture.detectChanges();
  return { ref, el: fixture.nativeElement as HTMLElement };
}

describe('FR-114 / FR-115 S-06 choose a room for a new thermostat', () => {
  it('pre-selects the suggestion target room and closes with its UUID on confirm', () => {
    const { ref, el } = setup({
      rooms: [
        makeRoom('a', 'Bedroom'),
        makeRoom('b', 'Kitchen'),
      ],
      roomId: 'b',
    });
    expect(el.querySelector('hw-select')?.textContent).toContain('Kitchen');
    el.querySelector<HTMLButtonElement>('.footer button')!.click();
    expect(ref.close).toHaveBeenCalledWith('b');
  });

  it('cannot confirm without a room and explains when there is none to choose from', () => {
    const withRooms = setup({ rooms: [
      makeRoom('a', 'Bedroom'),
    ], roomId: null });
    expect(withRooms.el.querySelector<HTMLButtonElement>('.footer button')!.disabled).toBe(true);
    TestBed.resetTestingModule();
    const empty = setup({ rooms: [], roomId: null });
    expect(empty.el.textContent).toContain('There are no rooms to choose from.');
  });
});
