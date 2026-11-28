import { DestroyRef, Signal, inject, signal } from '@angular/core';

// A signal of the current time, refreshed every `intervalMs`, for "left" and "last reading … ago" texts. Call it in an
// injection context; the timer stops when the component is destroyed.
export function injectNow(intervalMs = 30_000): Signal<number> {
  const now = signal(Date.now());
  const handle = setInterval(() => now.set(Date.now()), intervalMs);
  inject(DestroyRef).onDestroy(() => clearInterval(handle));
  return now.asReadonly();
}
