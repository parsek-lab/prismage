import { useState, type ReactNode, type SubmitEvent } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import {
  projectTeamsSchema,
  updateProjectSchema,
  type ProjectDetail,
  type TeamGrant,
} from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Textarea } from '@/components/ui/textarea';
import { uploadAsset } from '@/features/assets/upload-utils';
import { useUploadSettings } from '@/features/assets/use-assets';
import { api, ApiClientError } from '@/lib/api';
import { CoverPicker } from './project-cover';
import { TeamNotice } from '@/features/teams/team-notice';
import { TeamAccessControl } from '@/features/teams/team-access-control';
import { useProjectTeams, useTeams, withCurrentTeams } from '@/features/teams/use-teams';
import { useProjects, useUpdateProject } from './use-projects';
import { byName } from '@/lib/by-name';

const NO_PARENT = 'none';

export function EditProjectDialog({
  project,
  trigger,
  defaultOpen = false,
}: {
  project: ProjectDetail;
  trigger: ReactNode;
  defaultOpen?: boolean;
}) {
  const { t } = useTranslation('projects');
  const [open, setOpen] = useState(defaultOpen);
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      defaultOpen={defaultOpen}
      onOpenChange={(next) => {
        if (!busy) setOpen(next);
      }}
    >
      <DialogTrigger asChild>{trigger}</DialogTrigger>
      <DialogContent
        className="flex max-h-[calc(100dvh-2rem)] flex-col overflow-hidden sm:max-w-lg"
        onInteractOutside={(event) => event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle>{t('editTitle')}</DialogTitle>
        </DialogHeader>
        {open && (
          <EditProjectForm
            key={project.id}
            project={project}
            close={() => setOpen(false)}
            onBusy={setBusy}
          />
        )}
      </DialogContent>
    </Dialog>
  );
}

function EditProjectForm({
  project,
  close,
  onBusy,
}: {
  project: ProjectDetail;
  close: () => void;
  onBusy: (busy: boolean) => void;
}) {
  const { t } = useTranslation(['projects', 'common', 'teams']);
  const cache = useQueryClient();
  const allProjects = useProjects({});
  const directory = useTeams();
  const current = useProjectTeams(project.id);
  const settings = useUploadSettings();
  const update = useUpdateProject(project.id);
  const [name, setName] = useState(project.name);
  const [description, setDescription] = useState(project.description ?? '');
  const [coverLinkId, setCoverLinkId] = useState<string | null>(project.cover?.linkId ?? null);
  const [parentId, setParentId] = useState<string | null>(project.parent?.id ?? null);
  const [file, setFile] = useState<File | null>(null);
  const [draftTeams, setDraftTeams] = useState<TeamGrant[] | null>(null);
  const [partial, setPartial] = useState<'fields' | 'upload' | null>(null);
  const original = current.data?.items.map(({ id, level }) => ({ teamId: id, level })) ?? [];
  const teams = draftTeams ?? original;
  const save = useMutation({
    onMutate: () => onBusy(true),
    onSettled: () => onBusy(false),
    mutationFn: async () => {
      // Validate before uploading or persisting anything. Status is edited only in the header.
      const input = updateProjectSchema.safeParse({
        name,
        description: description || null,
        coverLinkId,
      });
      if (!input.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      let nextCover = coverLinkId;
      if (file) {
        if (!settings.data) throw new ApiClientError('VALIDATION_ERROR', 400);
        const link = await uploadAsset(project.id, file, settings.data);
        nextCover = link.id;
        setCoverLinkId(link.id);
        setFile(null);
        setPartial('upload');
        void cache.invalidateQueries({ queryKey: ['project-assets', project.id] });
      }
      const parentChanged = parentId !== (project.parent?.id ?? null);
      const fields = {
        ...input.data,
        coverLinkId: nextCover,
        // Sent only when edited: an unreadable parent is shown as none and must not be cleared.
        ...(parentChanged ? { parentId } : {}),
      };
      const changed =
        parentChanged ||
        fields.name !== project.name ||
        fields.description !== project.description ||
        fields.coverLinkId !== (project.cover?.linkId ?? null);
      if (changed) {
        await update.mutateAsync(fields);
        setPartial('fields');
      }
      if (draftTeams && JSON.stringify(draftTeams) !== JSON.stringify(original)) {
        const result = projectTeamsSchema.parse(
          await api(`/projects/${project.id}/teams`, {
            method: 'PUT',
            body: JSON.stringify({ teams: draftTeams }),
          }),
        );
        cache.setQueryData(['project-teams', project.id], result);
        // Team changes can revoke this page and any cached item.
        void cache.invalidateQueries();
      }
    },
    onSuccess: close,
  });
  const ready = directory.isSuccess && current.isSuccess;
  const others = allProjects.data?.items.filter((entry) => entry.id !== project.id) ?? [];
  const hasChildren = others.some((entry) => entry.parent?.id === project.id);
  const parentChoices = others.filter((entry) => !entry.parent).toSorted(byName);
  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    if (ready && !save.isPending && teams.length > 0) save.mutate();
  }
  return (
    <form onSubmit={submit} className="flex min-h-0 flex-1 flex-col gap-4">
      <div className="min-h-0 flex-1 overflow-y-auto" data-slot="project-edit-body">
        <fieldset disabled={save.isPending} className="flex min-w-0 flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="edit-project-name">{t('fields.name')}</FieldLabel>
              <Input
                id="edit-project-name"
                required
                maxLength={200}
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="edit-project-description">{t('fields.description')}</FieldLabel>
              <Textarea
                id="edit-project-description"
                maxLength={5000}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
              />
            </Field>
            {!hasChildren && (
              <Field>
                <FieldLabel htmlFor="edit-project-parent">{t('fields.parent')}</FieldLabel>
                <Select
                  value={parentId ?? NO_PARENT}
                  onValueChange={(value) => setParentId(value === NO_PARENT ? null : value)}
                >
                  <SelectTrigger id="edit-project-parent">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value={NO_PARENT}>{t('form.noParent')}</SelectItem>
                    {parentChoices.map((choice) => (
                      <SelectItem key={choice.id} value={choice.id}>
                        {choice.name}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            )}
            <CoverPicker
              project={project}
              value={coverLinkId}
              file={file}
              onChange={(id) => {
                setCoverLinkId(id);
                setFile(null);
              }}
              onFile={setFile}
              disabled={save.isPending}
            />
            {!ready ? (
              <LoadingState />
            ) : (
              <TeamAccessControl
                teams={withCurrentTeams(directory.data?.items ?? [], current.data?.items)}
                value={teams}
                onChange={setDraftTeams}
                disabled={save.isPending}
              />
            )}
          </FieldGroup>
        </fieldset>
      </div>
      {ready && teams.length === 0 && <TeamNotice>{t('teams:projectNeedsTeam')}</TeamNotice>}
      {save.isError && partial && (
        <p role="alert" className="text-sm">
          {t(`partialSave.${partial}`)}
        </p>
      )}
      <ApiErrorMessage error={save.error ?? directory.error ?? current.error} />
      <DialogFooter className="relative shrink-0 bg-popover">
        <Button type="button" variant="outline" disabled={save.isPending} onClick={close}>
          {t('common:cancel')}
        </Button>
        <Button type="submit" disabled={!ready || save.isPending || teams.length === 0}>
          {t('common:saveChanges')}
        </Button>
      </DialogFooter>
    </form>
  );
}
