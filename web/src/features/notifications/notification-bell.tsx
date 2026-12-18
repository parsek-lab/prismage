import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Bell } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { ApiErrorMessage } from '@/components/api-error';
import {
  useMarkAllNotificationsRead,
  useMarkNotificationRead,
  useNotifications,
} from './use-notifications';
import {
  NOTIFICATION_BORDER,
  notificationTargetPath,
  notificationText,
  visibleNotifications,
} from './notification-presentation';
import { cn } from '@/lib/utils';
import { formatAge } from '@/lib/age';
import { UnreadCountBadge } from './unread-count-badge';

export function NotificationBell() {
  const { t, i18n } = useTranslation(['notifications', 'tasks', 'projects']);
  const list = useNotifications();
  const markRead = useMarkNotificationRead();
  const markAllRead = useMarkAllNotificationsRead();
  const items = visibleNotifications(list.data?.items ?? []);
  const unread = list.data?.unreadCount ?? 0;
  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'short',
  });

  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className="relative size-11 shrink-0 text-foreground"
          aria-label={t('title', { count: unread })}
        >
          <Bell aria-hidden="true" className={unread > 0 ? 'size-5 translate-y-1.5' : 'size-5'} />
          <UnreadCountBadge count={unread} className="absolute right-0 top-0" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-80">
        <div className="px-2 py-1 text-xs text-muted-foreground">
          {t('title', { count: unread })}
        </div>
        {items.length === 0 ? (
          <div className="px-2 py-4 text-sm text-muted-foreground">{t('empty')}</div>
        ) : (
          items.map((notification) => (
            <DropdownMenuItem key={notification.id} asChild>
              <Link
                to={notificationTargetPath(notification)}
                className={cn(
                  'flex flex-col items-start gap-1 border-l-4',
                  NOTIFICATION_BORDER[notification.type],
                )}
                onClick={() => {
                  if (!notification.readAt) markRead.mutate(notification.id);
                }}
              >
                <span className={notification.readAt ? 'text-muted-foreground' : undefined}>
                  {notificationText(t, notification)}
                </span>
                <span className="text-xs tabular-nums text-muted-foreground">
                  {format.format(new Date(notification.createdAt))}{' '}
                  {formatAge(new Date(notification.createdAt))}
                </span>
              </Link>
            </DropdownMenuItem>
          ))
        )}
        {unread > 0 && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              disabled={markAllRead.isPending}
              onSelect={() => markAllRead.mutate()}
            >
              {t('markAllRead')}
            </DropdownMenuItem>
          </>
        )}
        <ApiErrorMessage error={list.error ?? markRead.error ?? markAllRead.error} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
