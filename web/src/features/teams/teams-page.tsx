import { AgentBadge } from '@/components/agent-badge';
import { FormDialogFooter } from '@/components/form-dialog-footer';
import { useState, type SubmitEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  adminTeamSchema,
  adminTeamsSchema,
  adminUsersSchema,
  teamInputSchema,
  type AdminTeam,
} from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { RowActions } from '@/components/row-actions';
import { EmptyState, LoadingState } from '@/components/states';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api, ApiClientError } from '@/lib/api';
import { TeamNotice } from './team-notice';
import { useAdminTeams, useTeamName } from './use-teams';

function useRefreshTeams() {
  const cache = useQueryClient();
  return () => {
    void cache.invalidateQueries({ queryKey: ['admin-teams'] });
    void cache.invalidateQueries({ queryKey: ['teams'] });
    void cache.invalidateQueries({ queryKey: ['admin-projects'] });
  };
}

function NameDialog({ team, close }: { team?: AdminTeam; close: () => void }) {
  const { t } = useTranslation(['teams', 'common']);
  const teamName = useTeamName();
  const refresh = useRefreshTeams();
  const [name, setName] = useState(team?.name ?? '');
  const save = useMutation({
    mutationFn: async () => {
      const input = teamInputSchema.safeParse({ name });
      if (!input.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return adminTeamSchema.parse(
        await api(team ? `/admin/teams/${team.id}` : '/admin/teams', {
          method: team ? 'PATCH' : 'POST',
          body: JSON.stringify(input.data),
        }),
      );
    },
    onSuccess: () => {
      refresh();
      close();
    },
  });
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            {team ? t('renameTitle', { name: teamName(team) }) : t('create')}
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="team-name">{t('name')}</FieldLabel>
              <Input
                id="team-name"
                required
                maxLength={100}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
          </FieldGroup>
          <ApiErrorMessage error={save.error} />
          <FormDialogFooter disabled={save.isPending}>
            {team ? t('common:saveChanges') : t('create')}
          </FormDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

const memberIds = (members: AdminTeam['members']) => members.map((member) => member.id);

/** Order-insensitive comparison, so a reordered list is not treated as a conflict. */
const sameMembers = (left: string[], right: string[]) =>
  [...left].sort().join() === [...right].sort().join();

function MembersDialog({ team, close }: { team: AdminTeam; close: () => void }) {
  const { t } = useTranslation(['teams', 'common']);
  const teamName = useTeamName();
  const cache = useQueryClient();
  const refresh = useRefreshTeams();
  const users = useQuery({
    queryKey: ['users'],
    queryFn: async () => adminUsersSchema.parse(await api('/users')),
  });
  // The list the admin started from; a save is refused if the server has moved on since.
  const [baseline, setBaseline] = useState(() => memberIds(team.members));
  const [userIds, setUserIds] = useState(() => memberIds(team.members));
  const [changed, setChanged] = useState(false);
  const save = useMutation({
    mutationFn: async (): Promise<{ conflict: AdminTeam['members'] } | { saved: AdminTeam }> => {
      // Read the current list from the server: the cached one may be up to a minute old.
      const current = adminTeamsSchema.parse(await api('/admin/teams'));
      cache.setQueryData(['admin-teams'], current);
      const members = current.items.find((item) => item.id === team.id)?.members;
      if (!members) throw new ApiClientError('NOT_FOUND', 404);
      const currentIds = memberIds(members);
      // Never submit a whole list over a change the admin did not see: show it instead.
      if (!sameMembers(currentIds, baseline)) return { conflict: members };
      return {
        saved: adminTeamSchema.parse(
          await api(`/admin/teams/${team.id}/members`, {
            method: 'PUT',
            body: JSON.stringify({ userIds }),
          }),
        ),
      };
    },
    onMutate: () => setChanged(false),
    onSuccess: (result) => {
      if ('conflict' in result) {
        setUserIds(memberIds(result.conflict));
        setBaseline(memberIds(result.conflict));
        setChanged(true);
        return;
      }
      refresh();
      // Membership changes what every list shows, including for the admin editing it.
      void cache.invalidateQueries();
      close();
    },
  });
  // Disabled users stay listed only while they are members, so they can be removed.
  const choices = users.data?.items.filter(
    (user) => user.status !== 'disabled' || userIds.includes(user.id),
  );
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>{t('membersTitle', { name: teamName(team) })}</DialogTitle>
        </DialogHeader>
        {changed && <TeamNotice>{t('membersChanged')}</TeamNotice>}
        {users.isPending ? (
          <LoadingState />
        ) : (
          <div className="flex max-h-72 flex-col gap-2 overflow-y-auto">
            {choices?.map((user) => (
              <Label key={user.id} className="min-w-0">
                <Checkbox
                  checked={userIds.includes(user.id)}
                  disabled={save.isPending}
                  onCheckedChange={(checked) =>
                    setUserIds(
                      checked === true
                        ? [...userIds, user.id]
                        : userIds.filter((id) => id !== user.id),
                    )
                  }
                />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {user.name ?? user.email}
                </span>
                <AgentBadge user={user} />
              </Label>
            ))}
          </div>
        )}
        <ApiErrorMessage error={users.error ?? save.error} />
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              {t('common:cancel')}
            </Button>
          </DialogClose>
          <Button disabled={!users.isSuccess || save.isPending} onClick={() => save.mutate()}>
            {t('common:saveChanges')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

export function TeamsPage() {
  const { t } = useTranslation(['teams', 'common']);
  const teamName = useTeamName();
  const teams = useAdminTeams();
  const refresh = useRefreshTeams();
  const [creating, setCreating] = useState(false);
  const [renaming, setRenaming] = useState<AdminTeam | null>(null);
  const [editing, setEditing] = useState<AdminTeam | null>(null);
  const [deleting, setDeleting] = useState<AdminTeam | null>(null);
  const remove = useMutation({
    mutationFn: async (id: string) => api<void>(`/admin/teams/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      refresh();
      setDeleting(null);
    },
  });
  return (
    <Page>
      <PageHeader
        area="admin"
        title={t('title')}
        meta={t('description')}
        actions={<Button onClick={() => setCreating(true)}>{t('new')}</Button>}
      />
      <ApiErrorMessage error={teams.error} />
      {teams.isPending ? (
        <LoadingState shape="table" />
      ) : teams.data?.items.length === 0 ? (
        <EmptyState title={t('empty')} />
      ) : (
        teams.data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('name')}</TableHead>
                <TableHead>{t('members')}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{t('common:actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {teams.data.items.map((team) => (
                <TableRow key={team.id}>
                  <TableCell className="max-w-48 font-medium">
                    <span className="block truncate" title={teamName(team)}>
                      {teamName(team)}
                    </span>
                    {team.owner && (
                      <span className="flex items-center gap-2 text-xs font-normal text-muted-foreground">
                        <Badge variant="outline">{t('private')}</Badge>
                        <span className="truncate">{team.owner.name ?? team.owner.email}</span>
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="whitespace-normal">
                    {team.members.length ? (
                      <ul className="flex flex-col gap-1">
                        {team.members.map((member) => (
                          <li key={member.id}>
                            {member.name ?? member.email} <AgentBadge user={member} />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      t('noMembers')
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <span className="inline-flex items-center justify-end gap-2">
                      {!team.owner && (
                        <Button variant="ghost" size="sm" onClick={() => setEditing(team)}>
                          {t('editMembers')}
                        </Button>
                      )}
                      <RowActions name={teamName(team)} id={team.id} linkPath="/admin/teams">
                        {!team.owner && (
                          <>
                            <DropdownMenuItem onSelect={() => setRenaming(team)}>
                              {t('rename')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => {
                                remove.reset();
                                setDeleting(team);
                              }}
                            >
                              {t('common:delete')}
                            </DropdownMenuItem>
                          </>
                        )}
                      </RowActions>
                    </span>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )
      )}
      {creating && <NameDialog close={() => setCreating(false)} />}
      {renaming && <NameDialog key={renaming.id} team={renaming} close={() => setRenaming(null)} />}
      {editing && <MembersDialog key={editing.id} team={editing} close={() => setEditing(null)} />}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(next) => !next && setDeleting(null)}
        title={t('deleteTitle', { name: deleting ? teamName(deleting) : '' })}
        description={t('deleteDescription')}
        actionLabel={t('deleteAction')}
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() => deleting && remove.mutate(deleting.id)}
      />
    </Page>
  );
}
