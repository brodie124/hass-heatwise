import { readFileSync } from 'node:fs';

const config = readFileSync('src/app/app.config.ts', 'utf8');

describe('NAV-07 / NAV-08 app config: navigation services exist before the router starts', () => {
  it('NAV-07: builds NavigationService in an app initializer, so it sees the first navigation of the page that needs it', () => {
    expect(config).toMatch(/provideAppInitializer\(\(\) => \{\s*inject\(NavigationService\);\s*\}\)/);
  });

  it('NAV-08: builds OverlayHistoryService first of all, so its popstate listener runs before the router\'s', () => {
    const overlay = config.indexOf('inject(OverlayHistoryService)');
    expect(overlay).toBeGreaterThan(-1);
    expect(overlay).toBeLessThan(config.indexOf('inject(ThemeService)'));
    expect(overlay).toBeLessThan(config.indexOf('inject(AuthService)'));
    expect(overlay).toBeLessThan(config.indexOf('inject(ConnectionService)'));
    // providePageScroll() injects the Router in its initializer: it must come after the overlay history (NAV-BUG-2).
    expect(overlay).toBeLessThan(config.indexOf('providePageScroll(),'));
  });
});
