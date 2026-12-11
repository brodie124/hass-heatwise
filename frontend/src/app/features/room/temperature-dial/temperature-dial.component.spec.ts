import { ComponentFixture, TestBed } from '@angular/core/testing';
import { Target } from '../../../core/api/models/common';
import { DIAL_DEBOUNCE_MS, PENDING_MIN_VISIBLE_MS, TemperatureDialComponent } from './temperature-dial.component';

interface Setup {
  fixture: ComponentFixture<TemperatureDialComponent>;
  dial: HTMLElement;
  committed: Target[];
  set: (inputs: Record<string, unknown>) => void;
}

function setup(value: Target | null = 21): Setup {
  const fixture = TestBed.createComponent(TemperatureDialComponent);
  fixture.componentRef.setInput('name', 'Living room');
  fixture.componentRef.setInput('value', value);
  fixture.componentRef.setInput('min', 5);
  fixture.componentRef.setInput('max', 25);
  fixture.detectChanges();
  const committed: Target[] = [];
  fixture.componentInstance.committed.subscribe(target => committed.push(target));
  const dial = (fixture.nativeElement as HTMLElement).querySelector<HTMLElement>('[role="slider"]') as HTMLElement;
  dial.getBoundingClientRect = () => ({ left: 0, top: 0, width: 200, height: 200 }) as DOMRect;
  return {
    fixture,
    dial,
    committed,
    set: inputs => {
      for (const [
        key,
        next,
      ] of Object.entries(inputs))
        fixture.componentRef.setInput(key, next);

      fixture.detectChanges();
    },
  };
}

const press = (dial: HTMLElement, key: string) =>
  dial.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true }));

// A pointer event at an angle on the dial (centre 100/100, radius 80; 135° = start of the arc, 45° = end).
function pointer(dial: HTMLElement, type: string, degrees: number, pointerType = 'mouse'): void {
  const radians = (degrees * Math.PI) / 180;
  const event = new MouseEvent(type, {
    clientX: 100 + Math.cos(radians) * 80,
    clientY: 100 + Math.sin(radians) * 80,
    bubbles: true,
  });
  Object.defineProperty(event, 'pointerType', { value: pointerType });
  dial.dispatchEvent(event);
}

const touch = (dial: HTMLElement, type: string, degrees: number) => pointer(dial, type, degrees, 'touch');

const valueText = (fixture: ComponentFixture<TemperatureDialComponent>) =>
  (fixture.nativeElement as HTMLElement).querySelector('.number')?.textContent?.trim();

describe('NFR-503 / IR-21 the dial is a named slider with a value text', () => {
  it('exposes role, name, range, value and a value text with the status', () => {
    const { fixture, dial, set } = setup(23);
    set({ statusText: 'Manual · until 22:00' });

    expect(dial.getAttribute('aria-label')).toBe('Living room target temperature');
    expect(dial.getAttribute('aria-valuemin')).toBe('0');
    expect(dial.getAttribute('aria-valuemax')).toBe('41');
    expect(dial.getAttribute('aria-valuenow')).toBe('37');
    expect(dial.getAttribute('aria-valuetext')).toBe('23 degrees, Manual · until 22:00');
    expect(dial.getAttribute('tabindex')).toBe('0');
    expect(valueText(fixture)).toBe('23.0°');
  });

  it('reads Off as the value text at the detent', () => {
    const { dial, set } = setup('off');
    set({ statusText: 'Heating is off for the whole home' });
    expect(dial.getAttribute('aria-valuenow')).toBe('0');
    expect(dial.getAttribute('aria-valuetext')).toBe('Off, Heating is off for the whole home');
  });

  it('has visible − and + buttons with names', () => {
    const { fixture } = setup(21);
    const names = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('hw-icon-button button')).map(
      button => button.getAttribute('aria-label'),
    );
    expect(names).toEqual([
      'Lower the target temperature',
      'Raise the target temperature',
    ]);
  });
});

