import { useState, type SubmitEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { updateUserSchema, type AdminTeam, type User } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { usePasswordLoginEnabled } from '@/features/auth/use-password-login';
import { api, ApiClientError } from '@/lib/api';

export function EditUserDialog({
  user,
  teams,
  onClose,
}: {
  user: User;
  teams: AdminTeam[];
  onClose: () => void;
}) {
  const { t } = useTranslation(['users', 'common']);
  const cache = useQueryClient();
  const passwordLogin = usePasswordLoginEnabled();
  // Private teams are fixed, so they are not offered.
  const editable = teams.filter((team) => !team.owner);
  const initialTeams = editable
    .filter((team) => team.members.some((member) => member.id === user.id))
    .map((team) => team.id);
  const [name, setName] = useState(user.name ?? '');
  const [email, setEmail] = useState(user.email);
  const [isAdmin, setIsAdmin] = useState(user.isAdmin);
  const [teamIds, setTeamIds] = useState(initialTeams);
  const [password, setPassword] = useState('');
  const agent = user.identityKind === 'service';
  const emailLocked = user.googleSub !== null || agent;
  const save = useMutation({
    mutationFn: async () => {
      // Only changed fields are sent, so saving never rewrites untouched data.
      const changes = {
        ...(name.trim() !== (user.name ?? '') ? { name: name.trim() || null } : {}),
        ...(!emailLocked && email !== user.email ? { email } : {}),
        ...(isAdmin !== user.isAdmin ? { isAdmin } : {}),
        ...(teamIds.length !== initialTeams.length ||
        teamIds.some((id) => !initialTeams.includes(id))
          ? { teamIds }
          : {}),
        ...(password ? { password } : {}),
      };
      if (!Object.keys(changes).length) return null;
      const parsed = updateUserSchema.safeParse(changes);
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return api(`/users/${user.id}`, { method: 'PATCH', body: JSON.stringify(parsed.data) });
    },
    onSuccess: () => {
      for (const key of ['users', 'admin-teams', 'active-users', 'me'])
        void cache.invalidateQueries({ queryKey: [key] });
      onClose();
    },
  });
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    save.mutate();
  }
  return (
    <Dialog open onOpenChange={(next) => !next && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('editTitle')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="edit-name">{t('name')}</FieldLabel>
              <Input id="edit-name" value={name} onChange={(e) => setName(e.target.value)} />
            </Field>
            <Field>
              <FieldLabel htmlFor="edit-email">{t('email')}</FieldLabel>
              <Input
                id="edit-email"
                type="email"
                required
                disabled={emailLocked}
                value={email}
                onChange={(e) => setEmail(e.target.value)}
              />
              {emailLocked && (
                <FieldDescription>{t(agent ? 'agentEmailLocked' : 'emailLocked')}</FieldDescription>
              )}
            </Field>
            {!agent && (
              <Field>
                <FieldLabel>
                  <Checkbox
                    checked={isAdmin}
                    onCheckedChange={(value) => setIsAdmin(value === true)}
                  />
                  {t('admin')}
                </FieldLabel>
              </Field>
            )}
            {editable.length > 0 && (
              <FieldSet className="gap-2">
                <FieldLegend variant="label">{t('teams')}</FieldLegend>
                {editable.map((team) => (
                  <Label key={team.id}>
                    <Checkbox
                      checked={teamIds.includes(team.id)}
                      onCheckedChange={(checked) =>
                        setTeamIds(
                          checked === true
                            ? [...teamIds, team.id]
                            : teamIds.filter((id) => id !== team.id),
                        )
                      }
                    />
                    <span className="min-w-0 break-words [overflow-wrap:anywhere]">
                      {team.name}
                    </span>
                  </Label>
                ))}
              </FieldSet>
            )}
            {passwordLogin && !agent && (
              <Field>
                <FieldLabel htmlFor="edit-password">{t('newPassword')}</FieldLabel>
                <Input
                  id="edit-password"
                  type="password"
                  autoComplete="new-password"
                  minLength={8}
                  maxLength={256}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                />
                <FieldDescription>{t('newPasswordHelp')}</FieldDescription>
              </Field>
            )}
          </FieldGroup>
          <ApiErrorMessage error={save.error} />
          <DialogFooter>
            <Button type="button" variant="outline" onClick={onClose}>
              {t('common:cancel')}
            </Button>
            <Button type="submit" disabled={save.isPending}>
              {t('common:save')}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
