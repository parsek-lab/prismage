import { useState, type SubmitEvent } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import { approveDeviceSchema, devicePreviewSchema, type TokenScope } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { LoadingState } from '@/components/states';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api, ApiClientError } from '@/lib/api';
import { formatAge } from '@/lib/age';

export function ActivatePage() {
  const { t, i18n } = useTranslation(['cli', 'common']);
  const [params] = useSearchParams();
  const [code, setCode] = useState(params.get('code') ?? '');
  const [lookup, setLookup] = useState(params.get('code') ?? '');
  const [confirmCode, setConfirmCode] = useState('');
  const [scope, setScope] = useState<TokenScope>(
    params.get('scope') === 'write' ? 'write' : 'read',
  );
  const requestedDays = Number(params.get('days') ?? 90);
  const [days, setDays] = useState(
    Number.isInteger(requestedDays) && requestedDays >= 1 && requestedDays <= 365
      ? requestedDays
      : 90,
  );
  const preview = useQuery({
    queryKey: ['device', lookup],
    enabled: !!lookup,
    retry: false,
    queryFn: async () =>
      devicePreviewSchema.parse(
        await api(`/cli/device?${new URLSearchParams({ userCode: lookup })}`),
      ),
  });
  const decision = useMutation({
    mutationFn: async (approve: boolean) => {
      const parsed = approveDeviceSchema.safeParse({
        userCode: lookup,
        scope,
        expiresInDays: days,
      });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      if (approve && confirmCode.replace(/-/g, '').toUpperCase() !== parsed.data.userCode)
        throw new ApiClientError('VALIDATION_ERROR', 400);
      return api(`/cli/device/${approve ? 'approve' : 'deny'}`, {
        method: 'POST',
        body: JSON.stringify(approve ? parsed.data : { userCode: parsed.data.userCode }),
      });
    },
  });
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    setLookup(code);
    decision.reset();
  }
  if (decision.isSuccess) return <p role="status">{t('deviceFinished')}</p>;
  return (
    <section className="flex max-w-xl flex-col gap-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t('activate')}</h1>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="device-code">{t('code')}</FieldLabel>
          <Input
            id="device-code"
            className="font-mono"
            required
            maxLength={9}
            value={code}
            onChange={(e) => setCode(e.target.value)}
          />
        </Field>
        <Button variant="outline" type="submit" className="self-start">
          {t('lookup')}
        </Button>
      </form>
      <ApiErrorMessage error={preview.error ?? decision.error} />
      {lookup && preview.isPending && <LoadingState />}
      {preview.data && (
        <div className="flex flex-col gap-4 border p-4">
          <dl className="flex flex-col gap-2">
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">{t('clientName')}</dt>
              <dd className="text-sm">{preview.data.clientName}</dd>
            </div>
            <div className="flex flex-col gap-1">
              <dt className="text-xs text-muted-foreground">{t('createdAt')}</dt>
              <dd className="text-sm tabular-nums">
                {new Intl.DateTimeFormat(i18n.language, {
                  dateStyle: 'medium',
                  timeStyle: 'short',
                }).format(new Date(preview.data.createdAt))}{' '}
                {formatAge(new Date(preview.data.createdAt))}
              </dd>
            </div>
          </dl>
          <p className="text-sm">{t('deviceWarning')}</p>
          <FieldGroup>
            <Field>
              <FieldLabel>{t('scope')}</FieldLabel>
              <Select value={scope} onValueChange={(v) => setScope(v as TokenScope)}>
                <SelectTrigger aria-label={t('scope')} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="read">{t('read')}</SelectItem>
                  <SelectItem value="write">{t('write')}</SelectItem>
                </SelectContent>
              </Select>
            </Field>
            <Field>
              <FieldLabel htmlFor="device-days">{t('days')}</FieldLabel>
              <Input
                id="device-days"
                type="number"
                min={1}
                max={365}
                value={days}
                onChange={(e) => setDays(Number(e.target.value))}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="confirm-code">{t('confirmCode')}</FieldLabel>
              <Input
                id="confirm-code"
                className="font-mono"
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value)}
              />
            </Field>
          </FieldGroup>
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              variant="outline"
              disabled={decision.isPending}
              onClick={() => decision.mutate(false)}
            >
              {t('deny')}
            </Button>
            <Button disabled={decision.isPending} onClick={() => decision.mutate(true)}>
              {t('approve')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}
