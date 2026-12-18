import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate } from 'react-router';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuCheckboxItem,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { api, clearSession } from '@/lib/api';
import { CLI_GUIDE_ORIGIN_KEY } from '@/features/cli/navigation';
import { ThemeRadioGroup } from '@/features/theme/theme-switcher';
import { LANGUAGE_ICON, LanguageRadioGroup } from '@/features/language/language-radio-group';
import { cleanupPushOnLogout } from '@/features/push/push-browser';
import { useMe } from './use-me';
import { useAdminMode } from './admin-mode';

export function UserMenu() {
  const { t } = useTranslation(['auth', 'common', 'cli', 'push', 'changelog', 'users']);
  const me = useMe();
  const adminMode = useAdminMode();
  const navigate = useNavigate();
  const location = useLocation();
  const [error, setError] = useState(false);
  const [pending, setPending] = useState(false);
  if (!me.data) return null;
  async function logout() {
    setPending(true);
    setError(false);
    // Best effort: never a condition for server sign-out, never awaited.
    void cleanupPushOnLogout();
    try {
      await api('/auth/logout', { method: 'POST' });
      clearSession();
      void navigate('/login');
    } catch {
      setError(true);
    } finally {
      setPending(false);
    }
  }
  return (
    <div className="flex items-center gap-2">
      {error && <span role="alert">{t('common:errors.INTERNAL_ERROR')}</span>}
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" disabled={pending}>
            <Avatar>
              <AvatarImage src={me.data.avatarUrl ?? undefined} alt="" />
              <AvatarFallback>{(me.data.name ?? me.data.email).slice(0, 1)}</AvatarFallback>
            </Avatar>
            <span className="max-lg:sr-only">{me.data.name ?? me.data.email}</span>
          </Button>
        </DropdownMenuTrigger>
        {/* Bounded so the admin-mode label stays on one line without overflowing phones. */}
        <DropdownMenuContent align="end" className="w-64 max-w-[calc(100vw-2rem)]">
          <DropdownMenuItem asChild>
            <Link to="/settings/profile">{t('users:profile.menu')}</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/settings/notifications">{t('push:menu')}</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/settings/tokens">{t('cli:tokens')}</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/cli" state={{ [CLI_GUIDE_ORIGIN_KEY]: location }}>
              {t('cli:installTitle')}
            </Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/changelog">{t('changelog:menu')}</Link>
          </DropdownMenuItem>
          {me.data.isAdmin && (
            <DropdownMenuCheckboxItem
              checked={adminMode.enabled}
              onCheckedChange={adminMode.setEnabled}
            >
              {t('adminMode')}
            </DropdownMenuCheckboxItem>
          )}
          <DropdownMenuSeparator />
          <DropdownMenuLabel className="flex items-center gap-1.5 text-xs text-muted-foreground">
            <LANGUAGE_ICON className="size-4" />
            {t('common:language.toggle')}
          </DropdownMenuLabel>
          <LanguageRadioGroup />
          <div className="md:hidden">
            <DropdownMenuSeparator />
            <DropdownMenuLabel className="text-xs text-muted-foreground">
              {t('common:theme.toggle')}
            </DropdownMenuLabel>
            <ThemeRadioGroup />
          </div>
          <DropdownMenuSeparator />
          <DropdownMenuItem disabled={pending} onClick={() => void logout()}>
            {t('logout')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  );
}
