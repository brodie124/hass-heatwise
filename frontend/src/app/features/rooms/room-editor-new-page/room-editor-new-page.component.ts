import { ChangeDetectionStrategy, Component } from '@angular/core';
import { RoomEditorComponent } from '../room-editor/room-editor.component';

// S-06 Room editor (create), `/settings/rooms/new` (admin, unsaved-changes guard). The editor body is shared with the
// edit page; a new-thermostat prompt may have pre-filled it (RoomEditorSeedService).
@Component({
  selector: 'hw-room-editor-new-page',
  imports: [
    RoomEditorComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  template: `<hw-room-editor [roomId]="null" [unsavedChangesKey]="unsavedChangesKey" />`,
})
export class RoomEditorNewPageComponent {
  // Key used with UnsavedChangesService.setDirty(...) so the unsaved-changes guard (NAV-09) can ask.
  public readonly unsavedChangesKey = 'room-editor-new-page';
}
