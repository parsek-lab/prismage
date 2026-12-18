import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import type { PushCapability, PushPreferences } from 'shared';
import i18n from '@/i18n';
import pushIt from '@/i18n/locales/it/push.json';
import { PushSettingsPage } from './push-settings-page';
import * as browser from './push-browser';
import { reply } from '@/test/http';

vi.mock('@/features/auth/use-me', () => ({
  useMe: () => ({ data: { id: 'user-1', email: 'me@example.com', isAdmin: false } }),
}));

vi.mock('./push-browser', () => ({
  readPushEnvironment: vi.fn(),
  ensurePushRegistration: vi.fn(),
  requestPushPermission: vi.fn(),
  subscribeBrowserPush: vi.fn(),
  browserSubscriptionPayload: vi.fn(),
  deviceLabel: vi.fn(),
  readStoredPushBinding: vi.fn(),
  storePushBinding: vi.fn(),
  clearStoredPushBinding: vi.fn(),
  cleanupPushOnLogout: vi.fn(),
  writeWorkerBinding: vi.fn(),
  clearWorkerState: vi.fn(),
}));

const bindingId = '00000000-0000-4000-8000-0000000000b1';
const deviceId = '00000000-0000-4000-8000-0000000000d1';

const capability: PushCapability = {
  ready: true,
  reason: null,
  publicKey: 'BPublicKeyMaterial',
  keyId: 'k1',
  scheduler: {
    mode: 'scheduled',
    expectedIntervalSeconds: 60,
    lastCompletedAt: '2026-11-12T10:00:00.000Z',
  },
};

const preferences = (over: Partial<PushPreferences> = {}): PushPreferences => ({
  pushEnabled: false,
  types: {
    task_assigned: true,
    project_shared: true,
    note_mentioned: true,
    task_mentioned: true,
    task_status_changed: false,
    task_note_added: false,
  },
  revision: 3,
  ...over,
});

const activeDevice = {
  id: deviceId,
  label: 'Chrome on Linux',
  currentSession: true,
  state: 'active' as const,
  createdAt: '2026-11-12T09:00:00.000Z',
  lastConfirmedAt: '2026-11-12T10:00:00.000Z',
  expiresAt: '2026-12-12T10:00:00.000Z',
};

type FakeSubscription = PushSubscription & { unsubscribe: ReturnType<typeof vi.fn> };
function makeSubscription(endpoint = 'https://push.example.test/e1'): FakeSubscription {
  return {
    endpoint,
    expirationTime: null,
    unsubscribe: vi.fn(async () => true),
    toJSON: () => ({ endpoint, expirationTime: null, keys: { p256dh: 'p', auth: 'a' } }),
  } as unknown as FakeSubscription;
}

function makeRegistration(existing: FakeSubscription | null = null) {
  const current = { value: existing };
  return {
    pushManager: {
      getSubscription: vi.fn(async () => current.value),
      subscribe: vi.fn(async () => (current.value ??= makeSubscription())),
    },
    current,
  };
}

/** Canonical unpadded base64url, as the shared subscription schema requires. */
function base64Url(bytes: number[]): string {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}
const P256DH = base64Url([4, ...Array(64).fill(0)]);
const AUTH = base64Url(Array(16).fill(0));

type Route = (url: string, method: string, body: unknown) => Response | undefined;

function stubFetch(route: Route) {
  const fetcher = vi.fn<typeof fetch>(async (input, options) => {
    const url = String(input);
    const method = options?.method ?? 'GET';
    const body = options?.body ? JSON.parse(options.body as string) : undefined;
    return route(url, method, body) ?? reply({ error: { code: 'NOT_FOUND' } }, 404);
  });
  vi.stubGlobal('fetch', fetcher);
  return fetcher;
}

