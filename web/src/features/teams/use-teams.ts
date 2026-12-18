import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  PRIVATE_TEAM_NAME,
  adminTeamsSchema,
  projectTeamsSchema,
  teamsSchema,
  type ItemTeamsInput,
  type ProjectLevel,
  type Team,
  type TeamGrant,
} from 'shared';
import { api } from '@/lib/api';

/** Private teams share a reserved stored name, so they are labelled here from the owner display name. */
export function useTeamName() {
  const { t } = useTranslation('teams');
  return (team: TeamName) => {
    if (team.name !== PRIVATE_TEAM_NAME) return team.name;
    const owner = team.ownerName?.trim();
    // A missing name falls back to the generic label: never the email, id or raw sentinel.
    return owner ? t('privateTeamOwned', { owner }) : t('privateTeam');
  };
}

/** Anything a label needs: the stored name and the optional display-only owner name. */
export type TeamName = { name: string; ownerName?: string | null };

export function useTeams({ mine = false } = {}) {
  return useQuery({
    queryKey: ['teams', mine],
    queryFn: async () => teamsSchema.parse(await api(`/teams${mine ? '?mine=true' : ''}`)),
  });
}

/** The directory hides other users' private teams, but a project that has one must still show it. */
export function withCurrentTeams(directory: Team[], current: Team[] = []): Team[] {
  // Current rows keep their own ownerName and level; the directory only fills in the rest.
  return [...directory, ...current.filter((team) => !directory.some((t) => t.id === team.id))];
}

export function useProjectTeams(projectId: string) {
  return useQuery({
    queryKey: ['project-teams', projectId],
    queryFn: async () => projectTeamsSchema.parse(await api(`/projects/${projectId}/teams`)),
  });
}

export function useAdminTeams() {
  return useQuery({
    queryKey: ['admin-teams'],
    queryFn: async () => adminTeamsSchema.parse(await api('/admin/teams')),
  });
}

/** Inheriting is the same as selecting every project team at its own level. */
export function itemTeamsInput(
  options: { id: string; level: ProjectLevel }[],
  selection: TeamGrant[],
): ItemTeamsInput {
  const inherits =
    selection.length === options.length &&
    options.every((team) =>
      selection.some((grant) => grant.teamId === team.id && grant.level === team.level),
    );
  return inherits ? null : selection;
}

/** `input` stays undefined until the user changes something, so saving never rewrites access. */
export function useItemTeamsDraft(
  projectId: string,
  item?: { teamOverride: boolean; teams: TeamGrant[] },
) {
  const teams = useProjectTeams(projectId);
  const [draft, setDraft] = useState<TeamGrant[] | null>(null);
  const options = teams.data?.items ?? [];
  const selection =
    draft ??
    (item?.teamOverride
      ? item.teams
      : options.map((team) => ({ teamId: team.id, level: team.level })));
  return {
    options,
    selection,
    onChange: setDraft,
    reset: () => setDraft(null),
    input: draft === null ? undefined : itemTeamsInput(options, draft),
    pending: teams.isPending,
    error: teams.error,
  };
}
