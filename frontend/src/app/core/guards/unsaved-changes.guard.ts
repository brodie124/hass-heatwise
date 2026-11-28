import { DOCUMENT } from '@angular/common';
import { Injectable, inject } from '@angular/core';
import { CanDeactivateFn } from '@angular/router';
import { DialogService } from '../../shared/ui';
import { UnsavedChangesService } from '../navigation/unsaved-changes.service';
import { STRINGS } from '../strings/strings';

// A routed screen that can hold unsaved edits implements this (the schedule editor, the room editor) and keeps
// the registry key in sync with `UnsavedChangesService.setDirty(key, dirty)`.
export interface HasUnsavedChanges {
  readonly unsavedChangesKey: string;
}

// NAV-09 / IR-11: leaving with unsaved changes asks "Discard changes?"; the destructive button is never the
// default focus (DialogService.confirmAsync guarantees that).
export const unsavedChangesGuard: CanDeactivateFn<HasUnsavedChanges> = async component => {
  const unsaved = inject(UnsavedChangesService);
  if (!unsaved.isDirty(component.unsavedChangesKey)) {
    return true;
  }
  const strings = inject(STRINGS).common;
  const confirmed = await inject(DialogService).confirmAsync({
    title: strings.discardChangesTitle,
    message: strings.discardChangesMessage,
    confirmLabel: strings.discard,
    cancelLabel: strings.keepEditing,
    destructive: true,
  });
  if (confirmed) {
    unsaved.setDirty(component.unsavedChangesKey, false);
  }
  return confirmed;
};

// NAV-09: the same guard on `beforeunload` (reload or tab close). Started once by the app shell.
@Injectable({ providedIn: 'root' })
export class BeforeUnloadGuard {
  private readonly _document = inject(DOCUMENT);
  private readonly _unsaved = inject(UnsavedChangesService);

  public start(): void {
    this._document.defaultView?.addEventListener('beforeunload', event => {
      if (this._unsaved.hasUnsavedChanges()) {
        event.preventDefault();
      }
    });
  }
}
