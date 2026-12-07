import { TestBed } from '@angular/core/testing';
import { SteppedSliderComponent } from './stepped-slider.component';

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
