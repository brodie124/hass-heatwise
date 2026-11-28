import { ChangeDetectionStrategy, Component, input } from '@angular/core';
import { RoomEditorComponent } from '../room-editor/room-editor.component';

// S-06 Room editor (edit, and the restore view of an archived room), `/settings/rooms/:id` (admin, unsaved-changes
// guard). The editor body is shared with the create page.
@Component({
  selector: 'hw-room-editor-page',
  imports: [
    RoomEditorComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<hw-room-editor [roomId]="id()" [unsavedChangesKey]="unsavedChangesKey" />`,
})
export class RoomEditorPageComponent {
  // Bound from the route parameter `:id` (router withComponentInputBinding).
  public readonly id = input<string>('');

  // Key used with UnsavedChangesService.setDirty(...) so the unsaved-changes guard (NAV-09) can ask.
  public get unsavedChangesKey(): string {
    return `room-editor:${this.id()}`;
  }
}
