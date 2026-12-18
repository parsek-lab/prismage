import { AgentBadge } from '@/components/agent-badge';
import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Link, useSearchParams } from 'react-router';
import { useTranslation } from 'react-i18next';
import type { Note } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { ConfirmDialog } from '@/components/confirm-dialog';
import { RowActions } from '@/components/row-actions';
import { EmptyState, LoadingState } from '@/components/states';
import { FilterBar } from '@/components/page-header';
import { TeamOverrideMarker } from '@/components/team-override-marker';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Item, ItemActions, ItemContent, ItemDescription, ItemGroup } from '@/components/ui/item';
import { Button } from '@/components/ui/button';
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
import { MentionMarkdown } from '@/features/mentions/mention-markdown';
import { MentionTextarea } from '@/features/mentions/mention-textarea';
import { MoveDialog } from '@/features/projects/move-dialog';
import { ItemTeamAccess } from '@/features/teams/team-access-control';
import { useItemTeamsDraft } from '@/features/teams/use-teams';
import {
  useCreateNote,
  useDeleteNote,
  useNoteFilterOptions,
  useNotes,
  useUpdateNote,
  type NoteFilters,
} from './use-notes';
import {
  patchSearchParams,
  readFlag,
  readId,
  readSearch,
  readSearchText,
} from '@/lib/search-params';
import { formatDateAge } from '@/lib/age';
import { useInvalidate } from '@/lib/use-invalidate';
import { cn } from '@/lib/utils';
import { useDebouncedValue } from '@/lib/use-debounced-value';

function NoteBody({ body }: { body: string }) {
  return (
    <div className="md-preview text-sm">
      <MentionMarkdown>{body}</MentionMarkdown>
    </div>
  );
}

/** Longest plain-text excerpt rendered while a note is collapsed. */
export const NOTE_EXCERPT_LENGTH = 280;

/**
 * Bounded plain text, never markup: images and links keep only their label, HTML tags and
 * line breaks collapse, so a collapsed row stays small whatever the note contains.
 */
