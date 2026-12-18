import { useRef, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { projectAssetV2Schema, updateProjectAssetSchema, type ProjectAsset } from 'shared';
import { Button } from '@/components/ui/button';
import { api, ApiClientError } from '@/lib/api';
import { TagInput } from '@/features/properties/tag-input';
import { ItemTeamAccess } from '@/features/teams/team-access-control';
import { useItemTeamsDraft } from '@/features/teams/use-teams';
import { AssetError } from './asset-error';
import { useRefreshAssets } from './use-assets';

/**
 * Inline tags and team access of one project-asset link, shown in the asset details. Nothing is
 * saved while typing: Save changes sends one PATCH, Cancel restores the saved values.
 */
export function EditTagsForm({
  link,
  suggestions,
  onSaved,
  onPendingChange,
}: {
  link: ProjectAsset;
  suggestions: string[];
  onSaved: () => void;
  onPendingChange: (pending: boolean) => void;
}) {
  const { t } = useTranslation(['assets', 'common']);
  const refresh = useRefreshAssets();
  const [tags, setTags] = useState(link.tags);
  const [draft, setDraft] = useState('');
  const teams = useItemTeamsDraft(link.projectId, link);
  // Synchronous single-flight guard: a second submit can arrive before the pending render.
  const inFlight = useRef(false);
  const save = useMutation({
    mutationFn: async () => {
      const parsed = updateProjectAssetSchema.safeParse({ tags, teams: teams.input });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return projectAssetV2Schema.parse(
        await api(`/project-assets/${link.id}`, {
          method: 'PATCH',
          body: JSON.stringify(parsed.data),
        }),
      );
    },
    onMutate: () => onPendingChange(true),
    onSettled: () => {
      inFlight.current = false;
      onPendingChange(false);
    },
    onSuccess: () => {
      refresh();
      onSaved();
    },
  });
  return (
    <form
      className="flex flex-col gap-4 border-t pt-4"
      onSubmit={(event) => {
        event.preventDefault();
        if (inFlight.current) return;
        inFlight.current = true;
        save.mutate();
      }}
    >
      <TagInput
        id="asset-tag"
        tags={tags}
        onTagsChange={setTags}
        draft={draft}
        onDraftChange={setDraft}
        suggestions={suggestions}
      />
      <ItemTeamAccess draft={teams} disabled={save.isPending} />
      <AssetError error={save.error} />
      <div className="flex flex-wrap justify-end gap-2">
        <Button
          type="button"
          variant="outline"
          disabled={save.isPending}
          onClick={() => {
            save.reset();
            setTags(link.tags);
            setDraft('');
            teams.reset();
          }}
        >
          {t('common:cancel')}
        </Button>
        <Button type="submit" disabled={save.isPending}>
          {t('common:saveChanges')}
        </Button>
      </div>
    </form>
  );
}
