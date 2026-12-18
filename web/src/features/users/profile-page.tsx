import { useRef, useState, type ReactNode, type SubmitEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleAlert } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import {
  AVATAR_MAX_BYTES,
  AVATAR_TYPES,
  changePasswordSchema,
  meSchema,
  updateProfileSchema,
  type Me,
} from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { useMe } from '@/features/auth/use-me';
import { usePasswordLoginEnabled } from '@/features/auth/use-password-login';
import { api, ApiClientError } from '@/lib/api';

/** Name and avatar appear in many cached lists: refresh them all with the new profile. */
function useSaveMe() {
  const cache = useQueryClient();
  return (data: unknown) => {
    cache.setQueryData(['me'], meSchema.parse(data));
    void cache.invalidateQueries({ predicate: (query) => query.queryKey[0] !== 'me' });
  };
}

function Section({ id, title, children }: { id: string; title: string; children: ReactNode }) {
  return (
    <section aria-labelledby={id} className="flex max-w-xl flex-col gap-4">
      <h2 id={id} className="text-base font-semibold">
        {title}
      </h2>
      {children}
    </section>
  );
}

function ErrorText({ message }: { message: string }) {
  return (
    <Alert variant="destructive">
      <CircleAlert aria-hidden="true" />
      <AlertDescription>{message}</AlertDescription>
    </Alert>
  );
}

function AvatarSection({ me }: { me: Me }) {
  const { t } = useTranslation('users');
  const saveMe = useSaveMe();
  const input = useRef<HTMLInputElement>(null);
  const [invalid, setInvalid] = useState(false);
  const save = useMutation({
    mutationFn: (file: File | null) =>
      file
        ? api('/users/me/avatar', {
            method: 'PUT',
            headers: { 'Content-Type': file.type },
            body: file,
          })
        : api('/users/me/avatar', { method: 'DELETE' }),
    onSuccess: saveMe,
  });
  function pick(file: File | undefined) {
    if (input.current) input.current.value = '';
    if (!file) return;
    save.reset();
    // The server sniffs the bytes; this only spares a doomed upload.
    const ok = AVATAR_TYPES.some((type) => type === file.type) && file.size <= AVATAR_MAX_BYTES;
    setInvalid(!ok);
    if (ok) save.mutate(file);
  }
  return (
    <Section id="profile-avatar" title={t('profile.avatar')}>
      <div className="flex flex-wrap items-center gap-4">
        <Avatar className="size-16">
          <AvatarImage src={me.avatarUrl ?? undefined} alt="" />
          <AvatarFallback>{(me.name ?? me.email).slice(0, 1)}</AvatarFallback>
        </Avatar>
        <input
          ref={input}
          type="file"
          className="sr-only"
          tabIndex={-1}
          aria-label={t('profile.avatarUpload')}
          accept={AVATAR_TYPES.join(',')}
          onChange={(event) => pick(event.target.files?.[0])}
        />
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending}
          onClick={() => input.current?.click()}
        >
          {t('profile.avatarUpload')}
        </Button>
        {me.avatarUrl && (
          <Button
            type="button"
            variant="ghost"
            disabled={save.isPending}
            onClick={() => {
              setInvalid(false);
              save.mutate(null);
            }}
          >
            {t('profile.avatarRemove')}
          </Button>
        )}
      </div>
      <FieldDescription>{t('profile.avatarHelp')}</FieldDescription>
      {invalid && <ErrorText message={t('profile.avatarInvalid')} />}
      <ApiErrorMessage error={save.error} />
    </Section>
  );
}

function NameSection({ me }: { me: Me }) {
  const { t } = useTranslation(['users', 'common']);
  const saveMe = useSaveMe();
  const [name, setName] = useState(me.name ?? '');
  const save = useMutation({
    mutationFn: async () => {
      const parsed = updateProfileSchema.safeParse({ name: name.trim() || null });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return api('/users/me', { method: 'PATCH', body: JSON.stringify(parsed.data) });
    },
    onSuccess: saveMe,
  });
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }
  return (
    <Section id="profile-name" title={t('name')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <Field>
          <FieldLabel htmlFor="profile-name-input">{t('name')}</FieldLabel>
          <Input
            id="profile-name-input"
            maxLength={100}
            value={name}
            onChange={(event) => {
              setName(event.target.value);
              save.reset();
            }}
          />
          <FieldDescription>{t('profile.nameHelp')}</FieldDescription>
        </Field>
        <ApiErrorMessage error={save.error} />
        {save.isSuccess && <p role="status">{t('profile.saved')}</p>}
        <Button type="submit" className="self-start" disabled={save.isPending}>
          {t('common:save')}
        </Button>
      </form>
    </Section>
  );
}

const PASSWORD_ERRORS: Record<string, string> = {
  FORBIDDEN: 'profile.wrongPassword',
  CONFLICT: 'profile.noPassword',
  RATE_LIMITED: 'profile.rateLimited',
};

function PasswordSection() {
  const { t } = useTranslation('users');
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      const parsed = changePasswordSchema.safeParse({ currentPassword, newPassword });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      await api('/users/me/password', { method: 'POST', body: JSON.stringify(parsed.data) });
    },
    onSuccess: () => {
      setCurrentPassword('');
      setNewPassword('');
    },
  });
  const known = save.error instanceof ApiClientError ? PASSWORD_ERRORS[save.error.code] : undefined;
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }
  return (
    <Section id="profile-password" title={t('profile.password')}>
      <form onSubmit={submit} className="flex flex-col gap-4">
        <FieldGroup>
          <Field>
            <FieldLabel htmlFor="profile-current-password">
              {t('profile.currentPassword')}
            </FieldLabel>
            <Input
              id="profile-current-password"
              type="password"
              autoComplete="current-password"
              required
              maxLength={256}
              value={currentPassword}
              onChange={(event) => {
                setCurrentPassword(event.target.value);
                save.reset();
              }}
            />
          </Field>
          <Field>
            <FieldLabel htmlFor="profile-new-password">{t('profile.newPassword')}</FieldLabel>
            <Input
              id="profile-new-password"
              type="password"
              autoComplete="new-password"
              required
              minLength={8}
              maxLength={256}
              value={newPassword}
              onChange={(event) => {
                setNewPassword(event.target.value);
                save.reset();
              }}
            />
            <FieldDescription>{t('profile.passwordHelp')}</FieldDescription>
          </Field>
        </FieldGroup>
        {known ? <ErrorText message={t(known)} /> : <ApiErrorMessage error={save.error} />}
        {save.isSuccess && <p role="status">{t('profile.passwordChanged')}</p>}
        <Button type="submit" className="self-start" disabled={save.isPending}>
          {t('profile.changePassword')}
        </Button>
      </form>
    </Section>
  );
}

export function ProfilePage() {
  const { t } = useTranslation('users');
  const me = useMe();
  const passwordLogin = usePasswordLoginEnabled();
  if (!me.data) return null;
  return (
    <Page header={<PageHeader title={t('profile.title')} description={me.data.email} />}>
      <div className="flex flex-col gap-10">
        <AvatarSection me={me.data} />
        <NameSection me={me.data} />
        {passwordLogin && <PasswordSection />}
      </div>
    </Page>
  );
}
