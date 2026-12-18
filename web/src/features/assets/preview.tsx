import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { useState, type ComponentProps } from 'react';
import type { Components } from 'react-markdown';
import { MarkdownContent } from '@/components/markdown-content';
import type { Asset } from 'shared';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import { ApiClientError } from '@/lib/api';
import { AssetDownloadButton } from './asset-download-button';
import { AssetError } from './asset-error';
import { assetDownloadUrl, previewKind } from './asset-file';
import { resolveAssetRef } from './asset-ref';
import { TextAssetPreview } from './text-preview';
import { useProjectAssets } from './use-assets';

function ReferencedImage({
  asset,
  name,
  unavailable,
}: {
  asset: Asset;
  name: string;
  unavailable: (name: string) => string;
}) {
  const [failed, setFailed] = useState(false);
  return failed ? (
    <span className="text-muted-foreground">{unavailable(name)}</span>
  ) : (
    <img src={assetDownloadUrl(asset.id)} alt={name} onError={() => setFailed(true)} />
  );
}

/**
 * Relative references resolve only against the assets linked to `projectId` (the project the
 * previewed asset was opened from); the server lists only what the viewer may read. Unresolved
 * local references show a localized fallback and never reach the network.
 */
function assetRefComponents(assets: Asset[], unavailable: (name: string) => string): Components {
  const attrs = { target: '_blank', rel: 'noopener noreferrer nofollow' };
  return {
    a: ({ href, children }: ComponentProps<'a'>) => {
      const ref = resolveAssetRef(href, assets);
      if (!ref)
        return (
          <a href={href} {...attrs}>
            {children}
          </a>
        );
      return ref.asset ? (
        <a href={assetDownloadUrl(ref.asset.id)} {...attrs}>
          {children}
        </a>
      ) : (
        <span className="text-muted-foreground">{children}</span>
      );
    },
    img: ({ src, alt }: ComponentProps<'img'>) => {
      const ref = resolveAssetRef(typeof src === 'string' ? src : undefined, assets);
      if (!ref) return <img src={src} alt={alt} />;
      if (ref.asset && previewKind(ref.asset) === 'image')
        return (
          <ReferencedImage
            key={ref.asset.id}
            asset={ref.asset}
            name={alt || ref.asset.name}
            unavailable={unavailable}
          />
        );
      return <span className="text-muted-foreground">{unavailable(alt || String(src))}</span>;
    },
  };
}

function MarkdownPreview({ text, projectId }: { text: string; projectId: string }) {
  const { t } = useTranslation('assets');
  // A failed listing leaves no assets, so every local reference falls back safely.
  const siblings = useProjectAssets(projectId);
  // Placeholder rows may belong to the previously viewed project. Never resolve against them.
  const assets =
    siblings.isError || siblings.isPlaceholderData
      ? []
      : (siblings.data?.items.map((row) => row.asset) ?? []);
  if (siblings.isPending || siblings.isPlaceholderData)
    return <p role="status">{t('common:loading')}</p>;
  return (
    <MarkdownContent
      components={assetRefComponents(assets, (name) => t('refUnavailable', { name }))}
    >
      {text}
    </MarkdownContent>
  );
}

export function AssetPreview({
  asset,
  projectId,
  close,
}: {
  asset: Asset | null;
  /** Project whose assets relative Markdown references resolve against. */
  projectId: string;
  close: () => void;
}) {
  const { t } = useTranslation(['assets', 'common']);
  const url = asset ? assetDownloadUrl(asset.id) : '';
  const kind = asset ? previewKind(asset) : null;
  const markdown = useQuery({
    queryKey: ['asset-preview', asset?.id],
    enabled: kind === 'markdown',
    gcTime: 0,
    staleTime: 0,
    queryFn: async () => {
      const response = await fetch(url, { credentials: 'same-origin', cache: 'no-store' });
      if (!response.ok)
        throw new ApiClientError(
          response.status === 404 ? 'NOT_FOUND' : 'INTERNAL_ERROR',
          response.status,
        );
      return response.text();
    },
  });
  return (
    <Dialog
      open={asset !== null}
      onOpenChange={(open) => {
        if (!open) close();
      }}
    >
      <DialogContent className="max-h-[90vh] overflow-auto sm:max-w-4xl">
        <DialogHeader>
          <DialogTitle>{asset?.name}</DialogTitle>
          <DialogDescription>{t('previewDescription')}</DialogDescription>
        </DialogHeader>
        {asset && (
          <>
            {kind === 'image' && (
              <img
                src={url}
                alt={asset.name}
                className="mx-auto block max-h-[65vh] max-w-full object-contain"
              />
            )}
            {kind === 'pdf' && (
              <iframe
                src={url}
                title={t('previewName', { name: asset.name })}
                className="h-[65vh] w-full border"
              />
            )}
            {kind === 'video' && (
              <video
                controls
                src={url}
                aria-label={t('previewName', { name: asset.name })}
                className="max-h-[65vh] w-full"
              />
            )}
            {kind === 'markdown' && (
              <div
                role="region"
                tabIndex={0}
                aria-label={t('previewName', { name: asset.name })}
                aria-busy={markdown.isPending}
                className="md-preview text-sm"
              >
                {markdown.isPending && <p>{t('common:loading')}</p>}
                <AssetError error={markdown.error} />
                {markdown.data !== undefined && (
                  <MarkdownPreview text={markdown.data} projectId={projectId} />
                )}
              </div>
            )}
            {(kind === 'text' || kind === 'csv') && (
              <TextAssetPreview key={asset.id} asset={asset} kind={kind} />
            )}
            <AssetDownloadButton assetId={asset.id} variant="outline" />
          </>
        )}
      </DialogContent>
    </Dialog>
  );
}
