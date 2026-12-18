import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { Project } from 'shared';
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from '@/components/ui/table';
import { formatDateAge } from '@/lib/age';
import { CoverThumb } from './project-cover';
import { ProjectStatusBadge } from './project-status-badge';

export function ProjectsTable({ items }: { items: Project[] }) {
  const { t, i18n } = useTranslation(['projects', 'common']);
  const projectIds = new Set(items.map((project) => project.id));
  const roots = items.filter((project) => !project.parent || !projectIds.has(project.parent.id));
  const orderedRows = roots.flatMap((project) => [
    { project, isChild: false },
    ...items
      .filter((child) => child.parent?.id === project.id)
      .map((child) => ({ project: child, isChild: true })),
  ]);

  return (
    <Table>
      <TableHeader>
        <TableRow>
          <TableHead className="w-20">
            <span className="sr-only">{t('cover.title')}</span>
          </TableHead>
          <TableHead>{t('fields.name')}</TableHead>
          <TableHead>{t('fields.status')}</TableHead>
          <TableHead className="max-md:hidden">{t('fields.updatedAt')}</TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {orderedRows.map(({ project, isChild }) => (
          <TableRow key={project.id}>
            <TableCell>
              <Link
                to={`/projects/${project.id}`}
                aria-label={t('openProject', { name: project.name })}
                className="inline-flex min-h-11 items-center justify-center rounded-md outline-none focus-visible:ring-3 focus-visible:ring-ring/50"
              >
                <CoverThumb cover={project.cover} name={project.name} className="h-9 w-16" />
              </Link>
            </TableCell>
            <TableCell className={isChild ? 'relative pl-6' : undefined}>
              {isChild && (
                <span
                  aria-hidden="true"
                  className="absolute top-1/2 left-2 h-3 w-2 -translate-y-full border-b border-l border-muted-foreground/40"
                />
              )}
              <Link
                className="block max-w-48 truncate font-medium underline-offset-4 hover:underline md:max-w-xs"
                title={project.name}
                to={`/projects/${project.id}`}
              >
                {project.name}
              </Link>
            </TableCell>
            <TableCell>
              <ProjectStatusBadge status={project.status} />
            </TableCell>
            <TableCell className="tabular-nums max-md:hidden">
              {formatDateAge(new Date(project.updatedAt), i18n.language)}
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}
