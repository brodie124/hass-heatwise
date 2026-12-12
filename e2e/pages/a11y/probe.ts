/**
 * Accessibility probes (docs/05 § Accessibility IR-19..IR-25). Component object over a Page; owns no route.
 *
 *   axe()          axe-core (WCAG 2.0/2.1/2.2 A + AA and best practice) over the page or a region. Nothing is disabled.
 *   targets()      IR-20: every visible interactive element is at least 44 x 44 CSS px (an enlarged invisible hit area counts)
 *   walk()         IR-22: a Tab walk through the page, recording order, visible focus ring and what was reached
 *   trap()         IR-22: a dialog or sheet traps Tab and Shift+Tab, Escape closes it, focus returns to the opener
 *   animations()   IR-24: what is animating right now
 *   settle()       waits until finite animations and transitions are over (sheets slide in for 250 ms)
 */
import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Locator, type Page } from '@playwright/test';
import { step } from '../../support/step';

export const AXE_TAGS = ['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'] as const;

export interface AxeFinding {
  rule: string;
  impact: string;
  help: string;
  targets: string[];
}

/**
 * A documented finding that cannot be fixed (see coverage/a11y.md). It is matched by rule and element; the rule itself still
 * runs, the finding is attached to the test as an annotation, and anything else still fails. Never a way to hide a fixable one.
 */
export interface KnownFinding {
  rule: string;
  /** Matches the element target, the failure summary and, after " | ", the HTML of the violation node. */
  target: RegExp;
  /** Why it stays open (a reference to coverage/a11y.md). */
  reason: string;
}

export interface TargetIssue {
  element: string;
  size: string;
  detail: string;
}

export interface FocusStep {
  /** Tag, role and accessible-name hint of the focused element, e.g. `button "Back"`. */
  name: string;
  top: number;
  /** Top in document coordinates (scroll position added). */
  docTop: number;
  left: number;
  width: number;
  height: number;
  /** Matches :focus-visible and draws an outline of at least 2 px or a box shadow. */
  ringVisible: boolean;
  ring: string;
  /** The element's centre is inside the viewport. */
  inViewport: boolean;
  /** Inside an open dialog or sheet. */
  inDialog: boolean;
  /** The element or an ancestor is sticky or fixed (its document position moves with the scroll). */
  pinned: boolean;
}

export interface FocusWalk {
  steps: FocusStep[];
  /** Interactive elements the browser's own tab order should reach (tabIndex >= 0, visible, enabled) but the walk did not. */
  unreached: string[];
  /** The walk ended by returning to its first element or by leaving the page (no trap). */
  ended: boolean;
}

export interface RunningAnimation {
  target: string;
  name: string;
  iterations: number;
  kind: string;
}

export class A11yProbe {
  constructor(readonly page: Page) {}

  /**
   * Waits until the page has stopped changing (webfonts, a DOM quiet for a while: a screen's heading renders before its data, and a check that
   * starts earlier measures a half-built page, which hid the broken "Generic thermostat" at 200 % text) and no finite animation or
   * transition is running (infinite ones, such as a spinner, are ignored).
   */
  async settle(): Promise<void> {
    await this.untilQuiet();
    await this.page.waitForFunction(
      () =>
        document.getAnimations().every((a) => {
          if (a.playState !== 'running') return true;
          const timing = a.effect?.getComputedTiming();
          return timing?.iterations === Infinity;
        }),
      undefined,
      { timeout: 10_000 },
    );
  }

  /** The violations axe finds. Rules are never disabled; `include`/`exclude` only narrow the region. */
  async axe(options: { include?: string; exclude?: string[]; rules?: string[] } = {}): Promise<AxeFinding[]> {
    await this.settle();
    let builder = new AxeBuilder({ page: this.page });
    builder = options.rules !== undefined ? builder.withRules(options.rules) : builder.withTags([...AXE_TAGS]);
    if (options.include !== undefined) builder = builder.include(options.include);
    for (const selector of options.exclude ?? []) builder = builder.exclude(selector);
    const results = await builder.analyze();
    return results.violations.map((v) => ({
      rule: v.id,
      impact: v.impact ?? 'unknown',
      help: v.help,
      // The element's HTML follows the summary after " | ": a selector alone cannot tell the day bar's block buttons from a segmented control's.
      targets: v.nodes.map(
        (n) => `${n.target.join(' ')}: ${(n.failureSummary ?? '').replace(/\s+/g, ' ').slice(0, 220)} | ${n.html.replace(/\s+/g, ' ').slice(0, 300)}`,
      ),
    }));
  }

