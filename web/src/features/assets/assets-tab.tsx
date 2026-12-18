import { useTranslation } from 'react-i18next';
import { useSearchParams } from 'react-router';
import type { ProjectDetail } from 'shared';
import { FilterBar } from '@/components/page-header';
import { LoadingState } from '@/components/states';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import {
  patchSearchParams,
  readFlag,
  readKind,
  readSearch,
  readSearchText,
  readTag,
  withSelected,
} from '@/lib/search-params';
import { AssetBrowser } from './asset-browser';
import { AddLinkDialog, ExistingAssetPicker } from './asset-dialogs';
import { AssetError } from './asset-error';
import { PasteActions } from './paste-actions';
import { AssetUpload } from './upload';
import { useProjectAssetFilterOptions, useProjectAssets, useUploadSettings } from './use-assets';
import { useDebouncedValue } from '@/lib/use-debounced-value';

export function AssetsPanel({
  project,
  includeChildren = false,
}: {
  project: ProjectDetail;
  includeChildren?: boolean;
}) {
  const { t } = useTranslation('assets');
  const [params, setParams] = useSearchParams();
  const search = readSearchText(params, 'asset_q');
  const q = readSearch(params, 'asset_q');
  const tag = readTag(params, 'asset_tag');
  const kind = readKind(params, 'asset_kind');
  const hideTaskItems = readFlag(params, 'asset_hideTasks');
  const filtered = q !== undefined || tag !== undefined || kind !== undefined || hideTaskItems;
  const change = (patch: Record<string, string | null>, replace = false) =>
    setParams(patchSearchParams(params, patch), { replace });
  const clear = () =>
    change({ asset_q: null, asset_tag: null, asset_kind: null, asset_hideTasks: null });
  // The URL keeps the typed text at once: only the request waits for the typing to pause.
  const debouncedQ = useDebouncedValue(q ?? '');
  const list = useProjectAssets(project.id, includeChildren, {
    ...(debouncedQ ? { q: debouncedQ } : {}),
    ...(tag === undefined ? {} : { tag }),
    ...(kind === undefined ? {} : { kind }),
    ...(hideTaskItems ? { hideTaskItems } : {}),
  });
  // Unfiltered, so the picker keeps hiding linked assets that a filter removes from view.
  const linked = useProjectAssets(project.id);
  const options = useProjectAssetFilterOptions(project.id, includeChildren, hideTaskItems);
  const settings = useUploadSettings();
  const canWrite = project.myLevel !== 'read';
  const rest = (
    <>
      <FilterBar active={filtered} onClear={clear}>
        <Input
          type="search"
          className="h-11 w-full sm:w-64"
          aria-label={t('filters.search')}
          placeholder={t('filters.search')}
          maxLength={100}
          value={search}
          onChange={(event) => change({ asset_q: event.target.value || null }, true)}
        />
        <Select
          value={kind ?? 'all'}
          onValueChange={(value) => change({ asset_kind: value === 'all' ? null : value })}
        >
          <SelectTrigger aria-label={t('filters.kind')} className="h-11! w-full sm:w-44">
            <SelectValue placeholder={t('filters.kind')} />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('filters.allKinds')}</SelectItem>
            <SelectItem value="file">{t('filters.files')}</SelectItem>
            <SelectItem value="link">{t('filters.links')}</SelectItem>
          </SelectContent>
        </Select>
        <div className="flex min-h-11 items-center gap-2">
          <Switch
            className="h-6 w-10"
            id="asset-hide-task-items"
            checked={hideTaskItems}
            onCheckedChange={(checked) => change({ asset_hideTasks: checked ? '1' : null })}
          />
          <Label className="min-h-11 cursor-pointer" htmlFor="asset-hide-task-items">
            {t('filters.hideTaskItems')}
          </Label>
        </div>
      </FilterBar>
      {list.isPending && <LoadingState shape="table" />}
      <AssetError error={list.error} />
      {list.data && (
        <AssetBrowser
          rows={list.data.items}
          projectId={project.id}
          canWrite={canWrite}
          serverFilter={{
            tags: withSelected(options.data?.tags ?? [], tag),
            tag,
            onTagChange: (next) => change({ asset_tag: next ?? null }),
            active: filtered,
            clear,
          }}
        />
      )}
    </>
  );
  return (
    <section className="flex flex-col gap-4" aria-label={t('title')}>
      {canWrite ? (
        <AssetUpload
          projectId={project.id}
          settings={settings.data}
          actions={
            <>
              {settings.data && <PasteActions projectId={project.id} settings={settings.data} />}
              <AddLinkDialog projectId={project.id} />
              <ExistingAssetPicker
                projectId={project.id}
                linkedIds={
                  linked.data?.items
                    .filter((row) => row.projectId === project.id)
                    .map((row) => row.asset.id) ?? []
                }
              />
            </>
          }
        >
          <AssetError error={settings.error} />
          {rest}
        </AssetUpload>
      ) : (
        rest
      )}
    </section>
  );
}
