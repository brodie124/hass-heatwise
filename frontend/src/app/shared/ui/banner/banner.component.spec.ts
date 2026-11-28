import { Component, signal } from '@angular/core';
import { TestBed } from '@angular/core/testing';
import { EmptyStateComponent } from '../empty-state/empty-state.component';
import { SkeletonComponent } from '../skeleton/skeleton.component';
import { SpinnerComponent } from '../spinner/spinner.component';
import { BannerComponent, BannerLive, BannerSeverity } from './banner.component';

@Component({
  imports: [
    BannerComponent,
    EmptyStateComponent,
    SkeletonComponent,
    SpinnerComponent,
  ],
  template: `
    <hw-banner
      [severity]="severity()"
      [live]="live()"
      [heading]="heading()"
      [actionLabel]="actionLabel()"
      [dismissible]="true"
      (action)="actions.set(actions() + 1)"
      (dismissed)="dismissals.set(dismissals() + 1)"
    >
      Home Assistant unreachable
    </hw-banner>
    <hw-spinner />
    <hw-spinner [decorative]="true" />
    <hw-skeleton shape="tile" />
    <hw-empty-state
      heading="No rooms yet"
      message="Ask a Home Assistant administrator to add them."
      icon="home"
    >
      <button type="button">Create room</button>
    </hw-empty-state>
  `,
})
class HostComponent {
  public readonly severity = signal<BannerSeverity>('error');
  public readonly live = signal<BannerLive>('assertive');
  public readonly heading = signal<string | null>(null);
  public readonly actionLabel = signal<string | null>('Retry');
  public readonly actions = signal(0);
  public readonly dismissals = signal(0);
}

function setup() {
  const fixture = TestBed.createComponent(HostComponent);
  fixture.detectChanges();
  const root = fixture.nativeElement as HTMLElement;
  return { fixture, host: fixture.componentInstance, root, banner: () => root.querySelector('.banner') as HTMLElement };
}

describe('IR-21 / IR-23 hw-banner', () => {
  it('is an assertive alert for urgent states and carries an icon and text', () => {
    const { banner } = setup();
    expect(banner().getAttribute('role')).toBe('alert');
    expect(banner().getAttribute('aria-live')).toBe('assertive');
    expect(banner().querySelector('hw-icon')).not.toBeNull();
    expect(banner().textContent).toContain('Home Assistant unreachable');
  });

  it('is a polite status by default and has no live role when live is off', () => {
    const { fixture, host, banner } = setup();
    host.live.set('polite');
    fixture.detectChanges();
    expect(banner().getAttribute('role')).toBe('status');
    expect(banner().getAttribute('aria-live')).toBe('polite');
    host.live.set('off');
    fixture.detectChanges();
    expect(banner().getAttribute('role')).toBeNull();
    expect(banner().getAttribute('aria-live')).toBeNull();
  });

  it('picks tone and icon from the severity', () => {
    const { fixture, host, banner } = setup();
    const expected: Record<BannerSeverity, string> = {
      info: 'cool',
      success: 'off',
      warning: 'heat',
      error: 'alert',
    };
    for (const severity of Object.keys(expected) as BannerSeverity[]) {
      host.severity.set(severity);
      fixture.detectChanges();
      expect(banner().getAttribute('data-tone')).toBe(expected[severity]);
      expect(banner().querySelector('hw-icon')).not.toBeNull();
    }
  });

  it('emits the action and the dismissal', () => {
    const { host, root } = setup();
    (root.querySelector('hw-button button') as HTMLButtonElement).click();
    (root.querySelector('hw-icon-button button') as HTMLButtonElement).click();
    expect(host.actions()).toBe(1);
    expect(host.dismissals()).toBe(1);
  });
});

describe('NFR-504 hw-spinner, hw-skeleton, hw-empty-state', () => {
  it('announces a loading spinner as a status and hides a decorative one', () => {
    const { root } = setup();
    const spinners = root.querySelectorAll('hw-spinner .spinner');
    expect(spinners[0].getAttribute('role')).toBe('status');
    expect(spinners[0].textContent).toContain('Loading');
    expect(spinners[1].getAttribute('aria-hidden')).toBe('true');
    expect(spinners[1].getAttribute('role')).toBeNull();
  });

  it('hides the skeleton from assistive technology', () => {
    const { root } = setup();
    const skeleton = root.querySelector('hw-skeleton') as HTMLElement;
    expect(skeleton.getAttribute('aria-hidden')).toBe('true');
    expect(skeleton.getAttribute('data-shape')).toBe('tile');
  });

  it('shows the heading, message and projected actions of an empty state', () => {
    const { root } = setup();
    const empty = root.querySelector('hw-empty-state') as HTMLElement;
    expect(empty.querySelector('h2')?.textContent).toContain('No rooms yet');
    expect(empty.textContent).toContain('Ask a Home Assistant administrator');
    expect(empty.querySelector('button')?.textContent).toContain('Create room');
  });
});
