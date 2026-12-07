import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { failure, success } from '../../core/api/api-error';
import { HeatwiseApiService } from '../../core/api/heatwise-api.service';
import { makeSnapshot } from '../../core/testing/fixtures';
import { HW_DIALOG_DATA, HwDialogRef, ToastService } from '../../shared/ui';
import { TadoChecklistSheetComponent } from './tado-checklist-sheet.component';

function setup(ack: () => Promise<unknown>) {
  const close = vi.fn();
  const api = {
    ackNoticeAsync: vi.fn(ack),
    getStateAsync: vi.fn(() => Promise.resolve(success(makeSnapshot()))),
  };
  TestBed.configureTestingModule({
    providers: [
      provideRouter([]),
      { provide: HeatwiseApiService, useValue: api },
      { provide: HwDialogRef, useValue: { close } },
      { provide: HW_DIALOG_DATA, useValue: null },
    ],
  });
  const fixture = TestBed.createComponent(TadoChecklistSheetComponent);
  fixture.detectChanges();
  const el = fixture.nativeElement as HTMLElement;
  const button = (text: string) =>
    Array.from(el.querySelectorAll('button')).find(b => b.textContent?.includes(text))!;
  return { api, close, el, button, fixture };
}

async function flush(): Promise<void> {
  for (let i = 0; i < 4; i++)
    await new Promise(resolve => setTimeout(resolve, 0));
}

describe('FR-013 tado checklist sheet', () => {
  it('lists the five tado° app settings as plain text', () => {
    const { el } = setup(() => Promise.resolve(success({})));
    expect(el.querySelectorAll('ol li')).toHaveLength(5);
    expect(el.querySelector('input[type="checkbox"]')).toBeNull();
  });

  it("acknowledges tado_settings with I've checked these and closes", async () => {
    const { api, close, button } = setup(() => Promise.resolve(success({})));
    button("I've checked these").click();
    await flush();
    expect(api.ackNoticeAsync).toHaveBeenCalledWith('tado_settings');
    expect(close).toHaveBeenCalledWith(true);
  });

  it('stays open and says so when the acknowledgement fails', async () => {
    const { close, button } = setup(() => Promise.resolve(failure('unauthorized')));
    button("I've checked these").click();
    await flush();
    expect(close).not.toHaveBeenCalled();
    expect(TestBed.inject(ToastService).toasts().at(-1)?.message).toBe('Could not save that. Try again.');
  });

  it('Not now closes without acknowledging', () => {
    const { api, close, button } = setup(() => Promise.resolve(success({})));
    button('Not now').click();
    expect(api.ackNoticeAsync).not.toHaveBeenCalled();
    expect(close).toHaveBeenCalledWith(false);
  });
});