function installBrowserMocks() {
  const registration = makeRegistration();
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: true,
    secureContext: true,
    needsInstallation: false,
    permission: 'default',
  });
  vi.mocked(browser.ensurePushRegistration).mockResolvedValue(
    registration as unknown as ServiceWorkerRegistration,
  );
  vi.mocked(browser.requestPushPermission).mockResolvedValue('granted');
  vi.mocked(browser.subscribeBrowserPush).mockResolvedValue(makeSubscription());
  vi.mocked(browser.browserSubscriptionPayload).mockImplementation((subscription) => ({
    endpoint: subscription.endpoint,
    expirationTime: null,
    keys: { p256dh: P256DH, auth: AUTH },
  }));
  vi.mocked(browser.deviceLabel).mockReturnValue('Chrome on Linux');
  vi.mocked(browser.readStoredPushBinding).mockReturnValue(null);
  vi.mocked(browser.writeWorkerBinding).mockResolvedValue(undefined);
  vi.mocked(browser.clearWorkerState).mockResolvedValue(undefined);
  vi.mocked(browser.cleanupPushOnLogout).mockResolvedValue(undefined);
  return registration;
}

function mount() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <PushSettingsPage />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(browser.clearStoredPushBinding).mockReturnValue(undefined);
  vi.mocked(browser.storePushBinding).mockReturnValue(undefined);
});

afterEach(async () => {
  cleanup();
  await i18n.changeLanguage('en');
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it('groups device sections on the left and account preferences on the right, with device-first DOM order', async () => {
  installBrowserMocks();
  stubFetch((url) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences') return reply(preferences());
    if (url === '/api/push/subscriptions') return reply({ items: [] });
    return undefined;
  });
  mount();
  const account = await screen.findByRole('region', { name: 'Push notifications' });
  const types = screen.getByRole('region', { name: 'Notification types' });
  const device = screen.getByRole('region', { name: 'This device' });
  const devices = screen.getByRole('region', { name: 'Enrolled devices' });
  expect(device.parentElement).toBe(devices.parentElement);
  expect(account.parentElement).toBe(types.parentElement);
  const grid = device.parentElement!.parentElement!;
  expect(grid).toHaveClass('grid', 'lg:grid-cols-2');
  expect(Array.from(grid.children)).toEqual([device.parentElement, account.parentElement]);
  expect(device.parentElement).toHaveClass('min-w-0');
  expect(account.parentElement).toHaveClass('min-w-0');
});

it.each([
  ['en', 'Push notifications currently support Google Chrome only.'],
  ['it', pushIt.device.chromeOnly],
])(
  'shows the Chrome-only support notice in %s without requesting permission',
  async (locale, notice) => {
    installBrowserMocks();
    await i18n.changeLanguage(locale);
    stubFetch((url) => {
      if (url === '/api/push/config') return reply(capability);
      if (url === '/api/push/preferences') return reply(preferences());
      if (url === '/api/push/subscriptions') return reply({ items: [] });
      return undefined;
    });
    mount();
    expect(screen.getByRole('note')).toHaveTextContent(notice);
    expect(browser.requestPushPermission).not.toHaveBeenCalled();
  },
);

it('shows an unsupported state with no actionable Enable button and never asks for permission', async () => {
  installBrowserMocks();
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: false,
    secureContext: false,
    needsInstallation: false,
    permission: 'unsupported',
  });
  stubFetch(() => reply(preferences()));
  mount();
  expect(await screen.findByText('Notifications are not available here')).toBeInTheDocument();
  expect(screen.queryByRole('button', { name: 'Enable on this device' })).not.toBeInTheDocument();
  expect(browser.requestPushPermission).not.toHaveBeenCalled();
});

