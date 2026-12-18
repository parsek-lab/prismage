import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Task } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { useMe } from '@/features/auth/use-me';
import { useProject, useProjects } from '@/features/projects/use-projects';
import { TaskSheet } from './task-sheet';
import { byName } from '@/lib/by-name';

/** Add button plus the access hint of the picked project; the server still enforces every write. */
function AddAction({ projectId, hasTitle }: { projectId: string; hasTitle: boolean }) {
  const { t } = useTranslation('tasks');
  const project = useProject(projectId);
  const level = project.data?.myLevel;
  return (
    <>
      <Button type="submit" disabled={!hasTitle || level !== 'write'}>
        {t('add')}
      </Button>
      {project.isPending && (
        <p role="status" className="w-full text-xs text-muted-foreground">
          {t('newTaskBar.checking')}
        </p>
      )}
      {level === 'read' && (
        <p role="status" className="w-full text-xs text-muted-foreground">
          {t('newTaskBar.readOnly')}
        </p>
      )}
      <div className="w-full empty:hidden">
        <ApiErrorMessage error={project.error} />
      </div>
    </>
  );
}

/**
 * Task entry above the lists. With `projectId` (caller can write there) it targets that project;
 * without it the target is picked among the projects the caller can list. Submitting only opens a
 * draft sheet: nothing is created until the sheet's Save.
 */
export function NewTaskBar({
  projectId,
  onCreated,
}: {
  projectId?: string;
  onCreated: (task: Task) => void;
}) {
  const { t } = useTranslation('tasks');
  const me = useMe();
  const [title, setTitle] = useState('');
  const [picked, setPicked] = useState('');
  const [draft, setDraft] = useState<string | null>(null);
  const target = projectId ?? picked;
  return (
    <>
      <form
        className="flex flex-wrap items-center gap-2 rounded-lg border border-primary/40 bg-primary/5 p-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (title.trim() && target) setDraft(title);
        }}
      >
        <Input
          className="min-w-0 flex-1 basis-48 bg-background"
          aria-label={t('quickAdd')}
          placeholder={t('quickAdd')}
          value={title}
          onChange={(event) => setTitle(event.target.value)}
        />
        {!projectId && <ProjectPicker value={picked} onChange={setPicked} />}
        {projectId ? (
          <Button type="submit" disabled={!title.trim()}>
            {t('add')}
          </Button>
        ) : target ? (
          <AddAction projectId={target} hasTitle={!!title.trim()} />
        ) : (
          <Button type="submit" disabled>
            {t('add')}
          </Button>
        )}
      </form>
      <TaskSheet
        id={null}
        close={() => setDraft(null)}
        draft={
          target && draft !== null
            ? { projectId: target, title: draft, assigneeId: me.data?.id ?? null }
            : null
        }
        onCreated={(task) => {
          setDraft(null);
          setTitle('');
          onCreated(task);
        }}
      />
    </>
  );
}

function ProjectPicker({ value, onChange }: { value: string; onChange: (id: string) => void }) {
  const { t } = useTranslation('tasks');
  const projects = useProjects({});
  const items = (projects.data?.items ?? []).toSorted(byName);
  return (
    <div className="flex w-full flex-col gap-1 sm:w-56">
      <Select value={value} onValueChange={onChange} disabled={items.length === 0}>
        <SelectTrigger className="w-full bg-background" aria-label={t('newTaskBar.project')}>
          <SelectValue
            placeholder={
              projects.isPending
                ? t('newTaskBar.loadingProjects')
                : projects.data && items.length === 0
                  ? t('newTaskBar.noProjects')
                  : t('newTaskBar.chooseProject')
            }
          />
        </SelectTrigger>
        <SelectContent>
          {items.map((project) => (
            <SelectItem key={project.id} value={project.id}>
              {project.name}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      <ApiErrorMessage error={projects.error} />
    </div>
  );
}
