import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { Me } from 'shared';
import i18n from '@/i18n';
import { queryClient } from '@/lib/api';
import { UserMenu } from '@/features/auth/user-menu';
import { formatBytes } from '@/lib/bytes';
import { useLanguageSync } from './use-language';
import { reply } from '@/test/http';

function profile(locale: string): Me {
  return {
    id: '00000000-0000-4000-8000-000000000001',
    email: 'lang@example.com',
    name: 'Lang User',
    avatarUrl: null,
    isAdmin: false,
    locale,
    theme: 'system',
  };
}

function Sync() {
  useLanguageSync();
  return null;
}

function mount(locale: string | null) {
  const fetchMock = vi.fn<typeof fetch>(async (path, options) => {
    if (options?.method === 'PATCH') {
      return reply(profile(JSON.parse(String(options.body)).locale));
    }
    return String(path).endsWith('/auth/me') && locale
      ? reply(profile(locale))
      : reply({ error: { code: 'UNAUTHENTICATED' } }, 401);
  });
  vi.stubGlobal('fetch', fetchMock);
  render(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter>
        <Sync />
        <UserMenu />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return fetchMock;
}

const patches = (fetchMock: ReturnType<typeof mount>) =>
  fetchMock.mock.calls.filter(([, options]) => options?.method === 'PATCH');

async function openMenu() {
  fireEvent.keyDown(await screen.findByRole('button', { name: /Lang User/ }), { key: 'Enter' });
}

beforeEach(async () => {
  await i18n.changeLanguage('en');
});

afterEach(async () => {
  cleanup();
  queryClient.clear();
  vi.unstubAllGlobals();
  await i18n.changeLanguage('en');
});

it('lists both languages without per-language glyphs and the current one selected', async () => {
  mount('en');
  await openMenu();
  const english = await screen.findByRole('menuitemradio', { name: 'English' });
  const italian = screen.getByRole('menuitemradio', { name: 'Italiano' });
  expect(english).toBeChecked();
  expect(italian).not.toBeChecked();
  // Only the group heading keeps the glyph; the choices stay text plus their selection check.
  for (const item of [english, italian]) {
    expect(item.querySelector('svg.lucide-languages')).toBeNull();
    expect(item).toHaveTextContent(/^(English|Italiano)$/);
  }
  expect(
    english.querySelector('[data-slot="dropdown-menu-radio-item-indicator"] svg'),
  ).toBeInTheDocument();
  // Wide enough for the admin-mode label on one line, bounded so phones never scroll sideways.
  expect(english.closest('[data-slot="dropdown-menu-content"]')).toHaveClass(
    'w-64',
    'max-w-[calc(100vw-2rem)]',
  );
  expect(
    screen.getByText('Language').closest('[data-slot="dropdown-menu-label"]')?.querySelector('svg'),
  ).toHaveClass('lucide-languages');
});

it('PATCHes /users/me once when the language changes', async () => {
  const fetchMock = mount('en');
  await openMenu();
  await screen.findByRole('menuitemradio', { name: 'English' });

  fireEvent.click(screen.getByRole('menuitemradio', { name: 'Italiano' }));

  await waitFor(() => expect(i18n.language).toBe('it'));
  expect(patches(fetchMock)).toHaveLength(1);
  expect(patches(fetchMock)[0]?.[1]?.body).toBe(JSON.stringify({ locale: 'it' }));
  await waitFor(() => expect(queryClient.getQueryData<Me>(['me'])?.locale).toBe('it'));
});

it('starts in Italian for a persisted it locale and shows Italian text', async () => {
  mount('it');
  await openMenu();
  expect(await screen.findByText('Esci')).toBeInTheDocument();
  expect(screen.getByRole('menuitemradio', { name: 'Italiano' })).toBeChecked();
});

it('switches back to English', async () => {
  const fetchMock = mount('it');
  await openMenu();
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'English' }));
  await waitFor(() => expect(i18n.language).toBe('en'));
  expect(patches(fetchMock)).toHaveLength(1);
});

it('falls back to English for an unknown persisted locale and for guests', async () => {
  await i18n.changeLanguage('it');
  mount('fr');
  await waitFor(() => expect(i18n.language).toBe('en'));
  cleanup();
  queryClient.clear();
  await i18n.changeLanguage('it');
  mount(null);
  await waitFor(() => expect(i18n.language).toBe('en'));
});

it('reverts and does not keep the choice when saving fails', async () => {
  const fetchMock = mount('en');
  fetchMock.mockImplementation(async (path, options) =>
    options?.method === 'PATCH'
      ? reply({ error: { code: 'INTERNAL_ERROR' } }, 500)
      : reply(profile('en')),
  );
  await openMenu();
  fireEvent.click(await screen.findByRole('menuitemradio', { name: 'Italiano' }));
  await waitFor(() => expect(i18n.language).toBe('en'));
});

it('formats dates and byte sizes with the active language', async () => {
  await i18n.changeLanguage('it');
  expect(formatBytes(1536, i18n.language)).toBe('1,5 KB');
  expect(
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(2026, 0, 5)),
  ).toBe('5 gen 2026');
});