it('requires a fresh browser subscription after a VAPID key rotation and never confirms the old binding', async () => {
  const registration = installBrowserMocks();
  const old = makeSubscription('https://push.example.test/old-key');
  const fresh = makeSubscription('https://push.example.test/new-key');
  registration.current.value = old;
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: true,
    secureContext: true,
    needsInstallation: false,
    permission: 'granted',
  });
  vi.mocked(browser.readStoredPushBinding).mockReturnValue({
    userId: 'user-1',
    bindingId,
    endpoint: old.endpoint,
    keyId: 'retired-key',
  });
  vi.mocked(browser.subscribeBrowserPush).mockImplementation(async () => {
    expect(old.unsubscribe).toHaveBeenCalledOnce();
    return fresh;
  });
  const posts: unknown[] = [];
  stubFetch((url, method, body) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences') return reply(preferences({ pushEnabled: true }));
    if (url === '/api/push/subscriptions' && method === 'GET')
      return reply({ items: [activeDevice] });
    if (url === '/api/push/subscriptions' && method === 'POST') {
      posts.push(body);
      expect(body).toMatchObject({
        intent: 'enable',
        bindingId: null,
        keyId: 'k1',
        subscription: { endpoint: fresh.endpoint },
      });
      return reply({ device: activeDevice, bindingId, preferencesRevision: 4 });
    }
    return undefined;
  });
  mount();
  const enable = await screen.findByRole('button', { name: 'Enable on this device' });
  await waitFor(() => expect(enable).not.toBeDisabled());
  expect(posts).toHaveLength(0);
  expect(screen.queryByText('This device is enrolled.')).not.toBeInTheDocument();
  fireEvent.click(enable);
  expect(await screen.findByText('This device is enrolled.')).toBeInTheDocument();
  expect(browser.subscribeBrowserPush).toHaveBeenCalledWith(capability.publicKey);
  expect(posts).toHaveLength(1);
});

