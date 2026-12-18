import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { UploadSettings } from 'shared';
import { FormDialogFooter } from '@/components/form-dialog-footer';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { AssetError } from './asset-error';
import { isUploadable } from './upload-utils';
import { usePasteSave } from './use-paste-save';

const FORMATS = ['md', 'txt', 'csv'] as const;
type Format = (typeof FORMATS)[number];

/**
 * Saves pasted text as a `.md` (default), `.txt` or `.csv` file through the standard upload flow.
 * Formats the admin upload settings disallow stay listed but disabled, with a note; when `.md`
 * itself is disallowed the first allowed format is preselected and shown, never swapped silently.
 */
export function PasteTextDialog({
  projectId,
  settings,
  taskId,
}: {
  projectId: string;
  settings: UploadSettings;
  taskId?: string;
}) {
  const { t } = useTranslation('assets');
  const [open, setOpen] = useState(false);
  const [content, setContent] = useState('');
  const [name, setName] = useState('');
  const [format, setFormat] = useState<Format>('md');
  const allowed = FORMATS.filter((f) => isUploadable(new File([], `a.${f}`), settings));
  const blocked = FORMATS.filter((f) => !allowed.includes(f));
  const chosen = allowed.includes(format) ? format : allowed[0];
  // A fresh dialog never remembers the previous draft or format.
  const reset = () => {
    setContent('');
    setName('');
    setFormat('md');
  };
  const save = usePasteSave(projectId, settings, taskId, () => {
    setOpen(false);
    reset();
  });
  const canSave = chosen !== undefined && content.trim() !== '' && name.trim() !== '';
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        reset();
        save.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" disabled={allowed.length === 0}>
          {t('pasteText')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('pasteText')}</DialogTitle>
          <DialogDescription>{t('pasteTextDescription')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (canSave) save.mutate(new File([content], `${name.trim()}.${chosen}`));
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="paste-text-content">{t('content')}</FieldLabel>
              <Textarea
                id="paste-text-content"
                className="min-h-40 font-mono"
                value={content}
                onChange={(event) => setContent(event.target.value)}
              />
            </Field>
            <div className="flex gap-3">
              <Field>
                <FieldLabel htmlFor="paste-text-name">{t('fileName')}</FieldLabel>
                <Input
                  id="paste-text-name"
                  value={name}
                  maxLength={200}
                  onChange={(event) => setName(event.target.value)}
                />
              </Field>
              <Field className="w-28 shrink-0">
                <FieldLabel htmlFor="paste-text-format">{t('format')}</FieldLabel>
                <Select value={chosen} onValueChange={(value) => setFormat(value as Format)}>
                  <SelectTrigger id="paste-text-format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {FORMATS.map((f) => (
                      <SelectItem key={f} value={f} disabled={blocked.includes(f)}>
                        .{f}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </Field>
            </div>
            {blocked.length > 0 && (
              <FieldDescription>
                {t('formatsBlocked', { formats: blocked.map((f) => `.${f}`).join(', ') })}
              </FieldDescription>
            )}
          </FieldGroup>
          <AssetError error={save.error} />
          <FormDialogFooter disabled={save.isPending || !canSave}>
            {t('saveAsFile')}
          </FormDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
