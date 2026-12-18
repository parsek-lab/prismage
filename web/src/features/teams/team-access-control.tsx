import { useTranslation } from 'react-i18next';
import { PRIVATE_TEAM_NAME, PROJECT_LEVELS, type ProjectLevel, type TeamGrant } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { LoadingState } from '@/components/states';
import { Checkbox } from '@/components/ui/checkbox';
import { FieldLegend, FieldSet } from '@/components/ui/field';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useTeamName, type useItemTeamsDraft } from './use-teams';

/** `level` is what a newly checked team starts with: the project's level on an item. */
export type TeamOption = {
  id: string;
  name: string;
  ownerName?: string | null;
  level?: ProjectLevel;
};

export function TeamAccessControl({
  teams,
  value,
  onChange,
  disabled = false,
}: {
  teams: TeamOption[];
  value: TeamGrant[];
  onChange: (value: TeamGrant[]) => void;
  disabled?: boolean;
}) {
  const { t } = useTranslation('teams');
  const teamName = useTeamName();
  return (
    <FieldSet className="gap-2" disabled={disabled}>
      <FieldLegend variant="label">{t('access')}</FieldLegend>
      <div className="flex flex-col gap-2">
        {teams.map((team) => {
          const grant = value.find((entry) => entry.teamId === team.id);
          // A private team has one member, so it can only ever be editable.
          const isPrivate = team.name === PRIVATE_TEAM_NAME;
          return (
            <div key={team.id} className="flex items-center gap-2">
              <Label className="min-w-0 flex-1">
                <Checkbox
                  checked={!!grant}
                  disabled={disabled}
                  onCheckedChange={(checked) =>
                    onChange(
                      checked === true
                        ? [
                            ...value,
                            {
                              teamId: team.id,
                              level: isPrivate ? 'write' : (team.level ?? 'write'),
                            },
                          ]
                        : value.filter((entry) => entry.teamId !== team.id),
                    )
                  }
                />
                <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                  {teamName(team)}
                </span>
              </Label>
              {grant && (
                <Select
                  value={grant.level}
                  disabled={disabled || isPrivate}
                  onValueChange={(level) =>
                    onChange(
                      value.map((entry) =>
                        entry.teamId === team.id
                          ? { ...entry, level: level as ProjectLevel }
                          : entry,
                      ),
                    )
                  }
                >
                  <SelectTrigger
                    size="sm"
                    className="w-32"
                    aria-label={t('levelFor', { name: teamName(team) })}
                  >
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROJECT_LEVELS.map((level) => (
                      <SelectItem key={level} value={level}>
                        {t(`levels.${level}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              )}
            </div>
          );
        })}
      </div>
    </FieldSet>
  );
}

export function ItemTeamAccess({
  draft,
  disabled,
}: {
  draft: ReturnType<typeof useItemTeamsDraft>;
  disabled?: boolean;
}) {
  if (draft.pending) return <LoadingState />;
  return (
    <>
      <TeamAccessControl
        teams={draft.options}
        value={draft.selection}
        onChange={draft.onChange}
        disabled={disabled ?? false}
      />
      <ApiErrorMessage error={draft.error} />
    </>
  );
}
