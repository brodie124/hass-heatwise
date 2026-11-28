import { Component } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { NavigationService } from '../../../core/navigation/navigation.service';
import { PageHeaderComponent } from './page-header.component';

@Component({
  imports: [
    PageHeaderComponent,
  ],
  template: `
    <hw-page-header
      heading="Living room"
      subtitle="Schedule"
      backUrl="/"
    >
      <button type="button">Save</button>
    </hw-page-header>
    <hw-page-header heading="Heatwise" />
  `,
})
class HostComponent {}

function setup() {
  const goBackAsync = vi.fn(() => Promise.resolve());
  TestBed.configureTestingModule({ providers: [
    { provide: NavigationService, useValue: { goBackAsync } },
  ] });
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const headers = Array.from((fixture.nativeElement as HTMLElement).querySelectorAll('hw-page-header'));
  return { goBackAsync, headers };
}

describe('NAV-07 / NFR-503 / IR-25 hw-page-header', () => {
  it('renders the page title as the h1 with an optional subtitle and a trailing actions slot', () => {
    const { headers } = setup();
    expect(headers[0].querySelector('h1')?.textContent).toContain('Living room');
    expect(headers[0].textContent).toContain('Schedule');
    expect(headers[0].querySelector('.actions button')?.textContent).toContain('Save');
  });

  it('has a labelled back button that goes to the logical parent through NavigationService', () => {
    const { goBackAsync, headers } = setup();
    const back = headers[0].querySelector('hw-icon-button button') as HTMLButtonElement;
    expect(back.getAttribute('aria-label')).toBe('Back');
    back.click();
    expect(goBackAsync).toHaveBeenCalledWith('/');
  });

  it('shows no back button without a parent (Home)', () => {
    const { headers } = setup();
    expect(headers[1].querySelector('hw-icon-button')).toBeNull();
    expect(headers[1].querySelector('h1')?.textContent).toContain('Heatwise');
  });
});
