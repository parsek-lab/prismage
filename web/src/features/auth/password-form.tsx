import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { passwordLoginSchema } from 'shared';
import { z } from 'zod';
import { Button } from '@/components/ui/button';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

// shortcut: temporary password login, remove when SSO is the only login
const formSchema = z.object({
  email: passwordLoginSchema.shape.email,
  password: passwordLoginSchema.shape.password,
});
type FormValues = z.input<typeof formSchema>;
class HttpError extends Error {
  constructor(readonly status: number) {
    super(String(status));
  }
}

export function PasswordForm() {
  const { t } = useTranslation('auth');
  const cache = useQueryClient();
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: { email: '', password: '' },
  });
  const login = useMutation({
    // Plain fetch: api() clears the whole cache on a 401, which would drop this error.
    mutationFn: async (input: FormValues) => {
      const response = await fetch('/api/auth/password', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Requested-With': 'prismage' },
        credentials: 'same-origin',
        body: JSON.stringify(input),
      });
      if (!response.ok) throw new HttpError(response.status);
    },
    onSuccess: () => cache.invalidateQueries({ queryKey: ['me'] }),
  });
  const error = login.error;
  const code =
    error instanceof HttpError && error.status === 401
      ? 'invalid_credentials'
      : error instanceof HttpError && error.status === 429
        ? 'rate_limited'
        : 'password_error';
  return (
    <form
      onSubmit={(event) => void form.handleSubmit((values) => login.mutate(values))(event)}
      className="flex flex-col gap-4"
    >
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="login-email">{t('password.email')}</FieldLabel>
          <Input
            id="login-email"
            type="email"
            autoComplete="username"
            {...form.register('email')}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor="login-password">{t('password.password')}</FieldLabel>
          <Input
            id="login-password"
            type="password"
            autoComplete="current-password"
            {...form.register('password')}
          />
        </Field>
      </FieldGroup>
      {error && <p role="alert">{t(`password.errors.${code}`)}</p>}
      <Button type="submit" disabled={login.isPending}>
        {t('password.submit')}
      </Button>
    </form>
  );
}
