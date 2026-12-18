import { idSchema, normalizeTerm, PROPERTY_TAG_MAX, LIST_SEARCH_MAX } from 'shared';

/** Patch some params, keeping every other one (tab, task, children, other tabs' filters). */
export function patchSearchParams(params: URLSearchParams, patch: Record<string, string | null>) {
  const next = new URLSearchParams(params);
  for (const [key, value] of Object.entries(patch)) {
    if (value) next.set(key, value);
    else next.delete(key);
  }
  return next;
}

/** Raw text for the search box, so typing spaces works. */
export const readSearchText = (params: URLSearchParams, name: string) =>
  params.get(name)?.slice(0, LIST_SEARCH_MAX) ?? '';

/** Request value: trimmed and capped, omitted when empty (the API rejects an empty `q`). */
export const readSearch = (params: URLSearchParams, name: string) =>
  params.get(name)?.trim().slice(0, LIST_SEARCH_MAX) || undefined;

export const readTag = (params: URLSearchParams, name: string) =>
  normalizeTerm(params.get(name) ?? '').slice(0, PROPERTY_TAG_MAX) || undefined;

export const readKind = (params: URLSearchParams, name: string) => {
  const value = params.get(name);
  return value === 'file' || value === 'link' ? value : undefined;
};

/** A boolean flag is on only for the literal `1`; anything else is treated as off. */
export const readFlag = (params: URLSearchParams, name: string) => params.get(name) === '1';

export const readId = (params: URLSearchParams, name: string) => {
  const value = params.get(name);
  return value && idSchema.safeParse(value).success ? value : undefined;
};

/** Selected value first-class in a facet list, so a vanished option stays deselectable. */
export const withSelected = (options: string[], selected: string | undefined) =>
  selected && !options.includes(selected) ? [...options, selected].sort() : options;
