import { pushSubscriptionSchema, type PushSubscription as PushSubscriptionPayload } from 'shared';
import { PushBrowserError } from './push-errors';

/**
 * Browser-only push plumbing. Nothing here talks to the API: the settings page
 * persists the result with the authenticated enrollment route.
 */

export const PUSH_SW_PATH = '/push-sw.js';
export const PUSH_BINDING_STORAGE_KEY = 'prismage-push-binding-v1';
const PUSH_DB_NAME = 'prismage-push';

/** Binding saved after a successful enrollment, so a later Confirm can reuse it. */
export type StoredPushBinding = {
  userId: string;
  bindingId: string;
  endpoint: string;
  keyId: string;
};

export type PushPermission = 'granted' | 'denied' | 'default' | 'unsupported';

export type PushEnvironment = {
  /** Every required API is present, the context is secure and no installation is required. */
  supported: boolean;
  secureContext: boolean;
  /** iOS/iPadOS only expose Web Push from a Home Screen installation (documented 16.4 baseline). */
  needsInstallation: boolean;
  permission: PushPermission;
};

type PushCapableWindow = Window & {
  PushManager?: unknown;
  Notification?: {
    permission: NotificationPermission;
    requestPermission?: () => Promise<NotificationPermission>;
  };
};

type PushCapableNavigator = Navigator & {
  serviceWorker?: ServiceWorkerContainer;
  maxTouchPoints?: number;
  standalone?: boolean;
};

function isIos(nav: PushCapableNavigator): boolean {
  return (
    /iPad|iPhone|iPod/.test(nav.userAgent) ||
    (nav.platform === 'MacIntel' && (nav.maxTouchPoints ?? 0) > 1)
  );
}

function isStandalone(win: Window, nav: PushCapableNavigator): boolean {
  if (nav.standalone === true) return true;
  try {
    return win.matchMedia?.('(display-mode: standalone)').matches === true;
  } catch {
    return false;
  }
}

export function readPushEnvironment(
  win: PushCapableWindow = window,
  nav: PushCapableNavigator = navigator,
): PushEnvironment {
  const secureContext = win.isSecureContext === true;
  const needsInstallation = isIos(nav) && !isStandalone(win, nav);
  const apis =
    'serviceWorker' in nav &&
    'PushManager' in win &&
    'Notification' in win &&
    typeof win.Notification?.requestPermission === 'function';
  const supported = secureContext && apis && !needsInstallation;
  return {
    supported,
    secureContext,
    needsInstallation,
    permission: supported ? win.Notification!.permission : 'unsupported',
  };
}

/** Requests the browser permission. Must be called synchronously from the click handler. */
export async function requestPushPermission(
  win: PushCapableWindow = window,
): Promise<PushPermission> {
  const request = win.Notification?.requestPermission;
  if (typeof request !== 'function') return 'unsupported';
  return request.call(win.Notification);
}

function base64UrlToBytes(value: string): Uint8Array<ArrayBuffer> {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized.padEnd(Math.ceil(normalized.length / 4) * 4, '=');
  const binary = atob(padded);
  const bytes = new Uint8Array(new ArrayBuffer(binary.length));
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

/** Registration can resolve before activation; PushManager.subscribe requires an active worker. */
export function waitForActivePushWorker(registration: ServiceWorkerRegistration): Promise<void> {
  if (registration.active?.state === 'activated') return Promise.resolve();
  return new Promise((resolve, reject) => {
    const workers = new Set<ServiceWorker>();
    const cleanup = () => {
      clearTimeout(timer);
      registration.removeEventListener('updatefound', check);
      workers.forEach((worker) => worker.removeEventListener('statechange', check));
    };
    const check = () => {
      if (registration.active?.state === 'activated') {
        cleanup();
        resolve();
        return;
      }
      for (const worker of [registration.installing, registration.waiting, registration.active]) {
        if (worker && !workers.has(worker)) {
          workers.add(worker);
          worker.addEventListener('statechange', check);
        }
      }
    };
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new PushBrowserError(
          'worker',
          new DOMException('Worker activation timeout', 'TimeoutError'),
        ),
      );
    }, 10_000);
    registration.addEventListener('updatefound', check);
    check();
  });
}

/** Prepare the activated root worker without asking for permission or enrolling a device. */
export async function ensurePushRegistration(): Promise<ServiceWorkerRegistration> {
  try {
    const container = navigator.serviceWorker;
    const registration =
      (await container.getRegistration(PUSH_SW_PATH)) ??
      (await container.register(PUSH_SW_PATH, { scope: '/' }));
    await waitForActivePushWorker(registration);
    return registration;
  } catch (error) {
    if (error instanceof PushBrowserError) throw error;
    throw new PushBrowserError('worker', error);
  }
}

