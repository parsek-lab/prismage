import { useState } from 'react';
import { CliUpdateBanner } from './cli-update-banner';
import { ChevronDown, Menu } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet, useLocation } from 'react-router';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from '@/components/ui/sheet';
import { UserMenu } from '@/features/auth/user-menu';
import { ChangelogHeaderAlert } from '@/features/changelog/changelog-header-alert';
import { ThemeSwitcher } from '@/features/theme/theme-switcher';
import { useAdminMode } from '@/features/auth/admin-mode';
import { SearchPalette } from '@/features/search/search-palette';
import { UnreadCountBadge } from '@/features/notifications/unread-count-badge';
import { useNotifications } from '@/features/notifications/use-notifications';
import { DueSoonBadge } from '@/features/tasks/due-soon-badge';
import { PushHeaderPrompt } from '@/features/push/push-header-prompt';
import logoMark from '@/assets/logo-mark.svg';
import { cn } from '@/lib/utils';
import { AppAreaContext, AREA_BORDER, areaForPath, type AppArea } from './app-area';

const linkClass = (active: boolean, area: AppArea) =>
  cn(
    'border-b-2 border-transparent px-2 py-1 text-sm whitespace-nowrap text-muted-foreground hover:text-foreground',
    active && ['text-foreground', AREA_BORDER[area]],
  );

const NAV = [
  { to: '/', end: true, label: 'common:nav.dashboard' },
  { to: '/projects', end: false, label: 'common:nav.projects' },
  { to: '/tasks', end: false, label: 'common:nav.tasks' },
] as const;
// Nav labels equal the page titles.
const ADMIN = [
  { to: '/admin/users', label: 'users:title' },
  { to: '/admin/teams', label: 'teams:title' },
  { to: '/admin/projects', label: 'projects:admin.title' },
  { to: '/admin/settings', label: 'settings:title' },
  { to: '/admin/audit', label: 'audit:title' },
] as const;

function ProductLink({
  item,
  unread,
  onClick,
}: {
  item: (typeof NAV)[number];
  unread: number | null;
  onClick?: () => void;
}) {
  const { t } = useTranslation();
  const label = t(item.label);
  // The badge is decorative: this is the only place the count becomes readable text.
  const count = item.to === '/' ? unread : null;
  return (
    <NavLink
      to={item.to}
      end={item.end}
      onClick={onClick}
      aria-label={count ? `${label}, ${t('notifications:title', { count })}` : undefined}
      className={({ isActive }) => linkClass(isActive, areaForPath(item.to)!)}
    >
      {/* Anchored to the label so the badge follows any translated word length. */}
      <span className="relative inline-flex items-center">
        {label}
        <UnreadCountBadge count={count} className="absolute -top-2.5 -right-2" />
      </span>
    </NavLink>
  );
}

function DesktopNav({ admin, unread }: { admin: boolean; unread: number | null }) {
  const { t } = useTranslation();
  const { pathname } = useLocation();
  return (
    <nav aria-label={t('common:menu.nav')} className="flex items-center gap-1 max-md:hidden">
      {NAV.map((item) => (
        <ProductLink key={item.to} item={item} unread={unread} />
      ))}
      {admin && (
        <DropdownMenu>
          <DropdownMenuTrigger
            className={cn(
              linkClass(pathname.startsWith('/admin'), 'admin'),
              'flex items-center gap-1 outline-none focus-visible:ring-3 focus-visible:ring-ring/50',
            )}
          >
            {t('common:nav.admin')}
            <ChevronDown className="size-3.5" aria-hidden="true" />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            {ADMIN.map((item) => (
              <DropdownMenuItem key={item.to} asChild>
                <Link to={item.to}>{t(item.label)}</Link>
              </DropdownMenuItem>
            ))}
          </DropdownMenuContent>
        </DropdownMenu>
      )}
    </nav>
  );
}

