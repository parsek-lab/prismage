import { FormDialogFooter } from '@/components/form-dialog-footer';
import { useState, type SubmitEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { adminUsersSchema, inviteUserSchema, type User } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { RowActions } from '@/components/row-actions';
import { PageHeader } from '@/components/page-header';
import { LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { AgentBadge } from '@/components/agent-badge';
import { isAgent } from '@/lib/agent';
import { TokensPage } from '@/features/cli/tokens-page';
import { useAdminTeams } from '@/features/teams/use-teams';
import { api, ApiClientError } from '@/lib/api';
import { EditUserDialog } from './edit-user-dialog';

type UserRow = Pick<User, 'id' | 'name' | 'email' | 'identityKind'>;

export function UsersPage() {
  const { t } = useTranslation(['users', 'common']);
  const cache = useQueryClient();
  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => adminUsersSchema.parse(await api('/users')),
  });
  const teams = useAdminTeams();
  const [open, setOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [isAdmin, setIsAdmin] = useState(false);
  const [agentOpen, setAgentOpen] = useState(false);
  const [agentName, setAgentName] = useState('');
  const [tokensFor, setTokensFor] = useState<UserRow | null>(null);
  const createAgent = useMutation({
    mutationFn: async () => {
      const parsed = inviteUserSchema.safeParse({ kind: 'service', name: agentName });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return api('/users', { method: 'POST', body: JSON.stringify(parsed.data) });
    },
    onSuccess: () => {
      setAgentOpen(false);
      setAgentName('');
      void cache.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const invite = useMutation({
    mutationFn: async () => {
      const parsed = inviteUserSchema.safeParse({ email, isAdmin });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return api('/users', { method: 'POST', body: JSON.stringify(parsed.data) });
    },
    onSuccess: () => {
      setOpen(false);
      setEmail('');
      setIsAdmin(false);
      void cache.invalidateQueries({ queryKey: ['users'] });
    },
  });
  const [editing, setEditing] = useState<User | null>(null);
  const [disabling, setDisabling] = useState<UserRow | null>(null);
  const update = useMutation({
    mutationFn: ({ id, ...input }: { id: string; isAdmin?: boolean; disabled?: boolean }) =>
      api(`/users/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
    onSuccess: () => {
      setDisabling(null);
      void cache.invalidateQueries({ queryKey: ['users'] });
      void cache.invalidateQueries({ queryKey: ['active-users'] });
      void cache.invalidateQueries({ queryKey: ['me'] });
    },
  });
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    invite.mutate();
  }
  return (
    <section className="flex flex-col gap-4">
      <PageHeader area="admin" title={t('title')} />
      <Dialog
        open={open}
        onOpenChange={(next) => {
          setOpen(next);
          if (!next) invite.reset();
        }}
      >
        <span className="flex flex-wrap gap-2 self-start">
          <DialogTrigger asChild>
            <Button>{t('invite')}</Button>
          </DialogTrigger>
          <Button
            variant="outline"
            onClick={() => {
              createAgent.reset();
              setAgentOpen(true);
            }}
          >
            {t('createAgent')}
          </Button>
        </span>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('invite')}</DialogTitle>
          </DialogHeader>
          <form onSubmit={submit} className="flex flex-col gap-4">
            <FieldGroup>
              <Field>
                <FieldLabel htmlFor="invite-email">{t('email')}</FieldLabel>
                <Input
                  id="invite-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                />
              </Field>
              <Field>
                <FieldLabel>
                  <Checkbox
                    checked={isAdmin}
                    onCheckedChange={(value) => setIsAdmin(value === true)}
                  />
                  {t('admin')}
                </FieldLabel>
              </Field>
            </FieldGroup>
            <ApiErrorMessage error={invite.error} />
            <FormDialogFooter disabled={invite.isPending}>{t('invite')}</FormDialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={agentOpen} onOpenChange={setAgentOpen}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('createAgent')}</DialogTitle>
            <DialogDescription>{t('agentHelp')}</DialogDescription>
          </DialogHeader>
          <form
            onSubmit={(event) => {
              event.preventDefault();
              createAgent.mutate();
            }}
            className="flex flex-col gap-4"
          >
            <Field>
              <FieldLabel htmlFor="agent-name">{t('name')}</FieldLabel>
              <Input
                id="agent-name"
                required
                maxLength={100}
                value={agentName}
                onChange={(e) => setAgentName(e.target.value)}
              />
            </Field>
            <ApiErrorMessage error={createAgent.error} />
            <FormDialogFooter disabled={createAgent.isPending}>{t('createAgent')}</FormDialogFooter>
          </form>
        </DialogContent>
      </Dialog>
      <Dialog open={tokensFor !== null} onOpenChange={(next) => !next && setTokensFor(null)}>
        <DialogContent className="sm:max-w-4xl">
          <DialogHeader>
            <DialogTitle>
              {t('tokensTitle', { name: tokensFor?.name ?? tokensFor?.email })}
            </DialogTitle>
          </DialogHeader>
          {tokensFor && (
            <TokensPage agent={{ id: tokensFor.id, name: tokensFor.name ?? tokensFor.email }} />
          )}
        </DialogContent>
      </Dialog>
      <ApiErrorMessage error={users.error ?? teams.error ?? update.error} />
      {users.isPending || teams.isPending ? (
        <LoadingState shape="table" />
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('name')}</TableHead>
              <TableHead className="max-md:hidden">{t('email')}</TableHead>
              <TableHead className="max-lg:hidden">{t('teams')}</TableHead>
              <TableHead>{t('admin')}</TableHead>
              <TableHead className="max-md:hidden">{t('status')}</TableHead>
              <TableHead className="text-right">
                <span className="sr-only">{t('common:actions')}</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {users.data?.items.map((user) => (
              <TableRow key={user.id}>
                <TableCell
                  className="max-w-40 truncate font-medium"
                  title={user.name ?? user.email}
                >
                  <span className="inline-flex max-w-full items-center gap-2">
                    <button
                      type="button"
                      className="cursor-pointer truncate font-medium hover:underline"
                      onClick={() => setEditing(user)}
                    >
                      {user.name ?? user.email}
                    </button>
                    <AgentBadge user={user} />
                  </span>
                </TableCell>
                <TableCell className="max-md:hidden">{user.email}</TableCell>
                <TableCell className="whitespace-normal max-lg:hidden">
                  {teams.data?.items
                    .filter(
                      (team) => !team.owner && team.members.some((member) => member.id === user.id),
                    )
                    .map((team) => team.name)
                    .join(', ') || t('common:empty')}
                </TableCell>
                <TableCell>
                  <Checkbox
                    aria-label={t('adminFor', { email: user.email })}
                    checked={user.isAdmin}
                    onCheckedChange={(value) =>
                      update.mutate({ id: user.id, isAdmin: value === true })
                    }
                    // Agents can never be administrators.
                    disabled={update.isPending || isAgent(user)}
                  />
                </TableCell>
                <TableCell className="max-md:hidden">{t(`statuses.${user.status}`)}</TableCell>
                <TableCell className="text-right">
                  <span className="inline-flex items-center justify-end gap-2">
                    {user.status === 'disabled' && (
                      <Button
                        variant="ghost"
                        size="sm"
                        disabled={update.isPending}
                        onClick={() => update.mutate({ id: user.id, disabled: false })}
                      >
                        {t('enable')}
                      </Button>
                    )}
                    <RowActions name={user.name ?? user.email} id={user.id} linkPath="/admin/users">
                      {/* The dialog needs the team list: without it a save could drop memberships. */}
                      <DropdownMenuItem disabled={!teams.data} onSelect={() => setEditing(user)}>
                        {t('common:edit')}
                      </DropdownMenuItem>
                      {isAgent(user) && (
                        <DropdownMenuItem onSelect={() => setTokensFor(user)}>
                          {t('tokens')}
                        </DropdownMenuItem>
                      )}
                      {user.status !== 'disabled' && (
                        <DropdownMenuItem
                          variant="destructive"
                          onSelect={() => {
                            update.reset();
                            setDisabling(user);
                          }}
                        >
                          {t('disable')}
                        </DropdownMenuItem>
                      )}
                    </RowActions>
                  </span>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      {editing && teams.data && (
        <EditUserDialog user={editing} teams={teams.data.items} onClose={() => setEditing(null)} />
      )}
      <ConfirmDialog
        open={disabling !== null}
        onOpenChange={(next) => !next && setDisabling(null)}
        title={t('disableTitle', { name: disabling?.name ?? disabling?.email })}
        description={t(isAgent(disabling) ? 'agentDisableDescription' : 'disableDescription')}
        actionLabel={t('disableAction')}
        pending={update.isPending}
        error={update.error}
        onConfirm={() => disabling && update.mutate({ id: disabling.id, disabled: true })}
      />
    </section>
  );
}