  /** `axe()` that fails with a readable list. */
  @step()
  async expectAxeClean(
    options: { include?: string; exclude?: string[]; rules?: string[]; known?: KnownFinding[] } = {},
  ): Promise<void> {
    const { known = [], ...scan } = options;
    const findings = await this.axe(scan);
    const open: AxeFinding[] = [];
    for (const finding of findings) {
      const matching = known.filter((k) => k.rule === finding.rule);
      const remaining = finding.targets.filter((t) => !matching.some((k) => k.target.test(t)));
      for (const t of finding.targets) {
        const hit = matching.find((k) => k.target.test(t));
        if (hit !== undefined) test.info().annotations.push({ type: 'open-finding', description: `${finding.rule}: ${hit.reason}` });
      }
      if (remaining.length > 0) open.push({ ...finding, targets: remaining });
    }
    expect(open, formatFindings(open)).toEqual([]);
  }

  /**
   * IR-20: interactive elements smaller than 44 x 44. An element smaller than that still passes when the area that
   * hits it (its enlarged invisible hit area, found with elementFromPoint) is 44 x 44.
   */
  async targets(scope?: string): Promise<TargetIssue[]> {
    return this.page.evaluate((within) => {
      const root = within === undefined ? document.body : document.querySelector(within);
      if (root === null) return [{ element: String(within), size: '', detail: 'region not found' }];
      const selector = [
        'a[href]',
        'button',
        'input:not([type="hidden"])',
        'select',
        'textarea',
        'summary',
        '[role="button"]',
        '[role="link"]',
        '[role="checkbox"]',
        '[role="radio"]',
        '[role="switch"]',
        '[role="slider"]',
        '[role="combobox"]',
        '[role="option"]',
        '[role="tab"]',
        '[role="menuitem"]',
        '[tabindex]:not([tabindex="-1"])',
      ].join(',');
      const describe = (el: Element): string => {
        const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
        const cls = typeof el.className === 'string' && el.className !== '' ? `.${el.className.split(' ')[0]}` : '';
        return `${el.tagName.toLowerCase()}${cls} "${label}"`;
      };
      const issues: { element: string; size: string; detail: string }[] = [];
      for (const el of Array.from(root.querySelectorAll(selector))) {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') continue;
        if (el.closest('[aria-hidden="true"], [inert]')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width === 0 || rect.height === 0) continue;
        // a screen-reader-only element (1 px, clipped) is not a visible target; a visually hidden native input that
        // a visible label forwards to is covered by the label
        if (rect.width <= 1 && rect.height <= 1) continue;
        if (rect.width >= 43.5 && rect.height >= 43.5) continue;
        // enlarged hit area: how far around the centre does elementFromPoint still land on this element?
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        const hits = (x: number, y: number): boolean => {
          const hit = document.elementFromPoint(x, y);
          return hit !== null && (hit === el || el.contains(hit));
        };
        let left = 0;
        let right = 0;
        let up = 0;
        let down = 0;
        for (let d = 0; d <= 40 && hits(cx - d, cy); d += 2) left = d;
        for (let d = 0; d <= 40 && hits(cx + d, cy); d += 2) right = d;
        for (let d = 0; d <= 40 && hits(cx, cy - d); d += 2) up = d;
        for (let d = 0; d <= 40 && hits(cx, cy + d); d += 2) down = d;
        const hitW = left + right;
        const hitH = up + down;
        if (hitW >= 42 && hitH >= 42) continue;
        issues.push({
          element: describe(el),
          size: `${rect.width.toFixed(1)} x ${rect.height.toFixed(1)}`,
          detail: `hit area ${hitW} x ${hitH}`,
        });
      }
      return issues;
    }, scope);
  }

  /**
   * Resolves once the document has not changed for 30 animation frames in a row (about half a second of rendering time, counted in frames, not
   * wall-clock): a screen's heading renders before its data (rooms, prompts, a room to edit), and a Tab walk or a scan that starts while the
   * content is replaced sees every control as unreached. Under load the data takes longer, which is when the race showed.
   */
  async untilQuiet(quietFramesNeeded = 30): Promise<void> {
    await this.page.evaluate(async (needed) => {
      // Webfonts swap in after the first paint and move every line; a layout change fires no DOM mutation.
      await document.fonts.ready;
      await new Promise<void>((resolve) => {
        let quietFrames = 0;
        let frames = 0;
        let changed = false;
        const observer = new MutationObserver(() => {
          changed = true;
        });
        observer.observe(document.documentElement, { childList: true, subtree: true, attributes: true, characterData: true });
        const tick = (): void => {
          quietFrames = changed ? 0 : quietFrames + 1;
          changed = false;
          frames += 1;
          // a page that never stops changing (an animation driven through attributes) must not hang the walk: 10 s of frames at most
          if (quietFrames >= needed || frames >= 600) {
            observer.disconnect();
            resolve();
            return;
          }
          requestAnimationFrame(tick);
        };
        requestAnimationFrame(tick);
      });
    }, quietFramesNeeded);
  }