it.each(['AbortError', 'InvalidStateError', 'NotAllowedError'])(
  'explains a browser subscription %s without sending a registration or leaking its message',
  async (name) => {
    installBrowserMocks();
    vi.mocked(browser.subscribeBrowserPush).mockRejectedValue(
      new DOMException('private-endpoint-and-key-material', name),
    );
    const fetcher = stubFetch((url) => {
      if (url === '/api/push/config') return reply(capability);
      if (url === '/api/push/preferences') return reply(preferences());
      if (url === '/api/push/subscriptions') return reply({ items: [] });
      return undefined;
    });
    mount();
    fireEvent.click(await screen.findByRole('button', { name: 'Enable on this device' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(`The browser could not create a push subscription (${name})`);
    expect(alert).not.toHaveTextContent('private-endpoint-and-key-material');
    expect(
      fetcher.mock.calls.filter(
        ([, options]) => options?.method === 'POST' || options?.method === 'PATCH',
      ),
    ).toHaveLength(0);
  },
);

it('enables from the direct gesture: permission, then account consent, then enrollment', async () => {
  installBrowserMocks();
  const order: string[] = [];
  vi.mocked(browser.requestPushPermission).mockImplementation(async () => {
    order.push('permission');
    return 'granted';
  });
  vi.mocked(browser.subscribeBrowserPush).mockImplementation(async () => {
    order.push('subscribe');
    return makeSubscription();
  });
  let registered = false;
  const fetcher = stubFetch((url, method, body) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/subscriptions' && method === 'GET')
      return reply({ items: registered ? [activeDevice] : [] });
    if (url === '/api/push/preferences' && method === 'PATCH') {
      order.push('patch');
      expect(body).toEqual({ revision: 3, pushEnabled: true });
      return reply(preferences({ pushEnabled: true, revision: 4 }));
    }
    if (url === '/api/push/subscriptions' && method === 'POST') {
      order.push('post');
      expect(body).toMatchObject({ revision: 4, intent: 'enable', bindingId: null, keyId: 'k1' });
      registered = true;
      return reply({ device: activeDevice, bindingId, preferencesRevision: 5 });
    }
    return undefined;
  });
  mount();
  expect(browser.requestPushPermission).not.toHaveBeenCalled();
  fireEvent.click(await screen.findByRole('button', { name: 'Enable on this device' }));
  expect(await screen.findByText('This device is enrolled.')).toBeInTheDocument();
  expect(order).toEqual(['permission', 'subscribe', 'patch', 'post']);
  expect(browser.storePushBinding).toHaveBeenCalledWith(
    expect.objectContaining({ userId: 'user-1', bindingId }),
  );
  expect(browser.writeWorkerBinding).toHaveBeenCalledWith(bindingId);
  expect(fetcher).toHaveBeenCalled();
});

it('a denied permission keeps account consent untouched and enrolls nothing', async () => {
  installBrowserMocks();
  vi.mocked(browser.requestPushPermission).mockResolvedValue('denied');
  const fetcher = stubFetch((url, method) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    return undefined;
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Enable on this device' }));
  expect(await screen.findByText('Browser permission is blocked')).toBeInTheDocument();
  const methods = fetcher.mock.calls.map(([, options]) => options?.method ?? 'GET');
  expect(methods).not.toContain('PATCH');
  expect(methods).not.toContain('POST');
  expect(browser.subscribeBrowserPush).not.toHaveBeenCalled();
});

it('a failed save is never shown as enrolled and the browser subscription is dropped', async () => {
  const created = makeSubscription('https://push.example.test/new');
  const registration = installBrowserMocks();
  registration.current.value = created;
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: true,
    secureContext: true,
    needsInstallation: false,
    permission: 'granted',
  });
  stubFetch((url, method) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET')
      return reply(preferences({ pushEnabled: true }));
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    if (url === '/api/push/subscriptions' && method === 'POST')
      return reply({ error: { code: 'INTERNAL_ERROR' } }, 500);
    return undefined;
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Enable on this device' }));
  expect(await screen.findByText('The request failed. Try again.')).toBeInTheDocument();
  expect(screen.queryByText('This device is enrolled.')).not.toBeInTheDocument();
  await waitFor(() => expect(created.unsubscribe).toHaveBeenCalled());
});

it('a stale revision is reported once and never retried as Enable', async () => {
  installBrowserMocks();
  let posts = 0;
  let preferenceReads = 0;
  const fetcher = stubFetch((url, method) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET') {
      preferenceReads += 1;
      return reply(preferences());
    }
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    if (url === '/api/push/preferences' && method === 'PATCH')
      return reply(preferences({ pushEnabled: true, revision: 4 }));
    if (url === '/api/push/subscriptions' && method === 'POST') {
      posts += 1;
      return reply({ error: { code: 'CONFLICT' } }, 409);
    }
    return undefined;
  });
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: true,
    secureContext: true,
    needsInstallation: false,
    permission: 'granted',
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Enable on this device' }));
  expect(
    await screen.findByText(
      'Your notification settings changed in another tab or device. Review the current values and try again.',
    ),
  ).toBeInTheDocument();
  expect(posts).toBe(1);
  await waitFor(() => expect(preferenceReads).toBeGreaterThan(1));
  expect(fetcher).toHaveBeenCalled();
});

it('confirms the saved binding only, and a conflict clears it without enabling', async () => {
  const subscription = makeSubscription('https://push.example.test/saved');
  const registration = installBrowserMocks();
  registration.current.value = subscription;
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: true,
    secureContext: true,
    needsInstallation: false,
    permission: 'granted',
  });
  vi.mocked(browser.readStoredPushBinding).mockReturnValue({
    userId: 'user-1',
    bindingId,
    endpoint: subscription.endpoint,
    keyId: 'k1',
  });
  const posts: unknown[] = [];
  stubFetch((url, method, body) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    if (url === '/api/push/subscriptions' && method === 'POST') {
      posts.push(body);
      return reply({ error: { code: 'CONFLICT' } }, 409);
    }
    return undefined;
  });
  mount();
  await waitFor(() => expect(posts.length).toBe(1));
  expect(posts[0]).toMatchObject({ intent: 'confirm', bindingId, revision: 3 });
  await waitFor(() => expect(browser.clearStoredPushBinding).toHaveBeenCalled());
  expect(await screen.findByText(/This device is no longer enrolled/)).toBeInTheDocument();
  expect(posts.every((body) => (body as { intent: string }).intent === 'confirm')).toBe(true);
});