export async function currentBrowserSubscription(): Promise<PushSubscription | null> {
  const registration = await ensurePushRegistration();
  return registration.pushManager.getSubscription();
}

/** Subscribes this browser profile. Only call with permission already granted. */
export async function subscribeBrowserPush(publicKey: string): Promise<PushSubscription> {
  const registration = await ensurePushRegistration();
  return registration.pushManager.subscribe({
    userVisibleOnly: true,
    applicationServerKey: base64UrlToBytes(publicKey),
  });
}

export async function unsubscribeBrowserPush(): Promise<void> {
  if (!('serviceWorker' in navigator)) return;
  const registration = await navigator.serviceWorker.getRegistration(PUSH_SW_PATH);
  const subscription = await registration?.pushManager.getSubscription();
  await subscription?.unsubscribe();
}

export function browserSubscriptionPayload(
  subscription: PushSubscription,
): PushSubscriptionPayload {
  const json = subscription.toJSON();
  return pushSubscriptionSchema.parse({
    endpoint: json.endpoint,
    expirationTime: json.expirationTime ?? null,
    keys: { p256dh: json.keys?.p256dh, auth: json.keys?.auth },
  });
}

/** Bounded, human-readable device label sent at enrollment; never a secret. */
export function deviceLabel(nav: Navigator = navigator): string {
  const ua = nav.userAgent;
  const browser = /Edg\//.test(ua)
    ? 'Edge'
    : /Firefox\//.test(ua)
      ? 'Firefox'
      : /Chrome\/|Chromium\//.test(ua)
        ? 'Chrome'
        : /Safari\//.test(ua)
          ? 'Safari'
          : 'Browser';
  const platform = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad|iPod/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac OS X/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '';
  return (platform ? `${browser} on ${platform}` : browser).slice(0, 80);
}

/** Local record used only to Confirm or clean up this browser's own enrollment. */
export function readStoredPushBinding(): StoredPushBinding | null {
  try {
    const raw = localStorage.getItem(PUSH_BINDING_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredPushBinding>;
    return typeof parsed.userId === 'string' &&
      typeof parsed.bindingId === 'string' &&
      typeof parsed.endpoint === 'string' &&
      typeof parsed.keyId === 'string'
      ? {
          userId: parsed.userId,
          bindingId: parsed.bindingId,
          endpoint: parsed.endpoint,
          keyId: parsed.keyId,
        }
      : null;
  } catch {
    return null;
  }
}

export function storePushBinding(binding: StoredPushBinding): void {
  try {
    localStorage.setItem(PUSH_BINDING_STORAGE_KEY, JSON.stringify(binding));
  } catch {
    // Storage may be unavailable in private contexts; enrollment itself already succeeded.
  }
}

export function clearStoredPushBinding(): void {
  try {
    localStorage.removeItem(PUSH_BINDING_STORAGE_KEY);
  } catch {
    // Nothing else to do.
  }
}

function openPushDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  return new Promise((resolve) => {
    const request = indexedDB.open(PUSH_DB_NAME, 1);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('events'))
        db.createObjectStore('events', { keyPath: 'id' });
      if (!db.objectStoreNames.contains('binding'))
        db.createObjectStore('binding', { keyPath: 'key' });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

/**
 * Mirrors the active binding where the service worker can read it, so a known
 * stale binding can be ignored when the notification arrives.
 */
export async function writeWorkerBinding(bindingId: string): Promise<void> {
  const db = await openPushDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    const transaction = db.transaction('binding', 'readwrite');
    transaction.objectStore('binding').put({ key: 'active', bindingId });
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => resolve();
    transaction.onabort = () => resolve();
  });
  db.close();
}

/** Best-effort local cleanup: dedup state and the worker's binding copy. */
export async function clearWorkerState(): Promise<void> {
  if (typeof indexedDB === 'undefined') return;
  await new Promise<void>((resolve) => {
    const request = indexedDB.deleteDatabase(PUSH_DB_NAME);
    request.onsuccess = () => resolve();
    request.onerror = () => resolve();
    request.onblocked = () => resolve();
  });
}

/**
 * Logout cleanup: unsubscribe this browser and forget the binding. Never awaited
 * by the sign-out request and never a condition for it.
 */
export async function cleanupPushOnLogout(): Promise<void> {
  await Promise.allSettled([
    (async () => {
      try {
        await unsubscribeBrowserPush();
      } catch {
        // Best effort only.
      }
    })(),
    (async () => {
      clearStoredPushBinding();
      await clearWorkerState();
    })(),
  ]);
}
