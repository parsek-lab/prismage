import { Bot, ChevronDownIcon } from 'lucide-react';
import { AgentBadge } from '@/components/agent-badge';
import { isAgent } from '@/lib/agent';
import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { TASK_STATUSES, type TaskStatus } from 'shared';
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  selectTriggerClassName,
  SelectValue,
} from '@/components/ui/select';
import { cn } from '@/lib/utils';
import { TASK_STATUS_CLASS } from './status-classes';

const UNASSIGNED = 'unassigned';

type TriggerProps = ComponentProps<typeof SelectTrigger>;

/** Someone the task can be assigned to (and the shape of the current assignee). */
export type AssigneeUser = {
  id: string;
  name: string | null;
  email: string;
  avatarUrl: string | null;
  isService?: boolean;
};

export function TaskStatusSelect({
  value,
  disabled,
  onChange,
  trigger,
}: {
  value: TaskStatus;
  disabled: boolean;
  onChange: (status: TaskStatus) => void;
  trigger: TriggerProps;
}) {
  const { t } = useTranslation('tasks');
  // Lists render one per row and a Radix Select is costly to mount: until first use, a plain
  // button with the same look and role stands in for it.
  const [active, setActive] = useState(false);
  // Browsers drop focus from a button once it is disabled, as it is while the change saves:
  // give it back on re-enable unless the user has moved on.
  const triggerRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  useLayoutEffect(() => {
    const node = triggerRef.current;
    if (disabled) {
      // Picking an option also counts: the Select may hand focus back only after this point.
      restoreFocus.current ||= document.activeElement === node;
      return;
    }
    const lost = document.activeElement === null || document.activeElement === document.body;
    if (restoreFocus.current && lost) node?.focus();
    restoreFocus.current = false;
  }, [disabled]);
  // Callers keep their layout, size and accessibility props; the colours follow the status.
  const { className, size = 'default', ...triggerProps } = trigger;
  if (!active)
    return (
      <button
        type="button"
        role="combobox"
        aria-expanded={false}
        aria-autocomplete="none"
        disabled={disabled}
        data-slot="select-trigger"
        data-size={size}
        {...triggerProps}
        ref={triggerRef}
        className={cn(selectTriggerClassName, TASK_STATUS_CLASS[value], className)}
        onClick={() => setActive(true)}
        onKeyDown={(event) => {
          if (['Enter', ' ', 'ArrowDown', 'ArrowUp'].includes(event.key)) {
            event.preventDefault();
            setActive(true);
          }
        }}
      >
        <span data-slot="select-value">{t(`status.${value}`)}</span>
        <ChevronDownIcon
          aria-hidden="true"
          className="pointer-events-none size-4 text-muted-foreground"
        />
      </button>
    );
  return (
    <Select
      defaultOpen
      value={value}
      disabled={disabled}
      onValueChange={(next) => {
        restoreFocus.current = true;
        onChange(next as TaskStatus);
      }}
    >
      <SelectTrigger
        {...triggerProps}
        ref={triggerRef}
        size={size}
        className={cn(TASK_STATUS_CLASS[value], className)}
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {TASK_STATUSES.map((status) => (
          <SelectItem key={status} value={status}>
            {t(`status.${status}`)}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function AssigneeSelect({
  value,
  users,
  disabled,
  onChange,
  trigger,
}: {
  value: string | null;
  users: { id: string; name: string | null; email: string; isService?: boolean }[] | undefined;
  disabled: boolean;
  onChange: (assigneeId: string | null) => void;
  trigger: TriggerProps;
}) {
  const { t } = useTranslation('tasks');
  return (
    <Select
      value={value ?? UNASSIGNED}
      disabled={disabled}
      onValueChange={(next) => onChange(next === UNASSIGNED ? null : next)}
    >
      <SelectTrigger {...trigger}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        <SelectItem value={UNASSIGNED}>{t('unassigned')}</SelectItem>
        {users?.map((user) => (
          <SelectItem key={user.id} value={user.id}>
            {user.name ?? user.email}
            <AgentBadge user={user} />
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

/**
 * Avatar of a person: the picture when there is one, else the initial of the name or email. It is
 * decorative unless `label` names the person (a read-only cell, where nothing else says who it is).
 */
export function AssigneeAvatar({
  user,
  label,
  title,
  className,
}: {
  user: AssigneeUser;
  label?: string;
  /** Tooltip overriding the default (the Agent marker). */
  title?: string;
  className?: string;
}) {
  const { t } = useTranslation('common');
  const agent = isAgent(user);
  return (
    <Avatar
      size="sm"
      role={label ? 'img' : undefined}
      aria-label={label && agent ? `${label} (${t('agent')})` : label}
      title={title ?? (agent ? t('agent') : undefined)}
      aria-hidden={label ? undefined : true}
      className={cn('size-6', className)}
    >
      {user.avatarUrl && <AvatarImage src={user.avatarUrl} alt="" />}
      <AvatarFallback>
        {agent ? (
          <Bot aria-hidden="true" className="size-4" />
        ) : (
          (user.name ?? user.email).slice(0, 1).toUpperCase()
        )}
      </AvatarFallback>
    </Avatar>
  );
}

/**
 * The assignee cell of a task row: an `Assign` link while the task is unassigned, only the avatar
 * once it is. Both are the trigger of the same picker (never a text field), so the cell keeps its
 * narrow grid track. Read-only users, and rows whose project offers nobody to pick, get the avatar
 * or nothing at all — never a control.
 */
export function AssigneePicker({
  assignee,
  users,
  editable,
  pending,
  label,
  onChange,
  triggerClassName,
}: {
  assignee: AssigneeUser | null;
  users: AssigneeUser[];
  /** The user may change the task and there is someone to pick. */
  editable: boolean;
  /** A PATCH of this task is in flight. */
  pending: boolean;
  /** Accessible name of the trigger; unique per row, the visible text stays short. */
  label: string;
  onChange: (assigneeId: string | null) => void;
  triggerClassName?: string;
}) {
  const { t } = useTranslation('tasks');
  const pickable = editable && users.length > 0;
  if (!pickable)
    return assignee ? (
      <AssigneeAvatar
        user={assignee}
        label={assignee.name ?? assignee.email}
        className={cn('justify-self-start', triggerClassName)}
      />
    ) : (
      <span aria-hidden="true" />
    );
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <button
          type="button"
          aria-label={label}
          disabled={pending}
          className={cn(
            // 44px target on phones, 24px from `sm`; narrow enough for the fixed assignee track.
            'inline-flex min-h-11 min-w-11 shrink-0 items-center justify-center justify-self-start rounded-md px-1 text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground hover:no-underline focus-visible:outline-ring disabled:pointer-events-none disabled:opacity-50 sm:min-h-6 sm:min-w-6',
            assignee ? 'rounded-full p-0 hover:opacity-80 sm:size-6' : 'max-w-full',
            triggerClassName,
          )}
        >
          {assignee ? <AssigneeAvatar user={assignee} /> : t('assign')}
        </button>
      </DropdownMenuTrigger>
      {/* The popup is wider than its narrow trigger: an avatar, a name and the Agent badge fit
          side by side, and the width never exceeds the viewport on a phone. */}
      <DropdownMenuContent align="start" className="w-72 min-w-0 max-w-[calc(100vw-1rem)]">
        <DropdownMenuRadioGroup
          value={assignee?.id ?? UNASSIGNED}
          onValueChange={(next) => onChange(next === UNASSIGNED ? null : next)}
        >
          <DropdownMenuRadioItem value={UNASSIGNED}>{t('unassigned')}</DropdownMenuRadioItem>
          {users.map((user) => (
            <DropdownMenuRadioItem key={user.id} value={user.id}>
              <AssigneeAvatar user={user} />
              {/* The name takes the space left by the avatar, badge and indicator; only a truly
                  long label truncates, and its full text stays in the DOM for assistive tech. */}
              <span className="min-w-0 flex-1 truncate">{user.name ?? user.email}</span>
              <AgentBadge user={user} />
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
