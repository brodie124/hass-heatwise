import { ChangeDetectionStrategy, Component, input } from '@angular/core';

export type SkeletonShape = 'line' | 'block' | 'circle' | 'tile';

// Placeholder of the eventual content's shape while data loads (05 § UI states: skeleton tiles when there is
// no cache). Purely visual: hidden from assistive technology; the page announces loading elsewhere.
@Component({
  selector: 'hw-skeleton',
  changeDetection: ChangeDetectionStrategy.OnPush,
  templateUrl: './skeleton.component.html',
  styleUrl: './skeleton.component.less',
  host: {
    'aria-hidden': 'true',
    '[attr.data-shape]': 'shape()',
    '[style.width]': 'width()',
    '[style.height]': 'height()',
  },
})
export class SkeletonComponent {
  public readonly shape = input<SkeletonShape>('line');
  public readonly width = input<string | null>(null);
  public readonly height = input<string | null>(null);
}
