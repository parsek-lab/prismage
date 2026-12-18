import type { ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '@/components/ui/button';
import { assetDownloadUrl } from './asset-file';

export function AssetDownloadButton({
  assetId,
  ...button
}: { assetId: string } & Pick<ComponentProps<typeof Button>, 'variant' | 'size'>) {
  const { t } = useTranslation('assets');
  return (
    <Button asChild {...button}>
      <a href={assetDownloadUrl(assetId)} target="_blank" rel="noreferrer">
        {t('openDownload')}
      </a>
    </Button>
  );
}
