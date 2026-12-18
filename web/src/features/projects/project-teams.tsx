import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { projectTeamsSchema, type ProjectTeam, type TeamGrant } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { DialogFooter } from '@/components/ui/dialog';
import { TeamNotice } from '@/features/teams/team-notice';
import { TeamAccessControl } from '@/features/teams/team-access-control';
import { useTeams, withCurrentTeams } from '@/features/teams/use-teams';
import { api } from '@/lib/api';

export function AdminTeamsEditor({
  projectId,
  current,
  close,
}: {
  projectId: string;
  current: ProjectTeam[];
  close: () => void;
}) {
  const { t } = useTranslation(['teams', 'common']);
  const cache = useQueryClient();
  const directory = useTeams();
  const [teams, setTeams] = useState<TeamGrant[]>(
    current.map(({ id, level }) => ({ teamId: id, level })),
  );
  const save = useMutation({
    mutationFn: async () =>
      projectTeamsSchema.parse(
        await api(`/admin/projects/${projectId}/teams`, {
          method: 'PUT',
          body: JSON.stringify({ teams }),
        }),
      ),
    onSuccess: () => {
      // Revocation can hide the project, its items, search results and notifications.
      void cache.invalidateQueries();
      close();
    },
  });
  return (
    <div className="flex flex-col gap-4">
      {directory.isPending ? (
        <LoadingState />
      ) : (
        <TeamAccessControl
          teams={withCurrentTeams(directory.data?.items ?? [], current)}
          value={teams}
          onChange={setTeams}
          disabled={save.isPending}
        />
      )}
      {teams.length === 0 && <TeamNotice>{t('projectNeedsTeam')}</TeamNotice>}
      <ApiErrorMessage error={directory.error ?? save.error} />
      <DialogFooter>
        <Button variant="outline" disabled={save.isPending} onClick={close}>
          {t('common:cancel')}
        </Button>
        <Button
          disabled={!directory.isSuccess || save.isPending || teams.length === 0}
          onClick={() => save.mutate()}
        >
          {t('common:save')}
        </Button>
      </DialogFooter>
    </div>
  );
}
