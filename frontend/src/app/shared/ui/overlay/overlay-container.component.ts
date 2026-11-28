import { CdkDialogContainer } from '@angular/cdk/dialog';
import { CdkPortalOutlet } from '@angular/cdk/portal';
import { ChangeDetectionStrategy, Component, ViewEncapsulation } from '@angular/core';

// Container used by DialogService and BottomSheetService. It reuses the CDK dialog container (focus trap, aria
// attributes, focus restore) and adds the kit's surface styling, which has to be global (encapsulation none)
// because the container is rendered in the CDK overlay container, outside any component's view.
@Component({
  selector: 'hw-overlay-container',
  imports: [
    CdkPortalOutlet,
  ],
  // The CDK container this extends is Default-strategy: portal content is attached imperatively, outside OnPush's reach.
  // eslint-disable-next-line @angular-eslint/prefer-on-push-component-change-detection
  changeDetection: ChangeDetectionStrategy.Default,
  encapsulation: ViewEncapsulation.None,
  template: '<ng-template cdkPortalOutlet />',
  styleUrl: './overlay-container.component.less',
  host: {
    class: 'hw-overlay-container',
  },
})
export class OverlayContainerComponent extends CdkDialogContainer {}
