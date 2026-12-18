import { AgentBadge } from '@/components/agent-badge';
import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  adminUsersSchema,
  AUDIT_ACTIONS,
  AUDIT_MAX_ROWS,
  auditResponseSchema,
  type AuditEventRow,
} from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { CopyLink } from '@/components/copy-link';
import { FilterBar, PageHeader } from '@/components/page-header';
import { EmptyState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Field, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { formatAge } from '@/lib/age';

// Resource types with a page of their own; items (notes, tasks, ...) have no derivable project here.
const LINK_PATHS: Record<string, ((id: string) => string) | undefined> = {
  project: (id) => `/projects/${id}`,
  user: () => '/admin/users',
  team: () => '/admin/teams',
};

const ANY = 'any';
type Filters = { actorId: string; action: string; from: string; to: string };
const NO_FILTERS: Filters = { actorId: ANY, action: ANY, from: '', to: '' };

/** `datetime-local` has no timezone; interpret it in the browser's zone and send ISO. */
function toIso(local: string): string | undefined {
  return local ? new Date(local).toISOString() : undefined;
}
function queryString(filters: Filters): string {
  const params = new URLSearchParams();
  if (filters.actorId !== ANY) params.set('actorId', filters.actorId);
  if (filters.action !== ANY) params.set('action', filters.action);
  const from = toIso(filters.from);
  const to = toIso(filters.to);
  if (from) params.set('from', from);
  if (to) params.set('to', to);
  return params.toString();
}

export function AuditPage() {
  const { t, i18n } = useTranslation('audit');
  const [draft, setDraft] = useState(NO_FILTERS);
  const [applied, setApplied] = useState(NO_FILTERS);
  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => adminUsersSchema.parse(await api('/users')),
  });
  const events = useQuery({
    queryKey: ['audit', applied],
    queryFn: async () => auditResponseSchema.parse(await api(`/audit?${queryString(applied)}`)),
    staleTime: 0,
  });
  const format = new Intl.DateTimeFormat(i18n.language, {
    dateStyle: 'medium',
    timeStyle: 'medium',
  });
  const actor = (event: AuditEventRow) => {
    const user = users.data?.items.find((item) => item.id === event.actorId);
    if (!event.actorId) return t('system');
    return (
      <>
        {user?.email ?? event.actorId} <AgentBadge user={user} />
      </>
    );
  };
  const items = events.data?.items ?? [];

  const filtered = JSON.stringify(applied) !== JSON.stringify(NO_FILTERS);
  const clear = () => {
    setDraft(NO_FILTERS);
    setApplied(NO_FILTERS);
  };

  return (
    <section className="flex flex-col gap-4">
      <PageHeader area="admin" title={t('title')} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          setApplied(draft);
        }}
      >
        <FilterBar active={filtered} onClear={clear}>
          <Field className="sm:w-56">
            <FieldLabel htmlFor="audit-actor">{t('filters.actor')}</FieldLabel>
            <Select
              value={draft.actorId}
              onValueChange={(actorId) => setDraft({ ...draft, actorId })}
            >
              <SelectTrigger id="audit-actor" className="w-full">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>{t('filters.any')}</SelectItem>
                {users.data?.items.map((user) => (
                  <SelectItem key={user.id} value={user.id}>
                    {user.email}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field className="sm:w-48">
            <FieldLabel htmlFor="audit-action">{t('filters.action')}</FieldLabel>
            <Select value={draft.action} onValueChange={(action) => setDraft({ ...draft, action })}>
              <SelectTrigger id="audit-action" className="w-full font-mono">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value={ANY}>{t('filters.any')}</SelectItem>
                {AUDIT_ACTIONS.map((action) => (
                  <SelectItem key={action} value={action} className="font-mono">
                    {action}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </Field>
          <Field className="sm:w-auto">
            <FieldLabel htmlFor="audit-from">{t('filters.from')}</FieldLabel>
            <Input
              id="audit-from"
              type="datetime-local"
              value={draft.from}
              onChange={(e) => setDraft({ ...draft, from: e.target.value })}
            />
          </Field>
          <Field className="sm:w-auto">
            <FieldLabel htmlFor="audit-to">{t('filters.to')}</FieldLabel>
            <Input
              id="audit-to"
              type="datetime-local"
              value={draft.to}
              onChange={(e) => setDraft({ ...draft, to: e.target.value })}
            />
          </Field>
          <Button type="submit" className="max-sm:w-full">
            {t('filters.apply')}
          </Button>
        </FilterBar>
      </form>
      <ApiErrorMessage error={events.error} />
      {events.isPending ? (
        <LoadingState shape="table" />
      ) : items.length === 0 ? (
        <EmptyState title={t('empty')} />
      ) : (
        <Table containerClassName="max-h-[70vh]">
          <TableHeader>
            <TableRow>
              {[
                ['time', ''],
                ['actor', 'max-md:hidden'],
                ['action', ''],
                ['resource', ''],
                ['meta', ''],
              ].map(([key, hide]) => (
                <TableHead
                  key={key}
                  className={`${hide} ${items.length > 25 ? 'sticky top-0 z-10 bg-background' : ''}`}
                >
                  {t(`columns.${key}`)}
                </TableHead>
              ))}
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((event) => (
              <TableRow key={event.id}>
                <TableCell className="tabular-nums">
                  {format.format(new Date(event.createdAt))} {formatAge(new Date(event.createdAt))}
                </TableCell>
                <TableCell className="max-md:hidden">{actor(event)}</TableCell>
                <TableCell className="font-mono">{event.action}</TableCell>
                <TableCell>
                  <span className="font-mono">{event.resourceType}</span>
                  {event.resourceId && (
                    <span className="ml-2 inline-flex items-center gap-1 max-md:hidden">
                      <code
                        className="max-w-24 truncate font-mono text-xs text-muted-foreground"
                        title={event.resourceId}
                      >
                        {event.resourceId}
                      </code>
                      {LINK_PATHS[event.resourceType] && (
                        <CopyLink path={LINK_PATHS[event.resourceType]!(event.resourceId)} />
                      )}
                    </span>
                  )}
                </TableCell>
                <TableCell>
                  {Object.keys(event.meta).length > 0 && (
                    <Popover>
                      <PopoverTrigger asChild>
                        <Button variant="ghost" size="sm">
                          {t('details')}
                        </Button>
                      </PopoverTrigger>
                      <PopoverContent align="end" className="w-80">
                        <pre className="font-mono text-xs break-all whitespace-pre-wrap">
                          {JSON.stringify(event.meta, null, 2)}
                        </pre>
                      </PopoverContent>
                    </Popover>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {items.length >= AUDIT_MAX_ROWS && (
        <p className="text-sm text-muted-foreground">{t('limit', { count: AUDIT_MAX_ROWS })}</p>
      )}
    </section>
  );
}
