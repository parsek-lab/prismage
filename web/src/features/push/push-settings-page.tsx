import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { BellRing, Smartphone } from 'lucide-react';
import { PUSH_TYPES, type PushType } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { LoadingState } from '@/components/states';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { Switch } from '@/components/ui/switch';
import { useMe } from '@/features/auth/use-me';
import { ApiClientError } from '@/lib/api';
import { PushBrowserError, type PushBrowserStage } from './push-errors';
import {
  browserSubscriptionPayload,
  cleanupPushOnLogout,
  clearStoredPushBinding,
  clearWorkerState,
  deviceLabel,
  ensurePushRegistration,
  readPushEnvironment,
  readStoredPushBinding,
  requestPushPermission,
  storePushBinding,
  subscribeBrowserPush,
  writeWorkerBinding,
  type PushPermission,
  type StoredPushBinding,
} from './push-browser';
import {
  usePushCapability,
  usePushDevices,
  usePushPreferences,
  useRegisterPushDevice,
  useRevokePushDevice,
  useSavePushPreferences,
} from './use-push';

/** Server-side save failures the settings page can explain instead of a generic error. */
function PushError({ error }: { error: unknown }) {
  const { t } = useTranslation(['push', 'common']);
  if (!error) return null;
  if (error instanceof PushBrowserError)
    return (
      <Alert variant="destructive" role="alert">
        <AlertDescription>
          {t(`errors.browser.${error.stage}`, { code: error.code })}
        </AlertDescription>
      </Alert>
    );
  if (error instanceof ApiClientError && error.code === 'CONFLICT')
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('errors.conflict')}</AlertDescription>
      </Alert>
    );
  if (error instanceof ApiClientError && error.code === 'PUSH_UNAVAILABLE')
    return (
      <Alert variant="destructive">
        <AlertDescription>{t('common:errors.PUSH_UNAVAILABLE')}</AlertDescription>
      </Alert>
    );
  return <ApiErrorMessage error={error} />;
}

function useDateFormat() {
  const { i18n } = useTranslation();
  return (value: string) =>
    new Intl.DateTimeFormat(i18n.language, { dateStyle: 'medium' }).format(new Date(value));
}

