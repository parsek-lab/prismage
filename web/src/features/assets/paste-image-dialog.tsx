import { useRef, useState, type ClipboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { UploadSettings } from 'shared';
import { FormDialogFooter } from '@/components/form-dialog-footer';
import { Button } from '@/components/ui/button';
import { Field, FieldDescription, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  InputGroup,
  InputGroupAddon,
  InputGroupInput,
  InputGroupText,
} from '@/components/ui/input-group';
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
import { UploadPreview } from './upload-preview';
import { convertImage, IMAGE_TYPES, type ConvertedImage, type ImageFormat } from './image-convert';
import { isUploadable } from './upload-utils';
import { usePasteSave } from './use-paste-save';

const FORMATS = Object.keys(IMAGE_TYPES) as ImageFormat[];
type Choice = ImageFormat | 'auto';
type Problem = 'empty' | 'unsupported' | 'tooLarge' | 'denied';

/**
 * Saves an image pasted from the clipboard through the standard upload flow, as `.png`, `.jpg` or
 * `.webp`. "Auto" (default) tries every allowed format and keeps PNG unless a lossy one is much
 * smaller. Formats the upload settings disallow stay listed but disabled, with a note.
 */
export function PasteImageDialog({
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
  const [source, setSource] = useState<Blob | null>(null);
  const [image, setImage] = useState<ConvertedImage | null>(null);
  const [choice, setChoice] = useState<Choice>('auto');
  const latest = useRef(0);
  const [shot, setShot] = useState(0);
  const [name, setName] = useState('');
  const [problem, setProblem] = useState<Problem | null>(null);
  const reset = () => {
    latest.current += 1;
    setSource(null);
    setImage(null);
    setChoice('auto');
    setName('');
    setProblem(null);
  };
  const save = usePasteSave(projectId, settings, taskId, () => {
    setOpen(false);
    reset();
  });
  const allowed = FORMATS.filter((f) => isUploadable(new File([], `a.${f}`), settings));
  const blocked = FORMATS.filter((f) => !allowed.includes(f));
  const chosen: Choice | undefined =
    choice === 'auto' || allowed.includes(choice) ? choice : allowed[0];
  const suffix = image ? `.${image.format}` : chosen && chosen !== 'auto' ? `.${chosen}` : '';
  const baseName = name.trim().replace(/\.(png|jpe?g|webp)$/i, '');
  const file =
    image && baseName
      ? new File([image.blob], `${baseName}.${image.format}`, { type: IMAGE_TYPES[image.format] })
      : null;
  // Undecodable data and oversize results are refused; a newer paste or choice wins a race.
  const convert = async (blob: Blob, to: Choice | undefined) => {
    const run = (latest.current += 1);
    save.reset();
    const result = to ? await convertImage(blob, to === 'auto' ? allowed : [to]) : null;
    if (run !== latest.current) return;
    setImage(null);
    if (!result) return setProblem('unsupported');
    if (result.blob.size > settings.maxBytes) return setProblem('tooLarge');
    setProblem(null);
    setImage(result);
    setShot((n) => n + 1);
    setName((current) => current || t('pastedImageName'));
  };
  const accept = async (blob: Blob | null, anyImage: boolean) => {
    setSource(blob);
    if (!blob) {
      latest.current += 1;
      setImage(null);
      return setProblem(anyImage ? 'unsupported' : 'empty');
    }
    await convert(blob, chosen);
  };
  const onPaste = (event: ClipboardEvent) => {
    event.preventDefault();
    const items = Array.from(event.clipboardData.items).filter(
      (item) => item.kind === 'file' && item.type.startsWith('image/'),
    );
    const item = items.find((entry) => entry.type === 'image/png') ?? items[0];
    void accept(item?.getAsFile() ?? null, items.length > 0);
  };
  const readClipboard = async () => {
    try {
      const items = await navigator.clipboard.read();
      const entries = items.flatMap((item) =>
        item.types.filter((type) => type.startsWith('image/')).map((type) => ({ item, type })),
      );
      const entry = entries.find(({ type }) => type === 'image/png') ?? entries[0];
      await accept(entry ? await entry.item.getType(entry.type) : null, entries.length > 0);
    } catch {
      setProblem('denied');
    }
  };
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
          {t('pasteImage')}
        </Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('pasteImage')}</DialogTitle>
          <DialogDescription>{t('pasteImageDescription')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            if (file) save.mutate(file);
          }}
        >
          <FieldGroup>
            <div
              tabIndex={0}
              role="group"
              aria-label={t('pasteImageArea')}
              onPaste={onPaste}
              className="flex min-h-24 items-center justify-center border border-dashed p-4 text-center text-sm text-muted-foreground outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
            >
              {t('pasteImageHint')}
            </div>
            <Button type="button" variant="outline" className="self-start" onClick={readClipboard}>
              {t('pasteFromClipboard')}
            </Button>
            {problem && (
              <p role="alert" className="text-sm text-destructive">
                {t(`pasteImageProblem.${problem}`)}
              </p>
            )}
            {image && file && <UploadPreview key={shot} file={file} />}
            <div className="flex gap-3">
              <Field>
                <FieldLabel htmlFor="paste-image-name">{t('fileName')}</FieldLabel>
                <InputGroup>
                  <InputGroupInput
                    id="paste-image-name"
                    value={name}
                    maxLength={195}
                    onChange={(event) => setName(event.target.value)}
                  />
                  {suffix && (
                    <InputGroupAddon align="inline-end">
                      <InputGroupText className="font-mono">{suffix}</InputGroupText>
                    </InputGroupAddon>
                  )}
                </InputGroup>
              </Field>
              <Field className="w-28 shrink-0">
                <FieldLabel htmlFor="paste-image-format">{t('format')}</FieldLabel>
                <Select
                  value={chosen}
                  onValueChange={(value) => {
                    setChoice(value as Choice);
                    if (source) void convert(source, value as Choice);
                  }}
                >
                  <SelectTrigger id="paste-image-format">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="auto">{t('formatAuto')}</SelectItem>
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
          <FormDialogFooter disabled={save.isPending || !file}>{t('saveImage')}</FormDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
