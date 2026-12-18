import { afterEach, expect, it, vi } from 'vitest';
import {
  PUSH_BINDING_STORAGE_KEY,
  cleanupPushOnLogout,
  clearStoredPushBinding,
  deviceLabel,
  ensurePushRegistration,
  waitForActivePushWorker,
  readPushEnvironment,
  readStoredPushBinding,
  storePushBinding,
  unsubscribeBrowserPush,
} from './push-browser';

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  localStorage.clear();
});

function fakeWindow(over: Record<string, unknown> = {}) {
  return {
    isSecureContext: true,
    PushManager: function PushManager() {},
    Notification: {
      permission: 'default',
      requestPermission: async () => 'granted',
    },
    matchMedia: () => ({ matches: false }),
    ...over,
  } as unknown as Window;
}

function fakeNavigator(over: Record<string, unknown> = {}) {
  return {
    userAgent: 'Mozilla/5.0 (X11; Linux x86_64) Chrome/120.0.0.0 Safari/537.36',
    platform: 'Linux x86_64',
    serviceWorker: {},
    ...over,
  } as unknown as Navigator;
}

it('detects support, insecure contexts and the iOS installation requirement separately', () => {
  expect(readPushEnvironment(fakeWindow(), fakeNavigator()).supported).toBe(true);
  expect(readPushEnvironment(fakeWindow(), fakeNavigator()).permission).toBe('default');

  const insecure = readPushEnvironment(fakeWindow({ isSecureContext: false }), fakeNavigator());
  expect(insecure).toMatchObject({
    supported: false,
    secureContext: false,
    permission: 'unsupported',
  });

  const ios = readPushEnvironment(
    fakeWindow(),
    fakeNavigator({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      platform: 'iPhone',
    }),
  );
  expect(ios).toMatchObject({ supported: false, needsInstallation: true });

  const installed = readPushEnvironment(
    fakeWindow(),
    fakeNavigator({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X)',
      platform: 'iPhone',
      standalone: true,
    }),
  );
  expect(installed).toMatchObject({ supported: true, needsInstallation: false });
});

it('does not expose a freshly registered worker until activation completes', async () => {
  const worker = Object.assign(new EventTarget(), { state: 'installing' });
  const registration = Object.assign(new EventTarget(), {
    active: null as unknown,
    installing: worker,
    waiting: null,
  });
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: vi.fn(async () => undefined),
      register: vi.fn(async () => registration),
    },
  });
  let ready = false;
  const pending = ensurePushRegistration().then(() => {
    ready = true;
  });
  await Promise.resolve();
  await Promise.resolve();
  await Promise.resolve();
  expect(ready).toBe(false);
  worker.state = 'activated';
  registration.active = worker;
  registration.installing = worker;
  worker.dispatchEvent(new Event('statechange'));
  await pending;
  expect(ready).toBe(true);
});

it('bounds a worker activation wait and reports only a safe timeout code', async () => {
  vi.useFakeTimers();
  const registration = Object.assign(new EventTarget(), {
    active: null,
    installing: null,
    waiting: null,
  });
  const pending = waitForActivePushWorker(registration as unknown as ServiceWorkerRegistration);
  const assertion = expect(pending).rejects.toMatchObject({
    stage: 'worker',
    code: 'TimeoutError',
  });
  await vi.advanceTimersByTimeAsync(10_000);
  await assertion;
  expect(vi.getTimerCount()).toBe(0);
});

it('labels the browser and platform without leaking anything personal', () => {
  expect(deviceLabel(fakeNavigator())).toBe('Chrome on Linux');
  expect(
    deviceLabel(
      fakeNavigator({
        userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 14.0) Firefox/130.0',
        platform: 'MacIntel',
      }),
    ),
  ).toBe('Firefox on macOS');
});

it('keeps the saved binding in local storage and survives malformed values', () => {
  storePushBinding({
    userId: 'user-1',
    bindingId: 'binding-1',
    endpoint: 'https://push.example.test/e1',
    keyId: 'k1',
  });
  expect(readStoredPushBinding()).toEqual({
    userId: 'user-1',
    bindingId: 'binding-1',
    endpoint: 'https://push.example.test/e1',
    keyId: 'k1',
  });
  localStorage.setItem(PUSH_BINDING_STORAGE_KEY, '{not json');
  expect(readStoredPushBinding()).toBeNull();
  clearStoredPushBinding();
  expect(readStoredPushBinding()).toBeNull();
});

it('unsubscribes only this browser profile', async () => {
  const unsubscribe = vi.fn(async () => true);
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: vi.fn(async () => ({
        pushManager: { getSubscription: async () => ({ unsubscribe }) },
      })),
    },
  });
  await unsubscribeBrowserPush();
  expect(unsubscribe).toHaveBeenCalledTimes(1);
});

it('logout cleanup never blocks sign-out even when the browser APIs fail', async () => {
  storePushBinding({
    userId: 'user-1',
    bindingId: 'binding-1',
    endpoint: 'https://push.example.test/e1',
    keyId: 'k1',
  });
  vi.stubGlobal('navigator', {
    serviceWorker: {
      getRegistration: vi.fn(async () => {
        throw new Error('storage cleared');
      }),
    },
  });
  await expect(cleanupPushOnLogout()).resolves.toBeUndefined();
  expect(readStoredPushBinding()).toBeNull();
});
