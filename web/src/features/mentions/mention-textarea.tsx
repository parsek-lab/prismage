import { AgentBadge } from '@/components/agent-badge';
import { useEffect, useRef, useState, type ComponentProps } from 'react';
import { useTranslation } from 'react-i18next';
import { Command, CommandItem, CommandList } from '@/components/ui/command';
import { Popover, PopoverAnchor, PopoverContent } from '@/components/ui/popover';
import { Textarea } from '@/components/ui/textarea';
import { useMentionable } from './use-mentionable';

const TRIGGER = /(?:^|\s)@([^\s@]*)$/;
const MAX_OPTIONS = 8;

type Props = Omit<ComponentProps<typeof Textarea>, 'value' | 'onChange'> & {
  value: string;
  onValueChange: (value: string) => void;
};

/** A textarea where typing `@` offers the users the caller shares a team with. */
export function MentionTextarea({ value, onValueChange, onKeyDown, ...props }: Props) {
  const { t } = useTranslation();
  const users = useMentionable().data?.items ?? [];
  const field = useRef<HTMLTextAreaElement>(null);
  const popup = useRef<HTMLDivElement>(null);
  const [ids, setIds] = useState<{ list?: string; option?: string }>({});
  const [caret, setCaret] = useState(0);
  const [dismissed, setDismissed] = useState(false);
  const [active, setActive] = useState(0);

  const query = TRIGGER.exec(value.slice(0, caret))?.[1];
  const needle = query?.toLowerCase() ?? '';
  const options =
    query === undefined
      ? []
      : users
          .filter((user) => `${user.name ?? ''} ${user.email}`.toLowerCase().includes(needle))
          .slice(0, MAX_OPTIONS);
  const open = !dismissed && options.length > 0 && !props.disabled;
  const current = options[Math.min(active, options.length - 1)];

  // cmdk assigns its own ids to the list and its items; read them back for the combobox ARIA.
  useEffect(() => {
    setIds({
      list: popup.current?.querySelector('[cmdk-list]')?.id,
      option: popup.current?.querySelectorAll('[cmdk-item]')[options.indexOf(current!)]?.id,
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `options` and `current` follow `open` and `current.id`
  }, [open, current?.id]);

  function insert(email: string) {
    const start = caret - (query?.length ?? 0) - 1;
    const next = `${value.slice(0, start)}@${email} ${value.slice(caret)}`;
    const position = start + email.length + 2;
    onValueChange(next);
    setCaret(position);
    // The controlled value lands after this event; move the caret once it has rendered.
    requestAnimationFrame(() => field.current?.setSelectionRange(position, position));
  }

  return (
    <Popover open={open} onOpenChange={(next) => !next && setDismissed(true)}>
      <PopoverAnchor asChild>
        <Textarea
          {...props}
          ref={field}
          value={value}
          role="combobox"
          aria-autocomplete="list"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? ids.list : undefined}
          aria-activedescendant={open ? ids.option : undefined}
          onChange={(event) => {
            onValueChange(event.target.value);
            setCaret(event.target.selectionStart);
            setDismissed(false);
            setActive(0);
          }}
          onSelect={(event) => setCaret(event.currentTarget.selectionStart)}
          onKeyDown={(event) => {
            onKeyDown?.(event);
            if (!open || !current) return;
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault();
              setActive(
                (index) =>
                  (index + (event.key === 'ArrowDown' ? 1 : -1) + options.length) % options.length,
              );
            } else if (event.key === 'Enter' || event.key === 'Tab') {
              event.preventDefault();
              insert(current.email);
            }
          }}
        />
      </PopoverAnchor>
      <PopoverContent
        ref={popup}
        align="start"
        className="w-(--radix-popover-trigger-width) p-0"
        // Focus stays in the textarea so typing and arrow keys keep working.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onMouseDown={(event) => event.preventDefault()}
      >
        <Command shouldFilter={false} value={current?.id} label={t('mentionLabel')}>
          <CommandList label={t('mentionLabel')}>
            {options.map((user) => (
              <CommandItem key={user.id} value={user.id} onSelect={() => insert(user.email)}>
                <span className="truncate">{user.name ?? user.email}</span>
                <AgentBadge user={user} />
                {user.name && (
                  <span className="truncate text-xs text-muted-foreground">{user.email}</span>
                )}
              </CommandItem>
            ))}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
