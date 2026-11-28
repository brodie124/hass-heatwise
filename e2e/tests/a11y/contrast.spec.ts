import { expect, test } from '../../fixtures/a11y';
import { PendingScenes } from '../../pages/a11y/pending';

interface Pair {
  what: string;
  ratio: number;
  min: number;
}

/**
 * @feature Contrast of text, icons and control boundaries (IR-19, NFR-501)
 * The design tokens as the browser resolves them, in both themes, and the rendered pending state at both ends of its pulse.
 * Text on screens (every tile tone, banners, dimmed content) is covered by axe's color-contrast in axe-screens.spec.ts and
 * axe-states.spec.ts.
 */
test.describe('Contrast', { tag: '@e2e' }, () => {
  /**
   * @scenario The tokens in both themes
   * @given the running app, forced into each theme
   * @then body text keeps 4.5:1 on every surface and tint, state colours 3:1 as icons and numerals on their tint, control
   *       borders and the focus ring 3:1, and every pending tone at both ends of its pulse keeps text 4.5:1 and the numeral 3:1
   */
  test(
    'Design tokens in light and dark: text 4.5:1, numerals, icons, borders and focus 3:1, pending at both pulse ends (IR-19, NFR-501)',
    { tag: '@critical' },
    async ({ adminPage }, testInfo) => {
      // Viewport- and scheme-independent: the test forces both themes itself, so it runs once (desktop-light).
      test.skip(testInfo.project.name !== 'desktop-light', 'tokens are viewport-independent and both themes are forced inside the test');
      await adminPage.goto('/heatwise/');
      const pairs = await adminPage.evaluate(() => {
        const probe = document.createElement('span');
        document.body.append(probe);
        const rgb = (css: string): [number, number, number] => {
          probe.style.color = '';
          probe.style.color = css;
          const computed = getComputedStyle(probe).color;
          const srgb = /color\(srgb ([\d.]+) ([\d.]+) ([\d.]+)/.exec(computed);
          if (srgb) return [Number(srgb[1]) * 255, Number(srgb[2]) * 255, Number(srgb[3]) * 255];
          const plain = /rgba?\(([\d.]+)[ ,]+([\d.]+)[ ,]+([\d.]+)/.exec(computed);
          if (!plain) throw new Error(`cannot read ${css} -> ${computed}`);
          return [Number(plain[1]), Number(plain[2]), Number(plain[3])];
        };
        const lum = ([r, g, b]: [number, number, number]): number => {
          const channel = (v: number): number => {
            const x = v / 255;
            return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
          };
          return 0.2126 * channel(r) + 0.7152 * channel(g) + 0.0722 * channel(b);
        };
        const ratio = (a: [number, number, number], b: [number, number, number]): number => {
          const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
          return (hi! + 0.05) / (lo! + 0.05);
        };
        const out: { what: string; ratio: number; min: number }[] = [];
        const check = (theme: string, what: string, fg: string, bg: string, min: number): void => {
          out.push({ what: `${theme}: ${what}`, ratio: ratio(rgb(fg), rgb(bg)), min });
        };
        const tones = ['heat', 'cool', 'comfort', 'off', 'manual', 'alert', 'stale'];
        for (const theme of ['light', 'dark']) {
          document.documentElement.dataset['theme'] = theme;
          const surfaces = ['bg', 'surface', 'surface-2'].map((n) => `var(--hw-${n})`);
          for (const surface of surfaces) {
            check(theme, `text on ${surface}`, 'var(--hw-text)', surface, 4.5);
            check(theme, `muted text on ${surface}`, 'var(--hw-text-muted)', surface, 4.5);
            check(theme, `border on ${surface}`, 'var(--hw-border)', surface, 3);
            check(theme, `focus ring on ${surface}`, 'var(--hw-focus)', surface, 3);
          }
          // dimmed (stale opacity) muted text over the page background and a surface
          for (const surface of ['bg', 'surface']) {
            const mutedDimmed = `color-mix(in srgb, var(--hw-text-muted) calc(var(--hw-stale-opacity) * 100%), var(--hw-${surface}))`;
            check(theme, `dimmed muted text on ${surface}`, mutedDimmed, `var(--hw-${surface})`, 4.5);
            const textDimmed = `color-mix(in srgb, var(--hw-text) calc(var(--hw-stale-opacity) * 100%), var(--hw-${surface}))`;
            check(theme, `dimmed text on ${surface}`, textDimmed, `var(--hw-${surface})`, 4.5);
          }
          for (const tone of tones) {
            check(theme, `text on the ${tone} tint`, 'var(--hw-text)', `var(--hw-tint-${tone})`, 4.5);
            check(theme, `muted text on the ${tone} tint`, 'var(--hw-text-muted)', `var(--hw-tint-${tone})`, 4.5);
            check(theme, `${tone} numeral and glyph on its tint`, `var(--hw-${tone})`, `var(--hw-tint-${tone})`, 3);
            check(theme, `${tone} as an icon on the surface`, `var(--hw-${tone})`, 'var(--hw-surface)', 3);
            check(theme, `${tone} as text on the page`, `var(--hw-${tone})`, 'var(--hw-bg)', 4.5);
            // pending: the dulled tone on the tint at both ends of the pulse
            for (const mix of ['var(--hw-pending-mix-low)', 'var(--hw-pending-mix-high)']) {
              const tint = `color-mix(in srgb, var(--hw-pending-${tone}) ${mix}, var(--hw-surface))`;
              check(theme, `pending ${tone}: text on the tint (${mix})`, 'var(--hw-text)', tint, 4.5);
              check(theme, `pending ${tone}: numeral on the tint (${mix})`, `var(--hw-pending-${tone})`, tint, 3);
            }
          }
          for (const solid of ['alert', 'manual']) check(theme, `on-solid text on the ${solid} fill`, 'var(--hw-on-solid)', `var(--hw-${solid})`, 4.5);
        }
        probe.remove();
        delete document.documentElement.dataset['theme'];
        return out;
      });
      const failing = (pairs as Pair[]).filter((p) => p.ratio < p.min).map((p) => `${p.what}: ${p.ratio.toFixed(2)}:1 < ${p.min}:1`);
      expect(failing, `${pairs.length} pairs checked`).toEqual([]);
    },
  );

  /**
   * @scenario The rendered pending state
   * @given a command whose result is held
   * @when the pulse is frozen at its lowest and at its highest mix
   * @then axe's color-contrast finds no violation on Home (mode control) and on Room detail (dial)
   */
  test('Pending state rendered: the mode control and the dial keep their contrast at both ends of the pulse (IR-19, IR-06, NFR-501)', { tag: '@critical' }, async ({ adminPage, ha, ids, probe }) => {
    const scenes = new PendingScenes(adminPage);
    const a11y = probe(adminPage);
    const atPulse = async (ms: number): Promise<void> => {
      await adminPage.evaluate((time) => {
        for (const animation of document.getAnimations()) {
          animation.pause();
          animation.currentTime = time;
        }
      }, ms);
    };
    const mode = await scenes.modeControl();
    try {
      for (const ms of [0, 1400]) {
        await atPulse(ms);
        expect(await a11y.axe({ rules: ['color-contrast'] }), `mode control pending at ${ms} ms`).toEqual([]);
      }
    } finally {
      mode.tap.release();
      await ha.ws.heatwise('mode/set', { mode: 'home' });
    }

    const dial = await scenes.dial('Study', ids.Study);
    try {
      for (const ms of [0, 1400]) {
        await atPulse(ms);
        expect(await a11y.axe({ rules: ['color-contrast'] }), `dial pending at ${ms} ms`).toEqual([]);
      }
    } finally {
      dial.tap.release();
      await ha.ws.heatwise('rooms/override/resume', { room_id: ids.Study });
    }
  });
});
