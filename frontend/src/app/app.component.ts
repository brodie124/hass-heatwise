import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RouterOutlet } from '@angular/router';
import { NotSetUpComponent } from './features/setup/not-set-up/not-set-up.component';
import { StartingComponent } from './features/setup/starting/starting.component';
import { STRINGS } from './core/strings/strings';
import { UiStateService } from './core/ui-state/ui-state.service';
import { BannerSlotComponent } from './shell/banner-slot/banner-slot.component';
import { SignedOutComponent } from './shell/signed-out/signed-out.component';
import { SplashComponent } from './shell/splash/splash.component';
import { ProgressBarComponent, ToastHostComponent } from './shared/ui';

// App shell: one banner slot, the routed screen (dimmed while the data is not live), and the toast host.
// Session states that replace the screen: Booting (splash), SignedOut, NotSetUp (S-08) and Starting.
@Component({
  selector: 'hw-root',
  imports: [
    BannerSlotComponent,
    NotSetUpComponent,
    ProgressBarComponent,
    RouterOutlet,
    SignedOutComponent,
    SplashComponent,
    StartingComponent,
    ToastHostComponent,
  ],
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './app.component.html',
  styleUrl: './app.component.less',
})
export class AppComponent {
  protected readonly ui = inject(UiStateService);
  protected readonly s = inject(STRINGS).shell;
}
