import { useEffect, useState } from 'react';
import { BellRing } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useMe } from '@/features/auth/use-me';
import { readPushEnvironment, readStoredPushBinding } from './push-browser';
import { usePushCapability, usePushDevices, usePushPreferences } from './use-push';

/** A settings link only: never requests permission, registers a worker or enrolls a device. */
export function PushHeaderPrompt() {
  const { t } = useTranslation('push');
  const me = useMe();
  const userId = me.data?.id;
  const authenticated = Boolean(userId);
  const capability = usePushCapability(authenticated);
  const preferences = usePushPreferences(authenticated);
  const devices = usePushDevices(authenticated);
  const [browserActive, setBrowserActive] = useState<boolean | null>(null);

  useEffect(() => {
    if (!userId) return;
    let stopped = false;
    let sequence = 0;
    const check = async () => {
      const current = ++sequence;
      let active = false;
      try {
        const environment = readPushEnvironment();
        const binding = readStoredPushBinding();
        if (
          environment.supported &&
          environment.permission === 'granted' &&
          binding?.userId === userId &&
          binding.keyId === capability.data?.keyId
        ) {
          // Read only; do not install a worker merely to show the header.
          const registration = await navigator.serviceWorker.getRegistration('/push-sw.js');
          const subscription = await registration?.pushManager.getSubscription();
          active = Boolean(subscription && subscription.endpoint === binding.endpoint);
        }
      } catch {
        // An unavailable browser subscription needs attention in settings, not a silent re-enrollment.
      }
      if (!stopped && current === sequence) setBrowserActive(active);
    };
    void check();
    const visibility = () => {
      if (document.visibilityState === 'visible') void check();
    };
    window.addEventListener('focus', check);
    window.addEventListener('storage', check);
    document.addEventListener('visibilitychange', visibility);
    return () => {
      stopped = true;
      window.removeEventListener('focus', check);
      window.removeEventListener('storage', check);
      document.removeEventListener('visibilitychange', visibility);
    };
  }, [userId, capability.data?.keyId, preferences.data?.revision, devices.data]);

  // Do not claim push is disabled while authentication/server status is unknown.
  if (
    !authenticated ||
    browserActive === null ||
    !capability.data ||
    !preferences.data ||
    !devices.data ||
    capability.isError ||
    preferences.isError ||
    devices.isError
  )
    return null;
  const enabled =
    capability.data.ready &&
    preferences.data.pushEnabled &&
    browserActive &&
    devices.data.items.some((device) => device.currentSession && device.state === 'active');
  if (enabled) return null;
  return (
    <Link
      to="/settings/notifications"
      className="inline-flex min-h-9 items-center justify-center gap-1.5 rounded-sm px-1 text-center text-sm font-medium text-primary underline underline-offset-4 hover:no-underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <BellRing className="size-4 shrink-0" aria-hidden="true" />
      {t('enableHeader')}
    </Link>
  );
}
