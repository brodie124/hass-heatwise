import { ChangeDetectionStrategy, Component } from '@angular/core';

// A form field with an action button beside it (for example "Split at" + Split): the button's box sits on the same
// line as the field's control box, whatever the label wraps to and whether a hint or error is shown below. At narrow
// container widths (< 24rem, i.e. phones at 200 % text) the action drops below the field at full width.
//
//   <hw-field-action-row>
//     <hw-form-field label="Split at" hint="…"> <hw-select hwFormControl … /> </hw-form-field>
//     <hw-button hwFieldAction variant="secondary" (click)="split()">Split</hw-button>
//   </hw-field-action-row>
//
// The field must be an `hw-form-field` (it becomes a subgrid of this row); the action is any one element carrying
// the `hwFieldAction` attribute. IR-20: both stay >= 48 px; IR-25: nothing truncates or overflows.
@Component({
  selector: 'hw-field-action-row',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './field-action-row.component.html',
  styleUrl: './field-action-row.component.less',
})
export class FieldActionRowComponent {}
