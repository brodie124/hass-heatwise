import { TestBed } from '@angular/core/testing';
import { Suggestion } from '../../../core/api/models/config';
import { makeSuggestion } from '../testing/room-fixtures';
import { SuggestionCardComponent } from './suggestion-card.component';

function render(suggestion: Suggestion, targetRoomName: string | null = null) {
  const fixture = TestBed.createComponent(SuggestionCardComponent);
  fixture.componentRef.setInput('suggestion', suggestion);
  fixture.componentRef.setInput('targetRoomName', targetRoomName);
  fixture.detectChanges();
  return fixture.nativeElement as HTMLElement;
}

describe('FR-535 new-thermostat card reads as action needed', () => {
  it('uses the alert tone and an "Action needed" label', () => {
    const el = render(makeSuggestion('s1'));
    expect(el.querySelector('[data-tone="alert"]')).not.toBeNull();
    expect(el.querySelector('.label')?.textContent).toContain('Action needed');
  });

  it('does not repeat the thermostat name when there is no area', () => {
    const text = render(makeSuggestion('s1')).querySelector('.card')?.textContent ?? '';
    expect(text).not.toContain('Thermostat: Study TRV');
    expect(text).toContain('New thermostat: Study TRV');
    expect(text).toContain('This thermostat has no Home Assistant area.');
  });

  it('keeps the thermostat name as detail when the title names the area', () => {
    const el = render(makeSuggestion('s1', { area_id: 'landing', area_name: 'Landing' }));
    expect(el.querySelector('.title')?.textContent).toContain('Landing');
    expect(el.querySelector('.detail')?.textContent).toContain('Thermostat: Study TRV');
  });

  it('puts the room choices in one row and Ignore always in its own row below', () => {
    for (const el of [
      render(makeSuggestion('a')),
      render(makeSuggestion('b', { kind: 'add_to_room', area_id: 'x', area_name: 'X' }), 'Bedroom'),
    ]) {
      const actions = el.querySelector('.actions');
      const choices = actions?.querySelector('.choices');
      expect(choices?.querySelector('.choose-room')).not.toBeNull();
      expect(choices?.querySelector('.create-room')).not.toBeNull();
      expect(choices?.querySelector('.ignore')).toBeNull();
      expect(actions?.querySelector(':scope > .ignore')).not.toBeNull();
    }
  });
});
