import { type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { X } from 'lucide-react';
import { ClearFiltersButton } from '@/components/page-header';
import { toggleTagValue, type PanelChip, type TaskFilters } from './task-filter-state';

const chipKey = (chip: PanelChip) => `${chip.kind}:${chip.value || chip.special}`;
const chipSelector = (chip: PanelChip) => `[data-chip="${CSS.escape(chipKey(chip))}"]`;

/** Active panel values as removable chips, then Clear filters. */
export function TaskFilterChips({
  chips,
  filters,
  change,
  clear,
  focusAfter,
  filtersButton,
  searchInput,
}: {
  chips: PanelChip[];
  filters: TaskFilters;
  change: (patch: Record<string, string | null>) => void;
  clear: () => void;
  /** Focuses the element once the change has rendered; the row itself may be gone by then. */
  focusAfter: (find: (root: HTMLElement) => HTMLElement | null | undefined) => void;
  filtersButton: RefObject<HTMLButtonElement | null>;
  searchInput: RefObject<HTMLInputElement | null>;
}) {
  const { t } = useTranslation(['tasks', 'common']);
  const label = (chip: PanelChip) =>
    chip.special === 'me'
      ? t('assignedToMeChip')
      : chip.special === 'unassigned'
        ? t('unassigned')
        : chip.value;
  const remove = (chip: PanelChip, index: number) => {
    const neighbour = chips[index + 1] ?? chips[index - 1];
    focusAfter((root) =>
      neighbour ? root.querySelector<HTMLElement>(chipSelector(neighbour)) : filtersButton.current,
    );
    if (chip.kind === 'project') change({ project: null, taskProject: null });
    else if (chip.kind === 'assignee') change({ assignee: 'all', assigneeId: null });
    else change({ tags: toggleTagValue(filters.tags ?? [], chip.value, false) });
  };
  return (
    <div
      role="group"
      aria-label={t('filters.activeFilters')}
      className="flex flex-wrap items-center gap-2"
    >
      {chips.length > 0 && (
        <span className="text-[13px] text-muted-foreground">{t('filters.active')}</span>
      )}
      {chips.map((chip, index) => {
        const key = chipKey(chip);
        const name = t(`filters.kind.${chip.kind}`);
        return (
          <span
            key={key}
            className="inline-flex h-8 items-center gap-1.5 border border-primary/45 bg-accent px-2.5 text-[13px]"
          >
            <span className="text-muted-foreground">{name}</span>
            <span className="font-medium text-foreground">{label(chip)}</span>
            <button
              type="button"
              data-chip={key}
              aria-label={t('filters.removeFilter', { name, value: label(chip) })}
              className="inline-flex size-6 items-center justify-center text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              onClick={() => remove(chip, index)}
            >
              <X className="size-3.5" aria-hidden />
            </button>
          </span>
        );
      })}
      <ClearFiltersButton
        onClear={() => {
          focusAfter(() => searchInput.current);
          clear();
        }}
      />
    </div>
  );
}