describe('FR-513 / IR-03 / IR-22 keyboard steps are debounced for 1.0 s', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('coalesces steps and sends only the latest value 1.0 s after the last one', () => {
    const { dial, committed } = setup(21);
    press(dial, 'ArrowUp');
    vi.advanceTimersByTime(600);
    press(dial, 'ArrowUp');
    vi.advanceTimersByTime(600);
    press(dial, 'ArrowRight');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS - 1);
    expect(committed).toEqual([]);

    vi.advanceTimersByTime(1);
    expect(committed).toEqual([
      22.5,
    ]);
  });

  it('IR-04: one arrow step is 0.5 °C, Page Up / Down are 1 °C', () => {
    const { dial, committed } = setup(21);
    press(dial, 'ArrowDown');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    press(dial, 'PageUp');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    press(dial, 'PageDown');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    // Each commit starts from the server value that is still shown (21): -0.5, +1, -1.
    expect(committed).toEqual([
      20.5,
      22,
      20,
    ]);
  });

  it('IR-22: Home goes to the minimum and End to the maximum', () => {
    const { dial, committed } = setup(21);
    press(dial, 'Home');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    press(dial, 'End');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([
      5,
      25,
    ]);
  });

  it('shows the candidate at once but sends nothing before the debounce ends', () => {
    const { fixture, dial, committed } = setup(21);
    press(dial, 'ArrowUp');
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('21.5°');
    expect(dial.getAttribute('aria-valuetext')).toBe('21.5 degrees');
    expect(committed).toEqual([]);
  });

  it('mouse-wheel steps are debounced like keys while the dial has focus', () => {
    const { dial, committed } = setup(21);
    dial.focus();
    dial.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    dial.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([
      22,
    ]);
  });

  it('NFR-501 wheel over an unfocused dial does nothing and leaves the page scroll alone', () => {
    const { dial, committed } = setup(21);
    const wheel = new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true });
    dial.dispatchEvent(wheel);
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(wheel.defaultPrevented).toBe(false);
    expect(committed).toEqual([]);
  });

  it('the − and + buttons step and are debounced', () => {
    const { fixture, committed } = setup(21);
    const [
      minus,
      plus,
    ] = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('hw-icon-button button'),
    );
    plus.click();
    plus.click();
    minus.click();
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([
      21.5,
    ]);
  });

  it('a change that nets out to the shown value sends nothing', () => {
    const { dial, committed } = setup(21);
    press(dial, 'ArrowUp');
    press(dial, 'ArrowDown');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([]);
  });
});

describe('IR-05 limits and the Off detent', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('stepping down below the minimum selects Off, and below Off does nothing', () => {
    const { dial, committed } = setup(5);
    press(dial, 'ArrowDown');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([
      'off',
    ]);

    const off = setup('off');
    press(off.dial, 'ArrowDown');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(off.committed).toEqual([]);
  });

  it('stepping up from Off selects the minimum', () => {
    const { dial, committed } = setup('off');
    press(dial, 'ArrowUp');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([
      5,
    ]);
  });

  it('cannot go above the maximum', () => {
    const { dial, committed } = setup(25);
    press(dial, 'ArrowUp');
    press(dial, 'PageUp');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([]);
  });

  it('disables + at the maximum and − at Off', () => {
    const max = setup(25);
    const plus = (max.fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
      'hw-icon-button button',
    )[1];
    expect(plus.disabled).toBe(true);

    const off = setup('off');
    const minus = (off.fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>(
      'hw-icon-button button',
    )[0];
    expect(minus.disabled).toBe(true);
  });
});

