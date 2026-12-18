import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { toast } from 'sonner';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { useTheme } from './theme-context';
import { ThemeProvider } from './theme-provider';
import { ThemeSwitcher } from './theme-switcher';
import {
  applyTheme,
  isTheme,
  readStoredTheme,
  resolveTheme,
  THEME_STORAGE_KEY,
  type Theme,
} from './theme';
import { reply } from '@/test/http';

const root = document.documentElement;

function profile(theme: Theme): Me {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'theme@example.com',
    name: 'Theme User',
    avatarUrl: null,
    isAdmin: false,
    locale: 'en',
    theme,
  };
}

/** Anonymous browser: the only stored value is the local cache. */
function anonymous() {
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => reply({ error: { code: 'UNAUTHENTICATED' } }, 401)),
  );
}

function signedIn(theme: Theme, fetchMock?: typeof fetch) {
  const stub =
    fetchMock ??
    vi.fn<typeof fetch>(async (_path, options) =>
      options?.method === 'PATCH' ? reply(profile(theme)) : reply(profile(theme)),
    );
  vi.stubGlobal('fetch', stub);
  return stub;
}

function mount(ui: React.ReactNode) {
  return render(
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>{ui}</ThemeProvider>
    </QueryClientProvider>,
  );
}

function Probe() {
  const { theme, resolvedTheme, setTheme } = useTheme();
  return (
    <div>
      <span data-testid="state">{`${theme}/${resolvedTheme}`}</span>
      <button type="button" aria-label="set dark" onClick={() => setTheme('dark')} />
      <button type="button" aria-label="set light" onClick={() => setTheme('light')} />
    </div>
  );
}

function stubMatchMedia(initial: boolean) {
  const listeners = new Set<(event: MediaQueryListEvent) => void>();
  const state = { matches: initial };
  vi.stubGlobal('matchMedia', (query: string) => ({
    matches: state.matches,
    media: query,
    addEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) =>
      listeners.add(listener),
    removeEventListener: (_type: string, listener: (event: MediaQueryListEvent) => void) =>
      listeners.delete(listener),
  }));
  return {
    change(matches: boolean) {
      state.matches = matches;
      for (const listener of listeners) listener({ matches } as MediaQueryListEvent);
    },
  };
}

beforeEach(() => {
  window.localStorage.clear();
  root.classList.remove('dark');
  vi.stubGlobal(
    'ResizeObserver',
    class {
      observe = vi.fn();
      unobserve = vi.fn();
      disconnect = vi.fn();
    },
  );
});

afterEach(() => {
  cleanup();
  queryClient.clear();
  window.localStorage.clear();
  root.classList.remove('dark');
  root.removeAttribute('style');
  delete root.dataset.theme;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('resolution rule', () => {
  it('resolves system to light only when light is preferred', () => {
    expect(resolveTheme('system', true)).toBe('light');
    expect(resolveTheme('system', false)).toBe('dark');
  });

  it('lets explicit settings override the system preference', () => {
    expect(resolveTheme('light', false)).toBe('light');
    expect(resolveTheme('dark', true)).toBe('dark');
  });

  it('resolves sgajo to a dark-type theme whatever the system prefers', () => {
    expect(resolveTheme('sgajo', true)).toBe('dark');
    expect(resolveTheme('sgajo', false)).toBe('dark');
    expect(isTheme('sgajo')).toBe(true);
    expect(readStoredTheme(() => 'sgajo')).toBe('sgajo');
  });

  it('falls back to dark when matchMedia is unavailable', async () => {
    expect(typeof window.matchMedia).toBe('undefined');
    anonymous();
    mount(<Probe />);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('system/dark'));
    expect(root.classList.contains('dark')).toBe(true);
  });

  it('reads only known values and survives unreadable storage', () => {
    expect(readStoredTheme(() => 'dark')).toBe('dark');
    expect(readStoredTheme(() => 'system')).toBe('system');
    expect(readStoredTheme(() => null)).toBe('system');
    expect(readStoredTheme(() => 'neon')).toBe('system');
    expect(
      readStoredTheme(() => {
        throw new Error('blocked');
      }),
    ).toBe('system');
    expect(isTheme('neon')).toBe(false);
  });

  it('applies the dark class and color scheme to the root element', () => {
    applyTheme('dark', root);
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.style.colorScheme).toBe('dark');
    applyTheme('light', root);
    expect(root.classList.contains('dark')).toBe(false);
    expect(root.style.colorScheme).toBe('light');
  });

  it('keeps the dark class for sgajo and toggles data-theme with it', () => {
    applyTheme('dark', root, 'sgajo');
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.dataset.theme).toBe('sgajo');
    expect(root.style.colorScheme).toBe('dark');
    applyTheme('dark', root, 'dark');
    expect(root.dataset.theme).toBeUndefined();
    applyTheme('light', root);
    expect(root.dataset.theme).toBeUndefined();
  });
});

