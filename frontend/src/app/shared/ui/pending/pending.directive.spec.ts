import { readFileSync } from 'node:fs';
import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { TileComponent } from '../tile/tile.component';
import { Tone } from '../ui-types';
import { PendingDirective, PendingValue } from './pending.directive';

@Component({
  imports: [
    PendingDirective,
    TileComponent,
  ],
  template: `
    <div
      class="plain"
      [hwPending]="value()"
    >
      Dial
    </div>
    <div
      class="bare"
      hwPending
    >
      Bare
    </div>
    <hw-tile
      class="tile"
      tone="heat"
      [pending]="value()"
      [interactive]="true"
    >
      Room
    </hw-tile>
  `,
})
class HostComponent {
  public readonly value = signal<PendingValue>(null);
}

function setup() {
  TestBed.configureTestingModule({ providers: [
    provideRouter([]),
  ] });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return {
    fixture,
    host: fixture.componentInstance,
    plain: root.querySelector('.plain') as HTMLElement,
    bare: root.querySelector('.bare') as HTMLElement,
    tile: root.querySelector('.tile') as HTMLElement,
    set: (value: PendingValue): void => {
      fixture.componentInstance.value.set(value);
      fixture.detectChanges();
    },
  };
}

describe('IR-06 / IR-23 hwPending directive', () => {
  it('does nothing while idle: no class, no aria-busy, no label', () => {
    const { plain, tile } = setup();
    for (const element of [
      plain,
      tile,
    ]) {
      expect(element.classList.contains('hw-pending')).toBe(false);
      expect(element.getAttribute('aria-busy')).toBeNull();
      expect(element.getAttribute('data-pending-tone')).toBeNull();
      expect(element.querySelector('.hw-pending-label')).toBeNull();
    }
  });

  it('works on any element: marks it busy with the target tone and adds a Sending… label', () => {
    const { plain, set } = setup();
    set('cool' satisfies Tone);
    expect(plain.classList.contains('hw-pending')).toBe(true);
    expect(plain.getAttribute('aria-busy')).toBe('true');
    expect(plain.getAttribute('data-pending-tone')).toBe('cool');
    expect(plain.querySelector('.hw-pending-label')?.textContent).toBe('Sending…');
  });

  it('IR-06: clears everything again when the command settles (confirm or rollback)', () => {
    const { plain, set } = setup();
    set('heat');
    set(null);
    expect(plain.classList.contains('hw-pending')).toBe(false);
    expect(plain.getAttribute('aria-busy')).toBeNull();
    expect(plain.querySelector('.hw-pending-label')).toBeNull();
  });

  it('keeps a single label while the tone changes under a queued command', () => {
    const { plain, set } = setup();
    set('heat');
    set('off');
    expect(plain.getAttribute('data-pending-tone')).toBe('off');
    expect(plain.querySelectorAll('.hw-pending-label')).toHaveLength(1);
  });

  it('treats `true` and the bare attribute as pending with the neutral tone, and `false` as idle', () => {
    const { plain, bare, set } = setup();
    expect(bare.classList.contains('hw-pending')).toBe(true);
    expect(bare.getAttribute('data-pending-tone')).toBe('neutral');
    set(true);
    expect(plain.getAttribute('data-pending-tone')).toBe('neutral');
    set(false);
    expect(plain.classList.contains('hw-pending')).toBe(false);
  });

  it('IR-06: hw-tile exposes it as `pending`, tints with the tile tone and busy-marks the card too', () => {
    const { tile, set } = setup();
    set('off');
    expect(tile.classList.contains('hw-pending')).toBe(true);
    expect(tile.getAttribute('data-pending-tone')).toBe('off');
    expect(tile.getAttribute('aria-busy')).toBe('true');
    expect(tile.querySelector('button.tile')?.getAttribute('aria-busy')).toBe('true');
    expect(tile.querySelector('.hw-pending-label')?.textContent).toBe('Sending…');
  });
});

describe('IR-24 pending style under reduced motion', () => {
  const css = readFileSync('src/styles/_pending.less', 'utf8');
  const tileCss = readFileSync('src/app/shared/ui/tile/tile.component.less', 'utf8');

  it('only animates when motion is allowed', () => {
    const animated = css.indexOf('animation: hw-pending-pulse');
    const guard = css.lastIndexOf('@media (prefers-reduced-motion: no-preference)', animated);
    expect(animated).toBeGreaterThan(-1);
    expect(guard).toBeGreaterThan(-1);
    expect(css.slice(guard, animated)).not.toContain('}\n\n');
  });

  it('has a reduced-motion variant with no animation, a dashed outline and a visible label', () => {
    const block = css.slice(css.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toContain('animation: none');
    expect(block).toContain('dashed');
    expect(block).toMatch(/\.hw-pending-label\s*\{[^}]*clip-path: none/);
  });

  it('draws the dashed outline on the tile card too', () => {
    const block = tileCss.slice(tileCss.indexOf('@media (prefers-reduced-motion: reduce)'));
    expect(block).toContain('dashed');
  });
});
