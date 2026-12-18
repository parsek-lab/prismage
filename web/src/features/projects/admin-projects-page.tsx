import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { adminProjectsSchema, type AdminProject } from 'shared';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { ApiErrorMessage } from '@/components/api-error';
import { EmptyState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { api } from '@/lib/api';
import { useTeamName } from '@/features/teams/use-teams';
import { AdminTeamsEditor } from './project-teams';
import { ProjectStatusBadge } from './project-status-badge';

export function AdminProjectsPage() {
  const { t } = useTranslation(['projects', 'common']);
  const teamName = useTeamName();
  const [editing, setEditing] = useState<AdminProject | null>(null);
  const projects = useQuery({
    queryKey: ['admin-projects'],
    queryFn: async () => adminProjectsSchema.parse(await api('/admin/projects')),
  });
  return (
    <Page>
      <PageHeader title={t('admin.title')} meta={t('admin.description')} />
      <ApiErrorMessage error={projects.error} />
      {projects.isPending ? (
        <LoadingState shape="table" />
      ) : projects.data?.items.length === 0 ? (
        <EmptyState title={t('admin.empty')} />
      ) : (
        projects.data && (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('fields.name')}</TableHead>
                <TableHead>{t('fields.status')}</TableHead>
                <TableHead className="max-md:hidden">{t('access.title')}</TableHead>
                <TableHead className="text-right">
                  <span className="sr-only">{t('common:actions')}</span>
                </TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {projects.data.items.map((project) => (
                <TableRow key={project.id}>
                  <TableCell className="max-w-40 truncate font-medium" title={project.name}>
                    {project.name}
                  </TableCell>
                  <TableCell>
                    <ProjectStatusBadge status={project.status} />
                  </TableCell>
                  <TableCell className="max-md:hidden">
                    {project.teams.length ? (
                      <ul className="flex flex-col gap-1">
                        {project.teams.map((team) => (
                          <li key={team.id}>
                            {teamName(team)} · {t(`levels.${team.level}`)}
                          </li>
                        ))}
                      </ul>
                    ) : (
                      t('admin.noTeams')
                    )}
                  </TableCell>
                  <TableCell className="text-right">
                    <Button variant="ghost" size="sm" onClick={() => setEditing(project)}>
                      {t('access.edit')}
                    </Button>
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )
      )}
      <Dialog open={editing !== null} onOpenChange={(open) => !open && setEditing(null)}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>{t('admin.editTitle', { name: editing?.name })}</DialogTitle>
          </DialogHeader>
          {editing && (
            <AdminTeamsEditor
              key={editing.id}
              projectId={editing.id}
              current={editing.teams}
              close={() => setEditing(null)}
            />
          )}
        </DialogContent>
      </Dialog>
    </Page>
  );
}
