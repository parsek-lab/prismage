import type { z } from 'zod';
import { checked } from './validation';

/** Validate shared query contracts before encoding, including transformed status/tag lists. */
export function querySuffix(schema: z.ZodType, input: Record<string, unknown>): string {
  const query = checked(schema, input) as Record<string, unknown>;
  const search = new URLSearchParams();
  for (const key of Object.keys(input)) {
    const value = query[key];
    if (value !== undefined)
      search.set(key, Array.isArray(value) ? value.join(',') : String(value));
  }
  return search.size ? `?${search}` : '';
}

export const childScope = (includeChildren: boolean | undefined) =>
  includeChildren === undefined ? {} : { includeChildren: String(includeChildren) };

export const taskItemScope = (hideTaskItems: boolean | undefined) =>
  hideTaskItems === undefined ? {} : { hideTaskItems: String(hideTaskItems) };
