import { useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { ApiErrorMessage } from '@/components/api-error';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { api, ApiClientError } from '@/lib/api';
import { useProjects } from './use-projects';
import { byName } from '@/lib/by-name';

const MOVED_QUERIES = [
  'tasks',
  'notes',
  'properties',
  'project-assets',
  'task-assets',
  'assets',
  'project',
  'projects',
  'notifications',
  'suggestions',
];

/** "Move to…" for one row; the server checks write access on both projects. */
export function MoveDialog({
  name,
  path,
  projectId,
  close,
  warning,
  confirmDuplicateKey = false,
}: {
  name: string;
  /** API path that receives `{ projectId }`, such as `/tasks/<id>/move`. */
  path: string;
  /** The item's current project, left out of the choices. */
  projectId: string;
  close: () => void;
  /** What the move leaves behind, shown before confirming. */
  warning?: string;
  /** A 409 becomes a warning with the option to repeat the key at the destination. */
  confirmDuplicateKey?: boolean;
}) {
  const { t } = useTranslation('common');
  const cache = useQueryClient();
  const projects = useProjects({});
  const [destination, setDestination] = useState('');
  const move = useMutation({
    mutationFn: (allowDuplicateKey: boolean) =>
      api(path, {
        method: 'POST',
        body: JSON.stringify({
          projectId: destination,
          ...(allowDuplicateKey && { allowDuplicateKey }),
        }),
      }),
    onSuccess: () => {
      for (const key of MOVED_QUERIES) void cache.invalidateQueries({ queryKey: [key] });
      close();
    },
  });
  const keyRepeats =
    confirmDuplicateKey && move.error instanceof ApiClientError && move.error.code === 'CONFLICT';
  return (
    <Dialog open onOpenChange={(open) => !open && close()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle className="break-words">{t('moveTitle', { name })}</DialogTitle>
          <DialogDescription>{t('moveDescription')}</DialogDescription>
        </DialogHeader>
        {warning && (
          <Alert>
            <AlertDescription>{warning}</AlertDescription>
          </Alert>
        )}
        <Select
          value={destination}
          onValueChange={(value) => {
            move.reset();
            setDestination(value);
          }}
        >
          <SelectTrigger aria-label={t('moveDestination')}>
            <SelectValue placeholder={t('moveDestination')} />
          </SelectTrigger>
          <SelectContent>
            {projects.data?.items
              .filter((project) => project.id !== projectId)
              .toSorted(byName)
              .map((project) => (
                <SelectItem key={project.id} value={project.id}>
                  {project.name}
                </SelectItem>
              ))}
          </SelectContent>
        </Select>
        {keyRepeats && (
          <Alert>
            <AlertDescription>{t('moveDuplicateKey')}</AlertDescription>
          </Alert>
        )}
        <ApiErrorMessage error={projects.error ?? (keyRepeats ? null : move.error)} />
        <DialogFooter>
          <Button type="button" variant="outline" disabled={move.isPending} onClick={close}>
            {t('cancel')}
          </Button>
          <Button disabled={!destination || move.isPending} onClick={() => move.mutate(keyRepeats)}>
            {t(keyRepeats ? 'moveAnyway' : 'moveAction')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
