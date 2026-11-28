import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { ListRowComponent } from '../list-row/list-row.component';
import { TileComponent } from '../tile/tile.component';
import { Tone } from '../ui-types';
import { ChipComponent } from './chip.component';

@Component({
  imports: [
    ChipComponent,
    ListRowComponent,
    TileComponent,
  ],
  template: `
    <hw-chip
      [tone]="tone()"
      icon="flame"
      >Heating</hw-chip
    >
    <hw-chip
      [interactive]="true"
      [pressed]="pressed()"
      (click)="chipClicks.set(chipClicks() + 1)"
    >
      Weekdays
    </hw-chip>
    <hw-list-row
      text="Living room"
      secondary="Manual: next block"
      value="21 °C"
      routerLink="/settings"
      [dot]="true"
      dotLabel="Needs attention"
    />
    <hw-list-row
      text="Sign out"
      [interactive]="true"
      (click)="rowClicks.set(rowClicks() + 1)"
    />
    <hw-list-row text="About" />
    <hw-tile
      tone="manual"
      [dimmed]="dimmed()"
      routerLink="/room/1"
      ariaLabel="Living room"
    >
      20.8°
    </hw-tile>
    <hw-tile
      [interactive]="true"
      (click)="tileClicks.set(tileClicks() + 1)"
    >
      Resume all
    </hw-tile>
  `,
})
class HostComponent {
  public readonly tone = signal<Tone>('heat');
  public readonly pressed = signal<boolean>(false);
  public readonly dimmed = signal<boolean>(false);
  public readonly chipClicks = signal(0);
  public readonly rowClicks = signal(0);
  public readonly tileClicks = signal(0);
}

function setup() {
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
  ] });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  return { fixture, host: fixture.componentInstance, root: fixture.nativeElement as HTMLElement };
}

describe('IR-23 / NFR-504 hw-chip', () => {
  it('is static text with an icon, tinted by tone', () => {
    const { root } = setup();
    const chip = root.querySelector('hw-chip .chip') as HTMLElement;
    expect(chip.textContent).toContain('Heating');
    expect(chip.getAttribute('data-tone')).toBe('heat');
    expect(chip.querySelector('hw-icon')).not.toBeNull();
    expect(root.querySelector('hw-chip button')).not.toBeNull();
  });

  it('is a toggle button with aria-pressed when interactive', () => {
    const { fixture, host, root } = setup();
    const button = root.querySelectorAll('hw-chip')[1].querySelector('button') as HTMLButtonElement;
    expect(button.getAttribute('aria-pressed')).toBe('false');
    host.pressed.set(true);
    fixture.detectChanges();
    expect(button.getAttribute('aria-pressed')).toBe('true');
    button.click();
    expect(host.chipClicks()).toBe(1);
  });
});

describe('NFR-502 / IR-21 hw-list-row', () => {
  it('renders a real link with text, secondary text, value, chevron and a labelled dot', () => {
    const { root } = setup();
    const row = root.querySelectorAll('hw-list-row')[0];
    const link = row.querySelector('a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/settings');
    expect(link.textContent).toContain('Living room');
    expect(link.textContent).toContain('Manual: next block');
    expect(link.textContent).toContain('21 °C');
    expect(link.querySelector('hw-icon')).not.toBeNull();
    expect(link.querySelector('.dot')?.getAttribute('aria-label')).toBe('Needs attention');
  });

  it('renders a real button when interactive and a plain row otherwise', () => {
    const { host, root } = setup();
    const rows = root.querySelectorAll('hw-list-row');
    (rows[1].querySelector('button') as HTMLButtonElement).click();
    expect(host.rowClicks()).toBe(1);
    expect(rows[2].querySelector('a, button')).toBeNull();
  });
});

describe('FR-510 / IR-08 hw-tile', () => {
  it('is one link with an accessible name, with the tone as an accent', () => {
    const { root } = setup();
    const link = root.querySelector('hw-tile a') as HTMLAnchorElement;
    expect(link.getAttribute('href')).toBe('/room/1');
    expect(link.getAttribute('aria-label')).toBe('Living room');
    expect(link.getAttribute('data-tone')).toBe('manual');
  });

  it('marks dimmed content for stale or unavailable data and works as a button', () => {
    const { fixture, host, root } = setup();
    host.dimmed.set(true);
    fixture.detectChanges();
    expect((root.querySelector('hw-tile a') as HTMLElement).classList.contains('dimmed')).toBe(true);
    (root.querySelectorAll('hw-tile')[1].querySelector('button') as HTMLButtonElement).click();
    expect(host.tileClicks()).toBe(1);
  });
});
