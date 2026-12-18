import { FormDialogFooter } from '@/components/form-dialog-footer';
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { createProjectAssetSchema } from 'shared';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Field, FieldGroup, FieldLabel } from '@/components/ui/field';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { api, ApiClientError } from '@/lib/api';
import { AssetError } from './asset-error';
import { useAssetSearch, useRefreshAssets } from './use-assets';

export function AddLinkDialog({ projectId, taskId }: { projectId: string; taskId?: string }) {
  const { t } = useTranslation('assets');
  const refresh = useRefreshAssets();
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [url, setUrl] = useState('');
  const save = useMutation({
    mutationFn: async () => {
      const parsed = createProjectAssetSchema.safeParse({ kind: 'link', name, url, taskId });
      if (!parsed.success) throw new ApiClientError('VALIDATION_ERROR', 400);
      return api(`/projects/${projectId}/assets`, {
        method: 'POST',
        body: JSON.stringify(parsed.data),
      });
    },
    onSuccess: () => {
      refresh();
      setOpen(false);
      setName('');
      setUrl('');
    },
  });
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        setOpen(value);
        save.reset();
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">{t('addLink')}</Button>
      </DialogTrigger>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('addLink')}</DialogTitle>
          <DialogDescription>{t('addLinkDescription')}</DialogDescription>
        </DialogHeader>
        <form
          className="flex flex-col gap-4"
          onSubmit={(event) => {
            event.preventDefault();
            save.mutate();
          }}
        >
          <FieldGroup>
            <Field>
              <FieldLabel htmlFor="asset-link-name">{t('name')}</FieldLabel>
              <Input
                id="asset-link-name"
                value={name}
                maxLength={255}
                required
                onChange={(event) => setName(event.target.value)}
              />
            </Field>
            <Field>
              <FieldLabel htmlFor="asset-link-url">{t('url')}</FieldLabel>
              <Input
                id="asset-link-url"
                type="url"
                className="font-mono"
                value={url}
                maxLength={2048}
                required
                onChange={(event) => setUrl(event.target.value)}
              />
            </Field>
          </FieldGroup>
          <AssetError error={save.error} />
          <FormDialogFooter disabled={save.isPending}>{t('addLink')}</FormDialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

export function ExistingAssetPicker({
  projectId,
  linkedIds,
}: {
  projectId: string;
  linkedIds: string[];
}) {
  const { t } = useTranslation(['assets', 'common']);
  const refresh = useRefreshAssets();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const search = useAssetSearch(q, open);
  const save = useMutation({
    mutationFn: (assetId: string) =>
      api(`/projects/${projectId}/assets`, {
        method: 'POST',
        body: JSON.stringify({ kind: 'existing', assetId }),
      }),
    onSuccess: () => {
      refresh();
      setOpen(false);
    },
  });
  return (
    <div className="flex flex-col gap-2">
      <Popover open={open} onOpenChange={setOpen}>
        <PopoverTrigger asChild>
          <Button
            variant="outline"
            role="combobox"
            aria-label={t('linkExisting')}
            aria-expanded={open}
          >
            {t('linkExisting')}
          </Button>
        </PopoverTrigger>
        <PopoverContent
          aria-label={t('linkExisting')}
          className="w-96 max-w-[90vw] p-0"
          align="start"
        >
          <Command label={t('search')} shouldFilter={false}>
            <CommandInput
              aria-label={t('search')}
              placeholder={t('search')}
              value={q}
              maxLength={100}
              onValueChange={setQ}
            />
            <CommandList aria-label={t('search')}>
              {search.isPending ? (
                <p className="p-3 text-sm">{t('common:loading')}</p>
              ) : (
                <CommandEmpty>{t('noMatches')}</CommandEmpty>
              )}
              <CommandGroup>
                {search.data?.items
                  .filter((asset) => !linkedIds.includes(asset.id))
                  .map((asset) => (
                    <CommandItem
                      key={asset.id}
                      value={asset.id}
                      disabled={save.isPending}
                      onSelect={() => save.mutate(asset.id)}
                    >
                      <span className="flex min-w-0 flex-col">
                        <span className="truncate">{asset.name}</span>
                        <code className="font-mono text-xs text-muted-foreground">{asset.id}</code>
                      </span>
                    </CommandItem>
                  ))}
              </CommandGroup>
            </CommandList>
          </Command>
          <AssetError error={search.error} />
        </PopoverContent>
      </Popover>
      <AssetError error={save.error} />
    </div>
  );
}

export type RemoveTarget = { kind: 'delete' | 'detach'; name: string; id: string };

export function RemoveAssetDialog({
  target,
  busy,
  error,
  close,
  confirm,
}: {
  target: RemoveTarget | null;
  busy: boolean;
  error: unknown;
  close: () => void;
  confirm: () => void;
}) {
  const { t } = useTranslation('assets');
  const copy = (
    {
      delete: { title: 'confirmDelete', description: 'deleteDescription', action: 'delete' },
      detach: {
        title: 'confirmRemoveFromTask',
        description: 'removeFromTaskDescription',
        action: 'removeFromTask',
      },
    } as const
  )[target?.kind ?? 'delete'];
  return (
    <ConfirmDialog
      open={target !== null}
      onOpenChange={(open) => !open && close()}
      title={t(copy.title, { name: target?.name })}
      description={t(copy.description)}
      actionLabel={t(copy.action)}
      pending={busy}
      // Detaching keeps the asset, so only deleting is destructive.
      variant={target?.kind === 'detach' ? 'default' : 'destructive'}
      onConfirm={confirm}
    >
      <AssetError error={error} />
    </ConfirmDialog>
  );
}
