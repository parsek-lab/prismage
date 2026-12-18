import { useState } from 'react';
import { flushSync } from 'react-dom';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { projectDeleteSchema, type ProjectDelete, type ProjectDetail } from 'shared';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/api';
import { useAdminMode } from '@/features/auth/admin-mode';
import { useSingleFlight } from '@/features/assets/lifecycle';
import { ProjectDeleteDialog } from './project-delete-dialog';

export function ProjectAdminActions({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation(['projects', 'common']);
  const cache = useQueryClient();
  const navigate = useNavigate();
  const [deleteOpen, setDeleteOpen] = useState(false);
  const { enabled } = useAdminMode();
  const flight = useSingleFlight();
  const remove = useMutation({
    // No choice: the previewed project has no assets, so the request has no body.
    mutationFn: (choice?: ProjectDelete) => {
      if (!enabled) throw new Error(t('common:errors.FORBIDDEN'));
      return api(`/projects/${project.id}`, {
        method: 'DELETE',
        ...(choice && { body: JSON.stringify(projectDeleteSchema.parse(choice)) }),
      });
    },
    onSuccess: () => {
      // Unmount the detail observer before removing its query; a deferred route transition
      // otherwise lets a pending render recreate and refetch the deleted project.
      flushSync(() => navigate('/projects'));
      cache.removeQueries({ queryKey: ['project', project.id] });
      void cache.invalidateQueries({ queryKey: ['projects'] });
      void cache.invalidateQueries({ queryKey: ['suggestions'] });
    },
    onSettled: flight.settle,
  });

  if (!enabled) {
    if (deleteOpen) setDeleteOpen(false);
    return null;
  }

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="icon"
        className="max-sm:size-11 max-sm:min-h-11 max-sm:min-w-11 shrink-0"
        aria-label={t('deleteProject')}
        onClick={() => {
          remove.reset();
          setDeleteOpen(true);
        }}
      >
        <Trash2 />
      </Button>
      {deleteOpen && (
        <ProjectDeleteDialog
          project={project}
          pending={remove.isPending}
          error={remove.error}
          flight={flight}
          onReset={() => remove.reset()}
          close={() => setDeleteOpen(false)}
          onConfirm={(choice) => {
            if (enabled && flight.start()) remove.mutate(choice);
          }}
        />
      )}
    </>
  );
}
