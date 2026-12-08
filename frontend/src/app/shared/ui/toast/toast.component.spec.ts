import { readFileSync } from 'node:fs';
import { TestBed } from '@angular/core/testing';
import { TOAST_INSET_PROPERTY, ToastHostComponent } from './toast-host.component';
import { ToastService } from './toast.service';

function setup() {
  const fixture = TestBed.createComponent(ToastHostComponent);
  fixture.detectChanges();
  const service = TestBed.inject(ToastService);
  const root = fixture.nativeElement as HTMLElement;
  const toasts = () => Array.from(root.querySelectorAll<HTMLElement>('.toast'));
  const refresh = () => fixture.detectChanges();
  return { fixture, service, root, toasts, refresh };
}

describe('IR-21 / FR-517 hw-toast-host', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  it('is a polite live region that exists before any toast is shown', () => {
    const { root } = setup();
    const region = root.querySelector('.host') as HTMLElement;
    expect(region.getAttribute('role')).toBe('status');
    expect(region.getAttribute('aria-live')).toBe('polite');
  });

  it('shows a toast with an icon and text, and removes it after the default 5 s', () => {
    const { service, toasts, refresh } = setup();
    service.show({ message: 'Not sent – Living room is still 21°', tone: 'alert' });
    refresh();
    expect(toasts().length).toBe(1);
    expect(toasts()[0].textContent).toContain('Not sent – Living room is still 21°');
    expect(toasts()[0].querySelector('hw-icon')).not.toBeNull();
    vi.advanceTimersByTime(4999);
    refresh();
    expect(toasts().length).toBe(1);
    vi.advanceTimersByTime(1);
    refresh();
    expect(toasts().length).toBe(0);
  });

  it('does not stack an identical toast: it restarts the timer instead', () => {
    const { service, toasts, refresh } = setup();
    const first = service.show({ message: 'Saved' });
    vi.advanceTimersByTime(4000);
    const second = service.show({ message: 'Saved' });
    refresh();
    expect(second).toBe(first);
    expect(toasts().length).toBe(1);
    vi.advanceTimersByTime(4000);
    refresh();
    expect(toasts().length).toBe(1);
  });

  it('IR-10: runs the action handler once and dismisses the toast ("Heating off · Undo")', () => {
    const { service, root, toasts, refresh } = setup();
    const undo = vi.fn();
    service.show({ message: 'Heating off', action: { label: 'Undo', handler: undo }, durationMs: 8000 });
    refresh();
    const button = root.querySelector('.toast hw-button button') as HTMLButtonElement;
    expect(button.textContent).toContain('Undo');
    button.click();
    refresh();
    expect(undo).toHaveBeenCalledTimes(1);
    expect(toasts().length).toBe(0);
  });

  it('can be dismissed with its close button', () => {
    const { service, root, toasts, refresh } = setup();
    service.show({ message: 'Saved' });
    refresh();
    (root.querySelector('.toast hw-icon-button button') as HTMLButtonElement).click();
    refresh();
    expect(toasts().length).toBe(0);
  });

  it('pauses the countdown while the pointer moves over it (or focus is inside) and resumes with the remaining time', () => {
    const { service, toasts, refresh } = setup();
    service.show({ message: 'Saved', durationMs: 5000 });
    refresh();
    vi.advanceTimersByTime(3000);
    toasts()[0].dispatchEvent(new Event('pointermove'));
    vi.advanceTimersByTime(10000);
    refresh();
    expect(toasts().length).toBe(1);
    toasts()[0].dispatchEvent(new Event('mouseleave'));
    vi.advanceTimersByTime(1999);
    refresh();
    expect(toasts().length).toBe(1);
    vi.advanceTimersByTime(1);
    refresh();
    expect(toasts().length).toBe(0);
  });

  it('IR-25 / KIT-BUG-2: a toast that appears under a resting pointer (mouseenter only) is not held, it times out', () => {
    const { service, toasts, refresh } = setup();
    service.show({ message: 'Saved', durationMs: 5000 });
    refresh();
    toasts()[0].dispatchEvent(new Event('mouseenter'));
    vi.advanceTimersByTime(5000);
    refresh();
    expect(toasts().length).toBe(0);
  });

  it('IR-25 / KIT-01: the toast row wraps and its message keeps a minimum width instead of one letter per line', () => {
    const css = readFileSync('src/app/shared/ui/toast/toast-host.component.less', 'utf8');
    expect(css).toMatch(/\.toast\s*\{[^}]*flex-wrap: wrap/);
    expect(css).toMatch(/\.message\s*\{[^}]*flex: 1 1 10rem[^}]*min-width: 0/);
  });

  it('IR-20 / KIT-BUG-3: publishes the height of the toast stack as --hw-toast-inset and removes it on destroy', () => {
    const callbacks: ResizeObserverCallback[] = [];
    vi.stubGlobal(
      'ResizeObserver',
      class {
        public constructor(callback: ResizeObserverCallback) {
          callbacks.push(callback);
        }

        public observe(): void {}
        public disconnect(): void {}
      },
    );
    try {
      const { fixture, root } = setup();
      TestBed.tick();
      const stack = root.querySelector('.host') as HTMLElement;
      Object.defineProperty(stack, 'offsetHeight', { value: 96, configurable: true });
      callbacks[0]([] as ResizeObserverEntry[], {} as ResizeObserver);
      expect(document.documentElement.style.getPropertyValue(TOAST_INSET_PROPERTY)).toBe('96px');
      fixture.destroy();
      expect(document.documentElement.style.getPropertyValue(TOAST_INSET_PROPERTY)).toBe('');
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it('IR-20 / KIT-BUG-3: the page reserves the toast inset below its content', () => {
    expect(readFileSync('src/app/app.component.less', 'utf8')).toContain('padding-bottom: var(--hw-toast-inset, 0px)');
  });

  it('keeps a toast with durationMs 0 until it is dismissed, and shows at most three', () => {
    const { service, toasts, refresh } = setup();
    const sticky = service.show({ message: 'Sticky', durationMs: 0 });
    vi.advanceTimersByTime(60000);
    refresh();
    expect(toasts().length).toBe(1);
    service.show({ message: 'One' });
    service.show({ message: 'Two' });
    service.show({ message: 'Three' });
    refresh();
    expect(toasts().length).toBe(3);
    expect(toasts().some(toast => toast.textContent?.includes('Sticky'))).toBe(false);
    service.dismiss(sticky);
  });
});

describe('toast enter/leave animation hooks', () => {
  beforeEach(() => vi.useFakeTimers());
  afterEach(() => vi.useRealTimers());

  // TestBed turns Angular's animate.enter/leave off (ANIMATIONS_DISABLED), so the classes are never applied at runtime
  // in jsdom; assert the template wiring and keyframes instead, and that dismissal still removes the toast at once.
  it('wires animate.enter / animate.leave to classes that have keyframes', () => {
    const html = readFileSync('src/app/shared/ui/toast/toast-host.component.html', 'utf8');
    const less = readFileSync('src/app/shared/ui/toast/toast-host.component.less', 'utf8');
    expect(html).toContain('animate.enter="toast-enter"');
    expect(html).toContain('animate.leave="toast-leave"');
    expect(less).toContain('.toast-enter');
    expect(less).toContain('.toast-leave');
  });

  it('removes a dismissed toast from the DOM', () => {
    const fixture = TestBed.createComponent(ToastHostComponent);
    fixture.detectChanges();
    const service = TestBed.inject(ToastService);
    const toast = service.show({ message: 'Saved' });
    fixture.detectChanges();
    service.dismiss(toast);
    fixture.detectChanges();
    expect((fixture.nativeElement as HTMLElement).querySelectorAll('.toast').length).toBe(0);
  });
});
