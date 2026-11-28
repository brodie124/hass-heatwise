import { ChangeDetectionStrategy, Component } from '@angular/core';

// The button row at the end of a bottom sheet or dialog: the same button size and gap everywhere, primary last, wrapping
// at 360 px instead of overflowing. Above 26rem the buttons sit in one row at the end of the bar; below it (phones, 200 %
// text) they stack full width with the primary action on top (IR-20 48 px targets, IR-25).
//
//   <hw-sheet-action-bar>
//     <hw-button hwActionStart variant="text">Delete</hw-button>     <!-- optional: pinned to the start -->
//     <hw-button variant="secondary">Cancel</hw-button>
//     <hw-button>Save</hw-button>                                      <!-- primary: last -->
//   </hw-sheet-action-bar>
@Component({
  selector: 'hw-sheet-action-bar',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './sheet-action-bar.component.html',
  styleUrl: './sheet-action-bar.component.less',
})
export class SheetActionBarComponent {}
