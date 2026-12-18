import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { Check, ChevronDown } from 'lucide-react';
import { TASK_STATUSES, type TaskStatus } from 'shared';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { cn } from '@/lib/utils';
import { DEFAULT_TASK_STATUSES } from './task-filter-state';
import { TASK_STATUS_SWATCH } from './status-classes';
const ITEM_CLASS =
  'min-h-11 gap-2.5 pr-2 pl-2 sm:min-h-9 focus:ring-2 focus:ring-ring focus:ring-inset [&_[data-slot=dropdown-menu-checkbox-item-indicator]]:hidden';

/** Checkboxes for the statuses the list shows. `value` is never empty, in `TASK_STATUSES` order. */
export function TaskStatusFilter({
  value,
  onChange,
}: {
  value: TaskStatus[];
  /** Always a non-empty list in `TASK_STATUSES` order. */
  onChange: (value: TaskStatus[]) => void;
}) {
  const { t } = useTranslation('tasks');
  const hintId = useId();
  const isDefault =
    value.length === DEFAULT_TASK_STATUSES.length &&
    DEFAULT_TASK_STATUSES.every((status) => value.includes(status));
  const names = value.map((status) => t(`status.${status}`));
  const label = value.length === TASK_STATUSES.length ? t('statusFilter.all') : names.join(', ');
  const last = value.length === 1;
  const toggle = (status: TaskStatus, checked: boolean) => {
    if (!checked && last) return;
    const next = new Set(value);
    if (checked) next.add(status);
    else next.delete(status);
    onChange(TASK_STATUSES.filter((item) => next.has(item)));
  };
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          type="button"
          variant="outline"
          title={label}
          className={cn(
            'h-11! w-[calc(50%-0.25rem)] justify-between gap-2 sm:w-64',
            !isDefault && 'border-primary',
          )}
        >
          <span className="flex min-w-0 gap-1.5">
            <span className="font-normal text-muted-foreground">{t('statusFilter.prefix')}</span>{' '}
            <span className="truncate font-medium">{label}</span>
          </span>
          <ChevronDown className="size-4 shrink-0" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="start"
        className="w-(--radix-dropdown-menu-trigger-width) min-w-64"
      >
        <div className="flex items-center justify-between px-2 py-1.5">
          <DropdownMenuLabel className="p-0 text-xs tracking-wider text-muted-foreground uppercase">
            {t('statusFilter.title')}
          </DropdownMenuLabel>
          <span className="text-xs text-muted-foreground tabular-nums">
            {t('statusFilter.selected', { count: value.length, total: TASK_STATUSES.length })}
          </span>
        </div>
        {TASK_STATUSES.map((status) => {
          const checked = value.includes(status);
          const locked = checked && last;
          return (
            <DropdownMenuCheckboxItem
              key={status}
              checked={checked}
              // Stays focusable, unlike `disabled`: the hint below explains the refusal.
              aria-disabled={locked || undefined}
              aria-describedby={locked ? hintId : undefined}
              onSelect={(event) => event.preventDefault()}
              onCheckedChange={(next) => toggle(status, next)}
              className={ITEM_CLASS}
            >
              <span
                aria-hidden
                className={cn(
                  'flex size-4 shrink-0 items-center justify-center border',
                  checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input',
                )}
              >
                {checked && <Check className="size-3" />}
              </span>
              <span aria-hidden className={cn('size-2.5 shrink-0', TASK_STATUS_SWATCH[status])} />
              <span className="flex-1">{t(`status.${status}`)}</span>
              {DEFAULT_TASK_STATUSES.includes(status) && (
                <span aria-hidden className="text-xs text-muted-foreground">
                  {t('statusFilter.default')}
                </span>
              )}
            </DropdownMenuCheckboxItem>
          );
        })}
        {last && (
          <p id={hintId} className="px-2 py-1.5 text-xs text-muted-foreground">
            {t('statusFilter.lastHint')}
          </p>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem
          disabled={isDefault}
          className="min-h-11 px-2 text-primary sm:min-h-9"
          onSelect={() => onChange(DEFAULT_TASK_STATUSES)}
        >
          {t('statusFilter.reset', {
            statuses: DEFAULT_TASK_STATUSES.map((status) => t(`status.${status}`)).join(' + '),
          })}
        </DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
