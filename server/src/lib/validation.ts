import type { Context } from 'hono';
import { z } from 'zod';
import { idSchema } from 'shared';
import { ApiError } from './errors';

export function validate<T extends z.ZodType>(schema: T, value: unknown): z.infer<T> {
  const parsed = schema.safeParse(value);
  if (!parsed.success)
    throw new ApiError(400, 'VALIDATION_ERROR', {
      issues: parsed.error.issues.map((issue) => ({
        // Input schemas are strict, so `path` holds schema-defined names only; revisit for z.record.
        path: issue.path.join('.'),
        code: issue.code,
      })),
    });
  return parsed.data;
}
export async function body<T extends z.ZodType>(c: Context, schema: T): Promise<z.infer<T>> {
  let value: unknown;
  try {
    value = await c.req.json();
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR');
  }
  return validate(schema, value);
}
/** An optional JSON body: absent or empty is `undefined`, anything else must match the strict schema. */
export async function optionalBody<T extends z.ZodType>(
  c: Context,
  schema: T,
): Promise<z.infer<T> | undefined> {
  const text = await c.req.text();
  if (!text.trim()) return undefined;
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    throw new ApiError(400, 'VALIDATION_ERROR');
  }
  return validate(schema, value);
}
export function routeId(c: Context): string {
  return validate(idSchema, c.req.param('id'));
}
export function query<T extends z.ZodType>(c: Context, schema: T): z.infer<T> {
  return validate(schema, c.req.query());
}
/** Escapes SQL LIKE wildcards so user input matches literally. */
export function likePattern(value: string): string {
  return `%${value.replace(/[\\%_]/g, (char) => `\\${char}`)}%`;
}
/** Constraints that only a bug or an unserialized writer can hit: a generic conflict, never a 500. */
const OWNERSHIP_CHECKS = new Set([
  'asset_owner_consistency',
  'asset_association_required',
  'assets_owner_required',
]);
const OWNER_FOREIGN_KEY = 'assets_project_id_projects_id_fk';

export async function conflict<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    const cause = error instanceof Error && error.cause ? error.cause : error;
    if (typeof cause === 'object' && cause !== null && 'code' in cause) {
      const name =
        'constraint_name' in cause && typeof cause.constraint_name === 'string'
          ? cause.constraint_name
          : undefined;
      if (
        cause.code === '23505' ||
        (cause.code === '23514' && name !== undefined && OWNERSHIP_CHECKS.has(name)) ||
        // PostgreSQL 18 reports RESTRICT deletes as 23001; dangling references stay 23503.
        ((cause.code === '23503' || cause.code === '23001') && name === OWNER_FOREIGN_KEY)
      )
        throw new ApiError(409, 'CONFLICT');
    }
    throw error;
  }
}
