import { readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { routes } from '../app.routes';
import { APP_PATHS } from '../core/navigation/app-paths';
import { Route } from '@angular/router';

// Static audit of the source tree (p17). These are the rules that no screen spec can see because they are about
// what is absent: no unsafe HTML, no HA frontend, no third-party requests, no P2/P3/Backlog UI, no per-screen copies
// of the kit's generic controls. They read the real files, so a violation fails here with its path.

const SRC = 'src';

function walk(dir: string): string[] {
  const files: string[] = [];
  for (const name of readdirSync(dir)) {
    const path = join(dir, name);
    if (statSync(path).isDirectory())
      files.push(...walk(path));
    else
      files.push(path);
  }
  return files;
}

const ALL_FILES = walk(SRC).map(path => relative('.', path).split(sep).join('/'));
const isSpec = (path: string): boolean => path.endsWith('.spec.ts') || path.includes('/testing/');
const PRODUCTION = ALL_FILES.filter(path => !isSpec(path) && /\.(ts|html|less)$/.test(path));
const read = (path: string): string => readFileSync(path, 'utf8');

// Lines of code only: whole-line comments are dropped (the rules say what must not be *used*, comments may name it).
function codeLines(path: string): { line: number; text: string }[] {
  return read(path)
    .split(/\r?\n/)
    .map((text, index) => ({ line: index + 1, text }))
    .filter(({ text }) => {
      const trimmed = text.trim();
      return !(trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*'));
    });
}

function find(files: readonly string[], pattern: RegExp): string[] {
  const hits: string[] = [];
  for (const path of files) {
    for (const { line, text } of codeLines(path)) {
      if (pattern.test(text))
        hits.push(`${path}:${line}: ${text.trim()}`);
    }
  }
  return hits;
}

const inFolder =
  (folder: string) =>
    (path: string): boolean =>
      path.startsWith(`${SRC}/app/${folder}/`);
const FEATURE_AND_SHELL = PRODUCTION.filter(
  path => inFolder('features')(path) || inFolder('shell')(path) || path === 'src/app/app.component.html',
);

describe('TC-05 / AUTH-07 / NFR-513: user text is only ever rendered as text', () => {
  it('uses no innerHTML, outerHTML, bypassSecurityTrust*, DomSanitizer, insertAdjacentHTML, document.write or eval', () => {
    const pattern =
      /innerHTML|outerHTML|bypassSecurityTrust|DomSanitizer|insertAdjacentHTML|document\.write|\beval\(|new Function\(|\bsrcdoc\b|trustAs/;
    expect(find(PRODUCTION, pattern)).toEqual([]);
  });
});

describe('DF-01 / NFR-514: only the integration subscription is used', () => {
  it('never subscribes to all entity states, services or HA config', () => {
    expect(
      find(PRODUCTION, /subscribe_entities|subscribeEntities|subscribeConfig|subscribeServices|subscribe_events/),
    ).toEqual([]);
  });

  it('opens a subscription in exactly one place, and it is heatwise/subscribe', () => {
    const callers = PRODUCTION.filter(path => /subscribeMessage[<(]/.test(read(path)));
    expect(callers).toEqual([
      'src/app/core/connection/connection.service.ts',
    ]);
    expect(read(callers[0])).toContain("type: 'heatwise/subscribe'");
  });
});

describe('TC-03 / NFR-509: no third-party network requests', () => {
  it('has no http(s) URL in production code except the SVG namespace', () => {
    // The one allowed URL is the My Home Assistant redirect that S-08 opens as a link (the user navigates; the app
    // makes no request).
    const allowed = 'https://my.home-assistant.io/redirect/config_flow_start/';
    const urls = find(PRODUCTION, /https?:\/\//).filter(
      hit => !hit.includes('www.w3.org/') && !hit.includes(allowed),
    );
    expect(urls).toEqual([]);
  });

  it('loads no web font, CDN script or stylesheet from index.html or the styles', () => {
    const index = read('src/index.html');
    expect(index).not.toMatch(/(src|href)=["']https?:/i);
    expect(
      find(
        PRODUCTION.filter(path => path.endsWith('.less')),
        /@import\s+url\(|fonts\.(googleapis|gstatic)/,
      ),
    ).toEqual([]);
  });

  it('declares font-family with the system stack only', () => {
    expect(read('src/styles/_tokens.less')).toContain('--hw-font: -apple-system');
    expect(
      find(
        PRODUCTION.filter(path => path.endsWith('.less')),
        /@font-face/,
      ),
    ).toEqual([]);
  });
});

describe('TC-01 / NFR-507 / NFR-515 / FR-504: no HA frontend, no lazy routes, no SSR', () => {
  it('uses no HA styles, variables, elements or the HA token key', () => {
    const pattern =
      /--primary-color|--secondary-text-color|--ha-|--mdc-|--paper-|<ha-|ha-card|hass-tokens|hassTokens|home-assistant-frontend/;
    expect(find(PRODUCTION, pattern)).toEqual([]);
  });

  it('depends on home-assistant-js-websocket as its only HA runtime dependency, and not on a component library', () => {
    const manifest = JSON.parse(read('package.json')) as { dependencies: Record<string, string> };
    const dependencies = Object.keys(manifest.dependencies).sort();
    expect(dependencies.filter(name => /home-assistant|^@ha\/|^ha-/.test(name))).toEqual([
      'home-assistant-js-websocket',
    ]);
    expect(
      dependencies.filter(name =>
        /primeng|primeflex|@angular\/material|@angular\/service-worker|@angular\/ssr|@angular\/platform-server/.test(
          name,
        ),
      ),
    ).toEqual([]);
  });

  it('has only eager routes (no loadComponent, loadChildren or @defer)', () => {
    expect(find(PRODUCTION, /loadComponent|loadChildren|@defer/)).toEqual([]);
  });
});

describe('IR-24 / NFR-504: reduced motion', () => {
  it('neutralises every animation and transition under prefers-reduced-motion in the global base styles', () => {
    const base = read('src/styles/_base.less');
    const block = /@media \(prefers-reduced-motion: reduce\) \{[\s\S]*?\n\}/.exec(base)?.[0] ?? '';
    expect(block).toContain('animation-duration: 0.001ms !important');
    expect(block).toContain('animation-iteration-count: 1 !important');
    expect(block).toContain('transition-duration: 0.001ms !important');
    expect(block).toContain('scroll-behavior: auto !important');
  });

  it('starts no scripted animation or smooth scrolling', () => {
    expect(
      find(
        PRODUCTION.filter(path => path.endsWith('.ts')),
        /\.animate\(|behavior:\s*'smooth'|scroll-behavior:\s*smooth|requestAnimationFrame/,
      ),
    ).toEqual([]);
    expect(
      find(
        PRODUCTION.filter(path => path.endsWith('.less')),
        /scroll-behavior:\s*smooth/,
      ),
    ).toEqual([]);
  });

  it('never animates infinitely outside a prefers-reduced-motion: no-preference block or the global neutraliser', () => {
    // Infinite animations: progress bar, spinner and skeleton shimmer. Each declares itself inside no-preference.
    for (const path of PRODUCTION.filter(file => file.endsWith('.less'))) {
      const source = read(path);
      if (!/animation:[^;]*infinite/.test(source))
        continue;

      for (const match of source.matchAll(/animation:[^;]*infinite/g)) {
        const before = source.slice(0, match.index);
        const lastMedia = before.lastIndexOf('@media (prefers-reduced-motion: no-preference)');
        expect(lastMedia, `${path} must keep its infinite animation under no-preference`).toBeGreaterThanOrEqual(0);
      }
    }
  });
});

describe('IR-25 / NFR-505: 200 % text size', () => {
  const lessFiles = PRODUCTION.filter(path => path.endsWith('.less') || path.endsWith('.ts'));

  it('sizes text in rem, never px', () => {
    expect(find(lessFiles, /font-size:\s*[0-9.]+px/)).toEqual([]);
  });

  it('gives nothing that holds text a fixed pixel height or max-height (min-height only)', () => {
    // 1px is the visually-hidden helper; 3 px is the progress line; everything else scales with the root size.
    const fixed = find(lessFiles, /(^|[^-])(height|max-height):\s*([0-9.]+)px/).filter(hit => {
      const value = Number(/:\s*([0-9.]+)px/.exec(hit)?.[1]);
      return value > 4;
    });
    expect(fixed).toEqual([]);
  });

  it('keeps the 44 px tap size a token in px (a target, not text)', () => {
    expect(read('src/styles/_tokens.less')).toContain('--hw-tap: 44px;');
  });
});

describe('IR-20 / NFR-502: every kit control reserves a 44 px target', () => {
  const kitControls = [
    'button/button.component.less',
    'button/icon-button.component.less',
    'link-button/link-button.component.less',
    'chip/chip.component.less',
    'stepped-slider/stepped-slider.component.less',
    'toggle/toggle.component.less',
    'checkbox/checkbox.component.less',
    'segmented-control/segmented-control.component.less',
    'select/select.component.less',
    'text-field/text-field.component.less',
    'list-row/list-row.component.less',
    'tile/tile.component.less',
    'banner/banner.component.less',
    'toast/toast-host.component.less',
    'stepper/stepper.component.less',
  ];

  it.each(kitControls)('%s uses --hw-tap', file => {
    const source = read(`src/app/shared/ui/${file}`);
    // The stepper has no target of its own: its − / + are icon buttons.
    if (file.startsWith('stepper/'))
      expect(read('src/app/shared/ui/stepper/stepper.component.html')).toContain('hw-icon-button');
    else
      expect(source).toMatch(/var\(--hw-tap\)/);
  });
});

describe('design decision: generic UI comes from the shared kit', () => {
  const templates = FEATURE_AND_SHELL.filter(path => path.endsWith('.html') || path.endsWith('.ts'));

  it('has no raw <input>, <select>, <textarea>, <dialog> or <a> in the screens (kit components wrap them)', () => {
    expect(find(templates, /<(input|select|textarea|dialog|a)(\s|>|$)/)).toEqual([]);
  });

  it('has no raw <button> in the screens except the schedule bar, periods list and week rows (domain widgets, 05 S-03)', () => {
    const hits = find(templates, /<button(\s|>|$)/);
    expect(hits.map(hit => hit.split(':')[0]).sort()).toEqual([
      'src/app/features/schedule/boundary-strip/boundary-strip.component.html',
      'src/app/features/schedule/boundary-strip/boundary-strip.component.html',
      'src/app/features/schedule/day-bar/day-bar.component.html',
      'src/app/features/schedule/day-bar/day-bar.component.html',
      'src/app/features/schedule/period-list/period-list.component.html',
      'src/app/features/schedule/week-overview/week-overview.component.html',
    ]);
  });

  it('declares no generic widget roles in the screens (dialog, switch, radio, listbox, tab, menu, progressbar)', () => {
    expect(
      find(
        templates,
        /role="(dialog|alertdialog|switch|radio|radiogroup|listbox|option|tab|tablist|menu|menuitem|progressbar|checkbox)"/,
      ),
    ).toEqual([]);
  });

  it('imports no CDK overlay, dialog or listbox outside the kit', () => {
    const outside = PRODUCTION.filter(path => !path.startsWith('src/app/shared/ui/'));
    expect(find(outside, /@angular\/cdk\/(overlay|dialog|listbox|menu|portal|a11y|bidi)/)).toEqual([]);
  });

  it('opens dialogs and sheets only through the kit services', () => {
    const outside = PRODUCTION.filter(path => !path.startsWith('src/app/shared/ui/') && path.endsWith('.ts'));
    expect(find(outside, /\b(inject|Inject)\(\s*(Dialog|Overlay)\b|new Overlay/)).toEqual([]);
  });

  it('styles no generic control class in a screen stylesheet (button, chip, toggle, switch, badge, modal, toast)', () => {
    const screenStyles = FEATURE_AND_SHELL.filter(path => path.endsWith('.less'));
    expect(
      find(
        screenStyles,
        /^\s*(button|input|select|textarea|\.chip|\.pill|\.toggle|\.switch|\.badge|\.modal|\.toast|\.spinner)\s*[,{:.]/,
      ),
    ).toEqual([
      // The orphaned boundary strip (kept only for split-control.spec.ts) has its own <button> (see above).
      expect.stringContaining('boundary-strip.component.less'),
      expect.stringContaining('boundary-strip.component.less'),
    ]);
  });
});

describe('FR-521 / FR-539 / FR-540 / FR-537 / FR-538 / FR-511: no P2, P3 or Backlog UI leaks into the MVP', () => {
  function flatten(table: readonly Route[], prefix = ''): string[] {
    return table.flatMap(route => {
      const path = [
        prefix,
        route.path ?? '',
      ].filter(part => part !== '').join('/');
      return [
        path,
        ...flatten(route.children ?? [], path),
      ];
    });
  }

  it('has no route for history, devices, pairing, the fallback editor or preheat (presence is S-05d, ADR-021)', () => {
    const paths = [
      ...flatten(routes),
      ...Object.values(APP_PATHS).filter((value): value is string => typeof value === 'string'),
    ];
    expect(paths.filter(path => /history|device|pair|fallback|preheat|window/i.test(path))).toEqual([]);
  });

  it('shows no window, preheat, pairing, history or Boost-all text in a template (Away and presence are built)', () => {
    const html = FEATURE_AND_SHELL.filter(path => path.endsWith('.html'));
    const stringRefs = /\bs\.[A-Za-z0-9_.]*(pair|preheat|windowOpen|boostAll|fallback|history)/i;
    expect(find(html, stringRefs)).toEqual([]);
    expect(find(html, /\b(preheat)\b/i).filter(hit => !hit.includes('aria-'))).toEqual([]);
  });

  it('wraps no P2, P3 or Backlog command and never sends the fallback schedule kind', () => {
    const api = [
      'src/app/core/api/heatwise-api.service.ts',
    ];
    expect(
      find(api, /heatwise\/devices|boost\/start_all|schedules\/copy_to_rooms|events\/list|kind:\s*'fallback'/),
    ).toEqual([]);
  });

  it('offers Home, Away and Off as global modes and no always-revert policy', () => {
    const settable = find([
      'src/app/core/api/models/common.ts',
    ], /SettableGlobalMode\s*=\s*'home'\s*\|\s*'away'\s*\|\s*'off'/);
    expect(settable).toHaveLength(1);
    expect(
      find(PRODUCTION, /always_revert/).filter(
        hit => !hit.includes('policy-form') && !hit.includes('settings-model'),
      ),
    ).toEqual([]);
  });
});

describe('FR-531 / IR-18: user-facing strings are externalised', () => {
  // Templates (files and inline) must contain no literal English: text comes from the STRINGS token. Unit symbols
  // ("°C") are not words and are allowed.
  function templateOf(path: string): string | null {
    const source = read(path);
    if (path.endsWith('.html'))
      return source;

    return /template:\s*`([\s\S]*?)`/.exec(source)?.[1] ?? null;
  }

  it('has no literal text node and no literal label, heading, title, placeholder, aria-label or message attribute', () => {
    const offenders: string[] = [];
    // index.html only carries the product name in <title> (PWA-02); route titles come from the strings.
    for (const path of PRODUCTION.filter(file => file !== 'src/index.html' && /.(html|ts)$/.test(file))) {
      const template = templateOf(path);
      if (template === null)
        continue;

      const stripped = template
        .replace(/<!--[\s\S]*?-->/g, '')
        .replace(/\{\{[\s\S]*?\}\}/g, '')
        .replace(/@[a-z]+\s*(\([^)]*\))?\s*\{/g, '');
      for (const match of stripped.matchAll(/>([^<>{}@]*[A-Za-z][^<>{}@]*)</g)) {
        const text = match[1].trim();
        if (text !== '')
          offenders.push(`${path}: text "${text}"`);
      }
      for (const match of stripped.matchAll(
        /\s(label|heading|title|placeholder|aria-label|alt|message|hint|subtitle)="([^"{]*[A-Za-z][^"]*)"/g,
      ))
        offenders.push(`${path}: ${match[1]}="${match[2]}"`);
    }
    expect(offenders).toEqual([]);
  });
});
