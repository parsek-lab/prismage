import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { PROJECT_STATUSES, type ProjectStatus } from 'shared';
import { ApiErrorMessage } from '@/components/api-error';
import { FilterBar, PageHeader } from '@/components/page-header';
import { EmptyState, LoadingState } from '@/components/states';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select';
import { CreateProjectDialog } from './create-project-dialog';
import { ProjectsTable } from './projects-table';
import { useProjects } from './use-projects';
import { useDebouncedValue } from '@/lib/use-debounced-value';

const ALL = 'all';

export function ProjectsPage() {
  const { t } = useTranslation(['projects', 'common']);
  const [status, setStatus] = useState<string>(ALL);
  const [search, setSearch] = useState('');
  // The box keeps every keystroke; only the request waits for the typing to pause.
  const debouncedSearch = useDebouncedValue(search);
  const filters = {
    ...(status === ALL ? {} : { status: status as ProjectStatus }),
    ...(debouncedSearch.trim() ? { q: debouncedSearch.trim() } : {}),
  };
  const projects = useProjects(filters);
  const rows = projects.data?.items ?? [];
  const filtered = status !== ALL || search.trim() !== '';
  function clearFilters() {
    setStatus(ALL);
    setSearch('');
  }

  return (
    <section className="flex flex-col gap-4">
      <PageHeader area="projects" title={t('title')} actions={<CreateProjectDialog />} />
      <FilterBar active={filtered} onClear={clearFilters}>
        <Input
          className="w-full sm:w-64"
          aria-label={t('filters.search')}
          placeholder={t('filters.search')}
          maxLength={100}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
        <Select value={status} onValueChange={setStatus}>
          <SelectTrigger aria-label={t('filters.status')} className="w-full sm:w-44">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value={ALL}>{t('filters.allStatuses')}</SelectItem>
            {PROJECT_STATUSES.map((value) => (
              <SelectItem key={value} value={value}>
                {t(`status.${value}`)}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </FilterBar>
      <ApiErrorMessage error={projects.error} />
      {projects.isPending ? (
        <LoadingState shape="table" />
      ) : projects.isError && rows.length === 0 ? null : rows.length === 0 ? (
        filtered ? (
          <EmptyState
            title={t('emptyFiltered')}
            action={
              <Button type="button" variant="outline" onClick={clearFilters}>
                {t('common:clearFilters')}
              </Button>
            }
          />
        ) : (
          <EmptyState title={t('empty')} description={t('emptyDescription')} />
        )
      ) : (
        <ProjectsTable items={rows} />
      )}
    </section>
  );
}