describe('FR-513 / IR-02 the dial sends on release only', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('shows the candidate while dragging, sends nothing, then sends once on release', () => {
    const { fixture, dial, committed } = setup(21);
    pointer(dial, 'pointerdown', 135);
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('Off');

    pointer(dial, 'pointermove', 45);
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('25.0°');
    vi.advanceTimersByTime(5 * DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([]);

    pointer(dial, 'pointerup', 45);
    expect(committed).toEqual([
      25,
    ]);
  });

  it('release at the start of the arc sends Off', () => {
    const { dial, committed } = setup(21);
    pointer(dial, 'pointerdown', 135);
    pointer(dial, 'pointerup', 135);
    expect(committed).toEqual([
      'off',
    ]);
  });

  it('NFR-501 a touch press away from the thumb changes nothing and commits nothing', () => {
    const { fixture, dial, committed } = setup(21);
    touch(dial, 'pointerdown', 135);
    touch(dial, 'pointermove', 90);
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('21.0°');
    touch(dial, 'pointerup', 90);
    expect(committed).toEqual([]);
  });

  it('NFR-501 a touch drag that starts on the thumb changes the value and commits on release', () => {
    const { fixture, dial, committed } = setup(25);
    touch(dial, 'pointerdown', 45);
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('25.0°');
    touch(dial, 'pointermove', 135);
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('Off');
    expect(committed).toEqual([]);
    touch(dial, 'pointerup', 135);
    expect(committed).toEqual([
      'off',
    ]);
  });

  it('NFR-501 a touch drag cancelled by the browser reverts and commits nothing', () => {
    const { fixture, dial, committed } = setup(25);
    touch(dial, 'pointerdown', 45);
    touch(dial, 'pointermove', 135);
    dial.dispatchEvent(new Event('pointercancel', { bubbles: true }));
    touch(dial, 'pointerup', 135);
    fixture.detectChanges();
    expect(committed).toEqual([]);
    expect(valueText(fixture)).toBe('25.0°');
  });

  // Thumb at 45 degrees (value 25): centre is (100 + 80 cos, 100 + 80 sin) in the 200px test rect, scaled radius 83.3.
  const touchAt = (dial: HTMLElement, type: string, x: number, y: number) => {
    const event = new MouseEvent(type, { clientX: x, clientY: y, bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: 'touch' });
    dial.dispatchEvent(event);
  };
  const thumbAt25 = { x: 100 + (100 * 200) / 240 * Math.SQRT1_2, y: 100 + (100 * 200) / 240 * Math.SQRT1_2 };

  it('NFR-501 a touch just inside the 24 px half-width of the thumb starts a drag', () => {
    const { dial, committed } = setup(25);
    touchAt(dial, 'pointerdown', thumbAt25.x - 23, thumbAt25.y + 23);
    touch(dial, 'pointermove', 135);
    touch(dial, 'pointerup', 135);
    expect(committed).toEqual([
      'off',
    ]);
  });

  it('NFR-501 a touch just outside the 24 px half-width of the thumb changes nothing', () => {
    const { fixture, dial, committed } = setup(25);
    touchAt(dial, 'pointerdown', thumbAt25.x - 25, thumbAt25.y);
    touch(dial, 'pointermove', 135);
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('25.0°');
    touch(dial, 'pointerup', 135);
    expect(committed).toEqual([]);
  });

  it('NFR-501 the touch hit area follows the thumb after the value changes', () => {
    const { fixture, dial, committed, set } = setup(25);
    set({ value: 5 });
    // Value 5 is the first position after Off, near the start of the arc (135 degrees); the old thumb spot is now dead.
    touch(dial, 'pointerdown', 45);
    touch(dial, 'pointermove', 90);
    touch(dial, 'pointerup', 90);
    expect(committed).toEqual([]);

    touch(dial, 'pointerdown', 135);
    touch(dial, 'pointermove', 45);
    fixture.detectChanges();
    touch(dial, 'pointerup', 45);
    expect(committed).toEqual([
      25,
    ]);
  });

  it('NFR-501 no touch hit area is rendered while the dial is disabled', () => {
    const { fixture, set } = setup(21);
    const root = fixture.nativeElement as HTMLElement;
    expect(root.querySelector('.thumb-hit')).not.toBeNull();
    set({ disabled: true });
    expect(root.querySelector('.thumb-hit')).toBeNull();
  });

  it('a cancelled drag sends nothing and returns to the shown value', () => {
    const { fixture, dial, committed } = setup(21);
    pointer(dial, 'pointerdown', 45);
    dial.dispatchEvent(new Event('pointercancel', { bubbles: true }));
    fixture.detectChanges();
    expect(committed).toEqual([]);
    expect(valueText(fixture)).toBe('21.0°');
  });
});

