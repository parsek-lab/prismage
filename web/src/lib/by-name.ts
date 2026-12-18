/** Alphabetical order by `name` in the UI locale, case- and accent-insensitive. */
export const byName = (a: { name: string }, b: { name: string }) =>
  a.name.localeCompare(b.name, undefined, { sensitivity: 'base' });
