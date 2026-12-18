import { AgentBadge } from '@/components/agent-badge';
import { useState, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { ListFilter } from 'lucide-react';
import { type TaskFilterOptions } from 'shared';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Checkbox } from '@/components/ui/checkbox';
import { Label } from '@/components/ui/label';
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useMe } from '@/features/auth/use-me';
import { useSuggestions } from '@/features/properties/use-properties';
import { toggleTagValue, type TaskFilters as Filters } from './task-filter-state';
import { byName } from '@/lib/by-name';

/**
 * Display order of the tag options, independent of selection: suggestions keep their
 * position, selected tags without a suggestion are appended in URL order.
 */
function tagOrder(suggestions: string[], selected: string[]): string[] {
  const order: string[] = [];
  const seen = new Set<string>();
  for (const tag of [...suggestions, ...selected]) {
    if (seen.has(tag)) continue;
    seen.add(tag);
    order.push(tag);
  }
  return order;
}

/** Extends `order` with items that appeared later, never moving existing positions. */
function extendOrder(order: string[], items: string[]): string[] {
  const seen = new Set(order);
  const next = [...order];
  for (const item of items) {
    if (seen.has(item)) continue;
    seen.add(item);
    next.push(item);
  }
  return next;
}

function sameOrder(a: string[], b: string[]) {
  return a.length === b.length && a.every((tag, index) => tag === b[index]);
}

/** Project, Assignee and Tags, applied as soon as they change. */
export function TaskFiltersPopover({
  filters,
  options,
  count,
  showProjects,
  projectScoped,
  projectId,
  includeChildren,
  change,
  triggerRef,
}: {
  filters: Filters;
  options?: TaskFilterOptions | undefined;
  /** Number of panel chips: the badge and "N active". */
  count: number;
  showProjects: boolean;
  projectScoped: boolean;
  projectId?: string | undefined;
  includeChildren: boolean;
  change: (patch: Record<string, string | null>, replace?: boolean) => void;
  triggerRef: Ref<HTMLButtonElement>;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const projectValue = filters.taskProjectId ?? filters.projectId;
  const me = useMe();
  const myId = me.data?.id;
  // "Assigned to me" already covers the current user, who is not listed again by name.
  const assigneeValue =
    filters.assigneeId && filters.assigneeId === myId
      ? 'me'
      : (filters.assigneeId ?? filters.assignee);
  const [open, setOpen] = useState(false);
  // Pinned while the popover is open: options that appear later are appended, never reordered.
  const [pinned, setPinned] = useState<{ scope: string; tags: string[] } | null>(null);
  const scope = `${projectId ?? ''}:${includeChildren}`;
  // A pin from another project scope is dropped, so its vocabulary never lingers.
  const pinnedTags = pinned?.scope === scope ? pinned.tags : null;
  const setPinnedTags = (tags: string[] | null) => setPinned(tags && { scope, tags });
  const tagSuggestions = useSuggestions('tags', '', { enabled: open, projectId, includeChildren });
  const selectedTags = filters.tags ?? [];
  const currentTags = tagOrder(tagSuggestions.data?.items ?? [], selectedTags);
  const availableTags = pinnedTags ? extendOrder(pinnedTags, currentTags) : currentTags;
  if (pinnedTags && !sameOrder(availableTags, pinnedTags)) setPinnedTags(availableTags);
  const reset = () =>
    change({
      project: null,
      taskProject: null,
      tags: null,
      assignee: 'all',
      assigneeId: null,
    });
  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        setPinnedTags(next ? currentTags : null);
      }}
    >
      <PopoverTrigger asChild>
        <Button
          ref={triggerRef}
          type="button"
          variant="outline"
          className="h-11! w-[calc(50%-0.25rem)] justify-center gap-2 sm:w-36"
        >
          <ListFilter className="size-4" aria-hidden />
          {t('filters.panel')}
          {count > 0 && (
            <>
              <Badge className="tabular-nums" aria-hidden>
                {count}
              </Badge>
              <span className="sr-only">{t('filters.activeCount', { count })}</span>
            </>
          )}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        align="end"
        className="w-[min(20rem,calc(100vw-2rem))] max-h-(--radix-popover-content-available-height) gap-0 overflow-y-auto p-0"
      >
        <div className="flex items-center justify-between border-b px-3 py-2.5">
          <span className="font-semibold">{t('filters.panel')}</span>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t('filters.activeCount', { count })}
          </span>
        </div>
        <div className="flex flex-col gap-3 p-3">
          {showProjects && (
            <div className="flex flex-col gap-1.5">
              <Label className="text-xs text-muted-foreground">{t('filters.projectLabel')}</Label>
              <Select
                value={projectValue ?? 'all'}
                onValueChange={(value) =>
                  change({
                    [projectScoped ? 'taskProject' : 'project']: value === 'all' ? null : value,
                  })
                }
              >
                <SelectTrigger aria-label={t('filters.project')} className="h-11! w-full">
                  <SelectValue placeholder={t('filters.project')} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="all">{t('filters.allProjects')}</SelectItem>
                  {options?.projects.toSorted(byName).map((project) => (
                    <SelectItem key={project.id} value={project.id}>
                      {project.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
          )}
          <div className="flex flex-col gap-1.5">
            <Label className="text-xs text-muted-foreground">{t('filters.assigneeLabel')}</Label>
            <Select
              value={assigneeValue}
              onValueChange={(value) =>
                change({
                  assignee: value === 'me' ? 'me' : 'all',
                  assigneeId: value === 'me' || value === 'all' ? null : value,
                })
              }
            >
              <SelectTrigger aria-label={t('filters.assignee')} className="h-11! w-full">
                <SelectValue placeholder={t('filters.assignee')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="all">{t('filters.allAssignees')}</SelectItem>
                <SelectItem value="me">{t('assignedToMe')}</SelectItem>
                <SelectItem value="unassigned">{t('unassigned')}</SelectItem>
                {options?.assignees
                  .filter((user) => user.id !== myId)
                  .map((user) => (
                    <SelectItem key={user.id} value={user.id}>
                      {user.name ?? user.email}
                      <AgentBadge user={user} />
                    </SelectItem>
                  ))}
              </SelectContent>
            </Select>
          </div>
          <div role="group" aria-label={t('filters.tags')} className="flex flex-col gap-1.5">
            <span className="text-xs text-muted-foreground">{t('filters.tagsLabel')}</span>
            {availableTags.length === 0 ? (
              <p className="py-1.5 text-xs text-muted-foreground">{t('filters.noTags')}</p>
            ) : (
              <ul className="flex max-h-48 flex-col overflow-y-auto">
                {availableTags.map((tag) => (
                  <li key={tag}>
                    <label className="flex min-h-11 cursor-pointer items-center gap-2 rounded-sm px-1 py-1 text-sm hover:bg-muted sm:min-h-9">
                      <Checkbox
                        checked={selectedTags.includes(tag)}
                        onCheckedChange={(next) =>
                          change({ tags: toggleTagValue(selectedTags, tag, next === true) })
                        }
                      />
                      <span className="truncate">{tag}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </div>
        <div className="flex items-center justify-between gap-2 border-t px-3 py-2.5">
          <Button type="button" variant="ghost" size="sm" onClick={reset}>
            {t('filters.resetPanel')}
          </Button>
          <PopoverClose asChild>
            <Button type="button" size="sm">
              {t('common:done')}
            </Button>
          </PopoverClose>
        </div>
      </PopoverContent>
    </Popover>
  );
}