describe('IR-08 the dial does nothing while disabled', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('ignores keys, wheel and pointer and is not focusable', () => {
    const { fixture, dial, committed, set } = setup(21);
    set({ disabled: true });
    press(dial, 'ArrowUp');
    dial.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true, cancelable: true }));
    pointer(dial, 'pointerdown', 45);
    pointer(dial, 'pointerup', 45);
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);

    expect(committed).toEqual([]);
    expect(dial.getAttribute('aria-disabled')).toBe('true');
    expect(dial.getAttribute('tabindex')).toBe('-1');
    const buttons = (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLButtonElement>('hw-icon-button button');
    expect(Array.from(buttons).every(button => button.disabled)).toBe(true);
  });

  it('drops a half-made change when it becomes disabled and never sends it late', () => {
    const { fixture, dial, committed, set } = setup(21);
    press(dial, 'ArrowUp');
    set({ disabled: true });
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    set({ disabled: false });
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);

    expect(committed).toEqual([]);
    expect(valueText(fixture)).toBe('21.0°');
  });

  it('shows "—" and stays inert when the target is unknown', () => {
    const { fixture, set } = setup(null);
    set({ disabled: true });
    expect(valueText(fixture)).toBe('—');
  });
});

describe('FR-515 / IR-06 / IR-23 pending state (issue 6)', () => {
  const text = (fixture: ComponentFixture<TemperatureDialComponent>) =>
    (fixture.nativeElement as HTMLElement).textContent;

  afterEach(() => vi.useRealTimers());

  it('shows nothing while idle', () => {
    const { fixture, dial } = setup(21);
    expect(text(fixture)).not.toContain('Applying');
    expect(dial.getAttribute('aria-busy')).toBeNull();
    expect(dial.getAttribute('data-pending-tone')).toBeNull();
  });

  it('says "Applying..." in the tone of the command in flight and is busy, without the old pulsing disc', () => {
    const { fixture, dial, set } = setup(21);
    set({ pendingTone: 'manual' });
    expect(dial.getAttribute('data-pending-tone')).toBe('manual');
    expect(dial.getAttribute('aria-busy')).toBe('true');
    expect(dial.classList.contains('hw-pending')).toBe(false);
    expect(text(fixture)).toContain('Applying...');
    expect((fixture.nativeElement as HTMLElement).querySelector('hw-spinner')).not.toBeNull();
  });

  it('stays usable while a value is applying: a newer value is still committed (latest wins)', () => {
    vi.useFakeTimers();
    const { dial, committed, set } = setup(21);
    set({ pendingTone: 'manual' });
    press(dial, 'ArrowUp');
    vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
    expect(committed).toEqual([
      21.5,
    ]);
  });

  it('follows a queued command to its tone and settles once the hold has passed', () => {
    vi.useFakeTimers();
    const { fixture, dial, set } = setup(21);
    set({ pendingTone: 'manual' });
    vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS);
    set({ pendingTone: 'off' });
    expect(dial.getAttribute('data-pending-tone')).toBe('off');
    set({ pendingTone: null });
    expect(dial.getAttribute('aria-busy')).toBeNull();
    expect(text(fixture)).not.toContain('Applying');
  });

  it('holds "Applying..." for a minimum time after a quick reply so it does not flicker', () => {
    vi.useFakeTimers();
    const { fixture, dial, set } = setup(21);
    set({ pendingTone: 'manual' });
    vi.advanceTimersByTime(100);
    set({ pendingTone: null });
    expect(dial.getAttribute('aria-busy')).toBe('true');
    expect(text(fixture)).toContain('Applying...');

    vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS - 101);
    fixture.detectChanges();
    expect(text(fixture)).toContain('Applying...');
    vi.advanceTimersByTime(1);
    fixture.detectChanges();
    expect(text(fixture)).not.toContain('Applying');
    expect(dial.getAttribute('aria-busy')).toBeNull();
  });

  it('keeps showing without a gap when a new command starts during the hold', () => {
    vi.useFakeTimers();
    const { fixture, dial, set } = setup(21);
    set({ pendingTone: 'manual' });
    set({ pendingTone: null });
    set({ pendingTone: 'heat' });
    vi.advanceTimersByTime(PENDING_MIN_VISIBLE_MS * 2);
    fixture.detectChanges();
    expect(dial.getAttribute('data-pending-tone')).toBe('heat');
    expect(text(fixture)).toContain('Applying...');
  });
});

