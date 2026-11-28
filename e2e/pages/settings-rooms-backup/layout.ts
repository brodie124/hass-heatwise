/**
 * Mobile layout guard (UX issue 1, IR-25): at 360/390/412 px and at 200 % text nothing overflows, nothing
 * important is clipped, words are not broken mid-word and controls stay inside the viewport.
 *
 * Runs in the page and returns a list of human-readable offenders; an empty list means "fine".
 */
import { expect, type Page } from '@playwright/test';

export async function layoutProblems(page: Page, scope = 'main'): Promise<string[]> {
  return page.evaluate((scopeSelector) => {
    const root = document.querySelector(scopeSelector) ?? document.body;
    const problems: string[] = [];
    const vw = document.documentElement.clientWidth;
    const describe = (el: Element): string => {
      const text = (el.textContent ?? '').replace(/\s+/g, ' ').trim().slice(0, 40);
      const label = el.getAttribute('aria-label');
      return `<${el.tagName.toLowerCase()}${label ? ` aria-label="${label}"` : ''}>${text ? ` "${text}"` : ''}`;
    };
    const visible = (el: Element): boolean => {
      const r = el.getBoundingClientRect();
      const style = getComputedStyle(el);
      return r.width > 0 && r.height > 0 && style.visibility !== 'hidden' && style.display !== 'none';
    };

    // 1. No horizontal scroll of the page.
    if (document.documentElement.scrollWidth > vw + 1) {
      problems.push(`page scrolls horizontally (scrollWidth ${document.documentElement.scrollWidth} > ${vw})`);
    }

    // 2. Every control is completely inside the viewport width.
    const controls = root.querySelectorAll(
      'button, a[href], input:not([type=file]), select, textarea, [role=combobox], [role=checkbox], [role=switch], [role=radio], [role=slider]',
    );
    for (const el of Array.from(controls)) {
      if (!visible(el)) continue;
      const r = el.getBoundingClientRect();
      if (r.left < -0.5 || r.right > vw + 0.5) {
        problems.push(`control outside the viewport: ${describe(el)} (${Math.round(r.left)}..${Math.round(r.right)} of ${vw})`);
      }
    }

    // 3. Clipped content: an element that hides its overflow while its content is wider than its box.
    for (const el of Array.from(root.querySelectorAll('*'))) {
      if (!visible(el) || el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') continue; // a field scrolls its own text
      const style = getComputedStyle(el);
      const clips = ['hidden', 'clip'].includes(style.overflowX);
      const ellipsis = style.textOverflow === 'ellipsis';
      if ((clips || ellipsis) && el.scrollWidth > el.clientWidth + 1 && el.clientWidth > 2) {
        problems.push(`clipped content: ${describe(el)} (${el.scrollWidth} > ${el.clientWidth})`);
      }
    }

    // 4. Words broken across lines (a text node without spaces that needs more than one line box).
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = (node.textContent ?? '').trim();
      const parent = node.parentElement;
      // Short plain words must never break ("Merge", "Ignore", "System"). A long word ("Appearance", a URL) may
      // break at 200 % text on a 360 px phone: that is wrapping, not loss.
      if (!parent || text.length < 3 || text.length > 7 || /[\s\d.:/_@-]/.test(text) || !visible(parent)) continue;
      const range = document.createRange();
      range.selectNodeContents(node);
      const lines = new Set(Array.from(range.getClientRects()).map((r) => Math.round(r.top)));
      if (lines.size > 1) problems.push(`word broken across lines: "${text}" in ${describe(parent)}`);
    }

    // 5. Squeezed text: a text-bearing element narrower than three characters wide is a column of single letters.
    for (const el of Array.from(root.querySelectorAll('h1, h2, h3, a, button, label, p, dt, dd'))) {
      if (!visible(el)) continue;
      const text = (el.textContent ?? '').trim();
      if (text.length < 6) continue;
      const fontSize = parseFloat(getComputedStyle(el).fontSize);
      const r = el.getBoundingClientRect();
      if (r.width < fontSize * 4 && r.height > fontSize * 3) {
        problems.push(`text squeezed into a narrow column: ${describe(el)} (${Math.round(r.width)}x${Math.round(r.height)})`);
      }
    }
    return problems;
  }, scope);
}

/** Asserts the screen currently shown is laid out cleanly at this project's viewport and text size. */
/** `scope` limits the element checks to one region (the page-level scroll check always runs). */
export async function expectCleanLayout(page: Page, screen: string, scope = 'main'): Promise<void> {
  const problems = await layoutProblems(page, scope);
  expect(problems, `${screen}: layout problems at ${page.viewportSize()?.width}px`).toEqual([]);
}