function noteExcerpt(body: string): { text: string; truncated: boolean } {
  const plain = body
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]*>/g, ' ')
    .replace(/^\s*\|?[\s:|-]+\|[\s:|-]*$/gm, '')
    .replace(/^\s{0,3}(#{1,6}\s+|>\s?|\d+\.\s+|[-+*]\s+)/gm, '')
    .replace(/[*`~]+/g, '')
    .replace(/\|/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return plain.length > NOTE_EXCERPT_LENGTH
    ? { text: `${plain.slice(0, NOTE_EXCERPT_LENGTH).trimEnd()}…`, truncated: true }
    : { text: plain, truncated: false };
}

/** Opens the note marked: in its task modal on the project page, or in the project's Notes tab. */
const noteLinkPath = (note: Note) =>
  note.task
    ? `/projects/${note.projectId}?task=${note.task.id}&note=${note.id}`
    : `/projects/${note.projectId}?tab=notes&note=${note.id}`;

function NoteRow({
  note,
  projectId,
  highlighted,
}: {
  note: Note;
  projectId: string;
  highlighted: boolean;
}) {
  const { t, i18n } = useTranslation(['notes', 'common']);
  // The note's own project owns its team options and cache; `projectId` is only the list being viewed.
  const update = useUpdateNote(note.projectId);
  const remove = useDeleteNote(note.projectId);
  const invalidate = useInvalidate();
  // With child projects included, the viewed list is cached under the parent's key.
  const refreshList = () => {
    if (note.projectId !== projectId) invalidate(['notes', projectId]);
  };
  const [editing, setEditing] = useState(false);
  const [expanded, setExpanded] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [moving, setMoving] = useState(false);
  const [draft, setDraft] = useState(note.body);
  const teams = useItemTeamsDraft(note.projectId, note);
  const author = note.createdBy.name ?? note.createdBy.email;
  // The stored body is never truncated; only the collapsed presentation is bounded.
  const excerpt = noteExcerpt(note.body);
  const excerptRef = useRef<HTMLParagraphElement>(null);
  const [clipped, setClipped] = useState(false);
  const instanceId = useId();
  const expandable =
    clipped || excerpt.truncated || excerpt.text !== note.body.trim() || excerpt.text.length === 0;
  const bodyId = `note-body-${note.id}-${instanceId}`;
  const rowRef = useRef<HTMLDivElement>(null);
  // Optional call: jsdom has no scrollIntoView.
  useEffect(() => {
    if (highlighted) rowRef.current?.scrollIntoView?.({ block: 'center' });
  }, [highlighted]);

  useEffect(() => {
    const element = excerptRef.current;
    if (!element || expanded || editing) return;
    const measure = () => setClipped(element.scrollHeight > element.clientHeight + 1);
    measure();
    const observer = typeof ResizeObserver === 'undefined' ? null : new ResizeObserver(measure);
    observer?.observe(element);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [note.body, expanded, editing]);

  return (
    <Item
      ref={rowRef}
      role="listitem"
      data-highlighted={highlighted || undefined}
      className={cn(
        'items-start border-0 border-b border-border last:border-b-0',
        highlighted && 'bg-accent ring-2 ring-primary ring-inset',
      )}
    >
      <ItemContent className="min-w-0 basis-60">
        {editing ? (
          <div className="flex flex-col gap-2">
            <MentionTextarea aria-label={t('editLabel')} value={draft} onValueChange={setDraft} />
            <ItemTeamAccess draft={teams} disabled={update.isPending} />
            <div className="flex items-center gap-2">
              <Button
                size="sm"
                disabled={update.isPending || !draft.trim()}
                onClick={() =>
                  update.mutate(
                    {
                      id: note.id,
                      body: draft,
                      teams: teams.input,
                    },
                    {
                      onSuccess: () => {
                        refreshList();
                        teams.reset();
                        setEditing(false);
                      },
                    },
                  )
                }
              >
                {t('common:save')}
              </Button>
              <Button variant="ghost" size="sm" onClick={() => setEditing(false)}>
                {t('common:cancel')}
              </Button>
            </div>
          </div>
        ) : (
          <>
            {expanded ? (
              <div id={bodyId} className="min-w-0">
                <NoteBody body={note.body} />
              </div>
            ) : (
              <p
                ref={excerptRef}
                id={bodyId}
                className="line-clamp-2 min-w-0 text-sm [overflow-wrap:anywhere]"
              >
                {excerpt.text || t('formattedContent')}
              </p>
            )}
            {expandable && (
              <Button
                type="button"
                variant="ghost"
                size="sm"
                className="self-start"
                aria-expanded={expanded}
                aria-controls={bodyId}
                onClick={() => setExpanded((value) => !value)}
              >
                {expanded ? t('showLess') : t('showMore')}
              </Button>
            )}
          </>
        )}
        <ItemDescription className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <span>{author}</span>
          <AgentBadge user={note.createdBy} />
          <span className="tabular-nums">
            {formatDateAge(new Date(note.createdAt), i18n.language)}
          </span>
          {note.teamOverride && <TeamOverrideMarker />}
          {note.projectId !== projectId && (
            <Link className="underline-offset-4 hover:underline" to={`/projects/${note.projectId}`}>
              {note.projectName}
            </Link>
          )}
          {note.task && (
            <Link
              className="text-primary underline"
              to={`/projects/${note.projectId}?tab=tasks&task=${note.task.id}`}
            >
              {t('task', { title: note.task.title })}
            </Link>
          )}
        </ItemDescription>
        <ApiErrorMessage error={update.error ?? remove.error} />
      </ItemContent>
      <ItemActions className="max-sm:w-full max-sm:justify-end">
        {note.canWrite && (
          <Button
            variant="ghost"
            size="sm"
            disabled={update.isPending}
            onClick={() => {
              setDraft(note.body);
              teams.reset();
              setEditing((value) => !value);
            }}
          >
            {t('common:edit')}
          </Button>
        )}
        <RowActions name={author} id={note.id} linkPath={noteLinkPath(note)}>
          {note.canWrite && (
            <DropdownMenuItem onSelect={() => setMoving(true)}>
              {t('common:moveTo')}
            </DropdownMenuItem>
          )}
          {note.canWrite && (
            <DropdownMenuItem
              variant="destructive"
              onSelect={() => {
                remove.reset();
                setConfirming(true);
              }}
            >
              {t('common:delete')}
            </DropdownMenuItem>
          )}
        </RowActions>
      </ItemActions>
      {moving && (
        <MoveDialog
          name={author}
          path={`/notes/${note.id}/move`}
          projectId={note.projectId}
          close={() => setMoving(false)}
        />
      )}
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={t('confirmDeleteTitle')}
        description={t('confirmDelete')}
        actionLabel={t('deleteAction')}
        pending={remove.isPending}
        error={remove.error}
        onConfirm={() =>
          remove.mutate(note.id, {
            onSuccess: () => {
              refreshList();
              setConfirming(false);
            },
          })
        }
      />
    </Item>
  );
}

/** Project-tab search and author filter; the task sheet renders none of it. */
function NoteFilterBar({
  projectId,
  includeChildren,
  filtered,
  params,
  change,
}: {
  projectId: string;
  includeChildren: boolean;
  filtered: boolean;
  params: URLSearchParams;
  change: (patch: Record<string, string | null>, replace?: boolean) => void;
}) {
  const { t } = useTranslation('notes');
  const hideTaskItems = readFlag(params, 'note_hideTasks');
  const options = useNoteFilterOptions(projectId, includeChildren, hideTaskItems);
  return (
    <FilterBar
      active={filtered}
      onClear={() => change({ note_q: null, note_author: null, note_hideTasks: null })}
    >
      <Input
        type="search"
        className="h-11 w-full sm:w-64"
        aria-label={t('filters.search')}
        placeholder={t('filters.search')}
        maxLength={100}
        value={readSearchText(params, 'note_q')}
        onChange={(event) => change({ note_q: event.target.value || null }, true)}
      />
      <Select
        value={readId(params, 'note_author') ?? 'all'}
        onValueChange={(value) => change({ note_author: value === 'all' ? null : value })}
      >
        <SelectTrigger aria-label={t('filters.author')} className="h-11! w-full sm:w-44">
          <SelectValue placeholder={t('filters.author')} />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="all">{t('filters.allAuthors')}</SelectItem>
          {options.data?.authors.map((author) => (
            <SelectItem key={author.id} value={author.id}>
              {author.name ?? author.email}
              <AgentBadge user={author} />
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <div className="flex min-h-11 items-center gap-2">
        <Switch
          className="h-6 w-10"
          id="note-hide-task-items"
          checked={hideTaskItems}
          onCheckedChange={(checked) => change({ note_hideTasks: checked ? '1' : null })}
        />
        <Label className="min-h-11 cursor-pointer" htmlFor="note-hide-task-items">
          {t('filters.hideTaskItems')}
        </Label>
      </div>
    </FilterBar>
  );
}

const NOTE_PARAMS = { note_q: null, note_author: null, note_hideTasks: null };

/** The project tab owns the filter URL state; the task sheet gets no filters and no router reads. */
export function NotesTab(props: {
  projectId: string;
  canWrite: boolean;
  taskId?: string;
  includeChildren?: boolean;
  /** Note to scroll to and mark; the project tab reads it from the `note` URL param instead. */
  highlightNoteId?: string;
}) {
  return props.taskId ? <NotesPanel {...props} /> : <ProjectNotesTab {...props} />;
}

function ProjectNotesTab(props: {
  projectId: string;
  canWrite: boolean;
  includeChildren?: boolean;
}) {
  const [params, setParams] = useSearchParams();
  const change = (patch: Record<string, string | null>, replace = false) =>
    setParams(patchSearchParams(params, patch), { replace });
  const q = readSearch(params, 'note_q');
  const author = readId(params, 'note_author');
  const hideTaskItems = readFlag(params, 'note_hideTasks');
  // The URL keeps the typed text at once: only the request waits for the typing to pause.
  const debouncedQ = useDebouncedValue(q ?? '');
  const filters: NoteFilters = {
    ...(debouncedQ ? { q: debouncedQ } : {}),
    ...(author === undefined ? {} : { author }),
    ...(hideTaskItems ? { hideTaskItems } : {}),
  };
  return (
    <NotesPanel
      {...props}
      highlightNoteId={readId(params, 'note')}
      filters={filters}
      clearFilters={() => change(NOTE_PARAMS)}
      filterBar={
        <NoteFilterBar
          projectId={props.projectId}
          includeChildren={props.includeChildren ?? false}
          filtered={q !== undefined || author !== undefined || hideTaskItems}
          params={params}
          change={change}
        />
      }
    />
  );
}

function NotesPanel({
  projectId,
  canWrite,
  taskId,
  includeChildren = false,
  highlightNoteId,
  filters = {},
  filterBar,
  clearFilters,
}: {
  projectId: string;
  canWrite: boolean;
  taskId?: string;
  includeChildren?: boolean;
  highlightNoteId?: string;
  filters?: NoteFilters;
  filterBar?: ReactNode;
  clearFilters?: () => void;
}) {
  const { t } = useTranslation(['notes', 'common']);
  const filtered = Object.keys(filters).length > 0;
  const notes = useNotes(projectId, taskId, includeChildren, filters);
  const create = useCreateNote(projectId);
  const [body, setBody] = useState('');
  // A failed load without rows shows only the error above, never the empty state.
  const loadFailed = notes.isError && !notes.data?.items.length;

  return (
    <div className="flex flex-col gap-4">
      {canWrite && (
        <div className="flex flex-col gap-2">
          <MentionTextarea
            aria-label={t('placeholder')}
            placeholder={t('placeholder')}
            value={body}
            onValueChange={setBody}
          />
          {body.trim() && (
            <div className="flex flex-col gap-2 border border-border p-4">
              <h3 className="text-xs text-muted-foreground">{t('preview')}</h3>
              <NoteBody body={body} />
            </div>
          )}
          <Button
            className="self-start"
            disabled={create.isPending || !body.trim()}
            onClick={() => create.mutate({ body, taskId }, { onSuccess: () => setBody('') })}
          >
            {t('add')}
          </Button>
        </div>
      )}
      {filterBar}
      <ApiErrorMessage error={create.error ?? notes.error} />
      {notes.isPending ? (
        <LoadingState />
      ) : loadFailed ? null : (notes.data?.items.length ?? 0) === 0 ? (
        filtered && clearFilters ? (
          <EmptyState
            title={t('emptyFiltered')}
            action={
              <Button type="button" variant="outline" onClick={clearFilters}>
                {t('common:clearFilters')}
              </Button>
            }
          />
        ) : (
          <EmptyState
            title={t('empty')}
            description={canWrite ? t('emptyDescription') : undefined}
          />
        )
      ) : (
        <ItemGroup className="gap-0 border">
          {notes.data?.items.map((note) => (
            <NoteRow
              key={note.id}
              note={note}
              projectId={projectId}
              highlighted={note.id === highlightNoteId}
            />
          ))}
        </ItemGroup>
      )}
    </div>
  );
}
