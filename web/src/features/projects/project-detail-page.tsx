import { Fragment } from 'react';
import { Pencil } from 'lucide-react';
import { Trans, useTranslation } from 'react-i18next';
import { Link, useParams, useSearchParams } from 'react-router';
import { PROJECT_STATUSES, type ProjectStatus } from 'shared';
import { CopyLink } from '@/components/copy-link';
import { ApiErrorMessage } from '@/components/api-error';
import { Page } from '@/components/page';
import { PageHeader } from '@/components/page-header';
import { LoadingState, PageError } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useAdminMode } from '@/features/auth/admin-mode';
import { AssetsPanel } from '@/features/assets/assets-tab';
import { PropertiesTab } from '@/features/properties/properties-tab';
import { NotesTab } from '@/features/notes/notes-tab';
import { TasksTab } from '@/features/tasks/tasks-tab';
import { CoverThumb } from './project-cover';
import { EditProjectDialog } from './edit-project-dialog';
import { ProjectStatusBadge } from './project-status-badge';
import { STATUS_CLASS } from './status-classes';
import { ProjectAdminActions } from './project-admin-actions';
import { useProject, useProjects, useUpdateProject } from './use-projects';
import { formatDateAge } from '@/lib/age';

const TABS = ['tasks', 'properties', 'assets', 'notes'] as const;
const SECTION_CLASS = {
  tasks: 'data-[state=active]:border-section-tasks',
  properties: 'data-[state=active]:border-section-properties',
  assets: 'data-[state=active]:border-section-assets',
  notes: 'data-[state=active]:border-section-notes',
};
const PANEL_CLASS = {
  tasks: 'border-section-tasks',
  properties: 'border-section-properties',
  assets: 'border-section-assets',
  notes: 'border-section-notes',
};

function ChildProjectLinks({ projects }: { projects: { id: string; name: string }[] }) {
  return (
    <span>
      {projects.map((child, index) => (
        <Fragment key={child.id}>
          {index > 0 && ', '}
          <Link to={`/projects/${child.id}`} className="text-primary underline underline-offset-4">
            {child.name}
          </Link>
        </Fragment>
      ))}
    </span>
  );
}