/** Below `md` the product links live in a left sheet; utilities stay in the header. */
function MobileNav({ admin, unread }: { admin: boolean; unread: number | null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        <Button
          variant="ghost"
          size="icon-sm"
          className="md:hidden"
          aria-label={t('common:menu.open')}
        >
          <Menu />
        </Button>
      </SheetTrigger>
      <SheetContent side="left" className="w-64" showCloseButton>
        <SheetHeader>
          <SheetTitle>{t('common:appName')}</SheetTitle>
          <SheetDescription className="sr-only">{t('common:menu.nav')}</SheetDescription>
        </SheetHeader>
        <nav aria-label={t('common:menu.nav')} className="flex flex-col gap-1 px-4">
          {NAV.map((item) => (
            <ProductLink key={item.to} item={item} unread={unread} onClick={close} />
          ))}
          {admin && (
            <>
              <span className="px-2 pt-3 text-xs text-muted-foreground">
                {t('common:nav.admin')}
              </span>
              {ADMIN.map((item) => (
                <NavLink
                  key={item.to}
                  to={item.to}
                  onClick={close}
                  className={({ isActive }) => linkClass(isActive, 'admin')}
                >
                  {t(item.label)}
                </NavLink>
              ))}
            </>
          )}
        </nav>
      </SheetContent>
    </Sheet>
  );
}

export function AppLayout() {
  const { t } = useTranslation('common');
  const { enabled: admin, setEnabled } = useAdminMode();
  const { pathname } = useLocation();
  // One unfiltered query and cache shared with the dashboard: the nav badge and the list cannot
  // disagree. A failed refetch is an unknown count, not zero, so no stale badge is shown.
  const notifications = useNotifications();
  const unread = notifications.error ? null : (notifications.data?.unreadCount ?? null);

  return (
    <div className="min-h-screen bg-background text-foreground">
      {/* Opaque surface so page content scrolls underneath; below the menus/overlays (z-50). */}
      <header className="sticky top-0 z-30 border-b border-border bg-card">
        <div className="mx-auto flex min-h-14 max-w-6xl flex-wrap items-center gap-x-2 px-4 md:gap-x-4 md:px-6 lg:gap-x-6">
          <div className="order-1 flex min-h-14 shrink-0 items-center gap-2 md:gap-4 lg:gap-6">
            <MobileNav admin={admin} unread={unread} />
            <span className="flex items-center gap-2 text-base font-semibold whitespace-nowrap">
              <img src={logoMark} alt={t('logo.mark')} className="size-7" />
              <span className="max-sm:sr-only">{t('appName')}</span>
            </span>
            <DesktopNav admin={admin} unread={unread} />
          </div>
          <div className="order-3 flex min-w-0 basis-full flex-wrap items-center justify-center gap-x-4 md:order-2 md:basis-0 md:flex-1">
            <ChangelogHeaderAlert />
            <PushHeaderPrompt />
          </div>
          <div className="order-2 ml-auto flex shrink-0 items-center gap-2 whitespace-nowrap md:order-3">
            <SearchPalette />
            <DueSoonBadge />
            <span className="max-md:hidden">
              <ThemeSwitcher />
            </span>
            <UserMenu />
          </div>
        </div>
      </header>
      <CliUpdateBanner />
      {admin && (
        <div
          role="region"
          aria-label={t('auth:adminMode')}
          className="flex w-full flex-wrap items-center justify-between gap-2 border border-area-admin bg-accent px-4 py-2 text-accent-foreground md:px-6"
        >
          <span className="text-sm font-medium">{t('auth:adminMode')}</span>
          <Button variant="outline" onClick={() => setEnabled(false)}>
            {t('auth:exitAdminMode')}
          </Button>
        </div>
      )}
      <main tabIndex={-1} className="mx-auto max-w-6xl min-w-0 px-4 py-6 md:px-6 md:py-8">
        <AppAreaContext value={areaForPath(pathname)}>
          <Outlet />
        </AppAreaContext>
      </main>
    </div>
  );
}
