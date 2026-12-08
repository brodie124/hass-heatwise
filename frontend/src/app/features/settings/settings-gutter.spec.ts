import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const FEATURES = 'src/app/features';

function lessFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) {
      return lessFiles(path);
    }
    return entry.name.endsWith('.less') ? [
      path,
    ] : [];
  });
}

// IR-25: every routed screen shares one width, from `.hw-screen` (styles/_layout.less). A screen that set its own
// max-width or side padding came out a few pixels wider or narrower than its neighbours, so the content jumped sideways
// when moving between them (Manage rooms vs Settings), and full-bleed rows (`.hw-bleed`) overflowed when the padding
// was not exactly --hw-gutter.
describe('IR-25 screens share one width', () => {
  it('.hw-screen caps at --hw-content-max and pads by the page gutter', () => {
    const css = readFileSync('src/styles/_layout.less', 'utf8');
    const rule = css.match(/\.hw-screen\s*\{([^}]*)\}/)?.[1] ?? '';
    expect(rule).toContain('max-width: var(--hw-content-max)');
    expect(rule).toContain('padding-inline: var(--hw-gutter)');
  });

  it.each(lessFiles(FEATURES))('%s does not set its own screen width', file => {
    const css = readFileSync(file, 'utf8');
    expect(css).not.toContain('--hw-content-max');
  });
});