describe('profile as the source of truth', () => {
  it('uses the cache before the profile loads and the server value afterwards', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'dark');
    let release: (() => void) | undefined;
    const pending = new Promise<void>((resolve) => {
      release = resolve;
    });
    const fetchMock = vi.fn<typeof fetch>(async () => {
      await pending;
      return reply(profile('light'));
    });
    vi.stubGlobal('fetch', fetchMock);
    stubMatchMedia(false);

    mount(<Probe />);
    expect(screen.getByTestId('state')).toHaveTextContent('dark/dark');

    release?.();
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('light/light'));
    await waitFor(() => expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light'));
  });

  it('treats an invalid cached value as system and ignores storage failures', async () => {
    window.localStorage.setItem(THEME_STORAGE_KEY, 'neon');
    anonymous();
    mount(<Probe />);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('system/dark'));

    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
      throw new Error('blocked');
    });
    fireEvent.click(screen.getByRole('button', { name: 'set light' }));
    expect(screen.getByTestId('state')).toHaveTextContent('light/light');
  });

  it('saves a change on the profile with the optimistic value first', async () => {
    let confirm: ((response: Response) => void) | undefined;
    const fetchMock = vi.fn<typeof fetch>(async (_path, options) => {
      if (options?.method !== 'PATCH') return reply(profile('system'));
      return new Promise<Response>((resolve) => {
        confirm = resolve;
      });
    });
    signedIn('system', fetchMock);
    stubMatchMedia(false);
    queryClient.setQueryData(['me'], profile('system'));

    mount(<Probe />);
    expect(screen.getByTestId('state')).toHaveTextContent('system/dark');
    fireEvent.click(screen.getByRole('button', { name: 'set light' }));
    expect(screen.getByTestId('state')).toHaveTextContent('light/light');

    const call = fetchMock.mock.calls.find(([, options]) => options?.method === 'PATCH');
    expect(call?.[0]).toBe('/api/users/me');
    expect(JSON.parse(call?.[1]?.body as string)).toEqual({ theme: 'light' });
    expect(new Headers(call?.[1]?.headers).get('X-Requested-With')).toBe('prismage');

    await act(async () => confirm?.(reply(profile('light'))));
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('light/light'));
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('light');
  });

  it('reverts and reports an error when the save fails', async () => {
    const errorToast = vi.spyOn(toast, 'error');
    const fetchMock = vi.fn<typeof fetch>(async (_path, options) =>
      options?.method === 'PATCH'
        ? reply({ error: { code: 'INTERNAL_ERROR' } }, 500)
        : reply(profile('light')),
    );
    signedIn('light', fetchMock);
    stubMatchMedia(false);

    mount(<Probe />);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('light/light'));
    fireEvent.click(screen.getByRole('button', { name: 'set dark' }));

    await waitFor(() =>
      expect(errorToast).toHaveBeenCalledWith('Could not save the theme. Try again.'),
    );
    expect(screen.getByTestId('state')).toHaveTextContent('light/light');
    expect(root.classList.contains('dark')).toBe(false);
  });

  it('keeps an anonymous choice in the cache without calling the API', async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      reply({ error: { code: 'UNAUTHENTICATED' } }, 401),
    );
    vi.stubGlobal('fetch', fetchMock);
    stubMatchMedia(false);

    mount(<Probe />);
    fireEvent.click(screen.getByRole('button', { name: 'set dark' }));
    expect(screen.getByTestId('state')).toHaveTextContent('dark/dark');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(fetchMock.mock.calls.some(([, options]) => options?.method === 'PATCH')).toBe(false);
  });
});

describe('live system preference', () => {
  it('follows OS changes only while the setting is system', async () => {
    const media = stubMatchMedia(false);
    anonymous();
    mount(<Probe />);
    await waitFor(() => expect(screen.getByTestId('state')).toHaveTextContent('system/dark'));

    act(() => media.change(true));
    expect(screen.getByTestId('state')).toHaveTextContent('system/light');
    expect(root.classList.contains('dark')).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: 'set dark' }));
    act(() => media.change(true));
    expect(screen.getByTestId('state')).toHaveTextContent('dark/dark');
    expect(root.classList.contains('dark')).toBe(true);
  });
});

describe('switcher', () => {
  it('offers the four options and applies the chosen theme to the document', async () => {
    stubMatchMedia(false);
    anonymous();
    mount(<ThemeSwitcher />);

    const trigger = screen.getByRole('button', { name: 'Theme' });
    fireEvent.keyDown(trigger, { key: 'Enter' });
    const options = await screen.findAllByRole('menuitemradio');
    expect(options.map((option) => option.textContent)).toEqual([
      'Light',
      'Dark',
      'Sgajo',
      'System',
    ]);
    expect(screen.getByRole('menuitemradio', { name: 'System' })).toHaveAttribute(
      'aria-checked',
      'true',
    );

    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Dark' }));
    expect(root.classList.contains('dark')).toBe(true);
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('dark');
    expect(root.dataset.theme).toBeUndefined();

    fireEvent.keyDown(trigger, { key: 'Enter' });
    fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Sgajo' }));
    expect(root.classList.contains('dark')).toBe(true);
    expect(root.dataset.theme).toBe('sgajo');
    expect(window.localStorage.getItem(THEME_STORAGE_KEY)).toBe('sgajo');
  });
});
