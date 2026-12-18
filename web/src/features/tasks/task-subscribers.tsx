import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { Task } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Section } from '@/components/page';
import { EmptyState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { useMe } from '@/features/auth/use-me';
import { AssigneeAvatar } from './task-selects';
import { useAssigneeDirectory, useTaskSubscribers, useTaskSubscription } from './use-tasks';

export function TaskSubscribers({ task }: { task: Task }) {
  const { t } = useTranslation('tasks');
  const me = useMe();
  const list = useTaskSubscribers(task.id);
  const directory = useAssigneeDirectory(task.projectId, task.canWrite);
  const change = useTaskSubscription(task.id);
  const subscribed = list.data?.items.some((user) => user.userId === me.data?.id) ?? false;
  const candidates =
    directory.data?.items.filter(
      (user) => !list.data?.items.some((subscriber) => subscriber.userId === user.id),
    ) ?? [];
  return (
    <Section
      headingLevel="h3"
      title={t('subscribers')}
      actions={
        me.data &&
        list.isSuccess && (
          <Button
            variant="outline"
            size="sm"
            disabled={change.isPending}
            onClick={() => change.mutate({ userId: me.data!.id, subscribe: !subscribed })}
          >
            {t(subscribed ? 'unsubscribe' : 'subscribe')}
          </Button>
        )
      }
    >
      <ApiErrorMessage error={list.error ?? change.error} />
      {list.isPending ? (
        <LoadingState />
      ) : list.data?.items.length === 0 ? (
        <EmptyState title={t('noSubscribers')} />
      ) : (
        list.data && (
          // Compact chips: the avatar and a truncated name, the full name in the tooltip.
          <ul className="flex flex-wrap gap-1.5">
            {list.data.items.map((user) => {
              const name = user.name ?? user.email;
              return (
                <li
                  key={user.userId}
                  title={name}
                  className="flex h-7 max-w-48 min-w-0 items-center gap-1.5 rounded-full border pr-2 pl-0.5 text-sm data-[removable=true]:pr-0.5"
                  data-removable={task.canWrite}
                >
                  <AssigneeAvatar
                    user={{
                      id: user.userId,
                      name: user.name,
                      email: user.email,
                      avatarUrl: user.avatarUrl,
                    }}
                  />
                  <span className="min-w-0 truncate">{name}</span>
                  {task.canWrite && (
                    <Button
                      variant="ghost"
                      size="icon-xs"
                      className="shrink-0 rounded-full"
                      disabled={change.isPending}
                      aria-label={t('removeSubscriber', { name })}
                      title={t('removeSubscriber', { name })}
                      onClick={() => change.mutate({ userId: user.userId, subscribe: false })}
                    >
                      <X aria-hidden="true" />
                    </Button>
                  )}
                </li>
              );
            })}
          </ul>
        )
      )}
      {task.canWrite && (
        <div className="flex flex-col gap-2">
          <ApiErrorMessage error={directory.error} />
          <div className="flex flex-wrap gap-1">
            {candidates.map((user) => (
              <Button
                key={user.id}
                variant="outline"
                size="xs"
                className="max-w-full justify-start overflow-hidden rounded-none"
                title={user.name ?? user.email}
                disabled={change.isPending}
                aria-label={t('addSubscriberNamed', { name: user.name ?? user.email })}
                onClick={() => change.mutate({ userId: user.id, subscribe: true })}
              >
                <span className="truncate">{user.name ?? user.email}</span>
              </Button>
            ))}
          </div>
        </div>
      )}
    </Section>
  );
}
