/** Namespaces shipped in every locale. Features add one entry here. */
export const NAMESPACES = [
  'common',
  'auth',
  'users',
  'projects',
  'teams',
  'cli',
  'assets',
  'settings',
  'properties',
  'notes',
  'tasks',
  'notifications',
  'dashboard',
  'search',
  'audit',
  'push',
  'changelog',
] as const;

export type Namespace = (typeof NAMESPACES)[number];