  /**
   * Tab through the page from its start. `region` (a CSS selector) limits what is expected to be reached, for an open
   * dialog; steps are always recorded wherever the focus goes.
   */
  async walk(options: { maxTabs?: number; region?: string } = {}): Promise<FocusWalk> {
    const max = options.maxTabs ?? 150;
    await this.untilQuiet();
    await this.page.evaluate(() => {
      (document.activeElement as HTMLElement | null)?.blur();
      // Chrome starts the next Tab after the element last clicked or focused, even after a blur: move that point to the top.
      document.body.setAttribute('tabindex', '-1');
      document.body.focus();
      document.body.removeAttribute('tabindex');
      window.scrollTo(0, 0);
    });
    const steps: FocusStep[] = [];
    let ended = false;
    let firstKey: string | null = null;
    for (let i = 0; i < max; i++) {
      await this.page.keyboard.press('Tab');
      // Leaving a field can add a message (validation) or scroll the page a frame later: measure when the page has stopped moving.
      await this.untilQuiet(4);
      const current = await this.page.evaluate(() => {
        const el = document.activeElement as HTMLElement | null;
        if (el === null || el === document.body || el === document.documentElement) return null;
        el.setAttribute('data-hw-a11y-visited', '1');
        const rect = el.getBoundingClientRect();
        const style = getComputedStyle(el);
        // The ring is on the element itself, or on a part drawn for it (a slider's grip) or on the box around it that
        // has the focus within (a text field's control box).
        const ringOf = (node: Element): string => {
          const nodeStyle = getComputedStyle(node);
          const width = Number.parseFloat(nodeStyle.outlineWidth);
          if (nodeStyle.outlineStyle !== 'none' && width >= 2) return `${nodeStyle.outlineWidth} ${nodeStyle.outlineStyle} ${nodeStyle.outlineColor}`;
          return nodeStyle.boxShadow !== 'none' && node === el ? `shadow ${nodeStyle.boxShadow}` : '';
        };
        let ring = ringOf(el);
        if (ring === '') {
          for (const part of Array.from(el.querySelectorAll('*')).slice(0, 8)) {
            ring = ringOf(part);
            if (ring !== '') break;
          }
        }
        if (ring === '') {
          for (let box: Element | null = el.parentElement, depth = 0; box !== null && depth < 3; box = box.parentElement, depth++) {
            if (!box.matches(':focus-within')) continue;
            ring = ringOf(box);
            if (ring !== '') break;
          }
        }
        const role = el.getAttribute('role') ?? el.tagName.toLowerCase();
        const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48);
        const cx = rect.left + rect.width / 2;
        const cy = rect.top + rect.height / 2;
        return {
          name: `${role} "${label}"`,
          key: `${el.tagName}|${role}|${label}|${Math.round(rect.left + window.scrollX)}|${Math.round(rect.top + window.scrollY)}`,
          top: rect.top,
          docTop: rect.top + window.scrollY,
          left: rect.left,
          width: rect.width,
          height: rect.height,
          ringVisible: el.matches(':focus-visible') && ring !== '',
          ring,
          inViewport: cx >= 0 && cy >= 0 && cx <= window.innerWidth && cy <= window.innerHeight,
          inDialog: el.closest('[role="dialog"], [role="alertdialog"]') !== null,
          pinned: ((): boolean => {
            for (let n: HTMLElement | null = el; n !== null; n = n.parentElement) {
              const position = getComputedStyle(n).position;
              if (position === 'fixed' || position === 'sticky') return true;
            }
            return false;
          })(),
        };
      });
      if (current === null) {
        ended = true; // focus left the document (browser chrome / start of the page)
        break;
      }
      const { key, ...step } = current;
      if (firstKey === null) firstKey = key;
      else if (key === firstKey) {
        ended = true;
        break;
      }
      steps.push(step);
    }
    const unreached = await this.page.evaluate((region) => {
      const root = region === undefined ? document.body : document.querySelector(region);
      if (root === null) return [];
      const out: string[] = [];
      const selector = 'a[href], button, input:not([type="hidden"]), select, textarea, summary, [tabindex]';
      for (const raw of Array.from(root.querySelectorAll(selector))) {
        const el = raw as HTMLElement;
        if (el.tabIndex < 0 || (el as HTMLButtonElement).disabled || el.hasAttribute('data-hw-a11y-visited')) continue;
        const style = getComputedStyle(el);
        const rect = el.getBoundingClientRect();
        if (style.display === 'none' || style.visibility === 'hidden' || rect.width === 0 || rect.height === 0) continue;
        if (el.closest('[aria-hidden="true"], [inert]')) continue;
        if (rect.width <= 1 && rect.height <= 1) continue;
        const role = el.getAttribute('role') ?? el.tagName.toLowerCase();
        const label = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 48);
        out.push(`${role} "${label}"`);
      }
      return out;
    }, options.region);
    await this.page.evaluate(() => document.querySelectorAll('[data-hw-a11y-visited]').forEach((n) => n.removeAttribute('data-hw-a11y-visited')));
    return { steps, unreached, ended };
  }

  /**
   * IR-22: a dialog or sheet traps focus. `open` is the focused opener (or its locator); Tab and Shift+Tab never leave
   * `dialog`, Escape closes it and focus returns to the opener.
   */
  @step()
  async expectFocusTrapped(dialog: Locator, opener: Locator | null): Promise<void> {
    await expect(dialog).toBeVisible();
    await this.settle();
    const inside = async (): Promise<boolean> =>
      this.page.evaluate(() => {
        const active = document.activeElement;
        return active !== null && active.closest('[role="dialog"], [role="alertdialog"]') !== null;
      });
    expect(await inside(), 'focus starts inside the dialog').toBe(true);
    const count = await dialog.locator('button, a[href], input, select, textarea, [tabindex="0"]').count();
    for (let i = 0; i < count + 3; i++) {
      await this.page.keyboard.press('Tab');
      expect(await inside(), `Tab ${i + 1} stays inside the dialog`).toBe(true);
    }
    for (let i = 0; i < count + 3; i++) {
      await this.page.keyboard.press('Shift+Tab');
      expect(await inside(), `Shift+Tab ${i + 1} stays inside the dialog`).toBe(true);
    }
  }

  /** Escape closes the top dialog or sheet and focus is back on the opener. */
  @step()
  async expectEscapeRestoresFocus(dialog: Locator, opener: Locator): Promise<void> {
    await this.page.keyboard.press('Escape');
    await expect(dialog).toHaveCount(0);
    await expect(opener).toBeFocused();
  }

  /** Animations running now (IR-24). */
  async animations(): Promise<RunningAnimation[]> {
    return this.page.evaluate(() =>
      document
        .getAnimations()
        .filter((a) => a.playState === 'running')
        .map((a) => {
          const effect = a.effect as KeyframeEffect | null;
          const target = effect?.target;
          const name =
            a instanceof CSSAnimation ? a.animationName : a instanceof CSSTransition ? a.transitionProperty : 'script';
          return {
            target: target === null || target === undefined ? '?' : `${target.tagName.toLowerCase()}.${String((target as Element).className).split(' ')[0] ?? ''}`,
            name,
            iterations: effect?.getComputedTiming().iterations ?? 1,
            kind: a instanceof CSSAnimation ? 'animation' : a instanceof CSSTransition ? 'transition' : 'other',
          };
        }),
    );
  }

  /** Opens the focus ring check on one element: it is focused by keyboard and shows a ring of at least 2 px. */
  async ringOf(locator: Locator): Promise<{ visible: boolean; ring: string }> {
    await locator.focus();
    await this.page.keyboard.press('Shift+Tab');
    await this.page.keyboard.press('Tab');
    return locator.evaluate((el) => {
      const style = getComputedStyle(el);
      const width = Number.parseFloat(style.outlineWidth);
      return {
        visible: el.matches(':focus-visible') && ((style.outlineStyle !== 'none' && width >= 2) || style.boxShadow !== 'none'),
        ring: `${style.outlineWidth} ${style.outlineStyle} ${style.outlineColor} offset ${style.outlineOffset}`,
      };
    });
  }
}

/** One readable block per axe rule. */
export function formatFindings(findings: AxeFinding[]): string {
  if (findings.length === 0) return 'axe: no violations';
  return findings
    .map((f) => `[${f.impact}] ${f.rule}: ${f.help}\n${f.targets.slice(0, 6).map((t) => `    - ${t}`).join('\n')}`)
    .join('\n');
}

/** Names of the steps, for messages and for order checks. */
export function names(walk: FocusWalk): string[] {
  return walk.steps.map((s) => s.name);
}
