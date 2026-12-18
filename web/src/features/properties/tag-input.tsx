import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { normalizeTerm, PROPERTY_TAGS_MAX } from 'shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldLabel } from '@/components/ui/field';
import { Input } from '@/components/ui/input';

type Props = {
  id: string;
  tags: string[];
  onTagsChange: (tags: string[]) => void;
  draft: string;
  onDraftChange: (draft: string) => void;
  suggestions?: string[];
};

/** Tag editor shared by the property form and the asset tags dialog. */
export function TagInput({ id, tags, onTagsChange, draft, onDraftChange, suggestions }: Props) {
  const { t } = useTranslation('properties');

  function addTag(raw: string) {
    const tag = normalizeTerm(raw);
    if (!tag || tags.includes(tag) || tags.length >= PROPERTY_TAGS_MAX) return;
    onTagsChange([...tags, tag]);
    onDraftChange('');
  }

  const unused = suggestions?.filter((suggestion) => !tags.includes(suggestion)) ?? [];
  return (
    <Field>
      <FieldLabel htmlFor={id}>{t('fields.tags')}</FieldLabel>
      {tags.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {tags.map((tag) => (
            <li key={tag}>
              <Badge
                variant="outline"
                className="max-w-full gap-1 rounded-none pr-0 font-mono whitespace-normal wrap-anywhere"
              >
                {tag}
                <button
                  type="button"
                  className="flex size-11 shrink-0 items-center justify-center rounded-sm hover:bg-muted focus-visible:outline-ring sm:size-6"
                  aria-label={t('removeTag', { tag })}
                  onClick={() => onTagsChange(tags.filter((entry) => entry !== tag))}
                >
                  <X className="size-3" aria-hidden="true" />
                </button>
              </Badge>
            </li>
          ))}
        </ul>
      )}
      <div className="flex items-center gap-2">
        <Input
          id={id}
          className="font-mono"
          maxLength={50}
          placeholder={t('tagPlaceholder')}
          value={draft}
          onChange={(event) => onDraftChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter') return;
            event.preventDefault();
            addTag(draft);
          }}
        />
        <Button
          type="button"
          variant="outline"
          disabled={!normalizeTerm(draft) || tags.length >= PROPERTY_TAGS_MAX}
          onClick={() => addTag(draft)}
        >
          {t('addTag')}
        </Button>
      </div>
      {unused.length > 0 && (
        <div className="flex flex-wrap gap-2">
          <FieldDescription className="w-full text-xs">{t('suggestedTags')}</FieldDescription>
          {unused.map((suggestion) => (
            <Button
              key={suggestion}
              type="button"
              variant="outline"
              size="sm"
              className="min-h-11 max-w-full font-mono whitespace-normal wrap-anywhere sm:min-h-7"
              onClick={() => addTag(suggestion)}
            >
              {suggestion}
            </Button>
          ))}
        </div>
      )}
    </Field>
  );
}
