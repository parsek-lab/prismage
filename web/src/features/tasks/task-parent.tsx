import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Pencil, Unlink } from 'lucide-react';
import type { Task, TaskRef } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Section } from '@/components/page';
import { LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { FieldLabel } from '@/components/ui/field';
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
} from '@/components/ui/command';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { OwnEstimateReplaced, ScheduleSummary } from './task-schedule';
import { useTask, useTaskParentOptions, useTaskSchedule, useTaskSubtasks } from './use-tasks';

/**
 * "Belongs to": the readable tasks of the task's own project, except the task and its descendants.
 * An existing cross-project parent stays visible as the current value only.
 *
 * The label row holds change/unlink controls; the value uses the same status-and-title layout
 * as Depends on. Status comes from the authorized task detail, not the status-less parent reference.
 * Editing changes only the draft: the form sends `parentId` only when the user saves.
 */
export function TaskParentPicker({
  id,
  taskId,
  projectId,
  current,
  value,
  onChange,
  onOpenTask,
  disabled,
  canEdit,
}: {
  id: string;
  taskId?: string;
  /** Actual project of the task or draft being edited: the candidate directory. */
  projectId: string;
  /** Parent known when the form opened; labels the value until the options load. */
  current: TaskRef | null;
  value: string | null;
  onChange: (parentId: string | null) => void;
  /** Opens the parent in place; without it the global task deep link is used. */
  onOpenTask?: (id: string) => void;
  disabled: boolean;
  /** Write access to an editable task: read-only and archived tasks keep only the open action. */
  canEdit: boolean;
}) {
  const { t } = useTranslation('tasks');
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const options = useTaskParentOptions(taskId, open, projectId);
  const selected =
    options.data?.items.find((option) => option.id === value) ??
    (value && value === current?.id ? current : null);
  const parent = useTask(selected?.id ?? null);
  const readableParent =
    !parent.error && parent.data?.id === selected?.id ? parent.data : undefined;
  const needle = q.trim().toLowerCase();
  const items = (options.data?.items ?? []).filter(
    (option) => !needle || `${option.title} ${option.projectName}`.toLowerCase().includes(needle),
  );
  const pick = (parentId: string | null) => {
    onChange(parentId);
    setOpen(false);
  };
  // The parent reference carries no project: the id alone reaches it through either entry point.
  const openParent = (parentId: string) => {
    if (onOpenTask) {
      onOpenTask(parentId);
      return;
    }
    void navigate(`/tasks?task=${encodeURIComponent(parentId)}`);
  };
  const chooser = (
    <Command label={t('parentSearch')} shouldFilter={false}>
      <CommandInput
        aria-label={t('parentSearch')}
        placeholder={t('parentSearch')}
        value={q}
        onValueChange={setQ}
      />
      <CommandList aria-label={t('parentSearch')}>
        {options.isPending && <LoadingState />}
        {options.data && items.length === 0 && <CommandEmpty>{t('parentNoMatches')}</CommandEmpty>}
        <CommandGroup>
          {options.data && !needle && (
            <CommandItem value="none" onSelect={() => pick(null)}>
              {t('parentNone')}
            </CommandItem>
          )}
          {items.map((option) => (
            <CommandItem key={option.id} value={option.id} onSelect={() => pick(option.id)}>
              <span className="truncate">{`${option.title} — ${option.projectName}`}</span>
            </CommandItem>
          ))}
        </CommandGroup>
      </CommandList>
    </Command>
  );
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex items-center justify-between gap-2">
        <FieldLabel htmlFor={canEdit ? id : undefined}>{t('fields.parent')}</FieldLabel>
        {selected && canEdit && (
          <div className="flex shrink-0 items-center gap-1">
            <Popover open={open} onOpenChange={setOpen}>
              <PopoverTrigger asChild>
                <Button
                  id={id}
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled}
                  aria-label={t('parentChange')}
                  title={t('parentChange')}
                >
                  <Pencil aria-hidden="true" />
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-96 max-w-[90vw] p-0" align="start">
                {chooser}
              </PopoverContent>
            </Popover>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              disabled={disabled}
              aria-label={t('parentRemove')}
              title={t('parentRemove')}
              onClick={() => pick(null)}
            >
              <Unlink aria-hidden="true" />
            </Button>
          </div>
        )}
      </div>
      {selected ? (
        <>
          {parent.isPending && (
            <p role="status" aria-busy="true" className="text-sm text-muted-foreground">
              {t('common:loading')}
            </p>
          )}
          <ApiErrorMessage error={parent.error} />
          {readableParent && (
            <div className="flex min-w-0 items-baseline gap-2 text-sm">
              <span className="w-14 shrink-0 text-xs text-muted-foreground">
                {t(`status.${readableParent.status}`)}
              </span>
              <Button
                type="button"
                variant="link"
                className="h-auto min-w-0 shrink justify-start p-0 text-left whitespace-normal [overflow-wrap:anywhere]"
                onClick={() => openParent(selected.id)}
              >
                {selected.title}
              </Button>
            </div>
          )}
        </>
      ) : canEdit ? (
        <Popover open={open} onOpenChange={setOpen}>
          <PopoverTrigger asChild>
            <Button
              id={id}
              type="button"
              variant="outline"
              role="combobox"
              aria-expanded={open}
              disabled={disabled}
              className="w-full justify-start font-normal"
            >
              <span className="truncate">{t('parentNone')}</span>
            </Button>
          </PopoverTrigger>
          <PopoverContent className="w-96 max-w-[90vw] p-0" align="start">
            {chooser}
          </PopoverContent>
        </Popover>
      ) : (
        <span className="text-sm">{t('parentNone')}</span>
      )}
      <ApiErrorMessage error={options.error} />
    </div>
  );
}

/** "Depends on": the readable direct subtasks, in server order. */
export function TaskSubtasks({
  task,
  onOpenTask,
}: {
  task: Task;
  onOpenTask?: (id: string) => void;
}) {
  const { t } = useTranslation('tasks');
  const subtasks = useTaskSubtasks(task.id);
  const schedule = useTaskSchedule(task.id);
  return (
    <Section headingLevel="h3" title={t('dependsOn')}>
      {subtasks.isPending && <LoadingState />}
      <OwnEstimateReplaced task={task} />
      <ScheduleSummary schedule={schedule.data} ownIgnored={task.effort.ownIgnored} />
      <ApiErrorMessage error={subtasks.error} />
      {subtasks.data?.items.length === 0 && (
        <p className="text-sm text-muted-foreground">{t('dependsOnEmpty')}</p>
      )}
      {!!subtasks.data?.items.length && (
        <ul className="flex flex-col gap-1 text-sm">
          {subtasks.data.items.map((sub) => (
            <li key={sub.id} className="flex items-baseline gap-2">
              <span className="w-14 shrink-0 text-xs text-muted-foreground">
                {t(`status.${sub.status}`)}
              </span>
              {onOpenTask ? (
                <Button
                  type="button"
                  variant="link"
                  className="h-auto min-w-0 justify-start p-0 text-left whitespace-normal"
                  onClick={() => onOpenTask(sub.id)}
                >
                  {sub.title}
                </Button>
              ) : (
                <span className="min-w-0">{sub.title}</span>
              )}
              {sub.projectName !== task.projectName && (
                <span className="shrink-0 text-xs text-muted-foreground">{sub.projectName}</span>
              )}
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}