it('drops another account binding and its browser subscription instead of confirming it', async () => {
  installBrowserMocks();
  vi.mocked(browser.readStoredPushBinding).mockReturnValue({
    userId: 'user-2',
    bindingId,
    endpoint: 'https://push.example.test/other',
    keyId: 'k1',
  });
  stubFetch((url, method) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    return undefined;
  });
  mount();
  await waitFor(() => expect(browser.clearStoredPushBinding).toHaveBeenCalled());
  expect(browser.cleanupPushOnLogout).toHaveBeenCalled();
  expect(browser.browserSubscriptionPayload).not.toHaveBeenCalled();
});

it('shows account-enabled-without-device as an explicit state', async () => {
  installBrowserMocks();
  stubFetch((url, method) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET')
      return reply(preferences({ pushEnabled: true }));
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    return undefined;
  });
  mount();
  expect(
    await screen.findByText(
      'Push notifications are on for your account, but no device is enrolled yet. Enable notifications on this device below.',
    ),
  ).toBeInTheDocument();
});

it('disables the current device through the server, then cleans up the browser', async () => {
  const subscription = makeSubscription('https://push.example.test/saved');
  const registration = installBrowserMocks();
  registration.current.value = subscription;
  vi.mocked(browser.readStoredPushBinding).mockReturnValue({
    userId: 'user-1',
    bindingId,
    endpoint: subscription.endpoint,
    keyId: 'k1',
  });
  const fetcher = stubFetch((url, method) => {
    if (url === '/api/push/config') return reply(capability);
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/subscriptions' && method === 'GET')
      return reply({ items: [activeDevice] });
    if (url === `/api/push/subscriptions/${deviceId}` && method === 'DELETE')
      return new Response(null, { status: 204 });
    if (url === '/api/push/subscriptions' && method === 'POST')
      return reply({ device: activeDevice, bindingId, preferencesRevision: 3 });
    return undefined;
  });
  mount();
  fireEvent.click(await screen.findByRole('button', { name: 'Disable on this device' }));
  await waitFor(() =>
    expect(
      fetcher.mock.calls.some((call) => String(call[0]) === `/api/push/subscriptions/${deviceId}`),
    ).toBe(true),
  );
  expect(browser.cleanupPushOnLogout).toHaveBeenCalled();
});

it('leaves type switches usable while the server cannot deliver push', async () => {
  installBrowserMocks();
  vi.mocked(browser.readPushEnvironment).mockReturnValue({
    supported: true,
    secureContext: true,
    needsInstallation: false,
    permission: 'granted',
  });
  stubFetch((url, method, body) => {
    if (url === '/api/push/config')
      return reply({
        ...capability,
        ready: false,
        reason: 'scheduler_stale',
        publicKey: null,
        keyId: null,
      });
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/preferences' && method === 'PATCH') {
      expect(body).toEqual({ revision: 3, types: { task_status_changed: true } });
      return reply(preferences({ revision: 4 }));
    }
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    return undefined;
  });
  mount();
  expect(
    await screen.findByText(/Push delivery has not run on this server recently/),
  ).toBeInTheDocument();
  expect(screen.getByRole('button', { name: 'Enable on this device' })).toBeDisabled();
  fireEvent.click(screen.getByRole('switch', { name: 'Task status changes' }));
  await waitFor(() =>
    expect(vi.mocked(fetch).mock.calls.some(([, options]) => options?.method === 'PATCH')).toBe(
      true,
    ),
  );
});

it('keeps the master switch off while the server is unavailable', async () => {
  installBrowserMocks();
  stubFetch((url, method) => {
    if (url === '/api/push/config')
      return reply({
        ...capability,
        ready: false,
        reason: 'disabled',
        publicKey: null,
        keyId: null,
      });
    if (url === '/api/push/preferences' && method === 'GET') return reply(preferences());
    if (url === '/api/push/subscriptions' && method === 'GET') return reply({ items: [] });
    return undefined;
  });
  mount();
  expect(await screen.findByRole('switch', { name: 'Push notifications' })).toBeDisabled();
});
