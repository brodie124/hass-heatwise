/**
 * Layout probes for the mobile-layout guard (UX issue 1, IR-20, IR-25): nothing overflows the viewport, nothing
 * important is clipped, interactive elements are at least 44 x 44 CSS px (design system v1.1, IR-20). Pure geometry read from the rendered page.
 */
import type { Locator, Page } from '@playwright/test';

export interface LayoutIssue {
  kind: 'beyond-viewport' | 'clipped-text' | 'small-target' | 'broken-word';
  element: string;
  detail: string;
}

export interface LayoutOptions {
  /** CSS selector of the region to inspect (default: the whole page body). */
  within?: string;
  /** Also require interactive elements to be at least 44 x 44 (IR-20). Default true. */
  tapTargets?: boolean;
}

/** Page-level horizontal overflow: the document must not scroll sideways. */
export async function documentOverflows(page: Page): Promise<{ scrollWidth: number; clientWidth: number }> {
  return page.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    clientWidth: document.documentElement.clientWidth,
  }));
}

/** Collects layout issues of the visible elements inside a region. Runs in the page. */
export async function layoutIssues(page: Page, options: LayoutOptions = {}): Promise<LayoutIssue[]> {
  return page.evaluate(
    ({ within, tapTargets }) => {
      const root = within === undefined ? document.body : document.querySelector(within);
      if (root === null) return [{ kind: 'beyond-viewport' as const, element: String(within), detail: 'region not found' }];
      const vw = document.documentElement.clientWidth;
      const issues: { kind: 'beyond-viewport' | 'clipped-text' | 'small-target' | 'broken-word'; element: string; detail: string }[] = [];
      const name = (el: Element): string => {
        const text = (el.getAttribute('aria-label') ?? el.textContent ?? '').trim().replace(/\s+/g, ' ').slice(0, 40);
        return `${el.tagName.toLowerCase()}${el.className && typeof el.className === 'string' ? '.' + el.className.split(' ')[0] : ''} "${text}"`;
      };
      const visible = (el: Element): boolean => {
        const style = getComputedStyle(el);
        if (style.display === 'none' || style.visibility === 'hidden') return false;
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      };
      for (const el of Array.from(root.querySelectorAll('*'))) {
        if (!visible(el)) continue;
        if (el.closest('[class*="visually-hidden"], .hw-scroll-x')) continue;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 1 && rect.height <= 1) continue; // screen-reader-only text
        // the dial's own SVG arc and decorative parts are inside their box by construction
        if (rect.right > vw + 0.5 || rect.left < -0.5) {
          issues.push({ kind: 'beyond-viewport', element: name(el), detail: `left ${rect.left.toFixed(1)} right ${rect.right.toFixed(1)} viewport ${vw}` });
        }
        const style = getComputedStyle(el);
        const clips = ['hidden', 'clip'].includes(style.overflowX);
        if (clips && el.scrollWidth > el.clientWidth + 1 && el.textContent?.trim() && !el.matches('.head > .name, h1.title')) {
          issues.push({ kind: 'clipped-text', element: name(el), detail: `scrollWidth ${el.scrollWidth} > clientWidth ${el.clientWidth}` });
        }
        // A room card's name truncates by design (the full name is in the card's accessible name); anything else must not.
        if (style.textOverflow === 'ellipsis' && el.scrollWidth > el.clientWidth + 1 && !el.matches('.head > .name')) {
          issues.push({ kind: 'clipped-text', element: name(el), detail: 'text-overflow: ellipsis' });
        }
        if (tapTargets && el.matches('button, a[href], [role="slider"], [role="radio"]')) {
          if (rect.width < 43.5 || rect.height < 43.5) {
            issues.push({ kind: 'small-target', element: name(el), detail: `${rect.width.toFixed(1)} x ${rect.height.toFixed(1)}` });
          }
        }
      }
      // A word that wraps in the middle ("Sched" / "ule") is a layout failure: a word range spans two line boxes.
      const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
      for (let node = walker.nextNode(); node !== null; node = walker.nextNode()) {
        const parent = node.parentElement;
        if (parent === null || !visible(parent) || parent.closest('[class*="visually-hidden"], svg')) continue;
        const text = node.textContent ?? '';
        for (const match of text.matchAll(/[\p{L}\p{N}.°]{3,}/gu)) {
          const range = document.createRange();
          range.setStart(node, match.index ?? 0);
          range.setEnd(node, (match.index ?? 0) + match[0].length);
          const lines = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
          if (lines.size > 1) issues.push({ kind: 'broken-word', element: name(parent), detail: `"${match[0]}" wraps mid-word` });
        }
      }
      return issues;
    },
    { within: options.within, tapTargets: options.tapTargets ?? true },
  );
}

export interface Box {
  x: number;
  y: number;
  width: number;
  height: number;
}

export async function boxOf(locator: Locator): Promise<Box> {
  const box = await locator.boundingBox();
  if (box === null) throw new Error('element has no box (not visible)');
  return box;
}

export function overlaps(a: Box, b: Box): boolean {
  return a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;
}

export function contains(outer: Box, inner: Box, slack = 1): boolean {
  return (
    inner.x >= outer.x - slack &&
    inner.y >= outer.y - slack &&
    inner.x + inner.width <= outer.x + outer.width + slack &&
    inner.y + inner.height <= outer.y + outer.height + slack
  );
}
