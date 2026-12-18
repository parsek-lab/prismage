import { FormDialogFooter } from '@/components/form-dialog-footer';
import { useState, type SubmitEvent } from 'react';
import { zodResolver } from '@hookform/resolvers/zod';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useForm, useWatch } from 'react-hook-form';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  createProjectSchema,
  projectDetailSchema,
  PROJECT_STATUSES,
  type ProjectStatus,
  type TeamGrant,
} from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { LoadingState } from '@/components/states';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { TeamNotice } from '@/features/teams/team-notice';
import { TeamAccessControl } from '@/features/teams/team-access-control';
import { useTeams } from '@/features/teams/use-teams';
import { api, ApiClientError } from '@/lib/api';

const formSchema = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000),
  status: z.enum(PROJECT_STATUSES),
});
type FormValues = z.infer<typeof formSchema>;

const emptyValues: FormValues = { name: '', description: '', status: 'planned' };

export function CreateProjectDialog() {
  const { t } = useTranslation(['projects', 'common', 'teams']);
  const cache = useQueryClient();
  const [open, setOpen] = useState(false);
  const mine = useTeams({ mine: true });
  const directory = useTeams();
  const [draftTeams, setDraftTeams] = useState<TeamGrant[] | null>(null);
  const myTeams = mine.data?.items ?? [];
  const teams = draftTeams ?? [];
  // Any team may be added, but the creator needs one of theirs to keep access.
  const hasOwnTeam = teams.some((grant) => myTeams.some((team) => team.id === grant.teamId));
  const ready = mine.isSuccess && directory.isSuccess;
  const form = useForm<FormValues>({
    resolver: zodResolver(formSchema),
    defaultValues: emptyValues,
  });
  const status = useWatch({ control: form.control, name: 'status' });
  const create = useMutation({
    mutationFn: async (input: unknown) =>
      projectDetailSchema.parse(
        await api('/projects', { method: 'POST', body: JSON.stringify(input) }),
      ),
    onSuccess: () => {
      void cache.invalidateQueries({ queryKey: ['projects'] });
      form.reset(emptyValues);
      setDraftTeams(null);
      setOpen(false);
    },
  });

  function submit(values: FormValues) {
    if (!ready || create.isPending || !hasOwnTeam) return;
    const description = values.description.trim();
    create.mutate(
      createProjectSchema.parse({
        name: values.name,
        description: description || undefined,
        status: values.status,
        teams,
      }),
    );
  }

  if (mine.isSuccess && myTeams.length === 0)
    return <p className="text-sm text-muted-foreground">{t('noTeamToCreate')}</p>;

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) {
          form.reset(emptyValues);
          setDraftTeams(null);
          create.reset();
        }
      }}
    >
      <DialogTrigger asChild>
        <Button>{t('new')}</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('create')}</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event: SubmitEvent<HTMLFormElement>) => void form.handleSubmit(submit)(event)}
          className="flex flex-col gap-4"
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="project-name">{t('fields.name')}</FieldLabel>
              <Input id="project-name" maxLength={200} {...form.register('name')} />
            </Field>
            <Field>
              <FieldLabel htmlFor="project-description">{t('fields.description')}</FieldLabel>
              <Textarea
                id="project-description"
                maxLength={5000}
                {...form.register('description')}
              />
            </Field>
            <Field>
              <FieldLabel>{t('fields.status')}</FieldLabel>
              <Select
                value={status}
                onValueChange={(value) => form.setValue('status', value as ProjectStatus)}
              >
                <SelectTrigger aria-label={t('fields.status')} className="w-full">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {PROJECT_STATUSES.map((status) => (
                    <SelectItem key={status} value={status}>
                      {t(`status.${status}`)}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </Field>
            {mine.isPending || directory.isPending ? (
              <LoadingState />
            ) : (
              <TeamAccessControl
                teams={directory.data?.items ?? []}
                value={teams}
                onChange={setDraftTeams}
                disabled={create.isPending}
              />
            )}
          </FieldGroup>
          {Object.keys(form.formState.errors).length > 0 && (
            <ApiErrorMessage error={new ApiClientError('VALIDATION_ERROR', 400)} />
          )}
          {ready && !hasOwnTeam && (
            <TeamNotice>
              {t(teams.length ? 'teams:projectNeedsOwnTeam' : 'teams:projectNeedsTeam')}
            </TeamNotice>
          )}
          <ApiErrorMessage error={create.error ?? mine.error ?? directory.error} />
          <FormDialogFooter disabled={create.isPending || !ready || !hasOwnTeam}>
            {t('create')}
          </FormDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
