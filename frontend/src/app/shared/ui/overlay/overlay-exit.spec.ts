import { DialogRef } from '@angular/cdk/dialog';
import { Observable } from 'rxjs';
import { EXIT_FALLBACK_MS, enableExitAnimation } from './overlay-exit';

interface Fake {
  ref: DialogRef<unknown, unknown>;
  element: HTMLElement;
  backdrop: HTMLElement;
  original: ReturnType<typeof vi.fn>;
}

const closings = new WeakMap<object, Observable<void>>();
const closingOf = (ref: object): Observable<void> => closings.get(ref) as Observable<void>;

function makeFake(): Fake {
  const element = document.createElement('div');
  const backdrop = document.createElement('div');
  backdrop.className = 'cdk-overlay-backdrop cdk-overlay-backdrop-showing';
  document.body.append(element);
  const original = vi.fn();
  const ref = {
    close: original,
    _canClose: () => true,
    containerInstance: { _elementRef: { nativeElement: element } },
    overlayRef: { hostElement: element, backdropElement: backdrop },
  } as unknown as DialogRef<unknown, unknown>;
  // enableExitAnimation binds the original close, so keep the spy reachable.
  closings.set(ref, enableExitAnimation(ref));
  return { ref, element, backdrop, original };
}

function stubReducedMotion(reduce: boolean): void {
  vi.stubGlobal('matchMedia', () => ({ matches: reduce }));
  // jsdom's window is globalThis here, so the stub is what the helper sees.
}

describe('enableExitAnimation', () => {
  let style: HTMLStyleElement;

  beforeEach(() => {
    vi.useFakeTimers();
    style = document.createElement('style');
    style.textContent = '.hw-overlay-closing { animation: test-out 150ms forwards; }';
    document.head.append(style);
    stubReducedMotion(false);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    style.remove();
    document.body.replaceChildren();
  });

  it('plays the exit first and closes after animationend', () => {
    const { ref, element, backdrop, original } = makeFake();
    ref.close('x');
    expect(original).not.toHaveBeenCalled();
    expect(element.classList.contains('hw-overlay-closing')).toBe(true);
    expect(backdrop.classList.contains('cdk-overlay-backdrop-showing')).toBe(false);

    element.dispatchEvent(new Event('animationend'));
    expect(original).toHaveBeenCalledExactlyOnceWith('x', undefined);
  });

  it('emits closing when the exit starts, before the original close', () => {
    const { ref, original } = makeFake();
    const seen: boolean[] = [];
    closingOf(ref).subscribe(() => seen.push(original.mock.calls.length === 0));
    ref.close();
    expect(seen).toEqual([
      true,
    ]);
  });

  it('falls back to a timeout when animationend never fires', () => {
    const { ref, original } = makeFake();
    ref.close();
    vi.advanceTimersByTime(EXIT_FALLBACK_MS - 1);
    expect(original).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(original).toHaveBeenCalledTimes(1);
  });

  it('closes immediately under reduced motion', () => {
    stubReducedMotion(true);
    const { ref, element, original } = makeFake();
    ref.close('r');
    expect(original).toHaveBeenCalledExactlyOnceWith('r', undefined);
    expect(element.classList.contains('hw-overlay-closing')).toBe(false);
  });

  it('closes immediately when no exit animation is defined', () => {
    style.remove();
    const { ref, original } = makeFake();
    ref.close();
    expect(original).toHaveBeenCalledTimes(1);
  });

  it('ignores a second close during the exit', () => {
    const { ref, element, original } = makeFake();
    ref.close('first');
    ref.close('second');
    element.dispatchEvent(new Event('animationend'));
    vi.advanceTimersByTime(EXIT_FALLBACK_MS * 2);
    expect(original).toHaveBeenCalledExactlyOnceWith('first', undefined);
  });
});
