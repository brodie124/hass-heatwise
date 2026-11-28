import { Injectable, computed, signal } from '@angular/core';

// Registry of screens with unsaved edits (the schedule editor, room editor). Feeds the unsaved-changes guard
// (NAV-09), the beforeunload prompt and the deferral of the "updated" reload (SW-09, 11 rule 5).
@Injectable({ providedIn: 'root' })
export class UnsavedChangesService {
  private readonly _dirty = signal<ReadonlySet<string>>(new Set<string>());

  public readonly hasUnsavedChanges = computed(() => this._dirty().size > 0);

  // `key` identifies the editor (for example 'schedule:<roomId>'); call with false when saved or discarded.
  public setDirty(key: string, dirty: boolean): void {
    const next = new Set(this._dirty());
    if (dirty) {
      next.add(key);
    } else {
      next.delete(key);
    }
    this._dirty.set(next);
  }

  public isDirty(key: string): boolean {
    return this._dirty().has(key);
  }
}
