import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { UPLOAD_TYPES, uploadSettingsSchema, type UploadSettings } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { PageHeader } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Input } from '@/components/ui/input';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import { LoadingState } from '@/components/states';
import { useUploadSettings } from '@/features/assets/use-assets';
import { api, ApiClientError } from '@/lib/api';

function UploadSettingsForm({ initial }: { initial: UploadSettings }) {
  const { t } = useTranslation('settings');
  const cache = useQueryClient();
  const [maxBytes, setMaxBytes] = useState(String(initial.maxBytes));
  const [allowedTypes, setAllowedTypes] = useState(initial.allowedTypes);
  const save = useMutation({
    mutationFn: async () => {
      const parsed = uploadSettingsSchema.safeParse({ maxBytes: Number(maxBytes), allowedTypes });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return uploadSettingsSchema.parse(
        await api('/settings/upload', { method: 'PUT', body: JSON.stringify(parsed.data) }),
      );
    },
    onSuccess: (data) => {
      cache.setQueryData(['upload-settings'], data);
    },
  });
  return (
    <form
      className="flex max-w-xl flex-col gap-6"
      onSubmit={(event) => {
        event.preventDefault();
        save.mutate();
      }}
    >
      <FieldGroup className="gap-6">
        <Field>
          <FieldLabel htmlFor="upload-max-bytes">{t('maxBytes')}</FieldLabel>
          <Input
            id="upload-max-bytes"
            className="font-mono"
            type="number"
            min={1}
            max={5368709120}
            step={1}
            required
            value={maxBytes}
            onChange={(event) => {
              setMaxBytes(event.target.value);
              save.reset();
            }}
          />
          <FieldDescription>{t('maxBytesHelp')}</FieldDescription>
        </Field>
        <FieldSet className="gap-3">
          <FieldLegend variant="label">{t('allowedTypes')}</FieldLegend>
          {UPLOAD_TYPES.map((type, index) => (
            <Field key={type} orientation="horizontal">
              <Checkbox
                id={`upload-type-${index}`}
                checked={allowedTypes.includes(type)}
                onCheckedChange={(checked) => {
                  setAllowedTypes((current) =>
                    checked === true
                      ? [...current, type]
                      : current.filter((entry) => entry !== type),
                  );
                  save.reset();
                }}
              />
              <FieldLabel htmlFor={`upload-type-${index}`} className="font-mono font-normal">
                {type}
              </FieldLabel>
            </Field>
          ))}
          <FieldDescription>{t('allowedTypesHelp')}</FieldDescription>
        </FieldSet>
      </FieldGroup>
      <ApiErrorMessage error={save.error} />
      {save.isSuccess && <p role="status">{t('saved')}</p>}
      <Button type="submit" className="self-start" disabled={save.isPending}>
        {t('save')}
      </Button>
    </form>
  );
}
export function SettingsPage() {
  const { t } = useTranslation(['settings', 'common']);
  const settings = useUploadSettings();
  return (
    <section className="flex flex-col gap-6">
      <PageHeader area="admin" title={t('title')} />
      {settings.isPending && <LoadingState />}
      <ApiErrorMessage error={settings.error} />
      {settings.data && <UploadSettingsForm initial={settings.data} />}
    </section>
  );
}
