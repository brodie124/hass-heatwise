import { Type } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { EN_STRINGS } from '../../core/strings/en/en';
import { NoAccessPageComponent } from './no-access-page/no-access-page.component';
import { NotFoundPageComponent } from './not-found-page/not-found-page.component';

// NAV-01 / NAV-03 pages: explained, never a silent redirect; each has the screen's one h1 (BUG-H-02) and a link to Home.
describe('NAV-01 / NAV-03 error pages', () => {
  function render<T>(component: Type<T>): HTMLElement {
    TestBed.configureTestingModule({ providers: [
      provideRouter([]),
    ] });
    const fixture = TestBed.createComponent(component);
    fixture.detectChanges();
    return fixture.nativeElement as HTMLElement;
  }

  it('NAV-01: "Page not found" is the h1, the explanation follows and a link leads Home', () => {
    const el = render(NotFoundPageComponent);
    const h1 = el.querySelectorAll('h1');
    expect(h1).toHaveLength(1);
    expect(h1[0]?.textContent).toContain(EN_STRINGS.shell.notFound.title);
    expect(el.textContent).toContain(EN_STRINGS.shell.notFound.message);
    const link = el.querySelector('a');
    expect(link?.textContent).toContain(EN_STRINGS.common.backToHome);
    expect(link?.getAttribute('href')).toBe('/');
  });

  it('NAV-03: the administrators-only page has one h1, states the rule and links Home', () => {
    const el = render(NoAccessPageComponent);
    const h1 = el.querySelectorAll('h1');
    expect(h1).toHaveLength(1);
    expect(h1[0]?.textContent).toContain(EN_STRINGS.shell.noAccess.pageTitle);
    expect(el.querySelector('h2')?.textContent).toContain(EN_STRINGS.shell.noAccess.title);
    expect(el.textContent).toContain('Only Home Assistant administrators can open this page');
    const link = el.querySelector('a');
    expect(link?.textContent).toContain(EN_STRINGS.common.backToHome);
    expect(link?.getAttribute('href')).toBe('/');
  });
});
