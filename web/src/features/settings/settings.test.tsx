import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { DEFAULT_UPLOAD_SETTINGS } from 'shared';
import '@/i18n';
import { queryClient } from '@/lib/api';
import { SettingsPage } from './settings-page';
import { reply } from '@/test/http';

function mount() {
  return render(
    <QueryClientProvider client={queryClient}>
      <SettingsPage />
    </QueryClientProvider>,
  );
}
beforeEach(() => {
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
  vi.unstubAllGlobals();
});
it('edits byte limit and the fixed MIME checklist, saves a full configuration with CSRF', async () => {
  const fetcher = vi.fn<typeof fetch>(async (_url, options) =>
    reply(options?.method === 'PUT' ? JSON.parse(options.body as string) : DEFAULT_UPLOAD_SETTINGS),
  );
  vi.stubGlobal('fetch', fetcher);
  mount();
  const maximum = await screen.findByLabelText('Maximum file size (bytes)');
  fireEvent.change(maximum, { target: { value: '1000' } });
  fireEvent.click(screen.getByRole('checkbox', { name: 'application/pdf' }));
  fireEvent.click(screen.getByRole('button', { name: 'Save settings' }));
  expect(await screen.findByRole('status')).toHaveTextContent('Upload settings saved.');
  const call = fetcher.mock.calls.find(([, options]) => options?.method === 'PUT');
  expect(call?.[0]).toBe('/api/settings/upload');
  expect(JSON.parse(call?.[1]?.body as string)).toEqual({
    maxBytes: 1000,
    allowedTypes: DEFAULT_UPLOAD_SETTINGS.allowedTypes.filter((type) => type !== 'application/pdf'),
  });
  expect(new Headers(call?.[1]?.headers).get('X-Requested-With')).toBe('prismage');
});
it('maps server authorization failures and rejects invalid settings locally', async () => {
  const fetcher = vi.fn<typeof fetch>(async (_url, options) =>
    options?.method === 'PUT'
      ? reply({ error: { code: 'FORBIDDEN' } }, 403)
      : reply(DEFAULT_UPLOAD_SETTINGS),
  );
  vi.stubGlobal('fetch', fetcher);
  mount();
  const maximum = await screen.findByLabelText('Maximum file size (bytes)');
  fireEvent.change(maximum, { target: { value: '0' } });
  fireEvent.submit(maximum.closest('form')!);
  await screen.findByRole('alert');
  expect(fetcher.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(false);
  fireEvent.change(maximum, { target: { value: '1000' } });
  fireEvent.submit(maximum.closest('form')!);
  await waitFor(() =>
    expect(fetcher.mock.calls.some(([, options]) => options?.method === 'PUT')).toBe(true),
  );
  expect(await screen.findByRole('alert')).toBeInTheDocument();
});
