import { Injectable, signal } from '@angular/core';
import { Tone } from '../ui-types';

export interface ToastAction {
  label: string;
  handler: () => void;
}

export interface ToastOptions {
  message: string;
  tone?: Tone;
  // For example "Undo" on "Heating off" (IR-10).
  action?: ToastAction;
  // 0 keeps the toast until it is dismissed. Default 5000.
  durationMs?: number;
}

export interface Toast {
  id: number;
  message: string;
  tone: Tone;
  action: ToastAction | null;
  durationMs: number;
}

interface Timer {
  handle: ReturnType<typeof setTimeout> | null;
  remainingMs: number;
  startedAt: number;
}

export const DEFAULT_TOAST_MS = 5000;
const MAX_VISIBLE = 3;

@Injectable({ providedIn: 'root' })
export class ToastService {
  private readonly _toasts = signal<Toast[]>([]);
  private readonly _timers = new Map<number, Timer>();
  private _nextId = 1;

  public readonly toasts = this._toasts.asReadonly();

  // A toast identical to a visible one (same message, tone and no action) only restarts that toast's timer, so a
  // repeated failure does not stack copies (IR-21: one polite announcement).
  public show(options: ToastOptions): number {
    const tone = options.tone ?? 'neutral';
    const action = options.action ?? null;
    const duplicate = action
      ? undefined
      : this._toasts().find(toast => toast.message === options.message && toast.tone === tone && !toast.action);
    if (duplicate) {
      this.startTimer(duplicate.id, duplicate.durationMs);
      return duplicate.id;
    }

    const toast: Toast = {
      id: this._nextId++,
      message: options.message,
      tone,
      action,
      durationMs: options.durationMs ?? DEFAULT_TOAST_MS,
    };
    const next = [
      ...this._toasts(),
      toast,
    ];
    while (next.length > MAX_VISIBLE) {
      const dropped = next.shift();
      if (dropped)
        this.clearTimer(dropped.id);
    }

    this._toasts.set(next);
    this.startTimer(toast.id, toast.durationMs);
    return toast.id;
  }

  public dismiss(id: number): void {
    this.clearTimer(id);
    this._timers.delete(id);
    this._toasts.update(toasts => toasts.filter(toast => toast.id !== id));
  }

  public runAction(id: number): void {
    const toast = this._toasts().find(candidate => candidate.id === id);
    this.dismiss(id);
    toast?.action?.handler();
  }

  // Hover and focus pause the countdown so a toast is never removed while it is being read or used.
  public pause(id: number): void {
    const timer = this._timers.get(id);
    if (!timer?.handle)
      return;

    clearTimeout(timer.handle);
    timer.handle = null;
    timer.remainingMs = Math.max(0, timer.remainingMs - (Date.now() - timer.startedAt));
  }

  public resume(id: number): void {
    const timer = this._timers.get(id);
    if (!timer || timer.handle || timer.remainingMs <= 0)
      return;

    this.startTimer(id, timer.remainingMs);
  }

  private startTimer(id: number, durationMs: number): void {
    this.clearTimer(id);
    if (durationMs <= 0)
      return;

    const handle = setTimeout(() => this.dismiss(id), durationMs);
    this._timers.set(id, { handle, remainingMs: durationMs, startedAt: Date.now() });
  }

  private clearTimer(id: number): void {
    const timer = this._timers.get(id);
    if (timer?.handle)
      clearTimeout(timer.handle);

    this._timers.delete(id);
  }
}
