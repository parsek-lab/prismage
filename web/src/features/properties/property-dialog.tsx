import { FormDialogFooter } from '@/components/form-dialog-footer';
import { useState, type SubmitEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { createPropertySchema, type Property } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { ApiClientError } from '@/lib/api';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import { Textarea } from '@/components/ui/textarea';
import { ItemTeamAccess } from '@/features/teams/team-access-control';
import { useItemTeamsDraft } from '@/features/teams/use-teams';
import { TagInput } from './tag-input';
import { useCreateProperty, useSuggestions, useUpdateProperty } from './use-properties';

type Props = {
  projectId: string;
  property?: Property;
  open?: boolean;
  onOpenChange?: (open: boolean) => void;
};

export function PropertyDialog({ projectId, property, open: controlledOpen, onOpenChange }: Props) {
  const { t } = useTranslation(['properties', 'common']);
  const [localOpen, setLocalOpen] = useState(false);
  const open = controlledOpen ?? localOpen;
  const setOpen = onOpenChange ?? setLocalOpen;
  const [key, setKey] = useState(property?.key ?? '');
  const [value, setValue] = useState(property?.value ?? '');
  const [tags, setTags] = useState<string[]>(property?.tags ?? []);
  const [tagDraft, setTagDraft] = useState('');
  const [invalid, setInvalid] = useState(false);
  const keySuggestions = useSuggestions('keys', key, { enabled: open });
  const tagSuggestions = useSuggestions('tags', tagDraft, {
    enabled: open,
    projectId: property?.projectId ?? projectId,
  });
  const create = useCreateProperty(projectId);
  const update = useUpdateProperty(projectId);
  const save = property ? update : create;
  const teams = useItemTeamsDraft(property?.projectId ?? projectId, property);

  function resetDraft() {
    setKey(property?.key ?? '');
    setValue(property?.value ?? '');
    setTags(property?.tags ?? []);
    setTagDraft('');
    setInvalid(false);
    teams.reset();
  }

  function reset() {
    resetDraft();
    save.reset();
  }

  function submit(event: SubmitEvent<HTMLFormElement>) {
    event.preventDefault();
    // The same payload serves create and PATCH: PATCH accepts every create field.
    const parsed = createPropertySchema.safeParse({ key, value, tags });
    setInvalid(!parsed.success);
    if (!parsed.success) return;
    // A programmatic close does not run Dialog's onOpenChange, so the draft is cleared here.
    const onSuccess = () => {
      setOpen(false);
      resetDraft();
    };
    if (property)
      update.mutate(
        {
          id: property.id,
          input: { ...parsed.data, teams: teams.input },
        },
        { onSuccess },
      );
    else create.mutate(parsed.data, { onSuccess });
  }

  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) reset();
      }}
    >
      {controlledOpen === undefined && (
        <DialogTrigger asChild>
          <Button>{t('new')}</Button>
        </DialogTrigger>
      )}
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{property ? t('form.edit') : t('create')}</DialogTitle>
        </DialogHeader>
        <form onSubmit={submit} className="flex flex-col gap-4">
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="property-key">{t('fields.key')}</FieldLabel>
              <Input
                id="property-key"
                className="font-mono"
                maxLength={100}
                value={key}
                onChange={(event) => setKey(event.target.value)}
              />
              {keySuggestions.data?.items.length ? (
                <div className="flex flex-wrap gap-2">
                  <FieldDescription className="w-full text-xs">
                    {t('suggestedKeys')}
                  </FieldDescription>
                  {keySuggestions.data.items.map((suggestion) => (
                    <Button
                      key={suggestion}
                      type="button"
                      variant="outline"
                      size="sm"
                      className="font-mono"
                      onClick={() => setKey(suggestion)}
                    >
                      {suggestion}
                    </Button>
                  ))}
                </div>
              ) : null}
            </Field>
            <Field>
              <FieldLabel htmlFor="property-value">{t('fields.value')}</FieldLabel>
              <Textarea
                id="property-value"
                className="font-mono"
                rows={3}
                maxLength={4000}
                value={value}
                onChange={(event) => setValue(event.target.value)}
              />
            </Field>
            <TagInput
              id="property-tag"
              tags={tags}
              onTagsChange={setTags}
              draft={tagDraft}
              onDraftChange={setTagDraft}
              suggestions={tagSuggestions.data?.items}
            />
            {property && <ItemTeamAccess draft={teams} disabled={save.isPending} />}
          </FieldGroup>
          {invalid && <ApiErrorMessage error={new ApiClientError('VALIDATION_ERROR', 400)} />}
          <ApiErrorMessage error={save.error ?? keySuggestions.error ?? tagSuggestions.error} />
          <FormDialogFooter disabled={save.isPending}>
            {property ? t('common:saveChanges') : t('create')}
          </FormDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
