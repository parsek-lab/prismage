import { keepPreviousData, useQuery } from '@tanstack/react-query';
import {
  assetsV2Schema,
  projectAssetsV2Schema,
  tagFilterOptionsSchema,
  uploadSettingsSchema,
  type AssetKind,
} from 'shared';
import { api } from '@/lib/api';
import { useInvalidate } from '@/lib/use-invalidate';

export type ProjectAssetFilters = {
  q?: string;
  tag?: string;
  kind?: AssetKind;
  hideTaskItems?: boolean;
};

export function useProjectAssets(
  projectId: string,
  includeChildren = false,
  filters: ProjectAssetFilters = {},
) {
  return useQuery({
    queryKey: ['project-assets', projectId, includeChildren, filters],
    // A search keeps the previous rows on screen until the next response lands.
    placeholderData: keepPreviousData,
    queryFn: async () => {
      const params = new URLSearchParams();
      if (includeChildren) params.set('includeChildren', 'true');
      if (filters.q) params.set('q', filters.q);
      if (filters.tag) params.set('tag', filters.tag);
      if (filters.kind) params.set('kind', filters.kind);
      if (filters.hideTaskItems) params.set('hideTaskItems', 'true');
      const search = params.toString();
      return projectAssetsV2Schema.parse(
        await api(`/projects/${projectId}/assets${search ? `?${search}` : ''}`),
      );
    },
  });
}
export function useProjectAssetFilterOptions(
  projectId: string,
  includeChildren: boolean,
  hideTaskItems = false,
) {
  return useQuery({
    queryKey: ['project-assets', projectId, 'filter-options', includeChildren, hideTaskItems],
    queryFn: async () => {
      const params = new URLSearchParams();
      if (includeChildren) params.set('includeChildren', 'true');
      if (hideTaskItems) params.set('hideTaskItems', 'true');
      const search = params.toString();
      return tagFilterOptionsSchema.parse(
        await api(`/projects/${projectId}/assets/filter-options${search ? `?${search}` : ''}`),
      );
    },
  });
}
export function useAssetSearch(q: string, enabled: boolean) {
  return useQuery({
    queryKey: ['assets', q],
    enabled,
    queryFn: async () =>
      assetsV2Schema.parse(
        await api(`/assets${q.trim() ? `?${new URLSearchParams({ q: q.trim() })}` : ''}`),
      ),
  });
}
export function useUploadSettings() {
  return useQuery({
    queryKey: ['upload-settings'],
    queryFn: async () => uploadSettingsSchema.parse(await api('/settings/upload')),
  });
}
export function useRefreshAssets() {
  const invalidate = useInvalidate();
  return () =>
    invalidate(
      ['project-assets'],
      ['task-assets'],
      ['tasks'],
      ['assets'],
      ['asset-preview'],
      ['suggestions'],
      // A cover may have been cleared by unlink or delete.
      ['project'],
      ['projects'],
    );
}
