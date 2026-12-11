/**
 * Layout guard for the app shell (UX issue 1, IR-25, NFR-505): nothing overflows horizontally, nothing important
 * is clipped, every control is inside the viewport and large enough. Component object over a Page.
 *
 * The probe lists *problems* (empty list = layout fine) so a failure says exactly which element is wrong.
 */
import { type Locator, type Page } from '@playwright/test';

export interface LayoutProblem {
  kind: 'page-overflow' | 'outside-viewport' | 'clipped-text' | 'small-target' | 'broken-word';
  element: string;
  detail: string;
}

export class LayoutProbe {
  constructor(readonly page: Page) {}

  /**
   * Checks everything currently visible. `minTarget` is the smallest accepted button/link box (NFR-502 / IR-20: 44 px).
   */
  async problems(options: { minTarget?: number; scope?: Locator } = {}): Promise<LayoutProblem[]> {
    const minTarget = options.minTarget ?? 43.5;
    const scope = options.scope ? await options.scope.elementHandle() : null;
    return this.page.evaluate(
      ({ minTarget: min, scopeEl }) => {
        const problems: { kind: 'page-overflow' | 'outside-viewport' | 'clipped-text' | 'small-target' | 'broken-word'; element: string; detail: string }[] = [];
        const root: ParentNode = (scopeEl as unknown as Element | null) ?? document;
        const vw = document.documentElement.clientWidth;
        const label = (el: Element): string => {
          const text = (el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
          const aria = el.getAttribute('aria-label');
          return `<${el.tagName.toLowerCase()}${aria ? ` aria-label="${aria}"` : ''}>${text ? ` "${text}"` : ''}`;
        };
        const visible = (el: Element): boolean => {
          const rect = el.getBoundingClientRect();
          if (rect.width === 0 || rect.height === 0) return false;
          const style = getComputedStyle(el);
          return style.visibility !== 'hidden' && style.display !== 'none';
        };
        if (document.documentElement.scrollWidth > vw + 0.5) {
          problems.push({ kind: 'page-overflow', element: 'html', detail: `scrollWidth ${document.documentElement.scrollWidth} > ${vw}` });
        }
        for (const el of root.querySelectorAll('*')) {
          if (!visible(el)) continue;
          const rect = el.getBoundingClientRect();
          const style = getComputedStyle(el);
          // visually-hidden helpers and elements deliberately clipped to 1 px are not content
          if (rect.width <= 1 || rect.height <= 1) continue;
          if (rect.left < -0.5 || rect.right > vw + 0.5) {
            problems.push({ kind: 'outside-viewport', element: label(el), detail: `x ${rect.left.toFixed(0)}..${rect.right.toFixed(0)} of ${vw}` });
          }
          const clipsX = ['hidden', 'clip'].includes(style.overflowX) || style.textOverflow === 'ellipsis';
          if (clipsX && el.scrollWidth > el.clientWidth + 1 && (el.textContent ?? '').trim() !== '') {
            problems.push({ kind: 'clipped-text', element: label(el), detail: `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}` });
          }
          const clipsY = ['hidden', 'clip'].includes(style.overflowY) && style.display !== 'inline';
          if (clipsY && el.scrollHeight > el.clientHeight + 1 && (el.textContent ?? '').trim() !== '' && !el.matches('html, body')) {
            problems.push({ kind: 'clipped-text', element: label(el), detail: `scrollHeight ${el.scrollHeight} > clientHeight ${el.clientHeight}` });
          }
          if (el.matches('button, a[href], [role="button"], [role="link"], input, select')) {
            // A visually small control may have a larger hit area through padding; measure the border box.
            if (rect.width + 0.5 < min || rect.height + 0.5 < min) {
              problems.push({ kind: 'small-target', element: label(el), detail: `${rect.width.toFixed(0)}x${rect.height.toFixed(0)} < ${min}` });
            }
          }
        }
        // A word split across lines means its box is squeezed far below what the text needs (e.g. a toast whose
        // message got one letter of width at 200 % text).
        const walker = document.createTreeWalker(root instanceof Document ? root.body : (root as Node), NodeFilter.SHOW_TEXT);
        for (let node = walker.nextNode(); node; node = walker.nextNode()) {
          const parent = node.parentElement;
          if (!parent || !visible(parent) || ['SCRIPT', 'STYLE'].includes(parent.tagName)) continue;
          const text = node.textContent ?? '';
          for (const match of text.matchAll(/[A-Za-z]{3,}/g)) {
            const range = document.createRange();
            range.setStart(node, match.index ?? 0);
            range.setEnd(node, (match.index ?? 0) + match[0].length);
            const tops = new Set([...range.getClientRects()].map((r) => Math.round(r.top / 4)));
            if (tops.size > 1) problems.push({ kind: 'broken-word', element: label(parent), detail: `"${match[0]}" is split over ${tops.size} lines` });
          }
        }
        return problems;
      },
      { minTarget, scopeEl: scope },
    );
  }
}
