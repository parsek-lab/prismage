import { useTranslation } from 'react-i18next';
import { Navigate, useSearchParams } from 'react-router';
import { AUTH_ERRORS, type AuthError } from 'shared';
import logo from '@/assets/logo.svg';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { ThemeSwitcher } from '@/features/theme/theme-switcher';
import { loginReturnPath } from '@/features/push/notification-link';
import { PasswordForm } from './password-form';
import { usePasswordLoginEnabled } from './use-password-login';
import { useMe } from './use-me';

export function LoginPage() {
  const { t } = useTranslation('auth');
  const [params] = useSearchParams();
  const me = useMe();
  const passwordLogin = usePasswordLoginEnabled();
  // Same-origin return only: existing CLI activation, or a notification deep link.
  const returnTo = loginReturnPath(params.get('next'));
  if (me.data) return <Navigate to={returnTo} replace />;
  const error = params.get('error');
  const code = AUTH_ERRORS.includes(error as AuthError) ? error : 'provider_error';
  return (
    <div className="min-h-screen">
      <header className="flex justify-end p-4">
        <ThemeSwitcher />
      </header>
      <main className="mx-auto max-w-md space-y-8 p-8">
        <img src={logo} alt={t('logo.full')} className="mx-auto w-full max-w-xs" />
        <Card>
          <CardHeader>
            <CardTitle>{t('title')}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-4">
            {error && <p role="alert">{t(`errors.${code}`)}</p>}
            <Button asChild>
              <a
                href={
                  returnTo === '/'
                    ? '/api/auth/google'
                    : `/api/auth/google?${new URLSearchParams({ next: returnTo })}`
                }
              >
                {t('signIn')}
              </a>
            </Button>
            {/* shortcut: temporary password login, remove when SSO is the only login */}
            {passwordLogin && <PasswordForm />}
          </CardContent>
        </Card>
      </main>
    </div>
  );
}