export function PushSettingsPage() {
  const { t } = useTranslation(['push', 'common']);
  const formatDate = useDateFormat();
  const me = useMe();
  // Feature detection only: nothing here requests permission.
  const environment = useMemo(() => readPushEnvironment(), []);
  const capabilityQuery = usePushCapability();
  const preferencesQuery = usePushPreferences();
  const devicesQuery = usePushDevices();
  const savePreferences = useSavePushPreferences();
  const register = useRegisterPushDevice();
  const revoke = useRevokePushDevice();

  const [permission, setPermission] = useState<PushPermission>(environment.permission);
  const [registration, setRegistration] = useState<ServiceWorkerRegistration | null>(null);
  const [registrationFailed, setRegistrationFailed] = useState(false);
  const [subscription, setSubscription] = useState<PushSubscription | null>(null);
  // Only this account's own binding is used; another account's record is never reused.
  const [storedBinding, setStoredBinding] = useState<StoredPushBinding | null>(() =>
    readStoredPushBinding(),
  );
  const meId = me.data?.id;
  const binding = storedBinding && storedBinding.userId === meId ? storedBinding : null;
  const [staleDevice, setStaleDevice] = useState(false);
  const [actionError, setActionError] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  const confirmed = useRef(false);

  const capability = capabilityQuery.data;
  const preferences = preferencesQuery.data;
  const devices = devicesQuery.data?.items ?? [];
  const thisDevice = devices.find((device) => device.currentSession && device.state === 'active');
  const enrolled =
    Boolean(thisDevice) &&
    subscription !== null &&
    binding?.keyId === capability?.keyId &&
    binding?.endpoint === subscription.endpoint;

  // Prepare the service worker before offering an actionable button. No prompt, no network save.
  useEffect(() => {
    if (!environment.supported) return;
    let active = true;
    ensurePushRegistration()
      .then((value) => {
        if (!active) return;
        setRegistration(value);
        setRegistrationFailed(false);
      })
      .catch((error) => {
        if (active) {
          setRegistrationFailed(true);
          setActionError(error);
        }
      });
    return () => {
      active = false;
    };
  }, [environment.supported]);

  useEffect(() => {
    if (!registration) return;
    let active = true;
    registration.pushManager
      .getSubscription()
      .then((value) => {
        if (active) setSubscription(value);
      })
      .catch(() => undefined);
    return () => {
      active = false;
    };
  }, [registration]);

  // Account switch: drop the previous account's binding and its browser subscription.
  useEffect(() => {
    if (!meId) return;
    const stored = readStoredPushBinding();
    if (!stored || stored.userId === meId) return;
    clearStoredPushBinding();
    void cleanupPushOnLogout();
  }, [meId]);

  // Background confirm of the saved binding only. A conflict clears the binding; it never enables.
  useEffect(() => {
    if (confirmed.current) return;
    if (!capability?.ready || !capability.keyId || !capability.publicKey) return;
    if (!preferences || !binding || !subscription || binding.userId !== meId) return;
    if (binding.endpoint !== subscription.endpoint || binding.keyId !== capability.keyId) return;
    confirmed.current = true;
    register.mutate(
      {
        revision: preferences.revision,
        intent: 'confirm',
        bindingId: binding.bindingId,
        keyId: binding.keyId,
        label: deviceLabel(),
        subscription: browserSubscriptionPayload(subscription),
      },
      {
        onError: (error) => {
          if (!(error instanceof ApiClientError) || error.code !== 'CONFLICT') return;
          clearStoredPushBinding();
          setStoredBinding(null);
          setStaleDevice(true);
          void clearWorkerState();
        },
      },
    );
  }, [binding, capability, meId, preferences, register, subscription]);

  /** Explicit opt-in: permission first (inside the gesture), then server persistence. */
  async function enableOnThisDevice() {
    if (!registration || !capability?.ready || !capability.publicKey || !capability.keyId) return;
    if (!preferences || !meId) return;
    setActionError(null);
    setStaleDevice(false);
    setBusy(true);
    let browserStage: PushBrowserStage | null = 'permission';
    try {
      let current = permission;
      if (current === 'default') {
        current = await requestPushPermission();
        setPermission(current);
      }
      if (current !== 'granted') return;
      browserStage = 'subscription';
      let existing = await registration.pushManager.getSubscription();
      // A subscription this account cannot prove it owns is dropped, never transferred.
      if (
        existing &&
        (!binding || existing.endpoint !== binding.endpoint || binding.keyId !== capability.keyId)
      ) {
        await existing.unsubscribe();
        existing = null;
      }
      const browserSubscription = existing ?? (await subscribeBrowserPush(capability.publicKey));
      setSubscription(browserSubscription);
      browserStage = 'payload';
      const payload = browserSubscriptionPayload(browserSubscription);
      browserStage = null;
      let saved = preferences;
      if (!saved.pushEnabled)
        saved = await savePreferences.mutateAsync({
          pushEnabled: true,
          revision: saved.revision,
        });
      const result = await register.mutateAsync({
        revision: saved.revision,
        intent: 'enable',
        bindingId: null,
        keyId: capability.keyId,
        label: deviceLabel(),
        subscription: payload,
      });
      const stored: StoredPushBinding = {
        userId: meId,
        bindingId: result.bindingId,
        endpoint: browserSubscription.endpoint,
        keyId: capability.keyId,
      };
      storePushBinding(stored);
      // Enrollment just confirmed this binding; do not schedule a redundant background confirm.
      confirmed.current = true;
      setStoredBinding(stored);
      await writeWorkerBinding(result.bindingId);
    } catch (error) {
      setActionError(
        error instanceof PushBrowserError || error instanceof ApiClientError || !browserStage
          ? error
          : new PushBrowserError(browserStage, error),
      );
      // Nothing is persisted for this account: do not leave an unowned subscription behind.
      if (!readStoredPushBinding()) {
        const current = await registration.pushManager.getSubscription().catch(() => null);
        await current?.unsubscribe().catch(() => undefined);
        setSubscription(null);
      }
    } finally {
      setBusy(false);
    }
  }

  async function disableOnThisDevice() {
    setActionError(null);
    setBusy(true);
    try {
      if (thisDevice) await revoke.mutateAsync(thisDevice.id);
      await cleanupPushOnLogout();
      setStoredBinding(null);
      setSubscription(null);
      setStaleDevice(false);
    } catch (error) {
      setActionError(error);
    } finally {
      setBusy(false);
    }
  }

  async function revokeDevice(id: string) {
    setActionError(null);
    setBusy(true);
    try {
      await revoke.mutateAsync(id);
      if (thisDevice?.id === id) {
        await cleanupPushOnLogout();
        setStoredBinding(null);
        setSubscription(null);
      }
    } catch (error) {
      setActionError(error);
    } finally {
      setBusy(false);
    }
  }

  function changeMaster(enabled: boolean) {
    if (!preferences) return;
    savePreferences.mutate({ pushEnabled: enabled, revision: preferences.revision });
  }

  function changeType(type: PushType, enabled: boolean) {
    if (!preferences) return;
    savePreferences.mutate({ types: { [type]: enabled }, revision: preferences.revision });
  }

  const loading = capabilityQuery.isPending || preferencesQuery.isPending;
  const serverReason = capability?.ready ? null : (capability?.reason ?? 'configuration');

  return (
    <Page header={<PageHeader title={t('title')} description={t('description')} />}>
      <PushError error={capabilityQuery.error ?? preferencesQuery.error} />
      {loading && <LoadingState shape="detail" />}

      <div className="grid items-start gap-8 lg:grid-cols-2">
        <div className="min-w-0 space-y-8">
          <section aria-labelledby="push-device" className="flex flex-col gap-3">
            <h2 id="push-device" className="flex items-center gap-2 text-base font-semibold">
              <Smartphone aria-hidden="true" className="size-4" />
              {t('device.title')}
            </h2>
            <p role="note" className="rounded-md border bg-muted/50 p-3 text-sm">
              {t('device.chromeOnly')}
            </p>
            <p className="text-sm text-muted-foreground">{t('device.description')}</p>
            <p className="text-sm text-muted-foreground">{t('device.lockScreen')}</p>

            {!environment.supported ? (
              <Alert>
                <BellRing aria-hidden="true" />
                <AlertTitle>{t('device.unsupportedTitle')}</AlertTitle>
                <AlertDescription>
                  {environment.needsInstallation
                    ? t('device.install')
                    : !environment.secureContext
                      ? t('device.insecure')
                      : t('device.unsupported')}
                </AlertDescription>
              </Alert>
            ) : permission === 'denied' ? (
              <Alert>
                <BellRing aria-hidden="true" />
                <AlertTitle>{t('device.deniedTitle')}</AlertTitle>
                <AlertDescription>{t('device.deniedHelp')}</AlertDescription>
              </Alert>
            ) : enrolled && thisDevice ? (
              <div className="flex flex-col gap-2 rounded-md border p-3">
                <p className="flex flex-wrap items-center gap-2 text-sm">
                  {t('device.active')}
                  <Badge variant="secondary">{thisDevice.label ?? t('devices.unnamed')}</Badge>
                </p>
                <p className="text-xs text-muted-foreground">
                  {t('devices.lastConfirmed', { date: formatDate(thisDevice.lastConfirmedAt) })}
                </p>
                <div>
                  <Button
                    variant="outline"
                    disabled={busy}
                    onClick={() => void disableOnThisDevice()}
                  >
                    {t('device.disable')}
                  </Button>
                </div>
              </div>
            ) : (
              <div className="flex flex-col gap-2">
                <p className="text-sm text-muted-foreground">
                  {thisDevice
                    ? t('device.missingSubscription')
                    : subscription
                      ? t('device.grantedNotEnrolled')
                      : t('device.notEnrolled')}
                </p>
                <div className="flex flex-wrap items-center gap-2">
                  <Button
                    disabled={
                      busy || !registration || !capability?.ready || savePreferences.isPending
                    }
                    onClick={() => void enableOnThisDevice()}
                  >
                    {busy ? t('device.enabling') : t('device.enable')}
                  </Button>
                  {registrationFailed && (
                    <span className="text-xs text-muted-foreground">
                      {t('device.workerFailed')}
                    </span>
                  )}
                </div>
                <p className="text-xs text-muted-foreground">{t('device.permissionHint')}</p>
              </div>
            )}

            {staleDevice && (
              <p role="status" className="text-sm text-muted-foreground">
                {t('device.stale')}
              </p>
            )}
            <PushError error={actionError} />
          </section>

          <section aria-labelledby="push-devices" className="flex flex-col gap-3">
            <h2 id="push-devices" className="text-base font-semibold">
              {t('devices.title')}
            </h2>
            <p className="text-sm text-muted-foreground">{t('devices.description')}</p>
            {devicesQuery.isPending && <LoadingState shape="table" />}
            <ApiErrorMessage error={devicesQuery.error} />
            {devicesQuery.data && devices.length === 0 && (
              <p className="text-sm text-muted-foreground">{t('devices.empty')}</p>
            )}
            {devices.length > 0 && (
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('devices.columns.device')}</TableHead>
                    <TableHead>{t('devices.columns.state')}</TableHead>
                    <TableHead>{t('devices.columns.lastConfirmed')}</TableHead>
                    <TableHead>{t('devices.columns.actions')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {devices.map((device) => {
                    const label = device.label ?? t('devices.unnamed');
                    return (
                      <TableRow key={device.id}>
                        <TableCell className="min-w-0 whitespace-normal">
                          <span className="flex flex-wrap items-center gap-2">
                            <span className="[overflow-wrap:anywhere]">{label}</span>
                            {device.currentSession && (
                              <Badge variant="outline">{t('devices.current')}</Badge>
                            )}
                          </span>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={device.state === 'active' ? 'secondary' : 'outline'}
                            className="whitespace-nowrap"
                          >
                            {t(`devices.states.${device.state}`)}
                          </Badge>
                        </TableCell>
                        <TableCell className="whitespace-nowrap text-xs tabular-nums">
                          {formatDate(device.lastConfirmedAt)}
                        </TableCell>
                        <TableCell>
                          <Button
                            variant="outline"
                            size="sm"
                            disabled={busy || device.state === 'revoked'}
                            aria-label={t('devices.revokeFor', { name: label })}
                            onClick={() => void revokeDevice(device.id)}
                          >
                            {t('devices.revoke')}
                          </Button>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            )}
          </section>
        </div>
        <div className="min-w-0 space-y-8">
          {preferences && (
            <section aria-labelledby="push-account" className="flex flex-col gap-3">
              <h2 id="push-account" className="text-base font-semibold">
                {t('account.title')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('account.description')}</p>
              <FieldGroup className="gap-3">
                <Field orientation="horizontal">
                  <FieldLabel htmlFor="push-master" className="flex-col items-start">
                    <span className="text-sm font-medium">{t('account.label')}</span>
                    <FieldDescription>{t('account.help')}</FieldDescription>
                  </FieldLabel>
                  <Switch
                    id="push-master"
                    checked={preferences.pushEnabled}
                    disabled={
                      savePreferences.isPending || (!capability?.ready && !preferences.pushEnabled)
                    }
                    aria-label={t('account.label')}
                    onCheckedChange={changeMaster}
                  />
                </Field>
              </FieldGroup>
              {capability && !capability.ready && serverReason && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t(`server.${serverReason}`)} {t('server.pauseNote')}
                </p>
              )}
              {preferences.pushEnabled && !thisDevice && (
                <p role="status" className="text-sm text-muted-foreground">
                  {t('account.noDevice')}
                </p>
              )}
            </section>
          )}
          {preferences && (
            <section aria-labelledby="push-types" className="flex flex-col gap-3">
              <h2 id="push-types" className="text-base font-semibold">
                {t('types.title')}
              </h2>
              <p className="text-sm text-muted-foreground">{t('types.description')}</p>
              <FieldSet>
                <FieldLegend className="sr-only">{t('types.legend')}</FieldLegend>
                <FieldGroup className="gap-3">
                  {PUSH_TYPES.map((type) => (
                    <Field key={type} orientation="horizontal">
                      <FieldLabel htmlFor={`push-type-${type}`} className="flex-col items-start">
                        <span className="text-sm font-medium">{t(`types.${type}.label`)}</span>
                        <FieldDescription>{t(`types.${type}.description`)}</FieldDescription>
                      </FieldLabel>
                      <Switch
                        id={`push-type-${type}`}
                        checked={preferences.types[type]}
                        disabled={savePreferences.isPending}
                        aria-label={t(`types.${type}.label`)}
                        onCheckedChange={(checked) => changeType(type, checked)}
                      />
                    </Field>
                  ))}
                </FieldGroup>
              </FieldSet>
              <ApiErrorMessage error={savePreferences.error} />
            </section>
          )}
        </div>
      </div>
    </Page>
  );
}
