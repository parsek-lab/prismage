import { createContext } from 'react';

export type AppArea = 'dashboard' | 'projects' | 'tasks' | 'admin';
export const AppAreaContext = createContext<AppArea | undefined>(undefined);
export const AREA_BORDER: Record<AppArea, string> = {
  dashboard: 'border-area-dashboard',
  projects: 'border-area-projects',
  tasks: 'border-area-tasks',
  admin: 'border-area-admin',
};
export function areaForPath(path: string): AppArea | undefined {
  if (path === '/') return 'dashboard';
  if (path.startsWith('/admin/')) return 'admin';
  for (const area of ['projects', 'tasks'] as const)
    if (path === `/${area}` || path.startsWith(`/${area}/`)) return area;
  return undefined;
}