export function ProjectDetailPage() {
  const { t, i18n } = useTranslation(['projects', 'common']);
  const { id = '' } = useParams();
  const project = useProject(id);
  const allProjects = useProjects({});
  const adminMode = useAdminMode();
  const update = useUpdateProject(id);
  const [params, setParams] = useSearchParams();
  const requested = params.get('tab');
  const tab = TABS.find((value) => value === requested) ?? 'tasks';

  if (project.isPending) return <LoadingState shape="detail" />;
  if (project.isError)
    return (
      <PageError
        error={project.error}
        breadcrumb={[{ label: t('title'), to: '/projects' }]}
        notFoundTitle={t('notFound')}
      />
    );

  const data = project.data;
  const canWrite = data.myLevel === 'write';
  const includeChildren = data.childCount > 0 && params.get('children') !== 'off';
  // Child names come from the cached project list; the plain label is shown until they are known.
  const childProjects = (allProjects.data?.items ?? [])
    .filter((entry) => entry.parent?.id === data.id)
    .sort((a, b) => a.name.localeCompare(b.name));
  return (
    <Page
      header={
        <PageHeader
          area="projects"
          title={data.name}
          description={data.description || undefined}
          media={
            data.cover && (
              <CoverThumb
                cover={data.cover}
                name={t('cover.alt', { name: data.name })}
                className="h-[90px] w-40"
              />
            )
          }
          titleExtra={
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {canWrite && (
                <EditProjectDialog
                  project={data}
                  defaultOpen={params.get('edit') === '1'}
                  trigger={
                    <Button
                      type="button"
                      variant="outline"
                      size="icon"
                      className="max-sm:size-11 max-sm:min-h-11 max-sm:min-w-11 shrink-0"
                      aria-label={t('editProject', { name: data.name })}
                    >
                      <Pencil />
                    </Button>
                  }
                />
              )}
              {adminMode.enabled && <ProjectAdminActions project={data} />}
              {canWrite ? (
                <Select
                  value={data.status}
                  disabled={update.isPending}
                  onValueChange={(status) => update.mutate({ status: status as ProjectStatus })}
                >
                  <SelectTrigger
                    size="sm"
                    aria-label={t('fields.status')}
                    data-status={data.status}
                    className={`w-auto border-transparent text-xs font-medium max-sm:min-h-11 ${STATUS_CLASS[data.status]}`}
                  >
                    <span
                      aria-hidden="true"
                      className="size-1.5 shrink-0 rounded-full bg-current"
                    />
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {PROJECT_STATUSES.map((status) => (
                      <SelectItem key={status} value={status}>
                        {t(`status.${status}`)}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              ) : (
                <ProjectStatusBadge status={data.status} />
              )}
            </div>
          }
          meta={
            <>
              <span>
                {t('myLevel')}: {t(`levels.${data.myLevel}`)}
              </span>
              {data.parent && (
                <Link to={`/projects/${data.parent.id}`}>
                  <Badge variant="outline">{t('childOf', { name: data.parent.name })}</Badge>
                </Link>
              )}
              <span className="tabular-nums">
                {t('updated', {
                  date: formatDateAge(new Date(data.updatedAt), i18n.language),
                })}
              </span>
              <CopyLink path={`/projects/${data.id}`} />
            </>
          }
        />
      }
    >
      <ApiErrorMessage error={update.error} />
      {data.childCount > 0 && (
        <div className="flex items-start gap-2">
          <Switch
            id="include-children"
            checked={includeChildren}
            onCheckedChange={(checked) =>
              setParams((previous) => {
                if (checked) previous.delete('children');
                else previous.set('children', 'off');
                return previous;
              })
            }
          />
          {childProjects.length > 0 ? (
            <span className="min-w-0 text-sm font-medium [overflow-wrap:anywhere]">
              <Trans
                ns="projects"
                i18nKey="includeChildrenNames"
                values={{ label: t('includeChildren') }}
                components={{
                  label: <Label htmlFor="include-children" className="inline" />,
                  children: <ChildProjectLinks projects={childProjects} />,
                }}
              />
            </span>
          ) : (
            <Label htmlFor="include-children">{t('includeChildren')}</Label>
          )}
        </div>
      )}
      <Tabs
        value={tab}
        activationMode="manual"
        className="min-w-0 gap-4"
        onValueChange={(next) =>
          setParams((previous) => {
            previous.set('tab', next);
            return previous;
          })
        }
      >
        <TabsList variant="line" className="w-full justify-start gap-0 p-0 sm:w-fit">
          {TABS.map((value) => (
            <TabsTrigger
              key={value}
              value={value}
              data-section={value}
              className={`project-tab border-0 border-b-2 px-2 py-1 text-foreground ${SECTION_CLASS[value]}`}
            >
              {t(`tabs.${value}`)}
            </TabsTrigger>
          ))}
        </TabsList>
        {TABS.map((value) => (
          <TabsContent
            key={value}
            value={value}
            data-section={value}
            className={`project-panel min-w-0 border-l-2 p-3 ${PANEL_CLASS[value]}`}
          >
            {value === 'tasks' && (
              <TasksTab projectId={data.id} canWrite={canWrite} includeChildren={includeChildren} />
            )}
            {value === 'properties' && (
              <PropertiesTab
                projectId={data.id}
                canWrite={canWrite}
                includeChildren={includeChildren}
              />
            )}
            {value === 'assets' && <AssetsPanel project={data} includeChildren={includeChildren} />}
            {value === 'notes' && (
              <NotesTab projectId={data.id} canWrite={canWrite} includeChildren={includeChildren} />
            )}
          </TabsContent>
        ))}
      </Tabs>
    </Page>
  );
}
