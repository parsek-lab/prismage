import type { SearchResult } from 'shared';

export function searchResultPath(result: SearchResult): string {
  const base = `/projects/${result.projectId ?? result.id}`;
  if (result.type === 'project') return base;
  const tab = { property: 'properties', asset: 'assets', note: 'notes', task: 'tasks' }[
    result.type
  ];
  return `${base}?tab=${tab}`;
}
