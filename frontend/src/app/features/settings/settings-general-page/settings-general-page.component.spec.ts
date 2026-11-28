import { ComponentFixture, TestBed } from '@angular/core/testing';
import { provideRouter } from '@angular/router';
import { AuthService } from '../../../core/auth/auth.service';
import { ConnectionService } from '../../../core/connection/connection.service';
import { THEME_STORAGE_KEY, ThemeService } from '../../../core/theme/theme.service';
import { UI_VERSION } from '../../../core/version';
import { DialogService } from '../../../shared/ui';
import { buttonByText, goLive, normalise, pickOption, selectedText, settle } from '../testing/spec-helpers';
import { SettingsGeneralPageComponent } from './settings-general-page.component';

describe('S-05a General (FR-532, FR-533, FR-508)', () => {
  let fixture: ComponentFixture<SettingsGeneralPageComponent>;
  let root: HTMLElement;
  let connection: { signOutAsync: ReturnType<typeof vi.fn> };
  let dialogs: { confirmAsync: ReturnType<typeof vi.fn> };

  async function create(isAdmin = false): Promise<void> {
    connection = { signOutAsync: vi.fn(() => Promise.resolve()) };
    dialogs = { confirmAsync: vi.fn(() => Promise.resolve(true)) };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        { provide: ConnectionService, useValue: connection },
        { provide: DialogService, useValue: dialogs },
        { provide: AuthService, useValue: { auth: { data: { hassUrl: 'https://ha.example.test:8123' } } } },
      ],
    });
    goLive({ user: { id: 'u1', is_admin: isAdmin, can_control: true }, integration_version: '1.0.0', api_version: 1 });
    fixture = TestBed.createComponent(SettingsGeneralPageComponent);
    root = fixture.nativeElement as HTMLElement;
    await settle(fixture);
  }

  afterEach(() => {
    delete document.documentElement.dataset['theme'];
    localStorage.removeItem(THEME_STORAGE_KEY);
  });

  it('IR-13: is available to non-admins', async () => {
    await create(false);

    expect(root.querySelector('hw-select')).not.toBeNull();
    expect(buttonByText(root, 'Sign out')).not.toBeNull();
  });

  it('FR-532: offers System / Light / Dark and applies the choice per device', async () => {
    await create();
    const theme = TestBed.inject(ThemeService);
    expect(theme.preference()).toBe('system');
    expect(selectedText(root, 'Theme')).toBe('System');

    await pickOption(fixture, root, 'Theme', 'Dark');

    expect(theme.preference()).toBe('dark');
    expect(document.documentElement.dataset['theme']).toBe('dark');
    expect(localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(selectedText(root, 'Theme')).toBe('Dark');

    await pickOption(fixture, root, 'Theme', 'System');

    expect(document.documentElement.dataset['theme']).toBeUndefined();
  });

  it('FR-533: About shows the UI, integration and API versions and the HA address', async () => {
    await create();

    const about = new Map(
      Array.from(root.querySelectorAll('.about .item')).map(item => [
        normalise(item.querySelector('dt') as Element),
        normalise(item.querySelector('dd') as Element),
      ]),
    );
    expect(about.get('App version')).toBe(UI_VERSION);
    expect(about.get('Integration version')).toBe('1.0.0');
    expect(about.get('API version')).toBe('1');
    expect(about.get('Home Assistant address')).toBe('https://ha.example.test:8123');
  });

  it('FR-508 / IR-11: sign out asks for confirmation, then signs out through the connection service', async () => {
    await create();

    buttonByText(root, 'Sign out')?.click();
    await settle(fixture);

    expect(dialogs.confirmAsync).toHaveBeenCalledTimes(1);
    const options = dialogs.confirmAsync.mock.calls[0][0] as { message: string; destructive: boolean };
    expect(options.destructive).toBe(true);
    expect(options.message).toContain('does not end your Authentik session');
    expect(connection.signOutAsync).toHaveBeenCalledTimes(1);
  });

  it('FR-508: a cancelled confirmation does not sign out', async () => {
    await create();
    dialogs.confirmAsync.mockResolvedValue(false);

    buttonByText(root, 'Sign out')?.click();
    await settle(fixture);

    expect(connection.signOutAsync).not.toHaveBeenCalled();
  });
});