describe('IR-04 °F rounding', () => {
  it('moves in converted 0.5 °C steps and shows whole degrees', () => {
    vi.useFakeTimers();
    try {
      const { fixture, dial, committed, set } = setup(68);
      set({ unit: '°F', min: 41, max: 77 });
      press(dial, 'ArrowUp');
      vi.advanceTimersByTime(DIAL_DEBOUNCE_MS);
      expect(committed).toHaveLength(1);
      expect(committed[0]).toBeCloseTo(68.9, 1);
      fixture.detectChanges();
      expect(valueText(fixture)).toBe('68°');
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('IR-22 / NFR-503 tab order of the dial and its − / + buttons', () => {
  it('is dial, then − (decrease), then + (increase): the reading order where the buttons sit under the dial', () => {
    const { fixture } = setup();
    const tabbable = Array.from(
      (fixture.nativeElement as HTMLElement).querySelectorAll<HTMLElement>('[role="slider"], hw-icon-button'),
    ).map(node => (node.getAttribute('role') === 'slider' ? 'dial' : node.className));
    expect(tabbable[0]).toBe('dial');
    expect(tabbable[1]).toContain('minus');
    expect(tabbable[2]).toContain('plus');
  });
});

describe('redesigned dial centre and arc', () => {
  beforeEach(() => vi.useFakeTimers());
  const root = (fixture: ComponentFixture<TemperatureDialComponent>) => fixture.nativeElement as HTMLElement;

  it('shows the label, the target, "now" and the humidity in the centre', () => {
    const { fixture, set } = setup(21.5);
    set({ centreLabel: 'Set to', currentText: '21.6°', humidity: 48 });
    const text = root(fixture).querySelector('.centre')?.textContent ?? '';
    expect(text).toContain('Set to');
    expect(text).toContain('21.5°');
    expect(text).toContain('21.6° now');
    expect(root(fixture).querySelector('hw-humidity')).not.toBeNull();
    set({ humidity: null });
    expect(root(fixture).querySelector('hw-humidity')).toBeNull();
  });

  it('uses the action arc when heating, hides the arc when Off', () => {
    const { fixture, set } = setup(22);
    const wrap = root(fixture).querySelector('.wrap') as HTMLElement;
    expect(wrap.classList.contains('heating')).toBe(false);
    set({ heating: true });
    expect(wrap.classList.contains('heating')).toBe(true);
    set({ value: 'off' });
    expect(wrap.classList.contains('off')).toBe(true);
    expect(wrap.classList.contains('heating')).toBe(false);
    expect(valueText(fixture)).toBe('Off');
  });

  it('uses the room range: the end of the arc is the room maximum', () => {
    const { fixture, dial, committed } = setup(21);
    fixture.componentRef.setInput('min', 8);
    fixture.componentRef.setInput('max', 23);
    fixture.detectChanges();
    press(dial, 'End');
    fixture.detectChanges();
    expect(valueText(fixture)).toBe('23.0°');
    expect(committed).toEqual([]);
  });

  it('puts the knob on the arc with a canvas ring and draws a 14 stroke round track', () => {
    const { fixture } = setup(21);
    expect(root(fixture).querySelector('circle.knob')?.getAttribute('r')).toBe('13');
    expect(root(fixture).querySelectorAll('path.track, path.fill').length).toBe(2);
  });

  it('a press in the dead zone at the centre does nothing', () => {
    const { fixture, dial, committed } = setup(21);
    const event = new MouseEvent('pointerdown', { clientX: 105, clientY: 100, bubbles: true });
    Object.defineProperty(event, 'pointerType', { value: 'mouse' });
    dial.dispatchEvent(event);
    dial.dispatchEvent(new MouseEvent('pointerup', { clientX: 105, clientY: 100, bubbles: true }));
    expect(committed).toEqual([]);
    expect(valueText(fixture)).toBe('21.0°');
  });
});
