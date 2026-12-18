import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Search } from 'lucide-react';
import { type TaskFilterOptions } from 'shared';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import {
  hasTaskFilters,
  panelChips,
  resolveStatuses,
  statusesParam,
  type TaskFilters as Filters,
} from './task-filter-state';
import { TaskFilterChips } from './task-filter-chips';
import { TaskFiltersPopover } from './task-filters-popover';
import { TaskStatusFilter } from './task-status-filter';

/** Search, Status select and Filters popover, with the active panel values as chips below. */
export function TaskFilters({
  filters,
  search,
  options,
  projectScoped,
  projectId,
  includeChildren,
  change,
  clear,
}: {
  filters: Filters;
  search: string;
  options?: TaskFilterOptions | undefined;
  projectScoped: boolean;
  projectId?: string | undefined;
  includeChildren: boolean;
  change: (patch: Record<string, string | null>, replace?: boolean) => void;
  clear: () => void;
}) {
  const { t } = useTranslation('tasks');
  const root = useRef<HTMLDivElement>(null);
  const searchInput = useRef<HTMLInputElement>(null);
  const filtersButton = useRef<HTMLButtonElement>(null);
  const showProjects = !projectScoped || (includeChildren && (options?.projects.length ?? 0) > 1);
  const chips = panelChips(filters, options);
  // Focus target after a chip or Clear filters removes the focused button; applied after render.
  const pendingFocus = useRef<((root: HTMLElement) => HTMLElement | null | undefined) | null>(null);
  useEffect(() => {
    if (root.current) pendingFocus.current?.(root.current)?.focus();
    pendingFocus.current = null;
  });
  return (
    <div ref={root} className="flex flex-col gap-3">
      <div className="flex flex-wrap items-center gap-2">
        <InputGroup className="h-11 basis-full sm:basis-0 sm:flex-1">
          <InputGroupAddon>
            <Search aria-hidden />
          </InputGroupAddon>
          <InputGroupInput
            ref={searchInput}
            type="search"
            className="h-11"
            aria-label={t('filters.search')}
            placeholder={t('filters.search')}
            maxLength={100}
            value={search}
            onChange={(event) => change({ q: event.target.value || null }, true)}
          />
        </InputGroup>
        <TaskStatusFilter
          value={resolveStatuses(filters.statuses)}
          onChange={(statuses) => change({ statuses: statusesParam(statuses) })}
        />
        <TaskFiltersPopover
          filters={filters}
          options={options}
          count={chips.length}
          showProjects={showProjects}
          projectScoped={projectScoped}
          projectId={projectId}
          includeChildren={includeChildren}
          change={change}
          triggerRef={filtersButton}
        />
      </div>
      {hasTaskFilters(filters) && (
        <TaskFilterChips
          chips={chips}
          filters={filters}
          change={change}
          clear={clear}
          focusAfter={(find) => {
            pendingFocus.current = find;
          }}
          filtersButton={filtersButton}
          searchInput={searchInput}
        />
      )}
    </div>
  );
}
