import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import type { Property } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { CopyValueButton } from '@/components/copy-value-button';
import { RowActions } from '@/components/row-actions';
import { EmptyState, LoadingState } from '@/components/states';
import { FilterBar } from '@/components/page-header';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { TeamOverrideMarker } from '@/components/team-override-marker';
import { MoveDialog } from '@/features/projects/move-dialog';
import { PropertyDialog } from './property-dialog';
import { TagBadges, TagFilter } from './tag-filter';
import {
  patchSearchParams,
  readSearch,
  readSearchText,
  readTag,
  withSelected,
} from '@/lib/search-params';
import { useDeleteProperty, useProperties, usePropertyFilterOptions } from './use-properties';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const URL_PROTOCOLS = new Set(['http:', 'https:']);

/** Values render as links only when they are http(s) URLs. */
function valueUrl(value: string): string | null {
  try {
    const url = new URL(value.trim());
    return URL_PROTOCOLS.has(url.protocol) ? url.href : null;
  } catch {
    return null;
  }
}

export function PropertiesTab({
  projectId,
  canWrite,
  includeChildren = false,
}: {
  projectId: string;
  canWrite: boolean;
  includeChildren?: boolean;
}) {
  const { t } = useTranslation(['properties', 'common']);
  const [params, setParams] = useSearchParams();
  const search = readSearchText(params, 'prop_q');
  const q = readSearch(params, 'prop_q');
  const tag = readTag(params, 'prop_tag');
  const filtered = q !== undefined || tag !== undefined;
  const change = (patch: Record<string, string | null>, replace = false) =>
    setParams(patchSearchParams(params, patch), { replace });
  const [deleting, setDeleting] = useState<Property | null>(null);
  const [editing, setEditing] = useState<Property | null>(null);
  const [moving, setMoving] = useState<Property | null>(null);
  // The URL keeps the typed text at once: only the request waits for the typing to pause.
  const debouncedQ = useDebouncedValue(q ?? '');
  const properties = useProperties(projectId, {
    ...(includeChildren ? { includeChildren } : {}),
    ...(debouncedQ ? { q: debouncedQ } : {}),
    ...(tag === undefined ? {} : { tag }),
  });
  const options = usePropertyFilterOptions(projectId, includeChildren);
  const remove = useDeleteProperty(projectId);
  const items = properties.data?.items ?? [];
  const tags = withSelected(options.data?.tags ?? [], tag);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <FilterBar active={filtered} onClear={() => change({ prop_q: null, prop_tag: null })}>
          <Input
            type="search"
            className="h-11 w-full sm:w-64"
            aria-label={t('filters.search')}
            placeholder={t('filters.search')}
            maxLength={100}
            value={search}
            onChange={(event) => change({ prop_q: event.target.value || null }, true)}
          />
        </FilterBar>
        {canWrite && <PropertyDialog projectId={projectId} />}
      </div>
      {tags.length > 0 && (
        <TagFilter
          tags={tags}
          value={tag}
          onChange={(next) => change({ prop_tag: next ?? null })}
        />
      )}

      <ApiErrorMessage error={properties.error} />

      {properties.isPending ? (
        <LoadingState />
      ) : items.length === 0 ? (
        !filtered ? (
          <EmptyState
            title={t('empty')}
            description={canWrite ? t('emptyDescription') : undefined}
            action={canWrite ? <PropertyDialog projectId={projectId} /> : undefined}
          />
        ) : (
          <EmptyState
            title={t('emptyFiltered')}
            action={
              <Button
                type="button"
                variant="outline"
                onClick={() => change({ prop_q: null, prop_tag: null })}
              >
                {t('common:clearFilters')}
              </Button>
            }
          />
        )
      ) : (
        <Table className="properties-table table-fixed border">
          <TableHeader>
            <TableRow>
              <TableHead className="w-1/4">{t('fields.key')}</TableHead>
              <TableHead>{t('fields.value')}</TableHead>
              <TableHead className="w-1/4">{t('fields.tags')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {items.map((property) => {
              const href = valueUrl(property.value);
              return (
                <TableRow key={property.id}>
                  <TableCell className="align-top font-mono whitespace-normal [overflow-wrap:anywhere]">
                    {property.canWrite ? (
                      <Button
                        type="button"
                        variant="link"
                        aria-label={t('editProperty', { key: property.key })}
                        className="h-auto max-w-full justify-start p-0 text-left font-mono whitespace-normal text-muted-foreground [overflow-wrap:anywhere]"
                        onClick={() => setEditing(property)}
                      >
                        {property.key}
                      </Button>
                    ) : (
                      <span className="text-muted-foreground">{property.key}</span>
                    )}
                    {property.teamOverride && (
                      <div className="font-sans">
                        <TeamOverrideMarker />
                      </div>
                    )}
                    {property.projectId !== projectId && (
                      <Link
                        className="block font-sans text-xs underline-offset-4 hover:underline"
                        to={`/projects/${property.projectId}`}
                      >
                        {property.projectName}
                      </Link>
                    )}
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <div className="min-w-0">
                        {href ? (
                          <a
                            href={href}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-mono underline-offset-4 hover:underline [overflow-wrap:anywhere]"
                          >
                            {property.value}
                          </a>
                        ) : (
                          <span className="font-mono whitespace-pre-wrap [overflow-wrap:anywhere]">
                            {property.value}
                          </span>
                        )}
                      </div>
                      <CopyValueButton
                        value={property.value}
                        label={t('copyValue', { key: property.key })}
                      />
                    </div>
                  </TableCell>
                  <TableCell className="align-top whitespace-normal">
                    <div className="flex min-w-0 items-start justify-between gap-2">
                      <TagBadges tags={property.tags} className="min-w-0" />
                      <RowActions
                        name={property.key}
                        id={property.id}
                        linkPath={`/projects/${property.projectId}?tab=properties`}
                      >
                        {property.canWrite && (
                          <>
                            <DropdownMenuItem onSelect={() => setEditing(property)}>
                              {t('edit')}
                            </DropdownMenuItem>
                            <DropdownMenuItem onSelect={() => setMoving(property)}>
                              {t('common:moveTo')}
                            </DropdownMenuItem>
                            <DropdownMenuItem
                              variant="destructive"
                              onSelect={() => {
                                remove.reset();
                                setDeleting(property);
                              }}
                            >
                              {t('delete')}
                            </DropdownMenuItem>
                          </>
                        )}
                      </RowActions>
                    </div>
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
      {editing && (
        <PropertyDialog
          key={editing.id}
          projectId={projectId}
          property={editing}
          open
          onOpenChange={(open) => !open && setEditing(null)}
        />
      )}
      {moving && (
        <MoveDialog
          name={moving.key}
          path={`/properties/${moving.id}/move`}
          projectId={moving.projectId}
          confirmDuplicateKey
          close={() => setMoving(null)}
        />
      )}
      <ConfirmDialog
        open={deleting !== null}
        onOpenChange={(open) => !open && setDeleting(null)}
        title={t('confirmDeleteTitle', { key: deleting?.key })}
        description={t('confirmDelete')}
        actionLabel={t('deleteAction')}
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() =>
          deleting && remove.mutate(deleting, { onSuccess: () => setDeleting(null) })
        }
      />
    </div>
  );
}
