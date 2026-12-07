import { TestBed } from '@angular/core/testing';
import { SteppedSliderComponent, nearestStop } from './stepped-slider.component';

function setup(value = 2) {
  const fixture = TestBed.createComponent(SteppedSliderComponent);
  fixture.componentRef.setInput('label', 'How long');
  fixture.componentRef.setInput('valueText', '15 min');
  fixture.componentRef.setInput('max', 10);
  fixture.componentRef.setInput('value', value);
  fixture.componentRef.setInput('ticks', [
    { index: 0, label: 'a' },
    { index: 10, label: 'b', align: 'end' },
  ]);
  fixture.detectChanges();
  const input = (fixture.nativeElement as HTMLElement).querySelector('input') as HTMLInputElement;
  return { fixture, input };
}

describe('IR-20 stepped slider', () => {
  it('is a native range with a name, value text and one step per stop', () => {
    const { input } = setup();
    expect(input.type).toBe('range');
    expect(input.getAttribute('aria-label')).toBe('How long');
    expect(input.getAttribute('aria-valuetext')).toBe('15 min');
    expect(input.getAttribute('max')).toBe('10');
    expect(input.value).toBe('2');
  });

  it('writes the chosen stop back to its model', () => {
    const { fixture, input } = setup();
    input.value = '7';
    input.dispatchEvent(new Event('input'));
    expect(fixture.componentInstance.value()).toBe(7);
  });

  it('renders the tick labels, which are hidden from assistive tech', () => {
    const { fixture } = setup();
    const ticks = (fixture.nativeElement as HTMLElement).querySelector('.ticks') as HTMLElement;
    expect(ticks.getAttribute('aria-hidden')).toBe('true');
    expect(ticks.textContent).toContain('a');
    expect(ticks.querySelectorAll('.tick-label').length).toBe(2);
  });
});

describe('IR-20 stepped slider with weighted stop positions', () => {
  const positions = [
    0,
    0.1,
    0.2,
    0.7,
    1,
  ];

  function weighted(value = 0) {
    const fixture = TestBed.createComponent(SteppedSliderComponent);
    fixture.componentRef.setInput('label', 'How long');
    fixture.componentRef.setInput('valueText', 'x');
    fixture.componentRef.setInput('max', 4);
    fixture.componentRef.setInput('positions', positions);
    fixture.componentRef.setInput('value', value);
    fixture.detectChanges();
    const input = (fixture.nativeElement as HTMLElement).querySelector('input') as HTMLInputElement;
    const press = (key: string): boolean => {
      const event = new KeyboardEvent('keydown', { key, bubbles: true, cancelable: true });
      input.dispatchEvent(event);
      fixture.detectChanges();
      return event.defaultPrevented;
    };
    return { fixture, input, press };
  }

  it('snaps a position to the nearest stop', () => {
    expect(nearestStop(positions, 0.04)).toBe(0);
    expect(nearestStop(positions, 0.12)).toBe(1);
    expect(nearestStop(positions, 0.5)).toBe(3);
    expect(nearestStop(positions, 0.9)).toBe(4);
  });

  it('snaps the thumb to the stop a drag lands on', () => {
    const { fixture, input: range } = weighted();
    range.value = '640';
    range.dispatchEvent(new Event('input'));
    expect(fixture.componentInstance.value()).toBe(3);
    expect(range.value).toBe('700');
  });

  it('steps one stop per arrow key, whatever the gap, and Home/End/PageUp jump', () => {
    const { fixture, press } = weighted(2);
    expect(press('ArrowRight')).toBe(true);
    expect(fixture.componentInstance.value()).toBe(3);
    press('ArrowLeft');
    press('ArrowLeft');
    expect(fixture.componentInstance.value()).toBe(1);
    press('End');
    expect(fixture.componentInstance.value()).toBe(4);
    press('ArrowRight');
    expect(fixture.componentInstance.value()).toBe(4);
    press('ArrowLeft');
    expect(fixture.componentInstance.value()).toBe(3);
    press('Home');
    expect(fixture.componentInstance.value()).toBe(0);
    press('PageUp');
    expect(fixture.componentInstance.value()).toBe(4);
  });
});
