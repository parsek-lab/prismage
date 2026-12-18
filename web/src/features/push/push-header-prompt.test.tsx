import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { MemoryRouter } from 'react-router';
import '@/i18n';
import { PushHeaderPrompt } from './push-header-prompt';

const state = vi.hoisted(() => ({
  userId: 'user-1' as string | undefined,
  ready: true,
  enabled: true,
  loaded: true,
  error: false,
  activeDevice: true,
  permission: 'granted',
  supported: true,
  bindingUser: 'user-1',
  bindingKey: 'k1',
  revision: 1,
}));
vi.mock('@/features/auth/use-me', () => ({
  useMe: () => ({ data: state.userId ? { id: state.userId } : undefined }),
}));
vi.mock('./use-push', () => ({
  usePushCapability: () => ({
    data: state.loaded ? { ready: state.ready, keyId: 'k1' } : undefined,
    isError: state.error,
  }),
  usePushPreferences: () => ({
    data: state.loaded ? { pushEnabled: state.enabled, revision: state.revision } : undefined,
    isError: state.error,
  }),
  usePushDevices: () => ({
    data: state.loaded
      ? { items: state.activeDevice ? [{ currentSession: true, state: 'active' }] : [] }
      : undefined,
    isError: state.error,
  }),
}));
vi.mock('./push-browser', () => ({
  readPushEnvironment: () => ({ supported: state.supported, permission: state.permission }),
  readStoredPushBinding: () => ({
    userId: state.bindingUser,
    keyId: state.bindingKey,
    endpoint: 'https://push.test.invalid/current',
  }),
}));
let endpoint: string | null;
const getSubscription = vi.fn(async () => (endpoint ? { endpoint } : null));
const register = vi.fn();
const requestPermission = vi.fn();
const mount = () =>
  render(
    <MemoryRouter>
      <PushHeaderPrompt />
    </MemoryRouter>,
  );

beforeEach(() => {
  Object.assign(state, {
    userId: 'user-1',
    ready: true,
    enabled: true,
    loaded: true,
    error: false,
    activeDevice: true,
    permission: 'granted',
    supported: true,
    bindingUser: 'user-1',
    bindingKey: 'k1',
    revision: 1,
  });
  endpoint = 'https://push.test.invalid/current';
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: vi.fn(async () => ({ pushManager: { getSubscription } })),
      register,
    },
  });
  vi.stubGlobal('Notification', { permission: 'granted', requestPermission });
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.clearAllMocks();
});

it.each(['account', 'server', 'device', 'browser', 'permission', 'binding', 'key', 'subscription'])(
  'links to settings when the %s prevents push delivery',
  async (reason) => {
    if (reason === 'account') state.enabled = false;
    if (reason === 'server') state.ready = false;
    if (reason === 'device') state.activeDevice = false;
    if (reason === 'browser') state.supported = false;
    if (reason === 'permission') state.permission = 'denied';
    if (reason === 'binding') state.bindingUser = 'another-user';
    if (reason === 'key') state.bindingKey = 'retired-key';
    if (reason === 'subscription') endpoint = null;
    mount();
    expect(await screen.findByRole('link', { name: 'Enable push notifications' })).toHaveAttribute(
      'href',
      '/settings/notifications',
    );
    expect(register).not.toHaveBeenCalled();
    expect(requestPermission).not.toHaveBeenCalled();
  },
);

it('hides the prompt when account, server and this browser are enabled', async () => {
  mount();
  await act(async () => {});
  expect(getSubscription).toHaveBeenCalled();
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  expect(register).not.toHaveBeenCalled();
});

it.each(['loading', 'error', 'signed-out'])(
  'does not claim push is disabled when status is %s',
  async (status) => {
    if (status === 'loading') state.loaded = false;
    if (status === 'error') state.error = true;
    if (status === 'signed-out') state.userId = undefined;
    mount();
    await act(async () => {});
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  },
);

it('rechecks browser permission when returning to the app', async () => {
  mount();
  await act(async () => {});
  expect(screen.queryByRole('link')).not.toBeInTheDocument();
  state.permission = 'denied';
  fireEvent.focus(window);
  expect(
    await screen.findByRole('link', { name: 'Enable push notifications' }),
  ).toBeInTheDocument();
});

it('hides the prompt after enrollment/preferences refresh without a reload', async () => {
  state.enabled = false;
  const view = mount();
  await screen.findByRole('link', { name: 'Enable push notifications' });
  state.enabled = true;
  state.revision++;
  view.rerender(
    <MemoryRouter>
      <PushHeaderPrompt />
    </MemoryRouter>,
  );
  await waitFor(() => expect(screen.queryByRole('link')).not.toBeInTheDocument());
});
